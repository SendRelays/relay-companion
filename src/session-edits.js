// The files one AI session changed itself, read from its own transcript.
//
// A session board used to show the checkout's uncommitted files: every
// session sharing a folder showed the same list, so nobody could tell who was
// changing what. A session's claim is now the files it edited with its own
// edit tools and that are still uncommitted. It ends when those changes are
// committed or thrown away, by whoever does it, with no timer.
//
// What is read: Claude Code's Edit, MultiEdit, Write and NotebookEdit tool
// calls, and Codex's apply_patch file headers. Edits a session makes through
// a shell command (sed -i, a redirect, git checkout) are not visible here; the
// checkout's own uncommitted list still shows them.
//
// Each file also carries when this session first and last edited it and how
// many times, for the session's page. An edit Claude Code reports as failed or
// refused is taken back.
//
// Transcripts only grow, so each one is read once and then from where the last
// read stopped. The place is kept on disk as well, so a restart does not start
// over. A transcript that was rewritten is read again from the start.
//
// Transcripts reach hundreds of megabytes and this runs in the background
// service, which has a 128 MB heap. Reading one whole ended the service within
// a minute of every start on a Node that keeps decoded text on that heap
// (24.13.0, 2026-12-15). So: one transcript at a time, 1 MB at a time, one line
// decoded at a time, and only for as long as the caller's budget allows. What
// is left is read on the next sweep.

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import atomicJson from "./atomic-json.cjs";
import { configDir } from "./config.js";

const CHUNK_BYTES = 1024 * 1024;
// A longer line is skipped: decoding and parsing it is what the heap cannot hold.
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const MAX_PATHS_PER_SESSION = 2000;
const MAX_CACHED_TRANSCRIPTS = 300;
const MAX_CACHED_PATHS = 30_000;
const MAX_PENDING_EDITS = 100;
// Small transcripts are read again faster than their saved place is found.
const SAVE_FROM_BYTES = 256 * 1024;
const SAVE_EVERY_BYTES = 4 * 1024 * 1024;
const SAVE_EVERY_MS = 60_000;
const SAVED_FOR_MS = 60 * 86_400_000;
const ANCHOR_BYTES = 64;
const READ_BUDGET_MS = 2_000;
const CLAUDE_EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const PATCH_HEADER = /\*\*\* (?:Update|Add|Delete) File: ([^\r\n]+)|\*\*\* Move to: ([^\r\n]+)/g;
const WANTED = {
  claude: ['"tool_use"', '"is_error":true'].map((text) => Buffer.from(text)),
  codex: ["File: ", "Move to: "].map((text) => Buffer.from(text)),
};
const scans = new Map();

/** How long one pass over the transcripts may read, shared by all of them. */
export function editReadBudget(ms = READ_BUDGET_MS, now = Date.now) {
  const until = now() + ms;
  return { spent: () => now() >= until };
}

function newScan() {
  return { offset: 0, skipping: false, anchor: "", files: new Map(), pending: [], complete: false, live: false, size: -1, mtimeMs: -1, savedOffset: 0, savedAt: 0 };
}

function remember(key, value) {
  scans.delete(key);
  scans.set(key, value);
  let paths = 0;
  for (const scan of scans.values()) paths += scan.files.size;
  for (const [oldest, scan] of scans) {
    if (oldest === key || (scans.size <= MAX_CACHED_TRANSCRIPTS && paths <= MAX_CACHED_PATHS)) break;
    paths -= scan.files.size;
    scans.delete(oldest);
  }
}

function addEdit(scan, value, at, callId = "") {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return;
  let file = scan.files.get(text);
  const before = file ? file.last : 0;
  if (file) {
    file.edits += 1;
    if (at) { file.first = file.first || at; file.last = Math.max(file.last, at); }
  } else {
    if (scan.files.size >= MAX_PATHS_PER_SESSION) return;
    // A copy: a path cut from a patch otherwise keeps the whole patch in memory.
    file = { first: at, last: at, edits: 1 };
    scan.files.set(Buffer.from(text).toString(), file);
  }
  if (!callId) return;
  scan.pending.push([Buffer.from(callId).toString(), Buffer.from(text).toString(), before]);
  if (scan.pending.length > MAX_PENDING_EDITS) scan.pending.shift();
}

/** Take back an edit whose tool call failed or was refused. */
function undoEdit(scan, callId) {
  const index = scan.pending.findIndex(([id]) => id === callId);
  if (index < 0) return;
  const [[, name, before]] = scan.pending.splice(index, 1);
  const file = scan.files.get(name);
  if (!file) return;
  file.edits -= 1;
  if (file.edits <= 0) scan.files.delete(name);
  else if (before) file.last = before;
}

function rowTime(row) {
  const at = Date.parse(row?.timestamp || "");
  return Number.isFinite(at) ? at : 0;
}

/** Every string inside a value, with JSON-encoded strings (tool arguments) opened too. */
function strings(value, out = [], depth = 0) {
  if (depth > 8 || out.length > 200) return out;
  if (typeof value === "string") {
    // A JSON-encoded string (tool arguments) is read decoded, never raw: its
    // escaped newlines would run one header into the next.
    const trimmed = value.trim();
    if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length < 2_000_000) {
      try {
        strings(JSON.parse(trimmed), out, depth + 1);
        return out;
      } catch {}
    }
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) strings(item, out, depth + 1);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) strings(item, out, depth + 1);
  }
  return out;
}

/** The edits in one Claude Code transcript line (paths absolute, as the tool received them). */
export function claudeEdits(line, scan) {
  if (!line.includes('"tool_use"') && !line.includes('"is_error":true')) return;
  let row;
  try { row = JSON.parse(line); } catch { return; }
  const content = row?.message?.content;
  if (!Array.isArray(content)) return;
  for (const item of content) {
    if (item?.type === "tool_result" && item.is_error === true) undoEdit(scan, item.tool_use_id);
    if (item?.type !== "tool_use" || !CLAUDE_EDIT_TOOLS.has(item.name)) continue;
    addEdit(scan, item.input?.file_path || item.input?.notebook_path, rowTime(row), typeof item.id === "string" ? item.id : "");
  }
}

/** The edits in one Codex rollout line (paths as the patch wrote them: usually relative to the session's folder). */
export function codexEdits(line, scan) {
  if (!line.includes("File: ") && !line.includes("Move to: ")) return;
  let row;
  try { row = JSON.parse(line); } catch { return; }
  // Only the model's own tool calls count, not text that quotes a patch.
  const payload = row?.payload;
  const type = String(payload?.type || "");
  if (!/call/.test(type)) return;
  for (const text of strings(payload)) {
    if (!text.includes("*** ")) continue;
    for (const match of text.matchAll(PATCH_HEADER)) addEdit(scan, match[1] || match[2], rowTime(row));
  }
}

async function readAt(handle, position, length) {
  const buffer = Buffer.allocUnsafe(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/**
 * Pass each complete line from the scan's place up to `end` to onLine, and
 * move the place along. Holds one chunk and one unfinished line. A line still
 * being written, or one the budget ran out on, is read again next time.
 */
async function readLines(handle, scan, end, wanted, onLine, budget) {
  let carry = [];
  let carried = 0;
  for (let position = scan.offset; position < end;) {
    const chunk = await readAt(handle, position, Math.min(CHUNK_BYTES, end - position));
    if (!chunk.length) break;
    let from = 0;
    for (let newline = chunk.indexOf(10); newline >= 0; newline = chunk.indexOf(10, from)) {
      const tail = chunk.subarray(from, newline);
      if (!scan.skipping && carried + tail.length <= MAX_LINE_BYTES) {
        const line = carried ? Buffer.concat([...carry, tail]) : tail;
        if (wanted.some((text) => line.includes(text))) onLine(line.toString("utf8"));
      }
      carry = [];
      carried = 0;
      scan.skipping = false;
      from = newline + 1;
      scan.offset = position + from;
    }
    position += chunk.length;
    if (!scan.skipping && from < chunk.length) {
      carry.push(chunk.subarray(from));
      carried += chunk.length - from;
    }
    if (carried > MAX_LINE_BYTES) scan.skipping = true;
    // Inside a line too long to read there is nothing to come back for.
    if (scan.skipping) { carry = []; carried = 0; scan.offset = position; }
    if (position < end && budget?.spent()) return false;
  }
  return true;
}

const savedDir = () => path.join(configDir(), "session-edits");
const savedPath = (key) => path.join(savedDir(), `${createHash("sha256").update(key).digest("hex").slice(0, 40)}.json`);

/** The place a transcript was read up to before this process started. */
async function loadScan(key) {
  try {
    const saved = JSON.parse(await fs.promises.readFile(savedPath(key), "utf8"));
    if (saved?.version !== 1 || saved.key !== key || !Number.isInteger(saved.offset) || !Array.isArray(saved.files)) return null;
    const scan = { ...newScan(), offset: saved.offset, skipping: saved.skipping === true, anchor: String(saved.anchor || ""), savedOffset: saved.offset, savedAt: Date.now() };
    for (const [name, first, last, edits] of saved.files) scan.files.set(String(name), { first: Number(first) || 0, last: Number(last) || 0, edits: Number(edits) || 1 });
    scan.pending = Array.isArray(saved.pending) ? saved.pending.filter((item) => Array.isArray(item) && item.length === 3) : [];
    return scan;
  } catch {
    return null;
  }
}

let pruned = false;
function pruneSaved(now) {
  if (pruned) return;
  pruned = true;
  try {
    for (const name of fs.readdirSync(savedDir())) {
      const file = path.join(savedDir(), name);
      try { if (now - fs.statSync(file).mtimeMs > SAVED_FOR_MS) fs.rmSync(file, { force: true }); } catch {}
    }
  } catch {}
}

function saveScan(key, scan, now = Date.now()) {
  const grown = scan.offset - scan.savedOffset;
  if (scan.offset < SAVE_FROM_BYTES || grown === 0) return;
  if (grown > 0 && grown < SAVE_EVERY_BYTES && now - scan.savedAt < SAVE_EVERY_MS) return;
  scan.savedOffset = scan.offset;
  scan.savedAt = now;
  try {
    atomicJson.atomicWriteFileSync(savedPath(key), JSON.stringify({
      version: 1, key, offset: scan.offset, skipping: scan.skipping, anchor: scan.anchor, pending: scan.pending,
      files: [...scan.files].map(([name, file]) => [name, file.first, file.last, file.edits]),
    }));
    pruneSaved(now);
  } catch {}
}

/** A mark of the bytes just before the scan's place: they change when the transcript is rewritten. */
async function anchorAt(handle, offset) {
  const length = Math.min(ANCHOR_BYTES, offset);
  return length ? createHash("sha1").update(await readAt(handle, offset - length, length)).digest("hex") : "";
}

async function scanTranscript(provider, filePath, key, budget) {
  let stat;
  try { stat = await fs.promises.stat(filePath); } catch { return null; }
  let scan = scans.get(key);
  if (scan?.complete && scan.size === stat.size && scan.mtimeMs === stat.mtimeMs) return scan;
  if (budget?.spent()) return scan || newScan();
  const live = scan?.live === true;
  scan = scan || (await loadScan(key)) || newScan();
  let handle;
  try {
    handle = await fs.promises.open(filePath, "r");
    if (scan.offset > stat.size || (scan.offset && scan.anchor !== (await anchorAt(handle, scan.offset)))) scan = newScan();
    const extract = provider === "claude" ? claudeEdits : codexEdits;
    scan.complete = await readLines(handle, scan, stat.size, WANTED[provider], (line) => extract(line, scan), budget);
    scan.anchor = await anchorAt(handle, scan.offset);
  } catch {
    // Half-moved state is not worth keeping: the next read starts from what was saved.
    scans.delete(key);
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
  scan.live = live;
  scan.size = stat.size;
  scan.mtimeMs = stat.mtimeMs;
  remember(key, scan);
  saveScan(key, scan);
  return scan;
}

// One transcript at a time, whoever asks.
let reading = Promise.resolve();
function inTurn(work) {
  const run = reading.then(work, work);
  reading = run.catch(() => {});
  return run;
}

/**
 * The files one transcript's own edit tools touched, as written there, each
 * with its first and last edit time and edit count. `complete` is false while
 * a long transcript is still being read through. Null when it cannot be read.
 * `live` marks a session read while it ran, whose edits are its claim.
 */
export async function transcriptEdits(provider, transcriptPath, { budget, live = false } = {}) {
  const filePath = String(transcriptPath || "").trim();
  if (!filePath || !WANTED[provider]) return null;
  const key = `${provider}:${filePath}`;
  const scan = await inTurn(() => scanTranscript(provider, filePath, key, budget));
  if (!scan) return null;
  if (live) scan.live = true;
  return { files: scan.files, complete: scan.complete };
}

function comparable(value) {
  const normal = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" || process.platform === "darwin" ? normal.toLowerCase() : normal;
}

/** A path an edit tool was given, as a path inside `root`, or "" when it lies outside. */
function insideRoot(raw, root, cwd) {
  const absolute = path.isAbsolute(raw) ? raw : path.resolve(cwd || root, raw);
  const relative = path.relative(root, absolute);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return "";
  return relative.split(path.sep).join("/");
}

const HISTORY_FILES = 300;

/**
 * Every file the session edited inside its checkout, committed or not, with
 * when, newest first. Files elsewhere on the computer are left out.
 */
export function editHistory(files, { root, cwd }) {
  const merged = new Map();
  for (const [raw, file] of files) {
    const name = insideRoot(raw, root, cwd);
    if (!name) continue;
    const key = comparable(name);
    const known = merged.get(key);
    if (!known) { merged.set(key, { path: name, ...file }); continue; }
    known.edits += file.edits;
    known.first = known.first && file.first ? Math.min(known.first, file.first) : known.first || file.first;
    known.last = Math.max(known.last, file.last);
  }
  const all = [...merged.values()].sort((a, b) => b.last - a.last || a.path.localeCompare(b.path));
  const iso = (at) => (at ? new Date(at).toISOString() : undefined);
  return {
    fileCount: all.length,
    files: all.slice(0, HISTORY_FILES).map((file) => ({ path: file.path, edits: file.edits, ...(file.first ? { firstAt: iso(file.first) } : {}), ...(file.last ? { lastAt: iso(file.last) } : {}) })),
  };
}

/**
 * The files this session edited that are still uncommitted in its checkout,
 * repository-relative. `dirty` is the checkout's full uncommitted set; an
 * untracked folder there ("new-dir/") covers every file the session wrote in it.
 */
export function ownUncommittedEdits(edited, { worktree, cwd, dirty }) {
  if (!edited || !worktree || !dirty) return [];
  const dirtyKeys = new Set([...dirty].map(comparable));
  const out = [];
  for (const raw of edited) {
    const file = insideRoot(raw, worktree, cwd);
    if (!file) continue;
    const key = comparable(file);
    let hit = dirtyKeys.has(key);
    for (let index = key.lastIndexOf("/"); !hit && index > 0; index = key.lastIndexOf("/", index - 1)) {
      hit = dirtyKeys.has(key.slice(0, index));
    }
    if (hit && !out.includes(file)) out.push(file);
  }
  return out.sort();
}

/** A Codex thread's rollout file, searched in the newest day folders first. */
export function codexRolloutPath(threadId, { homeDir = process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), days = 30 } = {}) {
  const id = String(threadId || "").trim();
  if (!id) return "";
  const root = path.join(homeDir, "sessions");
  const now = new Date();
  for (let back = 0; back < days; back += 1) {
    const day = new Date(now.getTime() - back * 86_400_000);
    const dir = path.join(root, String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0"));
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    const name = names.find((entry) => entry.endsWith(`${id}.jsonl`));
    if (name) return path.join(dir, name);
  }
  return "";
}

/**
 * This session's own uncommitted edits, or undefined when they cannot be told
 * (no transcript, no checkout reading, or a long transcript not read through
 * yet). Undefined is not "none": the server then falls back to the checkout's
 * list. A session that stopped (`cachedOnly`) is judged only on what was read
 * while it ran.
 */
export async function sessionOwnEdits({ provider, transcriptPath, workspace, cwd, cachedOnly = false, budget = editReadBudget() }) {
  if (!workspace?.worktree || !(workspace.dirtySet instanceof Set)) return undefined;
  let edits;
  if (cachedOnly) {
    const scan = scans.get(`${provider}:${String(transcriptPath || "").trim()}`);
    edits = scan?.live ? scan : null;
  } else {
    edits = await transcriptEdits(provider, transcriptPath, { budget, live: true });
  }
  if (!edits?.complete) return undefined;
  return ownUncommittedEdits(edits.files.keys(), { worktree: workspace.worktree, cwd, dirty: workspace.dirtySet });
}

export function resetSessionEditsCache() {
  scans.clear();
}
