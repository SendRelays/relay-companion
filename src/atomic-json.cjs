// Atomic JSON persistence shared by the ESM companion and the CommonJS pill.
//
// Windows can transiently reject an otherwise valid rename while Defender,
// indexing, or another reader still has the destination open. The temp file is
// already complete at that point, so retrying the same atomic replacement is
// safe. Keep the retry window bounded: a real permissions or filesystem error
// must still reach the caller instead of wedging an always-on process.

"use strict";

const fs = require("node:fs");
const path = require("node:path");

const TRANSIENT_RENAME_CODES = new Set(["EACCES", "EBUSY", "EEXIST", "EPERM"]);
const DEFAULT_RETRY_DELAYS_MS = Object.freeze([10, 25, 50, 100, 200]);

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      // Last-resort fallback for runtimes without Atomics.wait on this thread.
    }
  }
}

function atomicWriteFileSync(
  targetPath,
  contents,
  {
    fsImpl = fs,
    mode = 0o600,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    sleep = sleepSync,
  } = {},
) {
  fsImpl.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  const nonce = Math.random().toString(16).slice(2);
  const tmp = `${targetPath}.${process.pid}.${Date.now()}.${nonce}.tmp`;
  let committed = false;
  try {
    fsImpl.writeFileSync(tmp, contents, { mode });
    for (let attempt = 0; ; attempt += 1) {
      try {
        fsImpl.renameSync(tmp, targetPath);
        committed = true;
        return targetPath;
      } catch (error) {
        const retryable = TRANSIENT_RENAME_CODES.has(String(error?.code || ""));
        if (!retryable || attempt >= retryDelaysMs.length) throw error;
        sleep(Math.max(0, Number(retryDelaysMs[attempt]) || 0));
      }
    }
  } finally {
    if (!committed) {
      try {
        fsImpl.rmSync(tmp, { force: true });
      } catch {}
    }
  }
}

function atomicWriteJsonSync(targetPath, value, options = {}) {
  const space = Object.hasOwn(options, "space") ? options.space : 2;
  return atomicWriteFileSync(targetPath, `${JSON.stringify(value, null, space)}\n`, options);
}

/**
 * A JSON file that is about to be written back. Missing (or not JSON) is
 * `null`: there is nothing to keep. But a file that is there and cannot be
 * opened just now, as when antivirus holds it, throws after a few tries: read
 * as empty, it would be written back as empty, and lose everything in it.
 */
function readJsonForUpdateSync(targetPath, { io = fs, sleep = sleepSync } = {}) {
  let text;
  for (let attempt = 1; ; attempt += 1) {
    try { text = io.readFileSync(targetPath, "utf8"); break; } catch (error) {
      if (error?.code === "ENOENT") return null;
      if (attempt >= 5) throw error;
      sleep(20 * attempt);
    }
  }
  try { return JSON.parse(text); } catch { return null; }
}

module.exports = {
  readJsonForUpdateSync,
  DEFAULT_RETRY_DELAYS_MS,
  TRANSIENT_RENAME_CODES,
  atomicWriteFileSync,
  atomicWriteJsonSync,
};
