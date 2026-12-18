import test from "node:test";
import assert from "node:assert/strict";
import { runTaskOperation, TASK_RUN_OFF_MESSAGE, QUEUED_TOO_LONG_MESSAGE, workspaceKey, signedOutMessage, signInFailedMessage } from "../src/task-run-remote.js";
import { runSessionDirectoryOnce } from "../src/session-controller.js";

// A computer with Claude Code and Codex, a background runner that records
// what it was asked, and a fake of the on-disk record of background runs.
function harness({ enabled = true, providers = [{ provider: "claude", label: "Claude Code" }, { provider: "codex", label: "Codex", binary: "codex" }], choices,
  untrusted = [], phase = "prepared", taskState = { state: "open" }, prior = null, live = false, startError = null, signedOut = [] } = {}) {
  const evidence = [];
  const remembered = [];
  const calls = { background: [], followed: [], continued: [], removed: 0, signInChecks: [] };
  const runs = new Map(prior ? [[prior.taskId, prior]] : []);
  const load = async () => ({
    executionRecord: () => ({ phase }),
    signedOut: async (provider) => { calls.signInChecks.push(provider); return signedOut.includes(provider); },
    remoteExecutionPrompt: (packet, id, session) => `background prompt for ${id} in ${session.cwd}`,
    startHeadlessTaskRun: async (input) => {
      calls.background.push(input);
      if (startError) throw startError;
      return { nativeId: "native_1", done: new Promise(() => {}) };
    },
    launch: {
      executionEnabled: () => enabled,
      nativeProviders: () => providers,
      executionPreferences: () => ({}),
      setExecutionPreferences: (_config, patch) => remembered.push(patch),
      claudeWorkspaceTrusted: (cwd) => !untrusted.includes(cwd),
    },
    workspace: {
      workspaceChoices: choices || (({ providers: offered }) => ({
        auto: { provider: offered[0].provider, cwd: "C:/work/relay", name: "relay" },
        suggested: null,
        options: [],
      })),
      rememberWorkspaceChoice: (_preferences, chosen) => ({ provider: chosen.provider, cwd: chosen.cwd }),
      workspaceName: (cwd) => cwd.split("/").pop(),
    },
    background: {
      taskRunState: async () => taskState,
      readBackgroundRun: (id) => runs.get(id) || null,
      writeBackgroundRun: (run) => { runs.set(run.taskId, run); return run; },
      removeBackgroundRun: (id) => { calls.removed += 1; runs.delete(id); },
      liveBackgroundRun: () => live,
      followBackgroundRun: (input) => { calls.followed.push(input); return Promise.resolve("followed"); },
      continueBackgroundRun: (input) => { calls.continued.push(input); return Promise.resolve("continued"); },
      CONTINUE_FROM_PHONE_PROMPT: "carry on",
    },
  });
  const recordEvidence = async (_client, id, token, state, result = {}, error) => { evidence.push({ id, token, state, result, error }); };
  const client = { fetchRelay: async () => ({ packet: { id: "relay_task", title: "Fix it", sender: { name: "David Kariuki" } } }) };
  return { evidence, remembered, calls, load, recordEvidence, client, runs };
}

const operation = (input = {}, extra = {}) => ({ id: "sop_1", kind: "start", input: { provider: "claude", taskRelayId: "relay_task", ...input }, ...extra });
const run = (h, input, extra = {}, op = {}) => runTaskOperation(h.client, operation(input, op), "tok", { load: h.load, recordEvidence: h.recordEvidence, config: {}, ...extra });

test("only a start operation that names a Task is a remote Task run", async () => {
  const h = harness();
  assert.equal(await runTaskOperation(h.client, { id: "sop_x", kind: "start", input: { relayMessageId: "relay_1" } }, "tok", { load: h.load, recordEvidence: h.recordEvidence, config: {} }), false);
  assert.equal(await runTaskOperation(h.client, { id: "sop_x", kind: "send", input: { taskRelayId: "relay_1" } }, "tok", { load: h.load, recordEvidence: h.recordEvidence, config: {} }), false);
  assert.deepEqual(h.evidence, []);
});

test("every phone run goes straight to the background, in the folder Execute would use, and is followed", async () => {
  const h = harness();
  assert.equal(await run(h), true);
  assert.equal(h.calls.background.length, 1);
  const started = h.calls.background[0];
  assert.deepEqual([started.provider, started.cwd, started.reserve, started.sessionId], ["claude", "C:/work/relay", true, undefined]);
  assert.equal(started.prompt, "background prompt for relay_task in C:/work/relay");
  assert.deepEqual(h.remembered, [{ provider: "claude", cwd: "C:/work/relay" }], "the choice is remembered as an Execute choice");
  assert.equal(h.evidence.length, 1);
  assert.equal(h.evidence[0].state, "completed");
  assert.equal(h.evidence[0].result.output.message, "Running in the background in Claude Code in relay. Claude Code will have the conversation when it finishes.");
  assert.equal(h.evidence[0].result.output.background, true);
  const recorded = h.runs.get("relay_task");
  assert.deepEqual([recorded.nativeId, recorded.provider, recorded.attempts, recorded.state, recorded.operationId], ["native_1", "claude", 1, "running", "sop_1"]);
  assert.equal(h.calls.followed.length, 1, "how it ends is followed");
});

test("Codex runs in the background too, when the person picked it on the phone", async () => {
  const h = harness();
  await run(h, { provider: "codex", taskAppChosen: true });
  assert.equal(h.calls.background[0].provider, "codex");
  assert.equal(h.evidence[0].result.output.message, "Running in the background in Codex in relay. Codex will have the conversation when it finishes.");
});

test("a remote run says why it could not start", async () => {
  const off = harness({ enabled: false });
  await run(off);
  assert.deepEqual(off.evidence.map((entry) => [entry.state, entry.error]), [["failed", TASK_RUN_OFF_MESSAGE]]);

  const missing = harness({ providers: [{ provider: "claude", label: "Claude Code" }] });
  await run(missing, { provider: "codex", taskAppChosen: true });
  assert.match(missing.evidence[0].error, /Codex is not installed/);

  const nowhere = harness({ choices: () => ({ auto: null, suggested: null, options: [] }) });
  await run(nowhere);
  assert.match(nowhere.evidence[0].error, /no folder to offer for this Task/);

  const elsewhere = harness({ startError: new Error("This Task was started somewhere else, so it was not run again.") });
  await run(elsewhere);
  assert.deepEqual([elsewhere.evidence[0].state, elsewhere.evidence[0].error], ["failed", "This Task was started somewhere else, so it was not run again."]);
  assert.equal(elsewhere.runs.size, 0, "nothing recorded for a run that never started");
});

test("a signed-out app is said at once and nothing runs, before any folder question", async () => {
  // Dino's Task, 2026-12-14: Claude Code's command-line login was signed out,
  // the run failed at once, and the phone said it was running.
  const h = harness({ signedOut: ["claude"] });
  await run(h);
  assert.deepEqual(h.evidence.map((entry) => [entry.state, entry.error]), [["failed", signedOutMessage("claude")]]);
  assert.match(signedOutMessage("claude"), /^Claude Code is signed out on this computer, so nothing ran. .*type \/login/);
  assert.equal(h.calls.background.length, 0);
  assert.equal(h.runs.size, 0);

  const chosen = harness({ signedOut: ["claude"], choices: () => ({ auto: null, suggested: null, options: [{ provider: "claude", cwd: "C:/work/relay", name: "relay" }] }) });
  await run(chosen, { taskAppChosen: true });
  assert.equal(chosen.evidence[0].error, signedOutMessage("claude"), "an app picked on the phone is checked before the folder list");

  const again = harness({ signedOut: ["claude"], prior: { taskId: "relay_task", provider: "claude", cwd: "C:/work/relay", nativeId: "native_0", attempts: 3, state: "failed" } });
  await run(again);
  assert.equal(again.evidence[0].error, signedOutMessage("claude"));
  assert.equal(again.calls.continued.length, 0, "carrying on is refused too");

  const fine = harness();
  await run(fine, { taskAppChosen: true });
  assert.deepEqual(fine.calls.signInChecks, ["claude"], "asked once per app");
  assert.equal(fine.calls.background.length, 1);
});

// The app's own login on this computer, waiting for the phone. `finish` is the
// command exiting; a submitted code finishes it, or fails it when `rejects`.
function phoneSignIn(h, { provider = "claude", rejects = null, onWait = () => {} } = {}) {
  const calls = { submitted: [], cancelled: 0, begun: [], leases: 0 };
  let resolve, reject;
  const completion = new Promise((yes, no) => { resolve = yes; reject = no; });
  completion.catch(() => {});
  const attempt = {
    id: "pa_1", provider, completion,
    challenge: Promise.resolve({ kind: "provider_auth", authId: "pa_1", provider }),
    submit: (envelope) => { calls.submitted.push(envelope); if (rejects) reject(new Error(rejects)); else resolve({ ok: true }); },
    cancel: () => { calls.cancelled += 1; },
  };
  const load = async () => ({ ...(await h.load()), beginSignIn: (id) => { calls.begun.push(id); return attempt; } });
  let polls = 0;
  const wait = async () => { polls += 1; await onWait(polls, { resolve, reject }); };
  h.client.renewSessionOperationLease = async () => {
    calls.leases += 1;
    if (calls.leases === 1) throw new Error("network");
    if (calls.leases === 2) return { leaseExpiresAt: "x", providerAuthSubmission: { authId: "pa_old", envelope: "old" } };
    return { leaseExpiresAt: "x", providerAuthSubmission: { authId: "pa_1", envelope: "sealed" } };
  };
  return { calls, options: { load, wait } };
}

test("a phone that can sign in finishes a signed-out app's sign-in, and the same run carries on", async () => {
  const h = harness({ signedOut: ["claude"] });
  const phone = phoneSignIn(h);
  await run(h, { taskAppChosen: true, taskPhoneSignIn: true }, phone.options);
  assert.deepEqual(h.evidence.map((entry) => [entry.state, Object.keys(entry.result.output || {})[0]]),
    [["handed_off", "providerAuth"], ["handed_off", "signedIn"], ["completed", "message"]]);
  assert.deepEqual(phone.calls.submitted, ["sealed"], "a dropped poll is retried and an older sign-in's code is ignored");
  assert.equal(h.calls.background.length, 1);
  assert.deepEqual([phone.calls.begun, phone.calls.cancelled], [["claude"], 0], "signed in once for the whole run");

  const again = harness({ signedOut: ["claude"], prior: { taskId: "relay_task", provider: "claude", cwd: "C:/work/relay", nativeId: "native_0", attempts: 3, state: "failed" } });
  await run(again, { taskPhoneSignIn: true }, phoneSignIn(again).options);
  assert.equal(again.calls.continued.length, 1, "a run the sign-out cut off carries on in its conversation");
});

test("Codex finishes on its own page, with no code to send back", async () => {
  const h = harness({ signedOut: ["codex"] });
  const phone = phoneSignIn(h, { provider: "codex", onWait: (polls, { resolve }) => { if (polls === 2) resolve({ ok: true }); } });
  await run(h, { provider: "codex", taskAppChosen: true, taskPhoneSignIn: true }, phone.options);
  assert.equal(phone.calls.leases, 0);
  assert.equal(h.calls.background[0].provider, "codex");
});

test("a sign-in that fails, or is no longer wanted, runs nothing and says why", async () => {
  const wrong = harness({ signedOut: ["claude"] });
  const refused = phoneSignIn(wrong, { rejects: "Claude Code sign-in was cancelled or did not complete." });
  await run(wrong, { taskPhoneSignIn: true }, refused.options);
  assert.deepEqual([wrong.evidence.at(-1).state, wrong.evidence.at(-1).error], ["failed", signInFailedMessage("claude", "")]);
  assert.equal(wrong.calls.background.length, 0);
  assert.match(signInFailedMessage("claude", "Claude Code sign-in expired before it completed."), /in time/);
  assert.match(signInFailedMessage("claude", "sign-in completed without the required subscription."), /no Claude subscription/);

  // Device execution turned off while the phone was signing in.
  const state = { enabled: true };
  const off = harness({ signedOut: ["claude"] });
  const stopped = phoneSignIn(off, { onWait: () => { state.enabled = false; } });
  const load = async () => { const loaded = await stopped.options.load(); return { ...loaded, launch: { ...loaded.launch, executionEnabled: () => state.enabled } }; };
  await run(off, { taskPhoneSignIn: true }, { ...stopped.options, load });
  assert.equal(off.evidence.at(-1).error, TASK_RUN_OFF_MESSAGE);
  assert.deepEqual([stopped.calls.cancelled, stopped.calls.submitted.length, off.calls.background.length], [1, 0, 0]);

  // The Task was finished somewhere else meanwhile.
  const taskState = { state: "open" };
  const finished = harness({ signedOut: ["claude"], taskState });
  await run(finished, { taskPhoneSignIn: true }, phoneSignIn(finished, { onWait: () => { taskState.state = "done"; } }).options);
  assert.match(finished.evidence.at(-1).error, /already finished/);
  assert.equal(finished.calls.background.length, 0);
});

test("a run asked for while the computer was offline starts when it is back, unless that was over a day ago", async () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const recent = harness();
  await run(recent, {}, { now: () => now }, { createdAt: "2026-12-12T08:00:00Z" });
  assert.equal(recent.calls.background.length, 1);
  const old = harness();
  await run(old, {}, { now: () => now }, { createdAt: "2026-12-10T08:00:00Z" });
  assert.equal(old.calls.background.length, 0);
  assert.deepEqual([old.evidence[0].state, old.evidence[0].error], ["failed", QUEUED_TOO_LONG_MESSAGE]);
});

test("a finished Task, or one already given to an app here, never runs again", async () => {
  const done = harness({ taskState: { state: "done" } });
  await run(done);
  assert.equal(done.calls.background.length, 0);
  assert.match(done.evidence[0].error, /already finished/);

  const inApp = harness({ phase: "accepted" });
  await run(inApp);
  assert.equal(inApp.calls.background.length, 0);
  assert.match(inApp.evidence[0].error, /already started in an app on this computer/);
});

test("running a Task again carries on the conversation this computer ran it in, never a second one", async () => {
  const prior = { taskId: "relay_task", provider: "codex", cwd: "C:/work/site", nativeId: "native_old", attempts: 1, state: "ended", title: "Fix it" };
  const h = harness({ prior, taskState: { state: "stopped" } });
  await run(h);
  assert.equal(h.calls.background.length, 0, "no new conversation");
  assert.equal(h.calls.continued.length, 1);
  assert.equal(h.calls.continued[0].run.nativeId, "native_old");
  assert.equal(h.calls.continued[0].prompt, "carry on");
  assert.match(h.evidence[0].result.output.message, /^Carrying on in the background in Codex in site, in the same conversation as before/);

  const running = harness({ prior: { ...prior, state: "running" }, live: true });
  await run(running);
  assert.equal(running.calls.continued.length, 0);
  assert.equal(running.evidence[0].result.output.message, "Already running in the background in Codex in site.");

  // Recorded as running, but this process is not running it (it died): carry on.
  const orphaned = harness({ prior: { ...prior, state: "running" }, live: false });
  await run(orphaned);
  assert.equal(orphaned.calls.continued.length, 1);
});

// Where Execute would ask on this computer, the phone is asked instead.
const offer = ({ providers: offered }) => ({
  auto: null,
  suggested: null,
  options: offered.flatMap((app) => [
    { provider: app.provider, cwd: "C:/work/relay", name: "relay", why: "Last used for David's Tasks" },
    { provider: app.provider, cwd: "C:/work/site", name: "site", why: "" },
  ]),
});

test("a Task that does not settle the folder runs nothing and offers Execute's list, without paths", async () => {
  const h = harness({ choices: offer });
  await run(h);
  assert.equal(h.calls.background.length, 0, "nothing was chosen, so nothing ran");
  assert.deepEqual(h.remembered, []);
  assert.equal(h.evidence.length, 1);
  assert.equal(h.evidence[0].state, "completed");
  const output = h.evidence[0].result.output;
  assert.equal(output.needsFolder, true);
  assert.deepEqual(output.options.map((option) => [option.provider, option.app, option.name]), [
    ["claude", "Claude Code", "relay"], ["claude", "Claude Code", "site"], ["codex", "Codex", "relay"], ["codex", "Codex", "site"],
  ]);
  assert.equal(output.options[0].why, "Last used for David's Tasks");
  assert.match(output.options[0].key, /^[a-f0-9]{24}$/);
  assert.equal(new Set(output.options.map((option) => option.key)).size, 4, "each app-and-folder pair has its own key");
  assert.equal(JSON.stringify(output).includes("C:/work"), false, "no path leaves this computer");
});

test("a folder Claude Code has not trusted is listed, marked, and never run there", async () => {
  const listed = harness({ choices: offer, untrusted: ["C:/work/site"] });
  await run(listed);
  const options = listed.evidence[0].result.output.options;
  assert.deepEqual(options.map((option) => [option.provider, option.name, option.untrusted === true]), [
    ["claude", "relay", false], ["claude", "site", true], ["codex", "relay", false], ["codex", "site", false],
  ], "only Claude Code has folder trust");

  const picked = harness({ choices: offer, untrusted: ["C:/work/site"] });
  await run(picked, { taskWorkspaceKey: workspaceKey({ provider: "claude", cwd: "C:/work/site" }) });
  assert.equal(picked.calls.background.length, 0, "a pick of an untrusted folder runs nothing");
  assert.equal(picked.evidence[0].result.output.needsFolder, true);

  // The folder the Task names is untrusted: the phone hears so before anything runs.
  const auto = harness({ untrusted: ["C:/work/relay"] });
  await run(auto);
  assert.equal(auto.calls.background.length, 0);
  const output = auto.evidence[0].result.output;
  assert.equal(output.untrustedPick, "relay");
  assert.deepEqual(output.options.map((option) => [option.name, option.untrusted]), [["relay", true]]);
});

test("the folder picked on the phone runs the Task, and only if this computer still offers it", async () => {
  const key = workspaceKey({ provider: "codex", cwd: "C:/work/site" });
  const h = harness({ choices: offer });
  await run(h, { provider: "codex", taskAppChosen: true, taskWorkspaceKey: key });
  assert.deepEqual([h.calls.background[0].provider, h.calls.background[0].cwd], ["codex", "C:/work/site"]);
  assert.deepEqual(h.remembered, [{ provider: "codex", cwd: "C:/work/site" }]);

  const stale = harness({ choices: offer });
  await run(stale, { taskWorkspaceKey: workspaceKey({ provider: "claude", cwd: "C:/elsewhere" }) });
  assert.equal(stale.calls.background.length, 0, "a pick that is not on offer runs nothing");
  assert.equal(stale.evidence[0].result.output.needsFolder, true, "and the phone is asked again");

  const settled = harness();
  await run(settled, { taskWorkspaceKey: workspaceKey({ provider: "claude", cwd: "C:/elsewhere" }) });
  assert.equal(settled.calls.background.length, 0, "a key is never swapped for the folder Execute would use");
  assert.equal(settled.evidence[0].result.output.needsFolder, true);
});

test("Execute on this computer never runs a Task in the background", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/native-task-execute.js", import.meta.url), "utf8");
  assert.equal(/task-run-headless|startAcpRun|startHeadlessTaskRun/.test(source), false);
});

test("with device execution off, a queued Task run is refused at once with the reason", async () => {
  const recorded = [];
  const client = {
    sessionControllerInbox: async () => ({ operations: [operation()] }),
    claimSessionOperation: async (id) => ({ operation: { id }, claimToken: "tok" }),
    recordSessionOperationEvidence: async (id, body) => { recorded.push({ id, ...body }); return {}; },
    publishSessionObservations: async () => ({ sessions: [] }),
  };
  await runSessionDirectoryOnce({ client, discover: async () => [], controller: () => ({}), executionAllowed: () => false });
  assert.deepEqual(recorded.map((entry) => [entry.id, entry.state, entry.error]), [["sop_1", "failed", TASK_RUN_OFF_MESSAGE]]);
});

test("in tasks-only mode the controller ignores other operations and does not scan sessions", async () => {
  let scanned = false;
  let published = null;
  const claimed = [];
  const client = {
    sessionControllerInbox: async () => ({ operations: [{ id: "sop_agent", kind: "start", input: { agentRunRelayId: "relay_run" } }] }),
    claimSessionOperation: async (id) => { claimed.push(id); return { terminal: true }; },
    publishSessionObservations: async (observations) => { published = observations; return { sessions: [] }; },
  };
  await runSessionDirectoryOnce({ client, discover: async () => { scanned = true; return [{}]; }, controller: () => ({}), executionAllowed: () => true, tasksOnly: true });
  assert.equal(scanned, false);
  assert.deepEqual(published, []);
  assert.deepEqual(claimed, []);
});

test("a Task run from the phone is claimed before this computer scans its sessions", async () => {
  // The phone is waiting: a scan of every local session (seconds on a busy
  // laptop) must not come first.
  const calls = [];
  const client = {
    sessionControllerInbox: async () => ({ operations: [operation()] }),
    claimSessionOperation: async (id) => { calls.push(`claim ${id}`); return { terminal: true }; },
    publishSessionObservations: async () => { calls.push("publish"); return { sessions: [] }; },
  };
  await runSessionDirectoryOnce({ client, discover: async () => { calls.push("discover"); return []; }, controller: () => ({}), executionAllowed: () => true });
  assert.deepEqual(calls, ["claim sop_1", "discover", "publish"]);
});
