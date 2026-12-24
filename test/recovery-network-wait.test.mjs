// A patchy connection must not make Relay restart itself (2026-12-11): the
// service loop keeps ticking while a network call is out, a not-ready answer
// says why, and the recovery check holds off while the only fault is a loop
// waiting on a connection that is failing. A stall the network cannot explain
// is still restarted.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createDaemonProgress } = require("../bootstrap/daemon-progress.cjs");
const { startRecoveryResponder, requestProbe } = require("../bootstrap/recovery-probe.cjs");
const { waitingOnNetwork, NETWORK_WAIT_MAX_STALL_MS } = require("../bootstrap/recovery-runner.cjs");

test("a stalled loop says how long and what it was waiting on", async () => {
  let clock = 1_000_000;
  const health = createDaemonProgress({ packageRoot: "/p", version: "1.0.0", now: () => clock, persist() {} });
  assert.deepEqual(health.readiness(), { ok: false, reason: "loop-not-started:starting" });
  health.advance("running");
  assert.deepEqual(health.readiness(), { ok: true });
  let release;
  const waiting = health.during("follow-account", () => new Promise((resolve) => { release = resolve; }));
  clock += 75_000;
  assert.deepEqual(health.readiness(), { ok: false, reason: "loop-stalled:75s:running:follow-account" });
  release();
  await waiting;
  assert.deepEqual(health.readiness(), { ok: false, reason: "loop-stalled:75s:running" });
});

test("a not-ready probe answer carries its reason to the checker", async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-probe-reason-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const target = { packageRoot: "/p", version: "1.0.0" };
  let answer = { ok: false, reason: "loop-stalled:80s:running" };
  const responder = await startRecoveryResponder({ role: "daemon", ...target, homeDir, ready: () => answer });
  t.after(() => responder.stop());
  assert.equal((await requestProbe("daemon", target, { homeDir, timeoutMs: 2000 })).reason, "daemon-not-ready:loop-stalled:80s:running");
  answer = false;
  assert.equal((await requestProbe("daemon", target, { homeDir, timeoutMs: 2000 })).reason, "daemon-not-ready:not-ready");
  answer = { ok: false, reason: "has spaces; and; more" };
  assert.equal((await requestProbe("daemon", target, { homeDir, timeoutMs: 2000 })).reason, "daemon-not-ready:unspecified");
  answer = true;
  const ok = await requestProbe("daemon", target, { homeDir, timeoutMs: 2000 });
  assert.equal(ok.ok, true);
  assert.equal(ok.reason, undefined);
});

test("recovery holds off only for a daemon loop waiting while Relay cannot be reached", () => {
  const at = Date.parse("2026-12-11T18:42:00Z");
  const failing = { connection: { failingSince: "2026-12-11T18:39:00Z", lastFailureAt: "2026-12-11T18:41:50Z" } };
  const recent = { connection: { failingSince: null, lastFailureAt: "2026-12-11T18:40:30Z" } };
  const healthy = { connection: { failingSince: null, lastFailureAt: "2026-12-11T17:27:47Z" } };
  const stalled = (seconds, pill = null) => ({ probeFailure: { daemon: `daemon-not-ready:loop-stalled:${seconds}s:running`, pill } });
  assert.equal(waitingOnNetwork(stalled(90), failing, at), true);
  assert.equal(waitingOnNetwork(stalled(90), recent, at), true);
  assert.equal(waitingOnNetwork(stalled(90), healthy, at), false, "a stall with a working connection is stuck");
  assert.equal(waitingOnNetwork(stalled(NETWORK_WAIT_MAX_STALL_MS / 1000 + 1), failing, at), false, "too long to be a network wait");
  assert.equal(waitingOnNetwork(stalled(90, "pill-not-ready:renderer-not-loaded"), failing, at), false, "a frozen pill is restarted");
  assert.equal(waitingOnNetwork({ probeFailure: { daemon: "daemon-probe-timeout", pill: null } }, failing, at), false, "no answer at all is not a wait");
  assert.equal(waitingOnNetwork({ reason: "runtime-did-not-stay-responsive" }, failing, at), false);
});

test("the service loop keeps ticking while the account refresh hangs", async () => {
  const { runReceiverLoop } = await import("../src/task-daemon.js");
  const health = createDaemonProgress({ packageRoot: "/test", version: "1.0.0", persist() {} });
  const client = { token: "test", url: "https://example.invalid", accountDrift: () => ({ status: "same" }) };
  let refreshes = 0;
  let cycles = 0;
  const realNow = Date.now;
  // Every cycle is past the five-minute refresh time.
  let fakeNow = realNow();
  Date.now = () => fakeNow;
  try {
    await runReceiverLoop({ client, me: { user: { id: "u", email: "u@example.com" } }, health,
      getFeatures: () => ({}), refreshFeatures: () => { refreshes += 1; return new Promise(() => {}); },
      followAccount: async () => null, makeClient: () => client,
      sessionTick: async () => {}, attachments: async () => {}, completionWakes: async () => {},
      stop: () => cycles === 4,
      sleep: async () => { cycles += 1; fakeNow += 6 * 60_000; await new Promise((resolve) => setImmediate(resolve)); },
    });
  } finally {
    Date.now = realNow;
  }
  assert.equal(cycles, 4, "the loop did not wait on the hung refresh");
  assert.equal(refreshes, 1, "one refresh at a time");
  assert.equal(health.snapshot().sequence, 4);
});

test("a minimised full app starts closed after a restart", () => {
  const main = fs.readFileSync(new URL("../overlay/main.cjs", import.meta.url), "utf8");
  assert.match(main, /if \(overlayPrefs\.minimizedAway === true\) dismissed = true;/);
  assert.match(main, /win\.on\("minimize", \(\) => \{\s*if \(!inFullApp\(\) \|\| minimizedAway\) return;\s*minimizedAway = true;\s*writeOverlayPrefs\(\);/);
  assert.match(main, /win\.on\("restore", \(\) => \{\s*if \(!minimizedAway\) return;\s*minimizedAway = false;/);
  assert.match(main, /dismissed: dismissed \|\| quittingRelay,\n\s+minimizedAway,\n\s+attentionLatched,/, "saved with the other visibility state");
  assert.match(main, /ready: async \(\) => \{[\s\S]*?reason: "renderer-not-listening"[\s\S]*?reason: "renderer-not-loaded"/);
});
