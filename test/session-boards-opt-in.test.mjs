// Session boards are the person's own choice (Shane, 2026-12-29): one card asks
// once, a switch in You changes it, and until they are on no agent hears of
// them and nothing about a session is sent.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { productFeatures } from "../src/product-features.js";
import { startupInstructionsFor, toolsForAccount } from "../src/mcp.js";
import { runSessionDirectoryOnce } from "../src/session-controller.js";
import { sessionBoardsSwitch } from "../src/task-daemon.js";

const require = createRequire(import.meta.url);
const GUIDES = require("../src/guide-receipts.cjs");
const settings = require("../src/relay-settings.cjs");
const { createBoardsIntro } = require("../overlay/boards-intro.cjs");

const features = (user) => productFeatures({ env: {}, user: { id: "usr_1", accountKind: "human", ...user } });
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-boards-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("the server's answer decides, and only someone who never answered is asked", () => {
  const pick = ({ sessionBoards, sessionBoardsAsk, sessionBoardsOffered, sharedBoards, aiSessions }) => ({ sessionBoards, sessionBoardsAsk, sessionBoardsOffered, sharedBoards, aiSessions });
  assert.deepEqual(pick(features({ sessionBoards: false, sessionBoardsChoice: null })), { sessionBoards: false, sessionBoardsAsk: true, sessionBoardsOffered: true, sharedBoards: false, aiSessions: false });
  assert.deepEqual(pick(features({ sessionBoards: false, sessionBoardsChoice: false })), { sessionBoards: false, sessionBoardsAsk: false, sessionBoardsOffered: true, sharedBoards: false, aiSessions: false });
  assert.deepEqual(pick(features({ sessionBoards: true, sessionBoardsChoice: true })), { sessionBoards: true, sessionBoardsAsk: false, sessionBoardsOffered: true, sharedBoards: false, aiSessions: false });
  assert.deepEqual(pick(features({ developerAccount: true, sessionBoards: true, sessionBoardsChoice: true })), { sessionBoards: true, sessionBoardsAsk: false, sessionBoardsOffered: true, sharedBoards: true, aiSessions: true });
  // Not released to this account: the server says off and names no answer.
  assert.deepEqual(pick(features({ sessionBoards: false })), { sessionBoards: false, sessionBoardsAsk: false, sessionBoardsOffered: false, sharedBoards: false, aiSessions: false });
  // Someone who had boards already is shown where they are, and only while they are on.
  const welcome = (user) => features(user).sessionBoardsWelcome;
  assert.equal(welcome({ sessionBoards: true, sessionBoardsChoice: true, sessionBoardsWelcome: true }), true);
  assert.equal(welcome({ sessionBoards: true, sessionBoardsChoice: true, sessionBoardsWelcome: false }), false);
  assert.equal(welcome({ developerAccount: true }), false, "an older server knows no introduction");
  // An API from before the choice: no card, no switch, the old tier.
  assert.deepEqual(pick(features({})), { sessionBoards: false, sessionBoardsAsk: false, sessionBoardsOffered: false, sharedBoards: false, aiSessions: false });
});

test("an account with its own boards gets the board tools and guide, and never hears a board can be shared", () => {
  const off = toolsForAccount(features({ sessionBoards: false, sessionBoardsChoice: null }));
  assert.equal(off.some((tool) => /^relay_board/.test(tool.name)), false);
  assert.doesNotMatch(JSON.stringify(off), /session board/i, "off: no tool names them");
  for (const requests of [true, false]) {
    assert.doesNotMatch(startupInstructionsFor({ requests, sessionBoards: false }), /\bboards?\b/i, "nor the words every agent starts with");
    const on = startupInstructionsFor({ requests, sessionBoards: true });
    assert.match(on, /Session boards show what each is doing/);
    assert.match(on, /in progress updates too \("Relay's session board shows…", never "the board"\)/);
  }

  const own = features({ sessionBoards: true, sessionBoardsChoice: true });
  const tools = new Map(toolsForAccount(own).map((tool) => [tool.name, tool]));
  const audience = { developer: own.topics, boards: own.sessionBoards };
  const guide = GUIDES.guideResult({ topics: ["boards"] }, audience).content[0].text;
  const told = [["guide", guide], ...["relay_board", "relay_board_post", "relay_board_manage", "relay_guide"].map((name) => [name, JSON.stringify(tools.get(name))])];
  for (const [name, text] of told) {
    assert.ok(text, `${name} is there`);
    assert.doesNotMatch(text, /invit|other_person|shared board|relay_ai_session|\[\[/i, `${name} never mentions sharing`);
  }
  assert.equal(tools.has("relay_ai_session"), false);
  assert.throws(() => GUIDES.guideResult({ topics: ["boards"] }, { developer: false, boards: false }), /no boards part/);
});

test("checking for updates reads the board, so it carries the receipt posting asks for", async () => {
  const read = (body) => GUIDES.callWithGuides("relay_session_updates", {}, async () => ({ content: [{ type: "text", text: JSON.stringify(body) }] }), { developer: false, boards: true });
  assert.match(JSON.stringify(await read({ relays: [], sessionBoard: { boardRulesVersion: 13, boards: [] } })), /boardReadReceipt: /);
  assert.doesNotMatch(JSON.stringify(await read({ relays: [], sessionBoard: { unavailable: "timed out" } })), /boardReadReceipt: /, "a board that did not answer was not read");
});

test("a note from the person's own session is delivered without the run-Tasks switch; nothing else is", async () => {
  const claimed = [];
  await runSessionDirectoryOnce({
    client: {
      async sessionControllerInbox() {
        return { operations: [
          { id: "own", kind: "send", input: { ownBoardNote: true } },
          { id: "theirs", kind: "send", input: {} },
          { id: "start", kind: "start", input: { ownBoardNote: true, provider: "claude" } },
        ] };
      },
      async claimSessionOperation(id) { claimed.push(id); return { terminal: true }; },
      async publishSessionObservations() { return { sessions: [] }; },
    },
    discover: () => [], controller: () => ({}), executionAllowed: () => false,
  });
  assert.deepEqual(claimed, ["own"]);
});

test("Relay brings itself up for the card once per account, never over someone away or after another card", () => {
  const sent = [], saved = [];
  let now = 0;
  const intro = createBoardsIntro({ send: (event, context) => { sent.push([event, context]); }, remember: (ids) => saved.push(ids), now: () => now });
  const here = { ask: true, away: false, busy: false, onScreen: false, keptHidden: true };
  assert.equal(intro.raise("usr_1", { ...here, away: true }), false);
  assert.equal(intro.raise("usr_1", { ...here, busy: true }), false);
  assert.equal(intro.raise("usr_1", { ...here, ask: false }), false);
  assert.deepEqual(saved, [], "a bad moment does not use up the one time");
  assert.equal(intro.raise("usr_1", here), true);
  assert.equal(intro.raise("usr_1", here), false, "once");
  assert.equal(intro.raise("usr_2", { ...here, onScreen: true }), false, "already open: nothing to raise, and it counts as the one time");
  assert.deepEqual(saved, [["usr_1"], ["usr_1", "usr_2"]]);
  assert.equal(createBoardsIntro({ raisedFor: ["usr_1"] }).raise("usr_1", here), false, "a restart remembers");

  const had = [];
  const second = createBoardsIntro({ send: (event) => { had.push(event); } });
  assert.equal(second.raise("usr_3", { ...here, ask: false, welcome: true }), true, "someone who had boards sees it once too");
  assert.equal(second.raise("usr_3", { ...here, ask: false, welcome: true }), false);
  assert.deepEqual(had, ["boards_welcome_raised"]);

  assert.equal(intro.record("card_shown"), true);
  assert.equal(intro.record("card_shown"), false, "every redraw is not a view");
  now += 24 * 3_600_000;
  assert.equal(intro.record("card_shown"), true);
  assert.equal(intro.record("anything else"), false);
  assert.deepEqual(sent.map(([event]) => event), ["boards_card_raised", "boards_card_raised", "boards_card_shown", "boards_card_shown"]);
  assert.deepEqual(sent[0][1], { from: "kept_hidden" });
  assert.deepEqual(sent[1][1], { from: "open" });
});

test("an agent can turn boards off, but turning them on waits for the person; the service is told at once", async (t) => {
  const homeDir = tmp(t);
  const options = { homeDir, env: { RELAY_CONFIG_DIR: path.join(homeDir, ".relay") } };
  const wrote = [];
  let held = true;
  const ctx = {
    options, accountKey: "usr_1", config: {}, features: features({ sessionBoards: true, sessionBoardsChoice: true }),
    client: { async agentSettings() { return { sessionBoards: held }; }, async updateAgentSettings(change) { wrote.push(change); held = change.sessionBoards; } },
  };
  assert.equal((await settings.setSetting(ctx, "session_boards", false)).status, "changed");
  assert.deepEqual(wrote, [{ sessionBoards: false }]);
  assert.ok(settings.readStore(options).sessionBoardsSetAt);
  assert.equal((await settings.setSetting(ctx, "session_boards", true, { requestedBy: "Codex" })).status, "awaiting_approval");
  assert.equal(wrote.length, 1, "nothing changed yet");
  await assert.rejects(settings.setSetting({ ...ctx, features: features({}) }, "session_boards", false), /no Relay setting/);
});

const main = fs.readFileSync(new URL("../overlay/main.cjs", import.meta.url), "utf8");
const between = (start, end) => {
  const from = main.indexOf(start);
  assert.notEqual(from, -1, `missing: ${start}`);
  return main.slice(from, main.indexOf(end, from));
};

test("the pill hears from the account when an agent's request changed the switch, before it paints", async () => {
  const did = [];
  const make = (stored) => new Function("relaySettings", "settingsStoreCache", "did", `
    const NOTIFY_STYLES = new Set(), pushInbox = () => did.push("paint");
    const refreshAccountProductFeatures = async () => { did.push("ask the account"); };
    ${between("function onSettingsFileChanged() {", "\ntry {\n  fs.watchFile")}
    return onSettingsFileChanged;`)({ readStoreForWrite: () => stored }, { sessionBoardsSetAt: "2026-12-29T10:00:00Z" }, did);
  const run = async (stored) => { did.length = 0; make(stored)(); await new Promise((resolve) => setImmediate(resolve)); return [...did]; };
  assert.deepEqual(await run({ sessionBoardsSetAt: "2026-12-30T10:00:00Z" }), ["ask the account", "paint"]);
  assert.deepEqual(await run({ sessionBoardsSetAt: "2026-12-29T10:00:00Z" }), ["paint"], "other settings paint at once");
});

test("Not now on the card answers only an open question; the switch in You always decides", async () => {
  const wrote = [];
  let handler;
  new Function("ipcMain", "relayClient", `
    const fromRelayWindow = () => true, saveDeviceSetting = () => {}, boardsIntro = { record() {} };
    const refreshAccountProductFeatures = async () => {}, currentProductFeatures = () => ({});
    ${between('ipcMain.handle("relay:setSessionBoards"', '\nipcMain.on("relay:guideShow"')}`)(
    { handle: (_name, fn) => { handler = fn; } }, async () => ({ async updateAgentSettings(change) { wrote.push(change); } }));
  await handler({}, false, "card");
  await handler({}, true, "card");
  await handler({}, false, "settings");
  assert.deepEqual(wrote, [{ sessionBoards: false, ifUnset: true }, { sessionBoards: true }, { sessionBoards: false }]);
});

test("the background service notices the switch once, and not other settings", (t) => {
  const file = path.join(tmp(t), "settings.json");
  let at = 1_000;
  const save = (value) => { fs.writeFileSync(file, JSON.stringify(value)); at += 10; fs.utimesSync(file, at, at); };
  const changed = sessionBoardsSwitch({ settings: { settingsPath: () => file, readStore: () => JSON.parse(fs.readFileSync(file, "utf8")) } });
  assert.equal(changed(), false, "no settings yet");
  save({ soundsMuted: true });
  assert.equal(changed(), false);
  save({ sessionBoardsSetAt: "2026-12-29T10:00:00Z" });
  assert.equal(changed(), true);
  assert.equal(changed(), false);
  save({ sessionBoardsSetAt: "2026-12-29T10:00:00Z", soundsMuted: false });
  assert.equal(changed(), false);
});
