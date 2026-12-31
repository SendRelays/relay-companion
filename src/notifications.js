import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { currentUser, readConfig, taskLedgerPath } from "./config.js";
import { migrateContentValue } from "./content-field-migration.js";
import { withJsonLock, withJsonLockStrict } from "./state-lock.cjs";
import atomicJson from "./atomic-json.cjs";
import localTrace from "./local-trace.cjs";
import inboxItemIds from "./inbox-item-id.cjs";

const { canonicalInboxItemId } = inboxItemIds;
const { atomicWriteJsonSync } = atomicJson;
const { appendLocalTraces } = localTrace;

const DEFAULT_COMPANION_STATE = {
  version: 1,
  profile: {
    name: "",
    handle: "",
    email: "",
    inboxDir: "",
    contactCardRoots: [],
    transport: { type: "filesystem" },
  },
  contacts: [],
  packets: {},
  meetingNotes: {},
  setup: {},
  emailThreads: {},
  chats: {},
};

export function companionHome() {
  return process.env.RELAY_HOME || process.env.RELAY_COMPANION_HOME || path.join(os.homedir(), ".relay-companion");
}

export function companionStatePath(dir = companionHome()) {
  return path.join(dir, "state.json");
}

// Defaults stand in for a state file that is missing or corrupt. One that
// exists but could not be read just now (locked by antivirus or a sync tool on
// Windows) also reads as defaults, but is remembered here, and writing that
// stand-in back is skipped: it would replace the whole inbox cache.
const unreadableStates = new WeakSet();

function readCompanionState(statePath) {
  let text;
  try {
    text = fs.readFileSync(statePath, "utf8");
  } catch (error) {
    const state = structuredClone(DEFAULT_COMPANION_STATE);
    if (error && error.code !== "ENOENT") unreadableStates.add(state);
    return state;
  }
  try {
    return {
      ...structuredClone(DEFAULT_COMPANION_STATE),
      ...JSON.parse(text),
    };
  } catch {
    return structuredClone(DEFAULT_COMPANION_STATE);
  }
}

/**
 * Which contents state.json holds now, or null when that cannot be told. Every
 * writer replaces the file, so a write always moves at least one of these.
 * Read it BEFORE reading the file: a write in between then looks like a change.
 */
export function companionStateGeneration(statePath = companionStatePath()) {
  try {
    const { dev, ino, size, mtimeNs } = fs.statSync(statePath, { bigint: true });
    return `${statePath}:${dev}:${ino}:${size}:${mtimeNs}`;
  } catch { return null; }
}

// The inbox poll asks the same two questions every few seconds, and the answer
// is nearly always "nothing to change". Reading and parsing the whole store
// each time (1.8 MB on Shane's laptop, about 120 GB of reads a day,
// 2026-12-16) is skipped while both the store and the question are unchanged.
function unchangedSinceNoop() {
  let last = null;
  return {
    known: (generation, question) => generation !== null && last?.generation === generation && last.question === question,
    remember: (generation, question) => { last = { generation, question }; },
  };
}
const suppressionNoop = unchangedSinceNoop();
const readThroughNoop = unchangedSinceNoop();

function writeCompanionState(statePath, state) {
  if (unreadableStates.has(state)) {
    console.warn(`[relay] ${statePath} could not be read; not overwriting it this time`);
    return;
  }
  atomicWriteJsonSync(statePath, state, { mode: 0o600 });
}

/** Apply server tombstones to rows already staged by this companion. */
export function removeSuppressedCompanionItems(itemIds, { statePath = companionStatePath() } = {}) {
  const suppressed = new Set((itemIds || []).filter(Boolean).map(String));
  if (!suppressed.size) return 0;
  const question = JSON.stringify([...suppressed]);
  if (suppressionNoop.known(companionStateGeneration(statePath), question)) return 0;
  return withJsonLock(statePath, () => {
    const generation = companionStateGeneration(statePath);
    const state = readCompanionState(statePath);
    state.packets ||= {};
    let removed = 0;
    for (const [id, row] of Object.entries(state.packets)) {
      if (!suppressed.has(canonicalInboxItemId(id, row))) continue;
      delete state.packets[id];
      removed += 1;
    }
    if (removed) writeCompanionState(statePath, state);
    else if (!unreadableStates.has(state)) suppressionNoop.remember(generation, question);
    return removed;
  });
}

/** Reconcile an account-wide mark-all-read watermark onto already-staged rows. */
export function markCompanionItemsReadThrough(readAllAt, { statePath = companionStatePath() } = {}) {
  const cutoffMs = new Date(readAllAt || "").getTime();
  if (!Number.isFinite(cutoffMs)) return 0;
  if (readThroughNoop.known(companionStateGeneration(statePath), cutoffMs)) return 0;
  return withJsonLock(statePath, () => {
    const generation = companionStateGeneration(statePath);
    const state = readCompanionState(statePath);
    state.packets ||= {};
    let changed = 0;
    for (const row of Object.values(state.packets)) {
      if (!row || row.direction !== "inbound" || row.state === "read") continue;
      const reference = row.deliveryReferenceAt ||
        (row.relayNotificationKind === "plain_relay" ? row.updatedAt : row.createdAt);
      const referenceMs = new Date(reference || "").getTime();
      if (!Number.isFinite(referenceMs) || referenceMs > cutoffMs) continue;
      row.state = "read";
      changed += 1;
    }
    if (changed) writeCompanionState(statePath, state);
    else if (!unreadableStates.has(state)) readThroughNoop.remember(generation, cutoffMs);
    return changed;
  });
}

function accountMarker({ user = currentUser(), deviceId = readConfig().deviceId || "" } = {}) {
  return {
    userId: user?.id || "",
    email: user?.email || "",
    deviceId: deviceId || "",
  };
}

function stateBelongsToAccount(state, marker) {
  if (!marker.userId && !marker.email) return true;
  const account = state.account || {};
  if (!account.userId && !account.email) return false;
  if (account.userId && marker.userId && account.userId !== marker.userId) return false;
  if (account.email && marker.email && account.email !== marker.email) return false;
  return true;
}

export function resetCompanionStateForAccount(
  { user = currentUser(), deviceId = readConfig().deviceId || "", force = false } = {},
  { statePath = companionStatePath() } = {},
) {
  const marker = accountMarker({ user, deviceId });
  return withJsonLock(statePath, () => {
    const existing = readCompanionState(statePath);
    if (!force && stateBelongsToAccount(existing, marker)) {
      const account = existing.account || {};
      if (
        !existing.account ||
        account.userId !== marker.userId ||
        account.email !== marker.email ||
        account.deviceId !== marker.deviceId
      ) {
        // Re-pairing the same account replaces its device id. Preserve the
        // inbox (especially read rows), but bind future acknowledgements to
        // the fresh device so the state worker does not reject them.
        existing.account = { ...marker, resetAt: account.resetAt || null };
        writeCompanionState(statePath, existing);
      }
      return { reset: false, statePath };
    }
    const next = {
      ...structuredClone(DEFAULT_COMPANION_STATE),
      account: { ...marker, resetAt: new Date().toISOString() },
      profile: {
        ...structuredClone(DEFAULT_COMPANION_STATE.profile),
        transport: { type: "relay_api" },
      },
    };
    writeCompanionState(statePath, next);
    // The staging ledger belongs to the store that was just destroyed. Left
    // intact, its dedupe would permanently block re-staging every relay the
    // reset wiped, leaving the inbox empty while the server still has them.
    try {
      const ledgerFile = taskLedgerPath();
      const ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8")) || {};
      ledger.plainRelays = {};
      fs.writeFileSync(ledgerFile, `${JSON.stringify(ledger, null, 2)}\n`);
    } catch {}
    return { reset: true, statePath };
  });
}

// A staged row id may carry a colon (attention-item ids did by construction,
// e.g. `share_approval:task_9`), and a colon cannot appear in a Windows
// filename: it is the alternate-data-stream separator. Writing the id
// straight through meant every packet write on Windows died with EINVAL, so no
// such row could ever be staged there.
//
// Clean the name for the filesystem and keep a short digest of the EXACT id, so two
// ids that clean to the same string can never share a file. Same id always yields
// the same name, which is what lets a re-stage overwrite in place. Readers follow
// the contentPath recorded in state, so this only has to be stable, not pretty.
function packetFileName(id) {
  const raw = String(id || "");
  const clean = raw.replace(/[^0-9A-Za-z._-]+/g, "-").replace(/^[.]+/, "").slice(0, 80) || "packet";
  return `${clean}.${createHash("sha256").update(raw).digest("hex").slice(0, 8)}.json`;
}

function writeNotificationPacketContent(notification, packet, statePath) {
  const dir = path.join(path.dirname(statePath), "packets");
  const contentPath = path.join(dir, packetFileName(packet.id));
  atomicWriteJsonSync(contentPath, packet, { mode: 0o600 });
  return contentPath;
}

/**
 * Patch a staged row's attachments in place (the ingest prefetch writes the
 * acquired localPath values back after download). Deliberately writes ONLY the
 * attachments array — never the materialization-signature keys, which are
 * open-time state owned by the materializer.
 */
export function updateStagedRelayAttachments(relayId, attachments, { statePath = companionStatePath() } = {}) {
  if (!relayId || !Array.isArray(attachments)) return false;
  return withJsonLock(statePath, () => {
    const state = readCompanionState(statePath);
    const row = state.packets && state.packets[relayId];
    if (!row) return false;
    row.attachments = attachments;
    writeCompanionState(statePath, state);
    return true;
  });
}

// A reply link's kind, only when it names one of the two verbs and the link
// itself is present (a kind without a link means nothing).
function replyKindOf(record) {
  const kind = record && record.inReplyToRelayId ? String(record.replyKind || "") : "";
  return kind === "thread" || kind === "quote" ? kind : "";
}

export function stagePlainRelayItem(entry, { statePath, forceUnread = false, isCurrent } = {}) {
  const [outcome] = stagePlainRelayItems([{ ...entry, forceUnread }], { statePath, isCurrent });
  if (outcome.error) throw outcome.error;
  return outcome.result;
}

/**
 * Stage several messages, 50 to one read and one write of the whole inbox file.
 * One at a time, catching up on 200 messages rewrote that file 200 times.
 * Answers one { result } or { error } per entry, in order: a message that
 * cannot be staged never takes the others with it.
 */
export function stagePlainRelayItems(entries, { statePath = companionStatePath(), isCurrent = () => true } = {}) {
  // The app's window waits two seconds for this file, so no lock is held for more.
  const parts = [];
  for (let from = 0; from < entries.length; from += STAGED_TOGETHER) {
    parts.push(...stageTogether(entries.slice(from, from + STAGED_TOGETHER), { statePath, isCurrent }));
  }
  return parts;
}

const STAGED_TOGETHER = 50;

function stageTogether(entries, { statePath, isCurrent }) {
  // STRICT lock: an unlocked stage racing a pill write can be clobbered by the
  // last-writer-wins rename, and the daemon's ledger would never re-stage the
  // relay — a permanently invisible message. Failing the poll and retrying in
  // 4s is strictly better. An error keeps the caller's no-ledger-on-error path.
  let strict;
  try {
    strict = withJsonLockStrict(statePath, () => {
      if (!isCurrent()) throw new Error("Inbox account changed before staging");
      const state = readCompanionState(statePath);
      state.packets ||= {};
      state.chats ||= {};
      const outcomes = entries.map((entry) => {
        try { return { result: stageRow(state, entry, statePath) }; }
        catch (error) { return { error }; }
      });
      if (!outcomes.some((outcome) => outcome.result)) return outcomes;
      writeCompanionState(statePath, state);
      // Verified read-back before the caller may ledger an item: the row must
      // actually be on disk, or the ledger would permanently swallow the relay.
      const persisted = readCompanionState(statePath);
      return outcomes.map((outcome) => outcome.error || persisted.packets?.[outcome.result.itemId]
        ? outcome
        : { error: new Error(`staged relay ${outcome.result.itemId} missing on read-back`) });
    });
  } catch (error) {
    return entries.map(() => ({ error }));
  }
  if (!strict.ok) {
    return entries.map(({ item }) => ({ error: new Error(`state lock unavailable (${strict.reason}); relay ${item?.relayId} not staged`) }));
  }
  appendLocalTraces(strict.value.flatMap(({ result }, index) => result ? [{
    event: "relay_staged",
    relayId: result.itemId,
    surface: "relay_pill",
    state: result.stagedState || "unknown",
    restored: Boolean(entries[index].forceUnread || entries[index].item.restoredAt),
  }] : []), { home: path.dirname(statePath) });
  return strict.value;
}

// Puts one message's row into `state` and its content on disk. The caller holds
// the lock and writes the state.
function stageRow(state, { item, packet, attachmentUrls = {}, forceUnread = false }, statePath) {
  if (!item?.relayId) throw new Error("stagePlainRelayItem requires an inbox item with relayId");
  // A rolling API deploy may briefly return a pre-v3 packet to a v3+ client.
  // Normalize at the wire boundary on every ingest so retired field names can
  // never overwrite the canonical two-document store after its one-time sweep.
  packet = packet && typeof packet === "object" ? structuredClone(packet) : {};
  migrateContentValue(packet);
  const now = new Date().toISOString();
  const existing = state.packets[item.relayId] || {};
  const content = {
    ...(packet || {}),
    id: item.relayId,
    briefingMarkdown: packet?.forHuman || item.preview || "",
    attachmentUrls,
    delivery: {
      transport: "relay_api",
      targetSurfaces: packet?.targetSurfaces || ["codex", "claude_code"],
      recipientInboxDir: "",
      outboxPath: null,
      inboxPath: null,
    },
  };
  const contentPath = writeNotificationPacketContent({ id: item.relayId }, content, statePath);
  const preserveSetupUnread = existing.setupImportedUnread === true && existing.state === "unread";
  const editedRevision = Boolean(existing.id && item.editedAt && item.editedAt !== existing.editedAt);
  const readState = forceUnread || preserveSetupUnread || editedRevision
    ? "unread"
    : existing.state === "read" || item.state === "read" || item.state === "acknowledged"
      ? "read"
      : "unread";
  const row = {
    ...existing,
    id: item.relayId,
    direction: "inbound",
    state: readState,
    kind: item.kind || packet?.kind || "message",
    // A task is still an ordinary relay on the wire; the notification kind is
    // what gives it the Task chip and the Start verb in the pill. Distinct from
    // the legacy (hidden) "task_request" protocol kind on purpose.
    relayNotificationKind: (item.kind || packet?.kind) === "task" ? "task" : "plain_relay",
    urgency: "normal",
    // Task receipt timestamps, present only on kind "task" items. The server
    // is authoritative once it has them; until then keep a locally stamped
    // value (the preview writes one at Start) instead of reverting to null.
    taskState: item.taskState || existing.taskState || ((item.kind || packet?.kind) === "task" ? "requested" : null),
    taskAcceptedAt: item.taskAcceptedAt || existing.taskAcceptedAt || null,
    taskStartedAt: item.taskStartedAt || existing.taskStartedAt || null,
    taskRunOwner: item.taskRunOwner || existing.taskRunOwner || null,
    taskCompletedAt: item.taskCompletedAt || existing.taskCompletedAt || null,
    // A person's close (Reject / Cancel / Done by hand) and who did it; the
    // result id lets every Done point at its completion letter.
    taskRejectedAt: item.taskRejectedAt || existing.taskRejectedAt || null,
    taskCancelledAt: item.taskCancelledAt || existing.taskCancelledAt || null,
    taskClosedBy: item.taskClosedBy || existing.taskClosedBy || null,
    taskResultRelayId: item.taskResultRelayId || existing.taskResultRelayId || null,
    // An Everyone Task’s assignment and its live roster: the server owns both,
    // so a fresh projection always wins over the staged copy.
    taskAssignment: item.taskAssignment || existing.taskAssignment || null,
    taskRoster: Array.isArray(item.taskRoster) ? item.taskRoster : (existing.taskRoster || null),
    taskRosterCounts: item.taskRosterCounts || existing.taskRosterCounts || null,
    // Channel Task ownership is live projection state, not packet content.
    taskClaim: item.taskClaim || existing.taskClaim || null,
    // The risk check this person's own computer made of a Task sent to them.
    taskReview: item.taskReview || existing.taskReview || null,
    // Auto-execute (docs/AUTO_EXECUTE.md): the reader's own run of a Task sent
    // to them, the agent's progress on it, whether the sender's Task waits on
    // its recipient, and a notice Auto-execute filed. All live projections.
    autoExecute: item.autoExecute ?? existing.autoExecute ?? null,
    // Why this Task started by itself, or why it waits for the person.
    autoStart: item.autoStart || null,
    taskUpdates: Array.isArray(item.taskUpdates) ? item.taskUpdates : (existing.taskUpdates || null),
    taskWaiting: item.taskWaiting === true,
    // The working agent's estimate of the time left; gone when the server stops sending it.
    taskTimeLeft: item.taskTimeLeft || null,
    // Its run stopped before the Task was done; a new start clears it.
    taskStoppedAt: item.taskStoppedAt || null,
    autoExecuteNotice: item.autoExecuteNotice ?? existing.autoExecuteNotice ?? null,
    // The sender-declared nature (event, decision, plan, finding, opinion,
    // question) travels with the packet so the reader can label the message.
    nature: item.nature || existing.nature || null,
    classification: item.classification ?? (item.editedAt && item.editedAt !== existing.editedAt ? null : existing.classification) ?? null,
    // The completion species has to survive staging or the pill cannot tell an
    // agent's report from correspondence, and it lands in the chat with a
    // person (David, twice). packet.type is the sender's declared type.
    type: packet?.type || item.type || existing.type || null,
    senderName: item.sender?.name || packet?.sender?.name || "Someone",
    // The address is what lets the pill show a contact-book name instead of an
    // account handle: a Relay account is named by whatever the person signed up
    // with, which is usually their email prefix.
    senderEmail: item.sender?.email || packet?.sender?.email || "",
    // Auto-execute matches a Task's sender to a permission by account, never by name.
    senderUserId: item.sender?.relayUserId || packet?.senderUserId || "",
    // An untitled relay is a typed text: staging must NOT manufacture a title
    // ("Relay", or the preview promoted to a subject) or every downstream
    // body-first fallback is defeated and the pill shows the word "Relay"
    // instead of the message.
    title: item.title || packet?.title || "",
    displayTitle: item.title || packet?.title || item.displayTitle || "",
    briefingMarkdown: packet?.forHuman || item.preview || "",
    forHuman: packet?.forHuman || item.preview || "",
    // THE AGENT LANE — the relay's second document. It rides the PACKET (the
    // inbox list item carries only a preview), and staging never copied it, so
    // the reader's folder — "For you" / "For <their agent app>" — could not
    // render however carefully the sender split the relay (David, live:
    // "where's the folder stuff?"). The tabs are gated on this being non-empty.
    forAgent: packet?.forAgent || "",
    createdAt: item.createdAt || packet?.createdAt || now,
    updatedAt: item.updatedAt || now,
    editedAt: item.editedAt || packet?.editedAt || null,
    deletedAt: item.deletedAt || packet?.deletedAt || null,
    // Thread identity travels with the staged row so the pill can group an
    // exchange and keep its unread counting stable per thread.
    inReplyToRelayId: item.inReplyToRelayId || packet?.inReplyToRelayId || null,
    // What the sender meant by that link: "thread" (Reply in thread) or
    // "quote" (Quote). The pill folds and draws quote cards from this alone,
    // so a row staged without it showed every reply as a plain message.
    replyKind: replyKindOf(item) || replyKindOf(packet) || replyKindOf(existing) || null,
    threadId: item.threadId || packet?.threadId || item.relayId,
    // The conversation's name, carried on every item by the API so the pill can
    // label a thread without fetching it.
    threadTitle: item.threadTitle || packet?.threadTitle || null,
    // Stable group facts must survive local staging. Without these, a group
    // with only one person speaking looked like a 1:1 chat with that person.
    groupSendId: item.groupSendId || packet?.groupSendId || null,
    recipientGroupId: item.recipientGroupId || packet?.recipientGroupId || null,
    recipientGroupName: item.recipientGroupName || packet?.recipientGroupName || null,
    recipientMentioned: item.recipientMentioned ?? packet?.recipientMentioned ?? existing.recipientMentioned,
    // Rows copied in from an account's earlier history stay visibly
    // non-runnable and are staged as read.
    historyImported: packet?.historyImported === true || item.historyImported === true,
    // A restoration is a fresh inbox delivery even when the underlying relay was
    // read before deletion. Use that timestamp so an older account read-all
    // cutoff cannot immediately collapse the restored row back to read.
    deliveryReferenceAt: item.restoredAt || item.updatedAt || item.createdAt || now,
    stagedAt: now,
    actionUrl: "/app/relays",
    action: { type: "open", url: "/app/relays" },
    taskId: null,
    participantId: null,
    messageId: null,
    provider: null,
    // The WORKSPACE PASSPORT rides with the row: it is how the open path routes
    // a relay to the repo it belongs to (cwd-select.js). Dropping it here is why
    // every relay landed in the default folder — the sender's passport survived
    // the API in packet.source and died at staging (David's live report).
    source: packet?.source || item.source || null,
    contentPath,
    filePath: contentPath,
    attachments: packet?.attachments || [],
    attachmentUrls,
    materializationDeferredReason: "relay_pill",
    materializedSurfaces: existing.materializedSurfaces || { codex: false, claudeCode: false, claudeCowork: false },
    setupImportedUnread: forceUnread || preserveSetupUnread || undefined,
  };
  state.packets[item.relayId] = row;
  return {
    ok: true,
    transport: "relay_companion",
    statePath,
    itemId: item.relayId,
    stagedState: row.state,
    actionUrl: row.actionUrl,
    contentPath,
  };
}

// Sent relays normally live only in the API-backed Sent list. Stage a durable,
// non-inbox row on first open so the existing lazy materializer can create (and
// subsequently reuse) the same native Claude/Codex session it creates for an
// inbound relay. `direction: "outbound"` deliberately keeps this synthetic row
// out of the Relays column while preserving its materialization metadata.
export function stageSentRelayItem(
  { item, sender = {} },
  { statePath = companionStatePath() } = {},
) {
  if (!item?.relayId) throw new Error("stageSentRelayItem requires a sent item with relayId");
  return withJsonLock(statePath, () => {
    const state = readCompanionState(statePath);
    state.packets ||= {};
    state.chats ||= {};
    // A self-sent relay can also exist as an inbound packet under item.relayId.
    // Use a distinct, filename-safe key so opening Sent never overwrites or
    // reorients the copy shown in the Relays column.
    const materializationId = `sent_${item.relayId}`;
    const existing = state.packets[materializationId] || {};
    const now = new Date().toISOString();
    const existingAttachments = new Map(
      (Array.isArray(existing.attachments) ? existing.attachments : [])
        .filter((attachment) => attachment?.id)
        .map((attachment) => [attachment.id, attachment]),
    );
    const attachments = (Array.isArray(item.attachments) ? item.attachments : []).map((attachment) => {
      const prior = existingAttachments.get(attachment?.id);
      return prior?.localPath ? { ...attachment, localPath: prior.localPath } : attachment;
    });
    // The newest Sent items carry a signed downloadUrl beside the durable
    // openUrl; the materializer fetches a signed entry directly and would have
    // to mint one for the durable route. Prefer it while it is fresh.
    const attachmentUrls = Object.fromEntries(
      attachments
        .filter((attachment) => attachment?.id && (attachment?.downloadUrl || attachment?.openUrl))
        .map((attachment) => [attachment.id, attachment.downloadUrl || attachment.openUrl]),
    );
    const senderName = String(sender.name || sender.email || "You").trim() || "You";
    const recipient = item.recipient || { name: "Recipient" };
    // Same rule as inbound staging: an untitled sent row is a typed text, and
    // manufacturing a subject here defeats every body-first fallback downstream.
    const title = item.title || item.displayTitle || "";
    const forHuman = item.forHuman || item.preview || "";
    const forAgent = item.forAgent || "";
    const content = {
      id: materializationId,
      sourceRelayId: item.relayId,
      createdAt: item.createdAt || now,
      editedAt: item.editedAt || null,
      deletedAt: item.deletedAt || null,
      kind: item.kind || "message",
      title,
      displayTitle: title,
      forHuman,
      // `/v1/sent` carries the complete second Relay document. Keep it in the
      // durable packet as well as the projected row so both providers receive
      // the same two-document handoff when a sent Relay is opened later.
      forAgent,
      source: item.source || { host: "unknown" },
      sender: { name: senderName, ...(sender.email ? { email: sender.email } : {}) },
      recipient,
      attachments,
      attachmentUrls,
      // Thread identity so opening a sent message inside a conversation seeds
      // the whole exchange (materializer attachThreadTranscript), same as the
      // inbound side. An item without one must not clobber a previously staged
      // id (this row is re-staged on every open).
      threadId: item.threadId || existing.threadId || null,
      threadTitle: item.threadTitle || existing.threadTitle || null,
      groupSendId: item.groupSendId || existing.groupSendId || null,
      recipientGroupId: item.recipientGroupId || existing.recipientGroupId || null,
      recipientGroupName: item.recipientGroupName || existing.recipientGroupName || null,
      recipientMentioned: item.recipientMentioned ?? existing.recipientMentioned,
      inReplyToRelayId: item.inReplyToRelayId || existing.inReplyToRelayId || null,
      replyKind: replyKindOf(item) || replyKindOf(existing) || null,
      // A sibling of recipient, not a property of it, so the field-by-field
      // allowlist above drops it unless it is named here. Without this line the
      // sender's own seed can never tell a minted link from an ordinary send.
      shareLink: item.shareLink || existing.shareLink || null,
    };
    const contentPath = writeNotificationPacketContent({ id: materializationId }, content, statePath);
    const row = {
      ...existing,
      ...content,
      direction: "outbound",
      state: "read",
      relayNotificationKind: "sent_relay",
      senderName,
      recipient,
      briefingMarkdown: forHuman,
      updatedAt: item.updatedAt || now,
      stagedAt: existing.stagedAt || now,
      contentPath,
      filePath: contentPath,
      attachmentUrls,
      sentDelivery: item.delivery || null,
      materializationDeferredReason: "sent_relay_pill",
      materializedSurfaces:
        existing.materializedSurfaces || { codex: false, claudeCode: false, claudeCowork: false },
    };
    state.packets[materializationId] = row;
    writeCompanionState(statePath, state);
    return {
      ok: true,
      transport: "relay_companion",
      statePath,
      itemId: materializationId,
      relayId: item.relayId,
      contentPath,
    };
  });
}
