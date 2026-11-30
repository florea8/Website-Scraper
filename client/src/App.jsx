import { useMemo, useRef, useState } from "react";
import { parseDomains, CSV_HEADER, toCsvRow } from "../../scraper/utils.js";
import TopTechnologies from "./TopTechnologies.jsx";
import "./App.css";

// the built UI is served by the API server itself, so there it uses the same address
const API_BASE = import.meta.env.VITE_SCRAPER_API_URL || (import.meta.env.DEV ? "http://localhost:3001" : "");
const CONCURRENCY = 8;

function wait(seconds, signal) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, seconds * 1000);
    signal.addEventListener("abort", done);
  });
}

async function requestScan(domain, signal) {
  const start = Date.now();
  const response = await fetch(`${API_BASE}/scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ domain }),
    signal,
  });
  // over the server's limits: not a failed scan, just one to repeat later
  const retryAfter = Number(response.headers.get("Retry-After"));
  if ([429, 503].includes(response.status) && retryAfter > 0) {
    await wait(retryAfter, signal);
    return requestScan(domain, signal);
  }
  // error replies have no technologies, and the ones sent by a proxy may not even be JSON
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new Error(payload?.error || `Server error (HTTP ${response.status})`);
  return { ...payload, domain, durationMs: Date.now() - start };
}

// aborting `signal` cancels the running requests and leaves the remaining domains without a result
async function scanWithConcurrency(domains, concurrency, signal, onResult) {
  let index = 0;

  async function worker() {
    while (index < domains.length && !signal.aborted) {
      const current = index++;
      const domain = domains[current];
      const start = Date.now();
      try {
        onResult(current, await requestScan(domain, signal));
      } catch (err) {
        if (signal.aborted) return;
        onResult(current, {
          domain,
          success: false,
          technologies: [],
          error: err.message,
          durationMs: Date.now() - start,
        });
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, domains.length) }, worker)
  );
}

function downloadCsv(results) {
  const csv = [CSV_HEADER, ...results.filter(Boolean).map(toCsvRow)].join("\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = "results.csv";
  link.click();
  URL.revokeObjectURL(link.href);
}

// search looks in the domain and in technology names; domains still being scanned can't match a filter
function matchesFilters(result, search, category) {
  if (!search && !category) return true;
  if (!result) return false;
  const { domain, technologies } = result;
  const inCategory = !category || technologies.some((t) => t.category === category);
  return inCategory && [domain, ...technologies.map((t) => t.name)].some((text) => text.toLowerCase().includes(search));
}

export default function App() {
  const [input, setInput] = useState("");
  // the list being shown in the results, which the user may edit the input away from
  const [scannedDomains, setScannedDomains] = useState([]);
  const [fileName, setFileName] = useState("");
  const [results, setResults] = useState([]);
  const [completed, setCompleted] = useState(0);
  const [isScanning, setIsScanning] = useState(false);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const fileInputRef = useRef(null);
  const abortRef = useRef(null);

  const domains = useMemo(() => parseDomains(input), [input]);

  const totalTechs = results.reduce(
    (sum, r) => sum + (r?.technologies?.length || 0),
    0
  );

  function clearFilters() {
    setSearch("");
    setCategory("");
  }

  function onFileChange(event) {
    const file = event.target.files[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (e) => {
      setInput(e.target.result);
      setResults([]);
      setCompleted(0);
      clearFilters();
    };
    reader.readAsText(file);
    event.target.value = "";
  }

  function onInputChange(event) {
    setInput(event.target.value);
    setFileName("");
  }

  async function onScan() {
    if (!domains.length || isScanning) return;
    setIsScanning(true);
    setScannedDomains(domains);
    setResults(new Array(domains.length).fill(null));
    setCompleted(0);
    clearFilters();

    abortRef.current = new AbortController();
    await scanWithConcurrency(domains, CONCURRENCY, abortRef.current.signal, (index, result) => {
      setResults((prev) => {
        const next = [...prev];
        next[index] = result;
        return next;
      });
      setCompleted((c) => c + 1);
    });

    setIsScanning(false);
  }

  const progress = results.length
    ? Math.round((completed / results.length) * 100)
    : 0;

  const successCount = results.filter((r) => r?.success).length;
  const failCount = results.filter((r) => r && !r.success).length;

  const categories = [...new Set(results.flatMap((r) => r?.technologies.map((t) => t.category) ?? []))].sort();
  const query = search.trim().toLowerCase();
  const rows = results
    .map((result, i) => ({ result, domain: scannedDomains[i] }))
    .filter(({ result }) => matchesFilters(result, query, category));

  return (
    <main className="page">
      <section className="panel">
        <h1>Website Technologies Scanner</h1>
        <p className="subtitle">
          Paste domains below or upload a CSV or TXT file, one domain per line.
        </p>

        <textarea
          className="domains-input"
          rows={5}
          placeholder={"example.com\nwordpress.org"}
          aria-label="Domains, one per line"
          spellCheck={false}
          value={input}
          onChange={onInputChange}
          disabled={isScanning}
        />

        <div className="upload-row">
          <button
            className="btn btn--secondary"
            onClick={() => fileInputRef.current.click()}
            disabled={isScanning}
          >
            Choose file
          </button>
          <span className="file-name">{fileName || "No file selected"}</span>
          {domains.length > 0 && (
            <span className="tag">{domains.length} domains loaded</span>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.txt"
            style={{ display: "none" }}
            onChange={onFileChange}
          />
        </div>

        <button
          className="btn btn--primary"
          disabled={!domains.length || isScanning}
          onClick={onScan}
        >
          {isScanning
            ? `Scanning... (${completed} / ${domains.length})`
            : "Scan All Domains"}
        </button>

        {(isScanning || completed > 0) && (
          <div className="progress-wrapper">
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${progress}%` }} />
            </div>
            <span className="progress-label">{progress}%</span>
            {isScanning && (
              <button className="btn btn--secondary" onClick={() => abortRef.current.abort()}>
                Stop
              </button>
            )}
          </div>
        )}

        {completed > 0 && (
          <div className="summary">
            <div className="summary-item">
              <span className="summary-value">{completed}</span>
              <span className="summary-label">Scanned</span>
            </div>
            <div className="summary-item">
              <span className="summary-value summary-value--ok">{successCount}</span>
              <span className="summary-label">Successful</span>
            </div>
            <div className="summary-item">
              <span className="summary-value summary-value--fail">{failCount}</span>
              <span className="summary-label">Failed</span>
            </div>
            <div className="summary-item">
              <span className="summary-value summary-value--tech">{totalTechs}</span>
              <span className="summary-label">Total technologies</span>
            </div>
          </div>
        )}

        <TopTechnologies results={results} />

        {!isScanning && completed > 0 && (
          <button className="btn btn--secondary export-btn" onClick={() => downloadCsv(results)}>
            Export CSV
          </button>
        )}

        {results.some(Boolean) && (
          <div className="filters">
            <input
              className="filter-input"
              type="search"
              placeholder="Search domain or technology"
              aria-label="Search domain or technology"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className="filter-input"
              aria-label="Category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">All categories</option>
              {categories.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
            <span className="filter-count" role="status">
              {rows.length} of {results.length} domains
            </span>
          </div>
        )}

        {results.some(Boolean) && (
          <div className="results-list">
            {rows.map(({ result, domain }) =>
              result ? (
                <div
                  key={domain}
                  className={`result-row${
                    result.success ? "" : " result-row--fail"
                  }`}
                >
                  <div className="result-header">
                    <span className="result-domain">{result.domain}</span>
                    <span className="result-badge">
                      {result.technologies.length} techs
                    </span>
                    <span className="result-duration">{result.durationMs}ms</span>
                  </div>
                  {result.error && (
                    <p className="result-error">{result.error}</p>
                  )}
                  {result.technologies.length > 0 && (
                    <ul className="tech-list">
                      {result.technologies.map((tech) => (
                        <li key={tech.name}>
                          <span className="tech-category">{tech.category}</span>
                          <strong>{tech.name}</strong>
                          {tech.proof && (
                            <span className="tech-proof">{tech.proof}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <div key={domain} className="result-row result-row--pending">
                  <span className="result-domain">{domain}</span>
                  <span className="result-badge">{isScanning ? "pending" : "not scanned"}</span>
                </div>
              )
            )}
          </div>
        )}
      </section>
    </main>
  );
}

