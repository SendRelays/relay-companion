// The files one AI session changed itself, read from its own transcript.
//
// A session board used to show the checkout's uncommitted files: every
// session sharing a folder showed the same list, so nobody could tell who was
// changing what. A session's claim is now the files it edited with its own
// edit tools and that are still uncommitted. It ends when those changes are
// committed or thrown away, by whoever does it, with no timer.
//
// What is read: Claude Code's Edit, MultiEdit, Write and NotebookEdit tool
// calls, its helper agents' too, and the files it records a Bash command
// changed (bashEditDiff); Codex's FileChange items, or the apply_patch file
// headers of a Codex too old to write those. Files that only git moved (a pull,
// a checkout) are not edits, nor are logs and media a command wrote. When a
// command ran is kept too: session-command-edits.js judges which of the files
// changed by commands are surely this session's and which only possibly.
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
import { comparable, resetCommandEditsCache, settle, TOOL_EDIT_MS, withCommands } from "./session-command-edits.js";
import { isByProduct, namesFile, readCommand } from "./shell-command.js";

const CHUNK_BYTES = 1024 * 1024;
// A longer line is skipped: decoding and parsing it is what the heap cannot hold.
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const MAX_PATHS_PER_SESSION = 2000;
// Helper agents have a transcript each: one session had 94, and one computer's
// passes went through 620 (2026-12-31). The paths are what takes the memory.
const MAX_CACHED_TRANSCRIPTS = 3000;
const MAX_CACHED_PATHS = 30_000;
const UNUSED_AFTER_MS = 10 * 60_000;
const MAX_PENDING_EDITS = 100;
// Small transcripts are read again faster than their saved place is found.
const SAVE_FROM_BYTES = 256 * 1024;
const SAVE_EVERY_BYTES = 4 * 1024 * 1024;
const SAVE_EVERY_MS = 60_000;
const SAVED_FOR_MS = 60 * 86_400_000;
const ANCHOR_BYTES = 64;
const READ_BUDGET_MS = 2_000;
const CLAUDE_EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const CLAUDE_COMMAND_TOOLS = new Set(["Bash", "PowerShell"]);
const MAX_OPEN_CALLS = 50;
const MAX_RECENT_EDITS = 400;
const MAX_CHANGES = 6000;
const MAX_WINDOWS = 40;
const MAX_HELPERS = 300;
const PATCH_HEADER = /\*\*\* (?:Update|Add|Delete) File: ([^\r\n]+)|\*\*\* Move to: ([^\r\n]+)/g;
const WANTED = {
  claude: ['"tool_use"', '"is_error":true'].map((text) => Buffer.from(text)),
  codex: ["File: ", "Move to: ", '"FileChange"', '"CommandExecution"'].map((text) => Buffer.from(text)),
};

/** How long one pass over the transcripts may read, shared by all of them. */
export function editReadBudget(ms = READ_BUDGET_MS, now = Date.now) {
  const until = now() + ms;
  return { spent: () => now() >= until };
}

function newScan() {
  return { offset: 0, skipping: false, anchor: "", files: new Map(), pending: [], open: new Map(), recent: [], changes: [], windows: [], records: false, items: false, helper: false, complete: false, live: false, size: -1, mtimeMs: -1, savedOffset: 0, savedAt: 0 };
}

/**
 * What was read of each transcript, kept between passes. Every pass asks for
 * the same transcripts in the same order, so when they do not all fit, dropping
 * the one used longest ago drops the one asked for next: at 620 transcripts and
 * room for 600, all of them were read again on every pass, 135 MB each time
 * (2026-12-31). One no pass has used for a while goes first; after that the one
 * used last, so a pass reads again only about as many as do not fit. A running
 * session's own is kept longest: its claim is checked from it once it stops.
 */
export function createScanCache({ maxScans = MAX_CACHED_TRANSCRIPTS, maxPaths = MAX_CACHED_PATHS, unusedAfterMs = UNUSED_AFTER_MS, now = Date.now } = {}) {
  // In order of use, the latest last.
  const held = new Map();
  const size = ({ scan }) => scan.files.size + scan.recent.length + scan.changes.length;
  const use = (key, scan) => {
    held.delete(key);
    held.set(key, { scan, at: now() });
  };
  const nextToDrop = (keep) => {
    const others = [...held].filter(([key]) => key !== keep);
    if (!others.length) return undefined;
    const [oldest, { at }] = others[0];
    if (now() - at >= unusedAfterMs) return oldest;
    return (others.findLast(([, { scan }]) => !scan.live) || others[0])[0];
  };
  return {
    get(key) {
      const scan = held.get(key)?.scan;
      if (scan) use(key, scan);
      return scan;
    },
    set(key, scan) {
      use(key, scan);
      let paths = 0;
      for (const entry of held.values()) paths += size(entry);
      while (held.size > maxScans || paths > maxPaths) {
        const drop = nextToDrop(key);
        if (drop === undefined) break;
        paths -= size(held.get(drop));
        held.delete(drop);
      }
    },
    delete: (key) => held.delete(key),
    clear: () => held.clear(),
  };
}
const scans = createScanCache();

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

const copied = (text) => Buffer.from(text).toString();
function pushLimited(list, item, limit) {
  list.push(item);
  if (list.length > limit) list.shift();
}

/** An edit tool changed a file. */
function toolEdit(scan, value, at, callId = "") {
  addEdit(scan, value, at, callId);
  if (typeof value === "string" && value.trim() && at) {
    pushLimited(scan.recent, { path: copied(value.trim()), start: at, end: at + TOOL_EDIT_MS }, MAX_RECENT_EDITS);
  }
}

/** A call whose result is wanted: the line holding it is found by its id. */
function openCall(scan, id, call) {
  if (typeof id !== "string" || !id) return;
  scan.open.set(copied(id), call);
  if (scan.open.size > MAX_OPEN_CALLS) scan.open.delete(scan.open.keys().next().value);
}

/** A command ran without saying what it changed. */
function addWindow(scan, start, end, { moved, names }) {
  if (!start || !end || end < start) return;
  pushLimited(scan.windows, { start, end, moved, names }, MAX_WINDOWS);
}

/** A file Claude Code saw change while a command ran. */
function addChange(scan, change) {
  scan.changes.push(change);
  if (scan.changes.length <= MAX_CHANGES) return;
  const oldest = scan.changes.shift();
  if (oldest.named) addEdit(scan, oldest.path, oldest.end);
}

function claudeCommandEnded(scan, call, item, row) {
  const end = rowTime(row);
  const result = row.toolUseResult;
  const record = result?.bashEditDiff;
  if (record) scan.records = true;
  const failed = item.is_error === true;
  if (record && !record.unavailable && !failed) {
    const changed = Array.isArray(record.changedFiles) ? record.changedFiles : (record.files || []).map((file) => file?.filePath);
    for (const value of changed) {
      const name = typeof value === "string" ? value.trim() : "";
      if (!name || isByProduct(name)) continue;
      const named = namesFile(call.names, name);
      // Of what changed while git moved files, only what the rest of the command names may be its own.
      if (call.moved && !named) continue;
      addChange(scan, { path: copied(name), start: call.at, end, named: named && !call.moved });
    }
    if (call.moved) addWindow(scan, call.at, end, call);
    return;
  }
  // A Claude Code that keeps these records leaves one out when nothing changed.
  if (!record && !call.moved && scan.records && call.tool === "Bash" && !failed && !result?.backgroundTaskId) return;
  addWindow(scan, call.at, end, call);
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
  let row;
  try { row = JSON.parse(line); } catch { return; }
  // Claude Code also writes rows that repeat whole requests; those calls were read already.
  if (row?.type !== "assistant" && row?.type !== "user") return;
  const content = row.message?.content;
  if (!Array.isArray(content)) return;
  for (const item of content) {
    if (item?.type === "tool_result") {
      if (item.is_error === true) undoEdit(scan, item.tool_use_id);
      const call = scan.open.get(item.tool_use_id);
      if (call && scan.open.delete(item.tool_use_id)) claudeCommandEnded(scan, call, item, row);
    }
    if (item?.type !== "tool_use") continue;
    if (CLAUDE_COMMAND_TOOLS.has(item.name) && typeof item.input?.command === "string") {
      // A helper's transcript has no record of what its commands changed, and
      // they ran among the session's own: only its edit tools are counted.
      if (!scan.helper) openCall(scan, item.id, { at: rowTime(row), tool: item.name, ...readCommand(item.input.command, { powershell: item.name === "PowerShell" }) });
      continue;
    }
    if (!CLAUDE_EDIT_TOOLS.has(item.name)) continue;
    toolEdit(scan, item.input?.file_path || item.input?.notebook_path, rowTime(row), typeof item.id === "string" ? item.id : "");
  }
}

/** What a newer Codex writes when a tool finished: the files a patch changed, or a command that ran. */
function codexItem(scan, payload, row) {
  const item = payload.item;
  if (item?.type !== "FileChange" && item?.type !== "CommandExecution") return;
  if (!scan.items) {
    // Its patches are written twice: take back what was read from the calls still running.
    scan.items = true;
    for (const id of scan.open.keys()) while (scan.pending.some(([call]) => call === id)) undoEdit(scan, id);
    scan.open.clear();
  }
  const end = Number(payload.completed_at_ms) || rowTime(row);
  if (item.type === "CommandExecution") {
    const took = (Number(item.duration?.secs) || 0) * 1000 + (Number(item.duration?.nanos) || 0) / 1e6;
    const command = Array.isArray(item.command) ? item.command.at(-1) : item.command;
    const shell = Array.isArray(item.command) ? String(item.command[0] || "") : "";
    addWindow(scan, Number(payload.started_at_ms) || Math.round(end - took), end, readCommand(command, { powershell: shell ? /pwsh|powershell/i.test(shell) : process.platform === "win32" }));
    return;
  }
  if (item.status !== "completed") return;
  for (const [name, change] of Object.entries(item.changes || {})) {
    toolEdit(scan, name, end);
    if (change?.move_path) toolEdit(scan, change.move_path, end);
  }
}

/**
 * The edits in one Codex rollout line. An older Codex only has the patch as
 * the model wrote it: its paths are usually relative to the session's folder.
 */
export function codexEdits(line, scan) {
  let row;
  try { row = JSON.parse(line); } catch { return; }
  const payload = row?.payload;
  const type = String(payload?.type || "");
  if (type === "item_completed") { codexItem(scan, payload, row); return; }
  // Only the model's own tool calls count, not text that quotes a patch.
  if (scan.items || !/call/.test(type)) return;
  const callId = typeof payload.call_id === "string" ? payload.call_id : "";
  if (type.endsWith("_output")) {
    if (scan.open.delete(callId)) scan.pending = scan.pending.filter(([id]) => id !== callId);
    return;
  }
  for (const text of strings(payload)) {
    if (!text.includes("*** ")) continue;
    for (const match of text.matchAll(PATCH_HEADER)) {
      addEdit(scan, match[1] || match[2], rowTime(row), callId);
      openCall(scan, callId, {});
    }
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
        if (wanted.some((text) => line.includes(text)) || [...scan.open.keys()].some((id) => line.includes(id))) onLine(line.toString("utf8"));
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
const savedPath = (key, kind = "") => path.join(savedDir(), `${createHash("sha256").update(key).digest("hex").slice(0, 40)}${kind}.json`);
const outcomePath = (key) => savedPath(key, "-commands");
// 3: what commands changed is kept apart. Places saved before that start over.
const SAVED_VERSION = 3;

/** The place a transcript was read up to before this process started. */
async function loadScan(key) {
  try {
    const saved = JSON.parse(await fs.promises.readFile(savedPath(key), "utf8"));
    if (saved?.version !== SAVED_VERSION || saved.key !== key || !Number.isInteger(saved.offset) || !Array.isArray(saved.files)) return null;
    const scan = { ...newScan(), offset: saved.offset, skipping: saved.skipping === true, anchor: String(saved.anchor || ""), savedOffset: saved.offset, savedAt: Date.now() };
    for (const [name, first, last, edits] of saved.files) scan.files.set(String(name), { first: Number(first) || 0, last: Number(last) || 0, edits: Number(edits) || 1 });
    scan.pending = Array.isArray(saved.pending) ? saved.pending.filter((item) => Array.isArray(item) && item.length === 3) : [];
    for (const [id, call] of saved.open || []) scan.open.set(String(id), call);
    for (const [name, start, end] of saved.recent || []) scan.recent.push({ path: String(name), start, end });
    for (const [name, start, end, named] of saved.changes || []) scan.changes.push({ path: String(name), start, end, named: named === 1 });
    for (const [start, end, moved, names] of saved.windows || []) scan.windows.push({ start, end, moved: moved === 1, names: Array.isArray(names) ? names : [] });
    scan.records = saved.records === true;
    scan.items = saved.items === true;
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
      version: SAVED_VERSION, key, offset: scan.offset, skipping: scan.skipping, anchor: scan.anchor, pending: scan.pending,
      files: [...scan.files].map(([name, file]) => [name, file.first, file.last, file.edits]),
      open: [...scan.open],
      recent: scan.recent.map((edit) => [edit.path, edit.start, edit.end]),
      changes: scan.changes.map((change) => [change.path, change.start, change.end, change.named ? 1 : 0]),
      windows: scan.windows.map((window) => [window.start, window.end, window.moved ? 1 : 0, window.names]),
      records: scan.records, items: scan.items,
    }));
    pruneSaved(now);
  } catch {}
}

/** A mark of the bytes just before the scan's place: they change when the transcript is rewritten. */
async function anchorAt(handle, offset) {
  const length = Math.min(ANCHOR_BYTES, offset);
  return length ? createHash("sha1").update(await readAt(handle, offset - length, length)).digest("hex") : "";
}

async function scanTranscript(provider, filePath, key, budget, helper = false) {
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
    scan.helper = helper;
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
  scans.set(key, scan);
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

/** The transcripts of a Claude Code session's helper agents: beside its own, and a folder deeper for a workflow's. */
async function helperTranscripts(filePath) {
  const root = path.join(filePath.replace(/\.jsonl$/i, ""), "subagents");
  const agents = async (dir) => (await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []));
  const files = [];
  const take = (dir, entries) => {
    for (const entry of entries) if (entry.isFile() && entry.name.startsWith("agent-") && entry.name.endsWith(".jsonl") && files.length < MAX_HELPERS) files.push(path.join(dir, entry.name));
  };
  const top = await agents(root);
  take(root, top);
  if (top.some((entry) => entry.isDirectory() && entry.name === "workflows")) {
    const workflows = path.join(root, "workflows");
    for (const entry of await agents(workflows)) if (entry.isDirectory()) take(path.join(workflows, entry.name), await agents(path.join(workflows, entry.name)));
  }
  return files;
}

/** One session's transcript and its helper agents', read as far as the budget allows. */
async function scanSession(provider, filePath, budget) {
  const key = `${provider}:${filePath}`;
  const scan = await inTurn(() => scanTranscript(provider, filePath, key, budget));
  if (!scan) return null;
  const helpers = [];
  if (provider === "claude") {
    for (const file of await helperTranscripts(filePath)) {
      const helper = await inTurn(() => scanTranscript(provider, file, `${provider}:${file}`, budget, true));
      if (helper) helpers.push(helper);
    }
  }
  return { key, scan, helpers };
}

function mergeFiles(into, files) {
  for (const [name, edit] of files) {
    const known = into.get(name);
    into.set(name, known
      ? { first: known.first && edit.first ? Math.min(known.first, edit.first) : known.first || edit.first, last: Math.max(known.last, edit.last), edits: known.edits + edit.edits }
      : edit);
  }
  return into;
}

async function sessionEdits({ key, scan, helpers }) {
  const { files, possible } = await withCommands(scan, outcomePath(key));
  return {
    files: helpers.some((helper) => helper.files.size) ? helpers.reduce((all, helper) => mergeFiles(all, helper.files), new Map(files)) : files,
    possible,
    complete: scan.complete && helpers.every((helper) => helper.complete),
  };
}

/**
 * The files one transcript's session changed, as written there, each with its
 * first and last edit time and edit count: `files` it surely changed,
 * `possible` ones that changed while its commands ran. `complete` is false
 * while a long transcript is still being read through. Null when it cannot be
 * read. `live` marks a session read while it ran, whose edits are its claim.
 */
export async function transcriptEdits(provider, transcriptPath, { budget, live = false } = {}) {
  const filePath = String(transcriptPath || "").trim();
  if (!filePath || !WANTED[provider]) return null;
  const session = await scanSession(provider, filePath, budget);
  if (!session) return null;
  if (live) session.scan.live = true;
  // Kept with the scan, so a stopped session's claim can be checked again without reading.
  session.scan.helpers = session.helpers;
  return sessionEdits(session);
}

/**
 * Settle which running session's command changed which file, for what one
 * transcript cannot tell (session-command-edits.js). Run by the background
 * service before it publishes; `sessions` are { provider, transcriptPath, cwd, workspace }.
 */
export async function settleCommandEdits(sessions, { budget = editReadBudget() } = {}) {
  const ready = [];
  for (const { provider, transcriptPath, cwd, workspace } of sessions) {
    const filePath = String(transcriptPath || "").trim();
    if (!filePath || !WANTED[provider] || !workspace?.worktree || !(workspace.dirtySet instanceof Set)) continue;
    const session = await scanSession(provider, filePath, budget);
    if (session) ready.push({ scan: session.scan, helpers: session.helpers, file: outcomePath(session.key), cwd: cwd || workspace.worktree, workspace });
  }
  await settle(ready);
}

/** A path an edit tool was given, as a path inside `root`, or "" when it lies outside. */
function insideRoot(raw, root, cwd) {
  const absolute = path.isAbsolute(raw) ? raw : path.resolve(cwd || root, raw);
  const relative = path.relative(root, absolute);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return "";
  const name = relative.split(path.sep).join("/");
  // A helper agent's own worktree is another checkout, kept inside this one.
  return name.startsWith(".claude/worktrees/") ? "" : name;
}

const HISTORY_FILES = 300;

/**
 * Every file the session edited inside its checkout, committed or not, with
 * when, newest first; after those, marked, the ones it only possibly edited.
 * Files elsewhere on the computer are left out. fileCount counts the first kind.
 */
export function editHistory(files, { root, cwd, possible = new Map() }) {
  const merged = new Map();
  for (const [raw, file, maybe] of [...[...files].map(([raw, file]) => [raw, file, false]), ...[...possible].map(([raw, file]) => [raw, file, true])]) {
    const name = insideRoot(raw, root, cwd);
    if (!name) continue;
    const key = comparable(name);
    const known = merged.get(key);
    if (!known) { merged.set(key, { path: name, ...file, possible: maybe }); continue; }
    // Surely edited once says more than possibly edited again.
    if (maybe && !known.possible) continue;
    known.edits += file.edits;
    known.first = known.first && file.first ? Math.min(known.first, file.first) : known.first || file.first;
    known.last = Math.max(known.last, file.last);
  }
  const all = [...merged.values()].sort((a, b) => a.possible - b.possible || b.last - a.last || a.path.localeCompare(b.path));
  const guesses = all.filter((file) => file.possible).length;
  const iso = (at) => (at ? new Date(at).toISOString() : undefined);
  return {
    fileCount: all.length - guesses,
    ...(guesses ? { possibleCount: guesses } : {}),
    files: all.slice(0, HISTORY_FILES).map((file) => ({ path: file.path, edits: file.edits, ...(file.first ? { firstAt: iso(file.first) } : {}), ...(file.last ? { lastAt: iso(file.last) } : {}), ...(file.possible ? { possible: true } : {}) })),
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
 * This session's uncommitted edits, { editedFiles, possibleFiles }, or undefined
 * when they cannot be told (no transcript, no checkout reading, or a long
 * transcript not read through yet). editedFiles is what it surely changed
 * itself: its claim. possibleFiles changed while its commands ran and may be
 * someone else's. Undefined is not "none": the server then falls back to the
 * checkout's list. A session that stopped (`cachedOnly`) is judged only on what
 * was read while it ran.
 */
export async function sessionOwnEdits({ provider, transcriptPath, workspace, cwd, cachedOnly = false, budget = editReadBudget() }) {
  if (!workspace?.worktree || !(workspace.dirtySet instanceof Set)) return undefined;
  let edits;
  if (cachedOnly) {
    const key = `${provider}:${String(transcriptPath || "").trim()}`;
    const scan = scans.get(key);
    edits = scan?.live ? await sessionEdits({ key, scan, helpers: scan.helpers || [] }) : null;
  } else {
    edits = await transcriptEdits(provider, transcriptPath, { budget, live: true });
  }
  if (!edits?.complete) return undefined;
  // A file committed here since the session's last edit is no longer its work:
  // what is uncommitted in it now, someone changed later. Without this a quiet
  // session claimed every file it ever touched again as soon as another edited
  // it (2026-12-24). Lines left out of a partial commit are given up with it.
  const committedAt = workspace.committedAt instanceof Map ? workspace.committedAt : new Map();
  const sinceCommit = (files) => [...files].filter(([raw, file]) => {
    const at = committedAt.get(insideRoot(raw, workspace.worktree, cwd).toLowerCase());
    return !at || !file.last || file.last >= at + 1000;
  }).map(([raw]) => raw);
  const uncommitted = (files) => ownUncommittedEdits(sinceCommit(files), { worktree: workspace.worktree, cwd, dirty: workspace.dirtySet });
  const editedFiles = uncommitted(edits.files);
  const surely = new Set(editedFiles.map(comparable));
  return { editedFiles, possibleFiles: uncommitted(edits.possible).filter((file) => !surely.has(comparable(file))) };
}

export function resetSessionEditsCache() {
  scans.clear();
  resetCommandEditsCache();
}
