// `relay build -- <command>`: no more heavy builds at once than this computer's
// memory holds, whichever project or session asks, and no build at all when
// another session made or is making the same one with this session's files in it.
// Builds run side by side when there is room for all of them. One not measured
// yet counts as the heaviest its repository has had, in any of its worktrees,
// and runs alone when too little is known of that.
//
// On 2026-12-28 five sessions in one game folder compiled at once on a 16 GB
// laptop: each compiler needed about 10 GB, two ran out of memory within eight
// seconds of each other, and three sessions had copied the project to build it
// apart, which made still more compiles.
//
// While other sessions work in the folder, a build runs from an exact copy of
// it (build-copy.js), so what they go on editing neither breaks the build nor
// gets into it, and what passed can be put on the branch as it is (build-land.js).
//
// The session runs this in its own shell, so its host's permission rules see
// the real command. Relay never runs a build an agent did not start itself.
//
// Nothing here expires on a timer. A request listens on a private socket for
// as long as its process lives, and the system closes it when the process
// ends, however it ends. A request nobody answers for is dropped from the queue.

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { nativeIdentityBirth, nativeProcessIdentity } from "../bootstrap/recovery-launcher.cjs";
import { TRANSIENT_RENAME_CODES, atomicWriteJsonSync, readJsonForUpdateSync } from "./atomic-json.cjs";
import { cannotCopy, changedByBuild, commitVersions, handOver, insideCopy, makeCopy, namesFolder, tidyCopies } from "./build-copy.js";
import { buildHolds, changedBetween, coveredBy, fileVersions, relativeToRoot } from "./build-files.js";
import { CannotLand, landBuild, markReady, parseLandArgs, readySessions, sessionName, unsettled } from "./build-land.js";
import { memoryLeft, namesElsewhere, watchMemory } from "./build-memory.js";
import { folderOwners, othersAtWork, sessionIn } from "./build-sessions.js";
import { resolveCommand } from "./command-path.js";
import { storeDir } from "./host-paths.js";
import { sessionCheckout } from "./session-workspace.js";
import stateLock from "./state-lock.cjs";

const POLL_MS = 1_000;
const ROOM_POLL_MS = 5_000;
const KEPT_BUILDS = 20;
const LOG_TAIL_LINES = 40;
const LISTED_FILES = 15;
// Memory and swap file a build starts with. One with less is likely to fail part-way.
// This much when nobody knows what the build needs, and never more.
const ROOM_BYTES = 4 * 1024 ** 3;
// Memory is looked at every two seconds, so a short build can use a little unseen.
const LEAST_ROOM_BYTES = 512 * 1024 ** 2;
const KEPT_MEMORY = 200;
// A small change compiles less than a big one, so running beside another build
// counts on the most of the last few runs, not on the last.
const KEPT_RUNS = 5;
// A repository's heaviest build says something about the next one only once
// this many of its commands were measured: the first few can all be light checks.
const ENOUGH_MEASURED = 5;
// Free memory says little about room for a second build: idle programs fill it,
// and the system moves them to disk when a build needs it. Builds that are
// working cannot be moved out, so side by side they may together use this much
// of the computer's memory.
const BUILDS_SHARE = 2 / 3;
// Memory and swap file together are a hard limit, past which programs fail.
// This much, as a share of memory, stays unpromised.
const SPARE_SHARE = 1 / 5;
const LOOK_STALE_MS = 15_000;
const HELD_FILE_MS = 15_000;
// Output that is still arriving after the build has ended is read to its end.
const LAST_OUTPUT_MS = 1_000;
// A program left running that keeps printing never falls quiet, so not for longer than this.
const MOST_LAST_OUTPUT_MS = 10_000;
const ROOM_WAIT_MS = 10 * 60_000;
/** Set for the build's own processes: a build script that asks again runs at once, or it would wait for itself. */
export const INSIDE_BUILD_ENV = "RELAY_BUILD_ID";
// What the session had, kept by the launcher when it sets this for Relay itself.
const CALLERS_ELECTRON_ENV = "RELAY_BUILD_CALLERS_ELECTRON";

const buildsDir = () => path.join(storeDir(), "builds");
const queuePath = () => path.join(buildsDir(), "queue.json");
const memoryPath = () => path.join(buildsDir(), "memory.json");
const recordDir = (id) => path.join(buildsDir(), id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

const readQueue = () => {
  const entries = readJsonForUpdateSync(queuePath())?.entries;
  return Array.isArray(entries) ? entries : [];
};

/**
 * A virus scanner or indexer can hold a file for seconds. Taken for an empty
 * queue, that would drop every request in it, so it is waited out.
 */
async function onceFree(work) {
  const from = Date.now();
  for (;;) {
    try { return work(); } catch (error) {
      if (!TRANSIENT_RENAME_CODES.has(error?.code) || Date.now() - from > HELD_FILE_MS) throw error;
    }
    await sleep(100);
  }
}

const currentQueue = () => onceFree(readQueue);

/** Change the queue. `change` gets the entries and returns what the caller wants back. */
async function withQueue(change) {
  fs.mkdirSync(buildsDir(), { recursive: true, mode: 0o700 });
  for (;;) {
    // A computer short of memory can stall a holder for seconds; stealing its
    // lock would let two builds start.
    const held = await onceFree(() => stateLock.withJsonLockStrict(queuePath(), () => {
      const entries = readQueue();
      const before = JSON.stringify(entries);
      const value = change(entries);
      if (JSON.stringify(entries) !== before) atomicWriteJsonSync(queuePath(), { entries });
      return value;
    }, { timeoutMs: 1_000, staleMs: 60_000 }));
    if (held.ok) return held.value;
    if (held.reason !== "timeout") throw new Error(`Relay could not open its build queue (${held.reason})`);
    await sleep(100);
  }
}

// ---- who is still there ----

const socketPath = (id) => (process.platform === "win32" ? `\\\\.\\pipe\\relay-build-${id}` : path.join(os.tmpdir(), `relay-build-${id}.sock`));

/** A session can have a temporary folder of its own, so a request says where it listens. */
const listensAt = (entry) => entry.socket || socketPath(entry.id);

async function announce(id) {
  const server = net.createServer((socket) => socket.destroy());
  server.listen(socketPath(id));
  await once(server, "listening");
  server.unref();
  return server;
}

function answers(entry) {
  return new Promise((resolve) => {
    const socket = net.connect(listensAt(entry));
    const done = (value) => { socket.destroy(); resolve(value); };
    // Silence is not death: a starved process can be slow to answer.
    socket.setTimeout(5_000, () => done(true));
    socket.once("connect", () => done(true));
    socket.once("error", (error) => done(error.code !== "ENOENT" && error.code !== "ECONNREFUSED"));
  });
}

/**
 * Whether a compiler outlived the request that started it. The number alone
 * proves nothing, since the system gives it to a new process later, so the
 * process must also have been born when the build started.
 */
function buildOutlivedOwner(entry) {
  if (!entry.childPid) return false;
  try { process.kill(entry.childPid, 0); } catch (error) { if (error.code !== "EPERM") return false; }
  const born = nativeIdentityBirth(nativeProcessIdentity(entry.childPid));
  // Unread is not dead: a computer short of memory can fail to say, and is asked again.
  return !born || Math.abs(born - entry.spawnedAt) < 15_000;
}

async function goneEntries(entries, ownId) {
  const gone = await Promise.all(entries.map(async (entry) => entry.id !== ownId && !(await answers(entry)) && !buildOutlivedOwner(entry)));
  return new Set(entries.filter((_, at) => gone[at]).map((entry) => entry.id));
}

function drop(entries, gone) {
  for (let at = entries.length - 1; at >= 0; at -= 1) if (gone.has(entries[at].id)) entries.splice(at, 1);
}

// ---- what makes two builds the same ----

// Settings that change what a compiler makes or where it puts it. Web builds
// write the ones with their framework's prefix into the pages they make.
const BUILD_ENV = /^(?:CARGO_(?!PKG_|MANIFEST_|HOME$)|RUST|CC$|CXX$|C(?:PP|XX)?FLAGS$|LDFLAGS$|GO(?:FLAGS|OS|ARCH)$|CGO_|CMAKE_|MAKEFLAGS$|GRADLE_|ANDROID_|DOTNET_|MSBUILD|NODE_ENV$|NODE_OPTIONS$|VITE_|NEXT_PUBLIC_|NUXT_PUBLIC_|REACT_APP_|VUE_APP_|EXPO_PUBLIC_)/i;

const programName = (command) => path.basename(String(command).replace(/\\/g, "/")).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, "");

/** How many jobs cargo runs at once does not change what it makes. */
function meaningfulArgs(command) {
  if (programName(command[0]) !== "cargo") return command;
  const kept = [];
  for (let at = 0; at < command.length; at += 1) {
    if (command[at] === "--") return [...kept, ...command.slice(at)];
    if (command[at] === "-j" || command[at] === "--jobs") { at += 1; continue; }
    if (/^(?:-j\d+|--jobs=.*)$/.test(command[at])) continue;
    kept.push(command[at]);
  }
  return kept;
}

const digest = (text) => createHash("sha256").update(text).digest("hex");

/** Windows cannot start the extensionless shell scripts npm puts beside its .cmd files. */
function programFile(program, { cwd = process.cwd(), env, platform = process.platform, resolve = resolveCommand }) {
  const extensions = platform !== "win32" || path.win32.extname(program) ? [""] : [".exe", ".com", ".cmd", ".bat"];
  const named = /[\\/]/.test(program) ? path.resolve(cwd, program) : program;
  for (const extension of extensions) {
    const file = resolve(named + extension, { env, platform });
    if (file) return file;
  }
  return null;
}

/** The program's real file: a name alone can be a different program in another folder, or another version. */
function startedFile(program, { cwd, env }) {
  let file = programFile(program, { cwd, env });
  try { file = fs.realpathSync.native(file); } catch { /* not found, so its name is all there is */ }
  return file && process.platform === "win32" ? file.toLowerCase() : file;
}

/**
 * What makes two builds the same. The files of the checkout are compared on
 * their own; a script a session keeps in a temporary folder is in none of
 * them, so what is in it counts here.
 */
export function buildKey({ command, cwd, env = process.env, without = [] }) {
  const file = startedFile(command[0], { cwd, env });
  const scripts = [file || command[0], ...command.slice(1)].flatMap((word) => [...String(word).matchAll(temporaryPaths())])
    .map(([script]) => scriptText(script)).filter((text) => text !== null).map(digest);
  return commandKey({ command, cwd, env, more: [...(file ? [file] : []), ...scripts, ...(without.length ? [{ without: [...without].sort() }] : [])] });
}

function commandKey({ command, cwd, env, more = [] }) {
  const folder = process.platform === "win32" ? path.resolve(cwd).toLowerCase() : path.resolve(cwd);
  const settings = Object.keys(env).filter((name) => BUILD_ENV.test(name)).sort().map((name) => [name, env[name]]);
  const [program, ...args] = meaningfulArgs(command);
  return digest(JSON.stringify([folder, programName(program), args, settings, ...more])).slice(0, 32);
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Finds paths inside the computer's temporary folders, written with either slash. */
function temporaryPaths() {
  const roots = [os.tmpdir(), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Temp"), ...(process.platform === "win32" ? [] : ["/tmp", "/private/tmp", "/var/tmp"])].filter(Boolean);
  for (const root of [...roots]) { try { roots.push(fs.realpathSync.native(root)); } catch { /* not on this computer */ } }
  const anySlash = [...new Set(roots.map((root) => root.replace(/[\\/]+$/, "")))].filter(Boolean).sort((a, b) => b.length - a.length)
    .map((root) => root.split(/[\\/]+/).map(escaped).join("[\\\\/]+"));
  return new RegExp(`(?<![\\w.\\\\/-])(?:${anySlash.join("|")})((?:[\\\\/]+[^\\\\/\\s"'\\x60;,|<>]+)+)`, process.platform === "win32" ? "gi" : "g");
}

const SCRIPT_FILE = /\.(?:ps1|sh|bash|bat|cmd|py|js|mjs|cjs|ts|rb|pl)$/i;
const MOST_SCRIPT_BYTES = 1024 * 1024;

function scriptText(file) {
  try {
    if (SCRIPT_FILE.test(file) && fs.statSync(file).size <= MOST_SCRIPT_BYTES) return fs.readFileSync(file, "utf8");
  } catch { /* the build may write it itself */ }
  return null;
}

/**
 * What a build's memory is remembered under. Sessions keep their logs, output
 * folders and scripts in temporary folders of their own, so the same build
 * never has the same command twice: only the last name of such a path counts,
 * and for a script what is in it. A finished build is never reused on this:
 * that takes `buildKey`.
 */
export function memoryKey({ command, cwd, env = process.env }) {
  const temporary = temporaryPaths();
  const shorten = (text) => String(text).replace(temporary, (_, rest) => `<temp>/${rest.split(/[\\/]+/).pop()}`);
  const steady = command.map((word, at) => (at === 0 ? word : String(word).replace(temporary, (file, rest) => {
    const text = scriptText(file);
    return `<temp>/${rest.split(/[\\/]+/).pop()}${text === null ? "" : `#${digest(shorten(text)).slice(0, 16)}`}`;
  })));
  return commandKey({ command: steady, cwd, env });
}

const showCommand = (command) => command.map((word) => (/^[\w@%+=:,./\\-]+$/.test(word) ? word : JSON.stringify(word))).join(" ");

export function parseBuildArgs(argv) {
  const options = { mine: [], out: [], without: [], check: false, fresh: false, copy: false, here: false, command: [] };
  for (let at = 0; at < argv.length; at += 1) {
    const word = argv[at];
    if (word === "--") { options.command = argv.slice(at + 1); break; }
    if (["--fresh", "--check", "--copy", "--here"].includes(word)) options[word.slice(2)] = true;
    else if (["--mine", "--out", "--without"].includes(word)) {
      const value = argv[at += 1];
      if (!value || value.startsWith("--")) throw new Error(`${word} needs a path after it`);
      options[word.slice(2)].push(value);
    } else throw new Error(`Unknown option ${word}. Put the build command after --`);
  }
  if (!options.command.length) throw new Error("Usage: relay build [--mine <path>]... [--out <file>]... [--check] [--fresh] [--copy | --here] [--without <path>]... -- <build command>");
  if (options.here && (options.copy || options.without.length)) throw new Error("--here builds in the folder itself, so it cannot go with --copy or --without");
  return options;
}

// ---- running the command ----

// cmd.exe reads its line before the program does, so each argument is quoted
// for the program and then every character cmd acts on is escaped, twice for a
// batch file, which reads its arguments again.
function cmdArgument(word) {
  const quoted = `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
  const escape = (text) => text.replace(/([()\][%!^"`<>&|;, *?])/g, "^$1");
  return escape(escape(quoted));
}

export function launchPlan(command, { cwd = process.cwd(), env = process.env, platform = process.platform, resolve = resolveCommand } = {}) {
  const [program, ...args] = command;
  if (platform !== "win32") return { file: program, args, options: { detached: true } };
  // The whole path with backslashes: cmd.exe takes the "/" of ./build.cmd for an option.
  const file = programFile(program, { cwd, env, platform, resolve });
  if (!file) throw new Error(`${program} was not found`);
  if (!/\.(?:cmd|bat)$/i.test(file)) return { file, args, options: {} };
  const program_ = file.replace(/([()\][%!^"`<>&|;, *?])/g, "^$1");
  return { file: env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${[program_, ...args.map(cmdArgument)].join(" ")}"`], options: { windowsVerbatimArguments: true } };
}

function stopTree(child) {
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  else try { process.kill(-child.pid, "SIGTERM"); } catch {}
}

/** Run it with its output passed through and kept. Resolves to the exit code. */
async function runCommand({ command, cwd, env, id, logPath, io, onStart }) {
  const plan = launchPlan(command, { cwd, env });
  const log = fs.createWriteStream(logPath);
  const child = spawn(plan.file, plan.args, { cwd, env: { ...env, [INSIDE_BUILD_ENV]: id }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, ...plan.options });
  child.stdout.on("data", (chunk) => { io.out(chunk); log.write(chunk); });
  child.stderr.on("data", (chunk) => { io.err(chunk); log.write(chunk); });
  const ended = new Promise((resolve, reject) => {
    child.once("error", reject);
    const finish = (code, signal) => resolve(code ?? 128 + (os.constants.signals[signal] || 1));
    child.once("close", finish);
    // A compile server a build leaves running can hold its output open for as
    // long as it lives. The build is over all the same, as it is in a shell.
    child.once("exit", (code, signal) => {
      const done = () => { child.stdout.destroy(); child.stderr.destroy(); finish(code, signal); };
      let quiet = null;
      const wait = () => {
        clearTimeout(quiet);
        // On a starved computer the time can pass with output still unread, so
        // one more round of reading comes first.
        const timer = quiet = setTimeout(() => setImmediate(() => { if (quiet === timer) done(); }), LAST_OUTPUT_MS);
      };
      wait();
      const latest = setTimeout(done, MOST_LAST_OUTPUT_MS);
      child.stdout.on("data", wait);
      child.stderr.on("data", wait);
      child.once("close", () => { clearTimeout(quiet); clearTimeout(latest); quiet = null; });
    });
  });
  try {
    await Promise.race([once(child, "spawn"), ended]);
    await onStart(child);
    return await ended;
  } finally {
    log.end();
    await once(log, "close").catch(() => {});
  }
}

// ---- what a build left behind ----

const fileStamp = (file) => {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? { size: stat.size, mtimeMs: stat.mtimeMs } : null;
  } catch { return null; }
};

/** Whether each file is still the one this build made: the next build of the same thing replaces it. */
export function outputsStand(build, outputs) {
  return outputs.length > 0 && outputs.every((file) => {
    const now = fileStamp(file);
    if (!now) return false;
    const then = build.outputs?.[file];
    if (then) return then.size === now.size && then.mtimeMs === now.mtimeMs;
    return now.mtimeMs >= build.startedAt && now.mtimeMs <= build.finishedAt;
  });
}

const versionsOf = (id) => {
  const saved = readJson(path.join(recordDir(id), "files.json"));
  return saved ? new Map(saved) : null;
};

function finishedBuilds() {
  let names = [];
  try { names = fs.readdirSync(buildsDir(), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name); } catch {}
  return names.map((name) => readJson(path.join(recordDir(name), "build.json"))).filter((build) => build?.finishedAt).sort((a, b) => b.finishedAt - a.finishedAt);
}

function tidy() {
  let queue;
  try { queue = readQueue(); } catch { return; }
  const keep = new Set([...finishedBuilds().slice(0, KEPT_BUILDS).map((build) => build.id), ...queue.map((entry) => entry.id)]);
  let names = [];
  try { names = fs.readdirSync(buildsDir(), { withFileTypes: true }); } catch {}
  for (const entry of names) {
    // Only folders this file named, and never one a request is still setting up.
    if (!entry.isDirectory() || !/^[0-9a-f]{12}$/.test(entry.name) || keep.has(entry.name)) continue;
    try {
      if (Date.now() - fs.statSync(recordDir(entry.name)).mtimeMs > 60 * 60_000) fs.rmSync(recordDir(entry.name), { recursive: true, force: true });
    } catch {}
  }
}

// ---- how much memory a build needs ----

const memoryUsed = (read = readJson) => {
  const saved = read(memoryPath())?.builds;
  return Array.isArray(saved) ? saved : [];
};

const folderName = (folder) => (process.platform === "win32" ? path.resolve(folder).toLowerCase() : path.resolve(folder));

const repositories = new Map();

/** The git directory all worktrees of one repository share, or the folder itself when it is not a checkout. */
export function repositoryOf(folder) {
  const known = repositories.get(folder);
  if (known) return known;
  let found = folder;
  const dotGit = path.join(folder, ".git");
  try {
    let gitDir = dotGit;
    // A linked worktree has a file here that says where its git directory is.
    if (fs.statSync(dotGit).isFile()) gitDir = path.resolve(folder, /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, "utf8"))[1].trim());
    let common = ".";
    try { common = fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim(); } catch { /* the main checkout has none */ }
    found = fs.realpathSync.native(path.resolve(gitDir, common));
  } catch { /* no checkout, or one that is gone */ }
  const name = folderName(found);
  repositories.set(folder, name);
  return name;
}

/**
 * What is remembered of a repository's builds. One an older Relay measured has
 * no repository with it, so that is read from its folder while it exists. Null
 * when one of them worked in a virtual machine or a service: nothing then tells
 * whether the next one will.
 */
function repositoryBuilds(saved, repository) {
  const builds = saved.filter((build) => (build.repository || (build.project && repositoryOf(build.project))) === repository);
  return builds.some((build) => build.elsewhere) ? null : builds;
}

/**
 * What this build used last time. For a new command, the most any other build
 * of its repository used. Null when nothing is known.
 */
function usedBefore({ key, repository, elsewhere }) {
  const saved = memoryUsed();
  const same = saved.find((build) => build.key === key);
  if (same) return same.elsewhere ? null : same.bytes;
  const others = (!elsewhere && repositoryBuilds(saved, repository)) || [];
  return others.length ? Math.max(...others.map((build) => build.bytes)) : null;
}

/** What a build of this repository that was never measured counts as. Null when too little is known. */
function assumedPeak(saved, repository) {
  const measured = (repositoryBuilds(saved, repository) || []).filter((build) => build.recent?.length);
  if (measured.length < ENOUGH_MEASURED) return null;
  // Those can all have been light, so never less than a build nobody knows is given.
  return Math.max(roomNeeded(null), ...measured.flatMap((build) => build.recent));
}

/** The most this build used in its last few runs, or what it is assumed to need. Null when neither is known: it then runs alone. */
function expectedPeak({ key, repository, elsewhere }) {
  const saved = memoryUsed();
  const recent = saved.find((build) => build.key === key)?.recent;
  if (recent?.length) return Math.max(...recent);
  return elsewhere ? null : assumedPeak(saved, repository);
}

/** Put one build first in what is remembered. Builds can end together, so this is called with the queue held. */
function keepMemory(saved, build) {
  atomicWriteJsonSync(memoryPath(), { builds: [build, ...saved.filter((one) => one.key !== build.key)].slice(0, KEPT_MEMORY) });
}

function rememberMemory({ key, project, repository, bytes, complete }) {
  const saved = memoryUsed(readJsonForUpdateSync);
  const before = saved.find((build) => build.key === key);
  // A build that failed, or had nothing new to compile, says only what it needed
  // at least. That counts when it is more than the next one would be given.
  if (!complete && !(bytes > (before?.bytes ?? assumedPeak(saved, repository) ?? Infinity))) return;
  keepMemory(saved, { key, project, repository, bytes, recent: [bytes, ...(before?.recent || [])].slice(0, KEPT_RUNS) });
}

/** An older Relay reads this as a build it has not measured, in need of as much as any. */
function rememberElsewhere({ key, project, repository }) {
  keepMemory(memoryUsed(readJsonForUpdateSync), { key, project, repository, bytes: ROOM_BYTES, recent: [], elsewhere: true });
}

/** The command, and what is in the scripts it names. */
function commandTexts({ command, cwd }) {
  const text = command.join(" ");
  return [text, ...(text.match(/[^\s"'`;|&<>()]+/g) || []).map((word) => scriptText(path.resolve(cwd, word)) || "")];
}

/** Whether the command, or a script it names, says it hands its work to a virtual machine or a service. */
const goesElsewhere = (asked) => commandTexts(asked).some(namesElsewhere);

function roomNeeded(used) {
  const most = Math.min(ROOM_BYTES, os.totalmem() / 4);
  return used === null ? most : Math.min(most, Math.max(LEAST_ROOM_BYTES, used));
}

// ---- whose turn it is ----

const lookPath = (id) => path.join(recordDir(id), "memory.json");

/** What a running build held a moment ago, and what the computer could still promise then. Null when nobody has looked lately. */
function lastLook(id) {
  const look = readJson(lookPath(id));
  return look && Math.abs(Date.now() - look.at) < LOOK_STALE_MS ? look : null;
}

const reserved = (entry) => Math.max(LEAST_ROOM_BYTES, entry.peak);
const isMeasured = (entry) => Number.isFinite(entry.peak);

/**
 * Whether the waiting build `id` may start: "alone", "main" (first in line,
 * beside what is left of earlier ones), "side" (past others, beside the main
 * build) or null.
 *
 * A build may pass others only while a main build runs. When that ends the
 * first in line is next, so small builds cannot keep a big one waiting for ever.
 */
export function turnFor(entries, id, { total = os.totalmem(), look = lastLook } = {}) {
  const active = entries.filter((entry) => entry.state !== "waiting");
  const waiting = entries.filter((entry) => entry.state === "waiting");
  if (!active.length) return waiting[0]?.id === id ? "alone" : null;
  if (!active.every(isMeasured)) return null;
  // Until one of them has been looked at, how near the hard limit is is not known.
  const looks = active.map((entry) => look(entry.id));
  const left = Math.min(...looks.map((seen) => seen?.left ?? Infinity));
  if (left === Infinity) return null;
  const growth = active.reduce((sum, entry, at) => sum + Math.max(0, reserved(entry) - (looks[at]?.using || 0)), 0);
  const room = Math.min(
    // One can turn out to need more than it counted as.
    total * BUILDS_SHARE - active.reduce((sum, entry, at) => sum + Math.max(reserved(entry), looks[at]?.using || 0), 0),
    left - growth - total * SPARE_SHARE,
  );
  const main = active.some((entry) => !entry.side);
  for (const entry of main ? waiting : waiting.slice(0, 1)) {
    // Asked by an older Relay, which starts when it is first whatever else runs.
    if (entry.peak === undefined) return null;
    // Compilers lock their project's folder, or fail when another is in it.
    if (!isMeasured(entry) || reserved(entry) > room || active.some((one) => one.project === entry.project)) continue;
    return entry.id === id ? (main ? "side" : "main") : null;
  }
  return null;
}

const gigabytes = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

const minutes = (ms) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);
const listed = (names) => `${names.slice(0, LISTED_FILES).join(", ")}${names.length > LISTED_FILES ? ` and ${names.length - LISTED_FILES} more` : ""}`;

/** The files Relay saw this session edit, so that one it forgot to name still counts as its own. */
async function editedBySession({ worktree, cwd, env }) {
  try {
    const [{ sessionWorkspace }, { sessionOwnEdits, codexRolloutPath }, { claudeTranscriptPath }, { claudeHome }] = await Promise.all([
      import("./session-workspace.js"), import("./session-edits.js"), import("./session-directory.js"), import("./host-paths.js"),
    ]);
    const codex = String(env.CODEX_THREAD_ID || "").trim();
    const claude = String(env.CLAUDE_CODE_SESSION_ID || "").trim();
    if (!codex && !claude) return [];
    const transcriptPath = codex ? codexRolloutPath(codex) : claudeTranscriptPath(env.CLAUDE_CONFIG_DIR || claudeHome(), worktree, claude);
    const workspace = await sessionWorkspace(worktree);
    const edits = await sessionOwnEdits({ provider: codex ? "codex" : "claude", transcriptPath, workspace, cwd });
    return (edits?.editedFiles || []).map((name) => name.replace(/\\/g, "/"));
  } catch { return []; }
}

const defaultIo = {
  out: (chunk) => process.stdout.write(chunk),
  err: (chunk) => process.stderr.write(chunk),
};

/**
 * Get a build: reuse, join, or wait for a turn and make it. Resolves to
 * { exitCode, how: "reused" | "joined" | "built" | "inside" }.
 */
export async function requestBuild(options, {
  cwd = process.cwd(), env = process.env, io = defaultIo, bytesLeft = memoryLeft, roomWaitMs = ROOM_WAIT_MS, roomPollMs = ROOM_POLL_MS, onStopper = () => {}, watch = watchMemory, others: countOthers = othersAtWork,
} = {}) {
  const say = (line) => io.err(`Relay: ${line}\n`);
  const { command, fresh } = options;
  const id = randomBytes(6).toString("hex");
  if (env[INSIDE_BUILD_ENV]) {
    fs.mkdirSync(recordDir(id), { recursive: true });
    const exitCode = await runCommand({ command, cwd, env, id: env[INSIDE_BUILD_ENV], logPath: path.join(recordDir(id), "output.log"), io, onStart: (child) => onStopper(() => stopTree(child)) });
    return { exitCode, how: "inside" };
  }

  const { worktree = "", repo = "", folder = path.basename(cwd) } = await sessionCheckout(cwd);
  const outputs = options.out.map((file) => path.resolve(cwd, file));
  if ((options.copy || options.without?.length) && !worktree) throw new Error("--copy and --without need a git checkout");
  const without = options.without?.length ? relativeToRoot(options.without, { root: worktree, cwd }) : [];
  if (without.includes("")) throw new Error("--without cannot leave out the whole project");
  /** The folder as this build is to see it: what is left out counts as it was last committed. */
  const readFolder = async () => {
    const files = await fileVersions(worktree);
    if (!without.length) return files;
    for (const name of [...files.keys()]) if (coveredBy(name, without)) files.delete(name);
    for (const [name, version] of await commitVersions("HEAD", worktree)) if (coveredBy(name, without)) files.set(name, version);
    return files;
  };
  let asked = null;
  if (worktree) {
    try { asked = await readFolder(); } catch (error) { say(`could not read this folder's files (${String(error.message).split("\n")[0]}), so this build is not shared.`); }
  }
  let mine = null;
  if (options.mine.length) {
    if (!worktree) throw new Error("--mine needs a git checkout");
    mine = relativeToRoot(options.mine, { root: worktree, cwd });
    if (asked) {
      const committed = new Set(asked.keys());
      for (const name of mine) {
        const known = name === "" || [...committed].some((file) => coveredBy(file, [name]));
        // A file this session deleted is its work too; one git ignores cannot be checked.
        if (!known && fs.existsSync(path.join(worktree, name))) throw new Error(`git ignores ${name}, so Relay cannot tell whether a build has it. Use --fresh instead.`);
        if (!known) say(`${name} is not in this folder, so it only matches a build made without it.`);
      }
    }
    mine = [...new Set([...mine, ...(await editedBySession({ worktree, cwd, env }))])].filter((name) => !coveredBy(name, without));
  }
  const key = buildKey({ command, cwd, env, without });
  // Two worktrees of one repository are two projects, each with a folder of its own to lock.
  const project = folderName(worktree || cwd);
  const remembered = { key: memoryKey({ command, cwd, env }), project, repository: repositoryOf(project) };
  const wanted = { ...remembered, elsewhere: goesElsewhere({ command, cwd }) };

  const others = (names) => {
    if (names.length) say(`it does not have the latest of: ${listed(names)}. If you need any of those, ask again with --fresh.`);
  };
  const tail = (buildId) => {
    const logPath = path.join(recordDir(buildId), "output.log");
    let text = "";
    try { text = fs.readFileSync(logPath, "utf8"); } catch {}
    io.out(`${text.trimEnd().split(/\r?\n/).slice(-LOG_TAIL_LINES).join("\n")}\n`);
    say(`whole output: ${logPath}`);
    const build = buildRecord(buildId);
    if (build?.copy && build.exitCode === 0) say(`this is build ${buildId}, made in ${build.copy.root}. When your own work in it is good, say so: relay-build ready ${buildId}`);
  };

  let toldOut = false;
  const reuse = () => {
    for (const build of finishedBuilds()) {
      if (build.key !== key) continue;
      const built = versionsOf(build.id);
      const held = built && buildHolds({ built, unsteady: build.unsteady, asked, mine });
      if (!held?.holds) continue;
      // Newest first. A fresh failure for these files rules out older
      // successes, even when the failed command left an old output in place.
      if (build.exitCode !== 0) return null;
      // Of a test run only the result is wanted, and that is kept with it.
      if (!(options.check && !outputs.length) && !outputsStand(build, outputs)) {
        if (!outputs.length && !toldOut) say("a finished build has your files, but Relay cannot tell whether its result is still there. Name the file it makes with --out <file> to reuse it, or say --check if only passing or failing matters.");
        toldOut = true;
        continue;
      }
      say(`no build needed. One finished ${minutes(Date.now() - build.finishedAt)} ago has ${mine ? "your files" : "exactly these files"}.`);
      others(held.others);
      tail(build.id);
      return { exitCode: 0, how: "reused", buildId: build.id };
    }
    return null;
  };

  /** A copy to build in when others work in this folder, or the session asked for one. Null to build in the folder itself. */
  const copyIfShared = async () => {
    const wanted = options.copy || without.length > 0;
    const count = await countOthers(worktree, { env }).catch(() => 0);
    if (!wanted && !count) return null;
    const why = await cannotCopy(worktree) || (namesFolder(commandTexts({ command, cwd }), worktree) ? "the command names the shared folder itself; with paths inside the project written from its top folder it could" : "");
    try {
      if (why) throw new Error(why);
      say(`${count ? `${count === 1 ? "another session is" : `${count} other sessions are`} working in this folder, so this build is made from` : "making this build from"} an exact copy of it as it is now. Edits from here on are not in it.`);
      const copy = await makeCopy({ worktree, without, scratch: recordDir(id) });
      if (copy.missed.length) say(`these files git ignores could not be copied: ${listed(copy.missed)}.`);
      return copy;
    } catch (error) {
      if (wanted) throw new Error(`no copy of this folder could be made: ${error.message}`);
      say(`this build runs in the shared folder itself, because ${why || `no copy could be made (${error.message})`}. Edits made while it runs can get into it, and it cannot be landed.`);
      return null;
    }
  };
  /** The files named with --out, put where a build in the shared folder would have made them. */
  const bringBack = async (copy) => {
    for (const file of outputs) {
      const from = insideCopy(copy.root, worktree, file);
      if (!path.relative(worktree, file).startsWith("..") && fs.existsSync(from) && !(fs.statSync(from).isFile() && await handOver(from, file))) say(`${file} could not be replaced, because it is a folder or in use. The new one is ${from}.`);
    }
  };

  const server = await announce(id);
  const request = {
    id, pid: process.pid, socket: socketPath(id), key, state: "waiting", shares: Boolean(asked), askedAt: Date.now(),
    command: showCommand(command).slice(0, 300), folder, cwd, ...(repo ? { repo } : {}),
    project, repository: remembered.repository, peak: null,
    session: String(env.CODEX_THREAD_ID || env.CLAUDE_CODE_SESSION_ID || ""),
  };
  // An older Relay with another temporary folder can take this request for
  // gone, and a damaged queue starts again empty: it asks again.
  const ownIn = (entries) => {
    let own = entries.find((entry) => entry.id === id);
    if (!own) {
      own = { ...request };
      if (!stopped) entries.push(own);
    }
    return own;
  };
  let child = null;
  let stopped = false;
  const leave = () => withQueue((entries) => drop(entries, new Set([id])));
  onStopper(async () => { stopped = true; stopTree(child); await leave(); });
  const refused = new Set();
  try {
    for (;;) {
      // ---- join one that has, or will have, these files ----
      // The queue is read before the finished builds, and a build is recorded
      // before it leaves the queue, so none is missed as it moves on.
      const queue = await currentQueue();
      const gone = await goneEntries(queue, id);
      let candidate = null;
      if (asked && !fresh) {
        const now = await readFolder().catch(() => asked);
        for (const entry of queue) {
          if (entry.key !== key || gone.has(entry.id) || refused.has(entry.id) || !entry.shares) continue;
          if (entry.state === "running") {
            const built = versionsOf(entry.id);
            if (!built || !buildHolds({ built, asked, current: now, mine }).holds) { refused.add(entry.id); continue; }
          }
          // One that has not started yet reads the folder when it does.
          candidate = entry;
          break;
        }
        const reused = candidate ? null : reuse();
        if (reused) return reused;
      }
      const joined = await withQueue((entries) => {
        drop(entries, gone);
        if (candidate) return { ...candidate };
        // Another request can have come in, or started, since the queue was read.
        const missed = asked && !fresh && entries.find((entry) => entry.key === key && entry.shares && !refused.has(entry.id));
        if (missed) return missed.state === "running" ? { again: true } : { ...missed };
        ownIn(entries).peak = expectedPeak(wanted);
        return null;
      });
      if (joined?.again) continue;
      if (!joined) break;

      say(`${joined.state === "running" ? "the same build is running with your files in it" : "the same build is already waiting and will pick up your files when it starts"}. Waiting for that one instead of starting another.`);
      let look = 0;
      while (!stopped && (await currentQueue()).some((entry) => entry.id === joined.id)) {
        await sleep(POLL_MS);
        look += 1;
        if (look % 10 === 0 && (await goneEntries((await currentQueue()).filter((entry) => entry.id === joined.id), id)).size) break;
      }
      if (stopped) return { exitCode: 130, how: "stopped" };
      const build = readJson(path.join(recordDir(joined.id), "build.json"));
      refused.add(joined.id);
      if (!build?.finishedAt) { say("that build was stopped before it finished, so I'm asking again."); continue; }
      const built = versionsOf(joined.id);
      const current = await readFolder().catch(() => asked);
      const held = built ? buildHolds({ built, unsteady: build.unsteady, asked, current, mine }) : { holds: false, lacking: [] };
      if (!held.holds) { say(`that build missed some of ${mine ? "your" : "the"} files, which changed around it: ${listed(held.lacking)}. Asking again.${mine ? "" : " With --mine <path>, only your own files have to match."}`); continue; }
      // The caller we joined may only have wanted a check, or another
      // build may have replaced the output while we waited.
      if (build.exitCode === 0 && outputs.length && !outputsStand(build, outputs)) {
        say("the build finished, but Relay cannot confirm that the requested output is still there. Asking again.");
        continue;
      }
      say(`${build.exitCode === 0 ? "the build finished" : `the build failed with exit code ${build.exitCode}`} after ${minutes(build.finishedAt - build.startedAt)}.`);
      others(held.others);
      tail(joined.id);
      return { exitCode: build.exitCode, how: "joined", buildId: joined.id };
    }

    // ---- wait for a turn ----
    let told = "";
    let turn = null;
    for (;;) {
      if (stopped) return { exitCode: 130, how: "stopped" };
      const gone = await goneEntries(await currentQueue(), id);
      const ahead = await withQueue((entries) => {
        drop(entries, gone);
        const own = ownIn(entries);
        const at = entries.indexOf(own);
        // The same build, or others of its repository, can have been measured while this one waited.
        own.peak = expectedPeak(wanted);
        turn = turnFor(entries, id);
        if (turn) {
          own.state = "starting";
          if (turn === "side") own.side = true;
          Object.assign(request, own);
          return null;
        }
        const before = entries.filter((entry, place) => entry !== own && (place < at || entry.state !== "waiting"));
        return { first: before.find((entry) => entry.state !== "waiting") || before[0], count: before.length, unmeasured: own.peak === null };
      });
      if (!ahead) break;
      if (stopped) return { exitCode: 130, how: "stopped" };
      const { first, count } = ahead;
      const line = `waiting for a turn. ${count === 1 ? "One build is" : `${count} builds are`} ahead; ${first.state === "waiting" ? "first" : "running now"} is ${first.command} in ${first.folder}${first.startedAt ? `, running for ${minutes(Date.now() - first.startedAt)}` : ""}.${!told && ahead.unmeasured ? " Relay has not measured this build yet, so for now it can only run alone." : ""}`;
      if (told !== `${first.id}:${count}`) say(line);
      told = `${first.id}:${count}`;
      await sleep(POLL_MS);
    }
    if (turn !== "alone") say("there is memory for this build beside what is running, so starting now.");

    // Idle programs fill memory and move to disk when a build needs it, so only
    // the hard limit is worth waiting for: past it the build fails.
    if (turn === "alone") {
      const from = Date.now();
      const used = usedBefore(wanted);
      const needed = roomNeeded(used);
      // A computer that does not say is not waited for.
      const short = async () => { const left = await bytesLeft(); return left !== null && left < needed ? left : null; };
      let left = await short();
      if (left !== null) say(`only ${gigabytes(left)} of memory and swap file is left, so waiting for ${gigabytes(needed)} before starting${used === null ? ", as it does not know yet what this build needs" : ""}.`);
      while (left !== null && Date.now() - from < roomWaitMs && !stopped) {
        await sleep(roomPollMs);
        left = await short();
      }
      if (left !== null && !stopped) say("memory is still short after waiting. Starting anyway.");
    }
    if (stopped) return { exitCode: 130, how: "stopped" };

    // ---- build ----
    fs.mkdirSync(recordDir(id), { recursive: true, mode: 0o700 });
    let memory = null;
    let wentElsewhere = null;
    const copy = worktree && !options.here ? await copyIfShared() : null;
    if (stopped) return { exitCode: 130, how: "stopped" };
    const runIn = copy ? insideCopy(copy.root, worktree, path.join(worktree, relativeToRoot([cwd], { root: worktree, cwd })[0])) : cwd;
    if (copy) fs.mkdirSync(runIn, { recursive: true });
    // Read while the build runs: it says whose work this build holds.
    const owners = copy ? folderOwners(worktree, { env }).catch(() => []) : null;
    const built = copy ? await commitVersions(copy.commit, worktree) : asked ? await readFolder().catch(() => null) : null;
    if (built) atomicWriteJsonSync(path.join(recordDir(id), "files.json"), [...built]);
    const last = built && finishedBuilds().find((build) => build.key === key && build.exitCode === 0);
    const lastFiles = last && versionsOf(last.id);
    const nothingNew = Boolean(lastFiles) && !last.unsteady?.length && !changedBetween(lastFiles, built).length;
    const startedAt = Date.now();
    let exitCode;
    try {
      exitCode = await runCommand({
        command, cwd: runIn, env: copy ? { ...env, PWD: runIn } : env, id, logPath: path.join(recordDir(id), "output.log"), io,
        onStart: async (started) => {
          child = started;
          memory = watch(started.pid, {
            onLook: (using, left, elsewhere) => {
              // Missing one only keeps others waiting.
              try { atomicWriteJsonSync(lookPath(id), { using, left, at: Date.now() }); } catch {}
              if (!elsewhere || wentElsewhere) return;
              // What it needs cannot be seen, so nothing more starts beside it.
              wentElsewhere = withQueue((entries) => {
                request.peak = null;
                const own = entries.find((entry) => entry.id === id);
                if (own) own.peak = null;
                rememberElsewhere(remembered);
              }).catch(() => {});
            },
          });
          if (stopped) return stopTree(child);
          return withQueue((entries) => {
            Object.assign(ownIn(entries), { state: "running", startedAt, spawnedAt: Date.now(), childPid: started.pid, shares: Boolean(built) });
          });
        },
      });
    } catch (error) {
      say(`the build could not start: ${error.message}`);
      exitCode = 127;
    }
    const bytes = memory ? memory.stop() : null;
    await wentElsewhere;
    if (stopped) return { exitCode: 130, how: "stopped" };
    const finishedAt = Date.now();
    if (bytes !== null) await withQueue(() => rememberMemory({ ...remembered, bytes, complete: exitCode === 0 && !nothingNew })).catch(() => {});
    // Nobody else writes in a copy, so what it was made from is what the build read.
    const after = copy ? built : built ? await readFolder().catch(() => null) : null;
    const changed = copy ? await changedByBuild(copy.root).catch(() => ["(Relay could not tell)"]) : [];
    if (copy && exitCode === 0) await bringBack(copy);
    const stamps = Object.fromEntries(outputs.map((file) => [file, fileStamp(file)]).filter(([, stamp]) => stamp));
    if (built && after) {
      atomicWriteJsonSync(path.join(recordDir(id), "build.json"), {
        id, key, command: showCommand(command), folder, cwd, startedAt, finishedAt, exitCode, unsteady: changedBetween(built, after), outputs: stamps,
        ...(copy ? { copy: { worktree, root: copy.root, base: copy.base, branch: copy.branch, commit: copy.commit, changed, without }, owners: await owners } : {}),
      });
    }
    if (copy) {
      if (changed.length) say(`the build changed files of the project, in its copy only: ${listed(changed)}. Copy them from ${copy.root} if they belong in the project.`);
      if (exitCode === 0) say(`this was build ${id}, made in ${runIn}, where the next build will replace it. When your own work in it is good, say so: relay-build ready ${id}`);
      else say(`this was build ${id}, made in ${runIn}. If it failed only because it needs something outside the project folder, ask again with --here.`);
    }
    if (exitCode === 0) for (const file of outputs) if (!stamps[file]) if (!fs.existsSync(copy ? insideCopy(copy.root, worktree, file) : file)) say(`the build finished, but ${file} is not there. Check the path given with --out.`);
    tidy();
    await tidyCopies((await currentQueue()).map((entry) => entry.project)).catch(() => {});
    return { exitCode, how: "built", buildId: id };
  } finally {
    // Once it no longer answers, the others drop it themselves.
    await leave().catch(() => {});
    server.close();
  }
}

/** The session's own environment: with what the launcher set for Relay, a build could not start an Electron app. */
export function sessionEnv(env = process.env) {
  const { [CALLERS_ELECTRON_ENV]: kept, ...own } = env;
  if (kept === undefined) return own;
  delete own.ELECTRON_RUN_AS_NODE;
  const before = kept.replace(/^was:/, "");
  return before ? { ...own, ELECTRON_RUN_AS_NODE: before } : own;
}

const buildRecord = (id) => readJson(path.join(recordDir(id), "build.json"));

/** `relay build ready <build>`: this session's own work in that build is good to land. */
async function readyCommand([id = "", ...more], { env = process.env } = {}) {
  const session = sessionIn(env);
  const build = /^[0-9a-f]{12}$/.test(id) && !more.length ? buildRecord(id) : null;
  if (!build) { console.error("Relay: Usage: relay build ready <build>. The build's name is in its output."); return 2; }
  if (!session) { console.error("Relay: only an AI session can say this, and Relay cannot tell which one this is."); return 2; }
  if (!build.copy || build.exitCode !== 0) { console.error(`Relay: ${build.copy ? "that build failed" : "that build was not made from a copy"}, so it cannot be landed.`); return 2; }
  await markReady(recordDir(id), session);
  console.error(`Relay: noted that your work in build ${id} is ready.`);
  return 0;
}

/** Run `work` while no build works in this project's build folder. */
async function holdProject(worktree, work) {
  const id = randomBytes(6).toString("hex");
  const project = folderName(worktree);
  const server = await announce(id);
  const entry = { id, pid: process.pid, socket: socketPath(id), key: `land-${id}`, state: "running", shares: false, askedAt: Date.now(), startedAt: Date.now(), command: "relay land", folder: path.basename(worktree), cwd: worktree, project, peak: LEAST_ROOM_BYTES, session: "" };
  try {
    for (let told = false; ; told = true) {
      const gone = await goneEntries(await currentQueue(), id);
      const busy = await withQueue((entries) => {
        drop(entries, gone);
        const other = entries.find((one) => one.state !== "waiting" && one.project === project);
        if (!other) entries.push(entry);
        return other;
      });
      if (!busy) break;
      if (!told) console.error(`Relay: this project checks commits with a hook, which runs in the build folder. Waiting for ${busy.command} to finish there.`);
      await sleep(POLL_MS);
    }
    return await work();
  } finally {
    await withQueue((entries) => drop(entries, new Set([id]))).catch(() => {});
    server.close();
  }
}

/** `relay land`. A command of its own, so that allowing builds does not allow commits. */
export async function landCommand(argv) {
  try {
    const { id, message, allowed } = parseLandArgs(argv);
    const build = buildRecord(id);
    const landed = await landBuild({ build, recordDir: recordDir(id), message, allowed, env: sessionEnv(), hold: (work) => holdProject(build.copy.worktree, work) });
    atomicWriteJsonSync(path.join(recordDir(id), "build.json"), { ...build, landed: { commit: landed.commit, at: Date.now() } });
    console.error(`Relay: ${landed.branch} is now ${landed.commit.slice(0, 10)}, exactly what build ${id} was made from: ${listed(landed.files)}. Nothing was pushed.`);
    return 0;
  } catch (error) {
    console.error(`Relay: ${error instanceof CannotLand ? `not landed, and nothing was changed.\n${error.message}` : error.message}`);
    return error instanceof CannotLand ? 1 : 2;
  }
}

/** The command line's way in. */
export async function buildCommand(argv) {
  if (argv[0] === "ready") return readyCommand(argv.slice(1), { env: sessionEnv() });
  let options;
  try { options = parseBuildArgs(argv); } catch (error) { console.error(`Relay: ${error.message}`); return 2; }
  let stop = null;
  let stopping = false;
  const onSignal = async () => {
    if (stopping) return;
    stopping = true;
    try { await stop?.(); } finally { process.exit(130); }
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, onSignal);
  try {
    return (await requestBuild(options, { env: sessionEnv(), onStopper: (stopper) => { stop = stopper; } })).exitCode;
  } catch (error) {
    console.error(`Relay: ${error.message}`);
    return 2;
  }
}

// ---- what other sessions are told ----

/** Builds on this computer now, in order. Commands and folders stay on this computer. */
export async function currentBuilds({ cwd = "", session = "" } = {}) {
  const entries = await currentQueue();
  const gone = await goneEntries(entries, "");
  return entries.filter((entry) => !gone.has(entry.id)).map((entry) => ({
    command: entry.command,
    folder: entry.folder,
    state: entry.state === "running" ? "running" : "waiting",
    since: new Date(entry.startedAt || entry.askedAt).toISOString(),
    ...(cwd && path.relative(entry.cwd, cwd) === "" ? { sameFolder: true } : {}),
    ...(session && entry.session === session ? { yours: true } : {}),
  }));
}

const SHOWN_COPIES = 3;

/** The last builds made from copies of this folder: what passed, whose work is in it and who has not called theirs ready. */
export async function folderBuilds({ worktree, session = "" }) {
  const own = folderName(worktree);
  const builds = finishedBuilds().filter((build) => build.copy && folderName(build.copy.worktree) === own).slice(0, SHOWN_COPIES);
  return Promise.all(builds.map(async (build) => {
    const names = [...new Set((build.owners || []).flatMap((owner) => owner.files || []))];
    const { quiet } = unsettled({ paths: names, owners: build.owners || [], ready: await readySessions(recordDir(build.id)), self: "" });
    return {
      build: build.id,
      command: build.command.slice(0, 300),
      passed: build.exitCode === 0,
      finishedAt: new Date(build.finishedAt).toISOString(),
      ...(build.landed ? { landedAs: build.landed.commit } : {}),
      ...(build.exitCode === 0 && !build.landed && quiet.size ? { notReady: [...quiet].map(([owner, files]) => ({ session: sessionName(owner), files: files.slice(0, LISTED_FILES), ...(session && owner.session === session ? { yours: true } : {}) })) } : {}),
    };
  }));
}

const shQuote = (value) => `'${value.replaceAll("'", `'"'"'`)}'`;

/**
 * A short command that stays the same when Relay updates, so an agent's shell
 * can run it and a person who allowed it once is not asked again.
 */
export function ensureBuildLauncher({ bin, node = process.execPath, platform = process.platform } = {}) {
  const directory = path.join(storeDir(), "bin");
  const file = path.join(directory, "relay-build");
  const slashes = (value) => (platform === "win32" ? value.replace(/\\/g, "/") : value);
  const write = (target, source) => {
    let current = "";
    try { current = fs.readFileSync(target, "utf8"); } catch {}
    if (current === source) return;
    const temporary = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, source, { mode: 0o700 });
    fs.renameSync(temporary, target);
  };
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const landFile = path.join(directory, "relay-land");
  const script = (what, command) => `#!/bin/sh\n# Written by Relay. ${what}\n${CALLERS_ELECTRON_ENV}="was:\${ELECTRON_RUN_AS_NODE-}" ELECTRON_RUN_AS_NODE=1 exec ${shQuote(slashes(node))} ${shQuote(slashes(bin))} ${command} "$@"\n`;
  write(file, script("Runs a build in this computer's build queue.", "build"));
  write(landFile, script("Commits exactly what a passing build was made from.", "land"));
  const plain = (value) => shQuote(value).replace(/^'([\w/.-]+)'$/, "$1");
  if (platform !== "win32") return { run: plain(file), land: plain(landFile) };
  // cmd.exe goes on reading the file from where it was once the build ends. An
  // update can have replaced it by then, so it has to leave on the same line.
  for (const [target, command] of [[file, "build"], [landFile, "land"]]) {
    write(`${target}.cmd`, `@echo off\r\nsetlocal\r\nset "${CALLERS_ELECTRON_ENV}=was:%ELECTRON_RUN_AS_NODE%"\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${node}" "${bin}" ${command} %* & call exit /b %%errorlevel%%\r\n`);
  }
  return { run: `"${slashes(file)}"`, powershell: `& "${file}.cmd"`, land: `"${slashes(landFile)}"`, landPowershell: `& "${landFile}.cmd"` };
}
