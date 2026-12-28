import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { configDir } from "./config.js";
import { claudeHome } from "./host-paths.js";
import atomicJson from "./atomic-json.cjs";
import { acpWorker } from "./acp-session.js";
import { nativeSessionOf, noteBackgroundRun } from "./native-task-execute.js";
import { clearClaudeHandoff, queueClaudeHandoff } from "./task-run-here.js";

const { atomicWriteJsonSync } = atomicJson;

// A Task running in the background on this computer (task-run-headless.js),
// sent from the phone or, for Claude, run here with Execute
// (task-run-here.js; its run says origin "here"), followed until it ends. The person who owns this
// computer hears how it ended, privately, in a Relay to themselves: never the
// Task's sender, who cannot fix anything here. The sender sees only what the
// Task itself shows (Started, then Done when the agent finishes it).
//
// - Finished with the Task done: nothing to say; the result went to the sender.
// - Ended without finishing it (the agent stopped to ask, or gave up): the
//   Task is marked stopped, so the phone can run it again, and the person is
//   told what the agent said last.
// - Cut off (Relay or the computer restarted, the agent process died): the
//   same conversation is picked up again, up to MAX_ATTEMPTS runs in all; a
//   restart picks up every run that was still going (resumeBackgroundTaskRuns).
//   After that, or for a failure that a retry cannot fix, the person is told.
//
// A Claude conversation is put on the list to be shown in Claude's app once its
// run is over (task-run-here.js), and a Task with an execution record here
// (Execute) has its card told how the run ended.
//
// Each run is recorded on disk so a restart finds it, and so running the Task
// again from the phone continues the same conversation, which the server holds
// as the Task's owner, instead of starting a second one.

export const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 10_000;

export const CONTINUE_AFTER_RESTART_PROMPT = "Relay on this computer stopped while you were working on this Task (it or the computer restarted, or your process ended), which cut off your last turn. Carry on with the Task from where you left off: first check what you had already done, so nothing is done twice. Nobody is at this computer, as before.";
export const CONTINUE_FROM_PHONE_PROMPT = "The person asked from their phone for you to carry on with this Task. Nobody is at this computer, as before: carry on from where you left off, check what you had already done first, and if you are still blocked, say exactly what you need and stop.";
export const CONTINUE_FROM_HERE_PROMPT = "The person pressed Execute again for you to carry on with this Task. You are still running in the background: carry on from where you left off, check what you had already done first, and if you are still blocked, say exactly what you need and stop.";
function afterRestartPrompt(run) {
  return run.origin === "here" ? CONTINUE_AFTER_RESTART_PROMPT.replace("Nobody is at this computer, as before.", "You are still running in the background, as before.") : CONTINUE_AFTER_RESTART_PROMPT;
}
/** Why Execute here could not run the Task: the command-line login is separate from the app's. */
export function signedOutHere(provider) {
  const app = appLabel(provider);
  return `${app}'s command line is signed out on this computer, so nothing ran. Sign in from You › Your AIs under ${app}, then press Execute again.`;
}

function runsDir() {
  return path.join(configDir(), "task-runs");
}
function runPath(taskId) {
  return path.join(runsDir(), `${createHash("sha256").update(String(taskId)).digest("hex")}.json`);
}
export function readBackgroundRun(taskId) {
  try { return JSON.parse(fs.readFileSync(runPath(taskId), "utf8")); } catch { return null; }
}
// The person can continue a Task while recovery waits for the network. The
// conversation stays the same, but the new attempt owns the record now.
function sameAttempt(run, current) {
  return current?.nativeId === run.nativeId && current?.attempts === run.attempts && current?.state === run.state;
}
export function writeBackgroundRun(run) {
  fs.mkdirSync(runsDir(), { recursive: true, mode: 0o700 });
  const next = { ...run, updatedAt: new Date().toISOString() };
  atomicWriteJsonSync(runPath(run.taskId), next, { mode: 0o600 });
  return next;
}
export function removeBackgroundRun(taskId) {
  try { fs.rmSync(runPath(taskId), { force: true }); } catch {}
}
export function listBackgroundRuns() {
  let names = [];
  try { names = fs.readdirSync(runsDir()).filter((name) => name.endsWith(".json")); } catch { return []; }
  return names.flatMap((name) => {
    try { return [JSON.parse(fs.readFileSync(path.join(runsDir(), name), "utf8"))]; } catch { return []; }
  });
}

/** True while this process is still running that conversation. */
export function liveBackgroundRun(nativeId) {
  const worker = acpWorker(nativeId);
  return Boolean(worker && !worker.settled);
}

export function appLabel(provider) {
  return provider === "codex" ? "Codex" : "Claude Code";
}
function computerName(config) {
  return String(config?.deviceName || "").trim() || os.hostname() || "your computer";
}
function folderName(cwd) {
  return String(cwd || "").split(/[\\/]/).filter(Boolean).pop() || "its folder";
}
function gist(text, max = 400) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** Failures another try cannot fix: the person has to do something on the computer. */
export function needsThePerson(error) {
  // A sign-in that ran out is fixed by the person, not by running it again.
  return /needs permission|working in Claude|was turned off|not trusted|has not trusted|another conversation|started somewhere else|authenticat|sign in again|log in again|login/i.test(String(error?.message || error || ""));
}

/** The agent could not sign in: the app's command-line login ran out or was signed out. */
export function signedOutError(error) {
  return /authenticat|sign in again|log in again|not logged in|oauth/i.test(String(error?.message || error || ""));
}

/** What the server says about the Task: "open", "working", "stopped", "done" or "closed"; null when it cannot say. */
export async function taskRunState(client, taskId) {
  try { return await client.taskRunState(taskId); } catch { return null; }
}
const finished = (state) => state?.state === "done" || state?.state === "closed";

/** The server answered and said no: asking again gets the same answer. Anything else is a connection that may come back. */
const refused = (error) => Number(error?.status) >= 400 && Number(error?.status) < 500 && ![401, 408, 425, 429].includes(Number(error.status));

const MAX_STATE_DELAY_MS = 5 * 60_000;
const STATE_TRIES = 300; // about a day
/**
 * The same, waiting for the server while it cannot be reached. "Could not ask"
 * is not "still open": it had the person told that a finished Task stopped
 * early, and an agent told to carry on with one.
 */
async function knownTaskState(client, taskId, { sleep, log = () => {}, giveUp = () => false }) {
  let delay = RETRY_DELAY_MS;
  for (let tries = 1; ; tries += 1) {
    try { return await client.taskRunState(taskId); } catch (error) {
      if (refused(error) || tries >= STATE_TRIES || giveUp()) return null;
      if (tries === 1) log(`background Task run ${taskId}: waiting to ask Relay about the Task (${error?.message || error})`);
    }
    await sleep(delay);
    delay = Math.min(delay * 2, MAX_STATE_DELAY_MS);
  }
}

/** A Relay to the person themselves: only they see it. Never throws; answers false when it may still get through later. */
export async function tellThePerson(client, { key, title, forHuman, forAgent }, log = () => {}) {
  // Every send needs an idempotency key: without one the server refuses it
  // (invalid_request) and the person never hears how the run ended. The same
  // key on a retry or a restart sends the message once.
  const id = `task-run:${key}`.slice(0, 200);
  try {
    await client.sendRelay({
      recipient: { self: true },
      kind: "message",
      title,
      forHuman,
      forAgent,
      idempotencyKey: id,
      source: { host: "relay-companion", clientMessageId: id },
    });
    return true;
  } catch (error) {
    log(`background Task run: could not tell the person (${error?.message || error})`);
    return refused(error);
  }
}

async function markStopped(client, run, log) {
  try {
    await client.taskStopped(run.taskId, { idempotencyKey: `remote-background-stop:${run.nativeId}:${run.attempts}` });
    return true;
  } catch (error) {
    log(`background Task run ${run.taskId}: could not mark it stopped (${error?.message || error})`);
    return refused(error);
  }
}

// How a run ended, kept in its record until Relay has it. A run often ends
// because the network went, and then the Task read "In progress" for good and
// the person heard nothing.
const REPORT_RETRY_MS = 30_000;
let reportsDueAt = 0; // a record left by the last process is looked for once
async function report(client, run, message, log) {
  const saved = writeBackgroundRun({ ...run, report: { message: message || null } });
  await sendReport(client, saved, log);
  return sameAttempt(saved, readBackgroundRun(run.taskId));
}
async function sendReport(client, run, log) {
  // Both carry the same key every time, so what did arrive is not repeated.
  const marked = await markStopped(client, run, log);
  const current = readBackgroundRun(run.taskId);
  if (!current) reportsDueAt = Math.min(reportsDueAt, Date.now() + REPORT_RETRY_MS);
  if (!current?.report || !sameAttempt(run, current)) return;
  const sent = marked && (!run.report.message || (await tellThePerson(client, run.report.message, log)));
  if (sent) {
    const now = readBackgroundRun(run.taskId);
    if (now?.report && sameAttempt(run, now)) writeBackgroundRun({ ...now, report: undefined });
  } else reportsDueAt = Math.min(reportsDueAt, Date.now() + REPORT_RETRY_MS);
  return sent;
}

let sendingReports = false;
/** Called with every pass of the background service: send the reports that did not get through. */
export async function sendBackgroundRunReports({ client, log = () => {}, now = Date.now, runs = listBackgroundRuns }) {
  if (sendingReports || now() < reportsDueAt) return;
  sendingReports = true;
  reportsDueAt = Infinity;
  try {
    for (const run of runs()) {
      if (!run?.report || run.state === "running" || !run.taskId || !run.nativeId) continue;
      let state;
      try { state = await client.taskRunState(run.taskId); } catch (error) {
        if (!refused(error)) { reportsDueAt = now() + REPORT_RETRY_MS; return; }
      }
      const current = readBackgroundRun(run.taskId);
      if (!current) reportsDueAt = Math.min(reportsDueAt, now() + REPORT_RETRY_MS);
      if (!current?.report || !sameAttempt(run, current)) continue;
      // Finished since, by hand or by another agent: there is nothing to report.
      if (finished(state)) { removeBackgroundRun(run.taskId); continue; }
      await sendReport(client, run, log);
    }
  } finally { sendingReports = false; }
}

/** False when a Claude run ended before anything was written: there is nothing to open or to carry on. */
export function hasConversation(run) {
  if (run.provider !== "claude") return true;
  return fs.existsSync(path.join(claudeHome(), "projects", String(run.cwd).replace(/[^a-zA-Z0-9]/g, "-"), `${run.nativeId}.jsonl`));
}

// The run is over: a Claude conversation goes to Claude's app, and the Task's card says how it ended.
function runIsOver({ config, run, outcome, reason = "", log }) {
  if (!hasConversation(run) && outcome !== "finished") {
    // Execute asks for the folder again and starts from the beginning.
    noteBackgroundRun(config, run.taskId, { phase: "background_failed", session: { provider: run.provider, cwd: run.cwd },
      note: outcome === "stopped" ? "You stopped it before it began" : reason || "It ended before it began" });
    return outcome;
  }
  try {
    if (run.provider === "claude") queueClaudeHandoff(nativeSessionOf(run));
  } catch (error) { log(`background Task run ${run.taskId}: could not list its conversation for Claude's app (${error?.message || error})`); }
  noteBackgroundRun(config, run.taskId, outcome === "failed" ? { phase: "background_failed", note: reason } : { phase: "background_done", outcome, note: "" });
  return outcome;
}

/**
 * Follow one background run until it ends, then do what its end calls for.
 * `start` continues the recorded conversation: (run, prompt) => Promise<{ done }>.
 */
export function followBackgroundRun({ client, config, run, done, start, log = () => {}, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const where = `${appLabel(run.provider)} on ${computerName(config)} (the ${folderName(run.cwd)} folder)`;
  const title = String(run.title || "a Task");
  const here = run.origin === "here";
  const over = (outcome, reason) => runIsOver({ config, run, outcome, reason, log });
  const stopAsked = () => readBackgroundRun(run.taskId)?.stopRequested === true;
  // The person pressed Stop on the Task: they know, so nobody is told.
  const stopped = async () => {
    const current = await report(client, { ...run, state: "ended", stopRequested: undefined }, null, log);
    return current ? over("stopped") : "superseded";
  };
  const ended = async (result) => {
    const state = await knownTaskState(client, run.taskId, { sleep, log, giveUp: stopAsked });
    if (!sameAttempt(run, readBackgroundRun(run.taskId))) return "superseded";
    if (finished(state)) { removeBackgroundRun(run.taskId); return over("finished"); }
    if (stopAsked()) return stopped();
    // The agent ended its turn with the Task still open: it is waiting on the
    // person, or gave up. Its conversation is in the app now.
    const said = gist(result?.text);
    const current = await report(client, { ...run, state: "ended" }, {
      key: `${run.nativeId}:ended:${run.attempts}`,
      title: "Task stopped before it was done",
      forHuman: `The agent working on "${title}" stopped before finishing it.${said ? ` What it said last: "${said}"` : ""} Its conversation is in ${where}, where you can carry on with it${here ? "" : ", or run the Task again from your phone to have it continue"}.`,
      forAgent: `Background Task run ended without completing the Task.\n\nTask: ${run.taskId} ("${title}")\nApp: ${run.provider}\nConversation: ${run.nativeId}\nFolder: ${folderName(run.cwd)}\nRuns so far: ${run.attempts}\nStop reason: ${result?.stopReason || "unknown"}\n\nThe agent's last message:\n${String(result?.text || "(none)")}`,
    }, log);
    return current ? over("ended") : "superseded";
  };
  const failed = async (error) => {
    if (!sameAttempt(run, readBackgroundRun(run.taskId))) return "superseded";
    const reason = String(error?.message || error || "it stopped unexpectedly");
    if (stopAsked()) return stopped();
    if (!needsThePerson(error) && (Number(run.attempts) || 1) < MAX_ATTEMPTS) {
      // Cut off. If this process is going away (a restart), the retry never
      // happens and the run is still recorded as running: the next start
      // picks it up instead.
      await sleep(RETRY_DELAY_MS);
      // Without a connection the agent would only be cut off again.
      const state = await knownTaskState(client, run.taskId, { sleep, log, giveUp: stopAsked });
      if (!sameAttempt(run, readBackgroundRun(run.taskId))) return "superseded";
      if (finished(state)) { removeBackgroundRun(run.taskId); return over("finished"); }
      if (stopAsked()) return stopped();
      log(`background Task run ${run.taskId} was cut off (${reason}); continuing it`);
      try {
        return await continueBackgroundRun({ client, config, run, start, prompt: afterRestartPrompt(run), log, sleep });
      } catch (retryError) {
        // That try counts: a start that keeps failing ends at MAX_ATTEMPTS.
        return followBackgroundRun({ client, config, run: { ...run, attempts: (Number(run.attempts) || 1) + 1 }, done: Promise.reject(retryError), start, log, sleep });
      }
    }
    const app = appLabel(run.provider);
    const signIn = signedOutError(error)
      ? ` ${app} is signed out on ${computerName(config)}: sign in there (in Relay, open You › Your AIs and choose Sign in under ${app}, or ${run.provider === "codex" ? "run codex login in a terminal" : "run claude in a terminal and type /login"}), then ${here ? "press Execute on the Task again" : "run the Task again from your phone"}.`
      : ` What it had done so far is in ${where}. ${here ? "Press Execute on the Task again" : "Run the Task again from your phone"} to have it carry on.`;
    const current = await report(client, { ...run, state: "failed", error: reason }, {
      key: `${run.nativeId}:failed:${run.attempts}`,
      title: "Task could not finish running",
      forHuman: `"${title}" stopped running before it was done: ${reason.replace(/\.?$/, ".")}${signIn}`,
      forAgent: `Background Task run failed.\n\nTask: ${run.taskId} ("${title}")\nApp: ${run.provider}\nConversation: ${run.nativeId}\nFolder: ${folderName(run.cwd)}\nRuns: ${run.attempts} of at most ${MAX_ATTEMPTS}\nError: ${reason}`,
    }, log);
    return current ? over("failed", reason) : "superseded";
  };
  return Promise.resolve(done).then(ended, failed).catch((error) => {
    log(`background Task run ${run.taskId}: following it failed (${error?.message || error})`);
    return "error";
  });
}

/** Continue the recorded conversation in the background, then follow it. */
export async function continueBackgroundRun({ client, config, run, start, prompt, log = () => {}, sleep }) {
  const next = writeBackgroundRun({ ...run, state: "running", attempts: (Number(run.attempts) || 1) + 1, error: null, stopRequested: undefined, report: undefined });
  // Running again: Claude's app must not be shown it meanwhile.
  clearClaudeHandoff(run.nativeId);
  const { done } = await start(next, prompt);
  noteBackgroundRun(config, run.taskId, { phase: "background", session: { cwd: run.cwd, ...nativeSessionOf(run) }, note: "", outcome: "" });
  // The Task is working again (a stopped Task shows the run is idle). Same
  // conversation, so the server keeps the same owner.
  try {
    await client.taskStarted(run.taskId, {
      source: "relay_mcp_human_requested",
      sourceProvider: run.provider,
      sourceNativeId: run.nativeId,
      idempotencyKey: `remote-background-resume:${run.nativeId}:${next.attempts}`,
    });
  } catch (error) { log(`background Task run ${run.taskId}: could not mark it working again (${error?.message || error})`); }
  return followBackgroundRun({ client, config, run: next, done, start, log, ...(sleep ? { sleep } : {}) });
}

let resumedThisProcess = false;
/**
 * Once per Relay process: pick up every background run that was still going
 * when Relay last stopped. Runs whose Task is finished are forgotten.
 */
export async function resumeBackgroundTaskRuns({ client, config, start, allowed = () => true, log = () => {}, runs = listBackgroundRuns, force = false, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  if (resumedThisProcess && !force) return [];
  resumedThisProcess = true;
  const picked = [];
  for (const run of runs()) {
    if (run?.state !== "running" || !run.taskId || !run.nativeId) continue;
    // Relay often starts before the network does.
    const state = await knownTaskState(client, run.taskId, { sleep, log, giveUp: () => readBackgroundRun(run.taskId)?.stopRequested === true });
    if (!sameAttempt(run, readBackgroundRun(run.taskId))) continue;
    if (finished(state)) {
      removeBackgroundRun(run.taskId);
      runIsOver({ config, run, outcome: "finished", log });
      continue;
    }
    if (run.stopRequested || readBackgroundRun(run.taskId)?.stopRequested) {
      await followBackgroundRun({ client, config, run, done: Promise.reject(new Error("The person stopped it.")), start, log });
      continue;
    }
    if (!allowed()) {
      await followBackgroundRun({ client, config, run, done: Promise.reject(new Error("Device execution was turned off on this computer, so the Task did not carry on after Relay restarted.")), start, log });
      continue;
    }
    if ((Number(run.attempts) || 1) >= MAX_ATTEMPTS) {
      await followBackgroundRun({ client, config, run, done: Promise.reject(new Error(`it was cut off ${MAX_ATTEMPTS} times`)), start, log });
      continue;
    }
    log(`background Task run ${run.taskId}: Relay restarted while it ran; continuing it`);
    picked.push(continueBackgroundRun({ client, config, run, start, prompt: afterRestartPrompt(run), log })
      .catch((error) => followBackgroundRun({ client, config, run: { ...run, attempts: (Number(run.attempts) || 1) + 1 }, done: Promise.reject(error), start, log })));
  }
  return picked;
}
