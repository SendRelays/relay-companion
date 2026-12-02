// The repository, branch and checkout a session works in, read from git in
// its working folder. Session boards key on the repository and show the
// branch, the worktree and the files changed in it (the observed layer of a
// board row, docs/CLOUD_SESSION_RELAY_PLAN.md section 2a): Companion attaches
// these, so the model spends nothing on them.
//
// Only the owner's own private board receives this. It is not used to decide
// what a Relay is about (see the note above relaySource in mcp.js).

import { execFile } from "node:child_process";
import path from "node:path";
import { normalizeOriginKey } from "./repo-identity.js";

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
 * Repo, branch and top-level folder. Cheap enough for the session-directory heartbeat. Never throws.
 * `ttlMs` lets a caller that only needs the repository of a quiet folder reuse an older reading.
 */
export async function sessionCheckout(cwd, { now = Date.now(), ttlMs = CHECKOUT_CACHE_MS } = {}) {
  if (!cwd) return {};
  const key = path.resolve(String(cwd));
  const value = await cached(checkouts, key, ttlMs, async () => {
    const top = (await git(["rev-parse", "--show-toplevel"], key)).trim();
    if (!top) return { folder: path.basename(key) };
    const [origin, branch] = await Promise.all([
      git(["remote", "get-url", "origin"], top),
      git(["rev-parse", "--abbrev-ref", "HEAD"], top),
    ]);
    const repo = normalizeOriginKey(origin.trim());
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
    return { files, count, all, checkedAt: new Date().toISOString() };
  }, now);
  if (!reading) return checkout;
  // dirtySet stays on this computer: it is what a session's own edits are
  // checked against (session-edits.js), never sent.
  return { ...checkout, dirtyFiles: reading.files, dirtyCount: reading.count, dirtyCheckedAt: reading.checkedAt, dirtySet: reading.all };
}
