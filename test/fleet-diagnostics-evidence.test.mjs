import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { reportOwnFailure } from "../src/activation-entry.js";

const require = createRequire(import.meta.url);
const diagnostics = require("../bootstrap/diagnostics.cjs");
const reporter = require("../bootstrap/diagnostics-reporter.cjs");
const evidence = require("../bootstrap/diagnostic-evidence.cjs");

function device() {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-evidence-"));
  fs.mkdirSync(path.join(homeDir, ".relay", "recovery"), { recursive: true });
  fs.writeFileSync(path.join(homeDir, ".relay", "config.json"), JSON.stringify({ user: { id: "usr_e" }, deviceId: "dev_e", updateChannel: "dev", apiUrl: "https://dev-api.sendrelays.com" }));
  return homeDir;
}

test("a failed event keeps the error text, the evidence and the machine's state; a success carries none of it", () => {
  const homeDir = device();
  const error = Object.assign(new Error("spawn powershell.exe ETIMEDOUT"), { stderr: "Get-CimInstance : Quota violation" });
  diagnostics.record({ component: "collector", stage: "process-query", outcome: "failed", code: error, evidence: { exitCode: null, timedOut: true } }, { homeDir });
  diagnostics.record({ component: "updater", stage: "discovery", outcome: "succeeded" }, { homeDir });
  const scope = diagnostics.configIdentity(homeDir).scope;
  const [failed, ok] = diagnostics.events(homeDir, scope).map((item) => item.value);
  assert.match(failed.error, /ETIMEDOUT \| Get-CimInstance : Quota violation/);
  assert.deepEqual(failed.evidence, { exitCode: null, timedOut: true });
  assert.equal(typeof failed.machine.freeMemoryMB, "number");
  assert.equal(ok.error, undefined); assert.equal(ok.machine, undefined); assert.equal(ok.evidence, undefined);
});

test("a bare code is not repeated as error text, and evidence never takes a path or command line it was not given", () => {
  assert.equal(evidence.errorText("exact-root-health-failed"), undefined);
  assert.equal(evidence.errorText("could not start: token=dev_aaaaaaaaaaaaaaaaaaaa"), "could not start: token=[credential]");
  assert.deepEqual(evidence.evidence({ ok: false, "bad key": 1, nested: { deep: { x: 1 }, count: 2 }, fn() {} }), { ok: false, nested: { count: 2 } });
});

test("the reporter sends a log extract after a serious failure, at most hourly, and at once when staff ask", async () => {
  const homeDir = device();
  fs.writeFileSync(path.join(homeDir, ".relay", "update.log"), "[relay-update] canonical update failed at activate: exact-root-health-failed\n");
  const scope = diagnostics.configIdentity(homeDir).scope;
  const authorization = { origin: "https://dev-api.sendrelays.com", token: "dgt_a.b" };
  const stateFile = path.join(homeDir, ".relay", "diagnostics", scope, "upload.json");
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200, body: { cancel() {} } }; };
  let now = 1_800_000_000_000;
  const args = (logsRequested = false) => ({ homeDir, now: () => now, fetchImpl, authorization, identity: { scope }, logsRequested, stateFile });

  assert.equal(await reporter.sendLogs(args()), null, "nothing asked, nothing sent");
  diagnostics.record({ component: "updater", stage: "activation", outcome: "failed", code: "exact-root-health-failed", attemptId: "2d319425-3db7-4030-9c13-2ad839a9f4f3" }, { homeDir, now: () => now });
  assert.equal(await reporter.sendLogs(args()), "logs-sent");
  assert.equal(sent[0].url, "https://dev-api.sendrelays.com/v1/devices/diagnostics/logs");
  assert.equal(sent[0].body.trigger, "failure");
  assert.equal(sent[0].body.reason, "exact-root-health-failed");
  assert.match(sent[0].body.files.find((file) => file.name === "update").text, /exact-root-health-failed/);
  assert.equal(diagnostics.read(diagnostics.logRequestFile(homeDir, scope)), null, "the request clears once answered");

  now += 10 * 60000;
  diagnostics.record({ component: "updater", stage: "rollback", outcome: "failed", code: "rollback-threw", attemptId: "2d319425-3db7-4030-9c13-2ad839a9f4f4" }, { homeDir, now: () => now });
  assert.equal(await reporter.sendLogs(args()), "deferred", "a second failure within the hour waits");
  assert.equal(await reporter.sendLogs(args(true)), "logs-sent", "staff asking is never held back");
  assert.equal(sent[1].body.trigger, "requested");
});

test("a release whose own activation failed records what it saw and starts its own reporter", () => {
  const homeDir = device();
  const payload = Buffer.from(JSON.stringify({ schema: 1, mode: "activate", homeDir, target: { version: "0.1.653" } })).toString("base64url");
  const spawned = [];
  const recorded = [];
  const started = reportOwnFailure(
    { ok: false, reason: "exact-root-health-failed", detail: "root; {\"known\":false}", evidence: { attempts: 60, unknown: 60 }, processes: [{ role: "daemon", version: "0.1.652", pid: null, target: false }] },
    payload,
    { record: (event) => recorded.push(event), spawnImpl: (command, argv, options) => { spawned.push({ argv, env: options.env }); return { unref() {} }; },
      ownPackageRoot: path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..") },
  );
  assert.equal(started, true);
  assert.equal(recorded[0].stage, "activation");
  assert.equal(recorded[0].targetVersion, "0.1.653");
  assert.equal(recorded[0].evidence.unknown, 60);
  assert.equal(recorded[0].evidence.ownCode, true);
  assert.match(spawned[0].argv[0], /diagnostics-reporter\.cjs$/);
  assert.equal(spawned[0].env.RELAY_DIAGNOSTICS_IMMEDIATE, "1");
});
