import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const { recover, write, read, STALE_CONFIRM_MS } = require("../bootstrap/recovery-runner.cjs");
const { exactRuntimeHealth, restoreMissingPill, restartUnresponsivePill } = require("../bootstrap/runtime-health.cjs");
const { repairProgress } = require("../bootstrap/recovery-progress.cjs");
const { setStopped } = require("../bootstrap/recovery-intent.cjs");
const { beginCall } = require("../bootstrap/update-activity.cjs");
const { createOutbox } = require("../src/outbox.cjs");

function fixture(t) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-structure-"));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true }));
  const root = path.join(homeDir, ".relay"), packageRoot = path.join(root, "runtime", "releases", "one", "node_modules", "relay-companion");
  const target = { active: true, packageRoot, version: "1.0.0", bin: path.join(packageRoot, "bin", "relay.js") };
  write(path.join(root, "config.json"), { updateChannel: "dev" });
  write(path.join(root, "runtime", "current.json"), target);
  let clock = 100000;
  const beat = (pid = 123) => write(path.join(root, "recovery", "daemon.json"), { version: target.version, at: clock, pid });
  beat();
  const options = { homeDir, platform: "win32", env: {}, now: () => clock,
    repairServices: async () => ({ ok: true, changed: false }), memory: () => ({ pressured: false }),
    discoverImpl: () => assert.fail("unhealthy local service must not wait for network"),
    stage: () => assert.fail("must not download"), restart: () => assert.fail("must not restart daemon"),
    verifyReady: async () => ({ ok: false }),
  };
  return { homeDir, root, target, options, beat, tick: ms => { clock += ms; }, now: () => clock };
}
const missingPill = { ok: false, known: true, daemon: true, daemonCount: 1, pill: false, pillCount: 0 };

test("failed process inspection is unknown, while a successful empty query proves absence", () => {
  const target = { packageRoot: "C:\\node_modules\\relay-companion", bin: "C:\\node_modules\\relay-companion\\bin\\relay.js" };
  for (const run of [() => ({ status: 1 }), () => { throw Error("timeout"); }]) {
    const result = exactRuntimeHealth(target, { platform: "win32", run });
    assert.equal(result.known, false); assert.equal(result.daemonCount, undefined);
  }
  const absent = exactRuntimeHealth(target, { platform: "win32", run: () => ({ status: 0, stdout: "" }) });
  assert.equal(absent.known, true); assert.equal(absent.daemonCount, 0);
});

test("unknown observation cannot spend restart budget or quarantine a release", async t => {
  const f = fixture(t);
  const result = await recover({ ...f.options, health: () => ({ known: false, reason: "service-process-query-failed" }) });
  assert.equal(result.status, "observation-unavailable");
  assert.equal(repairProgress(f.homeDir).count(`restart:${f.target.packageRoot}`), 0);
  assert.equal(fs.existsSync(path.join(f.root, "recovery", "release-health")), false);
});

test("missing pill is restored while daemon work stays admitted and protected", async t => {
  const f = fixture(t); const release = beginCall({ homeDir: f.homeDir }); t.after(release);
  let restored = false;
  const result = await recover({ ...f.options, health: () => missingPill,
    restorePill: async target => { assert.equal(target.packageRoot, f.target.packageRoot); restored = true; return { ok: true }; },
    verifyReady: async () => ({ ok: restored, current: f.target }),
  });
  assert.equal(result.repair, "pill"); assert.equal(result.runtimeAvailable, true);
});

test("exhausted registration attempts still permit a bounded component repair", async t => {
  const f = fixture(t), progress = repairProgress(f.homeDir, f.now);
  assert.equal(progress.claim("services", 2), true);
  assert.equal(progress.claim("services", 2), true);
  let repairs = 0;
  const result = await recover({ ...f.options, health: () => missingPill,
    repairServices: () => assert.fail("registration budget is already spent"),
    restorePill: async () => { repairs++; return { ok: true }; },
    verifyReady: async () => ({ ok: true, current: f.target }),
  });
  assert.equal(result.repair, "pill"); assert.equal(repairs, 1);
  const retained = repairProgress(f.homeDir, f.now);
  assert.equal(retained.count("services"), 2);
  assert.equal(retained.count(`restart:${f.target.packageRoot}`), 1);
});

for (const platform of ["win32", "linux"]) test(`${platform}: missing-pill repair uses only idempotent service start and resumes without duplication`, async t => {
  const f = fixture(t); let running = false; const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args]);
    if (args.includes("/Run") || args.includes("start")) running = true;
    return { status: 0, stdout: `${path.join(f.target.packageRoot, "overlay", "main.cjs")}<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>` };
  };
  const options = { homeDir: f.homeDir, platform, run, healthCheck: () => running ? { ok: true, known: true } : missingPill };
  assert.equal((await restoreMissingPill(f.target, options)).changed, true);
  // Simulate loss of the caller's success receipt, then enter a fresh operation.
  assert.equal((await restoreMissingPill(f.target, options)).changed, false);
  assert.equal(calls.filter(call => call.includes("/Run") || call.includes("start")).length, 1);
  assert.equal(calls.some(call => /kill|stop|restart|Daemon/.test(call.join(" "))), false);
});

test("quit arriving during pill inspection prevents the pending start", async t => {
  const f = fixture(t);
  const result = await restoreMissingPill(f.target, { homeDir: f.homeDir, platform: "win32", healthCheck: () => missingPill,
    run: (_command, args) => {
      assert.ok(args.includes("/Query")); setStopped(true, f.homeDir);
      return { status: 0, stdout: `${path.join(f.target.packageRoot, "overlay", "main.cjs")}<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>` };
    },
  });
  assert.equal(result.reason, "intentionally-stopped"); assert.equal(result.deferred, true);
});

test("Windows follows the stock hidden launcher only when it targets this installation", async t => {
  const f = fixture(t), launcher = path.join(f.root, "relay-companion-pill.vbs"); let starts = 0;
  const options = { homeDir: f.homeDir, platform: "win32", healthCheck: () => missingPill,
    run: (_command, args) => {
      if (args.includes("/Run")) starts++;
      return { status: 0, stdout: `<Arguments>${launcher}</Arguments><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>` };
    },
  };
  for (const encoding of ["utf8", "utf16le"]) {
    const bom = encoding === "utf16le" ? "\ufeff" : "";
    fs.writeFileSync(launcher, `${bom}shell.Run "${path.join(f.target.packageRoot, "overlay", "main.cjs")}"`, encoding);
    assert.equal((await restoreMissingPill(f.target, options)).ok, true, encoding);
    fs.writeFileSync(launcher, `${bom}shell.Run "some other installation"`, encoding);
    assert.equal((await restoreMissingPill(f.target, options)).reason, "service-target-unverified", encoding);
  }
  assert.equal(starts, 2);
});

test("an update owning the installation excludes pill repair without touching any service", async t => {
  const f = fixture(t);
  const owner = require("../bootstrap/lifecycle-ownership.cjs").lifecycleOwnership({ homeDir: f.homeDir });
  try {
    const result = await restoreMissingPill(f.target, { homeDir: f.homeDir, run: () => assert.fail("owner must exclude commands") });
    assert.equal(result.reason, "deferred-update-owner");
  } finally { owner.release(); }
});

test("slow failed readiness contributes observation time instead of starting a fresh confirmation wait", async t => {
  const f = fixture(t); let restarted = false;
  const result = await recover({ ...f.options, health: () => ({ ok: true, known: true, daemonCount: 1, pillCount: 1 }),
    verifyReady: async () => { f.tick(STALE_CONFIRM_MS + 1000); return { ok: false }; },
    restart: async () => { restarted = true; return { ok: false, reason: "test-stop" }; },
  });
  assert.equal(result.status, "restart-failed"); assert.equal(restarted, true);
  assert.equal(result.staleSince, 100000);
});

test("a delayed OS process query cannot supply the application's hang-confirmation evidence", async t => {
  const f = fixture(t);
  const result = await recover({ ...f.options,
    health: () => { f.tick(STALE_CONFIRM_MS + 1000); return { ok: false, known: true, daemonCount: 1, pillCount: 1 }; },
  });
  assert.equal(result.status, "stale-observed"); assert.equal(result.staleSince, f.now());
});

test("durable observation survives status replacement but resets for a new process or an unwatched interval", t => {
  const f = fixture(t), gapMs = 120000;
  assert.equal(repairProgress(f.homeDir, f.now).observe("root:process1", { gapMs }), 100000);
  f.tick(60000); write(path.join(f.root, "recovery", "status.json"), { status: "deferred" });
  assert.equal(repairProgress(f.homeDir, f.now).observe("root:process1", { gapMs }), 100000);
  assert.equal(repairProgress(f.homeDir, f.now).observe("root:process2", { gapMs }), 160000);
  f.tick(gapMs + 1);
  assert.equal(repairProgress(f.homeDir, f.now).observe("root:process2", { gapMs }), f.now());
  f.tick(-5000);
  assert.equal(repairProgress(f.homeDir, f.now).observe("root:process2", { gapMs }), f.now());
});

test("interrupted or unavailable readiness cannot become evidence authorizing a restart", async t => {
  const f = fixture(t);
  const result = await recover({ ...f.options, health: () => ({ ok: true, known: true }),
    verifyReady: async () => { f.tick(100000); return { ok: false, observationInvalid: true }; },
  });
  assert.equal(result.status, "observation-unavailable");
  assert.equal(read(path.join(f.root, "recovery", "repair-progress.json")).observation, undefined);
});

test("a check the computer slept through is recorded as deferred, and restarts nothing", async t => {
  const f = fixture(t);
  write(path.join(f.root, "config.json"), { updateChannel: "dev", user: { id: "usr_test" }, deviceId: "dev_test" });
  const detail = "not-watched-continuously:gap=900000ms,sample=300ms; samples=9 slowestSampleMs=300 probeSeen=true";
  const result = await recover({ ...f.options, health: () => ({ ok: true, known: true }),
    verifyReady: async () => ({ ok: false, observationInvalid: true, interrupted: true, detail }) });
  assert.equal(result.ok, true); assert.equal(result.status, "observation-unavailable"); assert.equal(result.runtimeHealthy, false);
  assert.equal(repairProgress(f.homeDir).count(`restart:${f.target.packageRoot}`), 0);
  assert.equal(read(path.join(f.root, "recovery", "repair-progress.json")).observation, undefined);
  const diagnostics = require("../bootstrap/diagnostics.cjs");
  const health = diagnostics.events(f.homeDir, diagnostics.configIdentity(f.homeDir).scope).map(item => item.value).filter(item => item.stage === "health");
  assert.deepEqual(health.map(item => item.outcome), ["deferred"]);
  assert.equal(health[0].evidence.interruption, detail);
});

test("process death after remote acceptance preserves the same send identity on recovery", async t => {
  const f = fixture(t), file = path.join(f.homeDir, "outbox.json"), accepted = path.join(f.homeDir, "accepted.json");
  const modulePath = fileURLToPath(new URL("../src/outbox.cjs", import.meta.url));
  const script = `const fs=require('node:fs'); const {createOutbox}=require(${JSON.stringify(modulePath)});
    const q=createOutbox({file:${JSON.stringify(file)},now:()=>1000,scheduleTimer:()=>null,send:async entry=>{
      fs.writeFileSync(${JSON.stringify(accepted)},JSON.stringify({key:entry.idempotencyKey,relayId:'accepted-once'})); process.exit(23);
    }});q.enqueue({idempotencyKey:'durable-key',text:'retained message',recipient:{self:true}});q.flush();`;
  const child = spawnSync(process.execPath, ["-e", script], { windowsHide: true, timeout: 15000, encoding: "utf8" });
  assert.equal(child.status, 23, child.stderr);
  const receipt = read(accepted); let sends = 0;
  // Independent Windows processes can observe a wall-clock correction between
  // enqueue and restart. This test is about crash durability, not retry clocks.
  const resumed = createOutbox({ file, now: () => 1000, scheduleTimer: () => null, send: async entry => {
    sends++; assert.equal(entry.idempotencyKey, receipt.key); assert.equal(entry.text, "retained message");
    return { relayId: receipt.relayId };
  } });
  await resumed.flush();
  assert.equal(sends, 1); assert.equal(resumed.list()[0].relayId, "accepted-once");
  await createOutbox({ file, now: () => 1000, scheduleTimer: () => null, send: () => assert.fail("accepted receipt must suppress another send") }).flush();
});

// Dino's PC, 2026-12-18: the service was fine, the window answered late, and
// the 77 s the check itself took counted as the minute of evidence.
const slowWindow = { ok: false, windowOnly: true, detail: "probe:pill-probe-timeout" };
const bothRunning = { ok: true, known: true, daemonCount: 1, pillCount: 1 };

test("one slow check of the window restarts nothing; a second restarts only the window", async t => {
  const f = fixture(t); let windows = 0;
  const options = { ...f.options, health: () => ({ ...bothRunning }),
    verifyReady: async () => { f.tick(77_000); return windows ? { ok: true, current: f.target, identity: "a", heartbeatAt: f.now() } : slowWindow; },
    restartPill: async () => { windows++; return { ok: true, terminated: [7] }; } };
  const first = await recover(options);
  assert.equal(first.status, "stale-observed"); assert.equal(windows, 0);
  f.tick(30_000); f.beat();
  const second = await recover(options);
  assert.equal(windows, 1); assert.equal(second.ok, true); assert.equal(second.repair, "window");
});

test("a window that answers the second check is left alone", async t => {
  const f = fixture(t); let checks = 0;
  const options = { ...f.options, health: () => ({ ...bothRunning }), discoverImpl: async () => f.target.version,
    verifyReady: async () => { f.tick(77_000); return checks++ ? { ok: true, current: f.target, identity: "a", heartbeatAt: f.now() } : slowWindow; },
    restartPill: () => assert.fail("a window that recovered must not be restarted") };
  assert.equal((await recover(options)).status, "stale-observed");
  f.tick(30_000); f.beat();
  assert.equal((await recover(options)).ok, true);
});

test("a window restart that does not help hands over to the full restart", async t => {
  const f = fixture(t); const did = [];
  const options = { ...f.options, health: () => ({ ...bothRunning }),
    verifyReady: async () => { f.tick(50_000); return slowWindow; },
    restartPill: async () => { did.push("window"); return { ok: false, reason: "service-target-unverified" }; },
    restart: async () => { did.push("everything"); return { ok: false, reason: "test-stop" }; } };
  const statuses = [];
  for (let i = 0; i < 3; i++) { statuses.push((await recover(options)).status); f.tick(20_000); f.beat(); }
  assert.deepEqual(statuses, ["stale-observed", "pill-repair-failed", "restart-failed"]);
  assert.deepEqual(did, ["window", "everything"]);
});

test("restarting a stuck window stops that window alone and starts its own service", async t => {
  const f = fixture(t); const calls = [];
  const xml = `${path.join(f.target.packageRoot, "overlay", "main.cjs")}<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>`;
  const options = { homeDir: f.homeDir, platform: "win32", healthCheck: () => ({ ...bothRunning }), pillPid: () => 4242, calls: () => [], sleep: async () => {},
    run: (command, args) => {
      calls.push([command, ...args].join(" "));
      if (args.includes("/Query")) return { status: 0, stdout: xml };
      return { status: 0, stdout: /Stop-Process/.test(args.at(-1)) ? "4242\n" : "" };
    } };
  assert.deepEqual(await restartUnresponsivePill(f.target, options), { ok: true, changed: true, terminated: [4242] });
  assert.equal(calls.filter(call => /Stop-Process/.test(call)).length, 1);
  assert.match(calls.find(call => /Stop-Process/.test(call)), /ProcessId = 4242/);
  assert.match(calls.at(-1), /schtasks\.exe \/Run \/TN .*Pill/i);
  assert.equal(calls.some(call => /\/Run.*Daemon/i.test(call)), false);

  // The window is doing marked work, Relay was quit, or an update owns it.
  const refuse = { ...options, run: () => assert.fail("must not touch a process") };
  assert.equal((await restartUnresponsivePill(f.target, { ...refuse, calls: () => [{ alive: true, pid: 4242 }] })).reason, "deferred-active-work");
  setStopped(true, f.homeDir);
  assert.equal((await restartUnresponsivePill(f.target, refuse)).reason, "intentionally-stopped");
});
