import http from "http";
import { fileURLToPath } from "url";
import { scrapeDomain } from "./scraper.js";
import { normalizeDomain } from "./utils.js";
import { loadStaticFiles } from "./static.js";

const PORT = Number(process.env.PORT || 3001);
const CLIENT_DIR = process.env.CLIENT_DIR || fileURLToPath(new URL("../client/dist", import.meta.url));
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "http://localhost:5173";
const REQUEST_TIMEOUT_MS = Math.max(1000, Number(process.env.REQUEST_TIMEOUT_MS || 15000));
const MAX_REQUEST_BYTES = 10 * 1024; // a {"domain": "..."} body is tiny; anything bigger is abuse

function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJson(res, statusCode, payload) {
  setCorsHeaders(res);
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) {
        const error = new Error("Request body too large");
        error.statusCode = 413;
        reject(error);
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (size > MAX_REQUEST_BYTES) return;
      try {
        const raw = Buffer.concat(chunks).toString("utf-8").trim();
        if (!raw) {
          resolve({});
          return;
        }
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(new Error("Invalid JSON body"));
      }
    });

    req.on("error", () => reject(new Error("Failed to read request body")));
  });
}

const staticFiles = await loadStaticFiles(CLIENT_DIR);

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    setCorsHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "POST" && req.url === "/scan") {
    try {
      const body = await readJsonBody(req);
      const domain = normalizeDomain(body.domain);
      if (!domain) {
        sendJson(res, 400, { error: "Field 'domain' is required" });
        return;
      }

      const startedAt = Date.now();
      const result = await scrapeDomain(domain, { timeoutMs: REQUEST_TIMEOUT_MS, publicOnly: true });

      sendJson(res, 200, {
        domain,
        success: !result.error,
        technologies: result.technologies || [],
        error: result.error || null,
        durationMs: Date.now() - startedAt,
      });
      return;
    } catch (error) {
      sendJson(res, error.statusCode || 400, { error: error.message || "Request failed" });
      return;
    }
  }

  const file = req.method === "GET" && staticFiles.get(req.url.split("?")[0]);
  if (file) {
    res.writeHead(200, { "Content-Type": file.type });
    res.end(file.body);
    return;
  }

  sendJson(res, 404, { error: "Not found" });
});

server.listen(PORT, () => {
  const { port } = server.address();
  console.log(`Scraper API running on http://localhost:${port}`);
  console.log(staticFiles.size ? "UI available at the same address" : "UI not built, serving the API only");
  console.log(`Allowed origin: ${ALLOWED_ORIGIN}`);
});
