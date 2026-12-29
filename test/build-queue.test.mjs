// Real processes, real git checkouts and a private Relay folder: what is
// tested is several sessions asking for builds at once.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildHolds } from "../src/build-files.js";
import { memoryLeft, memoryTally, watchMemory } from "../src/build-memory.js";
import { buildKey, currentBuilds, launchPlan, memoryKey, parseBuildArgs, turnFor } from "../src/build-queue.js";

const queueModule = new URL("../src/build-queue.js", import.meta.url).href;
const relayBin = fileURLToPath(new URL("../bin/relay.js", import.meta.url));

// Stands in for a compiler: takes a while, reads a.txt and b.txt, writes out.txt.
const COMPILER = `
const fs = require("node:fs");
const log = (line) => fs.appendFileSync(process.env.TEST_LOG, line + "\\n");
log("start " + process.cwd());
const parts = ["a.txt", "b.txt"].map((name) => { try { return fs.readFileSync(name, "utf8"); } catch { return ""; } });
setTimeout(() => {
  fs.mkdirSync("target", { recursive: true });
  fs.writeFileSync("target/out.txt", parts.join("|"));
  console.log("compiled " + parts.join("|"));
  log("end " + process.cwd());
  process.exit(parts[0].includes("broken") ? 3 : 0);
}, Number(process.argv[2] || 0));
`;

function workspace(t, name = "game") {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "relay-build-test-")));
  const home = path.join(base, "relay-home");
  const log = path.join(base, "log.txt");
  fs.writeFileSync(log, "");
  const running = new Set();
  t.after(async () => {
    for (const child of running) child.kill("SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 300));
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const project = (folder) => {
    const root = path.join(base, folder);
    fs.mkdirSync(root);
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: root, stdio: "ignore", windowsHide: true });
    git("init", "-q");
    fs.writeFileSync(path.join(root, ".gitignore"), "target/\n");
    fs.writeFileSync(path.join(root, "compile.cjs"), COMPILER);
    fs.writeFileSync(path.join(root, "a.txt"), "a1");
    fs.writeFileSync(path.join(root, "b.txt"), "b1");
    git("add", ".");
    git("commit", "-qm", "start");
    return { root, git, write: (file, text) => fs.writeFileSync(path.join(root, file), text) };
  };
  const env = { ...process.env, RELAY_HOME: home, TEST_LOG: log };
  for (const key of Object.keys(env)) if (/^(?:CLAUDE|CODEX|RELAY_BUILD)/.test(key)) delete env[key];
  /** Ask as a session would. Memory is reported as left, so the test does not depend on this computer's. */
  const ask = (root, options = [], { ms = 0, free = 64 * 1024 ** 3, used = null, roomWaitMs = 600_000 } = {}) => {
    const script = `import { requestBuild, parseBuildArgs } from ${JSON.stringify(queueModule)};
      const free = JSON.parse(process.env.TEST_FREE);
      const result = await requestBuild(parseBuildArgs(process.argv.slice(1)), { roomPollMs: 100, bytesLeft: async () => (Array.isArray(free) ? (free.length > 1 ? free.shift() : free[0]) : free), roomWaitMs: ${roomWaitMs}, watch: (pid, { onLook }) => { onLook(${used}, 64 * 1024 ** 3); return { stop: () => ${used} }; } });
      process.stderr.write("RESULT " + JSON.stringify(result) + "\\n");`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, "--", ...options, "--", process.execPath, "compile.cjs", String(ms)], { cwd: root, env: { ...env, TEST_FREE: JSON.stringify(free) }, windowsHide: true });
    running.add(child);
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const done = new Promise((resolve) => child.on("close", () => {
      running.delete(child);
      const line = output.split("\n").find((row) => row.startsWith("RESULT "));
      resolve({ ...(line ? JSON.parse(line.slice(7)) : {}), output });
    }));
    return { child, done, output: () => output };
  };
  const events = () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean);
  const until = async (check, what) => {
    for (let at = 0; at < 300; at += 1) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.fail(`never happened: ${what}`);
  };
  return { base, home, env, project, ask, events, until, first: project(name) };
}

const starts = (events) => events.filter((line) => line.startsWith("start")).length;

test("builds in different projects run one at a time", async (t) => {
  const { first, project, ask, events } = workspace(t);
  const second = project("other");
  const results = await Promise.all([ask(first.root, [], { ms: 600 }).done, ask(second.root, [], { ms: 600 }).done]);
  assert.deepEqual(results.map((result) => [result.how, result.exitCode]), [["built", 0], ["built", 0]]);
  assert.deepEqual(events().map((line) => line.split(" ")[0]), ["start", "end", "start", "end"]);
});

test("sessions that ask for the same build together share one, and all get its result", async (t) => {
  const { first, ask, events } = workspace(t);
  const results = await Promise.all([1, 2, 3].map(() => ask(first.root, [], { ms: 1_500 }).done));
  assert.equal(starts(events()), 1);
  assert.deepEqual(results.map((result) => result.how).sort(), ["built", "joined", "joined"]);
  for (const result of results) assert.match(result.output, /compiled a1\|b1/);
});

test("a finished build is reused while its files and its result stand, committed or not", async (t) => {
  const { first, ask, events } = workspace(t);
  const out = ["--out", "target/out.txt"];
  first.write("a.txt", "a2");
  assert.equal((await ask(first.root, out).done).how, "built");
  first.git("commit", "-qam", "same content");
  assert.equal((await ask(first.root, out).done).how, "reused");
  // Without --out Relay cannot know the result is still there.
  assert.equal((await ask(first.root).done).how, "built");
  // A test run leaves nothing to look for: its result is enough.
  assert.equal((await ask(first.root, ["--check"]).done).how, "reused");
  first.write("a.txt", "a3");
  assert.equal((await ask(first.root, out).done).how, "built");
  fs.rmSync(path.join(first.root, "target/out.txt"));
  assert.equal((await ask(first.root, out).done).how, "built");
  assert.equal(starts(events()), 4);
});

test("another session's edit forces a new build only when this session did not say which files are its own", async (t) => {
  const { first, ask } = workspace(t);
  const out = ["--out", "target/out.txt"];
  first.write("a.txt", "mine");
  assert.equal((await ask(first.root, out).done).how, "built");
  first.write("b.txt", "theirs");
  const reused = await ask(first.root, [...out, "--mine", "a.txt"]).done;
  assert.equal(reused.how, "reused");
  assert.match(reused.output, /does not have the latest of: b\.txt/);
  assert.equal((await ask(first.root, out).done).how, "built");
});

test("a session does not join a running build that started before its edit", async (t) => {
  const { first, ask, events, until } = workspace(t);
  const early = ask(first.root, [], { ms: 2_500 });
  await until(() => starts(events()) === 1, "the first build starting");
  first.write("a.txt", "late");
  const late = await ask(first.root, ["--mine", "a.txt"]).done;
  assert.equal(late.how, "built");
  assert.match(late.output, /compiled late/);
  assert.equal((await early.done).how, "built");
});

test("a file that changes during a build does not count as in it", async (t) => {
  const { first, ask, events, until } = workspace(t);
  const running = ask(first.root, ["--out", "target/out.txt"], { ms: 2_500 });
  await until(() => starts(events()) === 1, "the build starting");
  const joiner = ask(first.root, ["--out", "target/out.txt", "--mine", "a.txt"], { ms: 2_500 });
  await until(() => /same build is running/.test(joiner.output()), "the second session joining");
  first.write("a.txt", "a2");
  await running.done;
  first.write("a.txt", "a1");
  const result = await joiner.done;
  assert.match(result.output, /missed some of your files/);
  assert.equal(result.how, "built");
});

test("a failed build is shared with those waiting for it but never reused", async (t) => {
  const { first, ask, events, until } = workspace(t);
  first.write("a.txt", "broken");
  const running = ask(first.root, ["--out", "target/out.txt"], { ms: 1_500 });
  await until(() => starts(events()) === 1, "the build starting");
  const joined = await ask(first.root, ["--out", "target/out.txt"], { ms: 1_500 }).done;
  assert.deepEqual([joined.how, joined.exitCode, (await running.done).exitCode], ["joined", 3, 3]);
  assert.equal((await ask(first.root, ["--out", "target/out.txt"], { ms: 1_500 }).done).how, "built");
});

test("a session that dies gives up its turn, and two compilers still never run together", async (t) => {
  const { first, project, ask, events, until } = workspace(t);
  const second = project("other");
  const dying = ask(first.root, [], { ms: 3_000 });
  await until(() => starts(events()) === 1, "the first build starting");
  await until(() => JSON.parse(fs.readFileSync(path.join(first.root, "../relay-home/builds/queue.json"), "utf8")).entries[0].childPid, "the queue knowing the compiler");
  dying.child.kill("SIGKILL");
  assert.equal((await ask(second.root).done).how, "built");
  // Windows ends the compiler with the session; elsewhere it runs on and is waited for.
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  assert.deepEqual(events().map((line) => line.split(" ")[0]), process.platform === "win32" ? ["start", "start", "end"] : ["start", "end", "start", "end"]);
});

test("a compiler that outlived its session keeps the turn, but another process with its number does not", async (t) => {
  const { home } = workspace(t);
  const compiler = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { windowsHide: true });
  t.after(() => compiler.kill());
  const spawnedAt = Date.now();
  const entry = { id: "00000000dead", pid: 1, key: "k", state: "running", askedAt: spawnedAt, startedAt: spawnedAt, command: "cargo build", folder: "game", cwd: home, childPid: compiler.pid };
  fs.mkdirSync(path.join(home, "builds"), { recursive: true });
  const before = process.env.RELAY_HOME;
  process.env.RELAY_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.RELAY_HOME; else process.env.RELAY_HOME = before; });
  const shown = async (at) => {
    fs.writeFileSync(path.join(home, "builds", "queue.json"), JSON.stringify({ entries: [{ ...entry, spawnedAt: at }] }));
    return (await currentBuilds()).length;
  };
  assert.equal(await shown(spawnedAt), 1);
  assert.equal(await shown(spawnedAt - 3_600_000), 0);
});

test("a build waits for memory before it starts", async (t) => {
  const { first, ask } = workspace(t);
  const result = await ask(first.root, [], { free: [1e8, 1e8, 1e8, 64 * 1024 ** 3] }).done;
  assert.equal(result.how, "built");
  assert.match(result.output, /of memory and swap file is left, so waiting/);
});

const GB = 1024 ** 3;
const noMac = { skip: process.platform === "darwin" && "macOS builds do not wait for memory" };
const waited = (result) => result.output.match(/waiting for ([\d.]+) GB before starting/)?.[1] ?? null;

test("a build waits only for the memory its last run used", noMac, async (t) => {
  const { first, project, ask } = workspace(t);
  const low = { free: 0.6 * GB, roomWaitMs: 0 };
  const shortOf = async (root, options = {}) => (await ask(root, ["--fresh"], { ...low, ...options }).done).output.includes("still short");
  assert.equal(await shortOf(first.root, { used: 0.1 * GB }), true, "nothing is known the first time");
  assert.equal(await shortOf(first.root), false);
  // A big one is remembered as big.
  first.write("a.txt", "a2");
  await ask(first.root, ["--fresh"], { used: 1.5 * GB }).done;
  assert.equal(waited(await ask(first.root, ["--fresh"], { free: [GB, GB, 2 * GB], used: 0.1 * GB }).done), "1.5");
  // That last run had no new files, so it compiled nothing and proves nothing smaller.
  assert.equal(await shortOf(first.root), true);
  first.write("a.txt", "a3");
  await ask(first.root, ["--fresh"], { used: 0.1 * GB }).done;
  assert.equal(await shortOf(first.root), false);
  // Another project knows nothing of it.
  assert.equal(await shortOf(project("other").root), true);
});

test("a failed build does not lower what the next one waits for", noMac, async (t) => {
  const { first, ask } = workspace(t);
  await ask(first.root, [], { used: 1.5 * GB }).done;
  first.write("a.txt", "broken");
  assert.equal((await ask(first.root, [], { used: 0.1 * GB }).done).exitCode, 3);
  assert.match((await ask(first.root, ["--fresh"], { free: GB, roomWaitMs: 0 }).done).output, /still short/);
});

test("measured builds of different projects overlap when both fit, and one not measured runs alone", noMac, async (t) => {
  const { first, project, ask, events, until } = workspace(t);
  const second = project("other");
  const order = () => events().map((line) => line.split(" ")[0]);
  for (const one of [first, second]) await ask(one.root, ["--fresh"], { ms: 3_000, used: GB }).done;
  const from = order().length;
  const pair = [first, second].map((one) => ask(one.root, ["--fresh"], { ms: 3_000, used: GB }));
  const results = await Promise.all(pair.map((one) => one.done));
  assert.deepEqual(order().slice(from), ["start", "start", "end", "end"]);
  assert.ok(results.some((result) => /beside what is running/.test(result.output)));
  // Another command in the same project has not been measured.
  const big = ask(first.root, ["--fresh"], { ms: 3_000, used: GB });
  await until(() => order().length === from + 5, "the big build starting");
  const fresh = await ask(second.root, ["--fresh"], { ms: 10, used: GB }).done;
  await big.done;
  assert.deepEqual(order().slice(from + 4), ["start", "end", "start", "end"]);
  assert.match(fresh.output, /has not measured this build yet/);
});

test("whose turn it is", () => {
  const build = (id, state, peak, more = {}) => ({ id, state, peak, project: id, ...more });
  // 15 GB of memory: builds may use 10 together, and 3 stay unpromised.
  const turn = (entries, id, left, using = {}) => turnFor(entries, id, { total: 15 * GB, look: (one) => (left === null ? null : { using: (using[one] || 0) * GB, left: left * GB }) });
  const big = build("big", "running", 8 * GB);
  const small = build("small", "waiting", 2 * GB);
  const huge = build("huge", "waiting", 9 * GB);
  assert.equal(turn([small, huge], "small", null), "alone");
  assert.equal(turn([small, huge], "huge", 64), null);
  // Together they may use 10 GB, however much is left.
  assert.equal(turn([big, small], "small", 64), "side");
  assert.equal(turn([big, build("more", "waiting", 2.1 * GB)], "more", 64), null);
  // The hard limit has to hold what the big one has yet to take, the small one and the spare.
  assert.equal(turn([big, small], "small", 9, { big: 4 }), "side");
  assert.equal(turn([big, small], "small", 8.9, { big: 4 }), null);
  assert.equal(turn([big, small], "small", null), null);
  // Past one that does not fit, but not past one that does.
  assert.equal(turn([big, huge, small], "small", 64), "side");
  assert.equal(turn([big, build("tiny", "waiting", GB), small], "small", 64), null);
  // Not measured, on either side, or in the same project.
  assert.equal(turn([build("big", "running", null), small], "small", 64), null);
  assert.equal(turn([big, build("new", "waiting", null)], "new", 64), null);
  assert.equal(turn([big, { ...small, project: "big" }], "small", 64), null);
  // The main build has ended: the first in line is next, and nobody passes it.
  const side = build("side", "running", 2 * GB, { side: true });
  assert.equal(turn([huge, side, small], "small", 64), null);
  assert.equal(turn([huge, side, small], "huge", 64), null);
  assert.equal(turn([build("medium", "waiting", 8 * GB), side, small], "medium", 64), "main");
  // An older Relay starts its build as soon as it is first, so nothing may be running then.
  assert.equal(turn([big, build("old", "waiting", undefined), small], "small", 64), null);
});

test("a build that works in a virtual machine or a service is not measured by its own processes", () => {
  const tally = memoryTally(10);
  tally.look([{ pid: 9, ppid: 1, bytes: 5, name: "docker.exe" }, { pid: 10, ppid: 1, bytes: 5, name: "bash.exe" }]);
  assert.equal(tally.elsewhere(), false);
  tally.look([{ pid: 10, ppid: 1, bytes: 5, name: "bash.exe" }, { pid: 11, ppid: 10, bytes: 5, name: "wsl.exe" }]);
  assert.equal(tally.elsewhere(), true);
});

test("this computer says what it can still promise, and one that cannot is not waited for", async (t) => {
  const left = await memoryLeft();
  if (process.platform === "darwin") assert.equal(left, null);
  else assert.ok(left > 1e8 && left < 1e13, `left ${left}`);
  assert.equal(await memoryLeft({ platform: "darwin" }), null);
  const { first, ask } = workspace(t);
  assert.doesNotMatch((await ask(first.root, [], { free: null }).done).output, /waiting for/);
});

test("a build's memory is all its processes at their fullest moment, with ones whose parent has ended", () => {
  const tally = memoryTally(10);
  tally.look([{ pid: 1, ppid: 0, bytes: 1000 }]);
  assert.equal(tally.peak(), 0);
  tally.look([{ pid: 1, ppid: 0, bytes: 1000 }, { pid: 10, ppid: 1, bytes: 5 }, { pid: 11, ppid: 10, bytes: 20 }, { pid: 12, ppid: 11, bytes: 30 }]);
  tally.look([{ pid: 1, ppid: 0, bytes: 1000 }, { pid: 10, ppid: 1, bytes: 5 }, { pid: 12, ppid: 11, bytes: 60 }]);
  tally.look([{ pid: 10, ppid: 1, bytes: 5 }]);
  assert.equal(tally.peak(), 65);
});

test("the memory of a real build's processes is measured", { ...noMac, timeout: 60_000 }, async (t) => {
  const inner = "const b = Buffer.alloc(2e8, 1); setTimeout(() => b, 11000)";
  const child = spawn(process.execPath, ["-e", `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(inner)}], { stdio: "ignore", windowsHide: true }).unref(); setTimeout(() => process.kill(process.pid), 12000)`], { windowsHide: true });
  t.after(() => child.kill());
  const looks = [];
  const lefts = [];
  const watched = watchMemory(child.pid, { onLook: (using, left) => { looks.push(using); lefts.push(left); } });
  await new Promise((resolve) => child.on("close", resolve));
  const bytes = watched.stop();
  assert.ok(bytes > 2e8 && bytes < 1e9, `measured ${bytes}`);
  assert.equal(Math.max(...looks), bytes);
  assert.ok(lefts.every((left) => left > 1e8 && left < 1e13), `left ${lefts}`);
});

test("the relay command passes the build's output and exit code through, and a build inside a build runs at once", async (t) => {
  const { first, env } = workspace(t);
  const run = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [relayBin, "build", ...args], { cwd: first.root, env, windowsHide: true });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.on("close", (code) => resolve({ code, output }));
  });
  // The memory wait would depend on this computer, so the build runs as if inside another.
  env.RELAY_BUILD_ID = "outer";
  assert.deepEqual(await run(["--", process.execPath, "-e", "console.log(process.argv[1]); process.exit(7)", "--", "two  words"]), { code: 7, output: "two  words\n" });
  assert.equal((await run(["--mine"])).code, 2);
});

test("a Windows batch file gets its arguments unchanged", { skip: process.platform !== "win32" }, async (t) => {
  const { base } = workspace(t);
  const folder = path.join(base, "with space & more");
  fs.mkdirSync(folder);
  const script = path.join(folder, "show.cmd");
  fs.writeFileSync(path.join(folder, "show.cjs"), "console.log(JSON.stringify(process.argv.slice(2)))");
  fs.writeFileSync(script, `@"${process.execPath}" "%~dp0show.cjs" %*\r\n`);
  const args = ["plain", "two words", "a&b", "100%", 'say "hi"', "back\\slash\\", "x|y>z", "^caret", "%PATH%"];
  const plan = launchPlan([script, ...args]);
  assert.deepEqual(JSON.parse(execFileSync(plan.file, plan.args, { encoding: "utf8", windowsHide: true, ...plan.options })), args);
});

test("two builds are the same only with the same folder, command and compiler settings", () => {
  const key = (command, extra = {}) => buildKey({ command, cwd: "/game", env: {}, ...extra });
  assert.equal(key(["cargo", "build", "-j", "4"]), key(["cargo", "build", "--jobs=8"]));
  assert.notEqual(key(["cargo", "build"]), key(["cargo", "test"]));
  assert.notEqual(key(["cargo", "test", "--", "-j", "1"]), key(["cargo", "test", "--"]));
  assert.notEqual(key(["cargo", "build"]), key(["cargo", "build"], { cwd: "/other" }));
  assert.notEqual(key(["cargo", "build"]), key(["cargo", "build"], { env: { RUSTFLAGS: "-Cdebuginfo=0" } }));
  assert.equal(key(["cargo", "build"]), key(["cargo", "build"], { env: { CLAUDE_CODE_SESSION_ID: "x" } }));
});

test("a build is known by its memory whatever temporary folder a session keeps its files in", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-memory-key-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = (session, name, text) => {
    const at = path.join(root, session, name);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    if (text !== undefined) fs.writeFileSync(at, text);
    return at;
  };
  const key = (...args) => memoryKey({ command: ["tool", ...args], cwd: "/game", env: {} });
  const log = (session) => file(session, "web.log");

  assert.equal(key("-target", "WebGL", "-logFile", log("one")), key("-target", "WebGL", "-logFile", log("two").replaceAll("\\", "/")));
  assert.equal(key(`--out=${file("one", "winout")}`), key(`--out=${file("two", "winout")}`));
  assert.notEqual(key("-target", "WebGL", "-logFile", log("one")), key("-target", "Android", "-logFile", log("one")));
  assert.notEqual(key(file("one", "small")), key(file("one", "large")), "the last name still counts");

  const script = (session, text) => file(session, "release.ps1", text);
  const first = key("-File", script("one", `build > "${log("one")}"`));
  assert.equal(first, key("-File", script("two", `build > "${log("two")}"`)), "the same script, writing to its own session's folder");
  assert.notEqual(first, key("-File", script("three", "build everything")), "another script of the same name");

  const plain = { command: ["cargo", "build", "--release"], cwd: "/game", env: {} };
  assert.equal(memoryKey(plain), buildKey(plain), "what was measured before still counts");
  const [one, two] = ["one", "two"].map((session) => buildKey({ command: ["tool", log(session)], cwd: "/game", env: {} }));
  assert.notEqual(one, two, "a finished build is reused only for the exact command");
});

test("the build's own options are never read as Relay's", () => {
  assert.deepEqual(parseBuildArgs(["--mine", "a", "--mine", "b", "--", "cargo", "build", "--fresh"]), { mine: ["a", "b"], out: [], check: false, fresh: false, command: ["cargo", "build", "--fresh"] });
  assert.throws(() => parseBuildArgs(["cargo", "build"]), /after --/);
  assert.throws(() => parseBuildArgs(["--"]), /Usage/);
});

test("either version of its own file will do for a session that went on editing while it waited", () => {
  const files = (a) => new Map([["a", a]]);
  assert.equal(buildHolds({ built: files("2"), asked: files("1"), current: files("2"), mine: ["a"] }).holds, true);
  assert.equal(buildHolds({ built: files("1"), asked: files("1"), current: files("2"), mine: ["a"] }).holds, true);
  assert.equal(buildHolds({ built: files("0"), asked: files("1"), current: files("2"), mine: ["a"] }).holds, false);
  assert.equal(buildHolds({ built: files("1"), unsteady: ["a"], asked: files("1"), mine: ["a"] }).holds, false);
});
