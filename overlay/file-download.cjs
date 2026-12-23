"use strict";

// One Relay file downloaded into the Downloads folder by the main process,
// so the reader's file card can say how far it has got (Shane's approved
// canvas, 2026-12-14). The bytes go to "<name>.part" beside the final name;
// every attempt asks only for what is not on disk yet (HTTP Range from the
// part file's size), so a dropped connection costs only the time it was
// down. Attempts that fail in a row are retried by themselves, about two
// minutes in all; any attempt that brings bytes resets the count. A signed
// link that has expired is minted again. Only when the file is whole is it
// renamed to its own name and called done.
//
// The same rules as the website's engine (apps/web/src/lib/share-download.ts),
// written for Node streams and disk. No Electron here, so it runs under test.

const fs = require("node:fs");
const path = require("node:path");

const RETRY_DELAYS_MS = [3000, 15000, 30000, 60000];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
const STALL_MS = 20000;
const REPORT_EVERY_MS = 200;
const SPEED_WINDOW_MS = 3000;

const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
};

class Dropped extends Error {}

function totalFromResponse(res, held, fallback) {
  const range = res.headers.get("content-range");
  const whole = range ? /\/(\d+)\s*$/.exec(range) : null;
  if (whole) return Number(whole[1]);
  const length = Number(res.headers.get("content-length"));
  if (Number.isFinite(length) && length > 0) return res.status === 206 ? held + length : length;
  return fallback;
}

/**
 * @param {{
 *   getUrl: (fresh: boolean) => Promise<string>,
 *   partPath: string,
 *   finalPath: () => string,
 *   expectedBytes: number,
 *   onUpdate: (snapshot: object) => void,
 *   fetchImpl?: typeof fetch,
 *   clock?: typeof realClock,
 * }} options
 */
function startFileDownload(options) {
  const clock = options.clock || realClock;
  const fetchImpl = options.fetchImpl || ((input, init) => fetch(input, init));
  const samples = [];
  let snap = {
    phase: "downloading",
    received: 0,
    total: Math.max(0, Number(options.expectedBytes) || 0),
    bytesPerSecond: null,
    secondsLeft: null,
    attempt: 1,
    maxAttempts: MAX_ATTEMPTS,
    retryInSeconds: null,
    tookSeconds: null,
    path: null,
  };
  let started = clock.now();
  let cancelled = false;
  let controller = null;
  let waitTimer = null;
  let tickTimer = null;
  let wake = null;
  let lastReport = 0;
  let url = "";
  let mintFresh = false;

  const emit = (patch) => {
    snap = { ...snap, ...patch };
    if (!cancelled) options.onUpdate(snap);
  };
  const measure = (at) => {
    samples.push([at, snap.received]);
    while (samples.length > 2 && at - samples[0][0] > SPEED_WINDOW_MS) samples.shift();
    const [t0, r0] = samples[0];
    if (at - t0 < 1000) return { bytesPerSecond: snap.bytesPerSecond, secondsLeft: snap.secondsLeft };
    const bytesPerSecond = ((snap.received - r0) * 1000) / (at - t0);
    const secondsLeft = bytesPerSecond > 0 && snap.total > 0 ? Math.max(0, (snap.total - snap.received) / bytesPerSecond) : null;
    return { bytesPerSecond, secondsLeft };
  };
  const clearTimers = () => {
    if (waitTimer !== null) clock.clearTimeout(waitTimer);
    if (tickTimer !== null) clock.clearTimeout(tickTimer);
    waitTimer = tickTimer = null;
  };
  const pause = (ms) => new Promise((resolve) => {
    const until = clock.now() + ms;
    const done = () => { clearTimers(); wake = null; resolve(); };
    wake = done;
    const tick = () => {
      const left = until - clock.now();
      if (left <= 0) return done();
      emit({ retryInSeconds: Math.ceil(left / 1000) });
      tickTimer = clock.setTimeout(tick, Math.min(1000, left));
    };
    waitTimer = clock.setTimeout(done, ms);
    tick();
  });

  const onDisk = () => {
    try { return fs.statSync(options.partPath).size; } catch { return 0; }
  };

  const attempt = async () => {
    controller = new AbortController();
    let stall = null;
    const arm = () => {
      if (stall !== null) clock.clearTimeout(stall);
      const mine = controller;
      stall = clock.setTimeout(() => mine && mine.abort(), STALL_MS);
    };
    arm();
    let out = null;
    try {
      if (!url || mintFresh) {
        try { url = await options.getUrl(mintFresh); } catch { throw new Dropped(); }
        mintFresh = false;
      }
      const held = onDisk();
      snap = { ...snap, received: held };
      const headers = held > 0 ? { Range: `bytes=${held}-` } : {};
      let res;
      try {
        res = await fetchImpl(url, { headers, signal: controller.signal });
      } catch {
        throw new Dropped();
      }
      if (res.status === 404 || res.status === 410) return "removed";
      // A signed link lasts minutes; a long download outlives it.
      if (res.status === 401 || res.status === 403) { mintFresh = true; throw new Dropped(); }
      if (res.status === 416 && snap.total > 0 && held >= snap.total) return "whole";
      if (!res.ok) throw new Dropped();
      const resumed = held > 0 && res.status === 206;
      if (held > 0 && !resumed) {
        samples.length = 0;
        emit({ received: 0 });
      }
      emit({ total: totalFromResponse(res, resumed ? held : 0, snap.total) });
      fs.mkdirSync(path.dirname(options.partPath), { recursive: true });
      out = fs.createWriteStream(options.partPath, { flags: resumed ? "a" : "w" });
      // A full disk or a blocked Downloads folder arrives as an event. Unheard,
      // it is an uncaught exception that closes Relay; and a write that failed
      // never drains, so every wait below also ends on it.
      const file = out;
      const broken = new Promise((_, reject) => file.once("error", reject));
      broken.catch(() => {});
      const reader = res.body.getReader();
      for (;;) {
        let step;
        try { step = await reader.read(); } catch { throw new Dropped(); }
        if (step.done) break;
        arm();
        const chunk = Buffer.from(step.value);
        if (!out.write(chunk)) await Promise.race([broken, new Promise((resolve) => file.once("drain", resolve))]);
        snap = { ...snap, received: snap.received + chunk.length, attempt: 1 };
        const at = clock.now();
        if (at - lastReport >= REPORT_EVERY_MS) {
          lastReport = at;
          emit(measure(at));
        }
      }
      await Promise.race([broken, new Promise((resolve, reject) => file.end((error) => (error ? reject(error) : resolve())))]);
      out = null;
      if (snap.total > 0 && snap.received < snap.total) throw new Dropped();
      return "whole";
    } finally {
      if (stall !== null) clock.clearTimeout(stall);
      if (out && !out.destroyed) await new Promise((resolve) => { out.once("close", resolve); out.end(resolve); });
      controller = null;
    }
  };

  const run = async () => {
    emit({ phase: "downloading", retryInSeconds: null });
    for (;;) {
      if (cancelled) return;
      try {
        const outcome = await attempt();
        if (cancelled) return;
        if (outcome === "removed") return emit({ phase: "removed" });
        const finalPath = options.finalPath();
        fs.renameSync(options.partPath, finalPath);
        return emit({
          phase: "done",
          received: snap.total || snap.received,
          total: snap.total || snap.received,
          bytesPerSecond: null,
          secondsLeft: 0,
          retryInSeconds: null,
          tookSeconds: Math.max(1, Math.round((clock.now() - started) / 1000)),
          path: finalPath,
        });
      } catch (error) {
        if (cancelled) return;
        if (!(error instanceof Dropped)) throw error;
        if (snap.attempt >= MAX_ATTEMPTS) return emit({ phase: "failed", bytesPerSecond: null, secondsLeft: null, retryInSeconds: null });
        const next = snap.attempt + 1;
        samples.length = 0;
        emit({ phase: "retrying", attempt: next, bytesPerSecond: null, secondsLeft: null });
        await pause(RETRY_DELAYS_MS[next - 2] || RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]);
        if (cancelled) return;
        emit({ phase: "downloading", retryInSeconds: null });
      }
    }
  };
  const go = () => {
    run().catch((error) => emit({ phase: "failed", error: (error && error.message) || "download failed" }));
  };
  go();

  return {
    snapshot: () => snap,
    cancel: () => {
      cancelled = true;
      clearTimers();
      if (controller) controller.abort();
      // A cancelled download leaves nothing half-made in Downloads.
      setTimeout(() => { try { fs.rmSync(options.partPath, { force: true }); } catch {} }, 50);
    },
    retryNow: () => { if (wake) wake(); },
    resume: () => {
      if (cancelled || snap.phase !== "failed") return;
      started = clock.now();
      emit({ attempt: 1 });
      go();
    },
  };
}

module.exports = { startFileDownload, MAX_ATTEMPTS, RETRY_DELAYS_MS, STALL_MS };
