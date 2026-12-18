"use strict";
// Two things about Relay's own window that nothing else could answer:
//
// WHY IT WAS SLOW. Every minute the recovery check asks the window whether it
// is alive, and restarts it when it stays silent. On 2026-12-18 that restarted
// Relay on Dino's PC and left nothing saying what the window had been doing.
// The same question is timed here, so a late answer leaves an event with the
// facts that separate a window busy with its own work (it burned CPU) from a
// computer too busy to run it (it did not).
//
// WHETHER IT MAY COME BACK. A window that is gone while Relay still runs is
// started again, a few times at most: one that keeps dying is left for the
// recovery check, which can do more than start it.
const fs = require("node:fs"), path = require("node:path");

const LATE_MS = 10_000; // what the recovery check waits (recovery-readiness.cjs)
const STILL_LATE_MS = 60_000; // say so while it lasts: it may be stopped before it answers
const REOPEN_LIMIT = 3;
const REOPEN_WINDOW_MS = 15 * 60_000;

/**
 * Time one question to the window. `ask` returns its answer as a promise;
 * questions asked while one is open share that answer instead of piling up on
 * a window that is already behind.
 */
function createWindowWatch({ record, sample = () => ({}), now = () => performance.now(),
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout, lateMs = LATE_MS, stillLateMs = STILL_LATE_MS } = {}) {
  let open = null;
  let ignoreBefore = -Infinity;
  const read = () => { try { return sample() || {}; } catch { return {}; } };
  const report = (entry, stillFrozen) => {
    // The computer slept during the question: the wait says nothing about the window.
    if (entry.askedAt < ignoreBefore) return;
    const elapsedMs = Math.round(now() - entry.askedAt);
    const after = read();
    const spent = {};
    for (const key of ["windowCpuMs", "mainCpuMs", "graphicsCpuMs"]) {
      if (Number.isFinite(after[key]) && Number.isFinite(entry.before[key])) spent[key] = Math.max(0, Math.round(after[key] - entry.before[key]));
    }
    try {
      record({ component: "pill", stage: "event-loop", outcome: "failed", code: "event-loop-blocked", elapsedMs,
        evidence: { ...after, windowCpuMs: null, mainCpuMs: null, graphicsCpuMs: null, ...spent, stillFrozen } });
    } catch {}
  };
  return {
    ask(question) {
      if (open) return open.answer;
      const entry = { askedAt: now(), before: read() };
      const timer = setTimeoutImpl(() => report(entry, true), stillLateMs);
      timer?.unref?.();
      const close = () => {
        clearTimeoutImpl(timer);
        if (open === entry) open = null;
        if (now() - entry.askedAt >= lateMs) report(entry, false);
      };
      entry.answer = Promise.resolve().then(question).finally(close);
      open = entry;
      return entry.answer;
    },
    // Called when the computer wakes, and when the window is replaced.
    reset() { ignoreBefore = now(); open = null; },
  };
}

/** Whether a lost window may be started again now; counts it when it may. */
function claimReopen(file, { now = Date.now(), limit = REOPEN_LIMIT, windowMs = REOPEN_WINDOW_MS } = {}) {
  let recent = [];
  try {
    const at = JSON.parse(fs.readFileSync(file, "utf8")).at;
    if (Array.isArray(at)) recent = at.filter((value) => Number.isFinite(value) && value <= now && now - value < windowMs);
  } catch {}
  if (recent.length >= limit) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ at: [...recent, now] }));
  } catch { return false; } // what cannot be counted cannot be limited
  return true;
}

module.exports = { createWindowWatch, claimReopen, LATE_MS, STILL_LATE_MS, REOPEN_LIMIT, REOPEN_WINDOW_MS };
