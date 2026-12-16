// Two installers, one release: the second steps back while the first one's
// download moves, continues it when it is stuck or dead, and installs nothing
// over it. Real processes hold the download here; only the clock is moved.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { installSignedRuntimeCandidate } from "../src/canonical-updater.js";

const require = createRequire(import.meta.url);
const { prepareResumableArtifact, stageVerifiedRuntime } = require("../bootstrap/relay-setup.cjs");
const { judgeDownload, watchDownload, stopStuckDownload, stopStuckInstaller, inFlightTransaction, DOWNLOAD_IN_PROGRESS,
  DOWNLOAD_STALL_MS, DOWNLOAD_SILENT_TRUST_MS } = require("../bootstrap/recovery-transaction.cjs");
const { launch, nativeProcessIdentity, processAlive, write } = require("../bootstrap/recovery-launcher.cjs");
const SETUP = require.resolve("../bootstrap/relay-setup.cjs");

const artifact = { bytes: 1000, sha512: `sha512-${crypto.createHash("sha512").update("release").digest("base64")}`, url: "https://api.sendrelays.com/v1/x" };
const version = "0.1.700";
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const REQUEST = "11111111-1111-1111-1111-111111111111", RUN = "22222222-2222-2222-2222-222222222222";

function home(t) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-download-hold-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return homeDir;
}
// Another process takes the download, leaves 400 bytes, and then either keeps
// reporting (moving), freezes with its event loop blocked, or exits.
async function installer(t, homeDir, { then, owner = {} }) {
  const source = `const fs = require("node:fs");
    const { prepareResumableArtifact } = require(${JSON.stringify(SETUP)});
    const held = prepareResumableArtifact(${JSON.stringify({ homeDir, version, artifact, owner })});
    if (!held.ok) { console.log(JSON.stringify({ ok: false, reason: held.reason })); process.exit(0); }
    fs.writeFileSync(held.file, Buffer.alloc(400));
    console.log(JSON.stringify({ ok: true, file: held.file }));
    ${then === "freeze" ? "setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0), 50);"
      : then === "exit" ? "process.exit(0);" : then === "hold" ? "setInterval(() => {}, 1000);" : "setInterval(() => held.report({ receivedBytes: 500 }), 100);"}`;
  const child = spawn(process.execPath, ["-e", source], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  child.exited = new Promise(resolve => child.once("exit", resolve));
  t.after(async () => { child.kill("SIGKILL"); await child.exited; });
  const line = await new Promise((resolve, reject) => {
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; if (text.includes("\n")) resolve(text); });
    child.once("exit", code => text ? resolve(text) : reject(new Error(`installer exited ${code} without a word`)));
  });
  if (then === "freeze") await new Promise(resolve => setTimeout(resolve, 300));
  return { child, pid: child.pid, ...JSON.parse(line) };
}
// The clock of someone looking long after the last sign of life, and a short watch.
const later = { now: () => Date.now() + DOWNLOAD_STALL_MS + 1000, pollMs: 100, polls: 5 };
// Staging that stops at the first byte it would fetch, saying where it would start.
function staging(homeDir, options = {}) {
  const downloads = [], lines = [];
  const run = stageVerifiedRuntime({ version, platformKey: "win32-x64", destination: path.join(homeDir, "out", "release"), homeDir,
    log: line => lines.push(line), fetchManifest: async () => Buffer.from("{}"), parseManifest: () => ({ artifact }),
    download: async (_url, file, _artifact, { resume }) => { downloads.push({ file, resume, from: fs.existsSync(file) ? fs.statSync(file).size : 0 }); throw new Error("stop-here"); }, ...options });
  return { run, downloads, lines };
}

test("of several installers starting in the same instant, exactly one gets the download", async t => {
  const homeDir = home(t);
  const all = await Promise.all(Array.from({ length: 5 }, () => installer(t, homeDir, { then: "hold" })));
  assert.equal(all.filter(one => one.ok).length, 1, JSON.stringify(all.map(({ ok, reason }) => ({ ok, reason }))));
  for (const lost of all.filter(one => !one.ok)) assert.match(lost.reason, /^partial-(in-use|claim-busy)$/);
});

test("a second background installer steps back from a moving download; a person's own setup still downloads its own copy", async t => {
  const homeDir = home(t), first = await installer(t, homeDir, { then: "move" });
  // Looked at with a clock four minutes ahead it seems silent; one report,
  // written at most every five seconds, clears it.
  const second = staging(homeDir, { whenInUse: "step-back", holds: { ...later, polls: 150 } });
  await assert.rejects(second.run, error => error.code === DOWNLOAD_IN_PROGRESS && error.holderPid === first.pid && /already downloading 0\.1\.700/.test(error.message));
  assert.deepEqual(second.downloads, [], "not one byte is fetched twice");
  assert.equal(processAlive(first.pid), true);
  assert.deepEqual(fs.readdirSync(path.join(homeDir, "out")), [], "nothing is left behind");
  const setup = staging(homeDir);
  await assert.rejects(setup.run, /stop-here/);
  assert.equal(setup.downloads[0].resume, false);
  assert.notEqual(setup.downloads[0].file, first.file, "never two writers on one file");
  const result = await installSignedRuntimeCandidate({ stagingRoot: "x", version, stage: async options => {
    assert.equal(options.whenInUse, "step-back");
    throw Object.assign(new Error("busy"), { code: DOWNLOAD_IN_PROGRESS });
  } });
  assert.deepEqual(result, { ok: false, reason: "download-in-progress", detail: "busy" });
});

test("a frozen download is stopped and continued from the bytes it left", async t => {
  const homeDir = home(t), status = path.join(homeDir, ".relay", "recovery", "status.json");
  write(status, { schema: 1, runId: RUN, status: "downloading", ok: true, launcherVersion: "0.1.679" });
  const first = await installer(t, homeDir, { then: "freeze", owner: { role: "recovery", runId: RUN } });
  const second = staging(homeDir, { whenInUse: "step-back", holds: later });
  await assert.rejects(second.run, /stop-here/);
  assert.equal(processAlive(first.pid), false, "the frozen process is gone before its file is touched");
  assert.equal(second.downloads[0].resume, true);
  assert.equal(second.downloads[0].from, 400, "the bytes already fetched are kept");
  assert.ok(second.lines.some(line => line.includes(`Took over a stuck download from Relay process ${first.pid}`)), second.lines.join("\n"));
  const report = read(status);
  assert.equal(report.ok, false);
  assert.match(report.lastError, /download stalled/);
});

test("a download whose process died is continued at once", async t => {
  const homeDir = home(t), first = await installer(t, homeDir, { then: "exit" });
  await first.child.exited;
  const second = staging(homeDir, { whenInUse: "step-back" });
  await assert.rejects(second.run, /stop-here/);
  assert.equal(second.downloads[0].from, 400);
});

test("silence is judged by the clock first and by watching second, and never for ever", async () => {
  const at = 1_000_000_000, holder = { schema: 2, pid: process.pid, nonce: "a", at, activityAt: at, phase: "downloading" };
  const judge = (change, now) => judgeDownload({ ...holder, ...change }, { now: () => now, alive: () => true, identity: () => "mine" });
  assert.equal(judge({}, at + DOWNLOAD_STALL_MS - 1), "moving");
  assert.equal(judge({}, at + DOWNLOAD_STALL_MS), "silent");
  assert.equal(judge({ phase: "installing" }, at + DOWNLOAD_STALL_MS * 3), "moving", "unpacking says nothing and is not stuck");
  assert.equal(judge({ phase: "installing" }, at + DOWNLOAD_SILENT_TRUST_MS), "unknown");
  assert.equal(judge({ activityAt: undefined, phase: undefined }, at + DOWNLOAD_STALL_MS * 3), "moving", "a record from an older release");
  assert.equal(judge({ activityAt: undefined, phase: undefined }, at + DOWNLOAD_SILENT_TRUST_MS), "unknown");
  assert.equal(judge({ processIdentity: "someone-else" }, at), "free", "the number now belongs to another program");
  assert.equal(judgeDownload(null), "free");
});

test("a computer waking from sleep does not mistake a healthy download for a stuck one", async t => {
  const file = path.join(home(t), "x.partial.lock"), at = 1_000_000_000;
  const holder = { schema: 2, pid: process.pid, nonce: "a", at, activityAt: at, phase: "downloading" };
  write(file, holder);
  let polls = 0;
  const verdict = await watchDownload(file, { now: () => at + 3_600_000, sleep: async () => { if (++polls === 20) write(file, { ...holder, activityAt: at + 3_600_000 }); } });
  assert.equal(verdict, "moving");
  assert.equal(polls, 20, "it is given the two minutes a real retry can take");
});

test("a PC too slow to answer at first still records who holds the download, so it can be stopped later", async t => {
  // 2026-12-16: PowerShell needed 15 seconds to start, so the holder could not
  // be named within 5 and a frozen download was left alone.
  const held = prepareResumableArtifact({ homeDir: home(t), version, artifact, identity: () => "" });
  assert.equal(held.ok, true);
  assert.equal(read(`${held.file}.lock`).processIdentity, nativeProcessIdentity(process.pid));
  held.release();
});

test("only the exact process that wrote the record is ever stopped", async () => {
  const killed = [], options = { homeDir: os.tmpdir(), alive: () => true, sleep: async () => {}, kill: pid => killed.push(pid) };
  const holder = { pid: process.pid + 100_000, processIdentity: "born-then" };
  assert.equal(await stopStuckDownload(holder, { ...options, identity: () => "born-later" }), false);
  assert.equal(await stopStuckDownload(holder, { ...options, identity: () => "" }), false, "unreadable is not a match");
  assert.equal(await stopStuckDownload({ ...holder, processIdentity: null }, { ...options, identity: () => "" }), false);
  assert.equal(await stopStuckDownload({ ...holder, pid: process.pid }, { ...options, identity: () => "born-then" }), false);
  assert.deepEqual(killed, []);
  assert.equal(await stopStuckDownload(holder, { ...options, identity: () => "born-then" }), false, "still running: its file stays its own");
  assert.deepEqual(killed, [holder.pid]);
});

test("an updater frozen while it owns the install lock is stopped and its attempt is not a failed release", async t => {
  const homeDir = home(t), runtime = path.join(homeDir, ".relay", "runtime");
  const first = await installer(t, homeDir, { then: "freeze", owner: { role: "updater", requestId: REQUEST } });
  const identity = nativeProcessIdentity(first.pid), request = path.join(runtime, "update-requests", `${REQUEST}.json`);
  write(path.join(runtime, "transaction.lock", "owner.json"), { pid: first.pid, createdAt: Date.now(), processIdentity: identity });
  write(request, { schema: 1, requestId: REQUEST, state: "admitted", workerPid: first.pid, admittedAt: Date.now(), version });
  assert.equal(await stopStuckInstaller({ homeDir, pid: first.pid }), false, "seconds of silence are nothing");
  assert.equal(inFlightTransaction({ homeDir })?.pid, first.pid);
  assert.equal(await stopStuckInstaller({ homeDir, pid: first.pid, ...later }), true);
  assert.equal(inFlightTransaction({ homeDir }), null, "nobody owns the install any more");
  assert.equal(read(request).result.reason, "download-stalled");
});

test("a recovery engine whose frozen download was taken over is not shelved", async t => {
  const root = home(t);
  const pointer = { schema: 1, version: "0.1.679", bundle: path.join(root, "versions", "a".repeat(64)), node: path.join(root, "node", "owned", "node") };
  write(path.join(root, "current.json"), pointer);
  let runs = 0;
  const result = await launch({ root, run: async (_pointer, { runId }) => {
    runs += 1;
    write(path.join(root, "status.json"), { runId, launcherVersion: "0.1.679", checkedAt: Date.now() + 1, ok: false, status: "failed",
      lastError: "download stalled; another Relay process stopped it and is continuing from the same bytes" });
    return { ok: false, reason: "exit" };
  } });
  assert.equal(runs, 1);
  assert.equal(result.status, "runner-error");
  assert.equal(read(path.join(root, "launcher-status.json")).failedBundle, undefined);
});
