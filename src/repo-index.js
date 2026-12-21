// Local repo index — resolves a portable originKey (see repo-identity.js) to a
// real directory on THIS machine.
//
// The index is assembled from signals the machine already has, so repo-aware
// opening works with zero user configuration on first run:
//
//   1. Codex's own thread DB (~/.codex/state_5.sqlite). Its `threads` table
//      already stores git_origin_url alongside cwd, and is indexed on
//      (archived, cwd, recency_at_ms). That is a pre-built, frequency-ranked
//      origin -> directory map. Strongest signal by far.
//   2. ~/.claude.json `projects` keys — a clean, small registry of directories
//      Claude has actually been run in. (~/.claude/projects/ is deliberately
//      NOT used: the vast majority of its entries are ephemeral agent-run temp
//      dirs, and its directory-name encoding is lossy and non-invertible.)
//   3. A bounded scan of conventional source roots, used only when 1 and 2
//      miss. Unbounded scans of $HOME are far too slow to sit on a click path.
//
// Results are cached on disk with a short TTL because this runs on the open
// path, between a click and a window appearing.
//
// Building it runs git up to three times in every folder. The pill builds it
// on the spot; the daemon uses the Async versions, which run the same steps
// (steps.js) without holding its event loop.
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { claudeProjectsDir, codexStateDbPath, storeDir } from "./host-paths.js";
import { normalizeOriginKey } from "./repo-identity.js";
import { commandOutput, commandOutputAsync, fileStep, fileStepAsync, runSteps, runStepsAsync } from "./steps.js";

const CACHE_TTL_MS = Number(process.env.RELAY_REPO_INDEX_TTL_MS || 10 * 60 * 1000);
const SCAN_ROOT_NAMES = ["src", "code", "projects", "dev", "work", "repos", "Documents"];
const SCAN_MAX_DEPTH = 3;

function cachePath() {
  return path.join(storeDir(), "repo-index.json");
}

function readCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath(), "utf8"));
    if (!raw || typeof raw !== "object") return null;
    if (!Number.isFinite(raw.builtAt) || Date.now() - raw.builtAt > CACHE_TTL_MS) return null;
    return Array.isArray(raw.checkouts) ? raw.checkouts : null;
  } catch {
    return null;
  }
}

function writeCache(checkouts) {
  try {
    fs.mkdirSync(storeDir(), { recursive: true });
    fs.writeFileSync(cachePath(), JSON.stringify({ builtAt: Date.now(), checkouts }, null, 2));
  } catch {
    /* cache is an optimization; a failure must never break an open */
  }
}

const GIT_TIMEOUT_MS = 2000;
const gitOptions = (cwd, timeout) => ({ cwd, timeout, windowsHide: true });
const SQLITE_OPTIONS = { encoding: "utf8", timeout: 5000, windowsHide: true };

const performNow = (gitTimeoutMs = GIT_TIMEOUT_MS) => (method, ...args) => {
  if (method === "git") return commandOutput("git", args[0], gitOptions(args[1], gitTimeoutMs)).trim();
  if (method === "sqlite3") return spawnSync("sqlite3", args[0], SQLITE_OPTIONS);
  return fileStep(method, ...args);
};
const performAsync = (gitTimeoutMs = GIT_TIMEOUT_MS) => async (method, ...args) => {
  if (method === "git") return (await commandOutputAsync("git", args[0], gitOptions(args[1], gitTimeoutMs))).trim();
  if (method === "sqlite3") {
    return new Promise((resolve) => execFile("sqlite3", args[0], SQLITE_OPTIONS, (error, stdout) => resolve({ status: error ? null : 0, stdout })));
  }
  return fileStepAsync(method, ...args);
};

function* isDir(p) {
  try {
    return (yield ["stat", p]).isDirectory();
  } catch {
    return false;
  }
}

// Windows hands some folders over in their long-path form (\\?\C:\work);
// everything else here, and the person, knows them as C:\work.
function localDir(dir) {
  return String(dir || "").replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
}

// The rows of a read-only query on Codex's thread DB: the sqlite3 program
// where there is one, else Node's own SQLite (Windows has no sqlite3, and
// Electron's Node carries node:sqlite). Either way the file is opened
// read-only, so a concurrent Codex write is never disturbed.
function* codexRows(dbPath, sql) {
  const uri = `file:${dbPath}?mode=ro&immutable=1`;
  const result = yield ["sqlite3", ["-json", uri, sql]];
  if (result.status === 0 && String(result.stdout || "").trim()) {
    try { return JSON.parse(result.stdout); } catch { return []; }
  }
  if (result.status === 0) return [];
  let db;
  try {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
    db = new DatabaseSync(dbPath, { readOnly: true });
    return db.prepare(sql).all();
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

// Codex threads: cwd + git_origin_url + recency, already joined for us.
function* fromCodexThreads() {
  const dbPath = codexStateDbPath();
  if (!fs.existsSync(dbPath)) return [];
  const sql =
    "SELECT cwd, COALESCE(git_origin_url,'') AS origin, COUNT(*) AS uses, " +
    "MAX(COALESCE(recency_at_ms,0)) AS last FROM threads " +
    "WHERE cwd IS NOT NULL AND cwd <> '' GROUP BY cwd, git_origin_url;";
  try {
    return (yield* codexRows(dbPath, sql))
      .filter((r) => r && r.cwd)
      .map((r) => ({
        dir: localDir(r.cwd),
        originKey: normalizeOriginKey(r.origin),
        uses: Number(r.uses) || 0,
        lastUsedAt: Number(r.last) || 0,
        source: "codex",
      }));
  } catch {
    return [];
  }
}

// When Claude Code last started a conversation in a folder, and how many it
// has had there: its transcripts live in ~/.claude/projects/<folder>, the
// folder's path with every character but a letter or digit turned into "-".
// That name cannot be turned back into a path, but a known path can be turned
// into it, which is all this needs.
function* claudeActivity(dir) {
  const folder = path.join(claudeProjectsDir(), dir.replace(/[^a-zA-Z0-9]/g, "-"));
  try {
    const lastUsedAt = (yield ["stat", folder]).mtimeMs || 0;
    const uses = (yield ["readdir", folder]).filter((name) => name.endsWith(".jsonl")).length;
    return { lastUsedAt, uses: Math.max(uses, 1) };
  } catch {
    return { lastUsedAt: 0, uses: 1 };
  }
}

// ~/.claude.json `projects` keys are directories Claude has run in. They carry
// no origin, so origin is resolved from disk during enrichment.
function* fromClaudeRegistry() {
  const file = path.join(os.homedir(), ".claude.json");
  try {
    const parsed = JSON.parse(yield ["readFile", file, "utf8"]);
    const projects = parsed && typeof parsed.projects === "object" ? parsed.projects : {};
    const dirs = Object.keys(projects)
      // A key from another kind of machine (a Windows key on a Mac, say)
      // cannot resolve here. On Windows the keys are C:\ paths, written with
      // either slash, so they are normalised before two spellings are merged.
      .filter((dir) => (process.platform === "win32" ? /^([a-z]:[\\/]|\\\\)/i.test(dir) : dir.startsWith("/")))
      .map((dir) => path.resolve(dir));
    const rows = [];
    for (const dir of dirs) rows.push({ dir, originKey: "", ...(yield* claudeActivity(dir)), source: "claude" });
    return rows;
  } catch {
    return [];
  }
}

// Extra roots for people who keep repos somewhere unconventional. Use the host
// path delimiter (":" on POSIX, ";" on Windows) or commas; splitting Windows
// roots on every colon turns C:\\work into two invalid paths.
function configuredRoots() {
  const separator = path.delimiter === ";" ? /[;,]/ : /[:,]/;
  return String(process.env.RELAY_REPO_ROOTS || "")
    .split(separator)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function* scanRoot(root) {
  const repos = [];
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const current = queue.shift();
    let entries;
    try {
      entries = yield ["readdir", current.dir, { withFileTypes: true }];
    } catch {
      continue;
    }
    if (entries.some((entry) => entry.name === ".git")) {
      repos.push(current.dir);
      continue;
    }
    if (current.depth + 1 >= SCAN_MAX_DEPTH) continue;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === ".git") continue;
      queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 });
    }
  }
  return repos;
}

// Bounded breadth scan of conventional source roots. Keeping traversal in Node
// gives Windows the same discovery contract without depending on Unix `find`.
function* fromDiskScan() {
  const home = os.homedir();
  const repos = [];
  for (const root of [...configuredRoots(), ...SCAN_ROOT_NAMES.map((name) => path.join(home, name))]) {
    if (yield* isDir(root)) repos.push(...(yield* scanRoot(root)));
  }
  return repos.map((dir) => ({
    dir,
    originKey: "",
    uses: 0,
    lastUsedAt: 0,
    source: "disk",
  }));
}

// Fill in origin/branch/common-dir for candidates that lack them, drop anything
// that is no longer a real directory, and merge duplicates.
//
// --git-common-dir is the grouping primitive that makes worktrees behave: a repo
// with many linked worktrees reports the SAME common dir from every checkout, so
// they collapse into one repo with several candidate directories instead of
// looking like unrelated projects.
function* enrich(candidates) {
  const byDir = new Map();
  for (const candidate of candidates) {
    if (!candidate.dir || !(yield* isDir(candidate.dir))) continue;
    // Windows folder names ignore case, and two sources may spell the drive differently.
    const key = process.platform === "win32" ? candidate.dir.toLowerCase() : candidate.dir;
    const existing = byDir.get(key);
    if (existing) {
      existing.uses += candidate.uses;
      existing.lastUsedAt = Math.max(existing.lastUsedAt, candidate.lastUsedAt);
      existing.originKey ||= candidate.originKey;
      continue;
    }
    byDir.set(key, { ...candidate });
  }

  const out = [];
  for (const entry of byDir.values()) {
    // One git call first, which settles most folders that are not checkouts
    // (temp and scratch folders are common in the agents' histories) before
    // paying for the rest. Each call costs tens of milliseconds on Windows.
    const [commonDir, branch = ""] = (yield ["git", ["rev-parse", "--path-format=absolute", "--git-common-dir", "--abbrev-ref", "HEAD"], entry.dir]).split("\n");
    if (!commonDir) continue; // not a git checkout (or one with no commit yet) — cannot be matched by repo identity
    if (!entry.originKey) entry.originKey = normalizeOriginKey(yield ["git", ["remote", "get-url", "origin"], entry.dir]);
    entry.commonDir = commonDir;
    entry.branch = branch;
    entry.rootCommit = (yield ["git", ["rev-list", "--max-parents=0", "HEAD"], entry.dir]).split("\n").pop() || "";
    entry.isPrimary = path.resolve(commonDir) === path.resolve(entry.dir, ".git");
    out.push(entry);
  }
  return out;
}

// Build (or reuse) the index. `deep` adds the disk scan, which callers use only
// after a history-only lookup has already missed.
export function buildRepoIndex(options = {}) {
  return runSteps(repoIndex(options), performNow(options.gitTimeoutMs));
}

export function buildRepoIndexAsync(options = {}) {
  return runStepsAsync(repoIndex(options), performAsync(options.gitTimeoutMs));
}

function* repoIndex({ deep = false, useCache = true } = {}) {
  if (useCache) {
    const cached = readCache();
    if (cached && (!deep || cached.some((c) => c.source === "disk"))) return cached;
  }
  const raw = [...(yield* fromCodexThreads()), ...(yield* fromClaudeRegistry()), ...(deep ? yield* fromDiskScan() : [])];
  const checkouts = yield* enrich(raw);
  if (useCache) writeCache(checkouts);
  return checkouts;
}

// Does a checkout answer to the loose `owner/name` or bare `name` the sender
// declared? Checked against the checkout's own origin and its directory name —
// both are local facts this machine derived itself, never sender input.
//
// This exists because the sender states the SUBJECT of the relay, and usually
// knows the project by name ("relay") rather than by the recipient's forge and
// owner. A name is a weaker key than an origin, so it is only ever consulted
// after exact-identity matching has already failed.
export function matchesNameClaim(checkout, claim) {
  const want = String(claim || "").trim().toLowerCase();
  if (!want) return false;
  const originKey = String(checkout?.originKey || "").toLowerCase();
  // "owner/name" must match the tail of host/owner/name exactly.
  if (want.includes("/")) return originKey.endsWith(`/${want}`);
  // Bare "name" matches the repo's name segment, or the directory it lives in
  // (which covers a local-only clone with no origin configured at all).
  if (originKey && originKey.split("/").pop() === want) return true;
  const dir = String(checkout?.dir || "");
  const base = dir.split(/[\\/]/).filter(Boolean).pop() || "";
  return base.toLowerCase() === want;
}

// Resolve a repo context to local checkouts, best first. Returns [] when this
// machine has no copy of that repo.
//
// Matching is by IDENTITY first — originKey, else root-commit SHA for repos with
// no origin — and only then by the sender's declared NAME. A sender-supplied path
// is never used to locate anything.
export function findCheckouts(repoContext, options = {}) {
  return runSteps(checkoutsFor(repoContext, options), performNow(options.gitTimeoutMs));
}

export function findCheckoutsAsync(repoContext, options = {}) {
  return runStepsAsync(checkoutsFor(repoContext, options), performAsync(options.gitTimeoutMs));
}

function* checkoutsFor(repoContext, { index } = {}) {
  const originKey = String(repoContext?.originKey || "").trim().toLowerCase();
  const rootCommit = String(repoContext?.rootCommit || "").trim();
  const nameClaim = String(repoContext?.nameClaim || "").trim().toLowerCase();
  if (!originKey && !rootCommit && !nameClaim) return [];

  const search = (checkouts) => {
    const exact = checkouts.filter(
      (c) => (originKey && c.originKey === originKey) || (rootCommit && c.rootCommit === rootCommit),
    );
    if (exact.length || !nameClaim) return exact;
    return checkouts.filter((c) => matchesNameClaim(c, nameClaim));
  };

  let matches = search(index || (yield* repoIndex()));
  // Miss on history alone: pay for the disk scan once, then re-check.
  if (!matches.length && !index) matches = search(yield* repoIndex({ deep: true, useCache: false }));
  if (!matches.length) return [];

  const wantBranch = String(repoContext?.branch || "").trim();
  return matches.sort((a, b) => {
    // Same branch as the sender wins — the most likely intended checkout.
    const branchA = wantBranch && a.branch === wantBranch ? 1 : 0;
    const branchB = wantBranch && b.branch === wantBranch ? 1 : 0;
    if (branchA !== branchB) return branchB - branchA;
    // Then the checkout the user actually works in most recently.
    if (a.lastUsedAt !== b.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
    if (a.uses !== b.uses) return b.uses - a.uses;
    // Then the primary clone over a linked worktree.
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.dir.localeCompare(b.dir);
  });
}

// The folders Claude Code's own transcripts name for a project: sessions another
// program started (claude -p, the SDK) are in no registry. A transcript folder's
// name ends in the project's, and the transcript holds the path itself.
async function fromClaudeTranscripts(want) {
  const root = claudeProjectsDir();
  const ending = `-${want.replace(/[^a-z0-9]/g, "-")}`;
  const rows = [];
  for (const name of await fs.promises.readdir(root).catch(() => [])) {
    if (!name.toLowerCase().endsWith(ending)) continue;
    const folder = path.join(root, name);
    for (const file of (await fs.promises.readdir(folder).catch(() => [])).filter((entry) => entry.endsWith(".jsonl"))) {
      const dir = await transcriptCwd(path.join(folder, file));
      if (!dir) continue;
      rows.push({ dir, source: "transcript", lastUsedAt: (await fs.promises.stat(folder).catch(() => null))?.mtimeMs || 0 });
      break;
    }
  }
  return rows;
}

// The folder a transcript's session ran in, from its first 64 KB; "" when not there.
async function transcriptCwd(file) {
  let handle;
  try {
    handle = await fs.promises.open(file, "r");
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(65_536), 0, 65_536, 0);
    for (const line of buffer.toString("utf8", 0, bytesRead).split("\n")) {
      try { const cwd = JSON.parse(line)?.cwd; if (cwd && typeof cwd === "string") return cwd; } catch { /* a cut or damaged line */ }
    }
  } catch { /* unreadable: another transcript may do */ } finally {
    await handle?.close().catch(() => {});
  }
  return "";
}

// Where a project folder is on this computer, from its name alone: what a
// session board for a folder is keyed on ("folder:slow-post"), since no path is
// kept there. The folder, or the project above one, that Claude Code or Codex
// worked in most recently and that still exists, else a checkout of that name
// in the usual places; "" when there is none. A copy only stands in when there
// is no other: a folder only another program's sessions ran in, then a tool's
// own (a hidden folder such as ~/.codex/worktrees, a temp folder).
export async function findProjectFolderAsync(name) {
  const want = String(name || "").trim().toLowerCase();
  if (!want) return "";
  const run = (steps) => runStepsAsync(steps, performAsync());
  const temp = `${path.resolve(os.tmpdir())}${path.sep}`.toLowerCase();
  const named = (dir) => path.basename(dir).toLowerCase() === want;
  const toolsOwn = (dir) => dir.toLowerCase().startsWith(temp) || dir.split(/[\\/]/).some((part) => /^\.[^.]/.test(part));
  const best = async (rows) => {
    const found = [];
    for (const row of rows) {
      let dir = path.resolve(row.dir), above = 0;
      while (!named(dir) && path.dirname(dir) !== dir) { dir = path.dirname(dir); above = 1; }
      if (named(dir) && (await run(isDir(dir)))) found.push({ dir, above, copy: toolsOwn(dir) * 2 + (row.source === "transcript"), lastUsedAt: row.lastUsedAt });
    }
    found.sort((a, b) => a.copy - b.copy || a.above - b.above || b.lastUsedAt - a.lastUsedAt);
    return found[0];
  };
  const opened = [...(await run(fromCodexThreads())), ...(await run(fromClaudeRegistry()))];
  let choice = await best(opened);
  if (!choice || choice.copy) choice = await best([...opened, ...(await run(fromDiskScan())), ...(await fromClaudeTranscripts(want))]);
  return choice?.dir || "";
}
