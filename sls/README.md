# SLS: Security Literature Search

> Search across 34,000+ papers from top security, cryptography and networking venues.
> The application has been developed with almost 100% AI (Claude Opus) code. 

---

_The application has been developed with almost 100% AI (Claude Opus) code and was inspired by [3gpp.guru](3gpp.guru)._

---

SLS is a fast, fully static search engine for academic papers published at the world's top-tier security and cryptography venues. All data comes from the [DBLP](https://dblp.org) XML dump. Search happens entirely client-side — no server, no API calls at query time.

**Repository**: [github.com/boardslayer/SLS](https://github.com/boardslayer/SLS)

---

## Conferences Indexed

| Venue | Full Name | Papers | Years |
|-------|-----------|--------|-------|
| **CCS** | ACM Conference on Computer and Communications Security | ~5,434 (1,485 workshop) | 1993–2025 |
| **NDSS** | Network and Distributed System Security Symposium | ~1,798 | 1995–2026 |
| **USENIX Security** | USENIX Security Symposium | ~3,719 (433 workshop) | 1993–2026 |
| **IEEE S&P** | IEEE Symposium on Security and Privacy | ~3,146 (589 workshop) | 1980–2026 |
| **CRYPTO** | Annual International Cryptology Conference | ~2,632 | 1981–2026 |
| **EUROCRYPT** | Int'l Conf. on Theory & Application of Cryptographic Techniques | ~2,276 | 1982–2026 |

Counts are from the DBLP dump of 7 December 2026. Journals and networking venues in `scripts/config.js` are indexed too (journals capped to their newest 2,000 papers), for about 34,000 papers in all.

Workshop papers co-located with these conferences (e.g., WPES, CCSW) are included and tagged separately so you can filter them in or out.

---

## Features

- **Instant full-text search** across 34,000+ paper titles and authors
- **Venue filter chips** — click to include/exclude specific conferences
- **Year range filter** — narrow results to a specific time period
- **Workshop toggle** — show or hide co-located workshop papers
- **Sort options** — relevance, newest first, oldest first, most cited
- **Shareable URLs** — search state is encoded in URL parameters
- **Dark mode** — automatic (follows system preference) + manual toggle
- **Responsive** — works on desktop and mobile
- **Zero dependencies at runtime** — vanilla HTML/CSS/JS, no framework
- **Lazy-loaded results** — IntersectionObserver-based infinite scroll for smooth performance

---

## Architecture

```
SLS/
├── scripts/                    # Data pipeline (Node.js, runs at build time)
│   ├── config.js               # Venue definitions
│   ├── import-dblp-dump.js     # Download the DBLP XML dump and pick out our venues (default)
│   ├── fetch-dblp.js           # Older path: page through the DBLP search API
│   ├── build-sqlite.js         # Build data/papers.bin with a full-text index
│   └── trim.js                 # Cap journals to their newest entries
├── data/                       # Generated, not committed (see .gitignore)
│   ├── dblp.xml.gz             # The DBLP dump (~1.1 GB, kept to skip re-downloads)
│   ├── raw-dblp.json           # Papers for our venues
│   ├── dblp-meta.json          # Per-venue counts and the dump's date
│   └── papers.bin           # What the browser queries
├── index.html                  # Single-page application
├── css/                        # style.css, sls-filters.css
├── js/
│   ├── vendor/sql.js-httpvfs/  # SQLite in the browser, reading the file over HTTP Range requests
│   ├── utils.js                # Venue names, groups, helpers
│   ├── filters.js              # Filter state + URL sync
│   ├── filter-ui.js            # Venue and type dropdowns
│   ├── search.js               # Queries against papers.bin
│   └── app.js                  # Rendering and events
├── assets/favicon.svg
└── package.json
```

### How it works

1. **Build time**: `scripts/import-dblp-dump.js` downloads the official [DBLP XML dump](https://dblp.org/xml/) and keeps the papers from the venues in `scripts/config.js`. `scripts/build-sqlite.js` turns them into `data/papers.bin` with an FTS5 full-text index.

2. **Runtime**: the browser opens `data/papers.bin` with [sql.js-httpvfs](https://github.com/phiresky/sql.js-httpvfs) and fetches only the few KB of the file each query needs, using HTTP Range requests. There is no server-side code.

3. **Deployment**: copy the folder to any static host that supports Range requests. On the SPRING site it lives under `sls/` and is uploaded with the rest of the site.

---

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 22.5 or newer (`build-sqlite.js` uses the built-in `node:sqlite`)
- About 1.5 GB of free disk space for the DBLP dump

### Install

```bash
npm install
```

### Build the data

```bash
npm run build-data
```

This downloads the DBLP dump (~1.1 GB) on the first run, reads it once (a few minutes), and builds `data/papers.bin`. Later runs download the dump again only when DBLP has published a newer one; DBLP updates it every few days.

### Run locally

```bash
npx serve . -l 8000
# Open http://localhost:8000
```

Use a server that supports HTTP Range requests, such as `serve`. Python's `http.server` does not, so the page cannot read the database through it.

---

## Data Pipeline

### `npm run import-dump`

Downloads `https://dblp.org/xml/dblp.xml.gz` to `data/dblp.xml.gz` (skipped when the local copy is current), then streams it once and keeps:

- `venue:NAME:` venues: conference papers whose booktitle is `NAME`, a volume of it (`CRYPTO (2)`), its workshops (`EuroS&P Workshops`) or a workshop held at it (`AISec@CCS`). Workshop papers are tagged so the Type filter can hide them.
- `stream:journals/SLUG:` venues: journal articles whose DBLP key starts with `journals/SLUG/`.

It decodes the dump's character entities, strips inline markup and trailing periods from titles, and removes disambiguation numbers from author names ("Ji Guan 0001" becomes "Ji Guan").

Flags: `--no-download` uses the dump already in `data/`; `--dump=<path>` reads a dump from somewhere else.

**Output**: `data/raw-dblp.json`, `data/dblp-meta.json`

### `npm run build-sqlite`

Builds `data/papers.bin`: one row per paper, an FTS5 index over title, authors and abstract, and indexes for browsing by year and venue. Journals are capped to their newest `JOURNAL_MAX_ENTRIES` papers (`scripts/config.js`); conferences keep their full history. Posters and demos are recognised from their titles.

### `npm run fetch-dblp` (older path)

Pages through the DBLP search API instead of the dump. Since late 2026 DBLP answers scripted API requests with a bot check, so this usually fails; it is kept for reference.

---

## Adding a New Conference

Adding a new venue takes 3 steps:

### 1. Find the DBLP venue name

Open the venue's page on [dblp.org](https://dblp.org). For a conference, the query is `venue:<booktitle>:`, where `<booktitle>` is the short name DBLP gives its proceedings (for example `ASIACRYPT`). For a journal, it is `stream:journals/<slug>:`, where `<slug>` is the part after `/db/journals/` in the journal's DBLP address.

### 2. Add the venue to `scripts/config.js`

```js
export const VENUES = [
  // ... existing venues ...
  {
    key: 'ASIACRYPT',           // Unique key (used in filters, URL params, CSS)
    name: 'ASIACRYPT',          // Display name on venue chip
    fullName: 'International Conference on the Theory and Application of Cryptology and Information Security',
    color: '#ec4899',           // Hex color for the venue badge/chip
    dblpQuery: 'venue:ASIACRYPT:',  // DBLP search query
  },
];
```

### 3. Add the venue chip to `index.html`

In the `#venueChips` div, add:

```html
<button class="venue-chip active" data-venue="ASIACRYPT" style="--chip-color: #ec4899">ASIACRYPT</button>
```

### 4. Add the CSS color variable to `css/style.css`

In the `:root` block:

```css
--color-ASIACRYPT: #ec4899;
```

### 5. Update `js/utils.js`

Add the venue to the lookup objects:

```js
const VENUE_NAMES = {
  // ... existing ...
  ASIACRYPT: 'ASIACRYPT',
};

const ALL_VENUES = ['CCS', 'NDSS', 'USENIX', 'SP', 'CRYPTO', 'EUROCRYPT', 'ASIACRYPT'];
```

### 6. Rebuild

```bash
npm run import-dump -- --no-download   # reuse the dump you already have
npm run build-sqlite
```

---

## Deployment

SLS is fully static: serve `index.html`, `css/`, `js/`, `assets/` and `data/papers.bin` from any host that supports HTTP Range requests. `data/` is not committed, so build it before uploading. The file is a SQLite database named `.bin` because some servers, including IIT Delhi's, refuse to serve `.sqlite` files.

On the SPRING lab site, SLS lives in the site repository under `sls/` (added with `git subtree`) and is uploaded with the rest of the site.

---

## Refreshing Data

DBLP adds papers when proceedings come out and republishes the dump every few days. To refresh:

```bash
npm run build-data
```

Then upload the new `data/papers.bin`.

---

## Data Sources & Licensing

- **Paper metadata** (titles, authors, year, venue, DOI): [DBLP](https://dblp.org) — released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) (public domain)
- **Abstracts, citation counts, TLDRs**: [Semantic Scholar Academic Graph API](https://www.semanticscholar.org/product/api) — subject to Semantic Scholar's [terms of service](https://www.semanticscholar.org/product/api/license)
- **sql.js-httpvfs**: [Apache-2.0](https://github.com/phiresky/sql.js-httpvfs)

---

## npm Scripts Reference

| Script | Command | Description |
|--------|---------|-------------|
| `build-data` | import-dump + build-sqlite | Full pipeline from the DBLP dump |
| `import-dump` | `node scripts/import-dblp-dump.js` | Download the dump if newer, write `data/raw-dblp.json` |
| `build-sqlite` | `node scripts/build-sqlite.js` | Build `data/papers.bin` |
| `build-data-api` | fetch-dblp + build-sqlite | Older pipeline through the DBLP search API |
| `fetch-dblp` | `node scripts/fetch-dblp.js` | Page through the DBLP search API |
| `serve` | `npx serve . -l 8000` | Start a local server with Range support |

---

## Troubleshooting

### "Loading search index..." never finishes

`data/papers.bin` is missing, or the server does not support HTTP Range requests. Run `npm run build-data`, and serve the folder with `npx serve` or another Range-capable server.

### The dump download fails or returns a web page

DBLP may have put scripted downloads behind a bot check. Download `https://dblp.org/xml/dblp.xml.gz` in a browser, then run `npm run import-dump -- --dump=/path/to/dblp.xml.gz` followed by `npm run build-sqlite`.

### "Unexpected token '<'" from `fetch-dblp`

DBLP's search API answered with its bot-check page instead of JSON. Use `npm run build-data`, which reads the dump instead.

---

## Future Enhancements

- [ ] Author pages — click an author to see all their papers across venues
- [ ] BibTeX export — one-click download for citation managers
- [ ] Paper PDF links — direct links to open-access PDFs (Semantic Scholar `openAccessPdf`)
- [ ] Topic tags — filter by field of study using Semantic Scholar `fieldsOfStudy`
- [ ] Conference timeline — visual chart of papers per venue per year
- [ ] Zotero integration — meta tags compatible with the Zotero Connector
- [ ] Citation graph — explore paper connections using Semantic Scholar reference data

