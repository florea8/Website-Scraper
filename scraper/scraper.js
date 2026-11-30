
import https from "https";
import http from "http";
import dns from "dns";
import net from "net";
import zlib from "zlib";
import { toUrl, dedupe } from "./utils.js";
import fingerprints from "./signatures.js";
import { addImplied } from "./implications.js";

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_BODY_BYTES = 3 * 1024 * 1024; // enough for detection, protects memory from huge/endless responses

const decoders = {
  gzip: zlib.createGunzip,
  br: zlib.createBrotliDecompress,
  deflate: zlib.createInflate,
};

// loopback, private, link-local (cloud metadata), CGNAT, multicast and reserved ranges
const privateRanges = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) privateRanges.addSubnet(address, prefix, "ipv4");
// IPv4-mapped IPv6 (::ffff:127.0.0.1) needs no rule: BlockList matches it against the IPv4 ranges
for (const [address, prefix] of [["::", 127], ["fc00::", 7], ["fe80::", 10]]) {
  privateRanges.addSubnet(address, prefix, "ipv6");
}

export function isPrivateAddress(address) {
  return privateRanges.check(address, net.isIPv6(address) ? "ipv6" : "ipv4");
}

// checked at DNS resolution time so redirects and domains pointing at internal IPs are covered too
function publicOnlyLookup(hostname, options, callback) {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err);
    const addresses = Array.isArray(address) ? address : [{ address }];
    const blocked = addresses.find((a) => isPrivateAddress(a.address));
    if (blocked) return callback(new Error(`Blocked private address ${blocked.address}`));
    callback(null, address, family);
  });
}

// fetch — `signal` aborts the request (and any redirects) when the time budget runs out
function fetchUrl(url, signal, publicOnly, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith("https") ? https : http;
    if (publicOnly) {
      // IP literals skip DNS lookup, so they are checked here
      const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
      if (net.isIP(host) && isPrivateAddress(host)) {
        reject(new Error(`Blocked private address ${host}`));
        return;
      }
    }
    const req = lib.get(
      url,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; TechDetector/1.0)",
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "en-US,en;q=0.9",
          "Accept-Encoding": Object.keys(decoders).join(", "),
        },
        rejectUnauthorized: false, // some small sites use self-signed certs
        signal,
        ...(publicOnly && { lookup: publicOnlyLookup }),
      },
      (res) => {
        // follow redirects (Location may be absolute, relative or protocol-relative)
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && maxRedirects > 0) {
          res.resume();
          // this runs outside the promise executor, where an uncaught throw would end the whole process
          if (!URL.canParse(res.headers.location, url)) {
            reject(new Error(`Invalid redirect to "${truncate(res.headers.location, 120)}"`));
            return;
          }
          resolve(fetchUrl(new URL(res.headers.location, url).href, signal, publicOnly, maxRedirects - 1));
          return;
        }
        const decoder = decoders[res.headers["content-encoding"]?.toLowerCase()]?.();
        const body = decoder ? res.pipe(decoder) : res;
        const chunks = [];
        let size = 0;
        const done = () =>
          resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf-8") });
        body.on("data", (c) => {
          chunks.push(c);
          size += c.length;
          if (size >= MAX_BODY_BYTES) {
            done();
            body.destroy(); // don't decompress data that was already received
            req.destroy();
          }
        });
        body.on("end", done);
        res.on("error", reject);
        decoder?.on("error", done); // corrupt compression: the headers and the text read so far are still valid
      }
    );
    req.on("error", reject);
  });
}

// tries https first, falls back to http if that fails
async function fetchWithFallback(domain, timeoutMs, publicOnly) {
  // one budget for the whole domain, so an unresponsive host costs timeoutMs, not one timeout per protocol
  const signal = AbortSignal.timeout(timeoutMs);
  let lastErr;
  for (const protocol of ["https", "http"]) {
    try {
      return await fetchUrl(toUrl(domain, protocol), signal, publicOnly);
    } catch (err) {
      if (signal.aborted) throw new Error(`Timed out after ${timeoutMs}ms`);
      lastErr = err;
    }
  }
  throw lastErr;
}

// html extraction
// Pages are untrusted, so extraction must take time proportional to their size: a regex that retries
// "up to the next >" from every "<script" lets a crafted page block the process, and no timeout can interrupt it.

// opening tags with their end position, e.g. findTags(html, "meta") → [{ tag: "<meta ...>", end }]
function findTags(html, name) {
  const tags = [];
  const startRe = new RegExp(`<${name}`, "gi");
  let m;
  while ((m = startRe.exec(html)) !== null) {
    const close = html.indexOf(">", startRe.lastIndex);
    if (close === -1) break;
    startRe.lastIndex = close + 1;
    tags.push({ tag: html.slice(m.index, close + 1), end: close + 1 });
  }
  return tags;
}

// pulls out all meta tag strings
function extractMeta(html) {
  return findTags(html, "meta").map(({ tag }) => tag);
}

// collects src values from <script src="..."> and href values from <link href="..."> only
function extractScripts(html) {
  const values = (name, attribute) =>
    findTags(html, name).map(({ tag }) => [...tag.matchAll(attribute)].at(-1)?.[1]).filter(Boolean);
  return [...values("script", /\bsrc=["']([^"']+)["']/gi), ...values("link", /\bhref=["']([^"']+)["']/gi)];
}

// grabs the text inside inline <script> blocks (not external ones)
function extractInlineJs(html) {
  const blocks = [];
  const closeRe = /<\/script>/gi;
  for (const { tag, end } of findTags(html, "script")) {
    // a "<script" inside the previous block's text is not a tag
    if (end <= closeRe.lastIndex || /\bsrc\b/i.test(tag)) continue;
    closeRe.lastIndex = end;
    const close = closeRe.exec(html);
    if (!close) break;
    blocks.push(html.slice(end, close.index));
  }
  return blocks.join("\n");
}

// collects all CSS class names
function extractCssClasses(html) {
  const classes = [];
  const re = /class=["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html)) !== null) classes.push(m[1]);
  return classes.join(" ");
}

// parses Set-Cookie headers into a { name: value } map
function extractCookies(headers) {
  const cookies = {};
  for (const raw of headers["set-cookie"] || []) {
    const pair = raw.split(";")[0];
    const eq = pair.indexOf("=");
    if (eq > 0) cookies[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return cookies;
}

// detection
function truncate(str, max) {
  return str.length > max ? str.slice(0, max) + "…" : str;
}

function getSnippet(text, pattern) {
  const m = pattern.exec(text);
  if (!m) return "";
  const start = Math.max(0, m.index - 20);
  const end = Math.min(text.length, m.index + m[0].length + 20);
  return truncate(text.slice(start, end).replace(/\s+/g, " ").trim(), 120);
}

// rules that only look at the response itself, not the page — still valid for error pages
const responseFingerprints = fingerprints.filter((fp) => fp.location === "header" || fp.location === "cookies");

function detect(buckets, rules) {
  const results = [];
  for (const fp of rules) {
    let matched = false;
    let proof = "";
    switch (fp.location) {
      case "html":
        if (fp.pattern.test(buckets.html)) {
          proof = `html contains "${getSnippet(buckets.html, fp.pattern)}"`;
          matched = true;
        }
        break;
      case "meta":
        for (const tag of buckets.meta) {
          if (fp.pattern.test(tag)) {
            proof = `meta tag contains "${getSnippet(tag, fp.pattern)}"`;
            matched = true;
            break;
          }
        }
        break;
      case "scripts":
        for (const src of buckets.scripts) {
          if (fp.pattern.test(src)) {
            proof = `script src = "${truncate(src, 120)}"`;
            matched = true;
            break;
          }
        }
        break;
      case "inline_js":
        if (fp.pattern.test(buckets.inlineJs)) {
          proof = `inline JS contains "${getSnippet(buckets.inlineJs, fp.pattern)}"`;
          matched = true;
        }
        break;
      case "css_classes":
        if (fp.pattern.test(buckets.cssClasses)) {
          proof = `CSS class "${getSnippet(buckets.cssClasses, fp.pattern)}"`;
          matched = true;
        }
        break;
      case "header": {
        const val = buckets.headers[fp.header];
        if (val && fp.pattern.test(val)) {
          proof = `header ${fp.header}: "${val}"`;
          matched = true;
        }
        break;
      }
      case "cookies":
        for (const [name, value] of Object.entries(buckets.cookies)) {
          if (fp.pattern.test(name)) {
            proof = `cookie "${name}=${truncate(value, 60)}"`;
            matched = true;
            break;
          }
        }
        break;
    }
    if (matched) results.push({ name: fp.name, category: fp.category, proof });
  }
  return results;
}

// public API
// options.publicOnly refuses private/internal addresses — required when untrusted users pick the domain
export async function scrapeDomain(domain, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
  let response;
  try {
    response = await fetchWithFallback(domain, timeoutMs, Boolean(options.publicOnly));
  } catch (err) {
    return { error: err.message };
  }
  const { statusCode, headers, body: html } = response;
  const cookies = extractCookies(headers);
  // error pages (404, 403 challenge, 500...) and redirect loops are not the real site,
  // so their HTML is ignored — but headers and cookies still come from the site's server
  if (statusCode >= 300) {
    return { technologies: addImplied(dedupe(detect({ headers, cookies }, responseFingerprints))), error: `HTTP ${statusCode}` };
  }
  const buckets = {
    html,
    meta: extractMeta(html),
    scripts: extractScripts(html),
    inlineJs: extractInlineJs(html),
    cssClasses: extractCssClasses(html),
    headers,
    cookies,
  };
  return { technologies: addImplied(dedupe(detect(buckets, fingerprints))) };
}