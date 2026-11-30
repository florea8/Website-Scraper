# Tech Detector

[![CI](https://github.com/florea8/Website-Scraper/actions/workflows/ci.yml/badge.svg)](https://github.com/florea8/Website-Scraper/actions/workflows/ci.yml)

A Node.js tool that identifies technologies used on websites by analysing the raw HTTP response — no headless browser required. Given a list of domains, it detects CMS platforms, JS frameworks, analytics tools, payment providers, CDN infrastructure and more, each with a concrete evidence snippet explaining *why* the detection was made.

<img width="890" height="370" alt="image" src="https://github.com/user-attachments/assets/bf15929b-7b29-439d-9ed5-3e45d1605861" />

---

## How it works

```
domain → HTTP fetch (https with http fallback) → extract buckets → match signatures → add implied technologies → result
```

Each HTTP response is split into **buckets**:

| Bucket | What it contains |
|---|---|
| `html` | Full raw HTML body |
| `meta` | Every `<meta>` tag string |
| `scripts` | `src` values from `<script>` and `href` from `<link>` only |
| `inline_js` | Content of inline `<script>` blocks |
| `css_classes` | All `class="..."` attribute values |
| `headers` | HTTP response headers |
| `cookies` | Parsed `Set-Cookie` names |

Each signature in `signatures.js` targets exactly one bucket with a regex. When it matches, the result includes an **evidence** string showing the exact snippet that triggered the detection.

Some technologies can't be seen directly but follow from others: WooCommerce needs WordPress, which needs PHP. `implications.js` lists these relations, and the technologies they add carry the evidence `implied by <technology>`.

Pages are untrusted input, so extraction and matching run in time proportional to the page size. A crafted page can't block the process through slow regexes.

### Why HTTP parsing and not Puppeteer

HTTP parsing (fetch + regex) is orders of magnitude faster than launching a headless browser. For 200 domains with concurrency 8, a full scan completes in under 2 minutes. Puppeteer would take 10–20× longer and consume significantly more memory and CPU.

The trade-off is that technologies injected only *after* JavaScript executes (e.g. `window.Shopify` global, dynamic chat widgets) may be missed. For the scope of this task — detecting technologies from static HTML responses — HTTP parsing provides the best balance of speed, accuracy and simplicity.

---

## Project structure

```
Website-Scraper/
├── package.json        # npm run setup, npm start
├── scraper/
│   ├── index.js        # CLI batch runner — reads domains, writes results.csv
│   ├── server.js       # HTTP API server — POST /scan for single domain
│   ├── rateLimit.js    # Scans per minute for each visitor
│   ├── static.js       # Serves the built UI
│   ├── scraper.js      # Core: fetch, extract buckets, run detection
│   ├── signatures.js   # ~120 technology fingerprints
│   ├── implications.js # Technologies that imply others (Next.js → React)
│   ├── utils.js        # normalizeDomain, toUrl, dedupe
│   ├── domains.csv     # Input file with domains to scan
│   ├── results.csv     # Output file with scan results
│   └── package.json    # Node.js dependencies and scripts
└── client/
    ├── index.html      # HTML entry point
    ├── vite.config.js  # Vite bundler configuration
    ├── eslint.config.js
    ├── package.json    # Frontend dependencies and scripts
    └── src/
        ├── main.jsx    # React entry point
        ├── App.jsx     # React UI — domain input, batch scan, live results
        ├── TopTechnologies.jsx # Most used technologies chart
        └── App.css
```

---

## Running the project

### Quick start

Needs Node.js 22.12 or newer.

```bash
npm run setup   # once, installs the UI dependencies
npm start       # builds the UI and starts everything
# → http://localhost:3001
```

### 1. CLI batch scan

Reads all domains from a file and writes `results.csv`. Each row is written as soon as its domain finishes (so rows follow completion order), which means an interrupted scan still keeps everything scanned so far.

```bash
cd scraper
node index.js
```

Options:

```bash
node index.js --input domains.csv --csv results.csv --concurrency 10 --timeout 12000
```

| Flag | Default | Description |
|---|---|---|
| `--input` | `domains.csv` | Input file (one domain per line) |
| `--csv` | `results.csv` | Output CSV path |
| `--concurrency` | `8` | Parallel requests |
| `--timeout` | `15000` | Per-domain timeout in ms |

### 2. API server

```bash
cd scraper
npm run start:api
# → http://localhost:3001
```

The API refuses domains that resolve to private or internal addresses (localhost, `10.x`, `192.168.x`, cloud metadata `169.254.169.254`, …), so it can't be used to probe the network it runs on. The CLI has no such restriction.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | Port to listen on |
| `REQUEST_TIMEOUT_MS` | `15000` | Per-domain timeout in ms |
| `MAX_CONCURRENT_SCANS` | `32` | Scans running at once, for all visitors; more get a 503 |
| `RATE_LIMIT_PER_MINUTE` | `0` (off) | Scans per minute for each visitor; more get a 429. Set it on a public server |
| `TRUST_PROXY` | off | Set to `1` behind a reverse proxy, to tell visitors apart by `X-Forwarded-For` |

The UI waits and retries on its own when it reaches a limit.

**POST /scan**

```bash
curl -X POST http://localhost:3001/scan \
  -H "Content-Type: application/json" \
  -d '{"domain": "example.com"}'
```

Response:

```json
{
  "domain": "example.com",
  "success": true,
  "technologies": [
    { "name": "Nginx", "category": "Web Server", "proof": "header server: \"nginx\"" },
    { "name": "Google Analytics", "category": "Analytics", "proof": "inline JS contains \"gtag('config'...\"" }
  ],
  "durationMs": 843
}
```

### 3. Frontend (development)

Needs the API server running as well. The page reloads as you edit the code.

```bash
cd client
npm install
npm run dev
# → http://localhost:5173
```

Paste domains into the page or upload a `.csv` or `.txt` file, one domain per line. The UI scans all domains concurrently and shows live progress, per-domain results with evidence, and a summary with totals and the most used technologies. A scan can be stopped at any point without losing its results, which can be searched, filtered by category and exported as CSV.

---

## Output format (CSV)

```
domain,technologies_count,technologies,error
example.com,3,Nginx|Google Analytics|Bootstrap,
broken-domain.xyz,0,,Timed out after 15000ms
bot-protected.com,1,Cloudflare,HTTP 403
```

When a site answers with an error status (403 bot challenge, 404, 5xx), its HTML is ignored because it isn't the real page, but technologies detected from the response headers and cookies are still reported alongside the error.

---

## Tests

```bash
cd scraper
npm test
```
