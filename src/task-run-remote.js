import { createHash } from "node:crypto";
import { readConfig } from "./config.js";
import { savedInstructionsBlock, savedTaskInstructions } from "./task-instructions.js";

// A Task someone asked this computer to run from another of their devices
// (Relay Mobile's "Run on computer"). Nobody is at this computer, so every
// such run goes straight to the background (task-run-headless.js), Claude and
// Codex alike, and the conversation is handed to the desktop app when the run
// ends. The desktop apps cannot be relied on to start a Task with nobody
// there: Claude holds a pushed Task while Remote Control is on for all
// sessions, drops Bypass permissions to Accept edits in a conversation it did
// not open itself (Shane's phone Task, 2026-11-10, waited 20 minutes), and
// Codex may still be opening. A background run is what reliably runs (Shane,
// 2026-12-12: "I'd rather have it run in a headless CLI session than fail to
// run").
//
// What stays as Execute does it here:
// - device execution must already be on here; consent is never asked;
// - the folder is used without asking only where Execute would not ask (the
//   Task names exactly one checkout here, with a known app). Otherwise the
//   computer answers with Execute's short list, the person picks one on the
//   phone, and the pick comes back as a second run, honoured only if it was
//   offered (by an opaque key, never a path);
// - Claude's folder trust is never stepped around. A folder Claude Code has
//   not trusted is still listed, marked, so the phone says so before anything
//   is sent, and it is never run there;
// - the server reserves the Task for the run, refusing if anything else
//   started it, so a Task never runs twice.
// A run that ends, is cut off, or fails is followed by task-run-background.js,
// which tells this computer's owner (never the Task's sender) how it ended,
// and picks up a run a restart cut off. Running the Task again from the phone
// continues that same conversation.
// A signed-out app does not end the run when the phone can sign in (Shane,
// 2026-12-18, after Dino's phone said "Claude Code is signed out on this
// computer" with nothing to press): the app's own sign-in starts here, the
// phone finishes it, and the run carries on. The login stays on this computer;
// Claude's one-time code arrives sealed to a key only this process holds.
// Execute on this computer runs a Claude Task the same way (Shane, 2026-12-18:
// task-run-here.js); a Codex one still runs in Codex's app.

export const TASK_RUN_OFF_MESSAGE = "Device execution is off on this computer. Turn it on in Relay there (run Execute on a Task once), then try again.";
// A run asked for while this computer was offline starts when it is back,
// unless that is so much later that it would surprise the person.
export const QUEUED_RUN_MAX_AGE_MS = 24 * 60 * 60_000;
/**
 * A background run signs in with the app's command-line login, which can be
 * signed out while the desktop app (which signs in its own conversations)
 * still works. Said before anything runs, instead of a run that fails at once.
 */
export function signedOutMessage(provider) {
  const app = appLabel(provider);
  const terminal = provider === "codex" ? "run codex login in a terminal" : "run claude in a terminal and type /login";
  return `${app} is signed out on this computer, so nothing ran. Sign in there (in Relay, open You › Your AIs and choose Sign in under ${app}, or ${terminal}), then run the Task again. The desktop app's own sign-in is separate.`;
}
// How often a waiting sign-in looks for the phone's code. The lease renewal
// that carries it also keeps this run claimed here.
const SIGN_IN_POLL_MS = 2_000;

/** Why a sign-in from the phone did not finish, as the phone shows it. */
export function signInFailedMessage(provider, error) {
  const app = appLabel(provider);
  const said = String(error?.message || error || "");
  if (/without the required subscription/i.test(said)) return `That account has no ${provider === "codex" ? "ChatGPT" : "Claude"} subscription, which ${app} needs to run Tasks. Nothing ran. Run the Task again and sign in with another account.`;
  if (/expired/i.test(said)) return `Nobody finished signing in to ${app} in time, so nothing ran. Run the Task again for a new sign-in.`;
  return `Signing in to ${app} did not work, so nothing ran. ${provider === "codex" ? "" : "The code may have been incomplete or too old. "}Run the Task again for a new sign-in.`;
}

/**
 * Sign `provider` in on this computer with the phone's help: publish the
 * app's own sign-in on the run, hand Claude's returned code to the waiting
 * command, and return once the app says it is signed in. Throws when it does
 * not, or when Device execution is turned off meanwhile.
 */
async function signInFromPhone({ client, operation, claimToken, provider, recordEvidence, begin, allowed = () => true, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const attempt = begin(provider);
  const finished = attempt.completion.then(() => ({ done: true }), (error) => ({ done: true, error }));
  try {
    const challenge = await attempt.challenge;
    if (challenge) {
      await recordEvidence(client, operation.id, claimToken, "handed_off", { output: { providerAuth: challenge } });
      let submitted = false;
      while (true) {
        const next = await Promise.race([finished, wait(SIGN_IN_POLL_MS)]);
        if (next?.done) break;
        if (!allowed()) throw new Error(TASK_RUN_OFF_MESSAGE);
        if (provider !== "claude" || submitted) continue;
        let lease;
        try { lease = await client.renewSessionOperationLease(operation.id, claimToken); }
        catch (error) {
          // A dropped call is tried again; a refused one means the run is no longer ours.
          if (error?.status === 404 || error?.status === 409) throw error;
          continue;
        }
        const submission = lease?.providerAuthSubmission;
        if (submission?.authId !== attempt.id) continue;
        submitted = true;
        try { attempt.submit(submission.envelope); }
        catch (error) {
          // Another run waiting on this same sign-in already handed its code over.
          if (!/not waiting/i.test(String(error?.message))) throw error;
        }
      }
    }
    const result = await finished;
    if (result.error) throw result.error;
  } catch (error) {
    attempt.cancel();
    throw error;
  }
  await recordEvidence(client, operation.id, claimToken, "handed_off", { output: { signedIn: true } });
}

export const QUEUED_TOO_LONG_MESSAGE = "This was asked for more than a day ago, while this computer was offline, so it did not start. Run it again if you still want it.";
// Execution-record phases after which the Task may be in an app conversation.
const SENT_PHASES = new Set(["submitting", "uncertain", "accepted"]);

/** An offered app-and-folder pair, named without revealing its path. */
export function workspaceKey(option) {
  return createHash("sha256").update(`${option.provider}\n${String(option.cwd || "").toLowerCase()}`).digest("hex").slice(0, 24);
}

function appLabel(provider) {
  return provider === "codex" ? "Codex" : "Claude Code";
}

/**
 * Run the Task named by a claimed session operation. Returns false for any
 * other operation. Records "completed" with what happened, or "failed" with
 * the reason, so the phone that asked can say so to the person who asked.
 */
export async function runTaskOperation(client, operation, claimToken, {
  log = () => {},
  recordEvidence,
  config = readConfig(),
  load = async () => {
    const [execute, launch, workspace, headless, background, auth] = await Promise.all([
      import("./native-task-execute.js"),
      import("./native-task-launch.js"),
      import("./native-task-workspace.js"),
      import("./task-run-headless.js"),
      import("./task-run-background.js"),
      import("./provider-auth.js"),
    ]);
    return {
      executionRecord: execute.executionRecord,
      remoteExecutionPrompt: execute.remoteExecutionPrompt,
      ownerInstructionsBlock: execute.ownerInstructionsBlock,
      startHeadlessTaskRun: headless.startHeadlessTaskRun,
      launch,
      workspace,
      background,
      signedOut: (provider) => auth.providerSignedOut(provider),
      beginSignIn: (provider) => auth.beginRemoteProviderAuth(provider),
    };
  },
  now = Date.now,
  // Receives the follow of a run that started, which outlives this call.
  onRun = () => {},
  wait,
} = {}) {
  const taskId = String(operation.input?.taskRelayId || "");
  // What the person typed on their phone before running it, for the agent only.
  const instructions = String(operation.input?.taskInstructions || "");
  if (operation.kind !== "start" || !taskId) return false;
  const loaded = await load();
  const { launch, workspace, background } = loaded;
  const fail = (message) => recordEvidence(client, operation.id, claimToken, "failed", {}, message);
  if (!launch.executionEnabled(config)) { await fail(TASK_RUN_OFF_MESSAGE); return true; }
  const asked = Date.parse(operation.createdAt || "");
  if (Number.isFinite(asked) && now() - asked > QUEUED_RUN_MAX_AGE_MS) { await fail(QUEUED_TOO_LONG_MESSAGE); return true; }

  const wantedApp = operation.input?.taskAppChosen === true ? operation.input?.provider : "";
  const finish = (message, chosen, extra = {}) => recordEvidence(client, operation.id, claimToken, "completed", {
    output: { message, app: chosen?.provider || "", folder: chosen?.cwd ? workspace.workspaceName(chosen.cwd) : "", waiting: false, background: true, ...extra },
  });
  // The conversation the run continues, and how it is followed afterwards.
  const start = (run, prompt) => loaded.startHeadlessTaskRun({
    client, taskId, operationId: run.operationId || operation.id, provider: run.provider, cwd: run.cwd, packet: { title: run.title },
    sessionId: run.nativeId, prompt, allowed: () => launch.executionEnabled(config), log, reserve: false,
  });
  // Asked at most once per app in this call; a check that cannot tell lets the run go ahead.
  const checked = new Map();
  const signedOut = (provider) => {
    if (!loaded.signedOut) return Promise.resolve(false);
    if (!checked.has(provider)) checked.set(provider, Promise.resolve().then(() => loaded.signedOut(provider)).catch(() => false));
    return checked.get(provider);
  };
  const readState = async () => {
    const state = await background.taskRunState(client, taskId);
    if (state?.state !== "done" && state?.state !== "closed") return true;
    background.removeBackgroundRun(taskId);
    await fail("This Task is already finished, so nothing ran.");
    return false;
  };
  // True when the app can run. Otherwise the phone has been told why not.
  const ready = async (provider) => {
    if (!await signedOut(provider)) return true;
    if (operation.input?.taskPhoneSignIn !== true || !loaded.beginSignIn) { await fail(signedOutMessage(provider)); return false; }
    try {
      await signInFromPhone({ client, operation, claimToken, provider, recordEvidence, begin: loaded.beginSignIn, allowed: () => launch.executionEnabled(config), ...(wait ? { wait } : {}) });
    } catch (error) {
      log(`remote Task run ${taskId}: ${provider} sign-in from the phone: ${error?.message || error}`);
      await fail(error?.message === TASK_RUN_OFF_MESSAGE ? TASK_RUN_OFF_MESSAGE : signInFailedMessage(provider, error));
      return false;
    }
    checked.set(provider, Promise.resolve(false));
    // That can take minutes: the Task may have been finished elsewhere.
    return readState();
  };
  const follow = (promise) => onRun(promise.catch((error) => log(`remote Task run ${taskId}: ${error?.message || error}`)));

  try {
    if (!await readState()) return true;
    // This computer ran it in the background before: carry on in that same
    // conversation (the server holds it as the Task's owner), never a second one.
    const prior = background.readBackgroundRun(taskId);
    if (prior?.nativeId) {
      const where = `${appLabel(prior.provider)} in ${workspace.workspaceName(prior.cwd)}`;
      if (prior.state === "running" && background.liveBackgroundRun(prior.nativeId)) {
        await finish(`Already running in the background in ${where}.`, prior);
        return true;
      }
      if (!launch.executionEnabled(config)) throw new Error(TASK_RUN_OFF_MESSAGE);
      if (!await ready(prior.provider)) return true;
      const saved = await savedTaskInstructions(client, taskId);
      follow(background.continueBackgroundRun({ client, config, run: prior, start, prompt: background.CONTINUE_FROM_PHONE_PROMPT + savedInstructionsBlock(saved) + (loaded.ownerInstructionsBlock ? loaded.ownerInstructionsBlock(instructions) : ""), log }));
      await finish(`Carrying on in the background in ${where}, in the same conversation as before. ${appLabel(prior.provider)} will have it when it finishes.`, prior);
      return true;
    }
    // Execute on this computer already gave it to an app: it stays there.
    if (SENT_PHASES.has(loaded.executionRecord?.(config, taskId)?.phase)) {
      await fail("This Task was already started in an app on this computer, so it was not run again. Its conversation is there.");
      return true;
    }

    const providers = (launch.nativeProviders?.() || []).filter((option) => option.provider === "claude" || option.provider === "codex");
    const apps = wantedApp ? providers.filter((option) => option.provider === wantedApp) : providers;
    if (!apps.length) {
      await fail(wantedApp ? `${appLabel(wantedApp)} is not installed on this computer.` : "Neither Claude Code nor Codex is installed on this computer.");
      return true;
    }
    // An app chosen on the phone is checked before the folder question, so a
    // signed-out app costs no second trip.
    if (wantedApp && !await ready(wantedApp)) return true;
    const fetched = await client.fetchRelay(taskId);
    const packet = fetched?.packet || fetched?.relay || fetched || {};
    const preferences = launch.executionPreferences?.(config) || {};
    // Every folder Execute would offer, Claude's untrusted ones included, so
    // the phone can show them marked instead of leaving them out unexplained.
    const offered = workspace.workspaceChoices({
      providers: apps,
      preferences,
      packet,
      senderName: String(packet?.senderName || packet?.sender?.name || "").trim().split(/\s+/)[0] || "",
      trusted: () => true,
      ...(await workspace.checkoutsForTask?.(packet)),
    });
    const trusted = (option) => option.provider !== "claude" || !launch.claudeWorkspaceTrusted || launch.claudeWorkspaceTrusted(option.cwd);
    const listed = [...offered.options];
    if (offered.auto && !listed.some((option) => workspaceKey(option) === workspaceKey(offered.auto))) listed.unshift(offered.auto);
    const pickedKey = String(operation.input?.taskWorkspaceKey || "");
    const pick = pickedKey ? listed.find((option) => workspaceKey(option) === pickedKey) || null : offered.auto;
    if (!pick || !trusted(pick)) {
      if (!listed.length) {
        await fail("This computer has no folder to offer for this Task. Run it from Relay on that computer once to choose one.");
        return true;
      }
      // Nothing ran and nothing was reserved: the phone shows these and sends a pick.
      await recordEvidence(client, operation.id, claimToken, "completed", {
        output: {
          needsFolder: true,
          message: "Choose a folder for this Task.",
          ...(pick ? { untrustedPick: workspace.workspaceName(pick.cwd) } : {}),
          options: listed.map((option) => ({
            key: workspaceKey(option),
            provider: option.provider,
            app: appLabel(option.provider),
            name: option.name || workspace.workspaceName(option.cwd),
            why: option.why || "",
            ...(trusted(option) ? {} : { untrusted: true }),
          })),
        },
      });
      return true;
    }
    const chosen = { provider: pick.provider, cwd: pick.cwd };
    if (!await ready(chosen.provider)) return true;
    launch.setExecutionPreferences(config, workspace.rememberWorkspaceChoice(preferences, { packet, ...chosen }));
    const title = String(packet?.title || "Relay Task").slice(0, 200);
    const saved = await savedTaskInstructions(client, taskId);
    const started = await loaded.startHeadlessTaskRun({
      client, taskId, operationId: operation.id, provider: chosen.provider, cwd: chosen.cwd, packet,
      prompt: loaded.remoteExecutionPrompt(packet, taskId, { cwd: chosen.cwd }, instructions, { saved }),
      allowed: () => launch.executionEnabled(config), log, reserve: true,
    });
    const run = background.writeBackgroundRun({ taskId, provider: chosen.provider, cwd: chosen.cwd, title, nativeId: started.nativeId, operationId: operation.id, attempts: 1, state: "running", startedAt: new Date(now()).toISOString() });
    follow(background.followBackgroundRun({ client, config, run, done: started.done, start, log }));
    await finish(`Running in the background in ${appLabel(chosen.provider)} in ${workspace.workspaceName(chosen.cwd)}. ${appLabel(chosen.provider)} will have the conversation when it finishes.`, chosen);
  } catch (error) {
    log(`remote Task run ${taskId} failed: ${error?.message || error}`);
    await fail(error?.message || String(error));
  }
  return true;
}
