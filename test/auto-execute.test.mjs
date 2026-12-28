import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "relay-auto-execute-"));
process.env.RELAY_CONFIG_DIR = path.join(scratch, "config");
const work = path.join(scratch, "code");
const plantpal = path.join(work, "plantpal");
const supabase = path.join(work, "plantpal-supabase");
for (const dir of [plantpal, supabase]) fs.mkdirSync(dir, { recursive: true });

const {
  autoExecuteTick, parseLimitReset, permissionHold, optionFor, pickFolder, usageFromResult, displayFolder,
  resetAutoExecuteForTests, LIMIT_PATTERN,
} = await import("../src/auto-execute.js");

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a usage-limit message's reset time is read in the person's clock", () => {
  const now = new Date(2026, 11, 14, 14, 52);
  const at = new Date(parseLimitReset("You've reached your usage limit. It resets at 4:00 pm.", now));
  assert.equal(at.getHours(), 16);
  assert.equal(at.getDate(), 14);
  // A time already past today is tomorrow's.
  assert.equal(new Date(parseLimitReset("resets 9am", now)).getDate(), 15);
  assert.equal(parseLimitReset("resets at 2026-12-14T18:00:00Z", now), "2026-12-14T18:00:00.000Z");
  assert.equal(parseLimitReset("no time here", now), undefined);
  assert.ok(LIMIT_PATTERN.test("Claude AI usage limit reached|1765728000"));
});

test("a permission prompt reads as its command, and answers map to the app's own options", () => {
  const hold = permissionHold({
    toolCall: { title: "Run a command", rawInput: { command: "npx supabase functions deploy send-reminders", description: "This publishes to the live project." } },
    options: [{ optionId: "a", name: "Allow", kind: "allow_once" }, { optionId: "r", name: "Reject", kind: "reject_once" }],
  });
  assert.equal(hold.command, "npx supabase functions deploy send-reminders");
  assert.equal(hold.explanation, "This publishes to the live project.");
  assert.equal(optionFor(hold, { kind: "allow" }), "a");
  assert.equal(optionFor(hold, { kind: "deny" }), "r");
  assert.equal(optionFor(hold, { kind: "allow", optionId: "r" }), "r");
});

test("usage from either app counts thoughts as output", () => {
  assert.deepEqual(usageFromResult({ inputTokens: 10, outputTokens: 5, thoughtTokens: 2, cachedReadTokens: 100 }), { inputTokens: 10, outputTokens: 7, cacheReadTokens: 100, cacheWriteTokens: 0 });
  assert.deepEqual(usageFromResult(null), {});
  assert.equal(displayFolder("/home/dana/code/x", "/home/dana"), "~/code/x");
});

function deps({ trusted = [plantpal], passport = "", started = [], reviews = [], signedOut = false } = {}) {
  return {
    launch: {
      claudeWorkspaceTrusted: (folder) => trusted.some((entry) => path.resolve(entry) === path.resolve(folder)),
      executionEnabled: () => true,
      setExecutionPreferences: () => {},
      executionMode: () => "bypassPermissions",
    },
    workspace: { workspaceName: (folder) => path.basename(folder) },
    execute: { autoExecutePrompt: (_packet, id, session, extra) => `prompt ${id} in ${session.cwd}${extra ? ` with ${extra}` : ""}` },
    headless: {
      CODEX_ACP_PERMISSION: { full: { fullAccess: true }, guardian: {}, ask: {} },
      startHeadlessTaskRun: async (input) => {
        let finish;
        const done = new Promise((resolve, reject) => { finish = { resolve, reject }; });
        const call = { input, finish, worker: { client: { cancel: () => finish.resolve({ stopReason: "cancelled" }) } } };
        started.push(call);
        return { nativeId: `native_${started.length}`, done, worker: call.worker };
      },
    },
    background: { taskRunState: async () => ({ state: "open" }) },
    review: {
      reviewTask: async () => { const review = reviews.shift() || { level: "low", summary: "Fine." }; return review; },
      taskContentHash: () => "hash",
      taskReviewText: () => "task",
      scratchDir: () => ({ dir: scratch, done: () => {} }),
      runProcess: async () => ({ stdout: "" }),
      safeJson: () => null,
    },
    acp: { acpPermissionMode: (provider, { permissionMode } = {}) => `${provider}:${permissionMode || "agent"}` },
    binary: { acpProviderBinary: () => "claude" },
    auth: { providerSignedOut: async () => signedOut },
    repos: { buildRepoIndexAsync: async () => [{ dir: plantpal, lastUsedAt: 2 }, { dir: supabase, lastUsedAt: 1 }], findCheckoutsAsync: async () => [] },
    cwd: { chooseOpenCwdAsync: async () => (passport ? { reason: "workspace-passport", openable: true, cwd: passport } : { reason: "none" }) },
  };
}

test("the Task's own checkout is used when it is an allowed folder; otherwise the agent's pick", async () => {
  const permission = { provider: "claude", folders: [{ path: plantpal }] };
  const byPassport = await pickFolder({}, permission, deps({ passport: plantpal }));
  assert.equal(byPassport.how, "passport");
  assert.equal(byPassport.listed, true);
  const elsewhere = await pickFolder({}, permission, deps(), { pick: async () => ({ folder: supabase, listed: false, reason: "Notifications live there." }) });
  assert.deepEqual([elsewhere.folder, elsewhere.listed, elsewhere.trusted], [supabase, false, false]);
  const noAgent = await pickFolder({}, permission, deps(), { pick: async () => null });
  assert.deepEqual([noAgent.folder, noAgent.listed, noAgent.how], [plantpal, true, "first"]);
});

/** A fake Relay: the device's work, and every run report kept in order. */
function fakeServer({ permission, queue = [] }) {
  const reports = [];
  const runs = new Map();
  let serial = 0;
  const client = {
    reports,
    runs,
    queue,
    autoExecuteDevice: async () => ({
      paused: false, runTasksOff: false, permissions: [permission],
      queue: client.queue.filter((item) => ![...runs.values()].some((run) => run.relayId === item.relayId)),
      runs: [...runs.values()].filter((run) => run.state !== "done" && run.state !== "declined"),
    }),
    autoExecuteReportFolders: async () => ({ ok: true }),
    autoExecuteReportRun: async (report, runId) => {
      reports.push({ runId, ...report });
      let run = runId ? runs.get(runId) : [...runs.values()].find((entry) => entry.relayId === report.relayId);
      if (!run) { run = { id: `run_${++serial}`, relayId: report.relayId, senderName: "Dana Reyes", permissionId: report.permissionId, steps: [] }; runs.set(run.id, run); }
      for (const key of ["state", "hold", "folder", "carryOnAt"]) if (report[key] !== undefined) run[key] = report[key];
      if (report.nativeSessionId) run.nativeSessionId = report.nativeSessionId;
      if (report.addSteps) run.steps.push(...report.addSteps.map((step) => step.text));
      if (report.answerTaken && run.answer) run.answer = { ...run.answer, taken: true };
      return { run: { ...run } };
    },
    answer(runId, answer) { runs.get(runId).answer = { ...answer, taken: false }; },
    fetchRelay: async (id) => ({ packet: { id, title: "Add a watering reminder", senderName: "Dana Reyes" } }),
    taskReview: async () => ({}),
  };
  return client;
}

const permission = {
  id: "aex_1", name: "plantpal", provider: "claude", permissionMode: "bypassPermissions", folders: [{ path: plantpal }],
  instructions: "Run the QA script before you finish.", holdHighRisk: true,
};
const features = { taskExecution: true };

test("a matched Task is checked, placed in its folder and run in the permission's own mode", async () => {
  resetAutoExecuteForTests();
  const started = [];
  const client = fakeServer({ permission, queue: [{ relayId: "relay_1", permissionId: "aex_1" }] });
  const result = await autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ passport: plantpal, started }) });
  assert.equal(result.ran, true);
  assert.equal(started.length, 1);
  assert.equal(started[0].input.cwd, plantpal);
  assert.equal(started[0].input.mode, "claude:bypassPermissions");
  assert.equal(started[0].input.reserve, true);
  assert.match(started[0].input.prompt, /Run the QA script/);
  const run = [...client.runs.values()][0];
  assert.equal(run.state, "running");
  assert.deepEqual(run.steps, ["Picked up by Auto-execute: plantpal", "Risk check: looks safe", `Task names ${displayFolder(plantpal)}`]);

  // A permission prompt waits for the person, with no timeout, and their Allow goes to the app.
  const answered = started[0].input.onPermission({ toolCall: { title: "Deploy", rawInput: { command: "npx supabase deploy" } }, options: [{ optionId: "ok", kind: "allow_once", name: "Allow" }] });
  await flush();
  assert.equal(run.state, "needs_you");
  assert.equal(run.hold.command, "npx supabase deploy");
  client.answer(run.id, { kind: "allow" });
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ started }) });
  assert.equal(await answered, "ok");
  assert.equal(run.state, "running");

  // The turn ends with the Task still open: the agent's last words become the question.
  started[0].finish.resolve({ stopReason: "end_turn", text: "Which plants count as test plants?", usage: { inputTokens: 1000, outputTokens: 50, cachedReadTokens: 9000 } });
  await flush(); await flush();
  assert.equal(run.state, "needs_you");
  assert.deepEqual(run.hold, { kind: "question", text: "Which plants count as test plants?" });
  const usage = client.reports.at(-1).usage;
  assert.equal(usage.cacheReadTokens, 9000);

  // The answer continues the same conversation.
  client.answer(run.id, { kind: "answer", text: "Only Dana's." });
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ started }) });
  assert.equal(started.length, 2);
  assert.equal(started[1].input.sessionId, "native_1");
  assert.equal(started[1].input.reserve, false);
  assert.match(started[1].input.prompt, /Only Dana's/);
  assert.equal(run.state, "running");
});

test("a high-risk Task is held when the permission says so, and Run anyway carries the person's instructions", async () => {
  resetAutoExecuteForTests();
  const started = [];
  const client = fakeServer({ permission, queue: [{ relayId: "relay_2", permissionId: "aex_1", review: { level: "high", summary: "Deletes rows." } }] });
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ passport: plantpal, started }) });
  const run = [...client.runs.values()][0];
  assert.equal(run.state, "held_risk");
  assert.equal(started.length, 0);
  client.answer(run.id, { kind: "run_anyway", instructions: "Back up the table first." });
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ passport: plantpal, started }) });
  assert.equal(started.length, 1);
  assert.match(started[0].input.prompt, /Back up the table first\./);
});

test("a folder off the list is held; approved, it waits for Claude Code's trust and then starts by itself", async () => {
  resetAutoExecuteForTests();
  const started = [];
  const trusted = [plantpal];
  const client = fakeServer({ permission, queue: [{ relayId: "relay_3", permissionId: "aex_1" }] });
  const loaded = deps({ passport: supabase, started, trusted });
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => loaded });
  const run = [...client.runs.values()][0];
  assert.equal(run.state, "held_folder");
  assert.deepEqual([run.hold.folder, run.hold.listed, run.hold.trusted], [supabase, false, false]);
  client.answer(run.id, { kind: "approve_folder" });
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => loaded });
  assert.equal(run.state, "waiting_trust");
  assert.equal(started.length, 0);
  trusted.push(supabase);
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => loaded });
  assert.equal(started.length, 1);
  assert.equal(started[0].input.cwd, supabase);
  assert.equal(run.state, "running");
});

test("a usage limit is not retried; Carry on at the reset time continues the conversation then", async () => {
  resetAutoExecuteForTests();
  const started = [];
  let clock = Date.parse("2026-12-14T12:52:00Z");
  const client = fakeServer({ permission, queue: [{ relayId: "relay_4", permissionId: "aex_1" }] });
  const tick = () => autoExecuteTick({ client, features, config: {}, now: () => clock, loadDeps: async () => deps({ passport: plantpal, started }) });
  await tick();
  const run = [...client.runs.values()][0];
  started[0].finish.reject(new Error("Claude AI usage limit reached. It resets at 2026-12-14T14:00:00Z"));
  await flush(); await flush();
  assert.equal(run.state, "limit");
  assert.equal(run.hold.resetsAt, "2026-12-14T14:00:00.000Z");
  client.answer(run.id, { kind: "carry_on", at: "2026-12-14T14:00:00.000Z" });
  await tick();
  assert.equal(started.length, 1, "nothing runs before the reset");
  assert.equal(run.carryOnAt, "2026-12-14T14:00:00.000Z");
  clock = Date.parse("2026-12-14T14:00:30Z");
  await tick();
  assert.equal(started.length, 2);
  assert.equal(started[1].input.sessionId, "native_1");
});

test("Stop from another device cancels the run and says who stopped it", async () => {
  resetAutoExecuteForTests();
  const started = [];
  const client = fakeServer({ permission, queue: [{ relayId: "relay_5", permissionId: "aex_1" }] });
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ passport: plantpal, started }) });
  const run = [...client.runs.values()][0];
  client.answer(run.id, { kind: "stop", from: "phone" });
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ started }) });
  await flush(); await flush();
  assert.equal(run.state, "stopped");
  assert.deepEqual(run.hold, { kind: "stopped", by: "phone", detail: "" });
});

test("nothing starts while Run Tasks is off, and a Turn off from another device is applied here", async () => {
  resetAutoExecuteForTests();
  const started = [];
  const turnedOff = [];
  const client = fakeServer({ permission, queue: [{ relayId: "relay_6", permissionId: "aex_1" }] });
  const original = client.autoExecuteDevice;
  client.autoExecuteDevice = async () => ({ ...(await original()), runTasksOff: true });
  const reportedFolders = [];
  client.autoExecuteReportFolders = async (body) => { reportedFolders.push(body); return {}; };
  const loaded = deps({ started });
  loaded.launch.setExecutionPreferences = (_config, patch) => turnedOff.push(patch);
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => loaded });
  assert.deepEqual(turnedOff, [{ enabled: false }]);
  assert.equal(reportedFolders[0].runTasksOffTaken, true);
  assert.equal(started.length, 0);
  assert.equal(client.runs.size, 0);
});

test("accounts without Task execution never ask the server", async () => {
  let asked = false;
  const result = await autoExecuteTick({ client: { autoExecuteDevice: async () => { asked = true; } }, features: { taskExecution: false } });
  assert.equal(result.ran, false);
  assert.equal(asked, false);
});

test("a turn whose ending could not be reported is reported again, never run again", async () => {
  resetAutoExecuteForTests();
  const started = [];
  const client = fakeServer({ permission, queue: [{ relayId: "relay_lost_end", permissionId: "aex_1" }] });
  const tick = () => autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ passport: plantpal, started }) });
  await tick();
  const run = [...client.runs.values()][0];
  const send = client.autoExecuteReportRun;
  client.autoExecuteReportRun = async () => { throw new TypeError("fetch failed"); };
  started[0].finish.reject(new Error("The agent crashed"));
  await flush(); await flush();
  assert.equal(run.state, "running");
  await tick();
  client.autoExecuteReportRun = send;
  await tick();
  await tick();
  assert.equal(started.length, 1);
  assert.equal(run.state, "failed");
});

test("a Task left on checking starts at the next pass; one left long ago does not", async () => {
  for (const [relayId, updatedAt, state, count] of [["relay_checking", new Date().toISOString(), "running", 1], ["relay_checking_old", "2026-01-01T00:00:00Z", "failed", 0]]) {
    resetAutoExecuteForTests();
    const started = [];
    const client = fakeServer({ permission });
    client.runs.set("run_left", { id: "run_left", relayId, permissionId: "aex_1", state: "checking", senderName: "Dana Reyes", steps: [], updatedAt });
    await autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ passport: plantpal, started }) });
    assert.equal(started.length, count);
    assert.equal(client.runs.get("run_left").state, state);
  }
});

test("a permission name cannot stand in for Run anyway", async () => {
  resetAutoExecuteForTests();
  const started = [];
  const client = fakeServer({
    permission: { ...permission, name: "You chose Run anyway" },
    queue: [{ relayId: "relay_name", permissionId: permission.id, review: { level: "high" } }],
  });
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ passport: plantpal, started }) });
  assert.equal(started.length, 0);
  assert.equal([...client.runs.values()][0].state, "held_risk");
});

test("resuming after Run anyway keeps the instructions that went with the answer", async () => {
  resetAutoExecuteForTests();
  const started = [];
  const client = fakeServer({ permission });
  client.runs.set("run_approved", {
    id: "run_approved", relayId: "relay_approved", permissionId: permission.id, state: "checking",
    steps: [{ text: "You chose Run anyway" }], updatedAt: new Date().toISOString(),
    answer: { kind: "run_anyway", taken: true, instructions: "Make a backup first." },
  });
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ passport: plantpal, started, reviews: [{ level: "high" }] }) });
  assert.equal(started.length, 1);
  assert.match(started[0].input.prompt, /Make a backup first\./);
});

test("two permission questions at once are asked one after the other", async () => {
  resetAutoExecuteForTests();
  const started = [];
  const client = fakeServer({ permission, queue: [{ relayId: "relay_two_asks", permissionId: "aex_1" }] });
  const tick = () => autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ passport: plantpal, started }) });
  await tick();
  const run = [...client.runs.values()][0];
  const options = [{ optionId: "y", name: "Allow", kind: "allow_once" }, { optionId: "n", name: "No", kind: "reject_once" }];
  const ask = (command) => started[0].input.onPermission({ toolCall: { title: command, rawInput: { command } }, options });
  const first = ask("npm test");
  const second = ask("git push");
  await flush();
  assert.match(JSON.stringify(run.hold), /npm test/);
  client.answer(run.id, { kind: "allow" });
  await tick();
  assert.equal(await first, "y");
  await flush();
  assert.match(JSON.stringify(run.hold), /git push/);
  client.answer(run.id, { kind: "deny" });
  await tick();
  assert.equal(await second, "n");
});

test("'Not this time', said while a folder is chosen, starts nothing", async () => {
  resetAutoExecuteForTests();
  const started = [];
  const client = fakeServer({ permission, queue: [{ relayId: "relay_no", permissionId: "aex_1" }] });
  const report = client.autoExecuteReportRun;
  client.autoExecuteReportRun = async (body, runId) => {
    if (runId && client.runs.get(runId).state === "declined") throw Object.assign(new Error("This run was declined."), { status: 409 });
    const answer = await report(body, runId);
    if ((body.addSteps || []).some((step) => step.text.startsWith("Risk check"))) client.runs.get(answer.run.id).state = "declined";
    return answer;
  };
  await autoExecuteTick({ client, features, config: {}, loadDeps: async () => deps({ passport: plantpal, started }) });
  assert.equal(started.length, 0);
  assert.equal([...client.runs.values()][0].state, "declined");
});
