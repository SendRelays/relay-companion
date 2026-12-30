// Which version of every file a build was made from, so that a session can be
// told whether a build another session made already holds its work.
//
// A version is the file's content as git names it, so committing a file does
// not change it. Files git ignores, and anything outside the checkout, are not
// seen: a build that depends on those needs `relay build --fresh`.

import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const GIT_TIMEOUT_MS = 120_000;

function git(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 512 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))));
  });
}

const splitZ = (output) => output.split("\0").filter(Boolean);

/** git's names for the content of these files, in order. */
function hashFiles(paths, cwd) {
  if (!paths.length) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["hash-object", "--stdin-paths"], { cwd, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    child.on("error", reject);
    child.on("close", () => {
      const hashes = output.split("\n").filter(Boolean);
      // A file that went away meanwhile stops git part-way.
      if (hashes.length === paths.length) resolve(hashes);
      else reject(new Error("files changed while they were being read"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(`${paths.join("\n")}\n`);
  });
}

/** A repository inside this one: its commit when clean, never the same twice when not. */
async function nestedVersion(dir) {
  try {
    const [head, status] = await Promise.all([git(["rev-parse", "HEAD"], dir), git(["status", "--porcelain"], dir)]);
    return status.trim() ? `changed:${randomUUID()}` : `commit:${head.trim()}`;
  } catch {
    return `unknown:${randomUUID()}`;
  }
}

async function readVersions(root) {
  const [index, changed, untracked] = await Promise.all([
    git(["ls-files", "--stage", "-z"], root),
    git(["diff-files", "--name-only", "-z"], root),
    git(["ls-files", "--others", "--exclude-standard", "-z"], root),
  ]);
  const versions = new Map();
  for (const row of splitZ(index)) {
    const tab = row.indexOf("\t");
    versions.set(row.slice(tab + 1), row.split(" ", 2)[1]);
  }
  const plain = [];
  for (const name of new Set([...splitZ(changed), ...splitZ(untracked)])) {
    const full = path.join(root, name);
    const stat = await fs.lstat(full).catch(() => null);
    if (!stat) versions.delete(name);
    else if (stat.isDirectory()) versions.set(name, await nestedVersion(full));
    else if (stat.isSymbolicLink()) versions.set(name, `link:${createHash("sha1").update(await fs.readlink(full)).digest("hex")}`);
    else if (name.includes("\n")) versions.set(name, `unknown:${randomUUID()}`);
    else plain.push(name);
  }
  const hashes = await hashFiles(plain, root);
  plain.forEach((name, at) => versions.set(name, hashes[at]));
  return versions;
}

/** Every file in the checkout and its version. Throws when git cannot say. */
export async function fileVersions(root) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await readVersions(root);
    } catch (error) {
      // Another session saving or deleting a file mid-read is ordinary here.
      if (attempt === 3) throw error;
    }
  }
}

/** The files that differ between two readings, sorted. */
export function changedBetween(before, after) {
  const names = [];
  for (const [name, version] of before) if (after.get(name) !== version) names.push(name);
  for (const name of after.keys()) if (!before.has(name)) names.push(name);
  return names.sort();
}

/** The names a session gave with --mine, relative to the checkout; "" is the whole of it. */
export function relativeToRoot(given, { root, cwd }) {
  const inside = (from, full) => {
    const relative = path.relative(from, full).replace(/\\/g, "/");
    return relative === ".." || relative.startsWith("../") || path.isAbsolute(relative) ? null : relative;
  };
  return given.map((name) => {
    const full = path.resolve(cwd, name);
    // git names the real folder, also for a session that came in through a link to it.
    const relative = inside(root, full) ?? inside(realFolder(root), realFolder(full));
    if (relative === null) throw new Error(`${name} is outside this checkout`);
    return relative;
  });
}

/** A path with the links in its folders followed. A deleted file, or a link that is itself the file, keeps its name. */
function realFolder(full) {
  const parent = path.dirname(full);
  if (parent === full) return full;
  try {
    const real = realpathSync.native(full);
    if (statSync(real).isDirectory()) return real;
  } catch { /* deleted */ }
  return path.join(realFolder(parent), path.basename(full));
}

export function coveredBy(name, owned) {
  return owned.some((own) => own === "" || name === own || name.startsWith(`${own}/`));
}

/**
 * Whether a build holds what a session asked for.
 *
 * `built` is what the folder held when the build started, and `unsteady` the
 * files that changed while it ran: the compiler may have read either version,
 * so they count as not in it. `asked` is the folder when the session asked and
 * `current` is the folder now; either version of its own file will do, since
 * it may have gone on editing while it waited.
 *
 * With `mine`, only those files must match, and `others` lists everything else
 * the build does not have. Without it, every file must.
 */
export function buildHolds({ built, unsteady = [], asked, current = asked, mine = null }) {
  const missing = new Set(unsteady);
  for (const name of changedBetween(built, asked)) if (built.get(name) !== current.get(name)) missing.add(name);
  const names = [...missing].sort();
  const lacking = mine ? names.filter((name) => coveredBy(name, mine)) : names;
  const others = new Set(changedBetween(built, current));
  for (const name of unsteady) others.add(name);
  return { holds: lacking.length === 0, lacking, others: [...others].filter((name) => !lacking.includes(name)).sort() };
}
