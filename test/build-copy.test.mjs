// Real git checkouts and real processes: builds made from a copy of a folder
// several sessions share, and putting what passed on its branch.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { namesFolder } from "../src/build-copy.js";
import { unsettled } from "../src/build-land.js";
import { buildCommand, ensureBuildLauncher, folderBuilds, landCommand, launchPlan, parseBuildArgs, requestBuild } from "../src/build-queue.js";
import { claudeProjectKey } from "../src/session-directory.js";
import { allCommitTimes } from "../src/session-workspace.js";

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "relay-copy-test-")));
const claude = path.join(base, "claude");
process.env.RELAY_HOME = path.join(base, "relay-home");
process.env.CLAUDE_CONFIG_DIR = claude;
process.env.CODEX_HOME = path.join(base, "codex");
process.env.RELAY_CLAUDE_SESSION_REGISTRY_DIR = path.join(base, "no-sessions");
process.env.GIT_CONFIG_GLOBAL = path.join(base, "gitconfig");
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = t\n\temail = t@example.invalid\n[init]\n\tdefaultBranch = main\n");
for (const name of ["CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID", "RELAY_BUILD_ID"]) delete process.env[name];
test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

// Writes what it reads, and where it ran.
const COMPILER = `const fs = require("node:fs");
const read = (name) => { try { return fs.readFileSync(name, "utf8"); } catch { return "-"; } };
if (process.argv[2] === "wait") { fs.writeFileSync(process.argv[3], ""); while (!fs.existsSync(process.argv[4])) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
if (process.argv[2] === "generate") fs.writeFileSync("a.txt", "generated");
fs.mkdirSync("out", { recursive: true });
fs.writeFileSync("out/result.txt", ["a.txt", "b.txt", "new.txt", ".env", "node_modules/pkg/index.js"].map(read).join("|"));
fs.writeFileSync("out/where.txt", process.cwd());
process.exit(read("a.txt").includes("broken") ? 3 : 0);
`;

let count = 0;
function project() {
  const root = path.join(base, `game-${count += 1}`);
  fs.mkdirSync(root);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
  const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
  git("init", "-q");
  write(".gitignore", "out/\n.env\nnode_modules/\ntarget/\n.worktrees/\n");
  write("compile.cjs", COMPILER);
  write("a.txt", "a1");
  write("b.txt", "b1");
  git("add", ".");
  git("commit", "-qm", "start");
  /** A Claude session in this folder that edited these files. */
  const session = (id, files, { quiet = false } = {}) => {
    const folder = path.join(claude, "projects", claudeProjectKey(root));
    fs.mkdirSync(folder, { recursive: true });
    const at = new Date(Date.now() + 2_000).toISOString();
    const file = path.join(folder, `${id}.jsonl`);
    fs.writeFileSync(file, files.map((name, n) => `${JSON.stringify({ type: "assistant", timestamp: at, message: { content: [{ type: "tool_use", id: `t${n}`, name: "Edit", input: { file_path: path.join(root, name) } }] } })}\n${JSON.stringify({ type: "user", timestamp: at, message: { content: [{ type: "tool_result", tool_use_id: `t${n}`, content: "x" }] } })}\n`).join(""));
    if (quiet) fs.utimesSync(file, new Date(), new Date(Date.now() - 60 * 60_000));
  };
  const build = async (options = ["--copy"], { as = "", args = [], others } = {}) => {
    let said = "";
    const io = { out: () => {}, err: (chunk) => { said += chunk; } };
    const env = { ...process.env, CLAUDE_CODE_SESSION_ID: as };
    const result = await requestBuild(parseBuildArgs([...options, "--", process.execPath, "compile.cjs", ...args]), { cwd: root, env, io, bytesLeft: async () => null, watch: () => ({ stop: () => null }), ...(others === undefined ? {} : { others: async () => others }) });
    return { ...result, said };
  };
  return { root, git, write, read, session, build };
}

const record = (id) => JSON.parse(fs.readFileSync(path.join(process.env.RELAY_HOME, "builds", id, "build.json"), "utf8"));

/** The command as a session runs it: its exit code and what it said. */
async function run(command, argv, as = "") {
  const said = [];
  const { error } = console;
  console.error = (line) => said.push(line);
  process.env.CLAUDE_CODE_SESSION_ID = as;
  try { return { code: await command(argv), said: said.join("\n") }; } finally { console.error = error; delete process.env.CLAUDE_CODE_SESSION_ID; }
}
const land = (id, as, ...more) => run(landCommand, [id, "--message", "Landed work", ...more], as);
const ready = (id, as) => run(buildCommand, ["ready", id], as);

test("a build from a copy has everything in the folder at its start, and nothing edited after", async () => {
  const game = project();
  game.write("a.txt", "a2");
  game.write("new.txt", "n1");
  game.write(".env", "SECRET=1");
  game.write("node_modules/pkg/index.js", "pkg");
  game.git("add", "a.txt");
  const index = fs.readFileSync(path.join(game.root, ".git/index"));
  const [started, go] = [path.join(base, "started"), path.join(base, "go")];
  const building = game.build(["--copy", "--out", "out/result.txt"], { args: ["wait", started, go] });
  while (!fs.existsSync(started)) await new Promise((resolve) => setTimeout(resolve, 50));
  game.write("a.txt", "half-finish");
  game.write("b.txt", "half-finish");
  fs.writeFileSync(go, "");
  const result = await building;
  assert.equal(result.exitCode, 0, result.said);
  // The file asked for is where it always was, though it was made elsewhere.
  assert.equal(game.read("out/result.txt"), "a2|b1|n1|SECRET=1|pkg");
  assert.equal(game.read("a.txt"), "half-finish");
  assert.deepEqual(fs.readFileSync(path.join(game.root, ".git/index")), index);
  assert.equal(game.git("branch", "--list").trim(), "* main");
  assert.ok(!fs.existsSync(path.join(game.root, "out/where.txt")));
});

test("the next copy follows every change, and leaves the other files' times alone", async () => {
  const game = project();
  game.write(".env", "one");
  game.write("node_modules/pkg/index.js", "p1");
  game.write("node_modules/gone/index.js", "x");
  game.write("target/CACHEDIR.TAG", "Signature: 8a477f597d28d172789f06886806bc55");
  game.write("target/big", "compiled");
  game.git("worktree", "add", "-q", "--detach", ".worktrees/other");
  const { copy } = record((await game.build()).buildId);
  const at = (name) => path.join(copy.root, name);
  assert.ok(!fs.existsSync(at("target/big")));
  assert.ok(!fs.existsSync(at(".worktrees")));
  const before = fs.statSync(at("b.txt")).mtimeMs;
  fs.writeFileSync(at("stray.txt"), "left by the build");
  game.write("a.txt", "a2");
  game.write(".env", "two!");
  game.write("node_modules/pkg/index.js", "p2, changed");
  fs.rmSync(path.join(game.root, "node_modules/gone"), { recursive: true });
  const second = await game.build(["--copy", "--out", "out/result.txt"]);
  assert.equal(game.read("out/result.txt"), "a2|b1|-|two!|p2, changed", second.said);
  assert.equal(fs.statSync(at("b.txt")).mtimeMs, before);
  assert.ok(!fs.existsSync(at("stray.txt")));
  assert.ok(!fs.existsSync(at("node_modules/gone")));
  fs.rmSync(path.join(game.root, ".env"));
  await game.build(["--copy", "--fresh"]);
  assert.ok(!fs.existsSync(at(".env")));
  // A copy that was damaged is made again, and nothing outside it is touched.
  fs.rmSync(at(".git"));
  const again = await game.build(["--copy", "--fresh"]);
  assert.equal(again.exitCode, 0, again.said);
});

test("a folder that was a link to somewhere else is never cleaned or written through it", async () => {
  const game = project();
  const elsewhere = path.join(base, "elsewhere");
  fs.mkdirSync(path.join(elsewhere, "precious"), { recursive: true });
  fs.writeFileSync(path.join(elsewhere, "precious", "file"), "keep");
  const modules = path.join(game.root, "node_modules");
  fs.symlinkSync(elsewhere, modules, "junction");
  await game.build(["--copy", "--fresh"]);
  fs.rmSync(modules);
  game.write("node_modules/pkg/index.js", "own");
  const built = await game.build(["--copy", "--fresh", "--out", "out/result.txt"]);
  assert.equal(built.exitCode, 0, built.said);
  assert.match(game.read("out/result.txt"), /own$/);
  assert.deepEqual(fs.readdirSync(elsewhere), ["precious"]);
  assert.equal(fs.readFileSync(path.join(elsewhere, "precious", "file"), "utf8"), "keep");
});

test("a build made from a copy is reused while the folder holds the same files", async () => {
  const game = project();
  game.write("lines.txt", "one\r\ntwo\r\n");
  game.write(".gitattributes", "* text=auto\n");
  const first = await game.build(["--copy", "--out", "out/result.txt"]);
  const again = await game.build(["--copy", "--out", "out/result.txt"]);
  assert.equal(again.how, "reused", again.said);
  assert.equal(again.buildId, first.buildId);
  game.write("a.txt", "a2");
  assert.notEqual((await game.build(["--copy", "--mine", "a.txt", "--out", "out/result.txt"])).how, "reused");
});

test("links into the folder lead into the copy", async () => {
  const game = project();
  game.write("packages/lib/index.js", "lib");
  fs.mkdirSync(path.join(game.root, "node_modules"));
  fs.symlinkSync(path.join(game.root, "packages", "lib"), path.join(game.root, "node_modules", "lib"), "junction");
  const { copy } = record((await game.build()).buildId);
  assert.equal(fs.realpathSync.native(path.join(copy.root, "node_modules", "lib")), fs.realpathSync.native(path.join(copy.root, "packages", "lib")));
});

test("a build is made from a copy only while others work in the folder", async () => {
  const game = project();
  const alone = await game.build(["--fresh"]);
  assert.equal(game.read("out/where.txt"), game.root, alone.said);
  assert.equal(record(alone.buildId).copy, undefined);
  game.session("other-session", ["a.txt"]);
  const shared = await game.build(["--fresh"], { as: "me" });
  assert.match(shared.said, /another session is working in this folder/);
  assert.ok(record(shared.buildId).copy);
  // The session's own transcript is not another session.
  assert.equal(record((await game.build(["--fresh"], { as: "other-session" })).buildId).copy, undefined);
  assert.equal(record((await game.build(["--fresh", "--here"], { as: "me" })).buildId).copy, undefined);
  game.session("other-session", ["a.txt"], { quiet: true });
  assert.equal(record((await game.build(["--fresh"], { as: "me" })).buildId).copy, undefined);
  // A command that goes to the folder by name would build there anyway.
  const named = await game.build(["--fresh"], { others: 1, args: [path.join(game.root, "a.txt")] });
  assert.match(named.said, /runs in the shared folder itself, because the command names/);
  assert.equal(record(named.buildId).copy, undefined);
});

test("a folder is recognised however a command writes it", () => {
  const root = path.resolve("/Users/me/game");
  assert.equal(namesFolder([`cd ${root} && make`], root), true);
  assert.equal(namesFolder([`cd "${root.replace(/\\/g, "/")}/src"`], root), true);
  assert.equal(namesFolder([`cd ${root}-two`], root), false);
  assert.equal(namesFolder(["cargo build"], root), false);
  if (process.platform === "win32") assert.equal(namesFolder([`cd /${root[0].toLowerCase()}/Users/me/game`], root), true);
});

test("what passed lands exactly, and later edits stay as uncommitted work", async () => {
  const game = project();
  game.write("a.txt", "a2");
  game.write("new.txt", "n1");
  game.session("me", ["a.txt", "new.txt"]);
  const { buildId, said } = await game.build(["--copy"], { as: "me" });
  assert.match(said, new RegExp(`relay-build ready ${buildId}`));
  game.write("a.txt", "a3, unfinished");
  const landed = await land(buildId, "me");
  assert.equal(landed.code, 0, landed.said);
  assert.equal(game.git("show", "HEAD:a.txt"), "a2");
  assert.equal(game.git("show", "HEAD:new.txt"), "n1");
  assert.equal(game.git("log", "-1", "--format=%s %an"), "Landed work t");
  assert.equal(game.read("a.txt"), "a3, unfinished");
  assert.equal(game.git("status", "--porcelain"), "M a.txt");
  assert.match((await land(buildId, "me")).said, /on the branch already/);
  // What landed is no longer anybody's uncommitted work.
  assert.ok((await allCommitTimes(game.root)).has("new.txt"));
});

test("nothing lands until every session's work in it is ready", async () => {
  const game = project();
  game.write("a.txt", "a2");
  game.write("b.txt", "b2");
  game.session("me", ["a.txt"]);
  game.session("other-session", ["b.txt"]);
  const { buildId } = await game.build(["--copy"], { as: "me" });
  const head = game.git("rev-parse", "HEAD");
  const early = await land(buildId, "me", "--with", "b.txt");
  assert.equal(early.code, 1);
  assert.match(early.said, /claude session other-se has not said its work is ready: b\.txt/);
  assert.equal(game.git("rev-parse", "HEAD"), head);
  const shown = await folderBuilds({ worktree: game.root, session: "other-session" });
  assert.deepEqual(shown[0].notReady.find((row) => row.yours).files, ["b.txt"]);
  assert.equal((await ready(buildId, "other-session")).code, 0);
  const landed = await land(buildId, "me");
  assert.equal(landed.code, 0, landed.said);
  assert.equal(game.git("status", "--porcelain"), "");
});

test("a change left out of a build is not in it and does not land", async () => {
  const game = project();
  game.write("a.txt", "a2");
  game.write("b.txt", "b2");
  game.write("new.txt", "n1");
  game.session("me", ["a.txt"]);
  game.session("other-session", ["b.txt", "new.txt"]);
  const { buildId } = await game.build(["--without", "b.txt", "--without", "new.txt", "--out", "out/result.txt"], { as: "me" });
  assert.equal(game.read("out/result.txt"), "a2|b1|-|-|-");
  const landed = await land(buildId, "me");
  assert.equal(landed.code, 0, landed.said);
  assert.equal(game.git("show", "HEAD:b.txt"), "b1");
  assert.equal(game.git("status", "--porcelain"), "M b.txt\n?? new.txt");
});

test("changes nobody made, and a quiet session's, need to be named", async () => {
  const game = project();
  game.write("a.txt", "the person's own");
  game.write("b.txt", "b2");
  game.session("gone-session", ["b.txt"], { quiet: true });
  const { buildId } = await game.build(["--copy"], { as: "me" });
  const refused = await land(buildId, "me");
  assert.match(refused.said, /gone-ses has been quiet[^\n]*b\.txt/);
  assert.match(refused.said, /saw no session make these changes: a\.txt/);
  const landed = await land(buildId, "me", "--with", "a.txt", "--with", "b.txt");
  assert.equal(landed.code, 0, landed.said);
});

test("a branch that moved stops a landing, unless the build had what was committed", async () => {
  const game = project();
  game.write("a.txt", "a2");
  game.write("b.txt", "b2");
  game.session("me", ["a.txt", "b.txt"]);
  const first = await game.build(["--copy"], { as: "me" });
  game.git("commit", "-qm", "same as built", "a.txt");
  const landed = await land(first.buildId, "me");
  assert.equal(landed.code, 0, landed.said);
  game.write("a.txt", "a4");
  const second = await game.build(["--copy"], { as: "me" });
  game.write("b.txt", "b9");
  game.git("commit", "-qm", "not in the build", "b.txt");
  const refused = await land(second.buildId, "me");
  assert.match(refused.said, /main has moved since this build started, and the build does not have: b\.txt/);
  game.git("checkout", "-q", "-b", "elsewhere");
  assert.match((await land(second.buildId, "me")).said, /is now on elsewhere/);
});

test("a failed build, one in the folder itself and one that changed the project do not land", async () => {
  const game = project();
  game.write("a.txt", "broken");
  game.session("me", ["a.txt"]);
  const failed = await game.build(["--copy"], { as: "me" });
  assert.equal(failed.exitCode, 3);
  assert.match((await land(failed.buildId, "me")).said, /failed with exit code 3/);
  assert.equal((await ready(failed.buildId, "me")).code, 2);
  game.write("a.txt", "a2");
  assert.match((await land((await game.build(["--here"], { as: "me" })).buildId, "me")).said, /ran in the shared folder itself/);
  const generated = await game.build(["--copy"], { as: "me", args: ["generate"] });
  assert.match((await land(generated.buildId, "me")).said, /the build itself changed files of the project[^\n]*a\.txt/);
  assert.equal(game.git("log", "--oneline").split("\n").length, 1);
});

test("the project's commit hooks run, and can refuse", async () => {
  const game = project();
  const hook = (text) => fs.writeFileSync(path.join(game.root, ".git/hooks/pre-commit"), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  game.write("a.txt", "a2");
  game.session("me", ["a.txt"]);
  const { buildId } = await game.build(["--copy"], { as: "me" });
  game.write("a.txt", "a3");
  hook("echo no-thanks >&2; exit 1");
  assert.match((await land(buildId, "me")).said, /commit hook said no:\s+no-thanks/);
  hook("echo changed > b.txt; git add b.txt");
  assert.match((await land(buildId, "me")).said, /hook changed files/);
  assert.equal(game.read("b.txt"), "b1");
  hook("grep -q a2 a.txt");
  const landed = await land(buildId, "me");
  assert.equal(landed.code, 0, landed.said);
  assert.equal(game.git("show", "HEAD:a.txt"), "a2");
  assert.equal(game.read("a.txt"), "a3");
});

test("what somebody staged on top stays staged, and a busy git is waited for", async () => {
  const game = project();
  game.write("a.txt", "a2");
  game.write("b.txt", "b2");
  game.session("me", ["a.txt", "b.txt"]);
  const { buildId } = await game.build(["--copy"], { as: "me" });
  game.write("b.txt", "b3");
  game.git("add", "b.txt");
  const lock = path.join(game.root, ".git/index.lock");
  fs.writeFileSync(lock, "");
  setTimeout(() => fs.rmSync(lock), 700);
  const landed = await land(buildId, "me");
  assert.equal(landed.code, 0, landed.said);
  assert.equal(game.git("show", "HEAD:b.txt"), "b2");
  assert.equal(game.git("show", ":b.txt"), "b3");
  assert.equal(game.git("status", "--porcelain"), "M  b.txt");
  assert.ok(!fs.existsSync(lock));
});

test("of two landings at once, one moves the branch", async () => {
  const game = project();
  game.write("a.txt", "a2");
  game.session("me", ["a.txt", "b.txt"]);
  const one = await game.build(["--copy"], { as: "me" });
  game.write("b.txt", "b2");
  const two = await game.build(["--copy", "--without", "a.txt"], { as: "me" });
  const codes = (await Promise.all([land(one.buildId, "me"), land(two.buildId, "me")])).map((result) => result.code).sort();
  assert.deepEqual(codes, [0, 1]);
  assert.equal(game.git("log", "--oneline").split("\n").length, 2);
  assert.equal(game.git("fsck", "--no-dangling"), "");
});

test("the short command lands a build, with a message of several lines", async () => {
  const game = project();
  game.write("a.txt", "a2");
  game.session("me", ["a.txt"]);
  const { buildId } = await game.build(["--copy"], { as: "me" });
  const message = path.join(base, "message.txt");
  fs.writeFileSync(message, 'Add "50%" & more\n\nWhy: it was missing.\n');
  ensureBuildLauncher({ bin: path.resolve(import.meta.dirname, "../bin/relay.js") });
  const plan = launchPlan([path.join(process.env.RELAY_HOME, "bin", process.platform === "win32" ? "relay-land.cmd" : "relay-land"), buildId, "--message-file", message]);
  const ran = spawnSync(plan.file, plan.args, { cwd: game.root, env: { ...process.env, CLAUDE_CODE_SESSION_ID: "me" }, encoding: "utf8", windowsHide: true, ...plan.options, detached: false });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(game.git("log", "-1", "--format=%B"), 'Add "50%" & more\n\nWhy: it was missing.');
});

test("a working session is never spoken for", () => {
  const owners = [{ provider: "claude", session: "busy", files: ["src/a.js"] }, { provider: "codex", session: "left", files: ["src/b.js"] }];
  const ask = (allowed) => unsettled({ paths: ["src/a.js", "src/b.js"], owners, ready: new Set(), self: "me", allowed, working: new Set(["busy"]) });
  assert.deepEqual([...ask(["src"]).waiting.values()], [["src/a.js"]]);
  assert.equal(ask(["src"]).quiet.size, 0);
  assert.deepEqual([...ask([]).quiet.values()], [["src/b.js"]]);
});
