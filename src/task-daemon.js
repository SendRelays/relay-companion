import { lastWokeAt, startRecoveryHeartbeat, wokeSince } from "./recovery-health.js";
import { flushPendingSignOuts } from "./account.js";
import { startRecoveryResponder } from "../bootstrap/recovery-probe.cjs";
import { createDaemonProgress, recordDaemonCrash } from "../bootstrap/daemon-progress.cjs";
import diagnostics from "../bootstrap/diagnostics.cjs";
import { createDaemonComponents, runningComponents } from "./daemon-components.js";
import { startRecoveryMaintenance } from "./recovery-maintenance.js";
import { startApplicationMaintenance } from "./application-maintenance.js";
import { startPillSupervisor } from "./pill-supervisor.js";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { RelayClient, relayTransportHealth, secureRelayApiUrl } from "./client.js";
import { hasActiveTurns, readTaskLedger, writeTaskLedger } from "./runtime.js";
import {
  markCompanionItemsReadThrough,
  removeSuppressedCompanionItems,
  stagePlainRelayItems,
  updateStagedRelayAttachments,
} from "./notifications.js";
import { companionPackageRoot, createAutoUpdater, currentCompanionVersion } from "./auto-update.js";
import { startLogRotation } from "./log-rotate.js";
import { quietRepeats } from "./repeat-log.js";
import { createLoopWatch } from "./loop-watch.js";
import { reportMemoryCrash, startLine } from "./memory-crash.js";
import { scanReport } from "./scan-report.js";
import { startDesktopStartupMigration } from "./desktop-migration.js";
import { ensureWindowsAutostartTasks, repairAgentMcpRegistrations } from "./install.js";
import { apiUrl, readConfig } from "./config.js";
import { signInInProgress } from "./installation-authorization.js";
import { activeSessionOperationCount, runSessionDirectoryOnce, runTurnInNativeSession } from "./session-controller.js";
import { runTaskCheckInSweep, TASK_CHECK_IN_SWEEP_MS } from "./task-check-in.js";
import { runTaskReviewSweep } from "./task-risk-review.js";
import { executionEnabled } from "./native-task-launch.js";
import { AUTO_EXECUTE_BUSY_MS, AUTO_EXECUTE_IDLE_MS, autoExecuteTick } from "./auto-execute.js";
import { AGENT_CHAT_IDLE_MS, agentChatTick } from "./agent-chat.js";
import { productFeatures } from "./product-features.js";
import relaySettings from "./relay-settings.cjs";
import { startRunsHere } from "./task-run-here.js";
import { migratePersistedContentFields } from "./content-field-migration.js";
import { startReleaseTidy } from "./release-tidy.js";
import { connectionHealth, enableOutageDiagnostics } from "./connection-health.js";
import agentRelayContext from "./agent-relay-context.cjs";
import { storeDir } from "./host-paths.js";
import { readCanonicalRuntime } from "./canonical-runtime.js";
import { healMcpBrokerProvisioning } from "./mcp-broker-state.js";
import { inspectUpdateRequest } from "./canonical-updater.js";
import { autostartWillReplace } from "./autostart-registration.js";
import { startRelayCodexProjectRepairLoop } from "./codex-project-repair.js";
import { startInboxWorker } from "./inbox-worker-controller.js";
import { inboxAccountScope, processInboxAttachments } from "./inbox-work.js";
import localTrace from "./local-trace.cjs";
import {
  processTaskCompletionWakes as defaultProcessTaskCompletionWakes,
  queueTaskCompletionWake as defaultQueueTaskCompletionWake,
} from "./task-completion-wake.js";

const { recordAgentRelayIndex, recordAgentTopicIndex } = agentRelayContext;

// Topics change far less often than the inbox, and the hook only needs counts
// and mandates, so one lightweight list per minute is enough.
export const TOPICS_POLL_MS = 60_000;

/**
 * Refresh the hook's subscribed-topics snapshot. Failure only logs: topics are
 * advisory context and must never delay Relay delivery.
 */
export async function pollTopicsOnce({
  client,
  log = () => {},
  agentContextHome = storeDir(),
  agentContextScope = client?.token || "",
} = {}) {
  if (typeof client?.topics !== "function") return { changed: false };
  try {
    const response = await client.topics();
    return recordAgentTopicIndex(agentContextHome, agentContextScope, response);
  } catch (err) {
    log(`topics context refresh failed: ${err && err.message ? err.message : err}`);
    return { changed: false };
  }
}

function freshPlainRelays(ledger, items) {
  ledger.plainRelays ||= {};
  return items.filter((item) => {
    const seen = ledger.plainRelays[item.relayId];
    return (
      !seen ||
      seen.updatedAt !== item.updatedAt ||
      seen.state !== item.state ||
      (seen.taskStartedAt || "") !== (item.taskStartedAt || "") ||
      (seen.taskCompletedAt || "") !== (item.taskCompletedAt || "") ||
      (seen.taskRunOwner || "null") !== JSON.stringify(item.taskRunOwner || null) ||
      (seen.taskClaim || "null") !== JSON.stringify(item.taskClaim || null) ||
      // The recipient's own risk check lands after the Task, on its own.
      (seen.taskReviewAt || "") !== (item.taskReview?.checkedAt || "") ||
      // Auto-execute runs, progress and notices change without touching the Relay row.
      (seen.autoExecuteKey || "") !== autoExecuteKeyOf(item) ||
      (seen.restoredAt || "") !== (item.restoredAt || "")
    );
  });
}

/** What changes on a Task's Auto-execute run, its progress or its notice, in one string. */
export function autoExecuteKeyOf(item) {
  const run = item.autoExecute;
  const updates = Array.isArray(item.taskUpdates) ? item.taskUpdates : [];
  const notice = item.autoExecuteNotice;
  return [
    run ? `${run.state}:${run.updatedAt}` : "",
    updates.length ? `${updates.length}:${updates[updates.length - 1].at}` : "",
    item.taskWaiting ? "w" : "",
    notice ? `${notice.kind}:${notice.resolution?.at || ""}` : "",
    // Added only when there is one, so a Task without an estimate or a stop keeps the key it had.
  ].join("|").replace(/^\|+$/, "") + (item.taskTimeLeft ? `|t:${item.taskTimeLeft.expectedAt}` : "") + (item.taskStoppedAt ? `|s:${item.taskStoppedAt}` : "")
    + (item.autoStart ? `|a:${JSON.stringify(item.autoStart)}` : "");
}

function markPlainRelaysProcessed(ledger, items) {
  ledger.plainRelays ||= {};
  const processedAt = new Date().toISOString();
  for (const item of items) {
    ledger.plainRelays[item.relayId] = {
      state: item.state,
      updatedAt: item.updatedAt || item.createdAt || "",
      // Task lifecycle receipts are projected independently of the Relay row.
      // Starting or completing a Task deliberately does not edit the original
      // Relay's updatedAt, so these fields must participate in the daemon's
      // generation key or the pill keeps rendering its initially staged
      // "Waiting on you" copy forever.
      taskStartedAt: item.taskStartedAt || "",
      taskCompletedAt: item.taskCompletedAt || "",
      taskRunOwner: JSON.stringify(item.taskRunOwner || null),
      taskClaim: JSON.stringify(item.taskClaim || null),
      taskReviewAt: item.taskReview?.checkedAt || "",
      autoExecuteKey: autoExecuteKeyOf(item),
      restoredAt: item.restoredAt || "",
      processedAt,
    };
  }
}

// Content signature for the ledger write-skip below. updatedAt is stamped fresh
// on every write by design, so it is excluded — with it included no two polls
// could ever match and the skip would be dead code.
export function ledgerContentSignature(ledger) {
  return JSON.stringify({ ...ledger, updatedAt: null });
}

// The ledger's plainRelays dedupe map grows forever. Left unbounded, the daemon
// JSON.parse+stringify+fsyncs a multi-megabyte file every 4s poll. Keep the newest N
// entries by processedAt so the dedupe window stays correct for anything the API
// still returns, while capping size.
const LEDGER_MAP_CAP = 500;
function pruneLedgerMap(map, cap = LEDGER_MAP_CAP) {
  if (!map || typeof map !== "object") return;
  const entries = Object.entries(map);
  if (entries.length <= cap) return;
  entries.sort((a, b) => {
    const ta = Date.parse(a[1]?.processedAt || 0) || 0;
    const tb = Date.parse(b[1]?.processedAt || 0) || 0;
    return tb - ta; // newest first
  });
  for (const [key] of entries.slice(cap)) delete map[key];
}
function pruneLedger(ledger) {
  pruneLedgerMap(ledger.plainRelays);
}

/**
 * How many packets to pull per batch request. The server caps this at 100; ask
 * for the same so a full backlog drains in ceil(N/100) round trips.
 */
const PACKET_BATCH_SIZE = 100;

/**
 * Fetch packets for `items` in as few round trips as the server allows, falling
 * back to bounded individual requests against a server too old to know the batch
 * endpoint (a companion always outruns the API deploy on someone's machine).
 * Returns a Map of relayId -> {packet, attachmentUrls}; ids the server withheld
 * are simply absent, and the caller skips them. onPackets gets what one answer
 * brought, as [{ item, relay }], before the next is asked for.
 */
async function fetchPacketsForItems({ client, items, log, onPackets = () => {}, isCurrent = () => true }) {
  const byId = new Map();
  const accept = (answers) => {
    const arrived = answers.filter(({ relay }) => relay?.packet);
    if (!arrived.length || !isCurrent()) return;
    for (const { item, relay } of arrived) byId.set(item.relayId, relay);
    onPackets(arrived);
  };
  let batchSupported = typeof client.fetchRelayPackets === "function";
  for (let i = 0; i < items.length && isCurrent(); i += PACKET_BATCH_SIZE) {
    const slice = items.slice(i, i + PACKET_BATCH_SIZE);
    if (batchSupported) {
      try {
        const res = await client.fetchRelayPackets(slice.map((item) => item.relayId));
        accept(slice.map((item) => ({ item, relay: res?.packets?.[item.relayId] })));
        continue;
      } catch (err) {
        if ([404, 405].includes(err.status)) batchSupported = false;
        log(`batch packet fetch failed (${err.message}); falling back to per-relay fetch`);
      }
    }
    // A single slow packet cannot hold every other ready item behind it.
    // Successful earlier batches are already staged and are never re-fetched.
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, slice.length) }, async () => {
      while (next < slice.length && isCurrent()) {
        const item = slice[next++];
        try { accept([{ item, relay: await client.fetchRelay(item.relayId) }]); }
        catch (err) { log(`ordinary Relay fetch failed for ${item.relayId}: ${err.message}`); }
      }
    }));
  }
  return byId;
}

/**
 * Download a freshly staged relay's attachments NOW, while the packet's signed
 * URLs are seconds old, and patch the acquired localPaths onto the staged row.
 * Ingest is the one moment the URLs are guaranteed live — a lazy download on a
 * click days later starts from an expired signature. Failures only log: the
 * open path re-runs the same idempotent download (with a URL refresh) anyway.
 */
async function prefetchStagedRelayAttachments({ item, packet, attachmentUrls, log }) {
  const attachments = Array.isArray(packet?.attachments) ? packet.attachments : [];
  if (!attachments.length) return;
  try {
    const { materializeAttachmentFiles } = await import("./materializer.js");
    const materialized = await materializeAttachmentFiles(
      { id: item.relayId, attachments, attachmentUrls: attachmentUrls || {} },
      { log },
    );
    const withLocal = (materialized.attachments || []).filter((a) => a && a.localPath).length;
    if (withLocal && updateStagedRelayAttachments(item.relayId, materialized.attachments)) {
      log(`prefetched ${withLocal}/${attachments.length} attachment(s) for ${item.relayId}`);
    }
  } catch (err) {
    log(`attachment prefetch failed for ${item.relayId}: ${err && err.message ? err.message : err}`);
  }
}

async function pollPlainInbox({
  client,
  ledger,
  stagePlainRelay,
  log,
  persistLedger = () => {},
  agentContextHome = storeDir(),
  agentContextScope = client?.token || "",
  queueCompletionWake = defaultQueueTaskCompletionWake,
  processCompletionWakes = defaultProcessTaskCompletionWakes,
  queueAttachments,
  isCurrent = () => true,
}) {
  if (typeof client.inbox !== "function" || typeof client.fetchRelay !== "function") return [];
  try {
    // Summary projection: identity and change-detection fields only. The bodies
    // arrive with the packets below, for the few relays that are actually new.
    const inbox = await client.inbox({ summary: true });
    if (!isCurrent()) throw new Error("Inbox account changed during refresh");
    // Reconcile cross-surface changes for ordinary accounts, which never call
    // the task-scoped endpoints that used to be the only inboxState source. A relay
    // deleted on the web (or read-all'd from another device) must leave this pill
    // too, not linger as a permanent unread ghost.
    if (inbox.inboxState) {
      const removed = removeSuppressedCompanionItems(inbox.inboxState.suppressedItemIds || []);
      if (removed) log(`removed ${removed} Relay item(s) moved to Recently Deleted elsewhere`);
      const markedRead = markCompanionItemsReadThrough(inbox.inboxState.readAllAt);
      if (markedRead) log(`marked ${markedRead} Relay item(s) read from another surface`);
    }
    const fresh = freshPlainRelays(ledger, inbox.items || []);
    localTrace.appendLocalTraces(fresh.map((item) => ({ event: "relay_discovered", relayId: item.relayId, surface: "receiver" })), { home: agentContextHome });
    const staged = [];
    // A caller's own way to stage takes one message at a time.
    const stageRelays = stagePlainRelay
      ? ([{ forceUnread, ...entry }]) => {
        try { return [{ result: stagePlainRelay(entry, { forceUnread, isCurrent }) }]; }
        catch (error) { return [{ error }]; }
      }
      : (entries) => stagePlainRelayItems(entries, { isCurrent });
    const stageArrived = (arrived) => {
      const outcomes = stageRelays(arrived.map(({ item, relay }) => ({
        item,
        packet: relay.packet,
        attachmentUrls: relay.attachmentUrls || {},
        forceUnread: Boolean(item.restoredAt && ledger.plainRelays[item.relayId]?.restoredAt !== item.restoredAt),
      })));
      const done = [];
      for (const [index, { item, relay }] of arrived.entries()) {
        try {
          if (outcomes[index].error) throw outcomes[index].error;
          // Correlate before committing the inbox ledger. If durable wake queueing
          // fails, this Relay remains fresh and the next poll retries instead of
          // permanently losing the only completion notification.
          queueCompletionWake({ item, packet: relay.packet });
          queueAttachments?.({ item, packet: relay.packet });
          done.push(item);
          log(`staged ordinary Relay from ${item.sender?.name || "someone"}: ${item.title || item.relayId}`);
        } catch (err) {
          log(`ordinary Relay staging failed for ${item.relayId}: ${err.message}`);
        }
      }
      if (!done.length) return;
      staged.push(...done);
      // Commit progress as it happens. The ledger used to be written only
      // after the whole pass, so a restart mid-pass (auto-update restarts are
      // routine) threw away every relay staged so far and the next pass began
      // again from zero — the re-stage storm that made new relays wait behind
      // a backlog they had already been through.
      markPlainRelaysProcessed(ledger, done);
      try { persistLedger(); }
      catch (err) { log(`remembering staged Relays failed: ${err.message}`); }
    };
    const packets = await fetchPacketsForItems({ client, items: fresh, log, isCurrent,
      onPackets: stagePlainRelay ? (arrived) => { for (const one of arrived) stageArrived([one]); } : stageArrived,
    });
    if (!isCurrent()) throw new Error("Inbox account changed during refresh");
    // Reuse the summary response already fetched for human delivery. The hook
    // index contains metadata plus, for untitled typed texts, the text itself
    // (an untitled relay has no other content); it is account-scoped, and its
    // writer skips byte-identical snapshots, so this adds no network/DB poll
    // and no four-second idle disk write.
    try {
      recordAgentRelayIndex(agentContextHome, agentContextScope, inbox);
    } catch (err) {
      log(`recent Relay context persistence failed: ${err.message}`);
    }
    // One-shot callers retain eager downloads. The daemon's receiver instead
    // queues durable work so downloads cannot delay a later inbox refresh.
    for (const item of queueAttachments ? [] : staged) {
      const relay = packets.get(item.relayId);
      if (!relay || !relay.packet) continue;
      await prefetchStagedRelayAttachments({
        item,
        packet: relay.packet,
        attachmentUrls: relay.attachmentUrls || {},
        log,
      });
    }
    try {
      await processCompletionWakes({ log });
    } catch (err) {
      log(`Task completion wake processing failed: ${err.message}`);
    }
    staged.inboxOk = true;
    return staged;
  } catch (err) {
    log(`ordinary Relay inbox polling failed: ${err.message}`);
    try {
      await processCompletionWakes({ log });
    } catch (wakeError) {
      log(`Task completion wake processing failed: ${wakeError.message}`);
    }
    const failed = [];
    // Carried on the array so both callers keep their existing shape. A wedged
    // client can only be recognised by whether
    // the inbox call itself succeeded, not by how much it staged.
    failed.inboxOk = false;
    return failed;
  }
}

/**
 * Poll only the ordinary Relay inbox. This is the complete receive loop for
 * every account, developer or not; Relays and shipped Tasks both arrive here.
 */
export async function pollOrdinaryRelayOnce({
  client = new RelayClient(),
  log = () => {},
  stagePlainRelay,
  agentContextHome = storeDir(),
  agentContextScope = client?.token || "",
  queueCompletionWake = defaultQueueTaskCompletionWake,
  processCompletionWakes = defaultProcessTaskCompletionWakes,
  queueAttachments,
  isCurrent = () => true,
  ledger = readTaskLedger(),
  saveLedger = writeTaskLedger,
} = {}) {
  // Write-skip (2026-08-05 always-on-cost audit): an idle account rewrote an
  // identical ~150KB ledger every 4s poll, forever. Only touch the disk when a
  // poll actually changed the dedupe state.
  const ledgerBaseline = ledgerContentSignature(ledger);
  // Staging commits each relay as it lands (see pollPlainInbox). An idle poll
  // stages nothing and so still writes nothing.
  const persistLedger = () => {
    pruneLedger(ledger);
    saveLedger(ledger);
  };
  const ordinaryRelays = await pollPlainInbox({
    client,
    ledger,
    stagePlainRelay,
    log,
    persistLedger,
    agentContextHome,
    agentContextScope,
    queueCompletionWake,
    processCompletionWakes,
    queueAttachments,
    isCurrent,
  });
  pruneLedger(ledger);
  if (ledgerContentSignature(ledger) !== ledgerBaseline) saveLedger(ledger);
  return { ordinaryRelays, inboxOk: ordinaryRelays.inboxOk !== false };
}

// Run updater maintenance independently from API authentication and inbox polling.
// This matters at login/offline recovery: client.me() or a Task fetch can be slow or
// repeatedly fail, but a newly published companion may contain the very fix needed to
// recover. createAutoUpdater handles the real one-minute registry rate limit; this
// lightweight loop only lets pending/busy/retry state react within a few seconds.
/**
 * Once an update has been launched, THIS process is the one being replaced and must
 * not outlive its replacement. On Windows the updater cannot reliably kill it: the
 * script restarts services with `schtasks /End`, which only ends processes in the
 * task's own tree, and a daemon started through the WMI escape hatch is not in that
 * tree. Field report (Shane, 2026-08-17): the old daemon survived as an orphan
 * holding daemon.log open, so the /Run'd replacement's `>> daemon.log` redirect
 * failed and its cmd wrapper exited 1 before node started (update.log still said
 * "daemon restarted via task"); the orphan then re-fired the same update from its
 * stale in-memory version and two updaters raced the tree into an unbootable state.
 *
 * Exit as soon as the replacement is observably committed. A hard ceiling ends
 * the observation window but MUST NOT exit without that evidence: Windows logon
 * tasks are not KeepAlive supervisors, so an install failure followed by a blind
 * exit leaves the machine with a pill but no polling daemon until the next login.
 * Returns the timer so callers/tests can cancel it; `exitImpl` is injectable.
 */
export const SELF_UPDATE_EXIT_POLL_MS = 2000;
export const SELF_UPDATE_EXIT_CEILING_MS = 5 * 60 * 1000;
export const CANONICAL_UPDATE_EXIT_CEILING_MS = 22 * 60 * 1000;

export function scheduleSelfUpdateExit({
  runningVersion,
  packageRoot,
  log = () => {},
  exitImpl = (code) => process.exit(code),
  readVersion = defaultReadPackageVersion,
  pollMs = SELF_UPDATE_EXIT_POLL_MS,
  ceilingMs = SELF_UPDATE_EXIT_CEILING_MS,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  now = () => Date.now(),
  replacementReady = null,
  onCeiling = null,
  updateRequest = null,
  inspectRequest = inspectUpdateRequest,
} = {}) {
  const startedAt = now();
  let done = false;
  const finish = (reason) => {
    if (done) return;
    done = true;
    clearIntervalImpl(timer);
    log(`self-update: ${reason}; exiting so the replacement daemon can start`);
    exitImpl(0);
  };
  const expire = () => {
    if (done) return;
    done = true;
    clearIntervalImpl(timer);
    log(
      `self-update: updater grace period of ${Math.round(ceilingMs / 1000)}s elapsed ` +
        "without a verified replacement; keeping the current daemon alive and resuming checks",
    );
    try { onCeiling?.(); } catch (error) {
      log(`self-update: could not resume checks after updater timeout: ${error?.message || error}`);
    }
  };
  const timer = setIntervalImpl(() => {
    const request = inspectRequest(updateRequest);
    if (request && ["failed", "rejected"].includes(request.state)) {
      if (done) return;
      done = true;
      clearIntervalImpl(timer);
      log(`self-update: worker stopped at ${request.result?.phase || request.stage || "unknown stage"}: ${request.result?.reason || request.reason || request.state}; keeping the current daemon alive and resuming checks`);
      try { onCeiling?.(); } catch (error) { log(`self-update: could not resume checks: ${error?.message || error}`); }
      return;
    }
    if (typeof replacementReady === "function" && replacementReady()) {
      finish("canonical runtime pointer selected a replacement tree");
      return;
    }
    const onDisk = readVersion(packageRoot);
    if (onDisk && runningVersion && onDisk !== runningVersion) {
      finish(`new tree ${onDisk} is on disk (was running ${runningVersion})`);
    } else if (now() - startedAt >= ceilingMs) {
      expire();
    }
  }, pollMs);
  if (timer && typeof timer.unref === "function") timer.unref();
  return { timer, cancel: () => { done = true; clearIntervalImpl(timer); } };
}

function defaultReadPackageVersion(packageRoot) {
  try {
    return JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8")).version || null;
  } catch {
    return null;
  }
}

export function startAutoUpdateLoop({
  autoUpdater,
  intervalMs = 5000,
  log = () => {},
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  onUpdateLaunched = null,
} = {}) {
  if (!autoUpdater || typeof autoUpdater.tick !== "function") throw new Error("autoUpdater.tick is required");
  let exitScheduled = false;
  let replacing = false;
  const resumeChecks = () => {
    replacing = false;
    exitScheduled = false;
  };
  const run = () =>
    replacing
      ? Promise.resolve({ status: "replacement-pending" })
      : Promise.resolve()
      .then(() => autoUpdater.tick())
      .then((update) => {
        if (["updating", "stale-process", "migrating-runtime", "recovering-runtime", "rescuing-runtime", "repairing-runtime"].includes(update.status)) {
          // The external updater owns the attempt from this point. Quiesce THIS
          // process immediately so it cannot re-fire from stale version/channel
          // state while scheduleSelfUpdateExit gives the installer time to finish.
          replacing = true;
          if (update.status === "updating") {
            log(`self-update launched (${update.current} -> ${update.latest}); restarting shortly`);
          } else if (update.status === "migrating-runtime") {
            log(`canonical runtime migration launched for ${update.current}`);
          } else if (update.status === "recovering-runtime") {
            log(`canonical runtime recovery launched for ${update.current}`);
          } else if (update.status === "rescuing-runtime") {
            log(`canonical runtime rescue launched for ${update.current}`);
          } else if (update.status === "repairing-runtime") {
            log(`canonical runtime repair launched for ${update.current}`);
          } else {
            log(`self-update: this daemon runs ${update.current} but disk is ${update.onDisk}; stepping aside`);
          }
          // Arm the self-exit exactly once per launch; a re-tick while the updater is
          // still installing must not re-arm it (or worse, exit early on the ceiling).
          if (!exitScheduled && typeof onUpdateLaunched === "function") {
            exitScheduled = true;
            try {
              onUpdateLaunched(update, { resumeChecks });
            } catch (err) {
              resumeChecks();
              log(`self-update: could not arm self-exit: ${err && err.message ? err.message : err}`);
            }
          }
        } else if (update.status === "launch-failed") {
          log(`self-update launch failed for ${update.current} -> ${update.latest}`);
        }
        return update;
      })
      .catch((err) => {
        // eslint-disable-next-line no-console
        console.error(`[relay] auto-update check error: ${err && err.message ? err.message : err}`);
        return { status: "loop-error", error: err };
      });
  void run(); // check immediately, including while startup authentication is offline
  const timer = setIntervalImpl(() => void run(), intervalMs);
  if (timer && typeof timer.unref === "function") timer.unref();
  return { run, timer, stop: () => clearIntervalImpl(timer) };
}

// The first scan reads everything, so it is the slow one; later ones read only
// what changed. Sent once per start, so a slow computer shows before it freezes.
let firstScanSent = false;
function sendFirstScan() {
  const facts = firstScanSent ? null : scanReport();
  if (!facts) return;
  firstScanSent = true;
  diagnostics.record({ component: "daemon", stage: "agent-sessions", outcome: "succeeded", elapsedMs: facts.totalMs, evidence: facts });
}

// The session controller — publish this machine's session directory, then
// claim and execute remote session operations — is the substrate under
// session boards, their notes, and relay_ai_sessions / relay_ai_session. It is
// off until the person turns session boards on: nothing is uploaded, nothing
// is listened for, the receiver loop is all that runs. A tick never throws either way: session
// directory failure must never stop ordinary Relay delivery or a developer's
// Task runtime while a new API release rolls through.
export async function sessionControllerTick({ client, log, features, run = runSessionDirectoryOnce } = {}) {
  // Sessions are uploaded only while the person has session boards on. A
  // Task run asked for from another device needs only the Execute tier, so
  // those accounts still answer Task operations everywhere, without the scan.
  const tasksOnly = Boolean(features && features.sessionBoards === false);
  if (tasksOnly && features.taskExecution !== true) return { ran: false };
  try {
    await run({ client, log, ...(tasksOnly ? { tasksOnly: true } : {}) });
    if (!tasksOnly) sendFirstScan();
    return { ran: true };
  } catch (err) {
    log(`session directory unavailable: ${err.message}`);
    return { ran: true, error: err };
  }
}

// Task check-ins (task-check-in.js) ride on Task execution, a developer-account
// feature on every deployment. The sweep itself needs this computer's opt-in
// to running agents, and returns at once: a wake runs in the background.
// The risk check of each Task this computer received (task-risk-review.js)
// rides on Task execution too: only an account that can run a Task here gets
// its Tasks checked before it runs them.
export const TASK_REVIEW_SWEEP_MS = 60_000;
export async function taskReviewTick({ client, log, features, me, sweep = runTaskReviewSweep } = {}) {
  if (!features || features.taskExecution !== true) return { ran: false };
  let config = {};
  try { config = readConfig(); } catch {}
  // An agent's check can take a minute or two, longer than a daemon job may
  // run: the sweep goes on in the background, one at a time (it skips a tick
  // while one is still going).
  void Promise.resolve()
    .then(() => sweep({ client, log, me, computer: String(config.deviceName || "").trim() || "this computer" }))
    .catch((error) => log(`Task risk checks unavailable: ${error?.message || error}`));
  return { ran: true };
}

// Auto-execute (auto-execute.js) rides on Task execution too. A pass may wait
// on a risk check or a folder pick for a minute or more, so it runs beside the
// loop like the risk checks, one at a time; while it has work it comes round
// every AUTO_EXECUTE_BUSY_MS, otherwise every AUTO_EXECUTE_IDLE_MS.
let autoExecuteBusy = false;
export function autoExecuteIntervalMs() { return autoExecuteBusy ? AUTO_EXECUTE_BUSY_MS : AUTO_EXECUTE_IDLE_MS; }
export async function taskAutoExecuteTick({ client, log, features, tick = autoExecuteTick } = {}) {
  if (!features || features.taskExecution !== true) return { ran: false };
  void Promise.resolve()
    .then(() => tick({ client, log, features }))
    .then((result) => { if (result?.ran) autoExecuteBusy = result.busy === true; })
    .catch((error) => log(`Auto-execute unavailable: ${error?.message || error}`));
  return { ran: true };
}

// Agent chats (agent-chat.js) wait on the server for the next message, so a
// pass runs beside the loop for about a minute and starts again at once while
// this computer has a chat; without one it asks every AGENT_CHAT_IDLE_MS.
let agentChatPass = { running: false, nextAt: 0 };
export async function taskAgentChatTick({ makeClient, log, features, tick = agentChatTick, now = Date.now } = {}) {
  if (!features || features.taskExecution !== true || agentChatPass.running || now() < agentChatPass.nextAt) return { ran: false };
  agentChatPass.running = true;
  void Promise.resolve()
    .then(() => tick({ client: makeClient(), log, features }))
    .then((result) => { agentChatPass.nextAt = result?.hasChats ? 0 : now() + AGENT_CHAT_IDLE_MS; })
    .catch((error) => { agentChatPass.nextAt = now() + 15_000; log(`Agent chat unavailable: ${error?.message || error}`); })
    .finally(() => { agentChatPass.running = false; });
  return { ran: true };
}

export async function taskCheckInTick({ client, log, features, sweep = runTaskCheckInSweep } = {}) {
  if (!features || features.taskExecution !== true) return { ran: false };
  let config = {};
  try { config = readConfig(); } catch {}
  return sweep({
    client,
    log,
    deviceId: config.deviceId,
    executionAllowed: () => { try { return executionEnabled(readConfig()); } catch { return false; } },
    runTurn: runTurnInNativeSession,
  });
}

function daemonProductFeatures(log, user) {
  const features = productFeatures({ env: process.env, config: readConfig(), apiUrl: apiUrl(), user });
  // The gate covers session boards. Say what stays on: a reader who
  // meets this line while debugging an agent must not read it as "your Relay
  // tools were removed" — ordinary MCP tools and delivery are untouched.
  if (!features.sessionBoards) log("session boards are off for this account, so nothing about its AI sessions is sent; ordinary Relay tools and delivery unaffected");
  return features;
}

const ACCOUNT_FEATURE_REFRESH_MS = 5 * 60 * 1000;

/**
 * True once after the person flips session boards on this computer (the time is
 * in settings.json), so the daemon starts or stops sending sessions at once
 * rather than at its next five-minute refresh. One stat a tick.
 */
export function sessionBoardsSwitch({ settings = relaySettings } = {}) {
  let mtime = -1;
  let seen = null;
  return function changed() {
    try {
      const next = statSync(settings.settingsPath()).mtimeMs;
      if (next === mtime) return false;
      mtime = next;
      const at = String(settings.readStore().sessionBoardsSetAt || "");
      const flipped = seen !== null && at !== seen;
      seen = at;
      return flipped;
    } catch {
      if (seen === null) seen = "";
      return false;
    }
  };
}

async function refreshDaemonProductFeatures(client, current, log) {
  try {
    const me = await client.me();
    return daemonProductFeatures(log, me.user);
  } catch (error) {
    log(`developer profile refresh failed: ${error?.message || error}`);
    return current;
  }
}

// Boot resilience: the daemon starts at login, often BEFORE the network is up.
// Crashing on the first me() put launchd into a restart loop; retry instead.
// Each retry also re-reads the account: a daemon that booted unpaired, or was
// signed out underneath, must pick up the credential a later pairing writes
// instead of 401-ing forever on the token it started with.
async function resolveMe(client, health) {
  let waitingForSignIn = false;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return health ? await health.waiting(() => client.me()) : await client.me();
    } catch (err) {
      const wait = Math.min(60_000, 2_000 * attempt);
      const detail = String(err?.code || err?.message || err || "").toLowerCase();
      const missingAuthorization = detail.includes("missing_authorization")
        || detail.includes("missing authorization")
        || detail.includes("not paired");
      // Network/auth waiting is a functioning local service, not a crash.
      // Programming errors must still reject startup and its readiness proof.
      if (err instanceof ReferenceError || err instanceof SyntaxError) throw err;
      health?.advance(missingAuthorization ? "signed-out" : "offline");
      if (missingAuthorization) {
        if (!waitingForSignIn) {
          waitingForSignIn = true;
          // eslint-disable-next-line no-console
          console.log("[relay] waiting for sign-in in the Relay app");
        }
      } else {
        // eslint-disable-next-line no-console
        console.error(`[relay] startup me() failed (${err && err.message}); retrying in ${Math.round(wait / 1000)}s`);
      }
      const pause = () => new Promise((resolve) => setTimeout(resolve, wait));
      if (health) await health.waiting(pause, missingAuthorization ? "signed-out" : "offline");
      else await pause();
      if (client.accountDrift().status !== "same") client.rebindToCurrentAccount();
    }
  }
}

/**
 * Follow config.json's account, in place, on every poll. Pairing, the pill's
 * Switch Account, and Sign Out all rewrite the file while this process runs;
 * each of them also asks the OS to restart the daemon, and on Windows that
 * request has failed in the field (`schtasks /End` kills the launcher wrapper,
 * not node), leaving a daemon that polls with the previous token and stages
 * the previous person's Relays into the store the pill just wiped for the new
 * one. Rebinding here is the repair that does not depend on any supervisor —
 * and it is what a restart would have achieved. Exiting instead is not an
 * option: the Windows task has no restart-on-failure and the process is
 * detached from it, so an exited daemon stays exited until next logon.
 *
 * A sign-out parks in resolveMe's retry loop exactly as an unpaired boot does,
 * until a credential appears.
 */
async function followAccountDrift({ client, log, role, health }) {
  const drift = client.accountDrift();
  if (drift.status === "same") return null;
  const was = drift.bound.email || drift.bound.userId || "(unpaired)";
  const now = drift.current.email || drift.current.userId || "(signed out)";
  log(`account ${drift.status} on this computer (${was} -> ${now}); rebinding the ${role}`);
  client.rebindToCurrentAccount();
  const next = await resolveMe(client, health);
  log(`${role} for ${next.user.email} (rebound without a restart)`);
  return next;
}

// A private checkout or an older release can overwrite the shared MCP broker
// descriptor with its own endpoint and broker command; from then on every host
// bridge fails to dial and the pill's own tools go dark until something
// canonical writes it back. The daemon is the always-on canonical process, so
// it re-reads the descriptor on a slow cadence and repairs it when it owns it.
export const MCP_BROKER_DESCRIPTOR_GUARD_INTERVAL_MS = 60_000;
export function startMcpBrokerDescriptorGuard({
  log = () => {},
  packageRoot,
  heal = healMcpBrokerProvisioning,
  intervalMs = MCP_BROKER_DESCRIPTOR_GUARD_INTERVAL_MS,
  setIntervalImpl = setInterval,
} = {}) {
  let lastFault = null;
  const check = () => {
    let outcome;
    try {
      outcome = heal({ packageRoot });
    } catch (error) {
      const message = error?.message || String(error);
      if (message !== lastFault) log(`MCP broker descriptor guard failed: ${message}`);
      lastFault = message;
      return;
    }
    if (outcome.healed) {
      log(`MCP broker descriptor rewritten for this runtime (${outcome.reason}); it read: ${outcome.fault}`);
      lastFault = null;
    } else if (outcome.fault && outcome.fault !== lastFault) {
      log(`MCP broker descriptor does not belong to this runtime (${outcome.reason}); leaving it: ${outcome.fault}`);
      lastFault = outcome.fault;
    }
  };
  check();
  const timer = setIntervalImpl(check, intervalMs);
  if (timer && typeof timer.unref === "function") timer.unref();
  return { stop: () => clearInterval(timer), check };
}

// A sign-out made while offline leaves its device live on the server. The
// daemon restarts on every sign-out and sign-in, so it finishes those here:
// once at start, then on a slow cadence for as long as any remain.
export const PENDING_SIGN_OUT_INTERVAL_MS = 10 * 60_000;
// The whole fleet report goes in its own request body (POST /v1/devices/telemetry)
// so the reasons this computer is failing are never shed to fit the 4096-byte
// header. Sent when it changed (at most once a minute) and every five minutes
// regardless, so the fleet never mistakes a quiet computer for a stale report.
export const FLEET_REPORT_POLL_MS = 15_000;
export const FLEET_REPORT_MIN_GAP_MS = 60_000;
export const FLEET_REPORT_REFRESH_MS = 5 * 60_000;
// An API without the route (one released before it) answers 404.
export const FLEET_REPORT_UNSUPPORTED_HOLD_MS = 60 * 60_000;

export function startFleetReportUpload({
  makeClient = () => new RelayClient(),
  pollMs = FLEET_REPORT_POLL_MS,
  now = Date.now,
  setIntervalImpl = setInterval,
} = {}) {
  let last = "";
  let lastAt = 0;
  let holdUntil = 0;
  let running = false;
  const check = async () => {
    if (running || now() < holdUntil) return { status: "held" };
    running = true;
    try {
      const client = makeClient();
      const sample = client.fleetReport({ freshMs: 2 * 60_000 });
      if (!sample) return { status: "no-sample" };
      const gap = last ? now() - lastAt : Infinity;
      if (gap >= 0 && (gap < FLEET_REPORT_MIN_GAP_MS || (sample.report === last && gap < FLEET_REPORT_REFRESH_MS))) return { status: "unchanged" };
      await client.uploadFleetReport(sample.report);
      last = sample.report;
      lastAt = now();
      return { status: "sent" };
    } catch (error) {
      const code = Number(error?.status ?? error?.statusCode) || null;
      holdUntil = now() + (code === 404 ? FLEET_REPORT_UNSUPPORTED_HOLD_MS : FLEET_REPORT_MIN_GAP_MS);
      return { status: "failed", code };
    } finally {
      running = false;
    }
  };
  const timer = setIntervalImpl(() => void check(), pollMs);
  if (timer && typeof timer.unref === "function") timer.unref();
  return { stop: () => clearInterval(timer), check };
}

export function startPendingSignOutFlush({
  log = () => {},
  flush = flushPendingSignOuts,
  intervalMs = PENDING_SIGN_OUT_INTERVAL_MS,
  setIntervalImpl = setInterval,
} = {}) {
  let running = false;
  const check = async () => {
    if (running) return;
    running = true;
    try {
      const outcome = await flush();
      if (outcome.revoked) log(`finished ${outcome.revoked} earlier sign-out(s) with the server`);
    } catch {} finally { running = false; }
  };
  void check();
  const timer = setIntervalImpl(() => void check(), intervalMs);
  if (timer && typeof timer.unref === "function") timer.unref();
  return { stop: () => clearInterval(timer), check };
}

export async function runTaskDaemon(options = {}) {
  const packageRoot = companionPackageRoot(), version = currentCompanionVersion(packageRoot);
  const health = createDaemonProgress({ packageRoot, version });
  reportMemoryCrash();
  console.log(`[relay] ${new Date().toISOString()} ${startLine(version)}`);
  try { return await runTaskDaemonImpl({ ...options, health }); }
  catch (error) { recordDaemonCrash(error, { packageRoot, version }); throw error; }
}

async function runTaskDaemonImpl({ intervalMs = 4000, health } = {}) {
  // Last-resort safety net: the daemon is always-on and launchd-restarted, but a
  // restart re-delivers in-flight work and can duplicate agent turns. Keep it alive
  // through any stray async error rather than crash-looping.
  process.on("uncaughtException", (err) => {
    // eslint-disable-next-line no-console
    console.error(`[relay] uncaught exception (continuing): ${err && err.stack ? err.stack : err}`);
  });
  process.on("unhandledRejection", (reason) => {
    // eslint-disable-next-line no-console
    console.error(`[relay] unhandled rejection (continuing): ${reason && reason.stack ? reason.stack : reason}`);
  });
  // Start update maintenance BEFORE any network/authentication dependency. It has its
  // own registry retry/backoff and remains independent from the receiver loop.
  const log = quietRepeats((m) => console.log(`[relay] ${new Date().toISOString()} ${m}`));
  migratePersistedContentFields({ log });
  // The inbox worker is the one receive path for every account, developer or
  // not: it polls the ordinary inbox (pollOrdinaryRelayOnce), where Relays and
  // shipped Tasks alike arrive, and stages them for the pill.
  const loopWatch = createLoopWatch();
  startInboxWorker({ intervalMs, log, loopWatch });
  // Unused release copies (failed updates, backups the recovery runner moved
  // past) are removed every few hours, in a child process, never mid-update.
  startReleaseTidy({ log });
  // Repair Relay.app + launchd surfaces independently of npm postinstall. This is a
  // bounded, per-version migration; it reloads only the pill and never unloads this
  // currently running daemon.
  try {
    const repair = repairAgentMcpRegistrations();
    if (!repair.ok) throw new Error(repair.hookRepair?.detail || repair.hookRepair?.reason || "agent registration repair failed");
    if (repair.hookRepair?.restartRequired) log("Restart agent hosts to clear cached hooks pointing into an older Relay runtime.");
  } catch (error) {
    log(`MCP launcher repair failed: ${error?.message || error}`);
  }
  startDesktopStartupMigration({ log });
  // The busy lease also covers this daemon's own update transaction. The
  // scheduled recovery runner discovers the same release within minutes and
  // must not download or activate against an installer this process launched.
  let updaterInFlight = () => false;
  let updaterWake = () => {};
  // Outages are recorded by the daemon only (one record per computer), and its
  // connection summary rides the heartbeat into the health report.
  enableOutageDiagnostics();
  startRecoveryHeartbeat({
    hasActiveWork: () => hasActiveTurns() || activeSessionOperationCount() > 0 || updaterInFlight(),
    apiOkAt: () => relayTransportHealth().lastSuccessAt,
    connection: (at) => connectionHealth(at),
    onWake: () => updaterWake(),
    loopWatch,
    work: () => ({ running: runningComponents(), ...(scanReport() ? { scan: scanReport() } : {}) }),
  });
  try {
    const packageRoot = companionPackageRoot();
    await startRecoveryResponder({ role: "daemon", packageRoot, version: currentCompanionVersion(packageRoot),
      ready: () => health.readiness(), progress: () => health.snapshot() });
  } catch (error) { log(`local recovery responder unavailable: ${error.message}`); }
  startRecoveryMaintenance();
  startApplicationMaintenance({ log });
  startPillSupervisor({ log });
  startMcpBrokerDescriptorGuard({ log, packageRoot: companionPackageRoot() });
  startPendingSignOutFlush({ log });
  startFleetReportUpload();
  const autoUpdater = createAutoUpdater({
    log,
    // A sign-in in progress is work too: an update restart closes the panel
    // someone is typing their code into.
    hasActiveWork: () => hasActiveTurns() || activeSessionOperationCount() > 0 || signInInProgress(),
  });
  updaterInFlight = () => autoUpdater.state?.updating === true;
  updaterWake = () => autoUpdater.wake?.();
  // Exit once the replacement tree is on disk.
  const bootPackageRoot = companionPackageRoot();
  const bootVersion = currentCompanionVersion(bootPackageRoot);
  startAutoUpdateLoop({
    autoUpdater,
    log,
    onUpdateLaunched: (_update, { resumeChecks }) => {
      let warnedNoReplacement = false;
      return scheduleSelfUpdateExit({
        runningVersion: bootVersion,
        packageRoot: bootPackageRoot,
        log,
        ceilingMs: CANONICAL_UPDATE_EXIT_CEILING_MS,
        updateRequest: _update.launch,
        replacementReady: () => {
          const current = readCanonicalRuntime();
          // "The pointer names a tree that is not mine" is the SAME fact that
          // condemned this daemon — auto-update derives `stale-process` from
          // exactly it — so on its own it cannot also be the evidence that a
          // replacement will start; the check would be verifying its own
          // precondition and the exit would be unconditional. The autostart
          // registration is the independent witness: it, not the pointer,
          // decides which tree the supervisor actually restarts.
          if (!current || path.resolve(current.packageRoot) === path.resolve(bootPackageRoot)) return false;
          const verdict = autostartWillReplace(bootPackageRoot);
          if (!verdict.willReplace && !warnedNoReplacement) {
            warnedNoReplacement = true;
            log(
              `self-update: staying alive — the canonical pointer names ${current.version || "another tree"} but ` +
                `${verdict.reason}${verdict.registration ? ` (${verdict.registration.source})` : ""}; ` +
                "exiting now would only restart this same tree",
            );
          }
          return verdict.willReplace;
        },
        onCeiling: resumeChecks,
      });
    },
  });
  // Keep the always-on logs bounded. The daemon is the single long-lived owner on
  // the machine, so it is the natural place to cap files that nothing else prunes.
  startLogRotation({ log });
  // Age out downloaded attachment copies; ingest prefetch would otherwise grow
  // ~/.relay-companion/attachments with the inbox forever.
  try {
    const { sweepStaleAttachmentFiles } = await import("./materializer.js");
    sweepStaleAttachmentFiles({ log });
  } catch (err) {
    log(`attachment sweep failed: ${err && err.message ? err.message : err}`);
  }
  // Re-register Windows autostart tasks that have gone missing. Without them the
  // machine has no logon start at all, and (before the updater stopped depending on
  // them) every self-update rolled itself back. Cheap query, no-ops off win32.
  try {
    ensureWindowsAutostartTasks({ log });
  } catch (err) {
    log(`autostart repair check failed: ${err && err.message ? err.message : err}`);
  }
  let client = new RelayClient();
  const me = await resolveMe(client, health);
  const { startAgentLocalServer } = await import("./agent-local-server.js");
  const { listRelayDestinations, deliverRelayToSession } = await import("./session-delivery.js");
  let localServer;
  async function closeLocalAgentConnection() {
    if (localServer) { await localServer.close(); localServer = null; }
  }
  async function bindLocalAgentConnection(user) {
    await closeLocalAgentConnection();
    try {
      // Keep this client bound for the service's lifetime. The receiver may
      // rebind its own client after an account switch; queued sends must not.
      const agentClient = new RelayClient();
      localServer = await startAgentLocalServer({ client: agentClient, accountId: user.id, apiUrl: agentClient.url, listDestinations: listRelayDestinations, deliver: deliverRelayToSession });
    } catch (error) { log(`local agent connection unavailable: ${error.message}`); }
  }
  await bindLocalAgentConnection(me.user);
  // Execute on this computer, in Claude: the pill asks, this service runs it.
  startRunsHere({ makeClient: () => new RelayClient(), config: readConfig, log });
  // Codex project state belongs to the signed-in Relay account. Never inspect
  // or rewrite historical Codex tasks while this installation is still signed
  // out; doing so can resurrect tasks from a previous owner before consent.
  startRelayCodexProjectRepairLoop({ log });
  // eslint-disable-next-line no-console
  console.log(`[relay] receiver for ${me.user.email}; polling every ${intervalMs}ms`);
  return runReceiverLoop({ client, me, intervalMs, log, closeLocalAgentConnection, bindLocalAgentConnection, health });
}

// After a wake the slow background parts (attachment prefetch, agent-session
// and topic syncs) wait this long. A closed Mac's Power Nap wakes last seconds
// (Sven's, 2026-11-24: every 15 minutes, 2-15 s each), and work started in one
// is cut off by the next sleep: it drains the battery and reads as failures.
// Delivery polling and local task wakes carry on. A real wake loses a minute.
const WAKE_SETTLE_MS = 60_000;

// Exercise the real orchestration in tests without registering OS services or
// touching an account. Production supplies the same defaults used below.
export async function runReceiverLoop({ client, me, intervalMs = 4000, log = () => {}, closeLocalAgentConnection = async () => {},
  bindLocalAgentConnection, health, stop = () => false, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  getFeatures = daemonProductFeatures, refreshFeatures = refreshDaemonProductFeatures,
  followAccount = followAccountDrift, makeClient = () => new RelayClient(),
  sessionTick = sessionControllerTick, topicsPoll = pollTopicsOnce, checkInTick = taskCheckInTick, reviewTick = taskReviewTick,
  autoTick = taskAutoExecuteTick,
  chatTick = taskAgentChatTick,
  attachments = processInboxAttachments, completionWakes = defaultProcessTaskCompletionWakes,
  wokeAt = () => lastWokeAt(), interrupted = (since) => wokeSince(since),
} = {}) {
  let features = getFeatures(log, me.user);
  let featureRefreshAt = Date.now() + ACCOUNT_FEATURE_REFRESH_MS;
  // The five-minute account refresh is a network call. It runs beside the loop,
  // never inside it: on a slow or broken connection the loop keeps ticking, and
  // the recovery check can tell "waiting on the network" from "stuck"
  // (2026-12-11: a patchy connection stalled this loop and Relay restarted).
  let featureRefresh = null;
  const boardsSwitched = sessionBoardsSwitch();
  // A step the loop must wait for is named, so a stall says what it waited on.
  const during = (name, operation) => (typeof health?.during === "function" ? health.during(name, operation) : operation());
  let topicsPolledAt = 0;
  // The first sweep waits a while after start, so a restart never wakes a session.
  let checkInsAt = Date.now();
  let reviewsAt = 0;
  let autoExecuteAt = 0;
  let meId = me?.user?.id || "";
  const components = createDaemonComponents({ health, log, wokeAt, facts: { "agent-sessions": scanReport } });
  for (; !stop();) {
    let settled = true;
    try { settled = Date.now() - (Number(wokeAt()) || 0) >= WAKE_SETTLE_MS; } catch {}
    components.inspect();
    if (client.accountDrift().status !== "same") await during("close-agent-connection", () => closeLocalAgentConnection());
    const rebound = await during("follow-account", () => followAccount({ client, log, role: "receiver", health }));
    if (rebound) {
      await during("bind-agent-connection", () => bindLocalAgentConnection(rebound.user));
      features = getFeatures(log, rebound.user);
      meId = rebound.user?.id || "";
      featureRefreshAt = Date.now() + ACCOUNT_FEATURE_REFRESH_MS;
    } else if (!featureRefresh && (boardsSwitched() || Date.now() >= featureRefreshAt)) {
      featureRefreshAt = Date.now() + ACCOUNT_FEATURE_REFRESH_MS;
      const refreshedFrom = features;
      featureRefresh = Promise.resolve()
        .then(() => refreshFeatures(client, refreshedFrom, log))
        // An account switch while the refresh was out owns the features now.
        .then((next) => { if (features === refreshedFrom && next) features = next; }, () => {})
        .finally(() => { featureRefresh = null; });
    }
    void components.run("inbox-background", async (track = (_stage, promise) => promise) => {
      const backgroundClient = makeClient();
      const isCurrent = () => backgroundClient.accountDrift().status === "same" && backgroundClient.url === secureRelayApiUrl(apiUrl());
      // Named jobs: a failure or a hang is reported as attachments or task-wakes.
      const results = await Promise.allSettled([
        ...(settled ? [track("attachments", Promise.resolve().then(() => attachments({ scope: inboxAccountScope(backgroundClient), isCurrent, log, interrupted })))] : []),
        track("task-wakes", Promise.resolve().then(() => completionWakes({ log }))),
      ]);
      const failed = results.find(result => result.status === "rejected");
      if (failed) throw failed.reason;
    });
    const featureSnapshot = features;
    // Do not rebind an in-flight operation's client during account switches.
    if (settled) void components.run("agent-sessions", () => sessionTick({ client: makeClient(), log, features: featureSnapshot }));
    if (features.taskExecution === true && settled && Date.now() - checkInsAt >= TASK_CHECK_IN_SWEEP_MS) {
      checkInsAt = Date.now();
      void components.run("task-check-ins", () => checkInTick({ client: makeClient(), log, features: featureSnapshot }));
    }
    if (features.taskExecution === true && settled && Date.now() - reviewsAt >= TASK_REVIEW_SWEEP_MS) {
      reviewsAt = Date.now();
      const reviewer = meId;
      void components.run("task-reviews", () => reviewTick({ client: makeClient(), log, features: featureSnapshot, me: reviewer }));
    }
    if (features.taskExecution === true && settled && Date.now() - autoExecuteAt >= autoExecuteIntervalMs()) {
      autoExecuteAt = Date.now();
      void components.run("auto-execute", () => autoTick({ client: makeClient(), log, features: featureSnapshot }));
    }
    if (features.taskExecution === true && settled) void chatTick({ makeClient, log, features: featureSnapshot });
    // Topics was retired on 2026-12-07 (folded into session boards): nothing
    // polls it any more, and the snapshot an older build left is emptied once
    // so no session is shown a stale topic list.
    components.disable("topics");
    if (topicsPolledAt === 0) {
      topicsPolledAt = Date.now();
      try { recordAgentTopicIndex(storeDir(), client?.token || "", { topics: [] }); } catch {}
    }
    health?.advance("running");
    await sleep(intervalMs);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runTaskDaemon().catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  });
}
