import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { toolsForAccount, startupInstructionsFor, RELAY_MCP_INSTRUCTIONS, REQUESTS_DISABLED_INSTRUCTIONS } from "../src/mcp.js";

const require = createRequire(import.meta.url);
const GUIDES = require("../src/guide-receipts.cjs");

// Hosts cut what runs past these and say nothing: Claude shows 2,048 bytes of
// a server's instructions and of each tool description. Codex takes longer
// descriptions, so its relay_send keeps the complete forHuman rules.
const LIMIT = 2_048;
const PROFILES = [
  { requests: true },
  { requests: true, aiSessions: true, connectors: true, orgAdmin: true },
  { requests: false, aiSessions: false, connectors: false },
  { requests: true, topics: false, sessionBoards: false },
  { requests: true, milestoneRelays: false },
];

test("every always-on instruction variant fits the hosts' limit", () => {
  const variants = [RELAY_MCP_INSTRUCTIONS, REQUESTS_DISABLED_INSTRUCTIONS];
  for (const requests of [true, false]) for (const topics of [true, false]) for (const milestoneRelays of [true, false]) {
    variants.push(startupInstructionsFor({ requests, topics, milestoneRelays }));
  }
  for (const text of variants) assert.ok(Buffer.byteLength(text, "utf8") <= LIMIT, `${Buffer.byteLength(text, "utf8")} bytes: ${text.slice(0, 80)}`);
});

test("every Companion tool description fits Claude's limit, in every profile", () => {
  for (const features of PROFILES) {
    for (const surface of ["claude", "codex"]) {
      for (const tool of toolsForAccount(features, surface)) {
        if (surface === "codex" && tool.name === "relay_send") continue;
        const bytes = Buffer.byteLength(tool.description, "utf8");
        assert.ok(bytes <= LIMIT, `${tool.name} (${surface}, ${JSON.stringify(features)}): ${bytes} bytes`);
      }
    }
  }
});

test("relay_guide leads the catalogue and offers developer parts only where Topics are on", () => {
  const developer = toolsForAccount({ requests: true });
  const ordinary = toolsForAccount({ requests: true, topics: false, sessionBoards: false });
  assert.equal(developer[0].name, "relay_guide");
  assert.deepEqual(developer[0].inputSchema.properties.topics.items.enum, ["relay", "writing", "reading", "milestones", "topics", "boards", "local"]);
  assert.deepEqual(ordinary[0].inputSchema.properties.topics.items.enum, ["relay", "writing", "reading", "milestones", "local"]);
  assert.doesNotMatch(JSON.stringify(ordinary[0]), /board|topic post/i);
});

const sendArgs = { recipient: { contactId: "con_1" }, kind: "message", title: "A title", forHuman: "Hi.", forAgent: "Context.", idempotencyKey: "guide-local-1" };

test("a send without the writing guide is refused with the guide and a receipt; the retry runs without the receipt argument", async () => {
  const runs = [];
  const run = async (args) => { runs.push(args); return { content: [{ type: "text", text: "{\"relayId\":\"relay_1\"}" }] }; };
  const refused = await GUIDES.callWithGuides("relay_send", sendArgs, run, { developer: false });
  assert.equal(refused.isError, true);
  assert.equal(runs.length, 0);
  assert.match(refused.content[0].text, /did not run relay_send: it needs Relay's writing guide first/);
  assert.ok(refused.content[0].text.includes(GUIDES.CONTRACT.texts.prod.writing));
  const receipt = /guideReceipt: (\S+)/.exec(refused.content[0].text)[1];
  const sent = await GUIDES.callWithGuides("relay_send", { ...sendArgs, guideReceipt: receipt }, run, { developer: false });
  assert.notEqual(sent.isError, true);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].guideReceipt, undefined);
  assert.equal(sent.content.length, 1);
});

test("a reading call runs without a receipt and carries the general guide until a receipt is passed", async () => {
  const run = async () => ({ content: [{ type: "text", text: "{\"items\":[]}" }] });
  const first = await GUIDES.callWithGuides("relay_inbox_list", {}, run, { developer: true });
  assert.equal(first.content.length, 2);
  assert.ok(first.content[1].text.includes(GUIDES.CONTRACT.texts.dev.reading));
  const receipt = /guideReceipt: (\S+)/.exec(first.content[1].text)[1];
  const next = await GUIDES.callWithGuides("relay_inbox_list", { guideReceipt: receipt }, run, { developer: true });
  assert.equal(next.content.length, 1);
});

test("receipts expire, carry signed topics and name the guide version", () => {
  const now = Date.now();
  const receipt = GUIDES.mintGuideReceipt(["writing"], now);
  assert.deepEqual(GUIDES.verifiedGuideTopics(receipt, now), ["writing"]);
  assert.equal(GUIDES.verifiedGuideTopics(receipt, now + GUIDES.CONTRACT.receiptTtlMs + 1), null);
  assert.equal(GUIDES.verifiedGuideTopics(receipt.replace(/^g1\.w\./, "g1.rw."), now), null);
  assert.equal(GUIDES.verifiedGuideTopics(receipt.replace(`.${GUIDES.CONTRACT.version}.`, ".0ldguide."), now), null);
});

test("a board post needs the boards guide and a board read from the last two hours", async () => {
  const run = async () => ({ content: [{ type: "text", text: "{}" }] });
  const guide = GUIDES.guideResult({ topics: ["boards"] }, { developer: true });
  const receipt = /guideReceipt: (\S+)/.exec(guide.content[0].text)[1];
  const unread = await GUIDES.callWithGuides("relay_board_post", { guideReceipt: receipt }, run, { developer: true });
  assert.match(unread.content[0].text, /read the board first/);
  const read = await GUIDES.callWithGuides("relay_board", { action: "read", guideReceipt: receipt }, run, { developer: true });
  const boardReadReceipt = /boardReadReceipt: (\S+)/.exec(read.content.map((item) => item.text).join("\n"))[1];
  const posted = await GUIDES.callWithGuides("relay_board_post", { guideReceipt: receipt, boardReadReceipt }, run, { developer: true });
  assert.notEqual(posted.isError, true);
  assert.equal(GUIDES.boardReadReceiptValid(boardReadReceipt, Date.now() + GUIDES.CONTRACT.boardReadReceiptTtlMs + 1), false);
});
