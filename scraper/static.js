import fs from "fs/promises";
import path from "path";

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

// reads a folder into a URL → { body, type } map, empty when the folder does not exist.
// Requests are only looked up in this map and never turned into file paths,
// so a URL like /../package.json can't reach anything outside the folder.
export async function loadStaticFiles(dir) {
  const files = new Map();
  let entries;
  try {
    entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return files;
    throw error;
  }
  for (const entry of entries.filter((e) => e.isFile())) {
    const filePath = path.join(entry.parentPath, entry.name);
    const url = `/${path.relative(dir, filePath).split(path.sep).join("/")}`;
    const type = CONTENT_TYPES[path.extname(entry.name)] ?? "application/octet-stream";
    files.set(url, { body: await fs.readFile(filePath), type });
  }
  if (files.has("/index.html")) files.set("/", files.get("/index.html"));
  return files;
}
