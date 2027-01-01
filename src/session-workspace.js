// The repository, branch and checkout a session works in, read from git in
// its working folder. Session boards key on the repository and show the
// branch, the worktree and the files changed in it (the observed layer of a
// board row, docs/CLOUD_SESSION_RELAY_PLAN.md section 2a): Companion attaches
// these, so the model spends nothing on them.
//
// Only the owner's own private board receives this. It is not used to decide
// what a Relay is about (see the note above relaySource in mcp.js).

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isLocalOrigin, normalizeOriginKey } from "./repo-identity.js";

// The checkout of a folder rarely changes; its dirty files change constantly.
// A board tool call reads them at most 20 seconds old; the session-directory
// heartbeat refreshes them for live sessions at most once a minute, so a
// board row shows the checkout as it is now, not as it was at the session's
// last board call. Every session in one checkout shares one reading.
const CHECKOUT_CACHE_MS = 2 * 60_000;
const DIRTY_CACHE_MS = 20_000;
export const HEARTBEAT_DIRTY_CACHE_MS = 60_000;
const DIRTY_LIMIT = 200;
const checkouts = new Map();
const dirty = new Map();

/** stdout of a git command; "" on failure, or null when `nullOnError` is set. */
function git(args, cwd, timeoutMs = 2_000, nullOnError = false) {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      resolve(error ? (nullOnError ? null : "") : String(stdout || ""));
    });
  });
}

/**
 * The first `limit` paths from `git status --porcelain=v1 -z`, repository-relative,
 * and how many there are in all, so a trimmed list can say "50 of 212".
 */
export function summarizePorcelainZ(output, limit = DIRTY_LIMIT) {
  const entries = String(output || "").split("\0");
  const files = [];
  const all = new Set();
  let count = 0;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    count += 1;
    if (files.length < limit) files.push(entry.slice(3));
    all.add(entry.slice(3));
    // A rename or copy is followed by its original path; skip it.
    if (status[0] === "R" || status[0] === "C") index += 1;
  }
  return { files, count, all };
}

/** Paths from `git status --porcelain=v1 -z`, repository-relative. */
export function parsePorcelainZ(output) {
  return summarizePorcelainZ(output).files;
}

const splitZ = (output) => String(output || "").split("\0").map((name) => name.replace(/^\n+/, "")).filter(Boolean);

/** The files in untracked folders, which git status names only as "folder/". */
export async function untrackedFiles(worktree, folders) {
  if (!folders.length) return [];
  return splitZ(await git(["ls-files", "--others", "--exclude-standard", "-z", "--", ...folders.slice(0, 50)], worktree, 4_000));
}

/**
 * When each file was last committed in this checkout, by lowercase path, from
 * its own record of commits made here (a pull or a rebase is not one).
 */
export function parseCommitTimes(output) {
  const times = new Map();
  for (const entry of String(output || "").split("\u0001")) {
    const at = Number(/@\{(\d+)\}/.exec(entry)?.[1]) * 1000;
    if (!at) continue;
    for (const name of splitZ(entry).slice(1)) {
      const key = name.toLowerCase();
      if (!(times.get(key) >= at)) times.set(key, at);
    }
  }
  return times;
}

const COMMIT_TIMES_WAIT_MS = 1_500;
const commitReadings = new Map();
/**
 * parseCommitTimes for one checkout, read again only once its record of
 * commits has changed: walking 200 commits took 15 seconds on a cold disk.
 * Callers wait for it only briefly and get the last reading meanwhile; it
 * finishes on its own for the next one.
 */
async function commitTimes(worktree) {
  const dirs = await gitDirectories(worktree);
  const stat = dirs && await fs.stat(path.join(dirs.gitDir, "logs", "HEAD")).catch(() => null);
  if (!stat) return new Map();
  const stamp = `${stat.size}:${stat.mtimeMs}`;
  const known = commitReadings.get(worktree);
  if (known?.stamp === stamp) return known.times;
  const reading = known?.reading || git(["log", "--walk-reflogs", "--grep-reflog=^commit", "--date=unix", "-n", "200", "--name-only", "--no-renames", "-z", "--format=%x01%gd"], worktree, 30_000, true).then((output) => {
    const times = output === null ? known?.times : parseCommitTimes(output);
    commitReadings.set(worktree, { stamp: output === null ? "" : stamp, times });
    return times;
  });
  if (!known?.reading) commitReadings.set(worktree, { ...known, reading });
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(known?.times), COMMIT_TIMES_WAIT_MS); });
  const times = await Promise.race([reading, late]);
  clearTimeout(timer);
  return times || new Map();
}

/** The same, for a caller that asks once and has no next time: it waits for the whole reading. */
export async function allCommitTimes(worktree) {
  const times = await commitTimes(worktree);
  return (await commitReadings.get(worktree)?.reading) || times;
}

/** The files staged in this checkout; null when git could not say. */
export async function stagedFiles(worktree) {
  const output = await git(["diff", "--cached", "--name-only", "--no-renames", "-z"], worktree, 4_000, true);
  return output === null ? null : splitZ(output);
}

/** The files in commits made in this checkout since then; pulled ones are not among them. */
export async function commitsSince(worktree, sinceMs) {
  return splitZ(await git(["log", "--walk-reflogs", "--grep-reflog=^commit", `--since=${new Date(sinceMs).toISOString()}`, "-n", "50", "--name-only", "--format=", "-z"], worktree, 4_000));
}

function cached(map, key, ttlMs, load, now) {
  const hit = map.get(key);
  if (hit?.value && now - hit.at < ttlMs) return Promise.resolve(hit.value);
  if (hit?.pending) return hit.pending;
  const pending = load()
    .catch(() => null)
    .then((value) => {
      map.set(key, { at: Date.now(), value });
      return value;
    });
  map.set(key, { ...(hit || {}), pending });
  return pending;
}

/**
 * The git directory of the checkout whose top folder this is, and the one
 * holding its config (a linked worktree keeps that in the main repository's).
 * Null when the folder holds no `.git`, or one that points nowhere.
 */
async function gitDirectories(dir) {
  const dotGit = path.join(dir, ".git");
  const stat = await fs.stat(dotGit).catch(() => null);
  if (!stat) return null;
  let gitDir = dotGit;
  if (stat.isFile()) {
    const pointer = /^gitdir:\s*(.+)$/m.exec(await fs.readFile(dotGit, "utf8").catch(() => ""));
    if (!pointer) return null;
    gitDir = path.resolve(dir, pointer[1].trim());
  }
  const common = (await fs.readFile(path.join(gitDir, "commondir"), "utf8").catch(() => "")).trim();
  return { gitDir, configDir: common ? path.resolve(gitDir, common) : gitDir };
}

/**
 * The checkout a folder is in, read from the files of its git directory: the
 * folder or the nearest one above it holding `.git` (a directory, or a file
 * pointing at one, as a linked worktree or submodule has). Used when the git
 * program cannot answer: it is not on the PATH of the process that started
 * this one, or it refuses the folder as "dubious ownership" (a checkout made
 * by another Windows user or copied from another disk). A developer whose git
 * refused his folder this way on 2026-12-08 got a folder board instead of the
 * repository board his colleague had shared with him.
 */
export async function readCheckoutFiles(cwd) {
  let dir = path.resolve(String(cwd));
  for (let depth = 0; depth < 40; depth += 1) {
    if (await fs.stat(path.join(dir, ".git")).catch(() => null)) {
      const dirs = await gitDirectories(dir);
      if (!dirs) return null;
      const { gitDir, configDir } = dirs;
      const [config, head] = await Promise.all([
        fs.readFile(path.join(configDir, "config"), "utf8").catch(() => ""),
        fs.readFile(path.join(gitDir, "HEAD"), "utf8").catch(() => ""),
      ]);
      const repo = await originRepoKey(originFromConfig(config), dir);
      const branch = /^ref:\s*refs\/heads\/(.+)$/m.exec(head)?.[1]?.trim() || "";
      return { ...(repo ? { repo } : {}), folder: path.basename(dir), ...(branch ? { branch } : {}), worktree: dir };
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/** The url of the `origin` remote in a git config file's text; "" when it has none. */
export function originFromConfig(text) {
  let inOrigin = false;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inOrigin = /^\[remote\s+"origin"\]$/i.test(line);
      continue;
    }
    if (!inOrigin) continue;
    const url = /^url\s*=\s*(.+)$/i.exec(line);
    // Git writes a Windows path's backslashes escaped.
    if (url) return url[1].trim().replace(/^"(.*)"$/, "$1").replace(/\\(["\\])/g, "$1");
  }
  return "";
}

const LOCAL_ORIGIN_HOPS = 4;

/**
 * The repository an origin names. A checkout cloned from a folder on this
 * computer has that folder as its origin, so it belongs to the repository that
 * folder came from, through as many as four such clones. "" when the trail
 * ends in a folder with no remote, or one that is gone.
 */
export async function originRepoKey(origin, from) {
  let url = String(origin || "").trim();
  let dir = path.resolve(String(from));
  for (let hop = 0; hop <= LOCAL_ORIGIN_HOPS; hop += 1) {
    if (!isLocalOrigin(url)) return normalizeOriginKey(url);
    try {
      dir = /^file:/i.test(url) ? fileURLToPath(url) : path.resolve(dir, url);
    } catch {
      return "";
    }
    // A checkout keeps its config under .git; a bare repository in the folder itself.
    const configDir = (await gitDirectories(dir))?.configDir || dir;
    const config = await fs.readFile(path.join(configDir, "config"), "utf8").catch(() => "");
    url = originFromConfig(config);
  }
  return "";
}

const GONE_CACHE_MS = 60_000;
const goneFolders = new Map();

/** The drive a folder is on, or the place one is connected to; "" for a path of another system (a WSL folder seen from Windows). */
function driveOf(folder) {
  if (process.platform === "win32") return path.parse(folder).root.length > 1 ? path.parse(folder).root : "";
  if (!path.isAbsolute(folder)) return "";
  return /^\/(?:Volumes|mnt|(?:run\/)?media\/[^/]+)\/[^/]+/.exec(folder)?.[0] || "/";
}

/**
 * Whether a folder is no longer there: true or false, or undefined when that
 * cannot be told, since its drive is not connected and its files may all still
 * be on it. One that only cannot be read is not gone.
 */
export async function folderGone(folder, { now = Date.now() } = {}) {
  const name = String(folder);
  const there = (at) => fs.stat(at).then(() => true, (error) => error?.code !== "ENOENT");
  const reading = await cached(goneFolders, path.resolve(name), GONE_CACHE_MS, async () => {
    if (await there(name)) return { gone: false };
    const drive = driveOf(name);
    return { gone: drive && (await there(drive)) ? true : undefined };
  }, now);
  return reading ? reading.gone : false;
}

const CHILD_REPO_LIMIT = 5;
const CHILD_SCAN_LIMIT = 200;

/**
 * The repositories checked out directly inside a folder that is not itself in
 * one: a project folder holding several repositories, where a session works
 * across them. At most five, from the first 200 entries, sorted by name.
 */
export async function childRepos(cwd) {
  const entries = await fs.readdir(path.resolve(String(cwd)), { withFileTypes: true }).catch(() => []);
  const repos = [];
  for (const entry of entries.filter((item) => item.isDirectory() && !item.name.startsWith(".")).slice(0, CHILD_SCAN_LIMIT).sort((a, b) => a.name.localeCompare(b.name))) {
    const child = path.join(path.resolve(String(cwd)), entry.name);
    if (!(await fs.stat(path.join(child, ".git")).catch(() => null))) continue;
    const checkout = await readCheckoutFiles(child);
    if (checkout?.repo && !repos.includes(checkout.repo)) repos.push(checkout.repo);
    if (repos.length >= CHILD_REPO_LIMIT) break;
  }
  return repos;
}

/**
 * Repo, branch and top-level folder. Cheap enough for the session-directory heartbeat. Never throws.
 * `ttlMs` lets a caller that only needs the repository of a quiet folder reuse an older reading.
 * When git cannot answer, the checkout is read from its files; a folder that
 * is in no checkout reports the repositories directly inside it as `repos`.
 */
export async function sessionCheckout(cwd, { now = Date.now(), ttlMs = CHECKOUT_CACHE_MS } = {}) {
  if (!cwd) return {};
  const key = path.resolve(String(cwd));
  const value = await cached(checkouts, key, ttlMs, async () => {
    const top = (await git(["rev-parse", "--show-toplevel"], key)).trim();
    if (!top) {
      const fromFiles = await readCheckoutFiles(key);
      if (fromFiles) return fromFiles;
      const repos = await childRepos(key);
      return { folder: path.basename(key), ...(repos.length ? { repos } : {}) };
    }
    const [origin, branch] = await Promise.all([
      git(["remote", "get-url", "origin"], top),
      git(["rev-parse", "--abbrev-ref", "HEAD"], top),
    ]);
    const repo = (await originRepoKey(origin, top)) || (await readCheckoutFiles(top))?.repo || "";
    return {
      ...(repo ? { repo } : {}),
      folder: path.basename(top),
      ...(branch.trim() && branch.trim() !== "HEAD" ? { branch: branch.trim() } : {}),
      worktree: path.resolve(top),
    };
  }, now);
  return value || { folder: path.basename(key) };
}

/**
 * Everything a board row observes about the folder: its checkout, the first
 * 200 uncommitted paths, how many there are in all and when git was asked.
 * The files are the whole checkout's, not one session's. Never throws; a
 * failed git status leaves the dirty fields out rather than reporting none.
 */
export async function sessionWorkspace(cwd, { now = Date.now(), dirtyTtlMs = DIRTY_CACHE_MS } = {}) {
  const checkout = await sessionCheckout(cwd, { now });
  if (!checkout.worktree) return checkout;
  const reading = await cached(dirty, checkout.worktree, dirtyTtlMs, async () => {
    const output = await git(["status", "--porcelain=v1", "-z", "--untracked-files=normal"], checkout.worktree, 4_000, true);
    if (output === null) return null;
    const { files, count, all } = summarizePorcelainZ(output);
    const committedAt = count ? await commitTimes(checkout.worktree) : new Map();
    return { files, count, all, committedAt, checkedAt: new Date().toISOString() };
  }, now);
  if (!reading) return checkout;
  // dirtySet stays on this computer: it is what a session's own edits are
  // checked against (session-edits.js), never sent. So does committedAt.
  return { ...checkout, dirtyFiles: reading.files, dirtyCount: reading.count, dirtyCheckedAt: reading.checkedAt, dirtySet: reading.all, committedAt: reading.committedAt };
}
