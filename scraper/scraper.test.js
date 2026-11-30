import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import net from "net";
import zlib from "zlib";
import { scrapeDomain, isPrivateAddress } from "./scraper.js";

// 1 MB of text that makes careless regexes or array handling blow up
const repeat = (text) => text.repeat(2 ** 20 / text.length);
const hostilePages = {
  "/script-starts": repeat("<script "),
  "/script-tags": repeat("<script>"),
  "/meta-starts": repeat("<meta "),
  "/meta-in-one-tag": `${repeat("<meta ")}>`,
  "/link-starts": repeat("<link "),
  "/src-values": `<script ${repeat("src='")}>`,
  "/vue-url": `<script src="${repeat("vue@1")}">`,
  "/jquery-url": `<script src="${repeat("jquery-1")}">`,
  "/many-classes": `<p class="${repeat("a ")}">`,
};

const page = '<link href="/wp-content/style.css">';
const compressedPages = {
  "/gzip": ["gzip", zlib.gzipSync(page)],
  "/gzip-uppercase": ["GZIP", zlib.gzipSync(page)],
  "/br": ["br", zlib.brotliCompressSync(page)],
  "/deflate": ["deflate", zlib.deflateSync(page)],
  "/corrupt": ["gzip", "not gzip"],
  "/empty": ["gzip", ""],
  // 200 MB of zeros in about 200 KB
  "/bomb": ["gzip", zlib.gzipSync(Buffer.alloc(200 * 2 ** 20))],
};

let server;
let port;

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/blocked") {
      // bot-protection style error page: real server headers, unrelated HTML
      res.writeHead(403, { "Content-Type": "text/html", Server: "nginx", "Set-Cookie": "laravel_session=abc; Path=/" });
      res.end('<html><script src="/wp-content/challenge.js"></script></html>');
      return;
    }
    if (req.url === "/bad-redirect") {
      res.writeHead(302, { Location: "http://[bad" });
      res.end();
      return;
    }
    if (compressedPages[req.url]) {
      const [encoding, body] = compressedPages[req.url];
      res.writeHead(200, { "Content-Encoding": encoding, Server: "nginx" });
      res.end(body);
      return;
    }
    if (hostilePages[req.url]) {
      res.end(hostilePages[req.url]);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html", Server: "nginx" });
    res.end("<html><body>local</body></html>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
});

after(() => server.close());

test("isPrivateAddress separates internal from public addresses", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "104.20.23.154", "2606:4700::1111", "::ffff:8.8.8.8"]) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test("publicOnly blocks private IP literals", async () => {
  const result = await scrapeDomain(`127.0.0.1:${port}`, { publicOnly: true });
  assert.match(result.error, /Blocked private address/);
});

test("publicOnly blocks hostnames that resolve to private addresses", async () => {
  const result = await scrapeDomain(`localhost:${port}`, { publicOnly: true });
  assert.match(result.error, /Blocked private address/);
});

test("private addresses are allowed without publicOnly (CLI use)", async () => {
  const result = await scrapeDomain(`127.0.0.1:${port}`);
  assert.equal(result.error, undefined);
  const nginx = result.technologies.find((t) => t.name === "Nginx");
  assert.equal(nginx.category, "Web Server");
});

test("error pages report the HTTP status plus header and cookie detections (and what they imply) only", async () => {
  const result = await scrapeDomain(`127.0.0.1:${port}/blocked`);
  assert.equal(result.error, "HTTP 403");
  const names = result.technologies.map((t) => t.name);
  assert.deepEqual(names.sort(), ["Laravel", "Nginx", "PHP"]);
});

test("a redirect to an invalid address fails the scan instead of crashing the process", async () => {
  const result = await scrapeDomain(`127.0.0.1:${port}/bad-redirect`);
  assert.equal(result.error, 'Invalid redirect to "http://[bad"');
});

test("the timeout covers the whole domain, not each protocol attempt", async () => {
  // accepts connections but never answers, so both https and http attempts would hang
  const sockets = new Set();
  const silent = net.createServer((socket) => sockets.add(socket));
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  const started = Date.now();
  const result = await scrapeDomain(`127.0.0.1:${silent.address().port}`, { timeoutMs: 300 });
  const elapsed = Date.now() - started;
  for (const socket of sockets) socket.destroy();
  silent.close();
  assert.equal(result.error, "Timed out after 300ms");
  assert.ok(elapsed < 500, `took ${elapsed}ms`);
});

for (const url of Object.keys(hostilePages)) {
  test(`a crafted page cannot block the process: ${url}`, async () => {
    const started = Date.now();
    const result = await scrapeDomain(`127.0.0.1:${port}${url}`);
    const elapsed = Date.now() - started;
    assert.equal(result.error, undefined);
    // takes milliseconds when linear and minutes when quadratic, so the limit can be generous
    assert.ok(elapsed < 3000, `took ${elapsed}ms`);
  });
}

for (const url of ["/gzip", "/gzip-uppercase", "/br", "/deflate"]) {
  test(`compressed pages are read: ${url}`, async () => {
    const { technologies } = await scrapeDomain(`127.0.0.1:${port}${url}`);
    assert.ok(technologies.some((t) => t.name === "WordPress"));
  });
}

for (const url of ["/corrupt", "/empty"]) {
  test(`unreadable compression still reports the headers: ${url}`, async () => {
    const result = await scrapeDomain(`127.0.0.1:${port}${url}`);
    assert.deepEqual(result.technologies.map((t) => t.name), ["Nginx"]);
  });
}

test("a compressed bomb is not expanded past the size limit", async () => {
  const before = process.memoryUsage().rss;
  const result = await scrapeDomain(`127.0.0.1:${port}/bomb`);
  const grownMb = (process.memoryUsage().rss - before) / 2 ** 20;
  assert.equal(result.error, undefined);
  assert.ok(grownMb < 100, `memory grew by ${Math.round(grownMb)} MB`);
});
