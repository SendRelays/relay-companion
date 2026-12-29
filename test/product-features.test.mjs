import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { accountProductFeatures, productFeatures, runtimeEnvironment } from "../src/product-features.js";
import { handleCall, toolsForAccount } from "../src/mcp.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const DEVELOPER = { id: "usr_test", accountKind: "human", isDeveloper: true };
const ORDINARY_USER = { id: "usr_test", accountKind: "human", isDeveloper: false };
const DEVELOPER_SURFACES = {
  developerAccount: true, taskExecution: true,
  topics: true, peopleMentions: true, agentMentions: true,
  relayWork: true, sessionBoards: true, sharedBoards: true, aiSessions: true, sessionBoardsOffered: false, sessionBoardsAsk: false, sessionBoardsWelcome: false, messageMutations: true,
};
// Editing and deleting one's own sent messages ship to every account on every
// channel (David, 2026-09-17), so the flag reads true on both rows.
// Tasks are on for every account on every deployment (David, 2026-09-17).
const ORDINARY_SURFACES = {
  developerAccount: false, taskExecution: false,
  topics: false, peopleMentions: true, agentMentions: false,
  relayWork: false, sessionBoards: false, sharedBoards: false, aiSessions: false, sessionBoardsOffered: false, sessionBoardsAsk: false, sessionBoardsWelcome: false, messageMutations: true,
};
// The developer-account tier (Shane and David, 2026-09-21): on staging and
// production a developer keeps the ordinary product surface except for the
// capabilities that ride the role alone. Native Execute is the first.
// The developer-account tier: the role on every deployment (Task Execute
// 2026-09-21; Topics and session boards 2026-12-01).
const PRODUCTION_DEVELOPER_SURFACES = { ...ORDINARY_SURFACES, developerAccount: true, taskExecution: true, topics: true, sessionBoards: true, sharedBoards: true, aiSessions: true };

test("developer capabilities require both the server-owned role and a non-production environment", async () => {
  assert.deepEqual(productFeatures({ env: { NODE_ENV: "development" }, user: ORDINARY_USER }), {
    environment: "local", developer: false, orgAdmin: false, conductor: false, replyThreads: false, smartTips: true, fullAppExpand: true, requests: true, cowork: false, chatGptApp: false, ...ORDINARY_SURFACES,
  });
  assert.deepEqual(productFeatures({ env: { NODE_ENV: "development" }, user: DEVELOPER }), {
    environment: "local", developer: true, orgAdmin: false, conductor: true, replyThreads: true, smartTips: true, fullAppExpand: true, requests: true, cowork: false, chatGptApp: false, ...DEVELOPER_SURFACES,
  });
  assert.deepEqual(productFeatures({ env: { RELAY_UPDATE_CHANNEL: "dev" }, user: DEVELOPER }), {
    environment: "dev", developer: true, orgAdmin: false, conductor: true, replyThreads: true, smartTips: true, fullAppExpand: true, requests: true, cowork: false, chatGptApp: false, ...DEVELOPER_SURFACES,
  });
  assert.deepEqual(productFeatures({ env: { RELAY_UPDATE_CHANNEL: "staging" }, user: DEVELOPER }), {
    environment: "staging", developer: false, orgAdmin: false, conductor: false, replyThreads: false, smartTips: true, fullAppExpand: true, requests: true, cowork: false, chatGptApp: false, ...PRODUCTION_DEVELOPER_SURFACES,
  });
  assert.deepEqual(productFeatures({ env: { RELAY_ENV: "staging" }, user: DEVELOPER }), {
    environment: "staging", developer: false, orgAdmin: false, conductor: false, replyThreads: false, smartTips: true, fullAppExpand: true, requests: true, cowork: false, chatGptApp: false, ...PRODUCTION_DEVELOPER_SURFACES,
  });
  assert.deepEqual(productFeatures({ env: {}, user: DEVELOPER }), {
    environment: "production", developer: false, orgAdmin: false, conductor: false, replyThreads: false, smartTips: true, fullAppExpand: true, requests: true, cowork: false, chatGptApp: false, ...PRODUCTION_DEVELOPER_SURFACES,
  });
  for (const environment of ["local", "dev", "staging", "production"]) {
    const features = productFeatures({ env: { RELAY_ENV: environment }, user: DEVELOPER });
    assert.ok(!Object.hasOwn(features, "todo"), "the Todo feature is removed on every row");
    // The pre-Requests task protocol and the connector gateway were removed
    // for good (Shane, 2026-12-01): no row carries either switch.
    assert.ok(!Object.hasOwn(features, "legacyTaskProtocol"), "the legacy task protocol is removed on every row");
    assert.ok(!Object.hasOwn(features, "connectors"), "the connector gateway is removed on every row");
  }
});

test("ChatGPT moves to Relay's ChatGPT app only when the server says so, for people, on every deployment", () => {
  for (const env of [{ NODE_ENV: "development" }, { RELAY_UPDATE_CHANNEL: "dev" }, { RELAY_ENV: "staging" }, {}]) {
    assert.equal(productFeatures({ env, user: { ...ORDINARY_USER, chatGptApp: true } }).chatGptApp, true);
    assert.equal(productFeatures({ env, user: { ...DEVELOPER, chatGptApp: true } }).chatGptApp, true);
    assert.equal(productFeatures({ env, user: { ...ORDINARY_USER, chatGptApp: false } }).chatGptApp, false);
  }
  // An older API that never says, an unheard answer, or a managed account: setup codes, as today.
  assert.equal(productFeatures({ env: {}, user: ORDINARY_USER }).chatGptApp, false);
  assert.equal(productFeatures({ env: {}, user: null }).chatGptApp, false);
  assert.equal(productFeatures({ env: {}, user: { id: "usr_g", accountKind: "granular_employee", chatGptApp: true } }).chatGptApp, false);
});

test("live server role outranks the cached pairing profile", async () => {
  const promoted = await accountProductFeatures({
    client: { token: "dev_test", async me() { return { user: DEVELOPER }; } },
    config: { user: ORDINARY_USER },
    env: { RELAY_UPDATE_CHANNEL: "dev" },
  });
  assert.equal(promoted.developer, true);
  assert.equal(promoted.requests, true);

  const demoted = await accountProductFeatures({
    client: { token: "dev_test", async me() { return { user: ORDINARY_USER }; } },
    config: { user: DEVELOPER },
    env: { RELAY_UPDATE_CHANNEL: "dev" },
  });
  assert.equal(demoted.developer, false);
  assert.equal(demoted.requests, true, "Tasks are on for every account");

  const production = await accountProductFeatures({
    client: { token: "dev_test", async me() { return { user: DEVELOPER }; } },
    config: { user: DEVELOPER },
    env: { RELAY_UPDATE_CHANNEL: "stable" },
  });
  assert.equal(production.developer, false);
  assert.equal(production.requests, true, "Tasks are on for every deployment");

  const switched = await accountProductFeatures({
    client: { token: "dev_test", async me() { return { user: DEVELOPER }; } },
    config: { user: { ...ORDINARY_USER, id: "another-account" } },
    env: { RELAY_UPDATE_CHANNEL: "dev" },
  });
  assert.equal(switched.taskExecution, false, "an old client's role never follows a different paired account");

  const offline = await accountProductFeatures({
    client: { token: "dev_test", async me() { throw new Error("offline"); } },
    config: { user: DEVELOPER },
    env: { RELAY_UPDATE_CHANNEL: "dev" },
  });
  assert.equal(offline.taskExecution, false, "a saved developer role is not an offline entitlement");
});

test("developer status brings the complete Task substrate on dev but never Cowork", () => {
  const features = productFeatures({ env: { RELAY_UPDATE_CHANNEL: "dev" }, user: DEVELOPER });
  assert.equal(features.requests, true);
  assert.deepEqual(
    {
      topics: features.topics, peopleMentions: features.peopleMentions, agentMentions: features.agentMentions,
      developerAccount: features.developerAccount, taskExecution: features.taskExecution,
      relayWork: features.relayWork,
      sessionBoards: features.sessionBoards, sharedBoards: features.sharedBoards, aiSessions: features.aiSessions,
      sessionBoardsOffered: features.sessionBoardsOffered, sessionBoardsAsk: features.sessionBoardsAsk, sessionBoardsWelcome: features.sessionBoardsWelcome, messageMutations: features.messageMutations,
    },
    DEVELOPER_SURFACES,
  );
  assert.equal(features.cowork, false);
});

test("an explicit production environment wins over a local API URL, so the clone can show prod", () => {
  // The sealed local clone runs against a refused localhost port (which reads
  // as "local"); RELAY_ENV=production is how it shows exactly what ships.
  const clone = productFeatures({ env: { RELAY_ENV: "production" }, apiUrl: "http://127.0.0.1:9" });
  assert.equal(clone.environment, "production");
  assert.deepEqual(
    {
      topics: clone.topics, peopleMentions: clone.peopleMentions, agentMentions: clone.agentMentions,
      developerAccount: clone.developerAccount, taskExecution: clone.taskExecution,
      relayWork: clone.relayWork,
      sessionBoards: clone.sessionBoards, sharedBoards: clone.sharedBoards, aiSessions: clone.aiSessions,
      sessionBoardsOffered: clone.sessionBoardsOffered, sessionBoardsAsk: clone.sessionBoardsAsk, sessionBoardsWelcome: clone.sessionBoardsWelcome, messageMutations: clone.messageMutations,
    },
    ORDINARY_SURFACES,
  );
});

test("localhost is local even without NODE_ENV", () => {
  assert.equal(runtimeEnvironment({ env: {}, apiUrl: "http://127.0.0.1:4000" }), "local");
});

test("disabled Tasks disappear from the model schema and are rejected before transport", async () => {
  const ordinary = { requests: false, sessionBoards: false };
  const send = toolsForAccount(ordinary).find((tool) => tool.name === "relay_send");
  assert.deepEqual(send.inputSchema.properties.kind.enum, ["message"]);
  assert.equal(send.inputSchema.properties.targetSurfaces, undefined);
  const client = { sendRelay() { throw new Error("transport must not run"); } };
  await assert.rejects(
    handleCall(client, "relay_send", {
      recipient: { contactId: "contact_1" },
      kind: "task",
      title: "Run this check",
      forHuman: "Please run this.",
      idempotencyKey: "request-disabled",
    }, { features: ordinary }),
    /available only to Relay developer accounts/,
  );
});

test("the shipped MCP catalog is send · receive · open: no native-session reach, no connector gateway", async () => {
  // Sven, 2026-08-17: "ai sessions wont be in v1". The messaging tools stay
  // available to ordinary accounts; nothing that starts, messages or inspects
  // a native session is listed anywhere. The connector gateway was removed
  // for good (Shane, 2026-12-01) and is in no catalog.
  const shipped = productFeatures({ env: {}, user: ORDINARY_USER });
  const ordinary = toolsForAccount(shipped).map((tool) => tool.name);

  // Editing and deleting one's own sent messages joined the shipped catalog on
  // 2026-09-17: they are ordinary messaging, like sending.
  // Tasks joined the shipped catalog on 2026-09-17, with the inbox housekeeping
  // that rides the same row.
  assert.deepEqual(ordinary, [
    // Relay's guides lead the catalogue (guide-receipts.cjs, 2026-11-30).
    "relay_guide",
    // Invisible Relay (2026-12-14): Task actions, people and the inbox's own actions ship to everyone.
    "relay_walkthrough", "relay_task_manage", "relay_people_manage", "relay_messages_manage",
    "relay_task_start", "relay_task_complete", "relay_task_unclaim",
    "relay_send", "relay_forward", "relay_share_link", "relay_contacts_search", "relay_groups_list", "relay_group_create", "relay_group_update",
    "relay_group_delete", "relay_contact_update", "relay_session_updates", "relay_inbox_list", "relay_share_stats", "relay_share_placement", "relay_share_snapshot", "relay_sent_list", "relay_thread_fetch",
    "relay_chats_list", "relay_chat_fetch", "relay_chat_send", "relay_message_edit", "relay_message_delete", "relay_mark_read",
    "relay_inbox_delete", "relay_recently_deleted_list", "relay_recently_deleted_restore", "relay_files_fetch", "relay_file_download",
    "relay_settings",
    // First-run onboarding, for every new account (2026-10-10).
    "relay_onboarding_current", "relay_onboarding_recent_work", "relay_onboarding_ideas", "relay_onboarding_wait_pick",
  ]);
  // A developer on production gets the ordinary catalog plus Agents (session
  // boards and their AI sessions, one switch since 2026-12-08), the
  // developer-account tier; Topics was retired 2026-12-07.
  const productionDeveloper = productFeatures({ env: {}, user: DEVELOPER });
  const accountTier = toolsForAccount(productionDeveloper).map((tool) => tool.name).filter((name) => !ordinary.includes(name));
  assert.deepEqual(accountTier.sort(), [
    "relay_ai_session", "relay_ai_sessions", "relay_auto_execute", "relay_board", "relay_board_manage", "relay_board_post",
    // Task progress rides Task execution with Auto-execute (2026-12-14).
    "relay_task_progress",
  ]);
  assert.ok(ordinary.every((name) => toolsForAccount(productionDeveloper).some((tool) => tool.name === name)));
  // The complete catalog requires the role and the dev channel together.
  const developer = productFeatures({ env: { RELAY_UPDATE_CHANNEL: "dev" }, user: DEVELOPER });
  // relay_board_post and relay_board joined the developer row on 2026-11-29.
  // relay_guide joined every row on 2026-11-30. The three relay_connector_*
  // tools left every row on 2026-12-01. The nine Topic tools left on 2026-12-07.
  // relay_task_progress joined the developer row on 2026-12-14, and the five
  // invisible-Relay tools joined the same day. relay_walkthrough joined every
  // row on 2026-12-26.
  assert.equal(toolsForAccount(developer).length, 49);
  assert.equal(toolsForAccount({ ...developer, orgAdmin: true }).length, 53);
  assert.ok(toolsForAccount({ ...developer, orgAdmin: true }).every((tool) => !tool.name.startsWith("relay_connector_")));
  assert.ok(!ordinary.includes("relay_board") && toolsForAccount(developer).some((tool) => tool.name === "relay_board"));
  assert.ok(toolsForAccount(developer).some((tool) => tool.name === "relay_task_unclaim"));
  assert.ok(toolsForAccount(developer).some((tool) => tool.name === "relay_message_edit"));
  assert.ok(toolsForAccount(developer).some((tool) => tool.name === "relay_message_delete"));
  // A call that arrives anyway (a stale client, a hand-written request) is refused before transport.
  const client = new Proxy({}, { get(_target, key) { throw new Error(`transport must not run (${String(key)})`); } });
  for (const [name, args] of [
    ["relay_ai_sessions", { action: "list" }],
    ["relay_ai_session", { action: "start", provider: "claude", message: "hi", idempotencyKey: "k1" }],
  ]) {
    await assert.rejects(handleCall(client, name, args, { features: shipped }), /unavailable in this Relay release/);
  }
  // The shipped row reaches transport for an edit or a delete; the switch, when
  // off, still refuses before transport.
  for (const name of ["relay_message_edit", "relay_message_delete"]) {
    await assert.rejects(
      handleCall(client, name, { relayId: "relay_1", forHuman: "Corrected.", idempotencyKey: "stale_tool_call" }, { features: shipped }),
      /transport must not run/,
    );
    await assert.rejects(
      handleCall(client, name, { relayId: "relay_1", forHuman: "Corrected.", idempotencyKey: "stale_tool_call" }, { features: { ...shipped, messageMutations: false } }),
      /unavailable in this Relay release/,
    );
  }
  // The Todo tools and the connector gateway are removed. A session still
  // holding relay_todo_* or relay_connector_* gets an ordinary unknown-tool
  // answer and nothing reaches the transport, on every row.
  for (const [name, args] of [
    ["relay_todo_update", { itemId: "relay_1", status: "done", expectedVersion: 1, idempotencyKey: "stale_todo_1" }],
    ["relay_todo_visibility", { itemId: "relay_1", removed: true, expectedVersion: 0, idempotencyKey: "stale_todo_2" }],
    ["relay_todo_reorder", { status: "triage", itemIds: ["relay_1"], idempotencyKey: "stale_todo_3" }],
    ["relay_connector_list_tools", {}],
    ["relay_connector_request_approval", { taskId: "task_1", provider: "gmail", toolName: "GMAIL_SEND", approvalSummary: "Send it", senderAgentSessionId: "tsess_1", idempotencyKey: "k3" }],
    ["relay_connector_call_tool", { provider: "gmail", toolName: "GMAIL_FETCH", idempotencyKey: "k2" }],
  ]) {
    for (const features of [shipped, developer]) {
      const answer = await handleCall(client, name, args, { features });
      assert.match(answer.content[0].text, new RegExp(`Unknown tool ${name}`));
    }
  }
  // Topics was retired on 2026-12-07: refused before transport on every row,
  // and no tool so much as names them.
  for (const [name, args] of [
    ["relay_topics_list", {}],
    ["relay_topic_fetch", { topicId: "tpc_1" }],
    ["relay_topic_post", { topicId: "tpc_1", nature: "event", title: "Deployed", forAgent: "ctx", idempotencyKey: "stale_topic_1" }],
    ["relay_topic_create", { name: "x", mandate: "y" }],
    ["relay_topic_invite", { topicId: "tpc_1", recipient: { contactId: "con_1" } }],
    ["relay_topic_member", { topicId: "tpc_1", relayUserId: "usr_1", action: "remove" }],
  ]) {
    for (const features of [shipped, developer]) {
      await assert.rejects(handleCall(client, name, args, { features }), /was retired/);
    }
  }
  for (const tool of [...toolsForAccount(shipped), ...toolsForAccount(developer)]) {
    assert.doesNotMatch(JSON.stringify(tool), /relay_topic/, `${tool.name} must not name a retired Topic tool`);
  }
  // No catalog, on any row, names the removed Todo feature, and a remembered
  // status read is refused before transport.
  for (const tool of [...toolsForAccount(shipped), ...toolsForAccount(developer)]) {
    assert.doesNotMatch(JSON.stringify(tool), /todo/i, `${tool.name} must not mention Todo`);
  }
  const shippedInbox = toolsForAccount(shipped).find((tool) => tool.name === "relay_inbox_list");
  assert.deepEqual(Object.keys(shippedInbox.inputSchema.properties), ["relayIds", "guideReceipt"]);
  const developerInbox = toolsForAccount(developer).find((tool) => tool.name === "relay_inbox_list");
  assert.deepEqual(Object.keys(developerInbox.inputSchema.properties), ["relayIds", "guideReceipt"]);
  assert.doesNotMatch(developerInbox.description, /todo/i);
  for (const args of [{ todoStatuses: ["triage"] }, { todoStatuses: ["triage"], cursor: "c1" }]) {
    await assert.rejects(handleCall(client, "relay_inbox_list", args, { features: shipped }), /todoStatuses was removed/);
  }
});

test("the first payload render follows the account-gated tabs", () => {
  const source = fs.readFileSync(path.join(here, "../overlay/inbox.html"), "utf8");
  const body = source.slice(source.indexOf("function renderAll()"), source.indexOf("markAllReadEl.addEventListener", source.indexOf("function renderAll()")));
  assert.match(body, /syncTabs\(\);/);
  assert.doesNotMatch(source, /features\?\.todo|data-view="tasks"/, "the Todo tab is removed");
  assert.match(source, /if \(activeView === "tasks" \|\| activeView === "requestDetail"\) \{\s+activeView = "relays";/,
    "a remembered retired view lands on the inbox");
  // Topics is retired: no tab, and a remembered Topics view lands on the inbox.
  // The only account-gated tab left is Agents.
  assert.doesNotMatch(source, /data-view="topics"/);
  assert.match(source, /if \(activeView === "topics"\) \{\s+activeView = "relays";/);
  assert.match(source, /tab\.classList\.toggle\("gone", \(view === "sessions" && payload\.features\?\.sessionBoards !== true\)\);/);
});

test("customer builds keep person mentions while hiding agent mentions", () => {
  const staging = productFeatures({ env: { RELAY_UPDATE_CHANNEL: "staging" }, user: DEVELOPER });
  assert.equal(staging.peopleMentions, true);
  assert.equal(staging.agentMentions, false);
  assert.equal("slack" in staging, false, "Slack is gone from the product");

  const source = fs.readFileSync(path.join(here, "../overlay/inbox.html"), "utf8");
  assert.match(source, /payload\.features\?\.peopleMentions === true && thread\.isGroup/);
  assert.match(source, /payload\.features\?\.agentMentions === true \? agentMentionSpans\(text\) : \[\]/);
  assert.doesNotMatch(source, /payload\.features\?\.requests === true \? agentMentionSpans/);
});

test("disabled Tasks and Cowork do not remain in Settings", () => {
  const source = fs.readFileSync(path.join(here, "../overlay/inbox.html"), "utf8");
  // A coding agent's run settings are drawn only where Relay runs agents
  // itself (developer accounts), on its Your AIs row, never on You.
  assert.match(source, /function setupAgentSettingsHtml\(provider, name\) \{\s*if \(!runsAgentsHere\(\)\) return "";/);
  const settings = source.slice(source.indexOf("function renderSettings()"), source.indexOf("function wireSettings()"));
  assert.doesNotMatch(settings, /Claude Cowork|setupAgentSettingsHtml/);
  const setupPage = source.slice(source.indexOf("function setupPageHtml()"), source.indexOf("/** The You page's door"));
  assert.doesNotMatch(setupPage, /Claude Cowork/);
  assert.doesNotMatch(source, /\bproductFeatures\b/, "renderer must use feature flags from its payload");
});

test("the You page always offers which app opens relays, and the fresh open goes there", () => {
  // Sven, 2026-08-17: "settings ... just needs to have which client you use
  // (codex and claude) ... and users can change it." The setting used to render
  // only with Tasks, so every prod user was pinned to Claude Code; and a
  // fresh open passed no host, so the frontmost-window heuristic — not the
  // person's choice — decided where the relay landed. The chosen app is a
  // promise: the section is unconditional for a paired account and every
  // fresh open honours it.
  const source = fs.readFileSync(path.join(here, "../overlay/inbox.html"), "utf8");
  const settings = source.slice(source.indexOf("function renderSettings()"), source.indexOf("function wireSettings()"));
  // Your AIs (Setup, 2026-10-07) sits first: nothing works until an AI has Relay.
  // The app switches moved onto the Your AIs page (Sven's cut, 2026-10-08),
  // one tap from the first row of You, and render there unconditionally.
  assert.match(settings, /if \(info\.paired\) \{\s*const connections = window\.relay\.setupSnapshot \? setupEntryHtml\(\) : "";/);
  assert.match(settings, /document\.getElementById\("setupEntry"\)\?\.addEventListener\("click", \(event\) => \{ event\.stopPropagation\(\); openSetupPage\(\); \}\);/);
  // Each AI's switch is on its own row there, shown once that AI is connected.
  const setupPage = source.slice(source.indexOf("function setupPageHtml()"), source.indexOf("/** The You page's door"));
  assert.match(setupPage, /\$\{setupWebRowHtml\("claude"\)\}\$\{setupWebRowHtml\("chatgpt"\)\}/);
  assert.match(setupPage, /rows\.map\(setupAgentRowHtml\)/);
  const open = source.slice(source.indexOf("function openRelayFromUI("), source.indexOf("let unreadCount = 0;"));
  assert.match(open, /mode === "fresh" && window\.relay\.openFresh\) window\.relay\.openFresh\(id, host \|\| hostKeyFor\(agentAppName\(\)\), note\)/);
  // The same default on every un-hosted open: plain, current, and the sent copy.
  assert.match(open, /else window\.relay\.open\(id, host \|\| hostKeyFor\(agentAppName\(\)\)\);/);
  assert.match(open, /const provider = host \|\| hostKeyFor\(agentAppName\(\)\)/);
  assert.match(open, /return loadSessionPicker\(id, provider, "Relay", null, source\)/);
  assert.match(open, /window\.relay\.openSent\(id, host \|\| hostKeyFor\(agentAppName\(\)\)\)/);
});

test("the subscription sign-in is read only where Relay runs agents, and the chat-connector rows are gone", () => {
  // The You page says what is connected; setup installs the skill for
  // everyone (Shane, 2026-09-07). "ChatGPT coming soon" and "Claude · Set up"
  // were a second place to configure an agent, and Sven's Settings has none.
  const source = fs.readFileSync(path.join(here, "../overlay/inbox.html"), "utf8");
  const settings = source.slice(source.indexOf("function renderSettings()"), source.indexOf("function wireSettings()"));
  assert.doesNotMatch(source, /chatConnectionRowsHtml|connectClaudeFromSettings|Relay in ChatGPT is coming soon|providerConnectionRowsHtml/);
  assert.doesNotMatch(settings, /providerConnectionHtml|chatConnectionsHtml/);
  // The Connections section and its MCP inventory are gone (Shane,
  // 2026-10-13): nothing in Relay used the list.
  const load = source.slice(source.indexOf("async function loadSettings()"), source.indexOf("// Provider state is live product state"));
  assert.match(load, /const authTask = \(async \(\) => \{\s*if \(!runsAgentsHere\(\)\) return;/, "the subscription probe never runs where Relay does not run agents");
  assert.doesNotMatch(load, /inventoryTask|providerInventory/);
});

test("People is a top-level screen without a redundant back header", () => {
  const source = fs.readFileSync(path.join(here, "../overlay/inbox.html"), "utf8");
  assert.doesNotMatch(source, /id="contactsHead"|id="contactsBack"/);
});

test("the daemon's session controller neither uploads nor listens when AI sessions are off the product row", async () => {
  // Prod v1 (Sven, 2026-08-17): no native-session reach. The controller tick
  // is the daemon's only path to the session directory upload
  // (POST /v1/sessions/observations — absolute cwd + transcript paths) and to
  // remote session operations; with Agents (sessionBoards) off it must not touch the
  // client at all. Developer accounts run it every tick, and a failing controller
  // still never throws into the delivery loop.
  const { sessionControllerTick } = await import("../src/task-daemon.js");
  const logs = [];
  const log = (m) => logs.push(m);
  const untouchable = new Proxy({}, { get(_t, key) { throw new Error(`client touched: ${String(key)}`); } });
  const shipped = productFeatures({ env: {}, user: ORDINARY_USER });
  let ran = 0;
  assert.deepEqual(await sessionControllerTick({ client: untouchable, log, features: shipped, run: async () => { ran += 1; } }), { ran: false });
  assert.equal(ran, 0);
  assert.deepEqual(logs, []);
  const developer = productFeatures({ env: { RELAY_UPDATE_CHANNEL: "dev" }, user: DEVELOPER });
  assert.deepEqual(await sessionControllerTick({ client: untouchable, log, features: developer, run: async () => { ran += 1; } }), { ran: true });
  assert.equal(ran, 1);
  const failing = new Error("503 during a rolling deploy");
  const result = await sessionControllerTick({ client: untouchable, log, features: developer, run: async () => { throw failing; } });
  assert.equal(result.ran, true);
  assert.equal(result.error, failing);
  assert.deepEqual(logs, ["session directory unavailable: 503 during a rolling deploy"]);

  // A developer on the production build has Agents too (Shane, 2026-12-08):
  // one switch, any build, so the scan runs and its sessions report their
  // repository to the boards.
  const productionDeveloper = productFeatures({ env: { RELAY_UPDATE_CHANNEL: "stable" }, user: DEVELOPER });
  assert.equal(productionDeveloper.sessionBoards, true);
  assert.equal(productionDeveloper.taskExecution, true);
  let options = null;
  assert.deepEqual(await sessionControllerTick({ client: untouchable, log, features: productionDeveloper, run: async (opts) => { options = opts; } }), { ran: true });
  assert.equal(options.tasksOnly, undefined);
});

test("a developer account receives through the same ordinary inbox poll as every account", async () => {
  // The pre-Requests task protocol was removed for good (Shane, 2026-12-01).
  // Its poll (agent inbox, task-session heartbeats, task events, connector
  // status) also ran the developers' ordinary inbox poll; now every account,
  // developer or not, receives through the inbox worker alone, and the
  // receiver loop asks the server for no legacy task or connector work.
  const { runReceiverLoop } = await import("../src/task-daemon.js");
  const { createDaemonProgress } = await import("../bootstrap/daemon-progress.cjs");
  const legacy = ["agentInbox", "heartbeatSession", "postDaemonEvent", "taskEvents", "listTasks", "listRelays", "listConnectors", "getTask"];
  const touched = [];
  const client = new Proxy({ token: "test", url: "https://example.invalid", accountDrift: () => ({ status: "same" }) }, {
    get(target, key) {
      if (legacy.includes(key)) touched.push(key);
      return target[key];
    },
  });
  for (const env of [{ RELAY_UPDATE_CHANNEL: "dev" }, { RELAY_UPDATE_CHANNEL: "stable" }]) {
    const features = productFeatures({ env, user: DEVELOPER });
    const health = createDaemonProgress({ packageRoot: "/test", version: "1.0.0", persist() {} });
    let cycles = 0;
    await runReceiverLoop({ client, me: { user: DEVELOPER }, health,
      getFeatures: () => features, followAccount: async () => null, makeClient: () => client,
      sessionTick: async () => {}, topicsPoll: async () => {}, attachments: async () => {}, completionWakes: async () => {},
      stop: () => cycles === 3, sleep: async () => { cycles++; await new Promise((resolve) => setImmediate(resolve)); },
    });
    assert.equal(health.ready(), true);
    assert.ok(!Object.hasOwn(health.snapshot().components || {}, "tasks"), "no legacy task component runs");
  }
  assert.deepEqual(touched, []);

  const daemon = fs.readFileSync(path.join(here, "../src/task-daemon.js"), "utf8");
  for (const call of legacy) assert.doesNotMatch(daemon, new RegExp(`client\\.${call}\\(`));
  assert.doesNotMatch(daemon, /daemonDeliveryTick|pollTaskRuntimeOnce|legacyTaskProtocol/);
  // The inbox worker polls the ordinary inbox with no account-role branch.
  const worker = fs.readFileSync(path.join(here, "../src/inbox-receiver-worker.js"), "utf8");
  assert.match(worker, /poll = pollOrdinaryRelayOnce/);
  assert.doesNotMatch(worker, /features|developer/i);
});

test("production agent-work entry points enforce the feature row before native transport", () => {
  const main = fs.readFileSync(path.join(here, "../overlay/main.cjs"), "utf8");
  assert.match(main, /function agentWorkEnabledForRow\(row\)/);
  assert.match(main, /if \(!agentWorkEnabledForRow\(row\)\) return agentWorkUnavailable\(\);/);
  assert.match(main, /function providerWorkIdentity\(relayId\) \{[\s\S]*?if \(!agentWorkEnabledForRow\(row\)\) return null;/);
  assert.match(main, /function workEventAuthorized\(event, relayId\) \{[\s\S]*?if \(!agentWorkEnabledForRow\(rowById/);
  assert.match(main, /async function scheduleList\(\) \{\s*if \(!currentProductFeatures\(\)\.requests\) return \[\];/);
  assert.match(main, /async function scheduleSave\(input\) \{\s*if \(!currentProductFeatures\(\)\.requests\)/);

  const cli = fs.readFileSync(path.join(here, "../bin/relay.js"), "utf8");
  // The legacy task protocol's CLI (`relay tasks`, `relay open --task`) and
  // its developer gate are gone with it.
  assert.doesNotMatch(cli, /requireTaskFeatures|cmdTasksOnce|case "tasks":|legacyTaskProtocol|allowTaskRows/);
  assert.match(cli, /relay open --task was removed/);
  assert.match(cli, /--full and --messages-only were removed/);
});

test("detection feeds independent app switches with strict availability checks", () => {
  const source = fs.readFileSync(path.join(here, "../overlay/inbox.html"), "utf8");
  const pick = source.slice(source.indexOf("let agentSurfaces = null;"), source.indexOf("function chatOrder()"));
  assert.match(pick, /const key = app === "Codex" \? "_codexDesktop" : app === "Claude Code" \? "_claudeDesktop" : "";/);
  assert.match(pick, /const key = app === "Codex" \? "_codexCli" : app === "Claude Code" \? "_claudeCli" : "";/);
  assert.match(pick, /return entry\?\.available === true;/,
    "unknown availability never claims a connected provider");
  assert.match(pick, /return available\.includes\("desktop"\) \? "desktop" : "terminal";/,
    "desktop is the default when present and terminal is the CLI-only fallback");
  assert.match(pick, /const AGENT_APPS_PREF = "proto\.agentApps\.v2";/);
  assert.match(pick, /return requestedAgentApps\(\)\.filter\(appAvailable\);/);
  assert.match(pick, /preference\?\.surface === "other"/);
  assert.match(pick, /proto\.agentApps\.v3:/);
  assert.match(pick, /return selected\.length === 1 \? selected\[0\] : "your agent";/);
  assert.match(pick, /\["Codex", "Claude Code"\]\.filter/);
  assert.match(pick, /function agentOpensInApp\(app = agentAppChoice\(\)\)/);
  assert.match(pick, /try \{ next = await window\.relay\.capabilities\(\); \}/, "the renderer asks main, never probes the disk itself");
  // The switches are drawn and wired on the Your AIs page.
  const setupWire = source.slice(source.indexOf("function wireSetupPage()"), source.indexOf("if (setupFocus) {", source.indexOf("function wireSetupPage()")));
  const agent = source.slice(source.indexOf("function setupAgentRows(hosts)"), source.indexOf("function setupAgentSettingsHtml("));
  assert.match(agent, /mark:SETUP_LOCAL\["claude-code"\]\.mark/, "the page uses Relay's shipped app marks");
  assert.match(agent, /mark:SETUP_LOCAL\.codex\.mark/);
  assert.match(agent, /role="switch" \$\{rider \? 'data-conductor-app="1"' : `data-agent-app="\$\{row\.app\}"`\}/);
  assert.doesNotMatch(agent, /svOpeningSurface/, "no competing surface selector");
  // Each switch really reaches its setter, scoped to the page, then repaints.
  assert.match(setupWire, /for \(const button of page\.querySelectorAll\("\[data-agent-app\]"\)\) \{[\s\S]*?setAgentAppEnabled\(button\.getAttribute\("data-agent-app"\), button\.getAttribute\("aria-checked"\) !== "true"\);\s*renderSettings\(\);/);
  assert.match(setupWire, /for \(const button of page\.querySelectorAll\("\[data-chat-app\]"\)\) \{[\s\S]*?setChatAppEnabled\(button\.getAttribute\("data-chat-app"\), button\.getAttribute\("aria-checked"\) !== "true"\);\s*renderSettings\(\);/);
  assert.match(setupWire, /for \(const button of page\.querySelectorAll\("\[data-conductor-app\]"\)\) \{[\s\S]*?setConductorEnabled\(button\.getAttribute\("aria-checked"\) !== "true"\);\s*renderSettings\(\);/);
  assert.match(source, /loadAgentSurfaces\(\)\.catch\(\(\) => \{\}\);/, "capabilities load at boot");
  assert.match(source, /const seq = \+\+settingsLoadSeq;\s*loadAgentSurfaces\(\)/, "and again whenever Settings loads");
});


test("org administration uses the server staff role even in production, never a group role", () => {
  for (const environment of ["local", "dev", "staging", "production"]) {
    assert.equal(productFeatures({ env: { RELAY_ENV: environment }, user: { accountKind: "human", canViewAdminDashboard: true } }).orgAdmin, true);
    for (const user of [null, { accountKind: "human", isDeveloper: true }, { accountKind: "human", groupAdmin: true }, { accountKind: "agent", canViewAdminDashboard: true }]) {
      assert.equal(productFeatures({ env: { RELAY_ENV: environment }, user }).orgAdmin, false);
    }
  }
});
