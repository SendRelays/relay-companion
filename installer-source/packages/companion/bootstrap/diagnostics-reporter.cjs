"use strict";
// First: started as an Electron app instead of Node, re-run as Node and quit.
require("./electron-as-node.cjs");
// Independently scheduled, upload-only capability; never reads a device token.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const d = require("./diagnostics.cjs");
const { atomicFile } = require("./mac-registration-transaction.cjs");
const { acquireCanonicalLock } = require("./recovery-launcher.cjs");
const { logExtract } = require("./diagnostic-evidence.cjs");
// A failure asks for the service logs at most once an hour; staff can always ask.
const FAILURE_LOGS_MIN_INTERVAL_MS = 60 * 60000;
const ORIGINS = ["https://api.sendrelays.com", "https://dev-api.sendrelays.com", "https://staging-api.sendrelays.com"];
function origin(value) { try { const u = new URL(value); return ORIGINS.includes(u.origin) && !u.username && !u.password && u.pathname === "/" && !u.search && !u.hash ? u.origin : null; } catch { return null; } }
const files = homeDir => ({ root: path.join(homeDir, ".relay", "diagnostics"), auth: path.join(homeDir, ".relay", "diagnostics", "authorization.json"),
  lastRun: path.join(homeDir, ".relay", "diagnostics", "last-run.json") });
// What the reporter's runs found, kept for the next report. Until 2026-12 only
// a run that got as far as uploading left a record, so a device whose reports
// stopped (Sven's Mac, 2026-12-04) showed the server only silence. Routine
// waits (cooldown, another upload running) are not outcomes and are not kept.
const ROUTINE = new Set(["cooldown", "busy"]);
function rememberRun(homeDir, status, now) {
  if (ROUTINE.has(status)) return;
  try {
    const { root, lastRun } = files(homeDir), at = new Date(now()).toISOString();
    const previous = d.read(lastRun);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    atomicFile(lastRun, JSON.stringify({ status, at, since: previous?.status === status && typeof previous.since === "string" ? previous.since : at }));
  } catch {}
}
const validExpiry = (value, now) => typeof value === "string" && Number.isFinite(Date.parse(value)) && Date.parse(value) > now && Date.parse(value) <= now + 31 * 86400000;
function saveAuthorization(value, identity, { homeDir = os.homedir(), now = Date.now } = {}) {
  try {
    const current = d.configIdentity(homeDir);
    if (!current || current.scope !== identity.scope || value.deviceId !== current.deviceId || value.userId !== current.userId
      || !/^dgt_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value.token || "") || value.token.length > 2048
      || !origin(identity.origin) || !validExpiry(value.expiresAt, now())) return false;
    atomicFile(files(homeDir).auth, JSON.stringify({ token: value.token, deviceId: value.deviceId, userId: value.userId, expiresAt: value.expiresAt, origin: identity.origin, scope: current.scope }));
    return true;
  } catch { return false; }
}
async function report(options = {}) {
  const result = await reportOnce(options);
  rememberRun(options.homeDir || os.homedir(), result.status, options.now || Date.now);
  return result;
}
async function reportOnce({ homeDir = os.homedir(), now = Date.now, fetchImpl = fetch, immediate = false } = {}) {
  const { root, auth } = files(homeDir), lock = path.join(root, "upload.lock");
  let lease, stateFile, state;
  try {
    // A Quit does not stop reporting: this only uploads, and "quit since 4
    // December" is what the server needs to tell a quit computer from a broken
    // one. The snapshot says who stopped Relay and when (diagnostics.cjs).
    // The person turned diagnostics off (Settings › Send diagnostics; src/relay-settings.cjs).
    if (d.read(path.join(homeDir, ".relay", "settings.json"))?.diagnosticsOff === true) return { status: "turned-off" };
    const identity = d.configIdentity(homeDir), authorization = d.read(auth);
    if (!identity || authorization?.scope !== identity.scope || authorization.deviceId !== identity.deviceId
      || authorization.userId !== identity.userId || !origin(authorization.origin)
      || origin(identity.config.apiUrl || "https://api.sendrelays.com") !== authorization.origin
      || !validExpiry(authorization.expiresAt, now()) || authorization.token?.length > 2048 || !/^dgt_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization.token || "")) return { status: "unauthorized" };
    stateFile = path.join(root, identity.scope, "upload.json"); state = d.read(stateFile);
    // A failure that just happened is reported at once (immediate), not after the cooldown.
    if (!immediate && state?.attemptAt <= now() && now() - state.attemptAt < 5 * 60000) return { status: "cooldown" };
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    // Use the existing process-identity lock protocol on our own file. Never
    // steal a live lease or release a newer uploader's lock after suspension.
    try { lease = acquireCanonicalLock(lock); } catch { return { status: "busy" }; }
    const acceptedIds = Array.isArray(state?.acceptedIds) ? state.acceptedIds.filter(id => /^[a-f0-9-]{36}$/.test(id)).slice(-256) : [];
    atomicFile(stateFile, JSON.stringify({ attemptAt: now(), status: "uploading", acceptedIds, receivedAt: state?.receivedAt || null }));
    // Failed events carry evidence and error text now, so they are larger. Each
    // upload stays under the 128 KB every API version accepts; events that do
    // not fit go up on the next run, oldest first.
    const pending = d.events(homeDir, identity.scope).filter(item => now() - Date.parse(item.value.at) <= d.FAILURE_MAX_AGE_MS && !acceptedIds.includes(item.value.id)).slice(0, 128).map(item => item.value);
    const body = { schema: 1, snapshot: d.snapshot({ homeDir, now }), events: [] };
    let size = Buffer.byteLength(JSON.stringify(body));
    for (const event of pending) {
      const bytes = Buffer.byteLength(JSON.stringify(event)) + 1;
      if (size + bytes > 120000) break;
      body.events.push(event); size += bytes;
    }
    const history = body.events;
    if (size > 131072) throw Error("report-too-large");
    // Recheck account binding after reading the history, before network I/O.
    if (d.configIdentity(homeDir)?.scope !== identity.scope) return { status: "account-changed" };
    const response = await fetchImpl(`${authorization.origin}/v1/devices/diagnostics`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${authorization.token}` }, body: JSON.stringify(body),
    });
    const status = response.ok ? "uploaded" : response.status === 401 ? "authorization-expired" : "upload-rejected";
    // Only one boolean is read from the answer (staff asked for logs); no
    // remote text enters local diagnostic records.
    let logsRequested = false;
    if (response.ok) {
      try { const text = await response.text(); logsRequested = text.length <= 1024 && JSON.parse(text)?.logsRequested === true; } catch {}
    } else await response.body?.cancel?.();
    atomicFile(stateFile, JSON.stringify({ attemptAt: now(), status,
      acceptedIds: response.ok ? [...new Set([...acceptedIds, ...history.map(e => e.id)])].slice(-256) : acceptedIds,
      receivedAt: response.ok ? new Date(now()).toISOString() : state?.receivedAt || null }));
    if (response.status === 401 && d.read(auth)?.token === authorization.token) fs.unlinkSync(auth);
    const logs = response.ok ? await sendLogs({ homeDir, now, fetchImpl, authorization, identity, logsRequested, stateFile }) : null;
    return logs ? { status, logs } : { status };
  } catch (error) {
    try { if (lease && stateFile) atomicFile(stateFile, JSON.stringify({ attemptAt: now(), status: "upload-failed", error: d.errorCode(error),
      acceptedIds: Array.isArray(state?.acceptedIds) ? state.acceptedIds.slice(-256) : [], receivedAt: state?.receivedAt || null })); } catch {}
    return { status: "upload-failed" };
  } finally { try { lease?.release(); } catch {} }
}
/**
 * Send the tails of Relay's own service logs when a serious failure asked for
 * them (diagnostics.cjs requestLogs) or staff did (the upload's answer). Nobody
 * on the device is asked: Shane, 2026-11-30, people will not help diagnose.
 */
async function sendLogs({ homeDir, now, fetchImpl, authorization, identity, logsRequested, stateFile }) {
  const requestFile = d.logRequestFile(homeDir, identity.scope);
  const pending = d.read(requestFile);
  if (!logsRequested && !pending) return null;
  const sentFile = path.join(path.dirname(stateFile), "logs-sent.json");
  const lastSent = d.read(sentFile);
  if (!logsRequested && Number.isFinite(lastSent?.at) && now() - lastSent.at < FAILURE_LOGS_MIN_INTERVAL_MS) return "deferred";
  const appVersion = d.read(path.join(homeDir, ".relay", "runtime", "current.json"))?.version || null;
  const extract = logExtract({ homeDir, now, trigger: logsRequested ? "requested" : "failure",
    reason: logsRequested ? null : pending?.reason || null, attemptId: logsRequested ? null : pending?.attemptId || null,
    appVersion: d.version(appVersion) });
  if (!extract.files.length) { try { fs.unlinkSync(requestFile); } catch {} return "no-logs"; }
  try {
    const response = await fetchImpl(`${authorization.origin}/v1/devices/diagnostics/logs`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${authorization.token}` }, body: JSON.stringify(extract),
    });
    await response.body?.cancel?.();
    if (!response.ok) return "logs-rejected";
    atomicFile(sentFile, JSON.stringify({ at: now(), trigger: extract.trigger }));
    // Clear only the request this extract answered; a newer failure stays queued.
    if (pending && d.read(requestFile)?.at === pending.at) { try { fs.unlinkSync(requestFile); } catch {} }
    return "logs-sent";
  } catch { return "logs-failed"; }
}

module.exports = { report, saveAuthorization, origin, files, sendLogs };
if (require.main === module) {
  // A stalled native/network dependency must not leave an orphan forever.
  const deadline = setTimeout(() => process.exit(0), 45000);
  report({ immediate: process.env.RELAY_DIAGNOSTICS_IMMEDIATE === "1" }).finally(() => { clearTimeout(deadline); process.exit(0); });
}
