import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acpOwnerFiles, acpSessionOwner } from "./acp-session-owner.js";
import atomicJson from "./atomic-json.cjs";
import { codexHome, claudeDesktopSessionsDir, claudeHome, storeDir } from "./host-paths.js";
import {
  RECENT_ROLLOUT_ACTIVITY_MS,
  THREAD_MAX_AGE_MS,
  listRecentRollouts,
  listRecentRolloutsAsync,
  parseSessionIndex,
  readRolloutActivity,
  readRolloutActivityAsync,
  readRolloutMeta,
  readRolloutMetaAsync,
  resetRolloutSliceCache,
} from "./codex-inject.js";
import { scanCount, scanStep } from "./scan-report.js";
import { fileStep, fileStepAsync, runSteps, runStepsAsync } from "./steps.js";
import { discoverTerminalSessionBindings, discoverTerminalSessionBindingsAsync } from "./terminal-sessions.js";

const MAX_SESSIONS_PER_PROVIDER = 250;
export const OPEN_TURN_STALE_MS = 30 * 60 * 1000;
const CLAUDE_DESKTOP_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000;

function anonymousSessionKeys() {
  const rows = readJson(path.join(storeDir(), "anonymous-sessions.json"));
  return new Set((Array.isArray(rows?.sessions) ? rows.sessions : []).map((row) => `${row.provider}:${row.nativeId}`));
}

/** Keep one-shot chat invocations out of the user-visible AI-session directory. */
export function recordAnonymousSession(provider, nativeId) {
  if (!provider || !nativeId) return;
  const filePath = path.join(storeDir(), "anonymous-sessions.json");
  let current;
  try { current = atomicJson.readJsonForUpdateSync(filePath); } catch { return; } // Unreadable just now: one missing row, not all of them.
  const rows = (Array.isArray(current?.sessions) ? current.sessions : [])
    .filter((row) => `${row.provider}:${row.nativeId}` !== `${provider}:${nativeId}`);
  rows.push({ provider, nativeId, recordedAt: Date.now() });
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ sessions: rows.slice(-1000) }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function* readJsonSteps(filePath) {
  try {
    return JSON.parse(yield ["readFile", filePath, "utf8"]);
  } catch {
    return null;
  }
}

function processIsAlive(pid) {
  const value = Number(pid || 0);
  if (!Number.isInteger(value) || value <= 0) return false;
  try { process.kill(value, 0); return true; }
  catch (error) { return error?.code === "EPERM"; }
}

function basenameProject(cwd) {
  const value = String(cwd || "").replace(/\/+$/, "");
  return value ? path.basename(value) : "";
}

export function claudeProjectKey(cwd) {
  return String(cwd || "").replace(/[^a-zA-Z0-9]/g, "-");
}

// A transcript that is not where its metadata says it is costs a walk of the
// whole projects tree. Remember the answer briefly so one renamed project does
// not re-walk hundreds of transcripts on every directory tick.
const TRANSCRIPT_LOOKUP_TTL_MS = 60_000;
const transcriptLookups = new Map();

function transcriptLookupKey(configDir, sessionId) {
  return `${configDir}\0${sessionId}`;
}

function rememberTranscript(configDir, sessionId, found) {
  transcriptLookups.set(transcriptLookupKey(configDir, sessionId), { at: Date.now(), path: found });
  if (transcriptLookups.size > 5000) transcriptLookups.delete(transcriptLookups.keys().next().value);
  return found;
}

function* fileExists(filePath) {
  try { yield ["access", filePath]; return true; } catch { return false; }
}

// Where a session's transcript is ("" when there is none), or null when only
// a walk of the projects tree can tell.
function* knownTranscript(configDir, cwd, sessionId) {
  const direct = path.join(configDir, "projects", claudeProjectKey(cwd), `${sessionId}.jsonl`);
  if (cwd && (yield* fileExists(direct))) return direct;
  const remembered = transcriptLookups.get(transcriptLookupKey(configDir, sessionId));
  if (remembered && Date.now() - remembered.at < TRANSCRIPT_LOOKUP_TTL_MS && (!remembered.path || (yield* fileExists(remembered.path)))) {
    return remembered.path;
  }
  return null;
}

// Desktop metadata occasionally outlives a project rename. Fall back to an
// exact filename search so a recoverable idle chat never appears offline. One
// walk answers for every session asked about: a walk each is what made a
// sweep with hundreds of missing transcripts slow.
function* searchTranscripts(configDir, sessionIds) {
  const wanted = new Set(sessionIds.map((id) => `${id}.jsonl`));
  const found = new Map();
  if (wanted.size) {
    yield* collectFiles(path.join(configDir, "projects"), (name, filePath) => {
      if (wanted.delete(name)) found.set(name, filePath);
      return false;
    }, { maxDepth: 2, done: () => !wanted.size });
  }
  return new Map(sessionIds.map((id) => [id, rememberTranscript(configDir, id, found.get(`${id}.jsonl`) || "")]));
}

export function claudeTranscriptPath(configDir, cwd, sessionId) {
  return runSteps((function* () {
    return (yield* knownTranscript(configDir, cwd, sessionId)) ?? (yield* searchTranscripts(configDir, [sessionId])).get(sessionId);
  })(), fileStep);
}

/** Test hook: forget every cached scan result held by this module and its readers. */
export function resetSessionDirectoryCaches() {
  transcriptLookups.clear();
  transcriptActivityCache.clear();
  desktopMetadataCache.clear();
  resetRolloutSliceCache();
}

// Event-loop courtesy for the async sweep: after a batch of files, let timers,
// heartbeats, and delivery run before the next batch.
const ASYNC_YIELD_EVERY = 25;
function yieldToLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

export function sessionPlacement() {
  return process.env.RELAY_SESSION_PLACEMENT === "cloud" ? "cloud" : "local";
}

// Asking Windows for its name takes 0.1 to 0.5 ms, and a scan asked once for
// every session: 150 ms of each scan (2026-12-23).
const HOSTNAME_TTL_MS = 60_000;
let hostname = { at: -Infinity, name: "" };
function currentHostname(now = performance.now()) {
  if (now - hostname.at >= HOSTNAME_TTL_MS) hostname = { at: now, name: os.hostname() };
  return hostname.name;
}

export function sessionPlacementId() {
  return String(process.env.RELAY_PLACEMENT_ID || process.env.RELAY_CLOUD_ENVIRONMENT_ID || currentHostname());
}

function* collectFiles(root, accept, { maxDepth = 4, maxFiles = 4000, done = () => false } = {}) {
  const found = [];
  const visit = function* (dir, depth) {
    if (depth > maxDepth || found.length >= maxFiles || done()) return;
    let entries = [];
    try {
      entries = yield ["readdir", dir, { withFileTypes: true }];
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= maxFiles || done()) break;
      const filePath = path.join(dir, entry.name);
      if (entry.isDirectory()) yield* visit(filePath, depth + 1);
      else if (entry.isFile() && accept(entry.name, filePath)) found.push(filePath);
    }
  };
  yield* visit(root, 0);
  return found;
}

function indexRows(homeDir) {
  try {
    return parseSessionIndex(fs.readFileSync(path.join(homeDir, "session_index.jsonl"), "utf8"));
  } catch {
    return new Map();
  }
}

const CODEX_ROLLOUT_LOOKBACK_DAYS = 90;

function codexSessionRow({ rollout, meta, activity, indexed, owners, nowMs }) {
  const recentlyLive = nowMs - Math.max(rollout.mtimeMs, activity.lastEventAt || 0) <= THREAD_MAX_AGE_MS;
  // A live turn keeps writing (token counts, items). An open task_started whose
  // rollout has been silent for longer than any real model turn is a turn that
  // died with its owner (a killed app-server, a crash): idle, not "working now".
  const openTurnFresh = nowMs - Math.max(rollout.mtimeMs, activity.lastEventAt || 0) <= OPEN_TURN_STALE_MS;
  const busy = (activity.busy && recentlyLive && openTurnFresh) || (
    !activity.lifecycleObserved && nowMs - rollout.mtimeMs <= RECENT_ROLLOUT_ACTIVITY_MS
  );
  const lastActiveAt = Math.max(rollout.mtimeMs, indexed?.updatedAtMs || 0, activity.lastEventAt || 0);
  return {
    provider: "codex",
    placement: sessionPlacement(),
    placementId: sessionPlacementId(),
    nativeId: rollout.threadId,
    title: indexed?.threadName || `Codex ${rollout.threadId.slice(0, 8)}`,
    projectName: basenameProject(meta.cwd),
    cwd: meta.cwd,
    state: acpSessionOwner("codex", rollout.threadId, owners)?.state || (busy ? "active" : "idle"),
    lastActiveAt: new Date(lastActiveAt || nowMs).toISOString(),
    lastMessageAt: new Date(activity.lastMessageAt || lastActiveAt || nowMs).toISOString(),
    nativeRef: {
      threadId: rollout.threadId,
      sessionPath: rollout.sessionPath,
      ...(activity.openTurnId ? { openTurnId: activity.openTurnId } : {}),
    },
    capabilities: { send: true, start: true, nativeUi: true },
  };
}

function finishCodexRows(rows) {
  return rows.sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt)).slice(0, MAX_SESSIONS_PER_PROVIDER);
}

export function discoverCodexSessions({ homeDir = codexHome(), nowMs = Date.now() } = {}) {
  const anonymous = anonymousSessionKeys();
  const index = indexRows(homeDir);
  const owners = acpOwnerFiles();
  const rollouts = listRecentRollouts(path.join(homeDir, "sessions"), { nowMs, dayLookback: CODEX_ROLLOUT_LOOKBACK_DAYS });
  const rows = [];
  for (const rollout of rollouts.values()) {
    if (anonymous.has(`codex:${rollout.threadId}`)) continue;
    const meta = readRolloutMeta(rollout.sessionPath, { stat: rollout.stat });
    if (!meta || meta.subagent) continue;
    const activity = readRolloutActivity(rollout.sessionPath, { stat: rollout.stat });
    rows.push(codexSessionRow({ rollout, meta, activity, indexed: index.get(rollout.threadId), owners, nowMs }));
  }
  return finishCodexRows(rows);
}

// The daemon's periodic sweep. Same rows as discoverCodexSessions, but the
// listing and every uncached read go through the thread pool, and the loop is
// yielded between batches so a sweep of thousands of rollouts never stalls
// heartbeats, recovery probes, or Relay delivery.
export async function discoverCodexSessionsAsync({ homeDir = codexHome(), nowMs = Date.now() } = {}) {
  const anonymous = anonymousSessionKeys();
  const index = indexRows(homeDir);
  const owners = acpOwnerFiles();
  const rollouts = await listRecentRolloutsAsync(path.join(homeDir, "sessions"), { nowMs, dayLookback: CODEX_ROLLOUT_LOOKBACK_DAYS });
  scanCount("codexSessions", rollouts.size);
  const rows = [];
  let visited = 0;
  for (const rollout of rollouts.values()) {
    if (++visited % ASYNC_YIELD_EVERY === 0) await yieldToLoop();
    if (anonymous.has(`codex:${rollout.threadId}`)) continue;
    const meta = await readRolloutMetaAsync(rollout.sessionPath, { stat: rollout.stat });
    if (!meta || meta.subagent) continue;
    const activity = await readRolloutActivityAsync(rollout.sessionPath, { stat: rollout.stat });
    rows.push(codexSessionRow({ rollout, meta, activity, indexed: index.get(rollout.threadId), owners, nowMs }));
  }
  return finishCodexRows(rows);
}

// Exported for the task preview's session face: it needs "is this forged
// session live, and through which socket" without the full directory sweep.
export function liveClaudeRegistrations(configDir = process.env.CLAUDE_CONFIG_DIR || claudeHome()) {
  return runSteps(liveClaudeRegistrationSteps(configDir), fileStep);
}

function* liveClaudeRegistrationSteps(configDir) {
  const dir = process.env.RELAY_CLAUDE_SESSION_REGISTRY_DIR || path.join(configDir, "sessions");
  const bySession = new Map();
  let names = [];
  try {
    names = yield ["readdir", dir];
  } catch {
    return bySession;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const row = yield* readJsonSteps(path.join(dir, name));
    if (!row?.sessionId) continue;
    const socketPath = String(row.messagingSocketPath || "");
    // Unix leaves the socket file behind if a provider worker exits abruptly.
    // A pathname is not a live session; the exact registered pid must exist.
    const socketLive = Boolean(socketPath && fs.existsSync(socketPath) && processIsAlive(row.pid || row.cliPid));
    const updatedAt = Number(row.updatedAt || row.startedAt || 0);
    const existing = bySession.get(row.sessionId);
    if (!existing || updatedAt >= existing.updatedAt) bySession.set(row.sessionId, { ...row, socketLive, updatedAt });
  }
  return bySession;
}

export function claudeState(registration) {
  if (!registration?.socketLive) return "offline";
  const status = String(registration.status || "").toLowerCase();
  if (["running", "busy", "working", "active"].includes(status)) return "active";
  if (["waiting", "needs_input", "permission", "approval"].includes(status)) return "needs_input";
  if (["failed", "error"].includes(status)) return "failed";
  return "idle";
}

// Claude Desktop 1.40609.0 keeps its live registry addressable but no longer
// writes `status` or `updatedAt`. The transcript is the authoritative turn
// lifecycle in that build: a user/tool-result or unfinished assistant row is
// active; an assistant end_turn is idle. Ignore metadata rows after the turn.
const UNKNOWN_ACTIVITY = Object.freeze({ state: "unknown", lastEventAt: null, lastMessageAt: null, background: Object.freeze([]) });
const CLAUDE_TAIL_BYTES = 1024 * 1024;

// Work a session leaves running when its turn ends: background commands,
// agents, workflows and monitors. Each launch is a tool result naming the
// task, and each end is a <task-notification> with a status (or a stop the
// agent asked for). A monitor's events carry no status and are not an end; one
// that reaches its own timeout may leave no record at all, so it expires here.
const TASK_NOTIFICATION = /<task-notification>[\s\S]*?<\/task-notification>/g;

function backgroundLaunch(result) {
  if (!result || typeof result !== "object") return null;
  if (result.backgroundTaskId) return { id: String(result.backgroundTaskId) };
  if (result.status === "async_launched") {
    const id = result.agentId || result.taskId;
    return id ? { id: String(id) } : null;
  }
  if (result.taskId && ("persistent" in result || "timeoutMs" in result)) {
    return { id: String(result.taskId), ...(!result.persistent && Number(result.timeoutMs) > 0 ? { timeoutMs: Number(result.timeoutMs) } : {}) };
  }
  return null;
}

function rowText(row) {
  const content = row?.type === "queue-operation" ? row.content : row?.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n");
}

function trackBackgroundWork(running, row) {
  if (row?.type !== "user" && row?.type !== "queue-operation") return;
  const result = row.toolUseResult;
  const launch = backgroundLaunch(result);
  if (launch) {
    const at = Date.parse(row.timestamp || 0);
    if (Number.isFinite(at) && at > 0) running.set(launch.id, { startedAt: at, expiresAt: launch.timeoutMs ? at + launch.timeoutMs : null });
    return;
  }
  // TaskStop answers with the task it stopped.
  if (result?.task_id && /stopped/i.test(String(result.message || ""))) running.delete(String(result.task_id));
  // Only a notification the host wrote ends a task, never a tool result that quotes one.
  if (result !== undefined) return;
  const text = rowText(row);
  if (!text.includes("<task-notification>")) return;
  for (const [notification] of text.matchAll(TASK_NOTIFICATION)) {
    const status = /<status>([^<]*)<\/status>/.exec(notification)?.[1]?.trim().toLowerCase();
    if (!status || status === "running") continue;
    for (const [, id] of notification.matchAll(/<task-id>([^<]+)<\/task-id>/g)) running.delete(id.trim());
  }
}

/**
 * When the newest work this session left running was started, or null. The
 * tasks die with the process, so only one that is alive counts, and only what
 * it launched itself: a resumed transcript still shows the last process's.
 */
function backgroundSince(registration, activity, state, nowMs) {
  if (state !== "idle" || !registration?.socketLive) return null;
  const bornAt = new Date(registration.startedAt || 0).getTime() || 0;
  let newest = 0;
  for (const task of activity.background || []) {
    if (task.startedAt < bornAt || (task.expiresAt && task.expiresAt <= nowMs)) continue;
    newest = Math.max(newest, task.startedAt);
  }
  return newest ? new Date(newest).toISOString() : null;
}

// Rows Claude Code writes as the person's when no turn follows them: Esc or
// Stop, and what a command such as /model printed. Read as a turn, a session
// stopped by hand showed as working until its next reply, and a finished Task
// did not wake it. Of 500 quiet transcripts, 25 ended on the first
// (2026-12-23).
const NO_TURN_FOLLOWS = /^\s*(?:\[Request interrupted by user[^\]]*\]\s*$|<local-command-(?:stdout|stderr)>)/;

function parseClaudeTranscriptTail(buffer, position) {
  const lines = buffer.toString("utf8").split("\n");
  if (position > 0) lines.shift();
  let state = "unknown";
  let lastEventAt = null;
  const running = new Map();
  for (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    trackBackgroundWork(running, row);
    const role = String(row?.message?.role || "");
    if (row?.type === "user" || role === "user") {
      state = NO_TURN_FOLLOWS.test(rowText(row)) ? "idle" : "active";
    } else if (row?.type === "assistant" || role === "assistant") {
      const stopReason = String(row?.message?.stop_reason || "").toLowerCase();
      state = stopReason && stopReason !== "tool_use" ? "idle" : "active";
    } else {
      continue;
    }
    const at = Date.parse(row.timestamp || row.createdAt || 0);
    if (Number.isFinite(at)) lastEventAt = Math.max(lastEventAt || 0, at);
  }
  return { state, lastEventAt, lastMessageAt: lastEventAt, background: [...running.values()] };
}

// Parsed transcript tails keyed by size+mtime, for the same reason the Codex
// rollout slices are: a transcript nobody is writing has the same tail it had
// on the previous tick, and re-reading a megabyte of it every four seconds is
// the cost that froze the daemon.
const TRANSCRIPT_ACTIVITY_CACHE_MAX = 5000;
const transcriptActivityCache = new Map();

function transcriptCacheKey(filePath, tailBytes) {
  return `${tailBytes}:${filePath}`;
}

function cachedTranscriptActivity(key, stamp) {
  const entry = transcriptActivityCache.get(key);
  if (!entry || entry.stamp !== stamp) return undefined;
  transcriptActivityCache.delete(key);
  transcriptActivityCache.set(key, entry);
  return entry.value;
}

function rememberTranscriptActivity(key, stamp, value) {
  transcriptActivityCache.delete(key);
  transcriptActivityCache.set(key, { stamp, value });
  if (transcriptActivityCache.size > TRANSCRIPT_ACTIVITY_CACHE_MAX) {
    transcriptActivityCache.delete(transcriptActivityCache.keys().next().value);
  }
  return value;
}

export function readClaudeTranscriptActivity(transcriptPath, { tailBytes = CLAUDE_TAIL_BYTES } = {}) {
  const filePath = String(transcriptPath || "").trim();
  if (!filePath) return UNKNOWN_ACTIVITY;
  let stat;
  try { stat = fs.statSync(filePath); } catch { return UNKNOWN_ACTIVITY; }
  const key = transcriptCacheKey(filePath, tailBytes);
  const stamp = `${stat.size}:${stat.mtimeMs}`;
  const cached = cachedTranscriptActivity(key, stamp);
  if (cached !== undefined) return cached;
  let handle = null;
  try {
    handle = fs.openSync(filePath, "r");
    const size = fs.fstatSync(handle).size;
    const length = Math.min(size, tailBytes);
    if (!length) return rememberTranscriptActivity(key, stamp, UNKNOWN_ACTIVITY);
    const buffer = Buffer.alloc(length);
    const position = size - length;
    fs.readSync(handle, buffer, 0, length, position);
    return rememberTranscriptActivity(key, stamp, parseClaudeTranscriptTail(buffer, position));
  } catch {
    return UNKNOWN_ACTIVITY;
  } finally {
    if (handle !== null) {
      try { fs.closeSync(handle); } catch {}
    }
  }
}

export async function readClaudeTranscriptActivityAsync(transcriptPath, { tailBytes = CLAUDE_TAIL_BYTES } = {}) {
  const filePath = String(transcriptPath || "").trim();
  if (!filePath) return UNKNOWN_ACTIVITY;
  let stat;
  try { stat = await fs.promises.stat(filePath); } catch { return UNKNOWN_ACTIVITY; }
  const key = transcriptCacheKey(filePath, tailBytes);
  const stamp = `${stat.size}:${stat.mtimeMs}`;
  const cached = cachedTranscriptActivity(key, stamp);
  if (cached !== undefined) return cached;
  let handle = null;
  try {
    handle = await fs.promises.open(filePath, "r");
    const size = (await handle.stat()).size;
    const length = Math.min(size, tailBytes);
    if (!length) return rememberTranscriptActivity(key, stamp, UNKNOWN_ACTIVITY);
    const buffer = Buffer.alloc(length);
    const position = size - length;
    await handle.read(buffer, 0, length, position);
    return rememberTranscriptActivity(key, stamp, parseClaudeTranscriptTail(buffer, position));
  } catch {
    return UNKNOWN_ACTIVITY;
  } finally {
    if (handle) {
      try { await handle.close(); } catch {}
    }
  }
}

// A registered session whose messaging pipe cannot be found may still be
// running: a Claude Desktop scheduled-task run on 2026-12-02 worked for an hour
// and read as offline throughout, so its board never learned its repository.
// Its transcript kept moving, and that is the evidence used here. Its pid is
// not: Windows reuses pids, and a crashed session's registry file outlives it
// (a September registry entry here names a pid that is now svchost). A
// leftover's transcript stops, so it reads offline once this window passes.
export const UNADDRESSABLE_CLAUDE_LIVE_MS = 15 * 60_000;

function liveClaudeState(registration, transcriptActivity, recoverable, nativeId, nowMs = Date.now(), owners = null) {
  const owner = acpSessionOwner("claude", nativeId, owners);
  if (owner) return owner.state;
  const registryState = registration ? claudeState(registration) : recoverable ? "idle" : "offline";
  if (registration && !registration.socketLive) {
    const lastEventAt = Number(transcriptActivity?.lastEventAt || 0);
    const moving = lastEventAt > 0 && nowMs - lastEventAt <= UNADDRESSABLE_CLAUDE_LIVE_MS;
    return moving && ["active", "idle"].includes(transcriptActivity.state) ? transcriptActivity.state : registryState;
  }
  // A transcript can refine a LIVE registry's missing busy flag. It cannot
  // make a dead process active: a crashed turn often ends on a user/tool row.
  if (!registration?.socketLive || registryState !== "idle") return registryState;
  return transcriptActivity.state === "active" ? "active" : registryState;
}

// Claude Desktop's local_*.json metadata carries the session's whole MCP server
// config and prompt snapshot: about 150 KB a file, 54 MB over the 807 sessions
// on one laptop (2026-12-08). Parsed and held for a whole sweep, that is well
// over the daemon's 128 MB heap, which crashed it seconds after every start.
// Keep only the fields the sweep reads, and reuse them while the file is
// unchanged, so a sweep holds a few hundred bytes per session and parses only
// the files that moved.
const DESKTOP_METADATA_CACHE_MAX = 5000;
const desktopMetadataCache = new Map();

function projectDesktopMetadata(row) {
  if (!row || typeof row !== "object") return null;
  return {
    cliSessionId: row.cliSessionId,
    sessionId: row.sessionId,
    title: row.title,
    cwd: row.cwd,
    isArchived: row.isArchived,
    transcriptUnavailable: row.transcriptUnavailable,
    lastActivityAt: row.lastActivityAt,
    lastFocusedAt: row.lastFocusedAt,
    createdAt: row.createdAt,
  };
}

function* readDesktopMetadata(filePath) {
  let stat;
  try { stat = yield ["stat", filePath]; } catch { return null; }
  const stamp = `${stat.size}:${stat.mtimeMs}`;
  scanCount("claudeFiles");
  scanCount("claudeMB", stat.size / 1048576);
  const cached = desktopMetadataCache.get(filePath);
  if (cached?.stamp === stamp) return cached.value;
  const value = projectDesktopMetadata(yield* readJsonSteps(filePath));
  desktopMetadataCache.delete(filePath);
  desktopMetadataCache.set(filePath, { stamp, value });
  if (desktopMetadataCache.size > DESKTOP_METADATA_CACHE_MAX) {
    desktopMetadataCache.delete(desktopMetadataCache.keys().next().value);
  }
  return value;
}

// Everything about a Claude session that can be known without reading its
// transcript, shared by the sync and async sweeps (steps.js). Hundreds of
// metadata files on a slow disk take seconds to read.
function* claudeCandidates({ configDir, desktopDir, nowMs }) {
  const anonymous = anonymousSessionKeys();
  const live = yield* liveClaudeRegistrationSteps(configDir);
  const seen = new Set();
  const candidates = [];
  const metadataFiles = yield* collectFiles(desktopDir, (name) => /^local_.*\.json$/.test(name));
  for (const filePath of metadataFiles) {
    const row = yield* readDesktopMetadata(filePath);
    const nativeId = String(row?.cliSessionId || "").trim();
    if (!nativeId || anonymous.has(`claude:${nativeId}`) || row.isArchived || row.transcriptUnavailable || seen.has(nativeId)) continue;
    const lastActiveAt = Number(row.lastActivityAt || row.lastFocusedAt || row.createdAt || 0);
    if (!lastActiveAt || nowMs - lastActiveAt > CLAUDE_DESKTOP_LOOKBACK_MS) continue;
    const cwd = String(row.cwd || "");
    seen.add(nativeId);
    candidates.push({ kind: "desktop", nativeId, row, filePath, cwd, lastActiveAt, registration: live.get(nativeId) });
  }
  // CLI/background sessions may have no Desktop metadata. The official live
  // registry is authoritative for their address and state.
  for (const [nativeId, registration] of live) {
    if (anonymous.has(`claude:${nativeId}`) || seen.has(nativeId)) continue;
    const cwd = String(registration.cwd || "");
    seen.add(nativeId);
    candidates.push({ kind: "registry", nativeId, registration, cwd });
  }
  const controlled = readJson(path.join(storeDir(), "controlled-sessions.json"));
  for (const saved of Array.isArray(controlled?.sessions) ? controlled.sessions : []) {
    if (saved?.provider !== "claude" || !saved.nativeId || anonymous.has(`claude:${saved.nativeId}`) || seen.has(saved.nativeId)) continue;
    seen.add(saved.nativeId);
    candidates.push({ kind: "controlled", nativeId: saved.nativeId, saved, registration: live.get(saved.nativeId), transcriptPath: String(saved.transcriptPath || "") });
  }
  // Only the most recent are listed, so only theirs are looked for and read:
  // 250 transcripts, not the 1,121 of one laptop (2026-12-23).
  for (const candidate of candidates) candidate.activeAt = new Date(claudeLastActiveAt(candidate, nowMs)).toISOString();
  const listed = candidates.sort((a, b) => Date.parse(b.activeAt) - Date.parse(a.activeAt)).slice(0, MAX_SESSIONS_PER_PROVIDER);
  for (const candidate of listed) {
    if (candidate.kind !== "controlled") candidate.transcriptPath = yield* knownTranscript(configDir, candidate.cwd, candidate.nativeId);
  }
  const unknown = listed.filter((candidate) => candidate.transcriptPath === null);
  const searched = yield* searchTranscripts(configDir, unknown.map((candidate) => candidate.nativeId));
  for (const candidate of unknown) candidate.transcriptPath = searched.get(candidate.nativeId);
  return listed;
}

function claudeLastActiveAt({ kind, lastActiveAt, saved, registration }, nowMs) {
  if (kind === "registry") return registration.updatedAt || registration.startedAt || nowMs;
  return Math.max(kind === "desktop" ? lastActiveAt : Number(saved.lastActiveAt || 0), registration?.updatedAt || 0);
}

function claudeSessionRow(candidate, transcriptActivity, nowMs, owners) {
  const row = claudeSessionBase(candidate, transcriptActivity, nowMs, owners);
  const since = backgroundSince(candidate.registration, transcriptActivity, row.state, nowMs);
  return since ? { ...row, backgroundSince: since } : row;
}

function claudeSessionBase(candidate, transcriptActivity, nowMs, owners) {
  const { nativeId, registration, transcriptPath } = candidate;
  if (candidate.kind === "desktop") {
    const { row, filePath, cwd, lastActiveAt } = candidate;
    const recoverable = Boolean(transcriptPath);
    return {
      provider: "claude",
      placement: sessionPlacement(),
      placementId: sessionPlacementId(),
      nativeId,
      title: String(row.title || `Claude ${nativeId.slice(0, 8)}`),
      projectName: basenameProject(cwd),
      cwd,
      state: liveClaudeState(registration, transcriptActivity, recoverable, nativeId, nowMs, owners),
      lastActiveAt: candidate.activeAt,
      lastMessageAt: new Date(transcriptActivity.lastMessageAt || lastActiveAt).toISOString(),
      nativeRef: {
        sessionId: nativeId,
        desktopSessionId: row.sessionId,
        metadataPath: filePath,
        ...(transcriptPath ? { transcriptPath } : {}),
        ...(registration?.messagingSocketPath ? { messagingSocketPath: registration.messagingSocketPath } : {}),
        ...(registration?.pid || registration?.cliPid ? { pid: registration.pid || registration.cliPid } : {}),
      },
      capabilities: { send: recoverable || Boolean(registration?.socketLive), start: true, nativeUi: true },
    };
  }
  if (candidate.kind === "registry") {
    const { cwd } = candidate;
    return {
      provider: "claude",
      placement: sessionPlacement(),
      placementId: sessionPlacementId(),
      nativeId,
      title: String(registration.name || registration.title || `Claude ${nativeId.slice(0, 8)}`),
      projectName: basenameProject(cwd),
      cwd,
      state: liveClaudeState(registration, transcriptActivity, Boolean(transcriptPath), nativeId, nowMs, owners),
      lastActiveAt: candidate.activeAt,
      lastMessageAt: new Date(transcriptActivity.lastMessageAt || registration.updatedAt || registration.startedAt || nowMs).toISOString(),
      nativeRef: {
        sessionId: nativeId,
        ...(transcriptPath ? { transcriptPath } : {}),
        messagingSocketPath: registration.messagingSocketPath,
        ...(registration.pid || registration.cliPid ? { pid: registration.pid || registration.cliPid } : {}),
      },
      capabilities: { send: Boolean(registration.socketLive), start: true, nativeUi: true },
    };
  }
  const { saved } = candidate;
  const recoverable = Boolean(transcriptPath && fs.existsSync(transcriptPath));
  return {
    provider: "claude",
    placement: saved.placement || sessionPlacement(),
    placementId: saved.placementId || sessionPlacementId(),
    nativeId,
    title: saved.title || `Claude ${String(nativeId).slice(0, 8)}`,
    projectName: basenameProject(saved.cwd),
    cwd: saved.cwd || "",
    state: liveClaudeState(registration, transcriptActivity, recoverable, nativeId, nowMs, owners),
    lastActiveAt: candidate.activeAt,
    lastMessageAt: new Date(transcriptActivity.lastMessageAt || Number(saved.lastActiveAt || 0) || registration?.updatedAt || nowMs).toISOString(),
    nativeRef: {
      sessionId: nativeId,
      ...(transcriptPath ? { transcriptPath } : {}),
      ...(registration?.messagingSocketPath ? { messagingSocketPath: registration.messagingSocketPath } : {}),
      ...(registration?.pid || registration?.cliPid ? { pid: registration.pid || registration.cliPid } : {}),
    },
    capabilities: { send: recoverable || Boolean(registration?.socketLive), start: true, nativeUi: true },
  };
}

export function discoverClaudeSessions({
  configDir = process.env.CLAUDE_CONFIG_DIR || claudeHome(),
  desktopDir = claudeDesktopSessionsDir(),
  nowMs = Date.now(),
} = {}) {
  const rows = [];
  const owners = acpOwnerFiles();
  for (const candidate of runSteps(claudeCandidates({ configDir, desktopDir, nowMs }), fileStep)) {
    rows.push(claudeSessionRow(candidate, readClaudeTranscriptActivity(candidate.transcriptPath), nowMs, owners));
  }
  return rows;
}

export async function discoverClaudeSessionsAsync({
  configDir = process.env.CLAUDE_CONFIG_DIR || claudeHome(),
  desktopDir = claudeDesktopSessionsDir(),
  nowMs = Date.now(),
} = {}) {
  const rows = [];
  let visited = 0;
  const candidates = await scanStep("claudeFiles", () => runStepsAsync(claudeCandidates({ configDir, desktopDir, nowMs }), fileStepAsync));
  scanCount("claudeSessions", candidates.length);
  const owners = acpOwnerFiles();
  for (const candidate of candidates) {
    if (++visited % ASYNC_YIELD_EVERY === 0) await yieldToLoop();
    rows.push(claudeSessionRow(candidate, await readClaudeTranscriptActivityAsync(candidate.transcriptPath), nowMs, owners));
  }
  return rows;
}

export function recordControlledSession(session) {
  const filePath = path.join(storeDir(), "controlled-sessions.json");
  let current;
  try { current = atomicJson.readJsonForUpdateSync(filePath); } catch { return; } // Unreadable just now: one missing row, not all of them.
  const sessions = Array.isArray(current?.sessions) ? current.sessions : [];
  const key = `${session.provider}:${session.placement || sessionPlacement()}:${session.placementId || sessionPlacementId()}:${session.nativeId}`;
  const next = sessions.filter(
    (row) => `${row.provider}:${row.placement}:${row.placementId}:${row.nativeId}` !== key,
  );
  next.push({
    ...session,
    placement: session.placement || sessionPlacement(),
    placementId: session.placementId || sessionPlacementId(),
    lastActiveAt: session.lastActiveAt || Date.now(),
  });
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ sessions: next.slice(-500) }, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

export function enrichTerminalSessions(sessions, terminalBindings = new Map()) {
  return sessions.map((session) => {
    const terminalRef = terminalBindings.get(`${session.provider}:${session.nativeId}`)
      || terminalBindings.get(`pid:${session.nativeRef?.pid || ""}`);
    if (!terminalRef) return session;
    return {
      ...session,
      surface: "terminal",
      terminalRef,
      nativeRef: { ...session.nativeRef, terminalRef },
      capabilities: session.provider === "codex" && !terminalRef.managedRemote
        ? {
            ...session.capabilities,
            send: false,
            unavailableReason: "Restart this Codex task through Relay once so Relay and Terminal can share its supported remote owner.",
          }
        : session.capabilities,
    };
  });
}

export function discoverSessions(options = {}) {
  const terminalBindings = options.terminalBindings || discoverTerminalSessionBindings(options.terminal);
  const sessions = options.provider === "codex"
    ? discoverCodexSessions(options.codex)
    : options.provider === "claude"
      ? discoverClaudeSessions(options.claude)
      : [...discoverCodexSessions(options.codex), ...discoverClaudeSessions(options.claude)];
  return enrichTerminalSessions(sessions, terminalBindings);
}

const knownTerminals = {};

// The daemon's periodic sweep: identical rows to discoverSessions, produced
// without holding the event loop for the duration of the file reads.
export async function discoverSessionsAsync(options = {}) {
  const terminalBindings = options.terminalBindings || await scanStep("terminals", () => discoverTerminalSessionBindingsAsync({ known: knownTerminals, ...options.terminal }));
  const sessions = [
    ...(options.provider === "claude" ? [] : await scanStep("codex", () => discoverCodexSessionsAsync(options.codex))),
    ...(options.provider === "codex" ? [] : await scanStep("claude", () => discoverClaudeSessionsAsync(options.claude))),
  ];
  return enrichTerminalSessions(sessions, terminalBindings);
}

export { discoverTerminalSessionBindings };

export function sessionDirectoryStatePath() {
  return path.join(storeDir(), "session-directory.json");
}

// What was last written, and the file as it stood right after. The sweep comes
// by every few seconds, mostly with the same sessions. Their times move each
// time, but the only reader wants which id belongs to which native session.
let lastCached = null;
const fileMark = (filePath) => {
  try {
    const { ino, size, mtimeNs } = fs.statSync(filePath, { bigint: true });
    return `${filePath}:${ino}:${size}:${mtimeNs}`;
  } catch { return null; }
};

export function cachePublishedSessions(response) {
  const filePath = sessionDirectoryStatePath();
  const bindings = JSON.stringify((response?.sessions || []).map(({ id, nativeId }) => [id, nativeId]));
  const mark = fileMark(filePath);
  if (mark && lastCached?.mark === mark && lastCached.bindings === bindings) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(response, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  lastCached = { mark: fileMark(filePath), bindings };
}
