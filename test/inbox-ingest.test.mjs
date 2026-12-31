import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pollOrdinaryRelayOnce, runReceiverLoop } from "../src/task-daemon.js";
import { notificationLedger } from "../src/inbox-receiver-worker.js";
import { queueInboxAttachments, processInboxAttachments, readInboxJson } from "../src/inbox-work.js";

function deferred() { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; }
function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-inbox-ingest-"));
  const keys = ["RELAY_CONFIG_DIR", "RELAY_HOME", "RELAY_COMPANION_HOME", "RELAY_CONFIG"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.RELAY_CONFIG_DIR = process.env.RELAY_HOME = process.env.RELAY_COMPANION_HOME = dir;
  process.env.RELAY_CONFIG = path.join(dir, "config.json");
  t.after(() => { for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
const item = (id) => ({ relayId: id, createdAt: new Date().toISOString(), updatedAt: "1", state: "delivered" });
const options = { log: () => {}, queueCompletionWake: () => {}, processCompletionWakes: async () => {} };

test("newest packets stage before an older batch finishes; later fallback preserves earlier progress", async (t) => {
  scratch(t); const older = deferred(); const waiting = deferred(); let batches = 0;
  const staged = []; const fetched = [];
  const items = Array.from({ length: 101 }, (_, i) => item(`relay_batch_${i}`));
  const client = {
    inbox: async () => ({ items }),
    fetchRelayPackets: async (ids) => {
      if (++batches === 2) { waiting.resolve(); await older.promise; throw Object.assign(new Error("old server"), { status: 404 }); }
      return { packets: Object.fromEntries(ids.map((id) => [id, { packet: { relayId: id } }])) };
    },
    fetchRelay: async (id) => { fetched.push(id); return { packet: { relayId: id } }; },
  };
  const running = pollOrdinaryRelayOnce({ ...options, client, stagePlainRelay: ({ item }) => staged.push(item.relayId) });
  await waiting.promise;
  assert.equal(staged.length, 100);
  older.resolve(); await running;
  assert.equal(staged.length, 101);
  assert.deepEqual(fetched, ["relay_batch_100"]);
  await pollOrdinaryRelayOnce({ ...options, client, stagePlainRelay: () => assert.fail("duplicate stage") });
});

test("a whole answer is staged together, and only what failed comes back", async (t) => {
  const dir = scratch(t); let fail = "relay_2"; const asked = [];
  const client = {
    inbox: async () => ({ items: [item("relay_1"), item("relay_2"), item("relay_3")] }),
    fetchRelay: async () => assert.fail("the batch answered"),
    fetchRelayPackets: async (ids) => { asked.push(ids); return { packets: Object.fromEntries(ids.map((id) => [id, { packet: { relayId: id, forHuman: id } }])) }; },
  };
  const poll = () => pollOrdinaryRelayOnce({ ...options, client, queueAttachments: ({ item }) => { if (item.relayId === fail) throw new Error("disk busy"); } });
  await poll();
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")).packets), ["relay_1", "relay_2", "relay_3"]);
  fail = ""; await poll(); await poll();
  assert.deepEqual(asked, [["relay_1", "relay_2", "relay_3"], ["relay_2"]]);
});

test("account changes during packet fetch prevent staging into the replacement account", async (t) => {
  scratch(t); let current = true;
  const client = {
    inbox: async () => ({ items: [item("old-account-relay")] }),
    fetchRelay: async () => { current = false; return { packet: {} }; },
  };
  const result = await pollOrdinaryRelayOnce({ ...options, client, isCurrent: () => current,
    stagePlainRelay: () => assert.fail("old account staged"),
  });
  assert.equal(result.inboxOk, false);
});

test("attachment queue failure leaves the Relay eligible for retry", async (t) => {
  scratch(t); let stages = 0; let fail = true;
  const client = { inbox: async () => ({ items: [item("queue-failure")] }), fetchRelay: async () => ({ packet: {} }) };
  const poll = () => pollOrdinaryRelayOnce({ ...options, client, stagePlainRelay: () => { stages++; }, queueAttachments: () => { if (fail) throw new Error("disk busy"); } });
  await poll(); fail = false; await poll(); await poll();
  assert.equal(stages, 2, "queue failure must not commit a dedupe entry");
});

test("notification ledger survives restart but resets with account/store generation", (t) => {
  const dir = scratch(t);
  const client = { url: "http://localhost", token: "fake", identity: { userId: "account-a" } };
  const stateFile = path.join(dir, "state.json");
  fs.writeFileSync(stateFile, JSON.stringify({ account: { userId: "account-a", resetAt: "first" } }));
  fs.writeFileSync(path.join(dir, "task-ledger.json"), JSON.stringify({ sessions: { existing: {} }, plainRelays: { legacy: {} } }));
  let loaded = notificationLedger(client);
  assert.ok(loaded.ledger.plainRelays.legacy);
  loaded.ledger.plainRelays.new = {}; loaded.saveLedger(loaded.ledger);
  assert.ok(notificationLedger(client).ledger.plainRelays.new);
  fs.writeFileSync(stateFile, JSON.stringify({ account: { userId: "account-a", resetAt: "second" } }));
  loaded = notificationLedger(client);
  assert.deepEqual(loaded.ledger.plainRelays, {});
  loaded.saveLedger(loaded.ledger);
  assert.deepEqual(notificationLedger({ ...client, identity: { userId: "account-b" } }).ledger.plainRelays, {});
  assert.ok(readInboxJson(path.join(dir, "task-ledger.json")).sessions.existing);
  let current = true;
  const old = notificationLedger(client, { isCurrent: () => current });
  const replacement = notificationLedger({ ...client, identity: { userId: "account-b" } });
  replacement.ledger.plainRelays.replacement = {}; replacement.saveLedger(replacement.ledger);
  current = false;
  assert.throws(() => old.saveLedger(old.ledger), /account changed/);
  assert.ok(readInboxJson(path.join(dir, "inbox-ledger.json")).plainRelays.replacement);
});

test("downloads remain durable after failure and never erase concurrently queued work", async (t) => {
  const dir = scratch(t); const file = path.join(dir, "work.json"); const statePath = path.join(dir, "state.json");
  const scope = "account"; const a = { id: "a", attachments: [{ id: "file-a" }] };
  const b = { id: "b", attachments: [{ id: "file-b" }] };
  fs.writeFileSync(statePath, JSON.stringify({ packets: { a, b } }));
  const queue = (row) => queueInboxAttachments({ item: { relayId: row.id }, packet: row }, { scope, file });
  queue(a);
  await processInboxAttachments({ scope, file, statePath, now: () => 100, materialize: async () => { queue(b); throw new Error("offline"); } });
  assert.equal(readInboxJson(file).jobs.a.attempts, 1);
  assert.ok(readInboxJson(file).jobs.b);
  await processInboxAttachments({ scope, file, statePath, now: () => 1_000_000,
    materialize: async (row) => ({ ...row, attachments: row.attachments.map((a) => ({ ...a, localPath: "/local/fixture" })) }),
  });
  assert.deepEqual(readInboxJson(file).jobs, {});
  assert.equal(readInboxJson(statePath).packets.a.attachments[0].localPath, "/local/fixture");
});

test("a prefetch that keeps failing for a day and twenty attempts is given up", async (t) => {
  const dir = scratch(t); const file = path.join(dir, "work.json"); const statePath = path.join(dir, "state.json");
  const scope = "account"; const a = { id: "a", attachments: [{ id: "file-a" }] };
  fs.writeFileSync(statePath, JSON.stringify({ packets: { a } }));
  queueInboxAttachments({ item: { relayId: "a" }, packet: a }, { scope, file });
  const refused = async (row) => ({ ...row }); // HTTP 403: no local copy
  let clock = 1_000;
  for (let attempt = 1; attempt < 20; attempt += 1) {
    clock = (readInboxJson(file).jobs.a?.nextAttemptAt ?? clock) + 1;
    await processInboxAttachments({ scope, file, statePath, now: () => clock, materialize: refused });
  }
  assert.equal(readInboxJson(file).jobs.a.attempts, 19);
  assert.equal(readInboxJson(file).jobs.a.failingSince, 1);
  // The twentieth failure, less than a day in: kept.
  clock = readInboxJson(file).jobs.a.nextAttemptAt + 1;
  await processInboxAttachments({ scope, file, statePath, now: () => clock, materialize: refused });
  assert.equal(readInboxJson(file).jobs.a.attempts, 20);
  // A day after the first failure: given up.
  clock = 1 + 24 * 60 * 60_000;
  await processInboxAttachments({ scope, file, statePath, now: () => clock, materialize: refused });
  assert.deepEqual(readInboxJson(file).jobs, {});
});

test("daemon delegates ordinary mail to its worker for every account role", async () => {
  // The inbox worker is the one owner of ordinary mail, where Relays and
  // shipped Tasks arrive alike. The receiver loop never polls the inbox, for a
  // developer account no more than for anyone else: the legacy task poll that
  // once did so for developers was removed.
  const touched = [];
  const client = new Proxy({ token: "test", url: "https://example.invalid", accountDrift: () => ({ status: "same" }) }, {
    get(target, key) {
      if (["inbox", "fetchRelay", "fetchRelayPackets"].includes(key)) touched.push(key);
      return target[key];
    },
  });
  for (const features of [{ requests: true }, { requests: true, developer: true, developerAccount: true, topics: true, sessionBoards: true }]) {
    let cycles = 0;
    await runReceiverLoop({ client, me: { user: { id: "test" } },
      getFeatures: () => features, followAccount: async () => null, makeClient: () => client,
      sessionTick: async () => {}, topicsPoll: async () => {}, attachments: async () => {}, completionWakes: async () => {},
      stop: () => cycles === 2, sleep: async () => { cycles++; await new Promise((resolve) => setImmediate(resolve)); },
    });
  }
  assert.deepEqual(touched, [], "ordinary mail must have only one owner");
});
