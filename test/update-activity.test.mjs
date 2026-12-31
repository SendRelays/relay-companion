import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { beginCall, drainCalls, activeCalls } from "../bootstrap/update-activity.cjs";

test("activation drains admitted calls and blocks new calls until the barrier is released", async t => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-drain-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const releaseCall = beginCall({ homeDir });
  const releaseDrain = await drainCalls({ homeDir, sleep: async () => {
    assert.throws(() => beginCall({ homeDir }), /updating/);
    releaseCall();
  } });
  assert.throws(() => beginCall({ homeDir }), /updating/);
  releaseDrain();
  beginCall({ homeDir })();
});

test("an update that was cut off does not block calls once its process number belongs to something else", t => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-drain-"));
  // Stands for whatever the system gave the dead updater's number to.
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  t.after(() => { other.kill(); fs.rmSync(homeDir, { recursive: true, force: true }); });
  const activity = path.join(homeDir, ".relay", "recovery", "activity"), drain = path.join(activity, "drain.json");
  fs.mkdirSync(activity, { recursive: true });
  const anHourAgo = Date.now() - 3_600_000;
  fs.writeFileSync(drain, JSON.stringify({ pid: other.pid, ownerStartedAt: anHourAgo, nonce: "a" }));
  beginCall({ homeDir })();
  // What earlier versions left behind says no start; the file's own time does.
  fs.writeFileSync(drain, JSON.stringify({ pid: other.pid, nonce: "a" }));
  fs.utimesSync(drain, anHourAgo / 1000, anHourAgo / 1000);
  beginCall({ homeDir })();
  // An updater that is still at work, of either version, still holds calls back.
  fs.writeFileSync(drain, JSON.stringify({ pid: process.pid, nonce: "a" }));
  assert.throws(() => beginCall({ homeDir }), /updating/);
});

test("a long call defers activation without being killed or replayed", async t => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-drain-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const release = beginCall({ homeDir });
  await assert.rejects(drainCalls({ homeDir, attempts: 1, sleep: async () => {} }), /still active/);
  beginCall({ homeDir })();
  release();
});

test("an unreadable work owner cannot be treated as proof of idle", async t => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-drain-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  beginCall({ homeDir })();
  const file = path.join(homeDir, ".relay", "recovery", "activity", "call-bad.json");
  fs.writeFileSync(file, JSON.stringify({ pid: "unknown" }));
  assert.equal(activeCalls({ homeDir }), null);
  await assert.rejects(drainCalls({ homeDir, attempts: 1, sleep: async () => {} }), /still active/);
  assert.equal(fs.existsSync(file), true);
});
