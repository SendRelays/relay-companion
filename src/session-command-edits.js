// Which session's command changed a file, when that takes more than one
// session's transcript to tell.
//
// session-edits.js reads each transcript on its own. Two things are left:
//
// - Claude Code records the files a Bash command changed by comparing the
//   folder before and after it. A file another session changed meanwhile is in
//   that record too, even for an `ls` (2% of recorded files, 2026-12-15). Such
//   an edit is dropped again here.
// - Some commands have no record: PowerShell, a command that failed, every
//   Codex command. A file last changed while exactly one session was running
//   such a command is that session's.
//
// When more than one session could have made a change, nobody is given it.
//
// The outcome is kept beside the transcript's saved place. Only the background
// service, which follows every session, writes it; the board tools' process
// reads it.

import fs from "node:fs";
import path from "node:path";
import atomicJson from "./atomic-json.cjs";
import { commitsSince, untrackedFiles } from "./session-workspace.js";

// An edit tool's call is written down just before the file changes.
export const TOOL_EDIT_MS = 10_000;
const MAX_STATS = 1000;
const MAX_ADDED = 2000;
const MAX_DROPPED = 500;
const MAX_CACHED = 400;
const STAT_AT_ONCE = 32;
const COMMIT_SLACK_MS = 60_000;
const outcomes = new Map();
const settled = new Map();

export function comparable(value) {
  const normal = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" || process.platform === "darwin" ? normal.toLowerCase() : normal;
}

const overlaps = (a, b) => a.start <= b.end && b.start <= a.end;

function keep(file, value) {
  outcomes.delete(file);
  outcomes.set(file, value);
  if (outcomes.size > MAX_CACHED) outcomes.delete(outcomes.keys().next().value);
  return value;
}

async function outcomeOf(file) {
  let mtimeMs = 0;
  try { mtimeMs = (await fs.promises.stat(file)).mtimeMs; } catch {}
  const known = outcomes.get(file);
  if (known?.mtimeMs === mtimeMs) return known;
  const value = { mtimeMs, added: new Map(), dropped: [] };
  if (mtimeMs) {
    try {
      const saved = JSON.parse(await fs.promises.readFile(file, "utf8"));
      for (const [name, first, last, edits] of saved.added || []) value.added.set(String(name), { first: Number(first) || 0, last: Number(last) || 0, edits: Number(edits) || 1 });
      value.dropped = (saved.dropped || []).filter((item) => Array.isArray(item) && item.length === 3);
    } catch {}
  }
  return keep(file, value);
}

function saveOutcome(file, outcome) {
  try {
    atomicJson.atomicWriteFileSync(file, JSON.stringify({
      version: 1, added: [...outcome.added].map(([name, at]) => [name, at.first, at.last, at.edits]), dropped: outcome.dropped,
    }));
    outcome.mtimeMs = fs.statSync(file).mtimeMs;
  } catch {}
}

/** One transcript's edits with the cross-session outcome applied. */
export async function withOutcome(files, file) {
  const { added, dropped } = await outcomeOf(file);
  if (!added.size && !dropped.length) return files;
  const merged = new Map(files);
  // Newest first, so each drop uncovers the edit before it.
  for (const [name, at, before] of [...dropped].sort((a, b) => b[1] - a[1])) {
    const known = merged.get(name);
    if (!known) continue;
    if (known.edits <= 1) merged.delete(name);
    else merged.set(name, { ...known, edits: known.edits - 1, last: known.last === at && before ? before : known.last });
  }
  for (const [name, edit] of added) {
    const known = merged.get(name);
    merged.set(name, known
      ? { first: Math.min(known.first || edit.first, edit.first), last: Math.max(known.last, edit.last), edits: known.edits + edit.edits }
      : { ...edit });
  }
  return merged;
}

const absolute = (name, cwd) => comparable(path.resolve(cwd, name));

/** Take back recorded command edits that another session may have made. */
function dropContested(sessions, everyone, changed) {
  const byTool = new Map();
  const byCommand = new Map();
  for (const session of everyone) {
    for (const edit of session.scan.recent) {
      const index = edit.tool ? byTool : byCommand;
      const key = absolute(edit.path, session.cwd);
      if (!index.has(key)) index.set(key, []);
      index.get(key).push({ session, edit });
    }
  }
  for (const session of sessions) {
    const others = sessions.filter((other) => other !== session);
    for (const edit of session.scan.recent) {
      if (edit.tool) continue;
      const key = absolute(edit.path, session.cwd);
      const also = (index) => (index.get(key) || []).some((item) => item.session !== session && overlaps(item.edit, edit));
      // A command that names the file outweighs one that only ran meanwhile.
      const contested = also(byTool)
        || (!edit.named && (also(byCommand) || others.some((other) => other.scan.windows.some((window) => overlaps(window, edit)))));
      if (!contested || session.outcome.dropped.some(([name, at]) => name === edit.path && at === edit.end)) continue;
      session.outcome.dropped.push([edit.path, edit.end, edit.before]);
      if (session.outcome.dropped.length > MAX_DROPPED) session.outcome.dropped.shift();
      changed.add(session);
    }
  }
}

async function changeTimes(worktree, names) {
  const out = [];
  for (let index = 0; index < names.length; index += STAT_AT_ONCE) {
    await Promise.all(names.slice(index, index + STAT_AT_ONCE).map(async (name) => {
      const file = path.join(worktree, name);
      try {
        const stat = await fs.promises.stat(file);
        if (stat.isFile()) out.push({ file, at: stat.mtimeMs });
      } catch {}
    }));
  }
  return out;
}

/** Give a file to the one session that was running an unrecorded command when it last changed. */
async function addTimed(sessions, everyone, { worktree, dirtySet, dirtyCheckedAt }, changed) {
  const key = comparable(worktree);
  const checkedAt = Date.parse(dirtyCheckedAt || "") || 0;
  // A window is done with once git was asked what changed after it ended.
  const from = settled.get(key) || 0;
  const open = sessions.flatMap((session) => session.scan.windows.filter((window) => window.attribute && window.end >= from));
  if (!open.length) return;
  const since = Math.min(...open.map((window) => window.start));
  const dirty = [...dirtySet];
  const names = new Set(dirty.filter((name) => !name.endsWith("/")));
  for (const name of await untrackedFiles(worktree, dirty.filter((item) => item.endsWith("/")))) names.add(name);
  for (const name of await commitsSince(worktree, since - COMMIT_SLACK_MS)) names.add(name);
  for (const { file, at } of await changeTimes(worktree, [...names].slice(0, MAX_STATS))) {
    const running = sessions.filter((session) => session.scan.windows.some((window) => window.start <= at && at <= window.end));
    if (running.length !== 1) continue;
    const [session] = running;
    if (session.scan.windows.some((window) => !window.attribute && window.start <= at && at <= window.end)) continue;
    const name = comparable(file);
    const known = (item) => {
      for (const files of [item.scan.files, item.outcome.added]) {
        for (const [raw, edit] of files) if (edit.last >= at - TOOL_EDIT_MS && absolute(raw, item.cwd) === name) return true;
      }
      return false;
    };
    if (everyone.some(known)) continue;
    const edit = session.outcome.added.get(file);
    if (!edit && session.outcome.added.size >= MAX_ADDED) continue;
    const time = Math.round(at);
    session.outcome.added.set(file, edit ? { first: edit.first, last: time, edits: edit.edits + 1 } : { first: time, last: time, edits: 1 });
    changed.add(session);
  }
  settled.set(key, checkedAt);
}

/**
 * Settle what each running session's commands changed. `sessions` are
 * { scan, file, cwd, workspace }: a transcript's scan, where its outcome is
 * kept, and its checkout. A checkout waits while any of its transcripts is
 * not read through: the missing part may hold the other candidate.
 */
export async function settle(sessions) {
  const groups = new Map();
  for (const session of sessions) {
    session.outcome = await outcomeOf(session.file);
    const key = comparable(session.workspace.worktree);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(session);
  }
  const changed = new Set();
  for (const group of groups.values()) {
    if (group.some((session) => !session.scan.complete)) continue;
    dropContested(group, sessions, changed);
    await addTimed(group, sessions, group[0].workspace, changed);
  }
  for (const session of changed) saveOutcome(session.file, session.outcome);
}

export function resetCommandEditsCache() {
  outcomes.clear();
  settled.clear();
}
