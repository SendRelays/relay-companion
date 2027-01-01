// Real processes, real git checkouts and a private Relay folder: what is
// tested is several sessions asking for builds at once.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildHolds, relativeToRoot } from "../src/build-files.js";
import { memoryLeft, memoryTally, namesElsewhere, watchMemory } from "../src/build-memory.js";
import { buildKey, currentBuilds, ensureBuildLauncher, launchPlan, memoryKey, parseBuildArgs, repositoryOf, turnFor } from "../src/build-queue.js";

const queueModule = new URL("../src/build-queue.js", import.meta.url).href;
const relayBin = fileURLToPath(new URL("../bin/relay.js", import.meta.url));

// Stands in for a compiler: takes a while, reads a.txt and b.txt, writes out.txt.
const compilerScript = (afterWrite = "") => `
const fs = require("node:fs");
const log = (line) => fs.appendFileSync(process.env.TEST_LOG, line + "\\n");
log("start " + process.cwd());
const parts = ["a.txt", "b.txt"].map((name) => { try { return fs.readFileSync(name, "utf8"); } catch { return ""; } });
setTimeout(() => {
  fs.mkdirSync("target", { recursive: true });
  fs.writeFileSync("target/out.txt", parts.join("|"));
  ${afterWrite}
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
    fs.writeFileSync(path.join(root, "compile.cjs"), compilerScript());
    fs.writeFileSync(path.join(root, "a.txt"), "a1");
    fs.writeFileSync(path.join(root, "b.txt"), "b1");
    git("add", ".");
    git("commit", "-qm", "start");
    const worktree = (name) => {
      const at = path.join(base, name);
      git("worktree", "add", "-q", "--detach", at);
      return { root: at, write: (file, text) => fs.writeFileSync(path.join(at, file), text) };
    };
    return { root, git, worktree, write: (file, text) => fs.writeFileSync(path.join(root, file), text) };
  };
  const env = { ...process.env, RELAY_HOME: home, TEST_LOG: log };
  for (const key of Object.keys(env)) if (/^(?:CLAUDE|CODEX|RELAY_BUILD)/.test(key)) delete env[key];
  /** Ask as a session would. Memory is reported as left, so the test does not depend on this computer's. */
  const ask = (root, options = [], { ms = 0, free = 64 * 1024 ** 3, used = null, elsewhere = false, args = [], roomWaitMs = 600_000, extraEnv = {} } = {}) => {
    const script = `import { requestBuild, parseBuildArgs } from ${JSON.stringify(queueModule)};
      const free = JSON.parse(process.env.TEST_FREE);
      const result = await requestBuild(parseBuildArgs(process.argv.slice(1)), { roomPollMs: 100, bytesLeft: async () => (Array.isArray(free) ? (free.length > 1 ? free.shift() : free[0]) : free), roomWaitMs: ${roomWaitMs}, watch: (pid, { onLook }) => { onLook(${used}, 64 * 1024 ** 3, ${elsewhere}); return { stop: () => ${elsewhere ? null : used} }; } });
      process.stderr.write("RESULT " + JSON.stringify(result) + "\\n");`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, "--", ...options, "--", process.execPath, "compile.cjs", String(ms), ...args], { cwd: root, env: { ...env, TEST_FREE: JSON.stringify(free), ...extraEnv }, windowsHide: true });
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
  const memoryFile = path.join(home, "builds", "memory.json");
  const memory = () => JSON.parse(fs.readFileSync(memoryFile, "utf8")).builds;
  /** Builds measured in a folder by a Relay that did not write down the repository. */
  const measured = (root, sizes) => {
    fs.mkdirSync(path.dirname(memoryFile), { recursive: true });
    const folder = process.platform === "win32" ? root.toLowerCase() : root;
    const before = fs.existsSync(memoryFile) ? memory() : [];
    fs.writeFileSync(memoryFile, JSON.stringify({ builds: [...sizes.map((bytes, at) => ({ key: `${folder}-${before.length + at}`, project: folder, bytes, recent: [bytes] })), ...before] }));
  };
  return { base, home, env, project, ask, events, until, memory, measured, first: project(name) };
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
  const results = await Promise.all([[], ["--check"], ["--out", "target/out.txt"]].map((options) => ask(first.root, options, { ms: 1_500 }).done));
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

test("a failed repeat check supersedes an older pass for the same files", async (t) => {
  const { first, ask, events } = workspace(t);
  // The same test can start failing without any source edits.
  first.write("compile.cjs", compilerScript('if (fs.existsSync("target/fail")) process.exit(3);'));
  const check = ["--check"];
  assert.equal((await ask(first.root, check).done).exitCode, 0);
  first.write("target/fail", "");
  assert.equal((await ask(first.root, [...check, "--fresh"]).done).exitCode, 3);
  const retry = await ask(first.root, check).done;
  assert.deepEqual([retry.how, retry.exitCode], ["built", 3]);
  fs.unlinkSync(path.join(first.root, "target/fail"));
  assert.equal((await ask(first.root, check).done).exitCode, 0);
  assert.equal((await ask(first.root, check).done).how, "reused");
  assert.equal(starts(events()), 4);
});

test("a session joining a build checks that its requested output survived", async (t) => {
  const { first, ask, events, until } = workspace(t);
  // The first caller only wants a check. Its output is moved away once.
  first.write("compile.cjs", compilerScript(`
    if (!fs.existsSync("target/first.txt")) fs.renameSync("target/out.txt", "target/first.txt");
  `));
  const timing = { ms: 2000 };
  const running = ask(first.root, ["--check"], timing);
  await until(() => starts(events()) === 1, "the build starting");
  const joiner = ask(first.root, ["--out", "target/out.txt"], timing);
  await until(() => /same build is running/.test(joiner.output()), "the second session joining");
  assert.equal((await running.done).exitCode, 0);
  const result = await joiner.done;
  assert.deepEqual([result.how, result.exitCode], ["built", 0]);
  assert.equal(fs.readFileSync(path.join(first.root, "target/out.txt"), "utf8"), "a1|b1");
  assert.equal(starts(events()), 2);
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

test("sessions with temporary folders of their own find each other, and each keeps its place", async (t) => {
  const { base, project, ask, events, until } = workspace(t);
  const session = (name) => {
    const own = path.join(base, `tmp-${name}`);
    fs.mkdirSync(own);
    return ask(project(name).root, [], { ms: 3_000, extraEnv: { TMPDIR: own, TEMP: own, TMP: own } });
  };
  const all = [session("one")];
  await until(() => starts(events()) === 1, "the first build starting");
  all.push(session("two"));
  await until(() => /waiting for a turn/.test(all[1].output()), "the second waiting");
  all.push(session("three"));
  const results = await Promise.all(all.map((one) => one.done));
  assert.deepEqual(results.map((result) => [result.how, result.exitCode]), Array(3).fill(["built", 0]), results.map((result) => result.output).join("\n"));
  assert.deepEqual(events().map((line) => line.replace(/ .*[\\/]/, " ")), ["one", "two", "three"].flatMap((name) => [`start ${name}`, `end ${name}`]));
});

test("a waiting build asks again when the queue is lost, and waits out a program that holds it", async (t) => {
  const { home, first, project, ask, events, until } = workspace(t);
  const second = project("other");
  const queue = path.join(home, "builds", "queue.json");
  const running = ask(first.root, [], { ms: 6_000 });
  await until(() => starts(events()) === 1, "the first build starting");
  const waiting = ask(second.root);
  await until(() => /waiting for a turn/.test(waiting.output()), "the second waiting");
  if (process.platform === "win32") {
    // As a virus scanner does: nobody else may open it meanwhile.
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$file = [IO.File]::Open($env:HELD, 'Open', 'Read', 'None'); Start-Sleep -Milliseconds 1500; $file.Close()"], { env: { ...process.env, HELD: queue }, windowsHide: true });
    assert.equal(starts(events()), 1);
  }
  await running.done;
  assert.equal((await waiting.done).how, "built", waiting.output());

  const again = ask(first.root, ["--fresh"], { ms: 3_000 });
  await until(() => starts(events()) === 3, "another build starting");
  const patient = ask(second.root, ["--fresh"]);
  await until(() => /waiting for a turn/.test(patient.output()), "one waiting for it");
  fs.writeFileSync(queue, "damaged");
  assert.equal((await patient.done).how, "built", patient.output());
  assert.equal((await again.done).exitCode, 0);
});

test("a helper that a build leaves running does not keep its turn", async (t) => {
  const { base, first, ask } = workspace(t);
  const pidFile = path.join(base, "helper.pid");
  first.write("compile.cjs", `
    const helper = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: true, stdio: "inherit", windowsHide: true });
    require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(helper.pid));
    helper.unref();
    process.stdout.write("x".repeat(300000) + "last words\\n", () => process.exit(4));
  `);
  const from = Date.now();
  try {
    const result = await ask(first.root).done;
    assert.deepEqual([result.how, result.exitCode], ["built", 4]);
    assert.match(result.output, /x{300000}last words/);
    assert.ok(Date.now() - from < 30_000, "it waited for the helper");
  } finally {
    // Before the workspace is removed: on Windows a running helper holds its folder.
    try { process.kill(Number(fs.readFileSync(pidFile, "utf8"))); } catch {}
  }
});

test("a helper left running that keeps printing does not keep the turn either", async (t) => {
  const { base, first, ask } = workspace(t);
  const pidFile = path.join(base, "helper.pid");
  first.write("compile.cjs", `
    const helper = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => console.log('tick'), 300); setTimeout(() => process.exit(), 40000)"], { detached: true, stdio: "inherit", windowsHide: true });
    require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(helper.pid));
    process.exit(4);
  `);
  const from = Date.now();
  try {
    const result = await ask(first.root).done;
    assert.deepEqual([result.how, result.exitCode], ["built", 4]);
    assert.ok(Date.now() - from < 30_000, "it waited for the helper");
  } finally {
    try { process.kill(Number(fs.readFileSync(pidFile, "utf8"))); } catch {}
  }
});

test("a build keeps its exit code when Relay updates the short command meanwhile", { skip: process.platform !== "win32" }, async (t) => {
  const { base, home } = workspace(t);
  const before = process.env.RELAY_HOME;
  process.env.RELAY_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.RELAY_HOME; else process.env.RELAY_HOME = before; });
  const release = (name) => {
    const bin = path.join(base, name, "relay.js");
    fs.mkdirSync(path.dirname(bin));
    fs.writeFileSync(bin, "console.log('started'); setTimeout(() => process.exit(Number(process.argv.at(-1))), 1500)");
    ensureBuildLauncher({ bin });
  };
  for (const code of [0, 3]) {
    release(`old-${code}`);
    const plan = launchPlan([path.join(home, "bin", "relay-build.cmd"), "--", String(code)]);
    const child = spawn(plan.file, plan.args, { windowsHide: true, ...plan.options });
    let errors = "";
    child.stderr.on("data", (chunk) => { errors += chunk; });
    const closed = new Promise((resolve) => child.on("close", resolve));
    await new Promise((resolve) => child.stdout.once("data", resolve));
    release(`a-newer-release-with-a-longer-name-${code}`);
    assert.deepEqual([await closed, errors], [code, ""]);
  }
});

test("a build started by the short command has the session's own environment", async (t) => {
  const { home, first, env } = workspace(t);
  const before = process.env.RELAY_HOME;
  process.env.RELAY_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.RELAY_HOME; else process.env.RELAY_HOME = before; });
  ensureBuildLauncher({ bin: relayBin });
  const launcher = path.join(home, "bin", process.platform === "win32" ? "relay-build.cmd" : "relay-build");
  // Set, it makes Electron run as Node: an Electron app's build or test could not start the app.
  const seen = (own) => {
    const from = { ...env, RELAY_BUILD_ID: "outer", ...own };
    if (!own.ELECTRON_RUN_AS_NODE) delete from.ELECTRON_RUN_AS_NODE;
    const plan = launchPlan([launcher, "--", process.execPath, "-p", "Object.keys(process.env).filter((name) => /ELECTRON/.test(name)).join()"], { env: from });
    return execFileSync(plan.file, plan.args, { cwd: first.root, env: from, encoding: "utf8", windowsHide: true, ...plan.options, detached: false }).trim();
  };
  assert.equal(seen({}), "");
  assert.equal(seen({ ELECTRON_RUN_AS_NODE: "1" }), "ELECTRON_RUN_AS_NODE");
});

test("a session's own files are known when it came in through a link to the folder", (t) => {
  const { base, first } = workspace(t);
  const link = path.join(base, "link");
  fs.symlinkSync(first.root, link, "junction");
  for (const given of ["a.txt", "gone/deleted.txt", path.join(link, "a.txt")]) {
    assert.deepEqual(relativeToRoot([given], { root: first.root, cwd: link }), [given.startsWith("gone") ? given : "a.txt"]);
  }
  assert.deepEqual(relativeToRoot(["."], { root: first.root, cwd: link }), [""]);
  assert.throws(() => relativeToRoot(["../log.txt"], { root: first.root, cwd: link }), /outside this checkout/);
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

test("measured builds of different projects overlap when both fit, and one whose project is hardly known runs alone", noMac, async (t) => {
  const { first, project, ask, events, until } = workspace(t);
  const second = project("other");
  const order = () => events().map((line) => line.split(" ")[0]);
  for (const one of [first, second]) await ask(one.root, ["--fresh"], { ms: 3_000, used: GB }).done;
  const from = order().length;
  const pair = [first, second].map((one) => ask(one.root, ["--fresh"], { ms: 3_000, used: GB }));
  const results = await Promise.all(pair.map((one) => one.done));
  assert.deepEqual(order().slice(from), ["start", "start", "end", "end"]);
  assert.ok(results.some((result) => /beside what is running/.test(result.output)));
  // Another command in the same project, where one measured build says too little.
  const big = ask(first.root, ["--fresh"], { ms: 3_000, used: GB });
  await until(() => order().length === from + 5, "the big build starting");
  const fresh = await ask(second.root, ["--fresh"], { ms: 10, used: GB }).done;
  await big.done;
  assert.deepEqual(order().slice(from + 4), ["start", "end", "start", "end"]);
  assert.match(fresh.output, /has not measured this build yet/);
});

const LIGHT = [GB, GB, GB, GB, GB];
/** Whether the second build started while the first, which is measured, still ran. */
async function besideFirst({ ask, events, until }, big, asked) {
  const from = events().length;
  const running = ask(big.root, ["--fresh"], { ms: 6_000, used: GB });
  await until(() => events().length === from + 1, "the first build starting");
  const result = await asked();
  await running.done;
  const order = events().slice(from).map((line) => line.split(" ")[0]).join();
  assert.ok(["start,start,end,end", "start,end,start,end"].includes(order), order);
  return { beside: order.startsWith("start,start"), output: result.output };
}

test("a build not measured yet counts as its repository's heaviest, whichever worktree that was in", noMac, async (t) => {
  const space = workspace(t);
  const { first, project, ask, memory, measured } = space;
  const other = project("other");
  const [one, two] = [first.worktree("one"), first.worktree("two")];
  await ask(other.root, ["--fresh"], { ms: 6_000, used: GB }).done;
  measured(one.root, LIGHT);

  const sibling = await besideFirst(space, other, () => ask(two.root, ["--fresh"], { ms: 10, used: 2 * GB }).done);
  assert.equal(sibling.beside, true, sibling.output);
  assert.doesNotMatch(sibling.output, /not measured this build/);
  assert.equal(memory()[0].bytes, 2 * GB);
  assert.equal(memory()[0].repository, repositoryOf(first.root));
  // The same folder, and the same command but for a number in it.
  const reworded = await besideFirst(space, other, () => ask(two.root, ["--fresh"], { ms: 11, used: GB }).done);
  assert.equal(reworded.beside, true, reworded.output);
  // Too heavy for any room beside another.
  measured(one.root, [1e15]);
  assert.equal((await besideFirst(space, other, () => ask(two.root, ["--fresh"], { ms: 12, used: GB }).done)).beside, false);
});

test("two worktrees overlap, and two builds of one worktree never do", noMac, async (t) => {
  const space = workspace(t);
  const { first, ask, measured } = space;
  const [one, two] = [first.worktree("one"), first.worktree("two")];
  measured(first.root, LIGHT);
  assert.equal((await besideFirst(space, one, () => ask(two.root, ["--fresh"], { ms: 10, used: GB }).done)).beside, true);
  assert.equal((await besideFirst(space, one, () => ask(one.root, ["--fresh"], { ms: 11, used: GB }).done)).beside, false);
});

test("a build runs alone when its repository's history says too little", noMac, async (t) => {
  const space = workspace(t);
  const { first, project, ask, measured } = space;
  const other = project("other");
  const copy = first.worktree("copy");
  await ask(other.root, ["--fresh"], { ms: 6_000, used: GB }).done;
  const alone = async (ms) => {
    const result = await besideFirst(space, other, () => ask(copy.root, ["--fresh"], { ms, used: null }).done);
    assert.equal(result.beside, false);
    assert.match(result.output, /has not measured this build yet, so for now it can only run alone/);
  };
  measured(other.root, LIGHT);
  await alone(10);
  measured(first.root, LIGHT.slice(1));
  await alone(11);
});

test("a build that hands its work to a service is not taken for measured, nor is a new one in its repository", noMac, async (t) => {
  const space = workspace(t);
  const { first, project, ask, memory, measured } = space;
  const other = project("other");
  const copy = first.worktree("copy");
  await ask(other.root, ["--fresh"], { ms: 6_000, used: GB }).done;
  measured(first.root, LIGHT);
  // The command says so itself, or a script it names does.
  copy.write("images.sh", "docker build .");
  for (const word of ["docker", "images.sh"]) {
    assert.equal((await besideFirst(space, other, () => ask(copy.root, ["--fresh"], { ms: 10, args: [word], used: null }).done)).beside, false, word);
  }
  // Seen only once it runs: nothing may start beside it, and it is remembered.
  const from = space.events().length;
  const hidden = ask(copy.root, ["--fresh"], { ms: 3_000, used: GB, elsewhere: true });
  await space.until(() => memory().some((build) => build.elsewhere), "it being noticed");
  const next = await ask(other.root, ["--fresh"], { ms: 6_000, used: GB }).done;
  await hidden.done;
  assert.deepEqual(space.events().slice(from).map((line) => line.split(" ")[0]), ["start", "end", "start", "end"], next.output);
  for (const [root, ms] of [[copy.root, 3_000], [first.root, 10]]) {
    assert.equal((await besideFirst(space, other, () => ask(root, ["--fresh"], { ms, used: GB, elsewhere: true }).done)).beside, false);
  }
});

test("a first run that failed is remembered only when it needed more than was assumed", noMac, async (t) => {
  const { first, ask, memory, measured } = workspace(t);
  first.write("a.txt", "broken");
  await ask(first.root, ["--fresh"], { ms: 10, used: 9 * GB }).done;
  measured(first.root, LIGHT);
  await ask(first.root, ["--fresh"], { ms: 11, used: GB }).done;
  assert.equal(memory().length, LIGHT.length);
  await ask(first.root, ["--fresh"], { ms: 12, used: 9 * GB }).done;
  assert.equal(memory()[0].bytes, 9 * GB);
});

test("all worktrees are one repository, and a folder outside git is its own", (t) => {
  const { base, first, project } = workspace(t);
  const copy = first.worktree("copy");
  assert.equal(repositoryOf(copy.root), repositoryOf(first.root));
  assert.notEqual(repositoryOf(project("other").root), repositoryOf(first.root));
  const plain = path.join(base, "plain");
  assert.equal(repositoryOf(plain), process.platform === "win32" ? plain.toLowerCase() : plain);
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
  // The running one turned out to need more than it counted as.
  assert.equal(turn([big, small], "small", 64, { big: 8.5 }), null);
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
  for (const text of ["docker compose up", "sh -c \"wsl.exe make\"", "/usr/bin/podman build ."]) assert.equal(namesElsewhere(text), true, text);
  assert.equal(namesElsewhere("cargo build --release"), false);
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
  // As typed in Git Bash, where cmd.exe would take the "/" for an option.
  for (const typed of ["./show.cmd", "./show"]) {
    const own = launchPlan([typed, "one"], { cwd: folder });
    assert.deepEqual(JSON.parse(execFileSync(own.file, own.args, { cwd: folder, encoding: "utf8", windowsHide: true, ...own.options })), ["one"]);
  }
});

test("two builds are the same only with the same folder, command and compiler settings", () => {
  const key = (command, extra = {}) => buildKey({ command, cwd: "/game", env: {}, ...extra });
  assert.equal(key(["cargo", "build", "-j", "4"]), key(["cargo", "build", "--jobs=8"]));
  assert.notEqual(key(["cargo", "build"]), key(["cargo", "test"]));
  assert.notEqual(key(["cargo", "test", "--", "-j", "1"]), key(["cargo", "test", "--"]));
  assert.notEqual(key(["cargo", "build"]), key(["cargo", "build"], { cwd: "/other" }));
  assert.notEqual(key(["cargo", "build"]), key(["cargo", "build"], { env: { RUSTFLAGS: "-Cdebuginfo=0" } }));
  assert.notEqual(key(["vite", "build"], { env: { VITE_API_URL: "staging" } }), key(["vite", "build"], { env: { VITE_API_URL: "production" } }));
  assert.equal(key(["cargo", "build"]), key(["cargo", "build"], { env: { CLAUDE_CODE_SESSION_ID: "x" } }));
});

test("two programs of one name, or a temporary script that changed, are not the same build", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-build-key-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const name = process.platform === "win32" ? "test.cmd" : "test.sh";
  for (const folder of ["client", "server"]) {
    fs.mkdirSync(path.join(root, folder));
    fs.writeFileSync(path.join(root, folder, name), "", { mode: 0o755 });
  }
  const key = (command, env = {}) => buildKey({ command, cwd: root, env });
  assert.notEqual(key([`./client/${name}`]), key([`./server/${name}`]));
  assert.equal(key([`./client/${name}`]), key([path.join(root, "client", name)]));
  assert.notEqual(key([name], { PATH: path.join(root, "client") }), key([name], { PATH: path.join(root, "server") }), "another version of the program");

  const script = path.join(root, "check.mjs");
  fs.writeFileSync(script, "one");
  const before = key(["tool", script]);
  assert.equal(key(["tool", script]), before);
  fs.writeFileSync(script, "two");
  assert.notEqual(key(["tool", script]), before);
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
  assert.deepEqual(parseBuildArgs(["--mine", "a", "--mine", "b", "--", "cargo", "build", "--fresh"]), { mine: ["a", "b"], out: [], without: [], check: false, fresh: false, copy: false, here: false, command: ["cargo", "build", "--fresh"] });
  assert.throws(() => parseBuildArgs(["cargo", "build"]), /after --/);
  assert.throws(() => parseBuildArgs(["--"]), /Usage/);
  assert.throws(() => parseBuildArgs(["--here", "--without", "a", "--", "make"]), /cannot go with/);
});

test("either version of its own file will do for a session that went on editing while it waited", () => {
  const files = (a) => new Map([["a", a]]);
  assert.equal(buildHolds({ built: files("2"), asked: files("1"), current: files("2"), mine: ["a"] }).holds, true);
  assert.equal(buildHolds({ built: files("1"), asked: files("1"), current: files("2"), mine: ["a"] }).holds, true);
  assert.equal(buildHolds({ built: files("0"), asked: files("1"), current: files("2"), mine: ["a"] }).holds, false);
  assert.equal(buildHolds({ built: files("1"), unsteady: ["a"], asked: files("1"), mine: ["a"] }).holds, false);
});
