"use strict";

// WHY CLAUDE HOLDS A RELAY NOTE, AND WHAT LETS IT IN (2026-12-27).
//
// Claude Code decides per message what one session may put into another
// (https://code.claude.com/docs/en/cross-session-messaging). With no
// crossSessionInbound value set it compares the two sessions: one that skips
// permission prompts takes messages only from a sender that says it skips them
// too, and one that prompts holds a message from a sender that says it skips
// them. Claude's desktop app cannot ask the person about a held message, and
// nothing about the hold is written to the conversation, so the message just
// never appears and lapses after five minutes.
//
// Relay does two things about it. It says the sending session's real mode, as
// Claude's own messages do, and never a mode it does not know or another one.
// Where Claude still holds the note, only the person can let such messages in,
// with Claude's own setting. An agent asks them in the conversation they are
// already in and passes their yes to relay_settings (claude_session_messages);
// Relay makes the change and shows it with Undo.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { atomicWriteFileSync } = require("./atomic-json.cjs");

const KEY = "crossSessionInbound";
const SETTING_ID = "claude_session_messages";
const HELD_PREFIX = "Claude is holding this note";
const QUESTION = "Claude is holding messages between your sessions. Want me to let them through on this computer? Other sessions and programs here could then message every Claude session, including ones that skip permission prompts. A message still can't approve anything for you.";
const MODE_SCAN_BYTES = 4 * 1024 * 1024;

function settingsFile({ env = process.env, homeDir } = {}) {
  return env.CLAUDE_SETTINGS
    || path.join(env.CLAUDE_CONFIG_DIR || env.CLAUDE_HOME || path.join(homeDir || os.homedir(), ".claude"), "settings.json");
}

// Throws on a file that is there but is not a JSON object: it is the person's,
// and writing over what could not be read would lose it.
function readSettings(options) {
  let text;
  try { text = fs.readFileSync(settingsFile(options), "utf8"); }
  catch (error) {
    if (error?.code === "ENOENT") return {};
    throw error;
  }
  if (!text.trim()) return {};
  const value = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Claude's settings file is not a JSON object.");
  return value;
}

/** The person's own value: accept, hold, refuse, or "" when there is none. */
function inboundSetting(options) {
  try { return String(readSettings(options)[KEY] || ""); } catch { return ""; }
}

/** Turn accept on, or put back `before` (nothing, by default). Every other key stays as it was. */
function setAccept(on, options, before = "", saveUndo) {
  const settings = readSettings(options);
  if (on) {
    if (settings[KEY] === "accept") return false;
    // Remember the value from the very read we are about to replace.
    saveUndo?.(settings[KEY] ?? "");
    settings[KEY] = "accept";
  } else if (settings[KEY] !== "accept") return false;
  else if (before && before !== "accept") settings[KEY] = before;
  else delete settings[KEY];
  // Some people keep this file elsewhere behind a link: write the file itself.
  let file = settingsFile(options);
  try { file = fs.realpathSync(file); } catch {}
  atomicWriteFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  return true;
}

/** Claude's two classes. Plan can be either, so it is left unsaid. */
function modeClass(mode) {
  if (mode === "bypassPermissions") return "bypass";
  return ["default", "acceptEdits", "auto", "dontAsk"].includes(mode) ? "prompting" : "";
}

/** The class a session on this computer runs in now, from its conversation, or "". */
function sessionModeClass(transcriptPath) {
  if (!transcriptPath) return "";
  let fd;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const { size } = fs.fstatSync(fd);
    const buffer = Buffer.alloc(Math.min(size, MODE_SCAN_BYTES));
    const read = fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    const lines = buffer.subarray(0, read).toString("utf8").split("\n");
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if (!lines[index].includes('"permissionMode"')) continue;
      // Parsed, never matched as text: a conversation can quote another one.
      let row; try { row = JSON.parse(lines[index]); } catch { continue; }
      if (["user", "permission-mode"].includes(row?.type) && typeof row.permissionMode === "string") return modeClass(row.permissionMode);
    }
  } catch {} finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
  return "";
}

/** Text that cannot end Claude's wrapper early and speak outside it. */
function safeBody(text) {
  return String(text || "").replace(/<(\/?)(?=cross-session-message)/gi, "<\u200b$1");
}

/** The message as Claude's own sessions send one, saying the sender's class. */
function peerMessage(text, senderClass) {
  return ["bypass", "prompting"].includes(senderClass)
    ? `<cross-session-message from="Relay" from-mode="${senderClass}">\n${text}\n</cross-session-message>`
    : text;
}

/** Whether Claude's rule holds a message between these two: "", "modes" or "setting". */
function holdCause({ sender, recipient, setting }) {
  if (setting === "accept") return "";
  if (setting) return "setting";
  if (recipient === "bypass") return sender === "bypass" ? "" : "modes";
  return recipient === "prompting" && sender === "bypass" ? "modes" : "";
}

/**
 * What an agent is told about a held note. senderHere: the sending session is
 * on this computer, so relay_settings there changes the right one.
 */
function heldMessage({ cause, sender, recipient, senderHere = true, declined = false }) {
  if (cause === "setting") return `${HELD_PREFIX}: the person's own Claude setting (${KEY}) keeps messages from other sessions out. Leave it as it is; the session reads the note at its next Relay call.`;
  const why = recipient === "bypass"
    ? `the receiving session skips permission prompts and the sending one ${sender ? "does not" : "did not say whether it does"}`
    : "the sending session skips permission prompts and the receiving one does not";
  const offer = declined
    ? "The person was asked to let such messages in and said no: do not ask again. The session reads the note at its next Relay call."
    : `${senderHere ? "Ask the person here, in this conversation" : "A session on the receiving computer can ask the person in its conversation"}: "${QUESTION}" When they have answered, call relay_settings${senderHere ? "" : " there"} with action "set", setting "${SETTING_ID}", value true and personAnswer "yes" or "no", their own answer to that question. On a yes Relay makes the change at once and shows it to them with Undo. Nobody there to answer? Leave personAnswer out, and the Relay app asks them instead. Never edit Claude's settings yourself.`;
  return `${HELD_PREFIX}: ${why}, and Claude lets that in only if the person says so. ${offer}`;
}

module.exports = {
  HELD_PREFIX, QUESTION, SETTING_ID, heldMessage, holdCause, inboundSetting, modeClass, peerMessage, safeBody, sessionModeClass, setAccept, settingsFile,
};
