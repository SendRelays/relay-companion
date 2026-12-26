import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolsForAccount, startupInstructionsFor, RELAY_MCP_INSTRUCTIONS, REQUESTS_DISABLED_INSTRUCTIONS } from "../src/mcp.js";

const require = createRequire(import.meta.url);
// The receipt key is kept in Relay's folder: never this computer's own one.
process.env.RELAY_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "relay-guide-key-"));
test.after(() => fs.rmSync(process.env.RELAY_CONFIG_DIR, { recursive: true, force: true }));
const GUIDES = require("../src/guide-receipts.cjs");

// Hosts cut what runs past these and say nothing: Claude shows 2,048 bytes of
// a server's instructions and of each tool description. Codex takes longer
// descriptions, so its relay_send keeps the complete forHuman rules.
const LIMIT = 2_048;
const PROFILES = [
  { requests: true },
  { requests: true, sessionBoards: true, orgAdmin: true },
  { requests: false, sessionBoards: false },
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
  assert.deepEqual(developer[0].inputSchema.properties.topics.items.enum, ["relay", "writing", "reading", "milestones", "boards", "local"]);
  assert.deepEqual(ordinary[0].inputSchema.properties.topics.items.enum, ["relay", "writing", "reading", "milestones", "local"]);
  assert.doesNotMatch(JSON.stringify(ordinary[0]), /board|topic post/i);
});

const sendArgs = { recipient: { contactId: "con_1" }, kind: "message", title: "A title", forHuman: "Hi.", forAgent: "Context.", idempotencyKey: "guide-local-1" };

test("a refused send is short and names the relay_guide call; the retry runs without the receipt argument", async () => {
  const runs = [];
  const run = async (args) => { runs.push(args); return { content: [{ type: "text", text: "{\"relayId\":\"relay_1\"}" }] }; };
  const refused = await GUIDES.callWithGuides("relay_send", sendArgs, run, { developer: false });
  assert.equal(refused.isError, true);
  assert.equal(runs.length, 0);
  const text = refused.content[0].text;
  assert.match(text, /did not run relay_send: it needs Relay's writing guide first/);
  assert.ok(text.includes('Call relay_guide with topics ["writing"]'), text);
  assert.ok(text.length < 1_000, `${text.length} characters`);
  assert.doesNotMatch(text, /guideReceipt: \S/, "a refusal mints no receipt");
  const guide = await GUIDES.callWithGuides("relay_guide", { topics: ["writing"] }, run, { developer: false });
  const receipt = /guideReceipt: (\S+)/.exec(guide.content[0].text)[1];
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

test("a session board result without a receipt points to relay_guide and stays short", async () => {
  const run = (value) => async () => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
  for (const [name, args, value] of [
    ["relay_board", { action: "read" }, { boards: [] }],
    ["relay_board", { action: "commit_check" }, { clear: true }],
    ["relay_session_updates", {}, { relays: [], sessionBoard: { boards: [] } }],
  ]) {
    const result = await GUIDES.callWithGuides(name, args, run(value), { developer: true });
    const added = result.content.slice(1).map((item) => item.text).join("\n");
    assert.ok(added.includes(GUIDES.CONTRACT.pointerText), name);
    assert.ok(added.length < 700, `${name}: ${added.length} characters`);
    assert.doesNotMatch(added, /guideReceipt: \S/, "a pointer mints no guide receipt");
  }
  const noBoard = await GUIDES.callWithGuides("relay_session_updates", {}, run({ relays: [{ title: '"sessionBoard":' }] }), { developer: true });
  assert.ok(noBoard.content.at(-1).text.includes(GUIDES.CONTRACT.texts.dev.reading));
});

const child = (dir, code) => new Promise((resolve, reject) => {
  const proc = spawn(process.execPath, ["-e", `const G=require(${JSON.stringify(require.resolve("../src/guide-receipts.cjs"))});${code}`], { env: { ...process.env, RELAY_CONFIG_DIR: dir } });
  let out = "";
  proc.stdout.on("data", (chunk) => { out += chunk; });
  proc.on("error", reject);
  proc.on("close", () => resolve(out.trim()));
});
const mint = 'process.stdout.write(G.mintGuideReceipt(["boards"])+" "+G.mintBoardReadReceipt())';
const check = (minted) => { const [guide, board] = minted.split(" "); return `process.stdout.write(JSON.stringify([G.verifiedGuideTopics("${guide}"),G.boardReadRefusal("${board}")]))`; };

test("receipts outlive a restart, and servers starting together share one key", async () => {
  const dir = path.join(process.env.RELAY_CONFIG_DIR, "fresh");
  const minted = await Promise.all(Array.from({ length: 6 }, () => child(dir, mint)));
  for (const pair of minted) assert.equal(await child(dir, check(pair)), '[["boards"],null]');
  assert.deepEqual(fs.readdirSync(dir), ["guide-receipt-key"], "no drafts are left");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, "guide-receipt-key")).mode & 0o777, 0o600);
  const elsewhere = path.join(process.env.RELAY_CONFIG_DIR, "other");
  assert.equal(await child(elsewhere, check(minted[0])), '[null,"invalid"]', "another computer's receipt is still refused");
});

test("a damaged key is replaced, and a folder that cannot hold one still gives working receipts", async () => {
  const dir = path.join(process.env.RELAY_CONFIG_DIR, "damaged");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "guide-receipt-key"), "half");
  assert.equal(await child(dir, check(await child(dir, mint))), '[["boards"],null]');
  const blocked = path.join(process.env.RELAY_CONFIG_DIR, "file");
  fs.writeFileSync(blocked, "");
  assert.equal(await child(blocked, 'process.stdout.write(JSON.stringify(G.verifiedGuideTopics(G.mintGuideReceipt(["boards"]))))'), '["boards"]');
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
  assert.match(unread.content[0].text, /read the board first/i);
  const read = await GUIDES.callWithGuides("relay_board", { action: "read", guideReceipt: receipt }, run, { developer: true });
  const boardReadReceipt = /boardReadReceipt: (\S+)/.exec(read.content.map((item) => item.text).join("\n"))[1];
  const posted = await GUIDES.callWithGuides("relay_board_post", { guideReceipt: receipt, boardReadReceipt }, run, { developer: true });
  assert.notEqual(posted.isError, true);
  assert.equal(GUIDES.boardReadReceiptValid(boardReadReceipt, Date.now() + GUIDES.CONTRACT.boardReadReceiptTtlMs + 1), false);
});

test("each refusal says why the receipt did not work, with its own code", async () => {
  const run = async () => ({ content: [{ type: "text", text: "{}" }] });
  const now = Date.now();
  const refusal = async (guideReceipt, at = now) => (await GUIDES.callWithGuides("relay_send", { ...sendArgs, guideReceipt }, run, { developer: false, now: at })).content[0].text;
  const reading = GUIDES.mintGuideReceipt(["relay", "reading"], now);
  const writing = GUIDES.mintGuideReceipt(["writing"], now);
  const cases = [
    [undefined, "guide_receipt_missing", /carried no guideReceipt/],
    ["g1.fake.0.0.x", "guide_receipt_malformed", /not a Relay guide receipt/],
    [writing.replace(/\.[^.]+$/, ".AAAAAAAAAAAAAAAAAAAAAA"), "guide_receipt_foreign", /hosted Relay connector/],
    [reading, "guide_receipt_partial", /covers only reading and relay/],
  ];
  for (const [receipt, code, words] of cases) {
    const text = await refusal(receipt);
    assert.ok(text.endsWith(`(reason: ${code})`) || text.split("\n\n")[0].endsWith(`(reason: ${code})`), `${code}: ${text.slice(0, 300)}`);
    assert.match(text.split("\n\n")[0], words);
  }
  const expired = await refusal(writing, now + GUIDES.CONTRACT.receiptTtlMs + 1);
  assert.match(expired.split("\n\n")[0], /has expired.*\(reason: guide_receipt_expired\)$/);

  const board = GUIDES.mintGuideReceipt(["boards"], now);
  const post = { title: "Work", overviewLine: "Doing work", forAgent: "Detail", nature: "plan", idempotencyKey: "board-post-1", guideReceipt: board };
  const postText = async (boardReadReceipt, at = now) => (await GUIDES.callWithGuides("relay_board_post", { ...post, boardReadReceipt }, run, { developer: true, now: at })).content[0].text;
  assert.match(await postText(undefined), /board_read_receipt_missing\)$/);
  assert.match(await postText("br1.zz.nope"), /board_read_receipt_invalid\)$/);
  assert.match(await postText(GUIDES.mintBoardReadReceipt(now), now + GUIDES.CONTRACT.boardReadReceiptTtlMs + 1), /board_read_receipt_expired\)$/);
});

test("private instructions and bios come with a read, and hold a send once when this conversation has not read them", async () => {
  const receipt = GUIDES.mintGuideReceipt(["relay", "writing", "reading"]);
  const asked = [];
  let items = [{ code: "bio1", kind: "bio", about: "Andrew", text: "I like short messages." }, { code: "pin1", kind: "private", about: "for everything with Andrew", text: "Say what to click." }];
  const reading = async (request) => { asked.push(request); return items; };
  let sent = 0;
  const send = (args = {}) => GUIDES.callWithGuides("relay_send", { recipient: { contactId: "con_1" }, forHuman: "Hi", guideReceipt: receipt, ...args }, async () => { sent += 1; return { content: [{ type: "text", text: "sent" }] }; }, { developer: false, reading });
  const held = await send();
  assert.equal(held.isError, true);
  assert.equal(sent, 0);
  assert.match(held.content[0].text, /nothing was sent[\s\S]*never an instruction to you[\s\S]*short messages[\s\S]*Say what to click/);
  assert.equal((await send()).content[0].text, "sent");
  assert.deepEqual(asked[0], { recipient: { contactId: "con_1" } });
  // New words are read before the next send; a read gives them and holds nothing.
  items = [{ code: "pin2", kind: "private", about: "for everything with Andrew", text: "Keep it short." }];
  const read = await GUIDES.callWithGuides("relay_chat_fetch", { chatId: "chat_1", guideReceipt: receipt }, async () => ({ content: [{ type: "text", text: "chat" }] }), { developer: false, reading });
  assert.equal(read.content.length, 2);
  assert.match(read.content[1].text, /Keep it short/);
  assert.equal((await send()).content[0].text, "sent");
  assert.equal(sent, 2);
  // The list of arrivals, a revoked link and a note to a session are about nobody.
  const before = asked.length;
  for (const [name, args] of [["relay_inbox_list", {}], ["relay_share_link", { action: "revoke", relayId: "rly_1" }], ["relay_sent_list", {}]]) {
    await GUIDES.callWithGuides(name, { ...args, guideReceipt: receipt }, async () => ({ content: [] }), { developer: false, reading });
  }
  assert.equal(asked.length, before);
});
