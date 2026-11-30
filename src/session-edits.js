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
// Transcripts only grow, so each one is read once and then from where the last
// read stopped. A transcript that shrank (rewritten or replaced) is read again
// from the start.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CHUNK_BYTES = 1024 * 1024;
const MAX_PATHS_PER_SESSION = 2000;
const MAX_CACHED_TRANSCRIPTS = 300;
const CLAUDE_EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const PATCH_HEADER = /\*\*\* (?:Update|Add|Delete) File: ([^\r\n]+)|\*\*\* Move to: ([^\r\n]+)/g;
const scans = new Map();

function remember(key, value) {
  scans.delete(key);
  scans.set(key, value);
  if (scans.size > MAX_CACHED_TRANSCRIPTS) scans.delete(scans.keys().next().value);
}

function addPath(set, value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || set.size >= MAX_PATHS_PER_SESSION) return;
  set.add(text);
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

/** File paths a Claude Code transcript line edited (absolute, as the tool received them). */
export function claudeEditedPaths(line, into = new Set()) {
  if (!line.includes('"tool_use"')) return into;
  let row;
  try { row = JSON.parse(line); } catch { return into; }
  const content = row?.message?.content;
  if (!Array.isArray(content)) return into;
  for (const item of content) {
    if (item?.type !== "tool_use" || !CLAUDE_EDIT_TOOLS.has(item.name)) continue;
    addPath(into, item.input?.file_path || item.input?.notebook_path);
  }
  return into;
}

/** File paths a Codex rollout line patched (as written in the patch: usually relative to the session's folder). */
export function codexEditedPaths(line, into = new Set()) {
  if (!line.includes("File: ") && !line.includes("Move to: ")) return into;
  let row;
  try { row = JSON.parse(line); } catch { return into; }
  // Only the model's own tool calls count, not text that quotes a patch.
  const payload = row?.payload;
  const type = String(payload?.type || "");
  if (!/call/.test(type)) return into;
  for (const text of strings(payload)) {
    if (!text.includes("*** ")) continue;
    for (const match of text.matchAll(PATCH_HEADER)) addPath(into, match[1] || match[2]);
  }
  return into;
}

async function readFrom(filePath, start, end) {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const chunks = [];
    for (let position = start; position < end; position += CHUNK_BYTES) {
      const length = Math.min(CHUNK_BYTES, end - position);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      chunks.push(buffer.subarray(0, bytesRead));
      if (bytesRead < length) break;
    }
    return Buffer.concat(chunks);
  } finally {
    await handle.close();
  }
}

/**
 * Every path one transcript's own edit tools touched, as written there. Reads
 * only what was appended since the last call. Never throws: an unreadable
 * transcript gives null, so the caller reports nothing rather than "no edits".
 */
export async function transcriptEditedPaths(provider, transcriptPath, { cachedOnly = false } = {}) {
  const filePath = String(transcriptPath || "").trim();
  if (!filePath || !["claude", "codex"].includes(provider)) return null;
  // A session that stopped (its process gone) wrote nothing since its last
  // read: what was read then is still all it changed. Never read a transcript
  // for the first time on its account.
  if (cachedOnly) return scans.get(`${provider}:${filePath}`)?.paths || null;
  let stat;
  try { stat = await fs.promises.stat(filePath); } catch { return null; }
  const key = `${provider}:${filePath}`;
  let scan = scans.get(key);
  if (!scan || stat.size < scan.offset) scan = { offset: 0, paths: new Set() };
  if (stat.size > scan.offset) {
    let bytes;
    try { bytes = await readFrom(filePath, scan.offset, stat.size); } catch { return null; }
    // Stop at the last complete line; a line still being written is read next time.
    const lastNewline = bytes.lastIndexOf(0x0a);
    if (lastNewline >= 0) {
      const extract = provider === "claude" ? claudeEditedPaths : codexEditedPaths;
      for (const line of bytes.subarray(0, lastNewline).toString("utf8").split("\n")) {
        if (line) extract(line, scan.paths);
      }
      scan = { offset: scan.offset + lastNewline + 1, paths: scan.paths };
    }
  }
  remember(key, scan);
  return scan.paths;
}

function comparable(value) {
  const normal = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" || process.platform === "darwin" ? normal.toLowerCase() : normal;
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
    const absolute = path.isAbsolute(raw) ? raw : path.resolve(cwd || worktree, raw);
    const relative = path.relative(worktree, absolute);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) continue;
    const file = relative.split(path.sep).join("/");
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
 * (no transcript, no checkout reading). Undefined is not "none": the server
 * then falls back to the checkout's list.
 */
export async function sessionOwnEdits({ provider, transcriptPath, workspace, cwd, cachedOnly = false }) {
  if (!workspace?.worktree || !(workspace.dirtySet instanceof Set)) return undefined;
  const edited = await transcriptEditedPaths(provider, transcriptPath, { cachedOnly });
  if (!edited) return undefined;
  return ownUncommittedEdits(edited, { worktree: workspace.worktree, cwd, dirty: workspace.dirtySet });
}

export function resetSessionEditsCache() {
  scans.clear();
}
