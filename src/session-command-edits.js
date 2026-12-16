// Which session a file changed by a command belongs to, and how sure that is.
//
// A session surely edited what it changed with an edit tool (its helper agents'
// edit tools too). A command is weaker evidence. Claude Code records the files
// that changed while a Bash command ran, whoever changed them: the person in
// their editor, another session, even during an `ls`. PowerShell, a command
// that failed and every Codex command have no record, and only a file's last
// change time says it changed while they ran. So:
//
// - a short command that names the file changed it;
// - any other file that changed while a command ran is the session's
//   "possibly", unless another session surely changed it then.
//
// A possible edit is never shown or claimed as the session's own.
//
// What takes more than one transcript to tell is kept beside the transcript's
// saved place. Only the background service, which follows every session, writes
// it; the board tools' process reads it.

import fs from "node:fs";
import path from "node:path";
import atomicJson from "./atomic-json.cjs";
import { commitsSince, untrackedFiles } from "./session-workspace.js";
import { isByProduct, namesFile } from "./shell-command.js";

// An edit tool's call is written down just before the file changes.
export const TOOL_EDIT_MS = 10_000;
// A file that changes during a longer command (a test run, a server) that
// names it may well have been saved by the person.
const SURE_WITHIN_MS = 30_000;
// And during a longer one than this without a record, by anyone.
const ATTRIBUTE_WITHIN_MS = 120_000;
const MAX_STATS = 1000;
const MAX_ADDED = 2000;
const MAX_CACHED = 400;
const STAT_AT_ONCE = 32;
const COMMIT_SLACK_MS = 60_000;
const OUTCOME_VERSION = 2;
const NOT_ITS_OWN = 0;
const POSSIBLE = 1;
const outcomes = new Map();
const settled = new Map();

export function comparable(value) {
  const normal = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" || process.platform === "darwin" ? normal.toLowerCase() : normal;
}

const overlaps = (a, b) => a.start <= b.end && b.start <= a.end;
const verdictKey = (change) => `${change.end}|${change.path}`;
const isSure = (change) => change.named && change.end - change.start <= SURE_WITHIN_MS;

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
  const value = { mtimeMs, added: new Map(), verdicts: new Map() };
  if (mtimeMs) {
    try {
      const saved = JSON.parse(await fs.promises.readFile(file, "utf8"));
      if (saved.version === OUTCOME_VERSION) {
        for (const [name, first, last, edits, sure] of saved.added || []) value.added.set(String(name), { first: Number(first) || 0, last: Number(last) || 0, edits: Number(edits) || 1, sure: sure === 1 });
        for (const [key, verdict] of saved.verdicts || []) value.verdicts.set(String(key), verdict);
      }
    } catch {}
  }
  return keep(file, value);
}

function saveOutcome(file, outcome) {
  try {
    atomicJson.atomicWriteFileSync(file, JSON.stringify({
      version: OUTCOME_VERSION, added: [...outcome.added].map(([name, at]) => [name, at.first, at.last, at.edits, at.sure ? 1 : 0]), verdicts: [...outcome.verdicts],
    }));
    outcome.mtimeMs = fs.statSync(file).mtimeMs;
  } catch {}
}

function addTo(map, name, { first, last, edits }) {
  const known = map.get(name);
  map.set(name, known
    ? { first: Math.min(known.first || first, first), last: Math.max(known.last, last), edits: known.edits + edits }
    : { first, last, edits });
}

/** One transcript's edits, with what its commands changed: { files, possible }. */
export async function withCommands(scan, file) {
  const outcome = await outcomeOf(file);
  if (!scan.changes.length && !outcome.added.size) return { files: scan.files, possible: new Map() };
  const files = new Map(scan.files);
  const possible = new Map();
  for (const change of scan.changes) {
    const verdict = outcome.verdicts.get(verdictKey(change));
    if (verdict === NOT_ITS_OWN) continue;
    addTo(isSure(change) && verdict !== POSSIBLE ? files : possible, change.path, { first: change.end, last: change.end, edits: 1 });
  }
  for (const [name, edit] of outcome.added) addTo(edit.sure ? files : possible, name, edit);
  return { files, possible };
}

const absolute = (name, cwd) => comparable(path.resolve(cwd, name));
const keyOf = (item, cwd) => (item.key ||= absolute(item.path, cwd));

/** Judge each file a recorded command changed against what the other sessions changed then. */
function judgeRecorded(sessions, everyone, changed) {
  const byTool = new Map();
  const byCommand = new Map();
  const index = (map, session, item) => {
    const key = keyOf(item, session.cwd);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ session, item });
  };
  for (const session of everyone) {
    for (const scan of session.scans) for (const edit of scan.recent) index(byTool, session, edit);
    for (const change of session.scan.changes) if (isSure(change)) index(byCommand, session, change);
  }
  for (const session of sessions) {
    const { verdicts } = session.outcome;
    const moves = sessions.flatMap((other) => (other === session ? [] : other.scan.windows.filter((window) => window.moved)));
    const present = new Set();
    for (const change of session.scan.changes) {
      const key = verdictKey(change);
      present.add(key);
      if (verdicts.get(key) === NOT_ITS_OWN) continue;
      const name = keyOf(change, session.cwd);
      const tools = (byTool.get(name) || []).filter(({ item }) => overlaps(item, change));
      const commands = (byCommand.get(name) || []).filter((other) => other.session !== session && overlaps(other.item, change));
      let verdict;
      // Its own edit tool, or a helper's, is counted already.
      if (tools.some((other) => other.session === session)) verdict = NOT_ITS_OWN;
      else if (tools.length || commands.length) verdict = isSure(change) ? POSSIBLE : NOT_ITS_OWN;
      // Another session was having git change files in this checkout.
      else if (!change.named && moves.some((window) => overlaps(window, change))) verdict = NOT_ITS_OWN;
      if (verdict === undefined || verdicts.get(key) === verdict) continue;
      verdicts.set(key, verdict);
      changed.add(session);
    }
    for (const key of verdicts.keys()) if (!present.has(key)) verdicts.delete(key);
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

const attributable = (window) => window.end - window.start <= ATTRIBUTE_WITHIN_MS;

/** Match the files git says changed to the commands without a record that were running at their last change. */
async function addTimed(sessions, everyone, { worktree, dirtySet, dirtyCheckedAt }, changed) {
  const key = comparable(worktree);
  const checkedAt = Date.parse(dirtyCheckedAt || "") || 0;
  // A window is done with once git was asked what changed after it ended.
  const from = settled.get(key) || 0;
  const open = sessions.flatMap((session) => session.scan.windows.filter((window) => attributable(window) && window.end >= from));
  if (!open.length) return;
  const since = Math.min(...open.map((window) => window.start));
  const dirty = [...dirtySet];
  const names = new Set(dirty.filter((name) => !name.endsWith("/")));
  for (const name of await untrackedFiles(worktree, dirty.filter((item) => item.endsWith("/")))) names.add(name);
  for (const name of await commitsSince(worktree, since - COMMIT_SLACK_MS)) names.add(name);
  const wanted = [...names].filter((name) => !isByProduct(name)).slice(0, MAX_STATS);
  /** When each file was last surely changed, by any session. */
  const surely = new Map();
  const note = (name, cwd, last) => {
    if (last < since - TOOL_EDIT_MS) return;
    const file = absolute(name, cwd);
    if (!(surely.get(file) >= last)) surely.set(file, last);
  };
  for (const { scan, scans, cwd } of everyone) {
    for (const { files } of scans) for (const [name, edit] of files) note(name, cwd, edit.last + TOOL_EDIT_MS);
    for (const change of scan.changes) if (isSure(change)) note(change.path, cwd, change.end);
  }
  for (const { file, at } of await changeTimes(worktree, wanted)) {
    const running = sessions.map((session) => ({ session, windows: session.scan.windows.filter((window) => window.start <= at && at <= window.end) })).filter(({ windows }) => windows.length);
    if (!running.length) continue;
    const name = comparable(file);
    // Someone surely changed it then, or since.
    if (surely.get(name) >= at) continue;
    const naming = running.filter(({ windows }) => windows.some((window) => namesFile(window.names, file) && attributable(window)));
    // git was putting files there: only a command that names this one says more.
    const candidates = naming.length ? naming : running.some(({ windows }) => windows.some((window) => window.moved)) ? [] : running.filter(({ windows }) => windows.some(attributable));
    const sure = naming.length === 1 && naming[0].windows.some((window) => !window.moved && namesFile(window.names, file) && window.end - window.start <= SURE_WITHIN_MS);
    const time = Math.round(at);
    for (const { session } of candidates) {
      const { added } = session.outcome;
      const edit = added.get(file);
      if (edit?.last >= time || (edit?.sure && !sure) || (!edit && added.size >= MAX_ADDED)) continue;
      if (session.scan.changes.some((change) => change.start <= at && at <= change.end && keyOf(change, session.cwd) === name)) continue;
      // What was only possible before does not count towards what is sure now.
      const before = edit && edit.sure === sure ? edit : { first: time, edits: 0 };
      added.set(file, { first: before.first, last: time, edits: before.edits + 1, sure });
      changed.add(session);
    }
  }
  settled.set(key, checkedAt);
}

/**
 * Settle what each running session's commands changed. `sessions` are
 * { scan, helpers, file, cwd, workspace }: a transcript's scan and its helper
 * agents', where its outcome is kept, and its checkout. A checkout waits while
 * any of its transcripts is not read through: the missing part may hold the
 * evidence that another session made the change.
 */
export async function settle(sessions) {
  const groups = new Map();
  for (const session of sessions) {
    session.scans = [session.scan, ...session.helpers];
    session.outcome = await outcomeOf(session.file);
    const key = comparable(session.workspace.worktree);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(session);
  }
  const changed = new Set();
  for (const group of groups.values()) {
    if (group.some((session) => session.scans.some((scan) => !scan.complete))) continue;
    judgeRecorded(group, sessions, changed);
    await addTimed(group, sessions, group[0].workspace, changed);
  }
  for (const session of changed) saveOutcome(session.file, session.outcome);
}

export function resetCommandEditsCache() {
  outcomes.clear();
  settled.clear();
}
