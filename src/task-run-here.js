import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { configDir } from "./config.js";
import atomicJson from "./atomic-json.cjs";
import { savedInstructionsBlock, savedTaskInstructions } from "./task-instructions.js";

const { atomicWriteJsonSync } = atomicJson;

// Execute on this computer, for Claude: the Task runs in the background, the
// same way a Task sent from the phone does (Shane, 2026-12-18). Claude's app
// holds a message another program pushes into a conversation nobody has typed
// in ("this session's permission mode is unknown"), so a Task pushed there
// waited unseen until the person typed.
//
// The pill and the background service are separate processes. The pill asks
// (the folder and the person's instructions are in the Task's execution
// record, native-task-execute.js) and leaves a request file; the service takes
// it, runs the Task (task-run-headless.js) and follows it to its end
// (task-run-background.js), so a run outlives the pill and a restart picks it
// up. Whoever deletes the request first owns it: the service to start it, or
// the pill to give up on a service that is not answering.
//
// When a Claude run ends, its conversation has to be moved into Claude's app:
// an app that is already open never notices a new one. The only way in is a
// link that also shows that conversation, so the service only notes it here
// and the pill opens it once nobody is using the computer (Continue on the
// Task opens it at once). A closed Claude app lists it when it next starts.

/** A request older than this was left behind by a Relay that went away. */
export const REQUEST_MAX_AGE_MS = 60_000;
export const REQUEST_POLL_MS = 1000;
/** An agent that has not stopped by itself after this long is closed. */
const STOP_FORCE_MS = 10_000;
/** Nobody has touched the computer for this long: showing Claude interrupts no one. */
export const HANDOFF_IDLE_SECONDS = 180;
export const HANDOFF_MAX_AGE_MS = 24 * 60 * 60_000;

const requestsDir = () => path.join(configDir(), "task-run-requests");
const handoffsDir = () => path.join(configDir(), "claude-handoffs");
const fileKey = (id) => createHash("sha256").update(String(id)).digest("hex");
const requestFile = (taskId, kind) => path.join(requestsDir(), `${fileKey(taskId)}.${kind}.json`);
const handoffFile = (nativeId) => path.join(handoffsDir(), `${fileKey(nativeId)}.json`);

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  atomicWriteJsonSync(file, value, { mode: 0o600 });
}
function readAll(dir) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((name) => name.endsWith(".json")); } catch { return []; }
  return names.flatMap((name) => {
    const file = path.join(dir, name);
    try { return [{ file, value: JSON.parse(fs.readFileSync(file, "utf8")) }]; } catch { return []; }
  });
}
// Not forced: a file that is already gone was taken by the other process.
function take(file) {
  try { fs.rmSync(file); return true; } catch { return false; }
}

export function requestRunHere(taskId) {
  write(requestFile(taskId, "run"), { taskId, kind: "run", at: Date.now() });
}
/** True when the service had not taken the request, so nothing will run. */
export function withdrawRunHere(taskId) {
  return take(requestFile(taskId, "run"));
}
export function requestStopHere(taskId) {
  write(requestFile(taskId, "stop"), { taskId, kind: "stop", at: Date.now() });
}

export function queueClaudeHandoff({ nativeId, url }) {
  write(handoffFile(nativeId), { nativeId, url, at: Date.now() });
}
export function clearClaudeHandoff(nativeId) {
  if (nativeId) take(handoffFile(nativeId));
}
/** The next finished conversation to show in Claude's app, taken off the list; null while someone is at the computer. */
export function takeClaudeHandoff({ idleSeconds, now = Date.now } = {}) {
  if (!(idleSeconds >= HANDOFF_IDLE_SECONDS)) return null;
  for (const { file, value } of readAll(handoffsDir()).sort((a, b) => (a.value.at || 0) - (b.value.at || 0))) {
    if (!take(file)) continue;
    if (now() - Number(value.at) <= HANDOFF_MAX_AGE_MS && /^claude:\/\/resume\?session=[\w-]+$/.test(String(value.url))) return value;
  }
  return null;
}

// --- The background service ---------------------------------------------------

async function loadRunner() {
  const [execute, launch, headless, background, auth, acp] = await Promise.all([
    import("./native-task-execute.js"),
    import("./native-task-launch.js"),
    import("./task-run-headless.js"),
    import("./task-run-background.js"),
    import("./provider-auth.js"),
    import("./acp-session.js"),
  ]);
  return {
    execute, background, acpWorker: acp.acpWorker,
    startHeadlessTaskRun: headless.startHeadlessTaskRun,
    executionEnabled: launch.executionEnabled,
    claudeWorkspaceTrusted: launch.claudeWorkspaceTrusted,
    signedOut: (provider) => auth.providerSignedOut(provider),
  };
}

// Asked again while a slow start is still going: the first one is the run.
const startingHere = new Set();
async function startHere(args) {
  if (startingHere.has(args.taskId)) return;
  startingHere.add(args.taskId);
  try { await startOnce(args); } finally { startingHere.delete(args.taskId); }
}

async function startOnce({ client, config, taskId, log, deps, onRun }) {
  const { execute, background } = deps;
  const record = execute.executionRecord(config, taskId);
  if (record?.phase !== "background_requested") return;
  const note = (patch) => execute.noteBackgroundRun(config, taskId, patch);
  const provider = record.session.provider, cwd = record.session.cwd;
  const allowed = () => deps.executionEnabled(config);
  try {
    if (!allowed()) throw new Error("Device execution is off on this computer.");
    if (provider === "claude" && !deps.claudeWorkspaceTrusted(cwd)) throw new Error("Claude Code has not trusted this folder yet. Open it in Claude Code once, then press Execute again.");
    if (await deps.signedOut(provider).catch(() => false)) throw new Error(background.signedOutHere(provider));
    const start = (run, prompt) => deps.startHeadlessTaskRun({
      client, taskId, operationId: run.operationId || run.nativeId, provider: run.provider, cwd: run.cwd, packet: { title: run.title },
      sessionId: run.nativeId, prompt, allowed, log, reserve: false,
    });
    // It ran in the background before: carry on in that same conversation,
    // which the server holds as the Task's owner, never a second one.
    const prior = background.readBackgroundRun(taskId);
    // Unless it ended before anything was written there: then it starts from
    // the beginning, and the server is told which conversation has it now.
    const restart = Boolean(prior?.nativeId) && !background.hasConversation(prior) && !background.liveBackgroundRun(prior.nativeId);
    if (prior?.nativeId && !restart) {
      if (prior.state === "running" && background.liveBackgroundRun(prior.nativeId)) {
        note({ phase: "background", session: { ...record.session, ...execute.nativeSessionOf(prior) } });
        return;
      }
      // They may have changed since it last ran, so it is told again.
      const saved = await savedTaskInstructions(client, taskId);
      onRun(background.continueBackgroundRun({
        client, config, run: { ...prior, origin: "here" }, start, log,
        prompt: background.CONTINUE_FROM_HERE_PROMPT + savedInstructionsBlock(saved) + execute.ownerInstructionsBlock(record.instructions),
      }).catch((error) => {
        background.writeBackgroundRun({ ...(background.readBackgroundRun(taskId) || prior), state: "failed" });
        note({ phase: "background_failed", note: String(error?.message || error) });
      }));
      return;
    }
    const fetched = await client.fetchRelay(taskId);
    const packet = fetched?.packet || fetched?.relay || fetched || {};
    const saved = await savedTaskInstructions(client, taskId);
    const operationId = `here:${record.messageId}`;
    const started = await deps.startHeadlessTaskRun({
      client, taskId, operationId, provider, cwd, packet,
      prompt: execute.backgroundExecutionPrompt(packet, taskId, { cwd }, record.instructions, { saved }), allowed, log, reserve: !restart,
    });
    const run = background.writeBackgroundRun({
      taskId, provider, cwd, title: String(packet?.title || record.title || "Relay Task").slice(0, 200), nativeId: started.nativeId,
      operationId, attempts: restart ? (Number(prior.attempts) || 1) + 1 : 1, state: "running", origin: "here", startedAt: new Date().toISOString(),
    });
    if (restart) {
      await client.taskStarted(taskId, { source: "relay_mcp_human_requested", sourceProvider: provider, sourceNativeId: run.nativeId, idempotencyKey: `remote-background-resume:${run.nativeId}:${run.attempts}` })
        .catch((error) => log(`Task ${taskId}: could not mark it working again (${error?.message || error})`));
    }
    note({
      phase: "background", session: { ...record.session, ...execute.nativeSessionOf(run) },
      startedAt: started.reserved?.startedAt, taskClaim: started.reserved?.taskClaim, taskRunOwner: started.reserved?.taskRunOwner,
    });
    onRun(background.followBackgroundRun({ client, config, run, done: started.done, start, log }));
  } catch (error) {
    log(`Task ${taskId} did not start in the background: ${error?.message || error}`);
    note({ phase: "background_failed", note: String(error?.message || error) });
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A run between two tries, or being picked up after a restart, has nothing to
// cancel yet: the stop is recorded, and looked at again until it has.
async function stopHere({ taskId, log, deps }) {
  const { background } = deps;
  for (let tries = 0; tries < 60; tries++) {
    const run = background.readBackgroundRun(taskId);
    if (run?.state !== "running") return;
    if (!run.stopRequested) background.writeBackgroundRun({ ...run, stopRequested: true });
    const worker = deps.acpWorker(run.nativeId);
    if (worker && !worker.settled) {
      log(`Task ${taskId}: stopping its background run`);
      try { worker.client.cancel(run.nativeId); } catch {}
      await sleep(STOP_FORCE_MS);
      if (!worker.settled) await Promise.resolve(worker.client.stop()).catch(() => {});
      return;
    }
    await sleep(1000);
  }
}

/** One look at what the pill asked for. Cheap when there is nothing: one missing or empty folder. */
export async function runRequestsHere({ makeClient, config, log = () => {}, load = loadRunner, now = Date.now, onRun = () => {} }) {
  const requests = readAll(requestsDir());
  if (!requests.length) return;
  const deps = await load();
  await Promise.all(requests.map(async ({ file, value }) => {
    if (!take(file) || !value?.taskId) return;
    if (value.kind === "stop") return stopHere({ taskId: value.taskId, log, deps });
    if (now() - Number(value.at) > REQUEST_MAX_AGE_MS) {
      deps.execute.noteBackgroundRun(config(), value.taskId, { phase: "background_failed", note: deps.execute.SERVICE_NOT_ANSWERING });
      return;
    }
    await startHere({ client: makeClient(), config: config(), taskId: value.taskId, log, deps, onRun });
  }));
}

export function startRunsHere({ makeClient, config, log = () => {}, setIntervalImpl = setInterval } = {}) {
  let failing = false;
  const timer = setIntervalImpl(() => {
    // Not held back by a run that is still starting: another Task, or a Stop, can come meanwhile.
    runRequestsHere({ makeClient, config, log }).then(() => { failing = false; }, (error) => {
      if (!failing) log(`Tasks asked for on this computer: ${error?.message || error}`);
      failing = true;
    });
  }, REQUEST_POLL_MS);
  timer?.unref?.();
  return timer;
}
