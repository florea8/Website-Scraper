import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import http from "http";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { loadStaticFiles } from "./static.js";

let dir;
const servers = [];
let client;
let port;

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "tech-detector-"));
  client = path.join(dir, "dist");
  await fs.mkdir(path.join(client, "assets"), { recursive: true });
  await fs.writeFile(path.join(client, "index.html"), "<h1>UI</h1>");
  await fs.writeFile(path.join(client, "assets", "app.js"), "run()");
  await fs.writeFile(path.join(dir, "secret.txt"), "secret");

  port = await startServer();
});

// starts the server as a separate process and returns its port
function startServer(env) {
  const serverPath = fileURLToPath(new URL("./server.js", import.meta.url));
  const server = spawn(process.execPath, [serverPath], { env: { ...process.env, PORT: "0", CLIENT_DIR: client, ...env } });
  servers.push(server);
  return new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (chunk) => {
      output += chunk;
      const match = /localhost:(\d+)\n/.exec(output);
      if (match) resolve(match[1]);
    });
    server.on("exit", () => reject(new Error("server exited early")));
  });
}

after(async () => {
  for (const server of servers) {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    if (server.kill()) await exited;
  }
  await fs.rm(dir, { recursive: true, force: true });
});

// unlike fetch, http.request sends the path as it is, without resolving ".."
function request(method, url, body, { port: toPort = port, headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: toPort, method, path: url, headers }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"], text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("the server delivers the built UI", async () => {
  const page = { status: 200, type: "text/html; charset=utf-8", text: "<h1>UI</h1>" };
  assert.deepEqual(await request("GET", "/"), page);
  assert.deepEqual(await request("GET", "/?from=link"), page);
  assert.deepEqual(await request("GET", "/assets/app.js"), {
    status: 200,
    type: "text/javascript; charset=utf-8",
    text: "run()",
  });
});

for (const url of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/..\\secret.txt", "/assets/../../secret.txt", "/missing"]) {
  test(`files outside the UI folder cannot be requested: ${url}`, async () => {
    assert.equal((await request("GET", url)).status, 404);
  });
}

test("the scan API works next to the UI and still refuses private addresses", async () => {
  const { status, text } = await request("POST", "/scan", JSON.stringify({ domain: `127.0.0.1:${port}` }));
  assert.equal(status, 200);
  assert.match(JSON.parse(text).error, /Blocked private address/);
});

test("without a built UI there is nothing to deliver", async () => {
  assert.equal((await loadStaticFiles(path.join(dir, "not-built"))).size, 0);
});

const scan = (toPort, visitor = "1.1.1.1") =>
  request("POST", "/scan", JSON.stringify({ domain: "127.0.0.1" }), { port: toPort, headers: { "X-Forwarded-For": visitor } });

test("a visitor over the limit gets a 429, others are not affected", async () => {
  const limited = await startServer({ RATE_LIMIT_PER_MINUTE: "2", TRUST_PROXY: "1" });
  const statuses = [];
  for (const visitor of ["1.1.1.1", "1.1.1.1", "1.1.1.1", "2.2.2.2"]) statuses.push((await scan(limited, visitor)).status);
  assert.deepEqual(statuses, [200, 200, 429, 200]);
  assert.equal((await request("GET", "/", undefined, { port: limited })).status, 200);
});

test("without a proxy, a visitor cannot escape the limit by sending X-Forwarded-For", async () => {
  const limited = await startServer({ RATE_LIMIT_PER_MINUTE: "1" });
  assert.equal((await scan(limited, "1.1.1.1")).status, 200);
  assert.equal((await scan(limited, "2.2.2.2")).status, 429);
});

test("there is no limit by default", async () => {
  for (let i = 0; i < 100; i++) assert.equal((await scan(port)).status, 200);
});

test("scans over the concurrency limit get a 503, and finished or broken ones free their place", async () => {
  const limited = await startServer({ MAX_CONCURRENT_SCANS: "1" });
  // a request whose body never ends keeps its place until the connection closes
  const pending = http.request({ host: "127.0.0.1", port: limited, method: "POST", path: "/scan", headers: { "Content-Length": 100 } });
  pending.on("error", () => {});
  pending.write("{");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal((await scan(limited)).status, 503);
  pending.destroy();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal((await scan(limited)).status, 200);
  assert.equal((await scan(limited)).status, 200);
});
