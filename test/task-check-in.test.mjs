import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  pickTaskToCheckIn,
  runTaskCheckInReply,
  runTaskCheckInSweep,
  taskCheckInWakePrompt,
} from "../src/task-check-in.js";

const NOW = Date.parse("2026-12-02T12:00:00Z");
const DEVICE = "dev_here";

function task(overrides = {}) {
  return {
    relayId: "relay_task",
    title: "Fix the invoice export",
    from: "Sven",
    state: "started",
    quietForHours: 30,
    sessions: [{ provider: "claude", nativeSessionId: "sess-1", startedIt: true, deviceId: DEVICE, cwd: "C:/src/billing", title: "Invoices" }],
    ...overrides,
  };
}

test("only a quiet Task this computer's session started is picked", () => {
  assert.equal(pickTaskToCheckIn([task()], { deviceId: DEVICE, now: NOW })?.session.nativeSessionId, "sess-1");
  // Not started here, not quiet long enough, not started at all, or another computer's session.
  assert.equal(pickTaskToCheckIn([task({ quietForHours: 3 })], { deviceId: DEVICE, now: NOW }), null);
  assert.equal(pickTaskToCheckIn([task({ state: "seen" })], { deviceId: DEVICE, now: NOW }), null);
  assert.equal(pickTaskToCheckIn([task()], { deviceId: "dev_other", now: NOW }), null);
  assert.equal(pickTaskToCheckIn([task({ sessions: [{ provider: "codex", nativeSessionId: "x", startedIt: false, deviceId: DEVICE }] })], { deviceId: DEVICE, now: NOW }), null);
  // At most once a week per Task, and a failed attempt waits a day.
  assert.equal(pickTaskToCheckIn([task({ lastCheckIn: { at: new Date(NOW - 2 * 86_400_000).toISOString(), replied: false } })], { deviceId: DEVICE, now: NOW }), null);
  assert.ok(pickTaskToCheckIn([task({ lastCheckIn: { at: new Date(NOW - 8 * 86_400_000).toISOString(), replied: false } })], { deviceId: DEVICE, now: NOW }));
  assert.equal(pickTaskToCheckIn([task()], { deviceId: DEVICE, now: NOW, attempts: { relay_task: new Date(NOW - 3_600_000).toISOString() } }), null);
});

test("the wake prompt is read-only and carries the Task's state", () => {
  const prompt = taskCheckInWakePrompt(task({ state: "stopped", quietForHours: 72, lastCheckIn: { at: "2026-11-20T10:00:00Z", replied: false } }));
  assert.match(prompt, /Fix the invoice export/);
  assert.match(prompt, /from Sven/);
  assert.match(prompt, /your run on it stopped/);
  assert.match(prompt, /3 days/);
  assert.match(prompt, /did not answer/);
  assert.match(prompt, /Do not change anything/);
});

function tempAttempts() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-check-in-"));
  return path.join(dir, "task-check-ins.json");
}

test("a sweep wakes one session read-only and files what it wrote", async () => {
  const posted = [];
  const turns = [];
  const client = {
    unfinishedTasks: async () => ({ unfinishedTasks: [task(), task({ relayId: "relay_second" })] }),
    postTaskCheckIn: async (id, payload) => { posted.push({ id, payload }); return { checkInRelayId: "relay_check" }; },
  };
  const attemptsFile = tempAttempts();
  const result = await runTaskCheckInSweep({
    client, deviceId: DEVICE, executionAllowed: () => true, now: () => NOW, attemptsFile,
    runTurn: async (input) => { turns.push(input); return { text: "The export is half done; the CSV header is left. Finish it or drop it?", adapter: "acp" }; },
  });
  assert.equal(result.picked, "relay_task");
  assert.deepEqual(await result.done, { posted: true, checkInRelayId: "relay_check" });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].readOnly, true);
  assert.equal(turns[0].busy, "skip");
  assert.equal(turns[0].nativeSessionId, "sess-1");
  assert.equal(posted[0].id, "relay_task");
  assert.equal(posted[0].payload.provider, "claude");
  assert.equal(posted[0].payload.sessionTitle, "Invoices");
  assert.match(posted[0].payload.forHuman, /CSV header/);
  assert.equal("forAgent" in posted[0].payload, false);

  // The attempt is remembered: the next sweep moves on to the other Task.
  const next = await runTaskCheckInSweep({
    client, deviceId: DEVICE, executionAllowed: () => true, now: () => NOW + 60_000, attemptsFile,
    runTurn: async () => ({ skipped: "busy" }),
  });
  assert.equal(next.picked, "relay_second");
  assert.deepEqual(await next.done, { posted: false, skipped: "busy" });
  assert.equal(posted.length, 1, "a busy session is never interrupted and nothing is filed");
});

test("a sweep does nothing where this computer has not allowed agent runs", async () => {
  let listed = false;
  const result = await runTaskCheckInSweep({
    client: { unfinishedTasks: async () => { listed = true; return { unfinishedTasks: [task()] }; } },
    deviceId: DEVICE, executionAllowed: () => false, runTurn: async () => ({ text: "x" }), attemptsFile: tempAttempts(),
  });
  assert.deepEqual(result, { ran: false, reason: "execution_off" });
  assert.equal(listed, false);
});

function replyOperation() {
  return {
    id: "op_1",
    kind: "start",
    input: {
      provider: "codex",
      message: "Drop the CSV header, ship the rest.",
      taskCheckIn: { taskRelayId: "relay_task", rootRelayId: "relay_check", replyRelayId: "relay_reply", nativeSessionId: "thread-9", cwd: "C:/src/billing", sessionTitle: "Invoices" },
    },
  };
}

test("the person's reply goes into the session and its answer comes back into the thread", async () => {
  const posted = [];
  const evidence = [];
  const turns = [];
  const client = { postTaskCheckIn: async (id, payload) => { posted.push({ id, payload }); return {}; } };
  const handled = await runTaskCheckInReply(client, replyOperation(), "claim_1", {
    recordEvidence: async (_client, id, token, state, result) => { evidence.push([id, token, state, result?.adapter]); },
    runTurn: async (input) => {
      turns.push(input);
      await input.onDelivered({ adapter: "acp", nativeSessionId: "thread-9" });
      return { text: JSON.stringify({ forHuman: "Done: shipped without the header.", forAgent: "Commit abc123 on main." }), adapter: "acp" };
    },
  });
  assert.equal(handled, true);
  assert.equal(turns[0].readOnly, false);
  assert.equal(turns[0].busy, "wait");
  assert.equal(turns[0].provider, "codex");
  assert.match(turns[0].prompt, /Drop the CSV header/);
  assert.deepEqual(evidence.map((row) => row[2]), ["handed_off", "applied", "completed"]);
  assert.equal(posted[0].payload.inReplyToRelayId, "relay_reply");
  assert.equal(posted[0].payload.forHuman, "Done: shipped without the header.");
  assert.equal(posted[0].payload.forAgent, "Commit abc123 on main.");
  assert.equal(posted[0].payload.idempotencyKey, "reply-relay_reply");
});

test("a reply the session cannot take is explained in the thread", async () => {
  const posted = [];
  const evidence = [];
  const handled = await runTaskCheckInReply({ postTaskCheckIn: async (id, payload) => { posted.push(payload); return {}; } }, replyOperation(), "claim_1", {
    recordEvidence: async (_client, _id, _token, state) => { evidence.push(state); },
    runTurn: async () => ({ skipped: "not_on_this_computer" }),
  });
  assert.equal(handled, true);
  assert.match(posted[0].forHuman, /couldn't find that session/);
  assert.deepEqual(evidence, ["failed"]);
});

test("a reply the session already had is never put into it a second time", async () => {
  const posted = [], evidence = [];
  await runTaskCheckInReply({ postTaskCheckIn: async (_id, payload) => { posted.push(payload); return {}; } }, replyOperation(), "claim_2", {
    recovery: { previousState: "applied" },
    recordEvidence: async (_client, _id, _token, state) => { evidence.push(state); },
    runTurn: async () => assert.fail("the work must not run again"),
  });
  assert.match(posted[0].forHuman, /got your reply/);
  assert.deepEqual(evidence, ["failed"]);
});

test("ordinary operations are left to the rest of the controller", async () => {
  assert.equal(await runTaskCheckInReply({}, { id: "op", kind: "start", input: { message: "hi" } }, "c", {}), false);
});
