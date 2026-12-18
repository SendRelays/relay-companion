import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createWindowWatch, claimReopen, REOPEN_LIMIT, REOPEN_WINDOW_MS } = require("../overlay/window-watch.cjs");

function fixture() {
  let clock = 0, cpu = 100;
  const events = [], timers = new Set();
  const watch = createWindowWatch({ now: () => clock, record: (event) => events.push(event),
    sample: () => ({ windowCpuMs: cpu, visible: true }),
    setTimeoutImpl: (run) => { timers.add(run); return run; }, clearTimeoutImpl: (run) => timers.delete(run) });
  const pending = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { ask: () => promise, resolve }; };
  return { watch, events, timers, pending, pass: (ms, spent = 0) => { clock += ms; cpu += spent; } };
}

test("a late answer records how long it took and what the window spent; a prompt one records nothing", async () => {
  const f = fixture();
  assert.equal(await f.watch.ask(async () => true), true);
  assert.deepEqual(f.events, []);
  const slow = f.pending();
  const answer = f.watch.ask(slow.ask);
  assert.equal(f.watch.ask(() => assert.fail("a window that is behind is not asked twice")), answer);
  await Promise.resolve();
  f.pass(12_000, 40);
  slow.resolve(true);
  assert.equal(await answer, true);
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0].elapsedMs, 12_000);
  assert.equal(f.events[0].evidence.windowCpuMs, 40);
  assert.equal(f.events[0].evidence.stillFrozen, false);
  assert.equal(f.timers.size, 0);
});

test("a window that has not answered is reported while it lasts, and sleep is not held against it", async () => {
  const f = fixture();
  void f.watch.ask(f.pending().ask);
  f.pass(60_000);
  for (const run of f.timers) run();
  assert.equal(f.events[0].evidence.stillFrozen, true);

  const asleep = fixture(), slow = asleep.pending();
  const answer = asleep.watch.ask(slow.ask);
  asleep.pass(3_600_000);
  asleep.watch.reset();
  slow.resolve(true);
  await answer;
  assert.deepEqual(asleep.events, []);
});

test("a lost window comes back a few times, then is left to recovery until it has been quiet", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-window-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "home", "window-reopens.json");
  for (let i = 0; i < REOPEN_LIMIT; i++) assert.equal(claimReopen(file, { now: 1000 + i }), true);
  assert.equal(claimReopen(file, { now: 2000 }), false);
  assert.equal(claimReopen(file, { now: 2000 + REOPEN_WINDOW_MS }), true);
});
