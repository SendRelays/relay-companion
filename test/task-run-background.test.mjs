import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Background run records live under the Relay config folder: give the tests
// their own.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "relay-task-runs-"));
process.env.RELAY_CONFIG_DIR = home;
const background = await import("../src/task-run-background.js");
const { followBackgroundRun, resumeBackgroundTaskRuns, readBackgroundRun, writeBackgroundRun, MAX_ATTEMPTS, CONTINUE_AFTER_RESTART_PROMPT } = background;

function client({ states = [{ state: "working" }] } = {}) {
  const sent = [], stopped = [], started = [];
  let read = 0;
  return {
    sent, stopped, started,
    taskRunState: async () => states[Math.min(read++, states.length - 1)],
    // As the server: a send without an idempotency key is refused.
    sendRelay: async (payload) => { if (String(payload.idempotencyKey || "").length < 8) throw new Error("invalid_request"); sent.push(payload); return {}; },
    taskStopped: async (id, payload) => { stopped.push({ id, payload }); return {}; },
    taskStarted: async (id, payload) => { started.push({ id, payload }); return {}; },
  };
}
const config = { deviceName: "Shane's laptop" };
const base = { taskId: "relay_bg", provider: "claude", cwd: "C:/work/relay", title: "Fix the flaky test", nativeId: "native_1", attempts: 1, state: "running" };
const noWait = async () => {};

test("a run that finishes the Task is forgotten and nobody is told anything", async () => {
  const c = client({ states: [{ state: "done" }] });
  const run = writeBackgroundRun({ ...base });
  assert.equal(await followBackgroundRun({ client: c, config, run, done: Promise.resolve({ stopReason: "end_turn", text: "Done." }), start: async () => assert.fail("no restart") }), "finished");
  assert.equal(readBackgroundRun("relay_bg"), null);
  assert.deepEqual([c.sent.length, c.stopped.length], [0, 0]);
});

test("a run that ends with the Task still open stops the Task and tells only its owner what the agent said", async () => {
  const c = client({ states: [{ state: "working" }] });
  const run = writeBackgroundRun({ ...base });
  assert.equal(await followBackgroundRun({ client: c, config, run, done: Promise.resolve({ stopReason: "end_turn", text: "I need the staging database password to go on." }), start: async () => assert.fail("no restart") }), "ended");
  assert.equal(readBackgroundRun("relay_bg").state, "ended", "kept, so running it again continues this conversation");
  assert.equal(c.stopped.length, 1, "the phone can offer to run it again");
  assert.equal(c.sent.length, 1);
  const relay = c.sent[0];
  assert.deepEqual(relay.recipient, { self: true }, "a Relay to the computer's owner, never the Task's sender");
  assert.match(relay.forHuman, /^The agent working on "Fix the flaky test" stopped before finishing it\./);
  assert.match(relay.forHuman, /Its conversation is in Claude Code on Shane's laptop \(the relay folder\)/);
  assert.match(relay.forHuman, /I need the staging database password/);
  assert.match(relay.forHuman, /run the Task again from your phone/);
});

test("a run cut off is picked up again in the same conversation, up to the limit, then its owner is told", async () => {
  const c = client({ states: [{ state: "working" }] });
  const starts = [];
  // Every continuation is cut off too.
  const start = async (run, prompt) => { starts.push({ attempts: run.attempts, prompt, nativeId: run.nativeId }); return { done: Promise.reject(new Error("ACP process exited")) }; };
  const run = writeBackgroundRun({ ...base });
  assert.equal(await followBackgroundRun({ client: c, config, run, done: Promise.reject(new Error("ACP process exited")), start, sleep: noWait }), "failed");
  assert.deepEqual(starts.map((entry) => entry.attempts), [2, 3], `${MAX_ATTEMPTS} runs in all`);
  assert.ok(starts.every((entry) => entry.prompt === CONTINUE_AFTER_RESTART_PROMPT && entry.nativeId === "native_1"));
  assert.equal(c.started.length, 2, "each continuation marks the Task working again, as the same conversation");
  assert.equal(c.started[0].payload.sourceNativeId, "native_1");
  assert.equal(readBackgroundRun("relay_bg").state, "failed");
  assert.equal(c.stopped.length, 1);
  assert.equal(c.sent.length, 1);
  assert.deepEqual(c.sent[0].recipient, { self: true });
  assert.match(c.sent[0].forHuman, /^"Fix the flaky test" stopped running before it was done: ACP process exited\. What it had done so far is in Claude Code on Shane's laptop \(the relay folder\)\./);
});

test("a failure only the person can fix is not retried", async () => {
  const c = client();
  const run = writeBackgroundRun({ ...base });
  const outcome = await followBackgroundRun({ client: c, config, run, done: Promise.reject(new Error("This run needs permission. Open Relay on this computer to review the request, then continue the session.")), start: async () => assert.fail("no retry"), sleep: noWait });
  assert.equal(outcome, "failed");
  assert.match(c.sent[0].forHuman, /needs permission/);
});

test("a sign-in that ran out is not retried, and the owner is told how to sign back in", async () => {
  const c = client();
  const run = writeBackgroundRun({ ...base });
  const outcome = await followBackgroundRun({ client: c, config, run, done: Promise.reject(new Error("Internal error: Failed to authenticate: OAuth session expired and could not be refreshed")), start: async () => assert.fail("no retry"), sleep: noWait });
  assert.equal(outcome, "failed");
  assert.equal(c.sent.length, 1, "the message to the owner is sent (it carries an idempotency key)");
  assert.match(c.sent[0].idempotencyKey, /^task-run:native_1:failed:1$/);
  assert.match(c.sent[0].forHuman, /Claude Code is signed out on Shane's laptop: sign in there .*type \/login\), then run the Task again from your phone\.$/);
});

test("after a restart, runs still going carry on, finished ones are forgotten, and it happens once per process", async () => {
  writeBackgroundRun({ ...base, taskId: "relay_open", nativeId: "native_open" });
  writeBackgroundRun({ ...base, taskId: "relay_done", nativeId: "native_done" });
  writeBackgroundRun({ ...base, taskId: "relay_ended", nativeId: "native_ended", state: "ended" });
  const c = client();
  c.taskRunState = async (id) => ({ state: id === "relay_done" ? "done" : "working" });
  const starts = [];
  const start = async (run, prompt) => { starts.push({ taskId: run.taskId, prompt, attempts: run.attempts }); return { done: new Promise(() => {}) }; };
  // Each picked-up run is followed until it ends, which these never do.
  const picked = await resumeBackgroundTaskRuns({ client: c, config, start, force: true });
  assert.equal(picked.length, 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(starts.map((entry) => [entry.taskId, entry.attempts]), [["relay_open", 2]], "only the run that was still going; an ended one waits for the person");
  assert.equal(starts[0].prompt, CONTINUE_AFTER_RESTART_PROMPT);
  assert.equal(readBackgroundRun("relay_done"), null);
  assert.deepEqual(await resumeBackgroundTaskRuns({ client: c, config, start }), [], "once per process");
});

const offline = () => { throw Object.assign(new Error("fetch failed"), { code: "ENOTFOUND" }); };

test("turning execution off during a restart stops the original attempt", async () => {
  const c = client();
  const run = writeBackgroundRun({ ...base, taskId: "disabled" });
  await resumeBackgroundTaskRuns({ client: c, config, allowed: () => false, force: true,
    runs: () => [run], start: async () => assert.fail("no restart") });
  assert.equal(readBackgroundRun(run.taskId).state, "failed");
  assert.equal(c.stopped.length, 1);
});

test("a manual continuation during recovery wins over the old run", async () => {
  for (const phase of ["restart", "retry", "end", "report", "mark"]) {
    const c = client();
    const run = writeBackgroundRun({ ...base, taskId: "race_" + phase,
      ...(phase === "report" ? { state: "ended", report: { message: null } } : {}) });
    let starts = 0;
    const start = async () => { starts++; return { done: Promise.resolve({}) }; };
    const resume = async () => {
      writeBackgroundRun({ ...run, state: "running", attempts: 2, report: undefined });
      return { state: "working" };
    };
    if (phase === "mark") c.taskStopped = resume;
    else c.taskRunState = resume;
    const options = { client: c, config, start, run, runs: () => [run], sleep: noWait };
    if (phase === "restart") await Promise.all(await resumeBackgroundTaskRuns({ ...options, force: true }));
    else if (phase === "report") {
      const fresh = await import("../src/task-run-background.js?race");
      await fresh.sendBackgroundRunReports(options);
    } else {
      const done = phase === "retry" ? Promise.reject(new Error("ACP process exited")) : Promise.resolve({});
      assert.equal(await followBackgroundRun({ ...options, done }), "superseded", phase);
    }
    assert.deepEqual([starts, c.stopped.length, c.sent.length, readBackgroundRun(run.taskId)?.state],
      [0, 0, 0, "running"], phase);
  }
});

test("a run that ends while Relay cannot be reached is reported when it can be, once", async () => {
  const c = client({ states: [{ state: "working" }] });
  const { taskStopped, sendRelay } = c;
  c.taskStopped = offline;
  c.sendRelay = offline;
  const run = writeBackgroundRun({ ...base, taskId: "relay_offline", nativeId: "native_offline" });
  assert.equal(await followBackgroundRun({ client: c, config, run, done: Promise.resolve({ stopReason: "end_turn", text: "Which branch?" }), start: async () => assert.fail("no restart") }), "ended");
  assert.equal(readBackgroundRun("relay_offline").state, "ended");
  // Still down, then only half back, then back.
  let clock = Date.now() + 31_000;
  const pass = async () => { await background.sendBackgroundRunReports({ client: c, now: () => clock }); clock = Date.now() + 31_000; };
  await pass();
  c.taskStopped = taskStopped;
  await pass();
  assert.equal(c.sent.length, 0);
  c.sendRelay = sendRelay;
  await pass();
  assert.equal(c.sent.length, 1);
  assert.match(c.sent[0].forHuman, /Which branch\?/);
  assert.equal(new Set(c.stopped.map((item) => item.payload.idempotencyKey)).size, 1, "the same key, so the server counts it once");
  assert.equal(readBackgroundRun("relay_offline").report, undefined);
  const calls = c.stopped.length;
  await pass();
  assert.deepEqual([c.sent.length, c.stopped.length], [1, calls], "nothing left to say");
});

test("a report left by the last process is dropped when the Task has finished since", async () => {
  writeBackgroundRun({ ...base, taskId: "relay_later", nativeId: "native_later", state: "ended", report: { message: { key: "k", title: "t", forHuman: "h", forAgent: "a" } } });
  const c = client({ states: [{ state: "done" }] });
  const fresh = await import(`../src/task-run-background.js?again=${Date.now()}`);
  await fresh.sendBackgroundRunReports({ client: c });
  assert.deepEqual([c.sent.length, c.stopped.length, readBackgroundRun("relay_later")], [0, 0, null]);
});

test("'could not ask' is not 'still open': a finished Task is never carried on with or called stopped", async () => {
  const waits = [];
  const answers = (times) => { let asked = 0; return async () => (asked++ < times ? offline() : { state: "done" }); };
  const sleep = async (ms) => { waits.push(ms); };
  const c = client();
  c.taskRunState = answers(3);
  const run = writeBackgroundRun({ ...base, taskId: "relay_unknown", nativeId: "native_unknown" });
  assert.equal(await followBackgroundRun({ client: c, config, run, done: Promise.resolve({ text: "Finished." }), start: async () => assert.fail("no restart"), sleep }), "finished");
  assert.deepEqual(waits, [10_000, 20_000, 40_000]);
  // At a start before the network is up.
  writeBackgroundRun({ ...base, taskId: "relay_unknown", nativeId: "native_unknown" });
  c.taskRunState = answers(2);
  await resumeBackgroundTaskRuns({ client: c, config, start: async () => assert.fail("not carried on with"), force: true, sleep, runs: () => [readBackgroundRun("relay_unknown")] });
  assert.equal(readBackgroundRun("relay_unknown"), null);
  assert.deepEqual([c.sent.length, c.stopped.length], [0, 0]);
});
