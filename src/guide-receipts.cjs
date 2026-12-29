"use strict";

// relay_guide and its receipts on Companion's local MCP server: the same guide
// parts and receipt rules as the hosted connector
// (packages/shared/src/guide-topics.ts, apps/api/src/mcp/guide-receipts.ts),
// so an agent on this computer and one on the connector read identical rules.
//
// The key is kept in Relay's folder on this computer, so a receipt outlives a
// restart: with a key per process, every Companion update refused the next
// post of every open conversation once (2026-12-24). A receipt still ends after
// a day, or when the guides change. The key guards no data: it only proves
// that a guide was fetched. When it cannot be kept, this process uses its own.
// Receipts are checked on the MCP surface only. The skill's helper is the
// backup for when the tools fail, and the skill carries the same guides.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { atomicWriteFileSync } = require("./atomic-json.cjs");
const CONTRACT = require("./guide-contract.cjs");
const READING = require("./agent-reading.cjs");

const KEY_FILE = "guide-receipt-key";
let signingKey = null;
const LETTER = Object.fromEntries(CONTRACT.topics.map((topic) => [topic.id, topic.letter]));
const BY_LETTER = Object.fromEntries(CONTRACT.topics.map((topic) => [topic.letter, topic.id]));

function readKey(file) {
  const text = fs.readFileSync(file, "utf8").trim();
  return /^[0-9a-f]{64}$/.test(text) ? Buffer.from(text, "hex") : null;
}

/** The key kept in dir, made there when there is none. */
function keptKey(dir) {
  const file = path.join(dir, KEY_FILE);
  let exists = true;
  try {
    const kept = readKey(file);
    if (kept) return kept;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    exists = false;
  }
  const made = crypto.randomBytes(32);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (exists) {
    // Damaged: replace it, or no receipt would ever outlive a restart again.
    atomicWriteFileSync(file, made.toString("hex"), { mode: 0o600 });
    return readKey(file) || made;
  }
  // Two servers can start at once. Linking a finished file fails when the
  // other was first, so both end up reading the same whole key.
  const draft = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(draft, made.toString("hex"), { mode: 0o600, flag: "wx" });
    try {
      fs.linkSync(draft, file);
    } catch (error) {
      // A disk without hard links: whoever renames last wins.
      if (error?.code !== "EEXIST") atomicWriteFileSync(file, made.toString("hex"), { mode: 0o600 });
    }
  } finally {
    fs.rmSync(draft, { force: true });
  }
  return readKey(file) || made;
}

function key() {
  if (!signingKey) {
    try {
      signingKey = keptKey(process.env.RELAY_CONFIG_DIR || path.join(os.homedir(), ".relay"));
    } catch {
      signingKey = crypto.randomBytes(32);
    }
  }
  return signingKey;
}

function sign(payload) {
  return crypto.createHmac("sha256", key()).update(payload).digest("base64url").slice(0, 22);
}

function matches(expected, supplied) {
  const left = Buffer.from(expected);
  const right = Buffer.from(String(supplied));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// `developer` is the developer-account tier, which also covers sharing a
// board; `boards` is whether this account has session boards on at all.
function topicsFor({ developer, boards = developer }) {
  return CONTRACT.topics
    .filter((topic) => topic.scope === "all" || topic.scope === "local" || (topic.scope === "boards" && boards))
    .map((topic) => topic.id);
}

function guideTool({ developer, boards = developer }) {
  if (!boards) return CONTRACT.tools.ordinary;
  return developer ? CONTRACT.tools.developer : CONTRACT.tools.boards;
}

function mintGuideReceipt(topics, now = Date.now()) {
  const letters = [...new Set(topics)].map((topic) => LETTER[topic]).filter(Boolean).sort().join("");
  const payload = `g1.${letters}.${CONTRACT.version}.${Math.floor(now + CONTRACT.receiptTtlMs).toString(36)}`;
  return `${payload}.${sign(payload)}`;
}

const blank = (value) => value === undefined || value === null || (typeof value === "string" && !value.trim());

/**
 * What a receipt proves: { topics } or { refusal } saying why it proves
 * nothing. The signature is checked before the version and expiry, so a forged
 * or foreign receipt is never described as merely old.
 */
function checkGuideReceipt(receipt, now = Date.now()) {
  if (blank(receipt)) return { refusal: "missing" };
  const parts = typeof receipt === "string" ? receipt.trim().split(".") : [];
  const expiresAt = parseInt(parts[3], 36);
  const topics = [...(parts[1] || "")].map((letter) => BY_LETTER[letter]);
  if (parts.length !== 5 || parts[0] !== "g1" || !Number.isFinite(expiresAt) || !parts[4] || !topics.every(Boolean)) return { refusal: "malformed" };
  if (!matches(sign(parts.slice(0, 4).join(".")), parts[4])) return { refusal: "foreign" };
  if (parts[2] !== CONTRACT.version) return { refusal: "outdated" };
  if (expiresAt <= now) return { refusal: "expired" };
  return { topics };
}

function verifiedGuideTopics(receipt, now = Date.now()) {
  return checkGuideReceipt(receipt, now).topics || null;
}

function mintBoardReadReceipt(now = Date.now()) {
  const payload = `br1.${Math.floor(now + CONTRACT.boardReadReceiptTtlMs).toString(36)}`;
  return `${payload}.${sign(payload)}`;
}

/** Why a board-read receipt does not let a post through ("missing", "expired", "invalid"), or null when it does. */
function boardReadRefusal(receipt, now = Date.now()) {
  if (blank(receipt)) return "missing";
  const parts = typeof receipt === "string" ? receipt.trim().split(".") : [];
  const expiresAt = parseInt(parts[1], 36);
  if (parts.length !== 3 || parts[0] !== "br1" || !Number.isFinite(expiresAt) || !parts[2]) return "invalid";
  if (!matches(sign(parts.slice(0, 2).join(".")), parts[2])) return "invalid";
  return expiresAt > now ? null : "expired";
}

function boardReadReceiptValid(receipt, now = Date.now()) {
  return boardReadRefusal(receipt, now) === null;
}

/** A refused composing call: why, and the relay_guide call that fetches what is missing. Same template as the hosted connector. */
function refusalText(name, missing, refusal, held) {
  const reason = CONTRACT.refusalReasons[refusal];
  const values = { name, missing: missing.join(" and "), why: reason.local.replace("{held}", held.join(" and ")), topics: JSON.stringify(missing), code: reason.code };
  return CONTRACT.refusalTemplate.replace(/\{(name|missing|why|topics|code)\}/g, (_, key) => values[key]);
}

function requirementFor(name, args = {}) {
  const required = CONTRACT.requirements[name];
  if (!required) return [];
  if (name === "relay_share_link" && String(args.action || "mint").trim().toLowerCase() === "revoke") return [];
  if (name === "relay_board" && String(args.action || "read") !== "note") return [];
  if (name === "relay_message_edit" && args.forHuman === undefined && args.forAgent === undefined) return [];
  return [...required];
}

function documentFor(topics, channel) {
  // Only the developer tier reads the dev texts, and only it can share a board.
  return topics.map((topic) => (channel === "prod" && CONTRACT.soloTexts[topic]) || CONTRACT.texts[channel][topic]).join("\n\n");
}

const union = (...lists) => [...new Set(lists.flat())];
const textResult = (text, isError) => ({ content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) });

/** The relay_guide answer: the receipt first, then the requested parts. */
function guideResult(args = {}, { developer, boards = developer, now = Date.now() } = {}) {
  const offered = topicsFor({ developer, boards });
  const requested = Array.isArray(args.topics) && args.topics.length ? args.topics.map(String) : [...CONTRACT.defaultTopics];
  const unknown = requested.filter((topic) => !offered.includes(topic));
  if (unknown.length) throw new Error(`relay_guide has no ${unknown.join(", ")} part here. Its parts are: ${offered.join(", ")}.`);
  const receipt = mintGuideReceipt(union(verifiedGuideTopics(args.guideReceipt, now) || [], requested), now);
  return textResult([
    `guideReceipt: ${receipt}`,
    "Pass this guideReceipt on every Relay call in this conversation. It covers the parts below and any your earlier receipt covered, and lasts a day or until Relay's guides change; a call that needs more says which part to fetch.",
    documentFor(requested, developer ? "dev" : "prod"),
  ].join("\n\n"));
}

// The private instructions and bios this conversation has read. One process
// serves one conversation (above), so its memory is this process's.
const readUntil = new Map();

/** Those not read lately; from here on they are. */
function unread(items, now) {
  return items.filter((item) => {
    const fresh = !(readUntil.get(item.code) > now);
    readUntil.set(item.code, now + READING.AGENT_READING_TTL_MS);
    return fresh;
  });
}

/**
 * Runs one MCP tool call under the receipt rules: relay_guide is answered, a
 * composing call without the guide it needs is refused with the relay_guide
 * call that fetches it, a board post needs a recent board read, and any other call
 * without a receipt gets the general guide attached, or on a session board
 * result a short pointer to it.
 */
async function callWithGuides(name, args, run, { developer, boards = developer, now = Date.now(), reading = async () => [] } = {}) {
  const channel = developer ? "dev" : "prod";
  const { guideReceipt, boardReadReceipt, ...toolArgs } = args || {};
  if (name === "relay_guide") return guideResult(args, { developer, boards, now });
  const checked = checkGuideReceipt(guideReceipt, now);
  const held = checked.topics || null;
  const required = requirementFor(name, toolArgs);
  const missing = required.filter((topic) => !(held || []).includes(topic));
  if (missing.length) return textResult(refusalText(name, missing, checked.refusal || "partial", held || []), true);
  const boardRefusal = name === "relay_board_post" ? boardReadRefusal(boardReadReceipt, now) : null;
  if (boardRefusal) return textResult(CONTRACT.boardReadRefusals[boardRefusal], true);
  // The person's private instructions, and the bio of whoever this is with.
  const about = READING.agentReadingFor(name, toolArgs);
  if (about?.mode === "write") {
    const items = unread(await reading(about.request), now);
    if (items.length) return textResult(READING.agentReadingHold(name, items), true);
  }
  const [result, items] = await Promise.all([run(toolArgs), about?.mode === "read" ? reading(about.request) : []]);
  if (!result || result.isError || !Array.isArray(result.content)) return result;
  const extra = [];
  const told = unread(items, now);
  if (told.length) extra.push(READING.agentReadingText(told));
  // relay_session_updates reads the board too, unless it did not answer.
  const updatesBoard = name === "relay_session_updates" && result.content.some((item) => String(item?.text || "").includes('"boardRulesVersion":'));
  if (updatesBoard || (name === "relay_board" && String(toolArgs.action || "read") === "read")) {
    extra.push(`boardReadReceipt: ${mintBoardReadReceipt(now)}\n\nPass it to relay_board_post; it lasts two hours.`);
  }
  // An unescaped "sessionBoard" key: relay_session_updates brought a board too.
  const boardResult = name === "relay_board"
    || (name === "relay_session_updates" && result.content.some((item) => String(item?.text || "").includes('"sessionBoard":')));
  if (!held && boardResult) {
    extra.push(CONTRACT.pointerText);
  } else if (!held) {
    extra.push([
      `Relay's general guide follows, because this call carried no guideReceipt. Read it before acting on the result. Pass guideReceipt: ${mintGuideReceipt(CONTRACT.softTopics, now)} on every later Relay call in this conversation, and the guide will not be attached again. Call relay_guide with topics ["writing"] before composing a Relay.`,
      documentFor(CONTRACT.softTopics, channel),
    ].join("\n\n"));
  }
  return extra.length ? { ...result, content: [...result.content, ...extra.map((text) => ({ type: "text", text }))] } : result;
}

/** Adds the receipt argument to a tool's schema, and board posts' board-read receipt. */
function withGuideReceiptArguments(tool) {
  if (tool.name === "relay_guide") return tool;
  const properties = { ...(tool.inputSchema?.properties || {}), guideReceipt: CONTRACT.guideReceiptProperty };
  if (tool.name === "relay_board_post") properties.boardReadReceipt = CONTRACT.boardReadReceiptProperty;
  return { ...tool, inputSchema: { ...tool.inputSchema, properties } };
}

module.exports = {
  CONTRACT,
  guideTool,
  guideResult,
  callWithGuides,
  withGuideReceiptArguments,
  mintGuideReceipt,
  verifiedGuideTopics,
  checkGuideReceipt,
  mintBoardReadReceipt,
  boardReadRefusal,
  boardReadReceiptValid,
  topicsFor,
};
