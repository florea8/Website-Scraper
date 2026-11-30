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

// runs the CLI on the domains returned by `pickDomains`; resolves once it has reported `count` of them done
async function scanUntil(t, count, args, pickDomains) {
  const fast = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html", Server: "nginx" });
    res.end("<html></html>");
  });
  const sockets = new Set();
  // never answers; killing the CLI resets its connections, which is expected
  const silent = net.createServer((socket) => sockets.add(socket.on("error", () => {})));
  const domains = pickDomains(`127.0.0.1:${await listen(fast)}`, `127.0.0.1:${await listen(silent)}`);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tech-detector-"));
  const input = path.join(dir, "domains.txt");
  const csv = path.join(dir, "results.csv");
  await fs.writeFile(input, domains.join("\n"));

  const cli = spawn(process.execPath, [cliPath, "--input", input, "--csv", csv, "--timeout", "30000", ...args]);
  t.after(async () => {
    const exited = new Promise((resolve) => cli.once("exit", resolve));
    if (cli.kill()) await exited;
    for (const socket of sockets) socket.destroy();
    fast.close();
    silent.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  let output = "";
  await new Promise((resolve, reject) => {
    cli.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes(`[${count}/${domains.length}]`)) resolve();
    });
    cli.on("exit", () => reject(new Error("CLI exited early")));
    setTimeout(() => reject(new Error(`domain ${count} was not reported in time:\n${output}`)), 10000).unref();
  });
  await new Promise((resolve) => setTimeout(resolve, 200)); // let the CSV stream flush
  return { domains, lines: (await fs.readFile(csv, "utf-8")).trim().split("\n") };
}

test("CSV rows are written as domains finish, before the whole scan ends", async (t) => {
  const { domains, lines } = await scanUntil(t, 1, [], (fast, silent) => [fast, silent]);
  assert.deepEqual(lines, ["domain,technologies_count,technologies,error", `${domains[0]},1,Nginx,`]);
});

test("a slow domain does not hold up the domains other workers can scan", async (t) => {
  const { lines } = await scanUntil(t, 3, ["--concurrency", "2"], (fast, silent) => [
    silent,
    `${fast}/a`,
    `${fast}/b`,
    `${fast}/c`,
  ]);
  assert.equal(lines.length, 4); // the header and the three fast domains
});
