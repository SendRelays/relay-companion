// Which AI sessions work in one project folder on this computer, and which of
// its uncommitted files each of them changed.
//
// The background service knows this of every session everywhere, but finding
// that out takes it most of a minute. A build asks about one folder, so only
// that folder's transcripts are looked at.

import fs from "node:fs/promises";
import path from "node:path";
import { claudeHome, codexHome } from "./host-paths.js";
import { claudeProjectKey, claudeState, claudeTranscriptPath, liveClaudeRegistrations } from "./session-directory.js";
import { editReadBudget, sessionOwnEdits } from "./session-edits.js";
import { allCommitTimes, sessionCheckout, sessionWorkspace } from "./session-workspace.js";

/** A session that wrote in its transcript this lately is at work. */
export const AT_WORK_MS = 10 * 60_000;
const LOOKED_AT_MS = 3 * 24 * 60 * 60_000;
const CODEX_DAYS = 14;
const MOST_SESSIONS = 40;
const FIRST_LINE_BYTES = 64 * 1024;
const EDITS_MS = 20_000;

const same = (folder) => (process.platform === "win32" ? path.resolve(folder).toLowerCase() : path.resolve(folder));
const touchedAt = (file) => fs.stat(file).then((stat) => stat.mtimeMs, () => 0);
const names = (folder) => fs.readdir(folder).catch(() => []);

/** The session asking, as its host names it. */
export function sessionIn(env = process.env) {
  const codex = String(env.CODEX_THREAD_ID || "").trim();
  return codex || String(env.CLAUDE_CODE_SESSION_ID || "").trim();
}

async function claudeSessions(worktree, since, configDir) {
  const found = new Map();
  const add = (row) => { if (row.at >= since || row.working) found.set(row.id, row); };
  const folder = path.join(configDir, "projects", claudeProjectKey(worktree));
  await Promise.all((await names(folder)).filter((name) => name.endsWith(".jsonl")).map(async (name) => {
    const transcript = path.join(folder, name);
    add({ provider: "claude", id: name.slice(0, -6), cwd: worktree, transcript, at: await touchedAt(transcript) });
  }));
  // One that was started in a folder inside the project keeps its transcript under that folder's name.
  for (const [id, row] of liveClaudeRegistrations(configDir)) {
    if (!row.cwd || !isInside(row.cwd, worktree)) continue;
    const transcript = found.get(id)?.transcript || claudeTranscriptPath(configDir, row.cwd, id);
    add({ provider: "claude", id, cwd: row.cwd, transcript, at: transcript ? await touchedAt(transcript) : 0, working: claudeState(row) === "active" });
  }
  return [...found.values()];
}

const isInside = (folder, root) => same(folder) === same(root) || same(folder).startsWith(same(root) + path.sep);

async function firstLine(file) {
  const handle = await fs.open(file, "r");
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(FIRST_LINE_BYTES), 0, FIRST_LINE_BYTES, 0);
    return buffer.toString("utf8", 0, bytesRead).split("\n", 1)[0];
  } finally { await handle.close(); }
}

async function codexSessions(worktree, since) {
  const found = [];
  for (let back = 0; back < CODEX_DAYS; back += 1) {
    const day = new Date(Date.now() - back * 86_400_000);
    const folder = path.join(codexHome(), "sessions", String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0"));
    await Promise.all((await names(folder)).map(async (name) => {
      const id = /([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i.exec(name)?.[1];
      const transcript = path.join(folder, name);
      const at = id ? await touchedAt(transcript) : 0;
      if (!at || at < since) return;
      // The line goes on with the session's whole instructions, so it can be longer than what was read.
      const [, quoted] = /"cwd":("(?:[^"\\]|\\.)*")/.exec(await firstLine(transcript).catch(() => "")) || [];
      const cwd = quoted ? JSON.parse(quoted) : "";
      if (cwd && isInside(cwd, worktree)) found.push({ provider: "codex", id, cwd, transcript, at });
    }));
  }
  return found;
}

/** The sessions of this folder itself, not of another checkout inside it: [{ provider, id, cwd, transcript, at, working }]. */
export async function folderSessions(worktree, { env = process.env, now = Date.now() } = {}) {
  const since = now - LOOKED_AT_MS;
  const [claude, codex] = await Promise.all([
    claudeSessions(worktree, since, env.CLAUDE_CONFIG_DIR || claudeHome()).catch(() => []),
    codexSessions(worktree, since).catch(() => []),
  ]);
  const rows = await Promise.all([...claude, ...codex].map(async (row) => {
    const own = same(row.cwd) === same(worktree) || same((await sessionCheckout(row.cwd)).worktree || "") === same(worktree);
    return own ? { ...row, working: Boolean(row.working) || now - row.at < AT_WORK_MS } : null;
  }));
  return rows.filter(Boolean).sort((a, b) => b.at - a.at).slice(0, MOST_SESSIONS);
}

/** How many other sessions are at work in this folder now. */
export async function othersAtWork(worktree, { env = process.env } = {}) {
  const own = sessionIn(env);
  return (await folderSessions(worktree, { env })).filter((row) => row.working && row.id !== own).length;
}

/**
 * Who changed what is uncommitted here: [{ provider, session, files }]. One
 * whose transcript cannot be read through has `unread` in place of files. A
 * file that changed while a session's command ran, and that no other session
 * can have changed, counts as that session's.
 */
export async function folderOwners(worktree, { env = process.env } = {}) {
  const [sessions, reading] = await Promise.all([folderSessions(worktree, { env }), sessionWorkspace(worktree, { dirtyTtlMs: 0 })]);
  const workspace = { ...reading, committedAt: await allCommitTimes(worktree).catch(() => reading.committedAt) };
  const until = Date.now() + EDITS_MS;
  const owners = [];
  for (const { provider, id, cwd, transcript } of sessions) {
    let edits;
    // A long transcript is read in parts, one at each asking.
    do {
      const from = Date.now();
      edits = await sessionOwnEdits({ provider, transcriptPath: transcript, workspace, cwd, budget: editReadBudget(Math.max(1, until - from)) }).catch(() => null);
      if (edits === undefined && Date.now() - from < 20) break;
    } while (edits === undefined && Date.now() < until);
    const plain = (list) => (list || []).map((name) => name.replace(/\\/g, "/"));
    owners.push({ provider, session: id, ...(edits ? { files: plain(edits.editedFiles), possible: plain(edits.possibleFiles) } : { unread: true }) });
  }
  const settled = new Set(owners.flatMap((owner) => owner.files || []));
  const claims = new Map();
  for (const name of owners.flatMap((owner) => owner.possible || [])) claims.set(name, (claims.get(name) || 0) + 1);
  return owners.map(({ possible = [], ...owner }) => (owner.files ? { ...owner, files: [...owner.files, ...possible.filter((name) => claims.get(name) === 1 && !settled.has(name))] } : owner))
    .filter((owner) => owner.unread || owner.files.length);
}
