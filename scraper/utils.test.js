import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeDomain, parseDomains } from "./utils.js";

test("normalizeDomain ignores the case of the host but keeps the case of the path", () => {
  assert.equal(normalizeDomain("HTTPS://Example.COM/"), "example.com");
  assert.equal(normalizeDomain("Example.com/Some/Path"), "example.com/Some/Path");
});

test("parseDomains skips blank lines, comments and duplicates", () => {
  const text = "# my sites\r\nexample.com\r\n\r\n  # Indented comment\nEXAMPLE.com\nhttps://b.com/,extra column\n";
  assert.deepEqual(parseDomains(text), ["example.com", "b.com"]);
});

test("parseDomains returns nothing for text without domains", () => {
  assert.deepEqual(parseDomains(" \n#only a comment\n,\n"), []);
});
