#!/usr/bin/env node
/**
 * Builds data/raw-dblp.json from the official DBLP XML dump instead of the DBLP
 * search API (which now answers scripts with a bot check).
 *
 * 1. Downloads https://dblp.org/xml/dblp.xml.gz to data/dblp.xml.gz (~1.1 GB),
 *    skipping the download when the local copy is already as new as DBLP's.
 * 2. Streams the dump once and keeps the records that belong to a venue in
 *    scripts/config.js:
 *      venue:NAME:            -> inproceedings whose booktitle is NAME, a volume
 *                                of it ("CRYPTO (2)"), its workshops
 *                                ("NAME Workshops") or a workshop held at it
 *                                ("AISec@CCS")
 *      stream:journals/SLUG:  -> articles whose key starts with journals/SLUG/
 * 3. Writes data/raw-dblp.json in the same shape fetch-dblp.js wrote, so
 *    build-sqlite.js works unchanged. Each venue's papers are newest first.
 *
 * Flags:
 *   --no-download    Use data/dblp.xml.gz as it is.
 *   --dump=<path>    Read the dump from another path (implies --no-download).
 *
 * Needs no packages: only Node's built-in fetch, zlib and readline.
 */

import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { createGunzip } from "zlib";
import { createInterface } from "readline";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { VENUES } from "./config.js";

const DUMP_URL = "https://dblp.org/xml/dblp.xml.gz";
const USER_AGENT = "SLS/1.0 (+https://github.com/boardslayer/SLS)";
const RAW_FILE = "data/raw-dblp.json";
const META_FILE = "data/dblp-meta.json";

const args = process.argv.slice(2);
const dumpArg = args.find((a) => a.startsWith("--dump="));
const DUMP_FILE = dumpArg ? dumpArg.slice("--dump=".length) : "data/dblp.xml.gz";
const NO_DOWNLOAD = Boolean(dumpArg) || args.includes("--no-download");

// ── Venue matching ────────────────────────────────────────

const conferenceByName = new Map(); // booktitle name -> venue key
const workshopByName = new Map(); // workshop booktitle -> venue key
const journalPrefixes = []; // [keyPrefix, venue key]

for (const venue of VENUES) {
  const q = venue.dblpQuery;
  if (q.startsWith("venue:")) {
    conferenceByName.set(q.slice("venue:".length).replace(/:$/, ""), venue.key);
    for (const name of venue.dumpBooktitles || []) conferenceByName.set(name, venue.key);
    for (const name of venue.dumpWorkshopBooktitles || []) workshopByName.set(name, venue.key);
  } else if (q.startsWith("stream:")) {
    const stream = q.slice("stream:".length).replace(/:$/, "");
    journalPrefixes.push([`${stream}/`, venue.key]);
  } else {
    console.warn(`  [${venue.key}] dblpQuery "${q}" is not venue: or stream: — skipped`);
  }
}

const VOLUME_RE = /\s*\(\d+\)$/; // "CRYPTO (2)" -> "CRYPTO"
// "EuroS&P Workshops" or "SP (Workshops)" -> "EuroS&P", "SP"
const WORKSHOPS_RE = /\s+(?:Workshops?|\(Workshops?\))$/;
const SYMPOSIUM_RE = /\s+Symposium$/; // "USENIX Security Symposium" -> "USENIX Security"

/** Map an inproceedings booktitle to { key, isWorkshop }, or null. */
function matchConference(booktitle) {
  if (!booktitle) return null;
  const parts = booktitle
    .split("@")
    .map((s) => s.replace(VOLUME_RE, "").trim().replace(SYMPOSIUM_RE, ""));
  // "AISec@CCS": the host conference comes after the "@".
  if (parts.length > 1) {
    const host = conferenceByName.get(parts[parts.length - 1]);
    return host ? { key: host, isWorkshop: true } : null;
  }
  const name = parts[0];
  if (conferenceByName.has(name)) return { key: conferenceByName.get(name), isWorkshop: false };
  if (workshopByName.has(name)) return { key: workshopByName.get(name), isWorkshop: true };
  const base = name.replace(WORKSHOPS_RE, "");
  if (base !== name && conferenceByName.has(base)) {
    return { key: conferenceByName.get(base), isWorkshop: true };
  }
  return null;
}

function matchJournal(key) {
  for (const [prefix, venueKey] of journalPrefixes) {
    if (key.startsWith(prefix)) return venueKey;
  }
  return null;
}

// ── XML helpers ───────────────────────────────────────────

// Named entities the DBLP DTD defines (ISO Latin-1 plus three extras).
const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  reg: "®", micro: "µ", times: "×",
};
"Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml"
  .split(" ")
  .forEach((name, i) => (ENTITIES[name] = String.fromCharCode(192 + i)));
"Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml"
  .split(" ")
  .forEach((name, i) => (ENTITIES[name] = String.fromCharCode(216 + i)));
"oslash ugrave uacute ucirc uuml yacute thorn yuml"
  .split(" ")
  .forEach((name, i) => (ENTITIES[name] = String.fromCharCode(248 + i)));

function decode(text) {
  return text
    .replace(/<[^>]+>/g, "") // inline markup in titles: <i>, <sub>, <sup>, <tt>
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-zA-Z]+);/g, (m, name) => ENTITIES[name] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

function fields(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  const out = [];
  let m;
  while ((m = re.exec(xml))) out.push(decode(m[1]));
  return out;
}

function field(xml, tag) {
  return fields(xml, tag)[0] ?? null;
}

const RECORD_START = /^<(article|inproceedings)\s[^>]*key="([^"]+)"/;

function toPaper(type, key, xml, venueKey, workshop) {
  const ees = fields(xml, "ee");
  const doiEe = ees.find((e) => /^https?:\/\/(dx\.)?doi\.org\//i.test(e));
  const rawVenue =
    type === "inproceedings" ? field(xml, "booktitle") || "" : field(xml, "journal") || "";
  return {
    title: (field(xml, "title") || "").replace(/\.$/, ""),
    authors: fields(xml, "author").map((name) => ({
      name: name.replace(/ \d{4}$/, ""), // "Ji Guan 0001" -> "Ji Guan"
      pid: null,
    })),
    year: parseInt(field(xml, "year"), 10) || 0,
    venue: venueKey,
    rawVenue,
    doi: doiEe ? doiEe.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "") : null,
    ee: ees[0] || null,
    url: `https://dblp.org/rec/${key}`,
    pages: field(xml, "pages"),
    key,
    type: type === "inproceedings" ? "Conference and Workshop Papers" : "Journal Articles",
    isWorkshop: workshop || key.includes("-ws/") || key.includes("workshop/"),
  };
}

// ── Download ──────────────────────────────────────────────

const DOWNLOAD_ATTEMPTS = 8;

/**
 * Download the dump to DUMP_FILE. A dropped connection is retried, and each
 * retry resumes from the bytes already saved in DUMP_FILE.part (an HTTP Range
 * request guarded by If-Range, so a newer dump on DBLP restarts from zero).
 */
async function download() {
  mkdirSync("data", { recursive: true });
  const tmp = `${DUMP_FILE}.part`;
  const tmpVersion = `${tmp}.version`; // Last-Modified of the dump being saved

  // Is the finished local copy still current?
  if (existsSync(DUMP_FILE)) {
    console.log(`Checking ${DUMP_URL} ...`);
    const head = await fetch(DUMP_URL, {
      method: "HEAD",
      headers: {
        "User-Agent": USER_AGENT,
        "If-Modified-Since": statSync(DUMP_FILE).mtime.toUTCString(),
      },
    });
    if (head.status === 304) {
      console.log("  Local dump is up to date.");
      return;
    }
  }

  let lastError = null;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    const have = existsSync(tmp) && existsSync(tmpVersion) ? statSync(tmp).size : 0;
    const headers = { "User-Agent": USER_AGENT };
    if (have > 0) {
      headers.Range = `bytes=${have}-`;
      headers["If-Range"] = readFileSync(tmpVersion, "utf-8");
    }
    console.log(have ? `Resuming at ${(have / 1048576).toFixed(0)} MB ...` : `Downloading ${DUMP_URL} ...`);

    try {
      const resp = await fetch(DUMP_URL, { headers });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} downloading the dump`);
      if ((resp.headers.get("content-type") || "").includes("html")) {
        throw new Error("DBLP sent a web page instead of the dump (maybe a bot check). Download it in a browser and rerun with --dump=<path>.");
      }

      // 206: the server continues where we stopped. 200: whole file (first
      // attempt, or DBLP published a newer dump), so start the file over.
      const resuming = resp.status === 206;
      const start = resuming ? have : 0;
      const length = Number(resp.headers.get("content-length")) || 0;
      const total = length ? start + length : 0;
      if (!resuming) writeFileSync(tmpVersion, resp.headers.get("last-modified") || "");

      let done = start;
      let lastLog = 0;
      const progress = new TransformStream({
        transform(chunk, controller) {
          done += chunk.byteLength;
          if (Date.now() - lastLog > 5000) {
            lastLog = Date.now();
            const pct = total ? ` (${((done / total) * 100).toFixed(0)}%)` : "";
            console.log(`  ${(done / 1048576).toFixed(0)} MB${pct}`);
          }
          controller.enqueue(chunk);
        },
      });

      await pipeline(
        Readable.fromWeb(resp.body.pipeThrough(progress)),
        createWriteStream(tmp, { flags: resuming ? "a" : "w" }),
      );
      if (total && statSync(tmp).size !== total) {
        throw new Error(`download ended at ${statSync(tmp).size} of ${total} bytes`);
      }

      const version = readFileSync(tmpVersion, "utf-8");
      renameSync(tmp, DUMP_FILE);
      rmSync(tmpVersion, { force: true });
      const modified = Date.parse(version);
      if (!Number.isNaN(modified)) utimesSync(DUMP_FILE, new Date(), new Date(modified));
      console.log(`  Saved ${DUMP_FILE} (${(statSync(DUMP_FILE).size / 1048576).toFixed(0)} MB)`);
      return;
    } catch (err) {
      lastError = err;
      if (attempt < DOWNLOAD_ATTEMPTS) {
        const wait = Math.min(5000 * attempt, 30000);
        console.error(`  Download interrupted (${err.message}); retrying in ${wait / 1000}s ...`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  throw lastError;
}

// ── Parse ─────────────────────────────────────────────────

async function parse() {
  const byVenue = new Map(VENUES.map((v) => [v.key, []]));
  const lines = createInterface({
    input: createReadStream(DUMP_FILE).pipe(createGunzip()),
    crlfDelay: Infinity,
  });

  let record = null; // { type, key, journal, lines: [] }
  let scanned = 0;
  let kept = 0;

  function finish() {
    const xml = record.lines.join("\n");
    let venueKey = record.journal;
    let workshop = false;
    if (record.type === "inproceedings") {
      const match = matchConference(field(xml, "booktitle"));
      if (match) ({ key: venueKey, isWorkshop: workshop } = match);
    }
    if (venueKey) {
      byVenue.get(venueKey).push(toPaper(record.type, record.key, xml, venueKey, workshop));
      kept += 1;
    }
    record = null;
  }

  // The dump often puts one record's end and the next one's start on the same
  // line ("</inproceedings><inproceedings ...>"), so after a record ends, the
  // rest of its line is scanned for a new start. Records we skip are tracked
  // too (lines: null) so we know where they end.
  for await (const rawLine of lines) {
    let line = rawLine;
    while (line) {
      if (record) {
        const close = `</${record.type}>`;
        const at = line.indexOf(close);
        if (at === -1) {
          record.lines?.push(line);
          break;
        }
        record.lines?.push(line.slice(0, at + close.length));
        if (record.lines) finish();
        else record = null;
        line = line.slice(at + close.length);
        continue;
      }

      const start = line.search(/<(article|inproceedings)\s/);
      if (start === -1) break;
      line = line.slice(start);
      const m = RECORD_START.exec(line);
      if (!m) break; // start tag split across lines: not seen in the dump
      scanned += 1;
      if (scanned % 1000000 === 0) console.log(`  ${scanned / 1000000}M records scanned, ${kept} kept`);

      const [, type, key] = m;
      // Articles are decided by key alone, so skip unwanted ones without
      // collecting their lines.
      const journal = type === "article" ? matchJournal(key) : null;
      const wanted = type === "inproceedings" || journal;
      record = { type, key, journal, lines: wanted ? [] : null };
      // Loop again on the same line: the record may close on it.
    }
  }

  return { byVenue, scanned, kept };
}

// ── Main ──────────────────────────────────────────────────

async function main() {
  console.log("SLS: building data from the DBLP XML dump\n");
  if (!NO_DOWNLOAD) await download();
  if (!existsSync(DUMP_FILE)) {
    console.error(`No dump at ${DUMP_FILE}. Run without --no-download, or pass --dump=<path>.`);
    process.exit(1);
  }

  console.log(`\nReading ${DUMP_FILE} ...`);
  const started = Date.now();
  const { byVenue, scanned, kept } = await parse();

  const all = [];
  const meta = {
    source: DUMP_URL,
    dumpModified: statSync(DUMP_FILE).mtime.toISOString(),
    builtAt: new Date().toISOString(),
    venues: {},
  };
  for (const venue of VENUES) {
    const list = byVenue.get(venue.key).sort((a, b) => b.year - a.year);
    meta.venues[venue.key] = { count: list.length };
    console.log(`  ${venue.key.padEnd(12)} ${String(list.length).padStart(6)}`);
    all.push(...list);
  }
  all.forEach((p, i) => (p.id = i + 1));

  mkdirSync("data", { recursive: true });
  writeFileSync(RAW_FILE, JSON.stringify(all, null, 2));
  writeFileSync(META_FILE, JSON.stringify(meta, null, 2));
  const secs = ((Date.now() - started) / 1000).toFixed(0);
  console.log(`\nScanned ${scanned} records in ${secs}s; wrote ${kept} papers to ${RAW_FILE}`);
}

main().catch((err) => {
  console.error(`Fatal error: ${err.message}`);
  process.exit(1);
});
