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
let server;
let port;

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "tech-detector-"));
  const client = path.join(dir, "dist");
  await fs.mkdir(path.join(client, "assets"), { recursive: true });
  await fs.writeFile(path.join(client, "index.html"), "<h1>UI</h1>");
  await fs.writeFile(path.join(client, "assets", "app.js"), "run()");
  await fs.writeFile(path.join(dir, "secret.txt"), "secret");

  const serverPath = fileURLToPath(new URL("./server.js", import.meta.url));
  server = spawn(process.execPath, [serverPath], { env: { ...process.env, PORT: "0", CLIENT_DIR: client } });
  port = await new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (chunk) => {
      output += chunk;
      const match = /localhost:(\d+)\n/.exec(output);
      if (match) resolve(match[1]);
    });
    server.on("exit", () => reject(new Error("server exited early")));
  });
});

after(async () => {
  const exited = new Promise((resolve) => server.once("exit", resolve));
  if (server.kill()) await exited;
  await fs.rm(dir, { recursive: true, force: true });
});

// unlike fetch, http.request sends the path as it is, without resolving ".."
function request(method, url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: url }, (res) => {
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
