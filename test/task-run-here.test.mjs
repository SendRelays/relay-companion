import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "relay-run-here-"));
process.env.RELAY_CONFIG_DIR = home;
process.env.CLAUDE_HOME = path.join(home, "claude");
const here = await import("../src/task-run-here.js");
const execute = await import("../src/native-task-execute.js");
const background = await import("../src/task-run-background.js");
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const config = { apiUrl: "https://dev-api.example.test", deviceName: "Laptop", user: { id: "user-test" } };
const NATIVE = "3f0d6e0e-7f3f-4f0e-9d0b-7a1c2f7f1a11";
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check) => { for (let i = 0; i < 400; i++) { if (await check()) return; await tick(); } assert.fail("timed out"); };
let serial = 0;
// A finished conversation Claude's app can be shown.
const transcript = path.join(home, "claude", "projects", home.replace(/[^a-zA-Z0-9]/g, "-"), `${NATIVE}.jsonl`);
fs.mkdirSync(path.dirname(transcript), { recursive: true });
fs.writeFileSync(transcript, "{}\n");

// The pill's side (executeNativeTask) and the service's (runRequestsHere),
// joined only by the files between them, with a stand-in for the agent.
function fixture(t, { nativeId = NATIVE, signedOut = false, trusted = true, serviceUp = true, startError = null } = {}) {
  const id = `relay_here_${++serial}`;
  const runs = [], opened = [], told = [], stopped = [];
  let taskState = "working", enabled = true, worker = null;
  const client = {
    taskExecute: async () => ({}),
    fetchRelay: async () => ({ packet: { title: "Fix the flaky test", forHuman: "Please fix it.", forAgent: "Context." } }),
    taskRunState: async () => ({ state: taskState }),
    taskStopped: async (taskId) => { stopped.push(taskId); },
    taskStarted: async () => {},
    sendRelay: async (payload) => { told.push(payload); },
  };
  const start = async (args) => {
    if (startError) throw startError;
    let settle;
    const done = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    done.catch(() => {});
    worker = { settled: false, materialization: { materialized: true }, client: { cancel: () => finish({ stopReason: "cancelled", text: "" }), stop: async () => {} } };
    const finish = (result) => { worker.settled = true; settle.resolve(result); };
    runs.push({ ...args, finish, fail: (error) => { worker.settled = true; settle.reject(error); } });
    return { nativeId: args.sessionId || nativeId, done, worker, reserved: { startedAt: "2026-12-18T10:00:00.000Z", taskRunOwner: { provider: "claude", nativeSessionId: NATIVE } } };
  };
  const load = async () => ({
    execute, background, acpWorker: () => worker, startHeadlessTaskRun: start,
    executionEnabled: () => enabled, claudeWorkspaceTrusted: () => trusted, signedOut: async () => signedOut,
  });
  const followed = [];
  const service = () => here.runRequestsHere({ makeClient: () => client, config: () => config, load, onRun: (run) => followed.push(run) });
  if (serviceUp) {
    const timer = setInterval(() => { void service(); }, 5);
    t.after(() => clearInterval(timer));
  }
  const args = {
    id, config, client, consent: async () => true, choose: async () => ({ provider: "claude", cwd: home }), open: async (url) => { opened.push(url); },
    // Short only where nothing answers: a busy machine can take longer than that to pick a run up.
    backgroundWait: { pickupMs: serviceUp ? 2000 : 60, startMs: 2000, pollMs: 2 },
    nativeApi: {
      executionEnabled: () => enabled, setExecutionPreferences: () => {}, executionPreferences: () => ({}),
      nativeProviders: () => [{ provider: "claude" }], claudeWorkspaceTrusted: () => trusted,
    },
  };
  return { id, args, runs, opened, told, stopped, followed, service, record: () => execute.executionRecord(config, id), taskIs: (state) => { taskState = state; } };
}

test("Execute in Claude runs the Task in the background, and the conversation is Claude's when it ends", async (t) => {
  const f = fixture(t);
  const result = await execute.executeNativeTask({ ...f.args, instructions: "Use staging." });
  assert.deepEqual(result, { ok: true, message: execute.BACKGROUND_STATUS });
  assert.deepEqual(f.opened, [], "no app is opened to run it");
  assert.equal(f.runs.length, 1);
  assert.match(f.runs[0].prompt, /clicked Execute on Task relay_here_\d+[\s\S]*in the background on this computer[\s\S]*Use staging\./);
  assert.equal(f.runs[0].reserve, true);
  assert.equal(f.record().phase, "background");
  assert.equal(f.record().startedAt, "2026-12-18T10:00:00.000Z");
  // Pressing it again while it runs starts nothing.
  await execute.executeNativeTask(f.args);
  assert.equal(f.runs.length, 1);
  f.taskIs("done");
  f.runs[0].finish({ stopReason: "end_turn", text: "Done." });
  assert.equal(await f.followed[0], "finished");
  assert.equal(execute.nativeExecutionStatus(f.record()), "Finished · open in Claude Code");
  assert.deepEqual(f.told, []);
  // Shown in Claude only once nobody is at the computer, and only once.
  assert.equal(here.takeClaudeHandoff({ idleSeconds: 10 }), null);
  assert.equal(here.takeClaudeHandoff({ idleSeconds: 600 }).url, `claude://resume?session=${NATIVE}`);
  assert.equal(here.takeClaudeHandoff({ idleSeconds: 600 }), null);
  await execute.executeNativeTask(f.args);
  assert.deepEqual(f.opened, [`claude://resume?session=${NATIVE}`], "Continue opens the conversation");
  assert.equal(f.runs.length, 1);
});

test("a run that stops for the person says so without mentioning a phone; Continue takes it off the list to show", async (t) => {
  const f = fixture(t);
  await execute.executeNativeTask(f.args);
  f.runs[0].finish({ stopReason: "end_turn", text: "Which branch?" });
  assert.equal(await f.followed[0], "ended");
  assert.match(execute.nativeExecutionStatus(f.record()), /^Not finished · see why in Claude Code/);
  assert.equal(f.told.length, 1);
  assert.match(f.told[0].forHuman, /Which branch\?/);
  assert.doesNotMatch(f.told[0].forHuman, /phone/);
  await execute.executeNativeTask(f.args);
  assert.equal(f.opened.length, 1);
  assert.equal(here.takeClaudeHandoff({ idleSeconds: 600 }), null);
});

test("Stop ends the run, and nobody is told what they just did themselves", async (t) => {
  const f = fixture(t);
  await execute.executeNativeTask(f.args);
  assert.deepEqual(execute.stopWaitingForNativeApp(config, f.id), { ok: true });
  assert.equal(execute.nativeExecutionStatus(f.record()), "Stopping…");
  assert.equal(await f.followed[0], "stopped");
  assert.equal(execute.nativeExecutionStatus(f.record()), "You stopped it · open in Claude Code");
  assert.deepEqual([f.told.length, f.stopped.length], [0, 1]);
});

test("stopped before anything was written, Execute starts the Task from the beginning", async (t) => {
  const f = fixture(t, { nativeId: "never-written" });
  await execute.executeNativeTask(f.args);
  execute.stopWaitingForNativeApp(config, f.id);
  assert.equal(await f.followed[0], "stopped");
  assert.equal(f.record().phase, "background_failed", "there is no conversation to open");
  assert.equal(f.record().session.nativeId, undefined);
  let asked = 0;
  await execute.executeNativeTask({ ...f.args, choose: async () => { asked++; return { provider: "claude", cwd: home }; } });
  assert.equal(asked, 1);
  assert.equal(f.runs.length, 2);
  assert.equal(f.runs[1].sessionId, undefined);
  assert.equal(f.runs[1].reserve, false, "the server holds the Task for the first conversation");
  assert.match(f.runs[1].prompt, /clicked Execute on Task/, "the whole Task again");
  assert.equal(f.record().phase, "background");
});

test("a run that failed carries on in the same conversation when Execute is pressed again", async (t) => {
  const f = fixture(t);
  await execute.executeNativeTask(f.args);
  f.runs[0].fail(new Error("Claude: please log in again"));
  assert.equal(await f.followed[0], "failed");
  assert.equal(f.record().phase, "background_failed");
  assert.match(execute.nativeExecutionStatus(f.record()), /log in again/);
  assert.match(f.told[0].forHuman, /press Execute on the Task again/);
  assert.equal((await execute.executeNativeTask(f.args)).ok, true);
  assert.equal(f.runs.length, 2);
  assert.equal(f.runs[1].sessionId, NATIVE);
  assert.equal(f.runs[1].reserve, false, "the server already holds it for this conversation");
  assert.equal(f.record().phase, "background");
});

test("a background service that is not answering starts nothing, then or later", async (t) => {
  const f = fixture(t, { serviceUp: false });
  const result = await execute.executeNativeTask(f.args);
  assert.deepEqual(result, { ok: false, error: execute.SERVICE_NOT_ANSWERING });
  await f.service();
  assert.equal(f.runs.length, 0, "the request was taken back");
});

test("a signed-out Claude is said on the Task and can be tried again", async (t) => {
  const f = fixture(t, { signedOut: true });
  const result = await execute.executeNativeTask(f.args);
  assert.match(result.error, /signed out on this computer, so nothing ran/);
  assert.equal(f.record().phase, "background_failed");
});

test("a Task started elsewhere is refused, and nothing is left to carry on", async (t) => {
  const g = fixture(t, { startError: new Error("This Task was started somewhere else, so it was not run again.") });
  assert.match((await execute.executeNativeTask(g.args)).error, /started somewhere else/);
  assert.equal(g.record().session.nativeId, undefined);
});

test("a request left behind by a Relay that closed is not run when it comes back", async (t) => {
  const f = fixture(t, { serviceUp: false });
  const waiting = execute.executeNativeTask({ ...f.args, backgroundWait: { pickupMs: 5000, startMs: 5000, pollMs: 2 } });
  await until(() => f.record()?.phase === "background_requested");
  await here.runRequestsHere({ makeClient: () => f.args.client, config: () => config, load: async () => ({ execute, background }), now: () => Date.now() + 2 * here.REQUEST_MAX_AGE_MS });
  assert.equal((await waiting).ok, false);
  assert.equal(f.runs.length, 0);
});
