import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  companionStatePath,
  markCompanionItemsReadThrough,
  removeSuppressedCompanionItems,
  resetCompanionStateForAccount,
  stagePlainRelayItem,
  stagePlainRelayItems,
  stageSentRelayItem,
} from "../src/notifications.js";
import { pollOrdinaryRelayOnce } from "../src/task-daemon.js";

test("stagePlainRelayItem writes an ordinary relay row for the existing pill UI", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-plain-row-test-"));
  const statePath = companionStatePath(dir);
  const result = stagePlainRelayItem(
    {
      item: {
        relayId: "relay_1",
        state: "delivered",
        kind: "message",
        title: "Checking in",
        preview: "How are you doing?",

        sender: { name: "Sven", email: "sven@example.com" },
        createdAt: "2026-06-29T10:00:00.000Z",
        updatedAt: "2026-06-29T10:00:01.000Z",
      },
      packet: {
        schemaVersion: 2,
        id: "relay_1",
        createdAt: "2026-06-29T10:00:00.000Z",
        kind: "message",
        title: "Checking in",
        displayTitle: "From Sven: Checking in",
        forHuman: "How are you doing?",
        forAgent: "",
        sender: { name: "Sven", email: "sven@example.com" },
        recipient: { name: "David", email: "david@example.com" },
        source: { host: "relay-mcp" },
        targetSurfaces: ["codex"],
        attachments: [],
      },
    },
    { statePath },
  );

  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  const row = state.packets.relay_1;
  assert.equal(result.itemId, "relay_1");
  assert.equal(row.relayNotificationKind, "plain_relay");
  assert.equal(row.direction, "inbound");
  assert.equal(row.state, "unread");
  assert.equal(row.senderName, "Sven");
  assert.equal(row.title, "Checking in");
  assert.equal(row.forHuman, "How are you doing?");

  const packet = JSON.parse(fs.readFileSync(result.contentPath, "utf8"));
  assert.equal(packet.schemaVersion, 2);
  assert.equal(packet.delivery.transport, "relay_api");
});

// The pill folds a Reply in thread and draws a Quote's card from replyKind
// alone. Staging dropped it from 79e463e2 (2026-10-19) until this test, so every
// delivered reply showed as a plain message (found 2026-12-01).
test("staging keeps what a reply link means: Reply in thread or Quote", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-reply-kind-test-"));
  const statePath = companionStatePath(dir);
  const reply = (relayId, replyKind) => ({
    relayId,
    state: "delivered",
    kind: "message",
    preview: "sick!",
    sender: { name: "Sven", email: "sven@example.com" },
    createdAt: "2026-11-30T13:57:01.922Z",
    updatedAt: "2026-11-30T13:57:01.922Z",
    inReplyToRelayId: "relay_parent",
    ...(replyKind ? { replyKind } : {}),
  });
  const packetFor = (item) => ({
    schemaVersion: 3, id: item.relayId, createdAt: item.createdAt, kind: "message",
    forHuman: "sick!", forAgent: "", sender: item.sender, recipient: { name: "Shane" },
    targetSurfaces: [], attachments: [], inReplyToRelayId: "relay_parent",
    ...(item.replyKind ? { replyKind: item.replyKind } : {}),
  });

  for (const [id, kind] of [["relay_thread", "thread"], ["relay_quote", "quote"]]) {
    const item = reply(id, kind);
    stagePlainRelayItem({ item, packet: packetFor(item) }, { statePath });
  }
  // The inbox list item may omit the kind; the packet still carries it.
  const listOnly = reply("relay_packet_kind");
  stagePlainRelayItem({ item: listOnly, packet: { ...packetFor(listOnly), replyKind: "thread" } }, { statePath });
  // A link with no kind (an agent's follow-up, a Task event) stays without one.
  const bare = reply("relay_bare");
  stagePlainRelayItem({ item: bare, packet: packetFor(bare) }, { statePath });

  const rows = JSON.parse(fs.readFileSync(statePath, "utf8")).packets;
  assert.equal(rows.relay_thread.replyKind, "thread");
  assert.equal(rows.relay_quote.replyKind, "quote");
  assert.equal(rows.relay_packet_kind.replyKind, "thread");
  assert.equal(rows.relay_bare.replyKind, null);

  stageSentRelayItem({ item: { ...reply("relay_sent_quote", "quote"), recipient: { name: "Sven" } } }, { statePath });
  assert.equal(JSON.parse(fs.readFileSync(statePath, "utf8")).packets.sent_relay_sent_quote.replyKind, "quote");
});

test("a newly edited revision makes an already-read Relay unread again", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edited-unread-test-"));
  const statePath = companionStatePath(dir);
  const packet = {
    schemaVersion: 3,
    id: "relay_edited_1",
    createdAt: "2026-08-31T08:00:00.000Z",
    kind: "message",
    forHuman: "Before",
    forAgent: "",
    sender: { name: "Shane" },
    recipient: { name: "David" },
    targetSurfaces: [],
    attachments: [],
  };
  stagePlainRelayItem({
    item: {
      relayId: packet.id,
      state: "read",
      kind: "message",
      preview: packet.forHuman,
      sender: packet.sender,
      createdAt: packet.createdAt,
      updatedAt: "2026-08-31T08:01:00.000Z",
    },
    packet,
  }, { statePath });
  assert.equal(JSON.parse(fs.readFileSync(statePath, "utf8")).packets[packet.id].state, "read");

  const editedAt = "2026-08-31T09:00:00.000Z";
  stagePlainRelayItem({
    item: {
      relayId: packet.id,
      state: "delivered",
      kind: "message",
      preview: "After",
      sender: packet.sender,
      createdAt: packet.createdAt,
      updatedAt: editedAt,
      editedAt,
    },
    packet: { ...packet, forHuman: "After", editedAt },
  }, { statePath });
  const edited = JSON.parse(fs.readFileSync(statePath, "utf8")).packets[packet.id];
  assert.equal(edited.state, "unread");
  assert.equal(edited.forHuman, "After");
  assert.equal(edited.editedAt, editedAt);
});

test("an acknowledged history import is staged as read and remains visibly non-runnable", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-history-row-test-"));
  const statePath = companionStatePath(dir);
  stagePlainRelayItem({
    item: {
      relayId: "erelay_imported_1",
      state: "acknowledged",
      kind: "task",
      taskState: "completed",
      historyImported: true,
      preview: "An earlier Task.",
      sender: { name: "David" },
    },
    packet: {
      schemaVersion: 3,
      id: "erelay_imported_1",
      kind: "task",
      taskState: "completed",
      historyImported: true,
      forHuman: "An earlier Task.",
      forAgent: "Historical agent payload.",
      sender: { name: "David" },
      recipient: { name: "Shane" },
      targetSurfaces: [],
      attachments: [],
    },
  }, { statePath });
  const row = JSON.parse(fs.readFileSync(statePath, "utf8")).packets.erelay_imported_1;
  assert.equal(row.state, "read");
  assert.equal(row.historyImported, true);
  assert.equal(row.taskState, "completed");
});

test("stagePlainRelayItem canonicalizes a mixed-version packet on every ingest", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-ingress-fields-test-"));
  const statePath = companionStatePath(dir);
  const oldHuman = "body" + "Markdown";
  const oldAgent = "user" + "Instructions";
  const result = stagePlainRelayItem(
    {
      item: {
        relayId: "relay_mixed_1",
        state: "delivered",
        kind: "message",
        title: "Complete documents survive",
        preview: "short preview…",
        sender: { name: "Sven", email: "sven@example.com" },
      },
      packet: {
        schemaVersion: 2,
        id: "relay_mixed_1",
        title: "Complete documents survive",
        [oldHuman]: "the complete human document",
        [oldAgent]: "the complete agent document",
      },
    },
    { statePath },
  );
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  const packet = JSON.parse(fs.readFileSync(result.contentPath, "utf8"));
  assert.equal(state.packets.relay_mixed_1.forHuman, "the complete human document");
  assert.equal(state.packets.relay_mixed_1.forAgent, "the complete agent document");
  assert.equal(packet.forHuman, "the complete human document");
  assert.equal(packet.forAgent, "the complete agent document");
  assert.equal(JSON.stringify({ state, packet }).includes(oldHuman), false);
  assert.equal(JSON.stringify({ state, packet }).includes(oldAgent), false);
});

test("stagePlainRelayItem persists thread identity onto the staged row", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-thread-stage-test-"));
  const statePath = companionStatePath(dir);

  // A reply carries both its parent pointer and the thread root.
  stagePlainRelayItem(
    {
      item: {
        relayId: "relay_reply_1",
        state: "delivered",
        kind: "message",
        title: "Re: Checking in",
        preview: "Doing well, you?",
        sender: { name: "Sven", email: "sven@example.com" },
        createdAt: "2026-06-29T10:05:00.000Z",
        updatedAt: "2026-06-29T10:05:01.000Z",
        inReplyToRelayId: "relay_root_1",
        threadId: "relay_root_1",
      },
      packet: {
        schemaVersion: 2,
        id: "relay_reply_1",
        createdAt: "2026-06-29T10:05:00.000Z",
        kind: "message",
        title: "Re: Checking in",
        displayTitle: "From Sven: Re: Checking in",
        forHuman: "Doing well, you?",
        forAgent: "",
        sender: { name: "Sven", email: "sven@example.com" },
        recipient: { name: "David", email: "david@example.com" },
        source: { host: "relay-mcp" },
        targetSurfaces: [],
        attachments: [],
        inReplyToRelayId: "relay_root_1",
        threadId: "relay_root_1",
      },
    },
    { statePath },
  );
  const reply = JSON.parse(fs.readFileSync(statePath, "utf8")).packets.relay_reply_1;
  assert.equal(reply.threadId, "relay_root_1");
  assert.equal(reply.inReplyToRelayId, "relay_root_1");

  // A standalone item from an older server (no threadId on the wire) roots its
  // own thread so pill-side grouping always has a key.
  stagePlainRelayItem(
    {
      item: {
        relayId: "relay_solo_1",
        state: "delivered",
        kind: "message",
        title: "Standalone",
        preview: "No thread fields on this one.",
        sender: { name: "Sven", email: "sven@example.com" },
        createdAt: "2026-06-29T11:00:00.000Z",
        updatedAt: "2026-06-29T11:00:01.000Z",
      },
    },
    { statePath },
  );
  const solo = JSON.parse(fs.readFileSync(statePath, "utf8")).packets.relay_solo_1;
  assert.equal(solo.threadId, "relay_solo_1");
  assert.equal(solo.inReplyToRelayId, null);
});

test("stageSentRelayItem creates a durable outbound materialization row and preserves an existing session", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-sent-row-test-"));
  const statePath = companionStatePath(dir);
  fs.writeFileSync(statePath, JSON.stringify({
    packets: {
      sent_relay_sent_1: {
        id: "sent_relay_sent_1",
        threadId: "thread_existing",
        attachments: [{ id: "att_1", name: "launch-note.pdf", localPath: "/tmp/relay/launch-note.pdf" }],
        materializedSurfaces: { codex: true, claudeCode: false, claudeCowork: false },
      },
    },
  }));

  const result = stageSentRelayItem(
    {
      sender: { name: "David", email: "david@example.com" },
      item: {
        relayId: "relay_sent_1",
        state: "delivered",
        createdAt: "2026-07-09T12:00:00.000Z",
        updatedAt: "2026-07-09T12:01:00.000Z",
        kind: "message",
        title: "Launch note",
        displayTitle: "From David: Launch note",
        recipient: { name: "Sven", email: "sven@example.com", onRelay: true },
        preview: "Please review the launch note.",
        forHuman: "Please review the launch note before Friday.",
        forAgent: "Check the launch gates and annotate any risks.",
        source: {
          host: "relay-mcp",
          workspace: { kind: "git", key: "github.com/acme/relay", label: "relay" },
          repo: { name: "relay", originKey: "github.com/acme/relay" },
        },
        delivery: { channel: "device", state: "delivered" },
        hasAttachments: true,
        attachments: [
          {
            id: "att_1",
            name: "launch-note.pdf",
            contentType: "application/pdf",
            bytes: 2048,
            openUrl: "https://api.sendrelays.test/storage/launch-note.pdf?sig=test",
          },
        ],
      },
    },
    { statePath },
  );

  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  const row = state.packets.sent_relay_sent_1;
  assert.equal(result.itemId, "sent_relay_sent_1");
  assert.equal(result.relayId, "relay_sent_1");
  assert.equal(row.sourceRelayId, "relay_sent_1");
  assert.equal(row.direction, "outbound");
  assert.equal(row.relayNotificationKind, "sent_relay");
  assert.equal(row.recipient.name, "Sven");
  assert.equal(row.forHuman, "Please review the launch note before Friday.");
  assert.equal(row.forAgent, "Check the launch gates and annotate any risks.");
  assert.equal(row.attachmentUrls.att_1, "https://api.sendrelays.test/storage/launch-note.pdf?sig=test");
  assert.equal(row.attachments[0].localPath, "/tmp/relay/launch-note.pdf");
  assert.equal(row.source.workspace.key, "github.com/acme/relay");
  assert.equal(row.threadId, "thread_existing");
  assert.equal(row.materializedSurfaces.codex, true);
  const content = JSON.parse(fs.readFileSync(result.contentPath, "utf8"));
  assert.equal(content.displayTitle, "Launch note");
  assert.equal(content.forAgent, "Check the launch gates and annotate any risks.");
  assert.equal(content.recipient.email, "sven@example.com");
  assert.equal(content.source.workspace.key, "github.com/acme/relay");
  assert.equal(state.packets.relay_sent_1, undefined);
});

test("server tombstones remove already-staged rows deleted on the website or through MCP", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-suppressed-test-"));
  const statePath = companionStatePath(dir);
  fs.writeFileSync(statePath, JSON.stringify({
    version: 1,
    packets: {
      relay_deleted: { id: "relay_deleted", state: "unread" },
      relay_kept: { id: "relay_kept", state: "unread" },
      "task_cancelled:task_old:2026-07-07T15:37:51.741Z": {
        id: "task_cancelled:task_old:2026-07-07T15:37:51.741Z",
        relayNotificationKind: "task_cancelled",
        taskId: "task_old",
        state: "unread",
      },
    },
  }));
  assert.equal(removeSuppressedCompanionItems(["relay_deleted", "task_cancelled:task_old", "missing"], { statePath }), 2);
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(state.packets.relay_deleted, undefined);
  assert.equal(state.packets["task_cancelled:task_old:2026-07-07T15:37:51.741Z"], undefined);
  assert.equal(state.packets.relay_kept.id, "relay_kept");
  assert.equal(removeSuppressedCompanionItems(["relay_deleted"], { statePath }), 0);
});

test("account read watermark marks only deliveries at or before the cutoff", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-read-through-test-"));
  const statePath = companionStatePath(dir);
  fs.writeFileSync(statePath, JSON.stringify({
    version: 1,
    packets: {
      old_task: {
        id: "old_task",
        direction: "inbound",
        state: "unread",
        relayNotificationKind: "task_completed",
        createdAt: "2026-07-14T09:00:00.000Z",
      },
      new_task: {
        id: "new_task",
        direction: "inbound",
        state: "unread",
        relayNotificationKind: "task_completed",
        deliveryReferenceAt: "2026-07-14T11:00:00.000Z",
        createdAt: "2026-07-13T09:00:00.000Z",
      },
      outbound: { id: "outbound", direction: "outbound", state: "unread", createdAt: "2026-07-13T09:00:00.000Z" },
    },
  }));
  assert.equal(markCompanionItemsReadThrough("2026-07-14T10:00:00.000Z", { statePath }), 1);
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(state.packets.old_task.state, "read");
  assert.equal(state.packets.new_task.state, "unread");
  assert.equal(state.packets.outbound.state, "unread");
});

test("resetCompanionStateForAccount clears stale rows from a previous account", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-account-reset-test-"));
  const statePath = companionStatePath(dir);
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      version: 1,
      account: { userId: "usr_old", email: "old@example.com", deviceId: "dev_old" },
      packets: {
        stale: { id: "stale", direction: "inbound", state: "unread", title: "Old relay" },
      },
    }),
  );

  const result = resetCompanionStateForAccount(
    { user: { id: "usr_new", email: "new@example.com" }, deviceId: "dev_new" },
    { statePath },
  );

  assert.equal(result.reset, true);
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(state.account.userId, "usr_new");
  assert.equal(state.account.email, "new@example.com");
  assert.deepEqual(state.packets, {});
});

test("resetCompanionStateForAccount preserves read rows when the same account reconnects", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-account-reconnect-test-"));
  const statePath = companionStatePath(dir);
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      version: 1,
      account: { userId: "usr_same", email: "same@example.com", deviceId: "dev_old" },
      packets: {
        old_task: { id: "old_task", direction: "inbound", state: "read", title: "Already read" },
      },
    }),
  );

  const result = resetCompanionStateForAccount(
    { user: { id: "usr_same", email: "same@example.com" }, deviceId: "dev_new" },
    { statePath },
  );

  assert.equal(result.reset, false);
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(state.packets.old_task.state, "read");
  assert.equal(state.account.deviceId, "dev_new");
});

test("pollOrdinaryRelayOnce restages a restored ordinary relay as a fresh unread delivery", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-restored-ordinary-poll-test-"));
  process.env.RELAY_CONFIG_DIR = dir;
  const restoredAt = "2026-07-14T11:00:00.000Z";
  const item = {
    relayId: "relay_restored",
    state: "read",
    title: "Restored relay",
    sender: { name: "Jordan" },
    createdAt: "2026-07-13T10:00:00.000Z",
    updatedAt: "2026-07-13T10:00:01.000Z",
    restoredAt,
  };
  const client = {
    async inbox() {
      return { items: [item] };
    },
    async fetchRelay() {
      return {
        packet: {
          schemaVersion: 2,
          id: item.relayId,
          createdAt: item.createdAt,
          kind: "message",
          title: item.title,
          forHuman: "Hello again.",
          sender: item.sender,
          recipient: { name: "David" },
          source: { host: "relay-mcp" },
          targetSurfaces: [],
          attachments: [],
        },
        attachmentUrls: {},
      };
    },
  };
  const staged = [];

  await pollOrdinaryRelayOnce({
    client,
    stagePlainRelay: (payload, options) => staged.push({ payload, options }),
    log: () => {},
  });

  assert.equal(staged.length, 1);
  assert.equal(staged[0].options.forceUnread, true);

  staged.length = 0;
  await pollOrdinaryRelayOnce({
    client,
    stagePlainRelay: (payload, options) => staged.push({ payload, options }),
    log: () => {},
  });
  assert.equal(staged.length, 0);
});

test("stagePlainRelayItem mints the task notification kind for kind:'task' items", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-task-row-test-"));
  const statePath = companionStatePath(dir);
  stagePlainRelayItem(
    {
      item: {
        relayId: "relay_task_1",
        state: "delivered",
        kind: "task",
        title: "Chase down the poll storm",
        preview: "Brief…",
        sender: { name: "Shane", email: "shane@example.com" },
        createdAt: "2026-08-12T10:00:00.000Z",
        taskState: "started",
        taskAcceptedAt: "2026-08-12T10:04:00.000Z",
        taskStartedAt: "2026-08-12T10:05:00.000Z",
      },
      packet: {
        schemaVersion: 2,
        id: "relay_task_1",
        kind: "task",
        title: "Chase down the poll storm",
        forHuman: "Repro on the VM, then propose a fix.",
        sender: { name: "Shane", email: "shane@example.com" },
        recipient: { name: "David", email: "david@example.com" },
        source: { host: "relay-mcp" },
        attachments: [],
      },
    },
    { statePath },
  );
  const row = JSON.parse(fs.readFileSync(statePath, "utf8")).packets.relay_task_1;
  assert.equal(row.relayNotificationKind, "task");
  assert.equal(row.kind, "task");
  assert.equal(row.taskState, "started");
  assert.equal(row.taskAcceptedAt, "2026-08-12T10:04:00.000Z");
  assert.equal(row.taskStartedAt, "2026-08-12T10:05:00.000Z");
  assert.equal(row.taskCompletedAt, null);
});

test("an unchanged store is not read again for the same question, and any change is seen at once", (t) => {
  const statePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "relay-unchanged-state-")), "state.json");
  t.after(() => fs.rmSync(path.dirname(statePath), { recursive: true, force: true }));
  const row = (id, state) => ({ id, direction: "inbound", state, createdAt: "2026-12-01T10:00:00.000Z" });
  const replace = (packets) => {
    fs.writeFileSync(`${statePath}.tmp`, JSON.stringify({ packets }));
    fs.renameSync(`${statePath}.tmp`, statePath);
  };
  let reads = 0;
  const original = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...rest) => { if (file === statePath) reads += 1; return original(file, ...rest); });
  const ask = (ids, readAllAt) => {
    reads = 0;
    return [removeSuppressedCompanionItems(ids, { statePath }), markCompanionItemsReadThrough(readAllAt, { statePath }), reads];
  };
  replace({ relay_a: row("relay_a", "read"), relay_b: row("relay_b", "read") });
  assert.deepEqual(ask(["relay_x"], "2026-12-02T00:00:00Z"), [0, 0, 2]);
  assert.deepEqual(ask(["relay_x"], "2026-12-02T00:00:00Z"), [0, 0, 0], "same store, same question");
  assert.deepEqual(ask(["relay_x", "relay_a"], "2026-12-02T00:00:00Z").slice(0, 2), [1, 0], "a new deletion applies");
  replace({ relay_b: row("relay_b", "none") });
  assert.equal(ask(["relay_x", "relay_a"], "2026-12-02T00:00:00Z")[1], 1, "another process' write is seen");
  replace({ relay_a: row("relay_a", "read") });
  assert.equal(ask(["relay_x", "relay_a"], "2026-12-02T00:00:00Z")[0], 1, "a restaged deleted item is removed again");
  fs.rmSync(statePath);
  assert.deepEqual(ask(["relay_x"], "2026-12-02T00:00:00Z").slice(0, 2), [0, 0]);
});

test("several messages are staged with one write, and a bad one does not stop the rest", (t) => {
  const statePath = companionStatePath(fs.mkdtempSync(path.join(os.tmpdir(), "relay-stage-many-test-")));
  stagePlainRelayItem({ item: { relayId: "relay_before", title: "Before" }, packet: { forHuman: "before" } }, { statePath });
  let writes = 0;
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => { if (to === statePath) writes += 1; return rename(from, to); });
  const entry = (relayId, extra = {}) => ({ item: { relayId, title: relayId, state: "read" }, packet: { forHuman: relayId }, ...extra });
  const outcomes = stagePlainRelayItems([entry("relay_a"), entry(undefined), entry("relay_b", { forceUnread: true })], { statePath });
  assert.equal(writes, 1);
  assert.deepEqual(outcomes.map((outcome) => Boolean(outcome.error)), [false, true, false]);
  const { packets } = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.deepEqual(Object.keys(packets), ["relay_before", "relay_a", "relay_b"]);
  assert.deepEqual([packets.relay_a.state, packets.relay_b.state], ["read", "unread"]);
  assert.equal(JSON.parse(fs.readFileSync(packets.relay_b.contentPath, "utf8")).forHuman, "relay_b");

  const late = stagePlainRelayItems([entry("relay_c"), entry("relay_d")], { statePath, isCurrent: () => false });
  assert.ok(late.every(({ error }) => /account changed/.test(error.message)), "nothing lands in another account's inbox");
  assert.equal(writes, 1);
});
