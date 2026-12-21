import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { createLoopWatch } from "../src/loop-watch.js";
import { busiestStack } from "../src/loop-watch-worker.js";
import { startRecoveryHeartbeat } from "../src/recovery-health.js";
import { finishScan, scanCount, scanReport, scanStep, startScan } from "../src/scan-report.js";

const watcher = `
  const { workerData } = require("node:worker_threads");
  import(workerData.url).then(({ watchMainLoop }) => watchMainLoop(workerData.watch));
  setInterval(() => {}, 1000);`;

function waitForAnotherProgram(ms) {
  execFileSync(process.execPath, ["-e", `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms})`]);
}
function readTheSameFileForever(ms) {
  // Not Date.now(): the build machine's clock is set forward by seconds at a time.
  for (const start = performance.now(); performance.now() - start < ms;) fs.readFileSync(import.meta.filename);
}

test("a frozen loop is named by the thread watching it, whether it works or waits", async (t) => {
  // A sample takes a second once the freeze ends, and a busy build machine adds to
  // that: 1200 here left it 200 ms and failed a release build (2026-12-18).
  const watch = createLoopWatch({ beatMs: 100, lateMs: 400, answerMs: 4000 });
  const attached = watch.attach();
  const worker = new Worker(watcher, { eval: true, transferList: [attached.port], workerData: { url: new URL("../src/loop-watch-worker.js", import.meta.url).href, watch: attached } });
  t.after(() => { watch.stop(); return worker.terminate(); });
  for (let i = 0; i < 100 && !watch.awakeMs(); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  for (const freeze of [readTheSameFileForever, waitForAnotherProgram]) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    watch.awakeMs();
    freeze(1800);
    assert.ok(watch.awakeMs() >= 800, "the thread ran on through the freeze");
    // V8 may fold the function itself into its caller, so the file is what is sure.
    const samples = Object.values(await watch.samples());
    assert.ok(samples.flat().some((frame) => frame.includes(" loop-watch.test.mjs:")), `${freeze.name} is traced to this file: ${JSON.stringify(samples)}`);
  }
  // A busy build machine can hold this loop up for 400 ms by itself, and that is
  // rightly sampled (2026-12-19). A loop that is left to run has a quiet spell.
  let quiet;
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    quiet = await watch.samples();
    if (!Object.keys(quiet).length) break;
  }
  assert.deepEqual(quiet, {}, "a loop that runs is not sampled");
});

test("the busiest stack is the one most samples share, without the profiler's own entries", () => {
  const frame = (functionName, url = "", lineNumber = -1) => ({ functionName, url, lineNumber });
  assert.deepEqual(busiestStack({
    nodes: [{ id: 1, callFrame: frame("(root)"), children: [2, 3] }, { id: 2, callFrame: frame("(idle)") },
      { id: 3, callFrame: frame("", "file:///C:/Users/someone/relay/src/a.js", 9), children: [4] }, { id: 4, callFrame: frame("read", "C:\\Users\\someone\\relay\\src\\b.js", 4) }],
    samples: [2, 2, 2, 2, 4, 4, 3],
  }), ["read b.js:5", "anonymous a.js:10"]);
  assert.deepEqual(busiestStack({}), []);
});

test("a freeze that used no processor time is reported with what ran; a sleeping computer is not", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-loop-watch-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  let clock = 50_000_000, tick, awake = 0;
  const blocked = [];
  const loopWatch = { awakeMs: () => awake, samples: async () => ({ at10s: ["execFileSync", "lookUpProcesses"] }) };
  startRecoveryHeartbeat({ homeDir, now: () => clock, slept: () => null, cpuMs: () => 0, loopWatch, work: () => ({ running: ["agent-sessions"] }),
    recordBlocked: (event) => blocked.push(event), setIntervalImpl: (fn) => { tick = fn; return { unref() {} }; } });
  clock += 5_000; awake = 5_000; tick();
  clock += 8 * 60 * 60_000; awake = 4_000; tick();
  clock += 36_000; awake = 35_000; tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(blocked.length, 1, "the night's sleep is not a freeze");
  assert.equal(blocked[0].elapsedMs, 36_000);
  assert.deepEqual(blocked[0].evidence, { cpuMs: 0, watchedMs: 35_000, running: ["agent-sessions"], at10s: ["execFileSync", "lookUpProcesses"] });
});

test("the scan report names the step in hand and keeps nested times apart", async () => {
  startScan();
  let during;
  await scanStep("claude", async () => {
    await scanStep("claudeFiles", async () => { scanCount("claudeFiles", 3); during = scanReport(); await new Promise((resolve) => setTimeout(resolve, 30)); });
    assert.equal(scanReport().step, "claude");
  });
  finishScan();
  assert.equal(during.step, "claudeFiles");
  assert.equal(during.finished, false);
  const { finished, step, claudeMs, claudeFilesMs, claudeFiles } = scanReport();
  assert.deepEqual([finished, step, claudeFiles], [true, undefined, 3]);
  assert.ok(claudeMs >= claudeFilesMs && claudeFilesMs >= 20);
});
