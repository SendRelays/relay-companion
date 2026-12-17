// Reports that the previous daemon ran out of memory. V8 ends the process on
// the spot, so nothing inside it can say so: the only trace is what V8 wrote to
// daemon.log. Each daemon marks its start there, and the next one reads back to
// that mark.
//
// WHY: one PC's daemon ran out of memory 14 times in an hour on 2026-12-15,
// each about a minute after starting. Its reports showed only updates that
// failed "not ready".
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const diagnostics = createRequire(import.meta.url)("../bootstrap/diagnostics.cjs");
const TAIL_BYTES = 1024 * 1024;
const START = /service starting (\d+\.\d+\.\d+) pid (\d+)/g;

export const startLine = (version, pid = process.pid) => `service starting ${version} pid ${pid}`;

/** The memory crash the last run ended in, or null. */
export function memoryCrashIn(log) {
  const start = [...String(log).matchAll(START)].at(-1);
  if (!start) return null;
  const run = log.slice(start.index);
  const fatal = /FATAL ERROR: ([^\r\n]*heap out of memory)/.exec(run);
  if (!fatal) return null;
  // "[4242:000001F0]    58234 ms: Mark-Compact (reduce) 125.3 (131.1) -> 124.9 (131.3) MB, …"
  const lastGc = [...run.slice(0, fatal.index).matchAll(/^\[\d+:[^\]]*\]\s+(\d+) ms: .*?([\d.]+) \([\d.]+\) -> ([\d.]+) \([\d.]+\) MB/gm)].at(-1);
  return { version: start[1], pid: Number(start[2]), message: fatal[1], upMs: lastGc ? Number(lastGc[1]) : null, heapMB: lastGc ? Number(lastGc[3]) : null };
}

/** Call once at startup, before this daemon logs its own start line. */
export function reportMemoryCrash({ homeDir = os.homedir(), record = (event) => diagnostics.record(event, { homeDir }) } = {}) {
  let handle = null;
  try {
    handle = fs.openSync(path.join(homeDir, ".relay", "daemon.log"), "r");
    const size = fs.fstatSync(handle).size;
    const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
    fs.readSync(handle, buffer, 0, buffer.length, size - buffer.length);
    const crash = memoryCrashIn(buffer.toString("utf8"));
    if (!crash) return null;
    const { version, message, upMs, ...facts } = crash;
    record({ component: "daemon", stage: "services", outcome: "failed", code: "service-out-of-memory", version, elapsedMs: upMs, error: message, evidence: { ...facts, upMs } });
    return crash;
  } catch { return null; } finally { if (handle !== null) { try { fs.closeSync(handle); } catch {} } }
}
