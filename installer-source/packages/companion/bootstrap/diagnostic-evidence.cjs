"use strict";
// What a failed step saw, made safe to send: its structured evidence, the error
// text, the machine's state, Relay's own processes and, after a serious
// failure, the tails of Relay's own service logs.
//
// Shane, 2026-11-30: every fleet failure since September was diagnosed from
// logs on a developer's own machine, because devices sent only an error code.
// Names, emails and Relay ids may go: the server already holds them.
// Credentials never leave the device (the same patterns the API applies again,
// packages/shared/src/diagnostics.ts), and neither does the content of the
// person's AI sessions or files: only Relay's own service logs are read.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const PATTERNS = require("./diagnostic-scrub-patterns.cjs").map(([source, flags, replacement]) => [new RegExp(source, flags), replacement]);

// NULs are dropped too: Postgres cannot store one, so a single NUL made the
// server refuse every later report from that device (2026-12-08). Dropping them
// here also cleans events already on disk, which are scrubbed on every read.
function scrub(value) {
  let text = String(value ?? "").replaceAll("\u0000", "");
  for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement);
  return text;
}

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
function leaf(value, maxString) {
  if (value === null || typeof value === "boolean") return { ok: true, value };
  if (typeof value === "number") return Number.isFinite(value) ? { ok: true, value } : { ok: false };
  if (typeof value === "string") return { ok: true, value: scrub(value).slice(0, maxString) };
  return { ok: false };
}
function flat(value) {
  const single = leaf(value, 400);
  if (single.ok) return single;
  if (Array.isArray(value)) return { ok: true, value: value.slice(0, 40).map(item => leaf(item, 200)).filter(item => item.ok).map(item => item.value) };
  return { ok: false };
}
/** Named facts, one nested level deep. Anything else is dropped, never stringified. */
function evidence(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out = {};
  for (const [key, raw] of Object.entries(value).slice(0, 60)) {
    if (!KEY.test(key)) continue;
    const simple = flat(raw);
    if (simple.ok) { out[key] = simple.value; continue; }
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const nested = {};
      for (const [innerKey, innerRaw] of Object.entries(raw).slice(0, 40)) {
        const inner = flat(innerRaw);
        if (KEY.test(innerKey) && inner.ok) nested[innerKey] = inner.value;
      }
      out[key] = nested;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** The text of what went wrong: an Error's message and any detail it carries, or a free-text reason. */
function errorText(value) {
  if (value === null || value === undefined || value === "") return undefined;
  let text;
  if (value instanceof Error || (typeof value === "object" && typeof value.message === "string")) {
    text = [value.message, value.workerDetail, value.stderr, value.detail].filter(part => typeof part === "string" && part).join(" | ");
  } else if (typeof value === "string") {
    // A bare code says nothing the code field does not; keep only real text.
    text = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){0,7}$/.test(value) ? "" : value;
  } else {
    try { text = JSON.stringify(value); } catch { text = String(value); }
  }
  const scrubbed = scrub(text).trim();
  return scrubbed ? scrubbed.slice(0, 4000) : undefined;
}

function machine({ homeDir = os.homedir() } = {}) {
  const mb = bytes => Number.isFinite(bytes) ? Math.round(bytes / 1048576) : null;
  let freeDiskMB = null;
  try { const stat = fs.statfsSync(homeDir); freeDiskMB = mb(Number(stat.bavail) * Number(stat.bsize)); } catch {}
  let load1 = null;
  try { const [one] = os.loadavg(); load1 = process.platform === "win32" ? null : Math.round(one * 100) / 100; } catch {}
  return {
    freeMemoryMB: mb(os.freemem()), totalMemoryMB: mb(os.totalmem()), load1,
    cpus: (() => { try { return os.cpus().length; } catch { return null; } })(),
    uptimeSeconds: Math.round(os.uptime()), processUptimeSeconds: Math.round(process.uptime()),
    freeDiskMB, onBattery: null,
  };
}

const ROLES = [
  ["daemon", /(?:^|[\\/])relay\.js(?:"|'|\s).*\bdaemon\b/i],
  ["pill", /[\\/]overlay[\\/]main\.cjs(?:"|'|\s|$)/i],
  ["mcp-broker", /[\\/]mcp-broker-entry\.js(?:"|'|\s|$)/i],
  ["recovery", /[\\/]recovery[\\/](?:launch|runner|recovery-runner)[^\\/]*\.c?js/i],
  ["reporter", /diagnostics-reporter\.cjs/i],
  ["updater", /\bupdate-worker\b|canonical-update|update-entry/i],
];
/** Relay's own processes from command lines (other programs never appear: the query filters to relay-companion). */
function relayProcesses(lines, { packageRoot = null } = {}) {
  const normalize = value => String(value || "").toLowerCase().replaceAll("\\", "/");
  const target = packageRoot ? normalize(packageRoot) : null;
  return (Array.isArray(lines) ? lines : []).filter(line => /node_modules[\\/]relay-companion[\\/]/i.test(line)).slice(0, 40).map(line => ({
    role: (ROLES.find(([, pattern]) => pattern.test(line)) || ["other"])[0],
    version: /releases[\\/](\d+\.\d+\.\d+)-/i.exec(line)?.[1] || null,
    pid: null,
    target: target ? normalize(line).includes(target) : null,
  }));
}

// Relay's own service logs, newest bytes of each. Nothing else on the computer.
const LOG_FILES = [
  ["update", [".relay", "update.log"]],
  ["recovery", [".relay", "recovery", "recovery.log"]],
  ["daemon", [".relay", "daemon.log"]],
  ["pill", [".relay", "pill.log"]],
  ["mcp-broker", [".relay", "mcp-broker.log"]],
];
const PER_FILE_BYTES = 96 * 1024;
function tail(file, maxBytes) {
  const handle = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(handle).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(handle, buffer, 0, length, size - length);
    let text = buffer.toString("utf8");
    // Start on a whole line.
    if (size > length) text = text.slice(text.indexOf("\n") + 1);
    return { bytes: size, truncated: size > length, text };
  } finally { fs.closeSync(handle); }
}
function logExtract({ homeDir = os.homedir(), trigger = "failure", reason = null, attemptId = null, appVersion = null, now = Date.now } = {}) {
  const files = [];
  for (const [name, parts] of LOG_FILES) {
    try {
      const file = path.join(homeDir, ...parts);
      if (fs.lstatSync(file).isSymbolicLink()) continue;
      const { bytes, truncated, text } = tail(file, PER_FILE_BYTES);
      files.push({ name, bytes, truncated, text: scrub(text).slice(-PER_FILE_BYTES) });
    } catch {}
  }
  return { schema: 1, trigger, reason, attemptId, appVersion, capturedAt: new Date(now()).toISOString(), files };
}

module.exports = { scrub, evidence, errorText, machine, relayProcesses, logExtract, LOG_FILES };
