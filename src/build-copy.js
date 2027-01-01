// The build folder: an exact copy of a project folder several sessions share,
// taken when a build starts, so what they go on editing never gets into it.
//
// The copy is a git worktree of its own under Relay's folder, one for each
// shared folder. Its files come from a commit made of everything in the shared
// folder at that moment, uncommitted work included. Nothing in the shared
// folder, its index or its branches is touched to make it. git then changes
// only the files that differ from the last copy, so a compiler has to redo no
// more than it would have in the shared folder, and the commit is exactly what
// a passing build proved (build-land.js puts it on the branch).
//
// Files git ignores, such as .env and node_modules, are copied beside them:
// a project seldom builds without them. They stay on this computer. Other
// worktrees and what compilers left behind are not copied.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { atomicWriteJsonSync } from "./atomic-json.cjs";
import { storeDir } from "./host-paths.js";

const GIT_TIMEOUT_MS = 10 * 60_000;
const AT_ONCE = 32;
const UNUSED_MS = 30 * 24 * 60 * 60_000;
// Left free on the disk after copying, for what the build itself writes.
const SPARE_DISK_BYTES = 10 * 1024 ** 3;

// Made again by whatever wrote them, and often full of the folder's own path.
const CACHES = new Set([".next", ".nuxt", ".turbo", ".cache", ".parcel-cache", ".vite", ".angular", ".svelte-kit", ".gradle", ".pytest_cache", "__pycache__", "DerivedData"]);
const CACHE_MARKS = ["CACHEDIR.TAG", "CMakeCache.txt"];
// A build can need what another one made, so these are copied once. After that
// the copy has its own, which an older one must not replace.
const MADE_BY_BUILDS = new Set(["dist", "build", "out", "target", "obj", "bin", "Library", "Temp"]);
// One of these changes whenever the packages beside it do.
const PACKAGE_MARKS = [".package-lock.json", ".modules.yaml", ".yarn-integrity", ".yarn-state.yml"];

const buildFolders = () => path.join(storeDir(), "build-folders");
const same = (folder) => (process.platform === "win32" ? path.resolve(folder).toLowerCase() : path.resolve(folder));
const placeFor = (worktree) => path.join(buildFolders(), createHash("sha256").update(same(worktree)).digest("hex").slice(0, 10));

/** git with none of the caller's own git settings, so it works where it is told to and nowhere else. */
export function git(args, { cwd, env = {}, input } = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|NAMESPACE)$/i.test(name)));
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["-c", "gc.auto=0", "-c", "core.longpaths=true", "-c", "core.fsmonitor=false", ...args], {
      cwd, env: { ...clean, GIT_OPTIONAL_LOCKS: "0", ...env }, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 512 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (!error) return resolve(String(stdout));
      const said = String(stderr).trim().split("\n").pop();
      reject(Object.assign(new Error(said || error.message), { output: `${stdout}${stderr}`, exitCode: error.code }));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

export const splitZ = (text) => text.split("\0").filter(Boolean);
const exists = (file) => fs.lstat(file).then(() => true, () => false);

/** Every file of a commit and its version, as build-files.js names them. */
export async function commitVersions(commit, worktree) {
  const versions = new Map();
  for (const row of splitZ(await git(["ls-tree", "-r", "-z", commit], { cwd: worktree }))) {
    const tab = row.indexOf("\t");
    versions.set(row.slice(tab + 1), row.slice(0, tab).split(" ")[2]);
  }
  return versions;
}

/** The paths that differ between two commits: [{ path, mode, blob, oldMode, oldBlob }], blob "" where there is none. */
export async function commitChanges(from, to, worktree) {
  const parts = splitZ(await git(["diff-tree", "-r", "-z", "--no-renames", "--no-commit-id", from, to], { cwd: worktree }));
  const changes = [];
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const [oldMode, mode, oldBlob, blob] = parts[at].slice(1).split(" ");
    const real = (name) => (/^0+$/.test(name) ? "" : name);
    changes.push({ path: parts[at + 1], mode, blob: real(blob), oldMode, oldBlob: real(oldBlob) });
  }
  return changes;
}

/** Whether a folder is one of these copies, where a build runs as it is. */
export const isBuildFolder = (folder) => same(folder).startsWith(same(buildFolders()) + path.sep);

/** Why this folder cannot be copied, or "" when it can. */
export async function cannotCopy(worktree) {
  if (isBuildFolder(worktree)) return "this is already a build folder";
  if (await exists(path.join(worktree, ".gitmodules"))) return "the project has git submodules";
  if (!(await git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { cwd: worktree }).catch(() => ""))) return "the project has no commit yet";
  return "";
}

/** The command names the shared folder itself, so it would work there wherever it was started. */
export function namesFolder(texts, worktree) {
  const plain = (text) => text.replace(/[\\/]+/g, "/").toLowerCase();
  const folder = plain(path.resolve(worktree)).replace(/\/$/, "");
  const drive = /^([a-z]):(\/.*)$/.exec(folder);
  const names = [folder, ...(drive ? [`/${drive[1]}${drive[2]}`, `/mnt/${drive[1]}${drive[2]}`] : [])];
  return texts.some((text) => names.some((name) => {
    const words = plain(text);
    for (let at = words.indexOf(name); at >= 0; at = words.indexOf(name, at + 1)) {
      if (!/[\w.-]/.test(words[at + name.length] || "")) return true;
    }
    return false;
  }));
}

/**
 * A file saved in the same moment it was staged looks unchanged to git, unless
 * the index is as old as that moment. So the copy keeps the index's own time.
 */
export async function copyIndex(from, to) {
  const { atime, mtime } = await fs.stat(from);
  await fs.copyFile(from, to);
  await fs.utimes(to, atime, mtime);
}

/** A commit of everything in the folder now, `without` as it was last committed. On no branch. */
async function snapshot({ worktree, without, scratch }) {
  const base = (await git(["rev-parse", "HEAD"], { cwd: worktree })).trim();
  const branch = (await git(["symbolic-ref", "--quiet", "HEAD"], { cwd: worktree }).catch(() => "")).trim();
  const index = path.join(scratch, "index");
  const env = { GIT_INDEX_FILE: index };
  // Starting from the folder's own index, git reads only what changed since.
  const own = path.resolve(worktree, (await git(["rev-parse", "--git-path", "index"], { cwd: worktree })).trim());
  await copyIndex(own, index).catch((error) => { if (error.code !== "ENOENT") throw error; });
  try {
    await git(["add", "--all"], { cwd: worktree, env });
    if (without.length) await git(["--literal-pathspecs", "reset", "--quiet", base, "--", ...without], { cwd: worktree, env });
    // Another checkout inside this folder is not part of the project.
    const before = new Set(splitZ(await git(["ls-tree", "-r", "-z", base], { cwd: worktree })).filter((row) => row.startsWith("160000 ")).map((row) => row.slice(row.indexOf("\t") + 1)));
    const inside = splitZ(await git(["ls-files", "--stage", "-z"], { cwd: worktree, env })).filter((row) => row.startsWith("160000 ")).map((row) => row.slice(row.indexOf("\t") + 1)).filter((name) => !before.has(name));
    if (inside.length) await git(["update-index", "--force-remove", "-z", "--stdin"], { cwd: worktree, env, input: inside.map((name) => `${name}\0`).join("") });
    const tree = (await git(["write-tree"], { cwd: worktree, env })).trim();
    const who = { GIT_AUTHOR_NAME: "Relay", GIT_AUTHOR_EMAIL: "relay@localhost", GIT_COMMITTER_NAME: "Relay", GIT_COMMITTER_EMAIL: "relay@localhost" };
    const commit = (await git(["commit-tree", tree, "-p", base, "-m", "What a build was made from"], { cwd: worktree, env: who })).trim();
    return { base, branch, commit };
  } finally {
    await fs.rm(index, { force: true });
  }
}

/** Always with both named: without them a damaged copy would make git look for a repository in the folders above it. */
export async function copyGit(root) {
  const [, named] = /^gitdir:\s*(.+)$/m.exec(await fs.readFile(path.join(root, ".git"), "utf8")) || [];
  const gitDir = named && path.resolve(root, named.trim());
  if (!gitDir || !(await exists(path.join(gitDir, "HEAD")))) throw new Error("the build folder has lost its repository");
  return { gitDir, run: (args, options = {}) => git([`--git-dir=${gitDir}`, `--work-tree=${root}`, ...args], { cwd: root, ...options }) };
}

/** Put the copy's files at a commit. Unchanged ones keep their times, so compilers leave them alone. */
async function checkOut({ worktree, place, root, commit }) {
  let copy = await copyGit(root).catch(() => null);
  if (!copy) {
    await fs.rm(place, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await fs.mkdir(place, { recursive: true, mode: 0o700 });
    await git(["worktree", "prune"], { cwd: worktree });
    await git(["worktree", "add", "--quiet", "--detach", "--no-checkout", root, commit], { cwd: worktree });
    copy = await copyGit(root);
  }
  // Left by a build that was stopped while the files were being changed. Only
  // the build whose turn it is works here.
  await fs.rm(path.join(copy.gitDir, "index.lock"), { force: true });
  await copy.run(["reset", "--quiet", "--hard", commit]);
  await copy.run(["clean", "--quiet", "-d", "--force"]);
}

/** Work through a list that can grow while it is worked through. */
async function pool(queue, work) {
  let busy = 0;
  let failed = null;
  await new Promise((resolve) => {
    const next = () => {
      if (failed || (!queue.length && !busy)) return resolve();
      while (busy < AT_ONCE && queue.length) {
        busy += 1;
        Promise.resolve(work(queue.pop())).catch((error) => { failed ||= error; }).finally(() => { busy -= 1; next(); });
      }
    };
    next();
  });
  if (failed) throw failed;
}

const unchanged = (from, to) => to && to.isFile() && to.size === from.size && Math.abs(to.mtimeMs - from.mtimeMs) < 10;

/**
 * Copy what git ignores, where it is new or changed. Returns what could not be
 * copied. `state` is what the last copy took, and is brought up to date.
 */
async function copyIgnored({ worktree, root, state }) {
  const entries = splitZ(await git(["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], { cwd: worktree })).map((name) => name.replace(/\/$/, ""));
  const before = new Set(state.files || []);
  const packagesBefore = state.packages || {};
  const made = new Set(state.made || []);
  const files = new Set();
  const packages = {};
  const copies = [];
  const links = [];
  const folders = [];
  let bytes = 0;
  const full = (name) => path.join(worktree, name);
  const queue = entries.map((name) => ({ name, packages: "" }));
  await pool(queue, async ({ name, packages: inside }) => {
    const stat = await fs.lstat(full(name)).catch(() => null);
    if (!stat) return;
    if (stat.isSymbolicLink()) { links.push(name); files.add(name); return; }
    if (stat.isFile()) {
      if (!inside) files.add(name);
      if (unchanged(stat, await fs.lstat(path.join(root, name)).catch(() => null))) return;
      copies.push({ name, stat });
      bytes += stat.size;
      return;
    }
    if (!stat.isDirectory()) return;
    // A folder now, and a link when it was last copied: what the link leads to
    // is somebody's own and must be neither written nor cleaned through it.
    if (await fs.lstat(path.join(root, name)).then((one) => !one.isDirectory(), () => false)) await fs.rm(path.join(root, name), { force: true });
    const base = path.basename(name);
    if (CACHES.has(base)) return;
    const rows = await fs.readdir(full(name)).catch(() => []);
    if (rows.includes(".git") || CACHE_MARKS.some((mark) => rows.includes(mark))) return;
    if (!inside && MADE_BY_BUILDS.has(base)) {
      if (made.has(name)) return;
      made.add(name);
    }
    if (base === "node_modules" && !inside) {
      const mark = PACKAGE_MARKS.find((one) => rows.includes(one));
      const version = mark ? await fs.stat(path.join(full(name), mark)).then((one) => `${mark}:${one.size}:${one.mtimeMs}`, () => "") : "";
      if (version) packages[name] = version;
      if (version && packagesBefore[name] === version && await exists(path.join(root, name))) return;
      inside = name;
    }
    // Packages that were removed have to go from the copy too.
    if (inside) {
      const kept = new Set(rows);
      for (const old of await fs.readdir(path.join(root, name)).catch(() => [])) {
        if (!kept.has(old) && !CACHES.has(old)) await fs.rm(path.join(root, name, old), { recursive: true, force: true });
      }
    }
    if (!rows.length) folders.push(name);
    for (const row of rows) queue.push({ name: `${name}/${row}`, packages: inside });
  });

  const disk = await fs.statfs(root).catch(() => null);
  if (disk && disk.bavail * disk.bsize < bytes + SPARE_DISK_BYTES) throw new Error(`the disk has too little room for a copy of this project (${(bytes / 1024 ** 3).toFixed(1)} GB, and ${SPARE_DISK_BYTES / 1024 ** 3} GB spare)`);

  // Gone from the shared folder since the last copy.
  for (const name of before) if (!files.has(name) && ![...made].some((folder) => name.startsWith(`${folder}/`))) await fs.rm(path.join(root, name), { force: true }).catch(() => {});
  for (const name of folders.sort()) await fs.mkdir(path.join(root, name), { recursive: true });
  const missed = [];
  await pool(copies, async ({ name, stat }) => {
    const to = path.join(root, name);
    try {
      await fs.mkdir(path.dirname(to), { recursive: true });
      if (await fs.lstat(to).then((one) => !one.isFile(), () => false)) await fs.rm(to, { recursive: true, force: true });
      await fs.copyFile(full(name), to, constants.COPYFILE_FICLONE);
      await fs.utimes(to, stat.atime, stat.mtime);
    } catch { missed.push(name); }
  });
  await pool(links, async (name) => {
    const to = path.join(root, name);
    try {
      let target = (await fs.readlink(full(name))).replace(/^\\\\\?\\/, "");
      const isFolder = await fs.stat(full(name)).then((one) => one.isDirectory(), () => false);
      // A link into the shared folder has to lead into the copy, or the build would read what is edited there.
      if (path.isAbsolute(target)) {
        const inside = path.relative(worktree, target);
        if (inside !== ".." && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside)) target = path.join(root, inside);
      }
      const now = await fs.readlink(to).catch(() => null);
      if (now !== null && path.resolve(path.dirname(to), now.replace(/^\\\\\?\\/, "")) === path.resolve(path.dirname(to), target)) return;
      await fs.rm(to, { recursive: true, force: true });
      await fs.mkdir(path.dirname(to), { recursive: true });
      if (process.platform === "win32" && !isFolder) await fs.copyFile(full(name), to);
      else await fs.symlink(process.platform === "win32" ? path.resolve(path.dirname(to), target) : target, to, process.platform === "win32" ? "junction" : null);
    } catch { missed.push(name); }
  });
  Object.assign(state, { files: [...files], packages, made: [...made] });
  return missed.sort();
}

/**
 * Make the copy. Only the request whose turn it is may call this: one build at
 * a time works in a project. Returns { root, commit, base, branch, missed }.
 */
export async function makeCopy({ worktree, without = [], scratch }) {
  // Electron takes an .asar file for a folder, and Relay can be running in Electron.
  process.noAsar = true;
  const place = placeFor(worktree);
  const root = path.join(place, path.basename(worktree));
  const statePath = path.join(place, "copy.json");
  const taken = await snapshot({ worktree, without, scratch });
  await checkOut({ worktree, place, root, commit: taken.commit });
  const state = await fs.readFile(statePath, "utf8").then(JSON.parse).catch(() => ({}));
  const missed = await copyIgnored({ worktree, root, state });
  atomicWriteJsonSync(statePath, { ...state, worktree, usedAt: Date.now() });
  return { root, ...taken, missed };
}

/** Files of the project the build itself changed in its copy: the commit does not have those changes. */
export async function changedByBuild(root) {
  const { run } = await copyGit(root);
  return splitZ(await run(["diff", "--name-only", "-z", "HEAD"])).sort();
}

/** The folder inside the copy that stands for one in the shared folder. */
export const insideCopy = (root, worktree, folder) => path.join(root, path.relative(worktree, folder));

/** Put a file the build made where it would be had it run in the shared folder. False when it is in use there. */
export async function handOver(from, to) {
  const temporary = `${to}.${process.pid}.relay-tmp`;
  try {
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.copyFile(from, temporary, constants.COPYFILE_FICLONE);
    await fs.rename(temporary, to);
    return true;
  } catch {
    await fs.rm(temporary, { force: true }).catch(() => {});
    return false;
  }
}

/** Remove copies of projects that are gone, and ones no build used for a month: each holds a whole set of compiled files. */
export async function tidyCopies(busy = []) {
  const working = new Set(busy.map(same));
  for (const name of await fs.readdir(buildFolders()).catch(() => [])) {
    if (!/^[0-9a-f]{10}$/.test(name)) continue;
    const place = path.join(buildFolders(), name);
    const state = await fs.readFile(path.join(place, "copy.json"), "utf8").then(JSON.parse).catch(() => null);
    if (!state?.worktree || working.has(same(state.worktree))) continue;
    // A project on a drive that is not connected is not gone.
    const gone = !(await exists(state.worktree)) && await exists(path.dirname(state.worktree));
    if (gone || Date.now() - state.usedAt > UNUSED_MS) await fs.rm(place, { recursive: true, force: true }).catch(() => {});
  }
}
