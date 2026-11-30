// utils.js — small helpers shared by the scraper and the client (runs in the browser too, so no Node imports)

// "https://example.com/, extra" → "example.com": drops protocol, trailing slash and anything after a separator;
// host names are case-insensitive, paths are not
export function normalizeDomain(value) {
  if (typeof value !== "string") return "";
  return value
    .trim()
    .replace(/^https?:\/\//i, "")
    .split(/[\s,;]/)[0]
    .replace(/\/$/, "")
    .replace(/^[^/]+/, (host) => host.toLowerCase());
}

// one domain per line; blank lines, # comments and duplicates are skipped
export function parseDomains(text) {
  const lines = text.split(/\r?\n/).filter((line) => !line.trim().startsWith("#"));
  return [...new Set(lines.map(normalizeDomain).filter(Boolean))];
}

// turns a bare domain like "example.com" into a proper URL
export function toUrl(domain, protocol = "https") {
  domain = domain.trim().replace(/^https?:\/\//i, "");
  return `${protocol}://${domain}`;
}

// keeps one detection per technology — several rules can match the same tech
export function dedupe(techs) {
  const seen = new Set();
  return techs.filter(({ name }) => {
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

export const CSV_HEADER = "domain,technologies_count,technologies,error";

function toCsvCell(value) {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toCsvRow({ domain, technologies, error }) {
  return [domain, String(technologies.length), technologies.map((t) => t.name).join("|"), error || ""]
    .map(toCsvCell)
    .join(",");
}
