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

// The checkout of a folder rarely changes; its dirty files change constantly
// but are read only when the session itself calls a board tool.
const CHECKOUT_CACHE_MS = 2 * 60_000;
const DIRTY_CACHE_MS = 20_000;
const DIRTY_LIMIT = 200;
const checkouts = new Map();
const dirty = new Map();

function git(args, cwd, timeoutMs = 2_000) {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      resolve(error ? "" : String(stdout || ""));
    });
  });
}

/** Paths from `git status --porcelain=v1 -z`, repository-relative. */
export function parsePorcelainZ(output) {
  const entries = String(output || "").split("\0");
  const files = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    files.push(entry.slice(3));
    // A rename or copy is followed by its original path; skip it.
    if (status[0] === "R" || status[0] === "C") index += 1;
    if (files.length >= DIRTY_LIMIT) break;
  }
  return files;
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

/** Repo, branch and top-level folder. Cheap enough for the session-directory heartbeat. Never throws. */
export async function sessionCheckout(cwd, { now = Date.now() } = {}) {
  if (!cwd) return {};
  const key = path.resolve(String(cwd));
  const value = await cached(checkouts, key, CHECKOUT_CACHE_MS, async () => {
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

/** Everything a board row observes about the folder, dirty files included. Never throws. */
export async function sessionWorkspace(cwd, { now = Date.now() } = {}) {
  const checkout = await sessionCheckout(cwd, { now });
  if (!checkout.worktree) return checkout;
  const files = await cached(dirty, checkout.worktree, DIRTY_CACHE_MS, async () =>
    parsePorcelainZ(await git(["status", "--porcelain=v1", "-z", "--untracked-files=normal"], checkout.worktree, 4_000)), now);
  return { ...checkout, dirtyFiles: files || [] };
}
