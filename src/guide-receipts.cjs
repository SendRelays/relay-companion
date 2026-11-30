"use strict";

// relay_guide and its receipts on Companion's local MCP server: the same guide
// parts and receipt rules as the hosted connector
// (packages/shared/src/guide-topics.ts, apps/api/src/mcp/guide-receipts.ts),
// so an agent on this computer and one on the connector read identical rules.
//
// The key lives only in this process. A host keeps one MCP server process
// for a session, so a receipt holds for the conversation; after a restart the
// next composing call is refused once, with the guide and a fresh receipt.
// Receipts are checked on the MCP surface only. The skill's helper is the
// backup for when the tools fail, and the skill carries the same guides.

const crypto = require("node:crypto");
const CONTRACT = require("./guide-contract.cjs");

const KEY = crypto.randomBytes(32);
const LETTER = Object.fromEntries(CONTRACT.topics.map((topic) => [topic.id, topic.letter]));
const BY_LETTER = Object.fromEntries(CONTRACT.topics.map((topic) => [topic.letter, topic.id]));

function sign(payload) {
  return crypto.createHmac("sha256", KEY).update(payload).digest("base64url").slice(0, 22);
}

function matches(expected, supplied) {
  const left = Buffer.from(expected);
  const right = Buffer.from(String(supplied));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function topicsFor({ developer }) {
  return CONTRACT.topics
    .filter((topic) => topic.scope === "all" || topic.scope === "local" || (topic.scope === "developer" && developer))
    .map((topic) => topic.id);
}

function guideTool({ developer }) {
  return developer ? CONTRACT.tools.developer : CONTRACT.tools.ordinary;
}

function mintGuideReceipt(topics, now = Date.now()) {
  const letters = [...new Set(topics)].map((topic) => LETTER[topic]).filter(Boolean).sort().join("");
  const payload = `g1.${letters}.${CONTRACT.version}.${Math.floor(now + CONTRACT.receiptTtlMs).toString(36)}`;
  return `${payload}.${sign(payload)}`;
}

function verifiedGuideTopics(receipt, now = Date.now()) {
  if (typeof receipt !== "string") return null;
  const parts = receipt.trim().split(".");
  if (parts.length !== 5 || parts[0] !== "g1" || parts[2] !== CONTRACT.version) return null;
  const expiresAt = parseInt(parts[3], 36);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
  if (!matches(sign(parts.slice(0, 4).join(".")), parts[4])) return null;
  const topics = [...parts[1]].map((letter) => BY_LETTER[letter]);
  return topics.every(Boolean) ? topics : null;
}

function mintBoardReadReceipt(now = Date.now()) {
  const payload = `br1.${Math.floor(now + CONTRACT.boardReadReceiptTtlMs).toString(36)}`;
  return `${payload}.${sign(payload)}`;
}

function boardReadReceiptValid(receipt, now = Date.now()) {
  if (typeof receipt !== "string") return false;
  const parts = receipt.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "br1") return false;
  const expiresAt = parseInt(parts[1], 36);
  return Number.isFinite(expiresAt) && expiresAt > now && matches(sign(parts.slice(0, 2).join(".")), parts[2]);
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
  return topics.map((topic) => CONTRACT.texts[channel][topic]).join("\n\n");
}

const union = (...lists) => [...new Set(lists.flat())];
const textResult = (text, isError) => ({ content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) });

/** The relay_guide answer: the receipt first, then the requested parts. */
function guideResult(args = {}, { developer, now = Date.now() } = {}) {
  const offered = topicsFor({ developer });
  const requested = Array.isArray(args.topics) && args.topics.length ? args.topics.map(String) : [...CONTRACT.defaultTopics];
  const unknown = requested.filter((topic) => !offered.includes(topic));
  if (unknown.length) throw new Error(`relay_guide has no ${unknown.join(", ")} part here. Its parts are: ${offered.join(", ")}.`);
  const receipt = mintGuideReceipt(union(verifiedGuideTopics(args.guideReceipt, now) || [], requested), now);
  return textResult([
    `guideReceipt: ${receipt}`,
    "Pass this guideReceipt on every Relay call in this conversation. It covers the parts below and any your earlier receipt covered, and lasts a day or until Relay's guides change; a call that needs more returns what it needs and a new receipt.",
    documentFor(requested, developer ? "dev" : "prod"),
  ].join("\n\n"));
}

/**
 * Runs one MCP tool call under the receipt rules: relay_guide is answered, a
 * composing call without the guide it needs is refused with that guide and a
 * fresh receipt, a board post needs a recent board read, and any other call
 * without a receipt gets the general guide attached.
 */
async function callWithGuides(name, args, run, { developer, now = Date.now() } = {}) {
  const channel = developer ? "dev" : "prod";
  const { guideReceipt, boardReadReceipt, ...toolArgs } = args || {};
  if (name === "relay_guide") return guideResult(args, { developer, now });
  const held = verifiedGuideTopics(guideReceipt, now);
  const required = requirementFor(name, toolArgs);
  const missing = required.filter((topic) => !(held || []).includes(topic));
  if (missing.length) {
    const receipt = mintGuideReceipt(union(held || [], required), now);
    return textResult([
      `Relay did not run ${name}: it needs Relay's ${missing.join(" and ")} guide first, and nothing was sent or changed. Read the guide below in full, then retry this exact call with guideReceipt set to the receipt here. Pass that receipt on every later Relay call in this conversation.`,
      `guideReceipt: ${receipt}`,
      documentFor(missing, channel),
    ].join("\n\n"), true);
  }
  if (name === "relay_board_post" && !boardReadReceiptValid(boardReadReceipt, now)) {
    return textResult("Relay did not post: read the board first with relay_board action read, then retry this exact call with boardReadReceipt set to the receipt that read returns. A board read lasts two hours. Nothing was posted.", true);
  }
  const result = await run(toolArgs);
  if (!result || result.isError || !Array.isArray(result.content)) return result;
  const extra = [];
  if (name === "relay_board" && String(toolArgs.action || "read") === "read") {
    extra.push(`boardReadReceipt: ${mintBoardReadReceipt(now)}\n\nPass it to relay_board_post; it lasts two hours.`);
  }
  if (!held) {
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
  mintBoardReadReceipt,
  boardReadReceiptValid,
  topicsFor,
};
