import { test } from "node:test";
import assert from "node:assert/strict";
import { addImplied, implications } from "./implications.js";
import signatures from "./signatures.js";

test("implications are followed in chains, with a category and proof", () => {
  const woo = { name: "WooCommerce", category: "E-commerce", proof: "html" };
  assert.deepEqual(addImplied([woo]), [
    woo,
    { name: "WordPress", category: "CMS", proof: "implied by WooCommerce" },
    { name: "PHP", category: "Backend", proof: "implied by WordPress" },
  ]);
});

test("directly detected technologies keep their own proof and are not repeated", () => {
  const detected = [
    { name: "Next.js", category: "JavaScript Framework", proof: "html" },
    { name: "React", category: "JavaScript Framework", proof: "script" },
  ];
  assert.deepEqual(addImplied(detected), detected);
});

test("every technology in the implications table exists in the signatures", () => {
  const known = new Set(signatures.map((s) => s.name));
  for (const name of Object.entries(implications).flat(2)) assert.ok(known.has(name), name);
});
