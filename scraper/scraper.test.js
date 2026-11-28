import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import { scrapeDomain, isPrivateAddress } from "./scraper.js";

let server;
let port;

before(async () => {
  server = http.createServer((req, res) => {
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
  assert.ok(result.technologies.some((t) => t.name === "Nginx"));
});
