"use strict";

// The daemon's own updater and the scheduled recovery runner both install
// releases through the same canonical transaction. When both discover a release
// in the same minute, one of them owns the lock and the other loses it. Losing
// the lock says nothing about the release: the other owner is installing it
// right now. On 2026-09-21 the runner read that loss as a broken release,
// quarantined a version that was booting healthily, and rolled the person back.
//
// This module answers one question without importing the application tree:
// is a canonical runtime transaction currently owned by a live process?
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { processAlive, nativeProcessIdentity, liveLockParticipants, write } = require("./recovery-launcher.cjs");

// An admitted update request older than this is debris from a worker that died
// without writing its terminal state; the lock engine reclaims after owner death.
const REQUEST_IN_FLIGHT_MAX_MS = 45 * 60_000;
// The exit code a recovery worker uses when the lock belongs to a live owner.
// EX_TEMPFAIL: try again later; nothing about the release was judged.
const WORKER_EXIT_TRANSACTION_IN_PROGRESS = 75;

function read(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } }

function liveOwner(owner, { alive = processAlive, identity = nativeProcessIdentity } = {}) {
  const pid = Number(owner?.pid);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (!alive(pid)) return false;
  const expected = typeof owner.processIdentity === "string" ? owner.processIdentity : "";
  if (!expected) return true;
  const actual = identity(pid);
  return !actual || actual === expected;
}

// Returns the live transaction, or null when no live process owns one.
// The lock owner is authoritative; an admitted update request adds the version
// being installed, which the lock file does not carry.
function inFlightTransaction({ homeDir, now = Date.now(), alive = processAlive, identity = nativeProcessIdentity } = {}) {
  const root = path.join(homeDir, ".relay", "runtime");
  const owner = read(path.join(root, "transaction.lock", "owner.json"));
  let request = null;
  let names = [];
  try { names = fs.readdirSync(path.join(root, "update-requests")); } catch {}
  for (const name of names) {
    if (!/^[0-9a-f-]{36}\.json$/i.test(name)) continue;
    const value = read(path.join(root, "update-requests", name));
    if (value?.state !== "admitted") continue;
    const admittedAt = Number(value.admittedAt);
    if (!Number.isFinite(admittedAt) || admittedAt > now || now - admittedAt > REQUEST_IN_FLIGHT_MAX_MS) continue;
    const pid = Number(value.workerPid) || Number(value.lockOwner?.pid);
    if (!liveOwner({ pid, processIdentity: value.lockOwner?.processIdentity }, { alive, identity })) continue;
    request = { source: "request", pid, requestId: value.requestId || null, version: value.version || null, admittedAt };
    break;
  }
  if (request) return request;
  if (owner && (liveOwner(owner, { alive, identity }) || liveLockParticipants(path.join(root, "transaction.lock"), owner.nonce, { isProcessAlive: alive, processIdentity: identity }))) {
    return { source: "lock", pid: Number(owner.pid), requestId: owner.requestId || null, version: null, admittedAt: Number(owner.createdAt) || null };
  }
  return null;
}

// ---- Who is downloading a release right now, and is that download moving? ----
//
// The daemon's updater and the recovery runner can discover one release in the
// same minute. On 2026-12-15 both downloaded and installed it on one PC, and
// Relay restarted twice. The first one in records itself beside the partial
// file (relay-setup.cjs, prepareResumableArtifact) and keeps that record
// moving as bytes arrive; the second one reads it and does one of three things:
//   moving  - step back and look again at its next check;
//   stuck   - stop the frozen process and continue from the bytes it left;
//   unknown - neither can be shown: keep away from it and use a separate copy.
// A holder that died is simply no holder: the next one continues its bytes.
const DOWNLOAD_IN_PROGRESS = "RELAY_DOWNLOAD_IN_PROGRESS";
// A working download reports at every chunk and every retry. The longest silent
// stretch it can have is about two minutes (30 s to connect, 60 s without a
// byte, 30 s before the next try), so four minutes of silence is not a slow
// network.
const DOWNLOAD_STALL_MS = 4 * 60_000;
// The clock alone cannot say "stuck": a computer that slept for an hour shows
// an hour of silence the moment it wakes. So a silent holder is then watched
// for longer than that same two minutes, counted in polls rather than clock
// time, and one sign of life clears it.
const DOWNLOAD_WATCH_POLL_MS = 5_000;
const DOWNLOAD_WATCH_POLLS = 27;
// Unpacking reports nothing, and records from before progress was recorded
// cannot. Both are trusted for longer than any installer is allowed to run
// (25 minutes), never for ever.
const DOWNLOAD_SILENT_TRUST_MS = 30 * 60_000;

// Who a process is, asked with patience. Windows answers through PowerShell,
// and on a PC at full load with its memory used up PowerShell took 15 seconds
// just to start (2026-12-16), so the usual 5-second limit says "unknown" on
// exactly the computers where downloads freeze. Used twice per download, never
// in a loop: when a holder records itself, and before it is stopped.
const patientIdentity = pid => nativeProcessIdentity(pid, { run: (command, args, options) => spawnSync(command, args, { ...options, timeout: 45_000 }) });

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const within = (since, limit, at) => Number.isFinite(since) && Math.abs(at - since) < limit;
const sameHolder = (a, b) => Boolean(a && b) && a.pid === b.pid && a.nonce === b.nonce && a.at === b.at;

function judgeDownload(holder, { now = Date.now, alive = processAlive, identity = nativeProcessIdentity } = {}) {
  if (!liveOwner(holder, { alive, identity })) return "free";
  const at = now();
  if (holder.phase === "downloading" && Number.isFinite(holder.activityAt)) return within(holder.activityAt, DOWNLOAD_STALL_MS, at) ? "moving" : "silent";
  return within(Number.isFinite(holder.activityAt) ? holder.activityAt : holder.at, DOWNLOAD_SILENT_TRUST_MS, at) ? "moving" : "unknown";
}

// Returns free, moving, stuck or unknown. Waits only for a silent holder.
async function watchDownload(lockFile, { holder = read(lockFile), now = Date.now, sleep = pause, alive = processAlive, identity = nativeProcessIdentity,
  pollMs = DOWNLOAD_WATCH_POLL_MS, polls = DOWNLOAD_WATCH_POLLS } = {}) {
  const verdict = judgeDownload(holder, { now, alive, identity });
  if (verdict !== "silent") return verdict;
  for (let poll = 0; poll < polls; poll += 1) {
    await sleep(pollMs);
    const latest = read(lockFile);
    // An unreadable record is being replaced this instant: that is life too.
    if (!latest && fs.existsSync(lockFile)) return "moving";
    if (!sameHolder(latest, holder) || !alive(holder.pid)) return "free";
    if (latest.activityAt !== holder.activityAt || latest.phase !== holder.phase) return "moving";
  }
  return "stuck";
}

// Stop a holder that watchDownload called stuck. Only the exact process that
// wrote the record is ever stopped: a number that now belongs to another
// program, or a process whose birth cannot be read, is left alone.
async function stopStuckDownload(holder, { homeDir, now = Date.now, sleep = pause, alive = processAlive, identity = patientIdentity,
  kill = pid => process.kill(pid, "SIGKILL") } = {}) {
  if (!Number.isInteger(holder?.pid) || holder.pid <= 0 || holder.pid === process.pid || !holder.processIdentity) return false;
  if (identity(holder.pid) !== holder.processIdentity) return false;
  // Leave the reason where that process's own supervisor looks, before it sees
  // the exit. Without it the launcher would shelve a good recovery engine for
  // an hour, and the daemon would count a failure against a good release.
  const message = "download stalled; another Relay process stopped it and is continuing from the same bytes";
  try {
    if (holder.role === "recovery" && holder.runId) {
      const file = path.join(homeDir, ".relay", "recovery", "status.json"), report = read(file);
      if (report?.runId === holder.runId && report.status === "downloading") write(file, { ...report, ok: false, status: "failed", checkedAt: now(), lastError: message });
    }
    if (holder.role === "updater" && /^[0-9a-f-]{36}$/i.test(holder.requestId || "")) {
      const file = path.join(homeDir, ".relay", "runtime", "update-requests", `${holder.requestId}.json`), request = read(file);
      if (request?.requestId === holder.requestId && request.state === "admitted") write(file, { ...request, state: "failed", completedAt: now(),
        result: { ok: false, phase: "install", reason: "download-stalled", detail: message } });
    }
  } catch {}
  try { kill(holder.pid); } catch (error) { if (error?.code !== "ESRCH") return false; }
  for (let poll = 0; poll < 40; poll += 1) {
    if (!alive(holder.pid)) return true;
    await sleep(250);
  }
  return false;
}

// The process that owns the install transaction is frozen inside its download:
// stop it, so that neither updates nor repairs wait out its 25-minute deadline.
// Says true only once that process is gone.
async function stopStuckInstaller({ homeDir, pid, log = () => {}, ...options } = {}) {
  const directory = path.join(homeDir, ".relay", "runtime", "downloads");
  let names = [];
  try { names = fs.readdirSync(directory); } catch {}
  for (const name of names) {
    if (!name.endsWith(".partial.lock")) continue;
    const lockFile = path.join(directory, name), holder = read(lockFile);
    if (holder?.pid !== pid || judgeDownload(holder, options) !== "silent") continue;
    log(`the installer (pid ${pid}) has shown no download progress since ${new Date(holder.activityAt).toISOString()}; watching it`);
    const verdict = await watchDownload(lockFile, { ...options, holder });
    if (verdict !== "stuck") { log(`that download is ${verdict === "free" ? "no longer held" : "moving again"}`); return false; }
    const stopped = await stopStuckDownload(holder, { ...options, homeDir });
    log(stopped ? `stopped the stuck installer (pid ${pid})` : `the stuck installer (pid ${pid}) could not be stopped safely`);
    return stopped;
  }
  return false;
}

function workerLostLock(error) {
  return /recovery-worker-exit-75$/.test(String(error?.message || error || ""));
}

module.exports = { patientIdentity, judgeDownload, watchDownload, stopStuckDownload, stopStuckInstaller, DOWNLOAD_IN_PROGRESS, DOWNLOAD_STALL_MS, DOWNLOAD_SILENT_TRUST_MS, DOWNLOAD_WATCH_POLLS, inFlightTransaction, liveOwner, workerLostLock, REQUEST_IN_FLIGHT_MAX_MS, WORKER_EXIT_TRANSACTION_IN_PROGRESS };
