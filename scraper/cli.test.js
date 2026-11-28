import { test } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import net from "net";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { fileURLToPath } from "url";

const cliPath = fileURLToPath(new URL("./index.js", import.meta.url));

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

test("CSV rows are written as domains finish, before the whole scan ends", async (t) => {
  const fast = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html", Server: "nginx" });
    res.end("<html></html>");
  });
  const sockets = new Set();
  const silent = net.createServer((socket) => sockets.add(socket)); // never answers
  const fastPort = await listen(fast);
  const silentPort = await listen(silent);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tech-detector-"));
  const input = path.join(dir, "domains.txt");
  const csv = path.join(dir, "results.csv");
  await fs.writeFile(input, `127.0.0.1:${fastPort}\n127.0.0.1:${silentPort}\n`);

  const cli = spawn(process.execPath, [cliPath, "--input", input, "--csv", csv, "--timeout", "30000"]);
  t.after(async () => {
    cli.kill();
    for (const socket of sockets) socket.destroy();
    fast.close();
    silent.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  // wait until the fast domain is reported done; the silent one keeps the scan running
  await new Promise((resolve, reject) => {
    cli.stdout.on("data", (chunk) => chunk.toString().includes("[1/2]") && resolve());
    cli.on("exit", () => reject(new Error("CLI exited before the first result")));
  });
  await new Promise((resolve) => setTimeout(resolve, 200)); // let the stream flush

  const lines = (await fs.readFile(csv, "utf-8")).trim().split("\n");
  assert.equal(lines[0], "domain,technologies_count,technologies,error");
  assert.equal(lines[1], `127.0.0.1:${fastPort},1,Nginx,`);
});
