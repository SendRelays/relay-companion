// The pill's freeze log holds freezes, not the once-a-second frames Chromium
// gives a window nobody can see.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const html = fs.readFileSync(new URL("../overlay/inbox.html", import.meta.url), "utf8");
const from = html.indexOf("  function frameStallFilter(");
const source = html.slice(from, html.indexOf("\n  }", from) + 4);
const frameStallFilter = new Function(`"use strict"; ${source}; return frameStallFilter;`)();
const reported = (gaps) => {
  const out = [];
  const seen = frameStallFilter((details) => out.push(details), 250);
  for (const gap of gaps) seen(gap, () => gap);
  return out;
};

test("an hour behind a dark screen reports nothing", () => {
  assert.deepEqual(reported([16, ...Array.from({ length: 3600 }, (_, i) => 1000 + (i % 5)), 16, 16]), []);
});
test("freezes are still reported, a lone one of a second too", () => {
  assert.deepEqual(reported([16, 400, 16, 1003, 16, 5200, 16]), [400, 1003, 5200]);
  assert.deepEqual(reported([1000, 1001, 1002, 3000, 16]), [3000]);
});
