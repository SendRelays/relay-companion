import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { configDir } from "./config.js";
import atomicJson from "./atomic-json.cjs";
import { acpWorker } from "./acp-session.js";

const { atomicWriteJsonSync } = atomicJson;

// A Task the phone sent, running in the background on this computer
// (task-run-headless.js), followed until it ends. The person who owns this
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
// Each run is recorded on disk so a restart finds it, and so running the Task
// again from the phone continues the same conversation, which the server holds
// as the Task's owner, instead of starting a second one.

export const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 10_000;

export const CONTINUE_AFTER_RESTART_PROMPT = "Relay on this computer stopped while you were working on this Task (it or the computer restarted, or your process ended), which cut off your last turn. Carry on with the Task from where you left off: first check what you had already done, so nothing is done twice. Nobody is at this computer, as before.";
export const CONTINUE_FROM_PHONE_PROMPT = "The person asked from their phone for you to carry on with this Task. Nobody is at this computer, as before: carry on from where you left off, check what you had already done first, and if you are still blocked, say exactly what you need and stop.";

function runsDir() {
  return path.join(configDir(), "task-runs");
}
function runPath(taskId) {
  return path.join(runsDir(), `${createHash("sha256").update(String(taskId)).digest("hex")}.json`);
}
export function readBackgroundRun(taskId) {
  try { return JSON.parse(fs.readFileSync(runPath(taskId), "utf8")); } catch { return null; }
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
  return /needs permission|was turned off|not trusted|has not trusted|another conversation|started somewhere else|authenticat|sign in again|log in again|login/i.test(String(error?.message || error || ""));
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

/** A Relay to the person themselves: only they see it. Never throws. */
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
  } catch (error) {
    log(`background Task run: could not tell the person (${error?.message || error})`);
  }
}

async function markStopped(client, run, log) {
  try { await client.taskStopped(run.taskId, { idempotencyKey: `remote-background-stop:${run.nativeId}:${run.attempts}` }); }
  catch (error) { log(`background Task run ${run.taskId}: could not mark it stopped (${error?.message || error})`); }
}

/**
 * Follow one background run until it ends, then do what its end calls for.
 * `start` continues the recorded conversation: (run, prompt) => Promise<{ done }>.
 */
export function followBackgroundRun({ client, config, run, done, start, log = () => {}, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const where = `${appLabel(run.provider)} on ${computerName(config)} (the ${folderName(run.cwd)} folder)`;
  const title = String(run.title || "a Task");
  const ended = async (result) => {
    const state = await taskRunState(client, run.taskId);
    if (finished(state)) { removeBackgroundRun(run.taskId); return "finished"; }
    // The agent ended its turn with the Task still open: it is waiting on the
    // person, or gave up. Its conversation is in the app now.
    const saved = writeBackgroundRun({ ...run, state: "ended" });
    await markStopped(client, saved, log);
    const said = gist(result?.text);
    await tellThePerson(client, {
      key: `${run.nativeId}:ended:${run.attempts}`,
      title: "Task stopped before it was done",
      forHuman: `The agent working on "${title}" stopped before finishing it.${said ? ` What it said last: "${said}"` : ""} Its conversation is in ${where}, where you can carry on with it, or run the Task again from your phone to have it continue.`,
      forAgent: `Background Task run ended without completing the Task.\n\nTask: ${run.taskId} ("${title}")\nApp: ${run.provider}\nConversation: ${run.nativeId}\nFolder: ${folderName(run.cwd)}\nRuns so far: ${run.attempts}\nStop reason: ${result?.stopReason || "unknown"}\n\nThe agent's last message:\n${String(result?.text || "(none)")}`,
    }, log);
    return "ended";
  };
  const failed = async (error) => {
    const reason = String(error?.message || error || "it stopped unexpectedly");
    if (!needsThePerson(error) && (Number(run.attempts) || 1) < MAX_ATTEMPTS) {
      // Cut off. If this process is going away (a restart), the retry never
      // happens and the run is still recorded as running: the next start
      // picks it up instead.
      await sleep(RETRY_DELAY_MS);
      const state = await taskRunState(client, run.taskId);
      if (finished(state)) { removeBackgroundRun(run.taskId); return "finished"; }
      log(`background Task run ${run.taskId} was cut off (${reason}); continuing it`);
      try {
        return await continueBackgroundRun({ client, config, run, start, prompt: CONTINUE_AFTER_RESTART_PROMPT, log, sleep });
      } catch (retryError) {
        // That try counts: a start that keeps failing ends at MAX_ATTEMPTS.
        return followBackgroundRun({ client, config, run: { ...run, attempts: (Number(run.attempts) || 1) + 1 }, done: Promise.reject(retryError), start, log, sleep });
      }
    }
    const saved = writeBackgroundRun({ ...run, state: "failed", error: reason });
    await markStopped(client, saved, log);
    const app = appLabel(run.provider);
    const signIn = signedOutError(error)
      ? ` ${app} is signed out on ${computerName(config)}: sign in there (in Relay, open You › Your AIs and choose Sign in under ${app}, or ${run.provider === "codex" ? "run codex login in a terminal" : "run claude in a terminal and type /login"}), then run the Task again from your phone.`
      : ` What it had done so far is in ${where}. Run the Task again from your phone to have it carry on.`;
    await tellThePerson(client, {
      key: `${run.nativeId}:failed:${run.attempts}`,
      title: "Task could not finish running",
      forHuman: `"${title}" stopped running before it was done: ${reason.replace(/\.?$/, ".")}${signIn}`,
      forAgent: `Background Task run failed.\n\nTask: ${run.taskId} ("${title}")\nApp: ${run.provider}\nConversation: ${run.nativeId}\nFolder: ${folderName(run.cwd)}\nRuns: ${run.attempts} of at most ${MAX_ATTEMPTS}\nError: ${reason}`,
    }, log);
    return "failed";
  };
  return Promise.resolve(done).then(ended, failed).catch((error) => {
    log(`background Task run ${run.taskId}: following it failed (${error?.message || error})`);
    return "error";
  });
}

/** Continue the recorded conversation in the background, then follow it. */
export async function continueBackgroundRun({ client, config, run, start, prompt, log = () => {}, sleep }) {
  const next = writeBackgroundRun({ ...run, state: "running", attempts: (Number(run.attempts) || 1) + 1, error: null });
  const { done } = await start(next, prompt);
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
export async function resumeBackgroundTaskRuns({ client, config, start, allowed = () => true, log = () => {}, runs = listBackgroundRuns, force = false }) {
  if (resumedThisProcess && !force) return [];
  resumedThisProcess = true;
  const picked = [];
  for (const run of runs()) {
    if (run?.state !== "running" || !run.taskId || !run.nativeId) continue;
    const state = await taskRunState(client, run.taskId);
    if (finished(state)) { removeBackgroundRun(run.taskId); continue; }
    if (!allowed()) {
      await followBackgroundRun({ client, config, run: { ...run, attempts: MAX_ATTEMPTS }, done: Promise.reject(new Error("Device execution was turned off on this computer, so the Task did not carry on after Relay restarted.")), start, log });
      continue;
    }
    if ((Number(run.attempts) || 1) >= MAX_ATTEMPTS) {
      await followBackgroundRun({ client, config, run, done: Promise.reject(new Error(`it was cut off ${MAX_ATTEMPTS} times`)), start, log });
      continue;
    }
    log(`background Task run ${run.taskId}: Relay restarted while it ran; continuing it`);
    picked.push(continueBackgroundRun({ client, config, run, start, prompt: CONTINUE_AFTER_RESTART_PROMPT, log })
      .catch((error) => followBackgroundRun({ client, config, run: { ...run, attempts: (Number(run.attempts) || 1) + 1 }, done: Promise.reject(error), start, log })));
  }
  return picked;
}
