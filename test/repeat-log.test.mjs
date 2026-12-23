import test from "node:test";
import assert from "node:assert/strict";
import { quietRepeats } from "../src/repeat-log.js";

function setup(options = {}) {
  let clock = 1_000_000;
  const lines = [];
  return { lines, log: quietRepeats((m) => lines.push(m), { everyMs: 600_000, now: () => clock, ...options }), tick: (ms) => { clock += ms; } };
}

test("a day offline writes one line per window, and says how many it stands for", () => {
  const { lines, log, tick } = setup();
  for (let i = 0; i < 300; i += 1) { log("ordinary Relay inbox polling failed: fetch failed"); tick(4000); }
  assert.equal(lines.length, 2);
  assert.equal(lines[0], "ordinary Relay inbox polling failed: fetch failed");
  assert.match(lines[1], /\(and 149 more like this since the last line\)$/);
});

test("a different failure is written at once, and ordinary lines are never held", () => {
  const { lines, log } = setup();
  log("inbox polling failed: fetch failed");
  log("inbox polling failed: HTTP 500");
  log("staged ordinary Relay from Ada: Plan");
  log("staged ordinary Relay from Ada: Plan");
  assert.equal(lines.length, 4);
});

test("a clock set back does not silence a failure", () => {
  const { lines, log, tick } = setup();
  log("polling failed"); tick(-900_000); log("polling failed");
  assert.equal(lines.length, 2);
});
