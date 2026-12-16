import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import runtimeHealth from "../bootstrap/runtime-health.cjs";
import diagnostics from "../bootstrap/diagnostics.cjs";
import sleepClock from "../bootstrap/sleep-clock.cjs";
import nodeContract from "../bootstrap/node-contract.cjs";

// Why a collection failed, in the closed diagnostics vocabulary: which step
// (process-query, report) and what happened, so the fleet can tell a slow
// process listing from a crashed report process or a sleeping computer.
function tagged(error, stage, code) {
  const value = error instanceof Error ? error : new Error(String(error));
  if (!value.diagnosticStage) Object.assign(value, { diagnosticStage: stage, diagnosticCode: code });
  return value;
}

// Run one helper to its end and return what it printed. It never keeps a
// short-lived caller alive, and it dies with the caller, with `signal` and at
// `timeoutMs`. The promise settles only once the helper is gone, so the
// in-flight slot is held until then.
function runHelper({ command, args, env, input = "" }, signal, { timeoutMs = 0, describe }) {
  let timedOut = false;
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, {
      encoding: "utf8", windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...(env ? { env } : {}),
    }, (error, output, errorOutput) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      process.removeListener("exit", cancel);
      if (signal.aborted) reject(signal.reason);
      else if (error) {
        // Keep why it failed: the helper's own error text, its exit code.
        error.stderr = runtimeHealth.processText(errorOutput).trim().slice(0, 1500);
        error.diagnosticEvidence = { exitCode: Number.isInteger(error.code) ? error.code : null, killed: error.killed === true,
          signal: error.signal || null, timedOut, stdoutBytes: Buffer.byteLength(String(output || "")) };
        reject(describe(error, timedOut));
      }
      else resolve(output);
    });
    const cancel = () => child.kill();
    // execFile's built-in timeout keeps short-lived CLI callers alive. Own an
    // unreferenced deadline instead, and kill the child on ordinary parent exit.
    const timeout = timeoutMs ? setTimeout(() => { timedOut = true; cancel(); }, timeoutMs) : undefined;
    timeout?.unref();
    signal.addEventListener("abort", cancel, { once: true });
    process.once("exit", cancel);
    // A helper that exits without reading its input closes the pipe early; its
    // exit says what happened, so the broken pipe itself is not an error here.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
    child.unref();
    child.stdin?.unref?.();
    child.stdout?.unref?.();
    child.stderr?.unref?.();
  });
}

// The Node that runs the report. A service outlives an upgrade of the Node it
// was started with (Homebrew deletes the old version's folder); the path it was
// started by then leads to the new one.
export function reportNode({ execPath = process.execPath, argv0 = process.argv0, exists = fs.existsSync } = {}) {
  return !exists(execPath) && path.isAbsolute(argv0 || "") && exists(argv0) ? argv0 : execPath;
}

// The parent owns both subprocesses so neither outlives it. Neither process
// enumeration nor metadata hashing runs synchronously on the request thread.
// The live recovery collectors keep their existing API.
//
// The report runs in a process of its own, not a worker thread: Node 24 keeps
// roughly 10 KB of native memory for every worker thread it ever ended, even an
// empty one, so a service that started one per report grew for as long as it
// ran (2026-12-16). The operating system takes back all of a process.
export async function collectFleetTelemetryInBackground(context, signal, {
  query = runtimeHealth.runtimeProcessQuery(process.platform),
  reportScript = fileURLToPath(new URL("./fleet-telemetry-process.js", import.meta.url)),
} = {}) {
  signal.throwIfAborted();
  const processOutput = await runHelper(query, signal, {
    timeoutMs: 15_000,
    describe: (error, timedOut) => tagged(error, "process-query", timedOut ? "timeout" : "service-process-query-failed"),
  });
  signal.throwIfAborted();
  const output = await runHelper({
    command: reportNode(),
    args: ["--max-old-space-size=64", "--max-semi-space-size=8", reportScript],
    // Relay's app is Electron, which runs a script as plain Node only with this.
    env: { ...nodeContract.nodeEnvironment(process.env), ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
    input: JSON.stringify({ ...context, processOutput }),
  }, signal, {
    describe: (error) => tagged(error, "report", error.code === "ENOENT" ? "service-node-missing"
      : /heap out of memory/i.test(error.stderr) ? "worker-out-of-memory" : "worker-crashed"),
  });
  let report;
  try { report = JSON.parse(output); } catch {}
  if (typeof report?.header !== "string") throw tagged(new Error("telemetry-report-failed"), "report", "collection-failed");
  return report;
}

// How old a report may get before the next one is collected. Each collection
// starts two short processes, and the fleet only needs minutes: its views accept
// a report up to 15 minutes old. A changed account, server or runtime still
// collects at once (see `context.key`).
export const FLEET_REPORT_SAMPLE_MS = 2 * 60_000;

/** Request-time access never waits for collection. Time is sample age, not receipt age. */
export function createFleetTelemetryCache({
  collect = collectFleetTelemetryInBackground,
  context,
  now = Date.now,
  maxAgeMs = FLEET_REPORT_SAMPLE_MS,
  timeoutMs = 25_000,
  retryMs = 30_000,
  slept = () => sleepClock.sleptMs(),
} = {}) {
  let cached = null;
  let pending = null;
  let retryAt = 0;
  let generation = 0;
  let currentKey;
  function reset() {
    generation++;
    cached = null;
    retryAt = 0;
    currentKey = undefined;
    // A new account, server or runtime: the collection in flight is stale.
    // That is a cancellation, not a failure of this computer.
    pending?.controller.abort(tagged(new Error("collection-cancelled"), "health", "collection-cancelled"));
  }
  function sample(scope, freshMs = maxAgeMs) {
    try {
      const snapshot = context(scope);
      const timestamp = now();
      if (snapshot.key !== currentKey) {
        reset();
        currentKey = snapshot.key;
      }
      if (cached && timestamp >= cached.at && timestamp - cached.at < Math.max(freshMs, maxAgeMs)) return cached;
      cached = null;
      if (pending || (timestamp < retryAt && retryAt - timestamp <= retryMs)) return null;
      const controller = new AbortController();
      const run = { controller, generation, at: timestamp, slept: slept() };
      pending = run;
      const timer = setTimeout(() => controller.abort(tagged(new Error("deadline"), "health", "timeout")), timeoutMs);
      timer.unref?.();
      // collect's production implementation starts async execFile immediately.
      // The rejection handler also covers synchronous setup failures.
      void Promise.resolve().then(() => collect(snapshot, controller.signal)).then(result => {
        if (controller.signal.aborted || run.generation !== generation) return;
        const age = now() - run.at;
        const header = typeof result === "string" ? result : result?.header;
        const full = typeof result === "string" ? "" : String(result?.full || "");
        if (age >= 0 && age < maxAgeMs && context(scope).key === snapshot.key
            && typeof header === "string" && header.length <= 4096 && (header.length > 0 || full)) cached = { header, full, at: run.at };
      }).catch((error) => {
        // A computer that slept mid-check did not fail; say so instead.
        const sleptThrough = sleepClock.sleptBetween(run.slept, slept());
        const cancelled = error?.diagnosticCode === "collection-cancelled";
        if (snapshot.homeDir) diagnostics.record({
          component: "collector",
          stage: error?.diagnosticStage || "health",
          outcome: cancelled ? "skipped" : sleptThrough ? "deferred" : "failed",
          code: sleptThrough && !cancelled ? "interrupted-by-sleep" : error?.diagnosticCode || "collection-failed",
          elapsedMs: now() - run.at,
          // The text behind the code: a process query's exit code and stderr, a timeout.
          ...(cancelled ? {} : { error, evidence: error?.diagnosticEvidence }),
        }, { homeDir: snapshot.homeDir });
        // Diagnostic failures cannot fail the API request or escape as an
        // unhandled rejection. Retry at most once per cooldown.
      }).finally(() => {
        clearTimeout(timer);
        if (pending === run) pending = null;
        if (run.generation === generation && !cached) retryAt = now() + retryMs;
      });
    } catch {
      reset();
    }
    return null;
  }
  return {
    reset,
    /** The compact report for a request header, or "" while none is fresh. */
    header(scope = "") { return sample(scope)?.header || ""; },
    /**
     * The whole report as JSON with its sample time, or null while none is fresh.
     * A body upload may accept an older sample than a request header, so a slow
     * collection (a loaded Windows machine) is not restarted before it is used.
     */
    full(scope = "", { freshMs = maxAgeMs } = {}) { const value = sample(scope, freshMs); return value?.full ? { report: value.full, at: value.at } : null; },
  };
}
