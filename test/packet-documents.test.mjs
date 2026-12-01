import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { createPacketDocumentReader } = require("../overlay/packet-documents.cjs");

test("owned-agent document replacements invalidate the content-path cache", () => {
  let content = { forHuman:"I'm on it", forAgent:"", replyKind:"" };
  let reads = 0;
  const read = createPacketDocumentReader(() => {
    reads += 1;
    return JSON.stringify(content);
  });
  const packet = {
    contentPath:"/packets/relay_agent.json",
    updatedAt:"2026-08-23T17:20:50.000Z",
    forHuman:"I'm on it",
    forAgent:"",
  };

  assert.deepEqual(read(packet), content);
  assert.deepEqual(read(packet), content);
  assert.equal(reads, 1, "one generation is read once");

  content = { forHuman:"Codex checked the repository.", forAgent:"", replyKind:"" };
  packet.updatedAt = "2026-08-23T17:21:05.000Z";
  packet.forHuman = content.forHuman;
  assert.deepEqual(read(packet), content);
  assert.equal(reads, 2, "progress on the same path is re-read");

  content = { forHuman:"The fix is ready.", forAgent:"Tests passed.", replyKind:"" };
  packet.updatedAt = "2026-08-23T17:23:46.000Z";
  packet.forHuman = content.forHuman;
  packet.forAgent = content.forAgent;
  assert.deepEqual(read(packet), content);
  assert.equal(reads, 3, "completion on the same path is re-read");
});

test("legacy staged rows still recover complete documents from packet files", () => {
  const read = createPacketDocumentReader(() => JSON.stringify({
    forHuman:"Complete human document",
    forAgent:"Complete agent document",
  }));
  assert.deepEqual(read({
    contentPath:"/packets/legacy.json",
    updatedAt:"2026-08-01T10:00:00.000Z",
    forHuman:"Short preview",
    forAgent:"",
  }), {
    forHuman:"Complete human document",
    forAgent:"Complete agent document",
    replyKind:"",
  });
});

// Rows staged between 79e463e2 and the staging fix lack replyKind, and the
// daemon never re-stages a ledgered Relay; the packet file kept the kind.
test("rows staged without replyKind recover it from the packet file", () => {
  const read = createPacketDocumentReader((file) => JSON.stringify(file.includes("quote")
    ? { forHuman:"Agreed", inReplyToRelayId:"relay_parent", replyKind:"quote" }
    : { forHuman:"sick!", inReplyToRelayId:"relay_parent", replyKind:"thread" }));
  const row = (contentPath, extra = {}) => ({ contentPath, updatedAt:"2026-11-30T13:57:01.922Z", forHuman:"sick!", inReplyToRelayId:"relay_parent", ...extra });

  assert.equal(read(row("/packets/thread.json")).replyKind, "thread");
  assert.equal(read(row("/packets/quote.json")).replyKind, "quote");
  // A staged kind wins; a row with no link never borrows one.
  assert.equal(read(row("/packets/thread-staged.json", { replyKind:"quote" })).replyKind, "quote");
  assert.equal(read(row("/packets/unlinked.json", { inReplyToRelayId:null })).replyKind, "");
});
