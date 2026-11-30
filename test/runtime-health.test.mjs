import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const health = require("../bootstrap/runtime-health.cjs");

test("macOS activation reaps an old broker that a host restarted during activation", async () => {
  const root = "/Users/test/.relay/runtime/releases";
  const target = { packageRoot: `${root}/new/node_modules/relay-companion`,
    bin: `${root}/new/node_modules/relay-companion/bin/relay.js` };
  let clock = 0;
  let bootstraps = 0;
  let staleBroker = false;
  const killed = [];
  const run = (command, args) => {
    if (command === "/bin/ps") return { status: 0, stdout: staleBroker
      ? `${process.getuid?.() ?? 0} 98765 node ${root}/old/node_modules/relay-companion/src/mcp-broker-entry.js\n` : "" };
    if (command === "/bin/kill") { killed.push(args); staleBroker = false; }
    if (args[0] === "print") return { status: 1 };
    if (args[0] === "bootstrap") bootstraps += 1;
    return { status: 0, stdout: "" };
  };
  const result = await health.activateMacRuntimeServices(target, {
    platform: "darwin", homeDir: "/Users/test", run,
    now: () => clock, sleep: async ms => { clock += ms; }, activationDeadlineMs: 5000,
    healthCheck: () => {
      if (bootstraps === 2) staleBroker = true;
      return { ok: !staleBroker, daemon: true, pill: true, oldBroker: staleBroker };
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(killed, [["-TERM", "98765"]]);
  assert.equal(bootstraps, 4);
});

test("macOS activation timeout preserves the failing health observation", async () => {
  let clock = 0;
  const failed = { ok: false, daemon: false, pill: true, daemonCount: 0 };
  const result = await health.activateMacRuntimeServices({ packageRoot: "/test", bin: "/test/bin/relay.js" }, {
    platform: "darwin", run: (_command, args) => ({ status: args[0] === "print" ? 1 : 0, stdout: "" }),
    now: () => clock, sleep: async ms => { clock += ms; }, activationDeadlineMs: 1000,
    healthCheck: () => failed,
  });
  assert.equal(result.reason, "activation-deadline-exceeded");
  assert.deepEqual(result.health, failed);
  assert.match(result.detail, /"daemonCount":0/);
});

test("memory pressure trips on a small absolute reserve or a small share of the machine", () => {
  const pressure = options => health.memoryPressure({ platform: "win32", ...options });
  assert.equal(pressure({ freeBytes: 11 * 1024 * 1024, totalBytes: 16e9 }).pressured, true);
  assert.equal(pressure({ freeBytes: 700 * 1024 * 1024, totalBytes: 16e9 }).pressured, true);
  assert.equal(pressure({ freeBytes: 3.6e9, totalBytes: 16e9 }).pressured, false);
  // 1 GB free on a 64 GB machine is under 5%: still pressure for a 245 MB extraction.
  assert.equal(pressure({ freeBytes: 1e9, totalBytes: 64e9 }).pressured, true);
  const unknown = pressure({ freeBytes: NaN, totalBytes: 0 });
  assert.equal(unknown.pressured, false);
  assert.equal(unknown.freeMB, null);
  assert.equal(typeof health.memoryPressure().pressured, "boolean");
});

test("macOS uses dispatch pressure flags, not free pages or XNU's internal enum", () => {
  for (const [output, expected] of [["1\n", "normal"], ["2", "warning"], ["4", "critical"], ["0", "unknown"], ["", "unknown"]]) {
    const result = health.memoryPressure({ platform: "darwin", freeBytes: 166 * 1048576, totalBytes: 16e9,
      run: (command, args) => {
        assert.equal(command, "/usr/sbin/sysctl"); assert.deepEqual(args, ["-n", "kern.memorystatus_vm_pressure_level"]);
        return { status: 0, stdout: output };
      } });
    assert.equal(result.level, expected);
    assert.equal(result.pressured, ["warning", "critical"].includes(expected));
  }
  const unavailable = health.memoryPressure({ platform: "darwin", run: () => { throw Error("timeout"); } });
  assert.equal(unavailable.level, "unknown"); assert.equal(unavailable.pressured, false);
});

test("the Windows in-place restart stops only installed services, runs both tasks, and proves the exact root came back", async () => {
  const target = {
    packageRoot: "C:\\u\\.relay\\runtime\\releases\\r\\node_modules\\relay-companion",
    bin: "C:\\u\\.relay\\runtime\\releases\\r\\node_modules\\relay-companion\\bin\\relay.js",
  };
  const commands = [];
  let polls = 0;
  const run = (command, args) => {
    commands.push([command, ...args].join(" "));
    if (command === "powershell.exe") return { status: 0, stdout: "5932\r\n22592\r\n" };
    return { status: 0, stdout: "" };
  };
  const result = await health.activateWindowsRuntimeServices(target, {
    platform: "win32", run, sleep: async () => {}, now: () => 0, healthCheck: () => ({ ok: ++polls >= 2 }),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.terminated, [5932, 22592]);
  assert.equal(polls, 2);
  assert.deepEqual(commands.slice(0, 2), ["schtasks.exe /Query /TN Relay Companion Daemon", "schtasks.exe /Query /TN Relay Companion Pill"]);
  assert.match(commands[2], /^powershell\.exe .*node_modules\[\\\\\/\]relay-companion/);
  assert.match(commands[2], /taskkill\.exe \/PID \$_\.ProcessId \/T \/F/);
  assert.match(commands[2], /GetOwnerSid/);
  assert.match(commands[3], /Get-Process -Id 5932,22592/, "waits for the stopped processes to leave the process list");
  assert.deepEqual(commands.filter((command) => !/Get-Process/.test(command)).slice(3, 5),
    ["schtasks.exe /Run /TN Relay Companion Daemon", "schtasks.exe /Run /TN Relay Companion Pill"]);

  const missing = await health.activateWindowsRuntimeServices(target, { platform: "win32", run: () => ({ status: 1 }), sleep: async () => {} });
  assert.equal(missing.reason, "service-task-missing");

  let clock = 0;
  const expired = await health.activateWindowsRuntimeServices(target, {
    platform: "win32", run, sleep: async () => { clock += 1000; }, now: () => clock, activationDeadlineMs: 2500, healthCheck: () => ({ ok: false }),
  });
  assert.equal(expired.reason, "activation-deadline-exceeded");

  assert.equal((await health.restartInstalledRuntimeServices(target, { platform: "sunos" })).reason, "activation-platform-unsupported");
  assert.equal((await health.activateWindowsRuntimeServices(target, { platform: "linux" })).reason, "activation-platform-unsupported");
});

// Shane's laptop, 2026-11-30: a stopped pill took minutes to finish exiting.
// While Windows still listed it, it held Electron's single-instance lock, the
// new pill quit on it without a word, and the activation waited for a pill that
// never came, then rolled back.
test("a Windows restart starts nothing while a stopped pill is still closing, then starts the pill again if none came up", async () => {
  const target = {
    packageRoot: "C:\\u\\.relay\\runtime\\releases\\r\\node_modules\\relay-companion",
    bin: "C:\\u\\.relay\\runtime\\releases\\r\\node_modules\\relay-companion\\bin\\relay.js",
  };
  let clock = 0, closing = 3, pillRuns = 0;
  const events = [];
  const run = (command, args) => {
    const line = [command, ...args].join(" ");
    if (/Get-Process/.test(line)) {
      events.push("check");
      return { status: 0, stdout: closing-- > 0 ? "22592 electron\r\n" : "" };
    }
    if (command === "powershell.exe") return { status: 0, stdout: "5932\r\n22592\r\n" };
    if (args[0] === "/Run") { events.push(args[2]); if (/Pill/.test(args[2])) pillRuns += 1; }
    return { status: 0, stdout: "" };
  };
  const result = await health.activateWindowsRuntimeServices(target, {
    platform: "win32", run, now: () => clock, sleep: async (ms) => { clock += ms; },
    // The first pill quits; the daemon is up. The second start brings it up.
    healthCheck: () => pillRuns >= 2 ? { ok: true, known: true, daemon: true, pill: true, pillCount: 1 }
      : { ok: false, known: true, daemon: true, pill: false, pillCount: 0, oldPill: false },
  });
  assert.equal(result.ok, true);
  assert.equal(result.pillRestarts, 1);
  assert.deepEqual(events.slice(0, 5), ["check", "check", "check", "check", "Relay Companion Daemon"],
    "polls until the closing pill is gone before starting either task");
  assert.equal(pillRuns, 2);
});

test("only a process of the expected name counts as still present, and a failed listing is not proof of absence", async () => {
  const run = () => ({ status: 0, stdout: "10 electron\r\n11 notepad\r\n12 node\r\n" });
  const seen = health.windowsProcessesPresent([10, { pid: 11, name: "electron" }, { pid: 12, name: "Node" }, 13, -1, "x"], { run });
  assert.deepEqual(seen, { known: true, present: [10, 12] }, "pid 11 was reused by another program");
  assert.deepEqual(health.windowsProcessesPresent([], { run: () => assert.fail("nothing to ask") }), { known: true, present: [] });
  const failing = health.windowsProcessesPresent([10], { run: () => ({ status: 1, stdout: "" }) });
  assert.deepEqual(failing, { known: false, present: [10] });
  let clock = 0;
  const gaveUp = await health.waitForWindowsProcessesGone([10], { run, now: () => clock, sleep: async (ms) => { clock += ms; }, timeoutMs: 5000 });
  assert.equal(gaveUp.ok, false);
  assert.deepEqual(gaveUp.remaining, [10]);
  assert.equal(gaveUp.waitedMs, 5000);
  assert.deepEqual(health.printedPids("5932\r\n\r\nnot a pid\r\n 22592 \r\n0\r\n5932"), [5932, 22592]);
});

test("the Windows process listing skips a process that exits before its owner is read", () => {
  const script = health.runtimeProcessQuery("win32").args.at(-1);
  // A vanished process answers ObjectNotFound: skip it. Any other failure still fails the sample.
  assert.match(script, /catch \{ if \(\$_\.CategoryInfo\.Category -eq 'ObjectNotFound'\) \{ return \}; throw \}/);
  assert.match(script, /\$relayProcess\.CommandLine/);
});

// A sample between two full enumerations checks the watched pids and never
// lists processes; without watched pids it still enumerates.
test("a non-full health sample checks the watched pids instead of listing every process", () => {
  const { exactRuntimeHealth } = require("../bootstrap/runtime-health.cjs");
  const target = { packageRoot: "C:\\r\\node_modules\\relay-companion", bin: "C:\\r\\node_modules\\relay-companion\\bin\\relay.js" };
  const alive = new Set([10, 11]);
  const options = { platform: "win32", full: false, watched: { daemon: 10, pill: 11 }, alive: (pid) => alive.has(pid), run: () => assert.fail("must not enumerate") };
  const healthy = exactRuntimeHealth(target, options);
  assert.equal(healthy.ok, true); assert.equal(healthy.cheap, true); assert.equal(healthy.known, true);
  alive.delete(11);
  const dead = exactRuntimeHealth(target, options);
  assert.equal(dead.ok, false); assert.equal(dead.daemon, true); assert.equal(dead.pill, false);
  let listed = 0;
  exactRuntimeHealth(target, { platform: "win32", full: false, watched: null, run: () => { listed++; return { status: 0, stdout: "" }; } });
  assert.equal(listed, 1);
});
