/**
 * Task check-ins (developer accounts): an AI session that started one of the
 * person's Tasks, and has gone quiet on it, is woken here and asked to tell
 * the person where the Task stands and how they want to go on. What it writes
 * reaches the person as a Relay to themselves (apps/api/src/services/
 * task-check-ins.ts); their reply comes back to this computer as a session
 * operation and goes into the same session, which carries on.
 *
 * Only this computer's own sessions are woken: the session that started the
 * Task must have started it here (its deviceId). A wake never interrupts a
 * session that is working, runs read-only, and happens at most once a week
 * per Task; one session is woken per sweep.
 */
import fs from "node:fs";
import path from "node:path";
import { configDir } from "./config.js";
import { relayCompletion } from "./relay-completion.js";

export const TASK_CHECK_IN_SWEEP_MS = 30 * 60 * 1000;
/** A started Task this long without activity gets a check-in. */
export const TASK_CHECK_IN_QUIET_HOURS = 24;
/** At most one check-in per Task in this many days. */
export const TASK_CHECK_IN_EVERY_DAYS = 7;
/** A wake that failed or was skipped is not tried again for this long. */
const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

function attemptsPath() {
  return path.join(configDir(), "task-check-ins.json");
}

export function readCheckInAttempts(file = attemptsPath()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed.attempts === "object" && parsed.attempts ? parsed.attempts : {};
  } catch {
    return {};
  }
}

function recordCheckInAttempt(taskRelayId, at, file = attemptsPath()) {
  const attempts = readCheckInAttempts(file);
  attempts[taskRelayId] = new Date(at).toISOString();
  // Keep the file small: forget attempts older than the weekly cadence.
  for (const [id, when] of Object.entries(attempts)) {
    if (at - Date.parse(when) > TASK_CHECK_IN_EVERY_DAYS * DAY_MS) delete attempts[id];
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ attempts }, null, 2), { mode: 0o600 });
  } catch {}
}

/** The first Task this computer should check in on, with its session, or null. */
export function pickTaskToCheckIn(tasks, { deviceId, now = Date.now(), attempts = {} } = {}) {
  if (!deviceId) return null;
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task?.relayId || !["started", "stopped"].includes(task.state)) continue;
    if (Number(task.quietForHours ?? 0) < TASK_CHECK_IN_QUIET_HOURS) continue;
    const lastAt = Date.parse(task.lastCheckIn?.at || "");
    if (Number.isFinite(lastAt) && now - lastAt < TASK_CHECK_IN_EVERY_DAYS * DAY_MS) continue;
    const attempted = Date.parse(attempts[task.relayId] || "");
    if (Number.isFinite(attempted) && now - attempted < RETRY_AFTER_MS) continue;
    const session = (task.sessions || []).find((row) => row?.startedIt
      && row.deviceId === deviceId
      && ["claude", "codex"].includes(row.provider)
      && row.nativeSessionId);
    if (session) return { task, session };
  }
  return null;
}

function hoursText(hours) {
  const value = Math.max(0, Math.round(Number(hours) || 0));
  if (value < 48) return `${value} hours`;
  return `${Math.round(value / 24)} days`;
}

export function taskCheckInWakePrompt(task) {
  const lines = [
    "Relay check-in. This message comes from Relay on this computer, not from the person.",
    "",
    `Earlier in this conversation you started the Relay Task "${task.title || task.relayId}" from ${task.from || "someone"} (relayId ${task.relayId}). It is not finished: ${task.state === "stopped" ? "your run on it stopped" : "it is still marked as started"}, and nothing has happened on it for about ${hoursText(task.quietForHours)}.`,
  ];
  if (task.lastCheckIn?.at) {
    lines.push(`Relay last asked about it on ${task.lastCheckIn.at}; the person ${task.lastCheckIn.replied ? "answered" : "did not answer"}.`);
  }
  lines.push(
    "",
    "Do not change anything, run nothing and start no work now. Write a short note to the person, as yourself: where this Task stands (what is done, what is left, anything blocking it), and ask how they would like to go on. Relay sends it to them; their reply comes back into this conversation.",
    "",
    "Keep it under 150 words, in plain words, and reply with only the note. If their next agent would need detail they need not read, reply instead with JSON: {\"forHuman\": \"the note\", \"forAgent\": \"the detail\"}.",
  );
  return lines.join("\n");
}

export function taskCheckInReplyPrompt(meta, message) {
  return [
    `The person answered your Relay check-in on the Task (relayId ${meta.taskRelayId}). Their reply:`,
    "",
    String(message || "").trim(),
    "",
    "Carry on as they asked. When you finish this turn, end with a short note to them on what you did or what you need from them; Relay sends it to them as your answer. If the Task is now done, complete it with relay_task_complete as usual.",
  ].join("\n");
}

function checkInPayload(text) {
  const completion = relayCompletion(text);
  if (!completion) return null;
  return {
    forHuman: completion.forHuman.slice(0, 20_000),
    ...(completion.forAgent && completion.forAgent !== completion.forHuman ? { forAgent: completion.forAgent.slice(0, 100_000) } : {}),
  };
}

let inFlight = null;

/**
 * One sweep: pick at most one quiet Task this computer's session started and
 * wake that session in the background. Returns at once; `done` settles when
 * the wake has finished (tests wait on it).
 */
export async function runTaskCheckInSweep({
  client,
  log = () => {},
  deviceId,
  executionAllowed = () => false,
  runTurn,
  now = Date.now,
  attemptsFile = attemptsPath(),
} = {}) {
  if (inFlight) return { ran: false, reason: "in_flight" };
  if (!deviceId || typeof runTurn !== "function") return { ran: false, reason: "unavailable" };
  // Waking a session runs an agent on this computer: the same opt-in as a Task run.
  if (!executionAllowed()) return { ran: false, reason: "execution_off" };
  const listed = await client.unfinishedTasks({ limit: 50 });
  const at = now();
  const pick = pickTaskToCheckIn(listed?.unfinishedTasks, { deviceId, now: at, attempts: readCheckInAttempts(attemptsFile) });
  if (!pick) return { ran: true, picked: null };
  const { task, session } = pick;
  recordCheckInAttempt(task.relayId, at, attemptsFile);
  const done = (async () => {
    const result = await runTurn({
      provider: session.provider,
      nativeSessionId: session.nativeSessionId,
      cwd: session.cwd || "",
      title: session.title || "",
      prompt: taskCheckInWakePrompt(task),
      readOnly: true,
      busy: "skip",
    });
    if (result?.skipped) {
      log(`task check-in: skipped ${task.relayId} (${result.skipped})`);
      return { posted: false, skipped: result.skipped };
    }
    const payload = checkInPayload(result?.text);
    if (!payload) return { posted: false, skipped: "no_answer" };
    const posted = await client.postTaskCheckIn(task.relayId, {
      provider: session.provider,
      nativeSessionId: session.nativeSessionId,
      ...(session.cwd ? { cwd: String(session.cwd).slice(0, 4000) } : {}),
      ...(session.title ? { sessionTitle: String(session.title).slice(0, 200) } : {}),
      ...payload,
      idempotencyKey: `wake-${new Date(at).toISOString().slice(0, 10)}`,
    });
    log(`task check-in: ${session.provider} session ${session.nativeSessionId} wrote about ${task.relayId}`);
    return { posted: true, checkInRelayId: posted?.checkInRelayId };
  })();
  inFlight = done.catch((error) => {
    log(`task check-in failed for ${task.relayId}: ${error?.message || error}`);
    return { posted: false, error };
  }).finally(() => { inFlight = null; });
  return { ran: true, picked: task.relayId, done: inFlight };
}

/**
 * A session operation carrying the person's answer to a check-in
 * (input.taskCheckIn). Returns false for any other operation.
 */
export async function runTaskCheckInReply(client, operation, claimToken, { log = () => {}, recordEvidence, runTurn, recovery = null } = {}) {
  const input = operation?.input || {};
  const meta = input.taskCheckIn;
  if (operation?.kind !== "start" || !meta || typeof meta !== "object" || !meta.nativeSessionId || !meta.taskRelayId) return false;
  const provider = input.provider;
  const answer = (payload, key) => client.postTaskCheckIn(meta.taskRelayId, {
    provider,
    nativeSessionId: meta.nativeSessionId,
    ...(meta.cwd ? { cwd: meta.cwd } : {}),
    ...(meta.sessionTitle ? { sessionTitle: meta.sessionTitle } : {}),
    ...payload,
    inReplyToRelayId: meta.replyRelayId,
    idempotencyKey: key,
  });
  // Offered again after the session already had it (Relay restarted, or was
  // offline when the turn ended). Its work is done or under way: never twice.
  if (["handed_off", "applied"].includes(recovery?.previousState)) {
    const why = "The session got your reply, but Relay lost track of it before it answered. Open the session to see where it got to.";
    await answer({ forHuman: why }, `reply-failed-${meta.replyRelayId}`).catch(() => {});
    await recordEvidence(client, operation.id, claimToken, "failed", {}, why).catch(() => {});
    return true;
  }
  let delivered = false;
  try {
    const result = await runTurn({
      provider,
      nativeSessionId: meta.nativeSessionId,
      cwd: meta.cwd || "",
      title: meta.sessionTitle || "",
      prompt: taskCheckInReplyPrompt(meta, input.message),
      readOnly: false,
      busy: "wait",
      onDelivered: async (receipt) => {
        delivered = true;
        await recordEvidence(client, operation.id, claimToken, "handed_off", receipt);
        await recordEvidence(client, operation.id, claimToken, "applied", receipt);
      },
    });
    if (result?.skipped) {
      const why = result.skipped === "not_on_this_computer"
        ? "Relay couldn't find that session on this computer any more, so your reply was not passed on."
        : "Relay couldn't pass your reply into that session.";
      await answer({ forHuman: why }, `reply-undelivered-${meta.replyRelayId}`).catch(() => {});
      await recordEvidence(client, operation.id, claimToken, "failed", {}, why).catch(() => {});
      return true;
    }
    const payload = checkInPayload(result?.text) || { forHuman: "The session finished without saying anything back." };
    await answer(payload, `reply-${meta.replyRelayId}`);
    await recordEvidence(client, operation.id, claimToken, "completed", { adapter: result.adapter, nativeSessionId: meta.nativeSessionId });
  } catch (error) {
    const message = error?.message || String(error);
    log(`task check-in reply ${operation.id} failed: ${message}`);
    const why = delivered
      ? `The session got your reply but stopped before answering: ${message}`
      : `Relay couldn't pass your reply into that session: ${message}`;
    await answer({ forHuman: why.slice(0, 2000) }, `reply-failed-${meta.replyRelayId}`).catch(() => {});
    await recordEvidence(client, operation.id, claimToken, "failed", {}, message).catch(() => {});
  }
  return true;
}
