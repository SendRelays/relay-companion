"use strict";

// RELAY'S SETTINGS, ONE LIST FOR THE PILL AND FOR AGENTS (2026-10-06).
//
// Every setting the person can change in the pill is defined here once: what
// it is called, where it lives in the pill, how to read and write it, and how
// far an agent may change it through relay_settings. The pill and the tool go
// through the same definitions, so they cannot disagree.
//
// Local values live in ~/.relay/settings.json. The pill writes it, agents
// write it (through the MCP server, a different process) and the pill watches
// it, so an agent's change reaches an open pill within a second or two.
// Only yes answers that also write Claude's settings are serialized here.
// Other writes re-read the file and change one key, so two writers
// lose an update only if they land within the same few milliseconds, on
// settings a person changes by hand.
//
// What an agent may do, per change, is one of three answers:
//   agent      it applies at once and the agent tells the person;
//   confirm    the pill asks, or for Claude messages the person answers in chat;
//   pill_only  the agent tells the person where to find it.
// The rule is the direction of the change. An agent can always make agents
// do less; it cannot give agents more freedom on its own, because the tool
// cannot tell the person's request from text the agent read in a received
// Relay, a web page or a file. Account and sign-in are the person's to change
// in the pill.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { atomicWriteJsonSync } = require("./atomic-json.cjs");
const { withJsonLockStrict } = require("./state-lock.cjs");
const relayRules = require("../bootstrap/relay-rules.cjs");
const claudeInbound = require("./claude-inbound.cjs");

const SCHEMA_VERSION = 1;
// A request waits this long for the person before it lapses.
const CONFIRM_TTL_MS = 15 * 60_000;

function settingsPath(options = {}) {
  return relayRules.preferencesPath(options);
}

function readStore(options = {}) {
  try {
    return readStoreForWrite(options);
  } catch {
    return {};
  }
}

// For a write: only a missing or corrupt file reads as empty. A file that
// exists but cannot be read just now (locked by antivirus or a sync tool on
// Windows) throws, so the write is skipped instead of replacing every setting
// with defaults.
function readStoreForWrite(options = {}) {
  let text;
  try {
    text = fs.readFileSync(settingsPath(options), "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return {};
    throw error;
  }
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** Re-read, change, write. `change` edits its argument in place. */
function updateStore(change, options = {}) {
  const next = readStoreForWrite(options);
  change(next);
  // Never write a newer version's schema number back down.
  next.schemaVersion = Math.max(SCHEMA_VERSION, Number.isInteger(next.schemaVersion) ? next.schemaVersion : 0);
  next.updatedAt = new Date().toISOString();
  atomicWriteJsonSync(settingsPath(options), next, { mode: 0o600 });
  return next;
}

/** The same key the pill uses for account-scoped choices: user id, else email. */
function accountKeyFor(user) {
  return String(user?.id || user?.userId || user?.email || "").trim();
}

function accountSettings(store, accountKey) {
  const entry = accountKey ? store.accounts?.[accountKey] : null;
  return entry && typeof entry === "object" ? entry : {};
}

function patchAccount(accountKey, patch, options = {}) {
  if (!accountKey) throw new Error("This setting belongs to a Relay account, and this computer is not signed in.");
  return updateStore((store) => {
    const accounts = store.accounts && typeof store.accounts === "object" ? store.accounts : {};
    accounts[accountKey] = { ...accountSettings(store, accountKey), ...patch };
    store.accounts = accounts;
  }, options);
}

function patchDevice(patch, options = {}) {
  return updateStore((store) => Object.assign(store, patch), options);
}

// What the pill reads: the raw stored values for this computer and account.
// A key that is absent stays absent, so the pill's own fallbacks (a choice
// made during setup, an older pill's saved value) still answer it.
function pillSnapshot(accountKey, options = {}, store = readStore(options)) {
  const account = accountSettings(store, accountKey);
  // Names whose switches these are, so the pill never reads one account's
  // apps as another's across Switch Account.
  const snapshot = { accountKey: accountKey || null };
  if (store.theme === "dark" || store.theme === "light") snapshot.theme = store.theme;
  if (store.taskPermissions && typeof store.taskPermissions === "object") snapshot.taskPermissions = { ...store.taskPermissions };
  if (Array.isArray(account.agentApps)) snapshot.agentApps = [...account.agentApps];
  if (Array.isArray(account.chatApps)) snapshot.chatApps = [...account.chatApps];
  if (typeof account.conductor === "boolean") snapshot.conductor = account.conductor;
  if (FIRST_RELAY_TUTORIAL_RESULTS.includes(account.firstRelayTutorial)) snapshot.firstRelayTutorial = account.firstRelayTutorial;
  snapshot.pending = pendingRequests(store);
  if (recentChanges(store).length) snapshot.changes = recentChanges(store);
  return snapshot;
}

// An older pill kept these in its own browser storage. It hands them over
// once; only keys this file does not already hold are taken, so a choice an
// agent or another window made since is never overwritten.
function adoptLegacy(accountKey, legacy = {}, options = {}) {
  return updateStore((store) => {
    if (!store.theme && (legacy.theme === "dark" || legacy.theme === "light")) store.theme = legacy.theme;
    const permissions = store.taskPermissions && typeof store.taskPermissions === "object" ? store.taskPermissions : {};
    for (const vendor of ["claude", "codex"]) {
      const mode = legacy.taskPermissions?.[vendor];
      if (!permissions[vendor] && TASK_MODES[vendor].some((option) => option.value === mode)) permissions[vendor] = mode;
    }
    if (Object.keys(permissions).length) store.taskPermissions = permissions;
    if (!accountKey) return;
    const accounts = store.accounts && typeof store.accounts === "object" ? store.accounts : {};
    const account = accountSettings(store, accountKey);
    if (!Array.isArray(account.agentApps) && Array.isArray(legacy.agentApps)) account.agentApps = legacy.agentApps.filter((app) => AGENT_APPS.includes(app));
    if (!Array.isArray(account.chatApps) && Array.isArray(legacy.chatApps)) account.chatApps = legacy.chatApps.filter((app) => CHAT_APPS.includes(app));
    if (typeof account.conductor !== "boolean" && typeof legacy.conductor === "boolean") account.conductor = legacy.conductor;
    accounts[accountKey] = account;
    store.accounts = accounts;
  }, options);
}

// The pill's own switches, saved as the person chose them: the whole app list
// at once, as the pill holds it. Agents change one app at a time through the
// open_with_* settings instead.
function savePillChoices(accountKey, patch = {}, options = {}) {
  return updateStore((store) => {
    if (patch.theme === "dark" || patch.theme === "light") store.theme = patch.theme;
    if (patch.taskPermissions && typeof patch.taskPermissions === "object") {
      const permissions = { ...(store.taskPermissions || {}) };
      for (const vendor of ["claude", "codex"]) {
        const mode = patch.taskPermissions[vendor];
        if (TASK_MODES[vendor].some((option) => option.value === mode)) permissions[vendor] = mode;
      }
      store.taskPermissions = permissions;
    }
    const accountPatch = {};
    // The pill only shows the apps this version knows, so an app a newer
    // version switched on stays as it was rather than being dropped.
    const keepUnknown = (key, known) => {
      const stored = accountSettings(store, accountKey)[key];
      return Array.isArray(stored) ? stored.filter((app) => typeof app === "string" && !known.includes(app)) : [];
    };
    if (Array.isArray(patch.agentApps)) accountPatch.agentApps = [...AGENT_APPS.filter((app) => patch.agentApps.includes(app)), ...keepUnknown("agentApps", AGENT_APPS)];
    if (Array.isArray(patch.chatApps)) accountPatch.chatApps = [...CHAT_APPS.filter((app) => patch.chatApps.includes(app)), ...keepUnknown("chatApps", CHAT_APPS)];
    if (typeof patch.conductor === "boolean") accountPatch.conductor = patch.conductor;
    // The first-run tutorial, finished or skipped: it never starts again for this account.
    if (FIRST_RELAY_TUTORIAL_RESULTS.includes(patch.firstRelayTutorial)) accountPatch.firstRelayTutorial = patch.firstRelayTutorial;
    if (!Object.keys(accountPatch).length) return;
    if (!accountKey) return;
    const accounts = store.accounts && typeof store.accounts === "object" ? store.accounts : {};
    accounts[accountKey] = { ...accountSettings(store, accountKey), ...accountPatch };
    store.accounts = accounts;
  }, options);
}

const AGENT_APPS = ["Claude Code", "Codex"];
const FIRST_RELAY_TUTORIAL_RESULTS = ["done", "skipped"];
const CHAT_APPS = ["Claude", "ChatGPT"];
// Each vendor's own modes, least freedom first. The order decides which
// direction a change goes. One permission per agent for the runs Relay starts
// on this computer: Execute's Claude conversations, the composer under a
// Relay, and an @-mention in a chat (Shane, 2026-10-13).
// Claude's Bypass permissions is not offered: the Claude app opens every
// conversation it did not create itself in Accept edits when asked for Bypass,
// so a Task stopped at its first command. It keeps Auto, the default, and a
// Bypass saved by an older version reads as Auto (Shane, 2026-12-18).
// Auto-execute's own permissions still offer it: they run in the background.
const TASK_MODES = {
  claude: [
    { value: "default", label: "Ask before each step" },
    { value: "acceptEdits", label: "Accept edits" },
    { value: "auto", label: "Auto" },
  ],
  codex: [
    { value: "ask", label: "Ask for approval" },
    { value: "guardian", label: "Approve for me" },
    { value: "full", label: "Full access" },
  ],
};
const TASK_DEFAULTS = { claude: "auto", codex: "full" };
// "Latest" is each CLI's own alias for its newest model, so the list never
// needs a version bump; Codex's "auto" leaves the choice to Codex.
const CHAT_AGENT_MODELS = {
  claude: [["opus", "Latest Opus"], ["fable", "Latest Fable"], ["sonnet", "Latest Sonnet"], ["haiku", "Latest Haiku"]],
  codex: [["auto", "Latest"], ["gpt-6.1-sol", "6.1 Sol"], ["gpt-6-astra", "6 Astra"], ["gpt-6-sol", "6 Sol"], ["gpt-6-luna", "6 Luna"], ["gpt-5.6-sol", "5.6 Sol"], ["gpt-5.6-terra", "5.6 Terra"], ["gpt-5.6-luna", "5.6 Luna"]],
};
const CHAT_AGENT_EFFORTS = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["auto", "low", "medium", "high", "xhigh", "max"],
};

// Running a Task from its card is for accounts with taskExecution (developer
// accounts today). An agent on any other account is never told it exists, so
// the coding apps' switches mention it only there.
const runsTasks = (ctx) => ctx?.features?.taskExecution === true;
// Relay starting an agent itself in any way (Execute, the composer, a
// mention) is a developer-account capability; so are its run settings.
const runsAgents = (ctx) => ["taskExecution", "agentMentions", "relayWork"].some((key) => ctx?.features?.[key] === true);
/** The permission Relay starts this vendor's agent in, on this computer. */
function taskPermission(vendor, options = {}) {
  const saved = readStore(options).taskPermissions?.[vendor];
  return rank(TASK_MODES[vendor] || [], saved) >= 0 ? saved : TASK_DEFAULTS[vendor];
}
function codingAppDescription(app, opens) {
  return (ctx) => `Offer ${app} when the person ${opens}${runsTasks(ctx) ? ", and as a button to run a Task on its card" : ""}. Takes effect only where ${app} is installed.`;
}

function rank(options, value) {
  return options.findIndex((option) => option.value === value);
}

function appSwitch({ id, app, list, key, label, where, description, available }) {
  return {
    id,
    label,
    where,
    description,
    type: "boolean",
    scope: "account",
    available,
    read: (ctx) => {
      const saved = accountSettings(readStore(ctx.options), ctx.accountKey)[key];
      return Array.isArray(saved) ? saved.includes(app) : true;
    },
    write: (ctx, value) => {
      const saved = accountSettings(readStore(ctx.options), ctx.accountKey)[key];
      const current = new Set(Array.isArray(saved) ? saved : list);
      if (value) current.add(app); else current.delete(app);
      patchAccount(ctx.accountKey, { [key]: list.filter((item) => current.has(item)) }, ctx.options);
    },
  };
}

function taskMode(vendor, label) {
  return {
    id: `task_permissions_${vendor === "claude" ? "claude_code" : "codex"}`,
    label: `${label} permission`,
    where: `You › Your AIs › ${label}`,
    description: `The permission mode ${label} starts in when Relay starts it on this computer: a Task run from its card, the composer under a Relay, or an @-mention.`,
    type: "choice",
    scope: "device",
    options: TASK_MODES[vendor],
    available: runsAgents,
    read: (ctx) => taskPermission(vendor, ctx.options),
    write: (ctx, value) => updateStore((store) => {
      store.taskPermissions = { ...(store.taskPermissions || {}), [vendor]: value };
    }, ctx.options),
    // Giving Tasks more freedom is the person's call.
    raises: (current, next) => rank(TASK_MODES[vendor], next) > rank(TASK_MODES[vendor], current),
  };
}

function chatAgentField(provider, field) {
  const label = provider === "claude" ? "Claude Code" : "Codex";
  const options = field === "model"
    ? CHAT_AGENT_MODELS[provider].map(([value, name]) => ({ value, label: name }))
    : CHAT_AGENT_EFFORTS[provider].map((value) => ({ value, label: value }));
  return {
    id: `chat_agent_${provider}_${field === "model" ? "model" : "thinking"}`,
    label: `${label} ${field === "model" ? "model" : "thinking"}`,
    where: `You › Your AIs › ${label}`,
    description: `The ${field === "model" ? "model" : "thinking effort"} ${label} runs on when an @-mention starts it, on every computer of this account.`,
    type: "choice",
    scope: "account",
    options,
    available: (ctx) => runsAgents(ctx) && Boolean(ctx.client?.chatAgentPreferences),
    read: async (ctx) => (await ctx.client.chatAgentPreferences())?.[provider]?.[field] ?? null,
    write: async (ctx, value) => {
      const current = (await ctx.client.chatAgentPreferences())?.[provider] || {};
      await ctx.client.updateChatAgentPreferences({ [provider]: { ...current, [field]: value } });
    },
  };
}

function pillOnly({ id, label, where, description, available }) {
  return { id, label, where, description, type: "action", scope: "account", pillOnly: true, available };
}

const SETTINGS = [
  {
    id: "milestone_relays",
    label: "Draft a Relay when work is done",
    where: "You › Draft a Relay when work is done",
    description: "Whether this person's agents, on every computer and in Claude or ChatGPT, create a Relay link unasked when finished work matters to someone. Nothing is sent either way.",
    type: "boolean",
    // Held on the account since 2026-12-09; this computer keeps a copy for
    // the rules file and for when the server cannot be reached.
    scope: "account",
    read: (ctx) => relayRules.milestoneRelaysEnabled(ctx.options),
    write: async (ctx, value) => {
      if (typeof ctx.client?.updateAgentSettings === "function") {
        try {
          await ctx.client.updateAgentSettings({ milestoneRelays: value === true });
        } catch (error) {
          // An API from before the account setting has no route: this
          // computer's copy is then the only one, as it always was.
          if (error?.status !== 404) throw error;
        }
      }
      relayRules.setMilestoneRelays(value, ctx.options);
      const rules = require("../bootstrap/relay-skill.cjs").applyMilestonePreference(ctx.options);
      if (rules?.ok === false) throw new Error(`The setting was saved, but Claude Code's rules file could not follow it: ${rules.error || rules.status}.`);
    },
    raises: (_current, next) => next === true,
  },
  {
    id: "session_boards",
    label: "Session boards",
    where: "You › Session boards",
    description: "Whether this person's Claude Code and Codex sessions, on every computer, see each other's work on session boards and leave each other notes. On, Relay keeps their sessions' titles, the folders and files they work in, and what they post. Off, nothing about their sessions is sent. A change reaches sessions started after it.",
    confirmNote: "Relay then keeps your AI sessions' titles, the folders and files they work in, and what they post. Your contacts can't see any of it. A note from one session can wake another that has finished.",
    type: "boolean",
    scope: "account",
    // Hidden from an API that has no such choice yet.
    available: (ctx) => ctx.features?.sessionBoardsOffered === true,
    read: async (ctx) => {
      // The features a session holds date from its start: ask the account.
      const live = await Promise.resolve(ctx.client?.agentSettings?.()).catch(() => null);
      return typeof live?.sessionBoards === "boolean" ? live.sessionBoards : ctx.features?.sessionBoards === true;
    },
    write: async (ctx, value) => {
      if (typeof ctx.client?.updateAgentSettings !== "function") throw new Error("Relay is not connected, so this could not be changed.");
      await ctx.client.updateAgentSettings({ sessionBoards: value === true });
      // The background service watches this and follows at once.
      patchDevice({ sessionBoardsSetAt: new Date().toISOString() }, ctx.options);
    },
    raises: (_current, next) => next === true,
  },
  {
    id: "show_automatically",
    label: "Show Relay automatically",
    where: "You › Notifications (Menu bar only turns it off)",
    description: "Whether the Relay pill comes forward when new messages arrive. Off keeps it in the status area until the person opens it.",
    type: "boolean",
    scope: "device",
    read: (ctx) => readStore(ctx.options).pillHidden !== true,
    write: (ctx, value) => {
      if (value === false && ctx.trayAvailable === false) {
        throw new Error("Relay must keep showing itself on this computer: there is no status-area icon to bring it back from.");
      }
      patchDevice({ pillHidden: value !== true }, ctx.options);
    },
  },
  {
    // Read directly by the diagnostics reporter (bootstrap/diagnostics-reporter.cjs),
    // which runs without the app: the field name is part of that contract.
    id: "send_diagnostics",
    label: "Send diagnostics",
    where: "You › Send diagnostics",
    description: "Whether Relay sends what it saw when one of its background parts fails (the error, its own processes, free memory and disk, and the recent lines of its own service logs, with credentials removed), so Relay can fix problems on this computer without asking. On by default.",
    type: "boolean",
    scope: "device",
    read: (ctx) => readStore(ctx.options).diagnosticsOff !== true,
    write: (ctx, value) => patchDevice({ diagnosticsOff: value !== true }, ctx.options),
  },
  {
    id: "play_sounds",
    label: "Sounds",
    where: "You › Sounds",
    description: "Whether Relay plays a sound for new messages.",
    type: "boolean",
    scope: "device",
    read: (ctx) => readStore(ctx.options).soundsMuted !== true,
    write: (ctx, value) => patchDevice({ soundsMuted: value !== true }, ctx.options),
  },
  {
    id: "notification_style",
    label: "Notifications",
    where: "You › Notifications",
    description: "Which new messages make the Relay pill show a banner: every message, only direct messages and mentions (busy groups just count), or none (only the count changes). Hiding the pill entirely is show_automatically.",
    type: "choice",
    scope: "device",
    options: [
      { value: "all", label: "Every message" },
      { value: "direct", label: "Direct messages and mentions" },
      { value: "count", label: "Just the count" },
    ],
    read: (ctx) => ["all", "direct", "count"].includes(readStore(ctx.options).notifyStyle) ? readStore(ctx.options).notifyStyle : "all",
    write: (ctx, value) => patchDevice({ notifyStyle: value }, ctx.options),
  },
  {
    id: "theme",
    label: "Appearance",
    where: "The sun and moon button at the top of the pill",
    description: "Dark or light.",
    type: "choice",
    scope: "device",
    options: [{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }],
    read: (ctx) => readStore(ctx.options).theme === "light" ? "light" : "dark",
    write: (ctx, value) => patchDevice({ theme: value }, ctx.options),
  },
  appSwitch({ id: "open_with_claude", app: "Claude", list: CHAT_APPS, key: "chatApps", label: "Open Relays with Claude", where: "You › Your AIs", description: "Offer Claude (the Claude app or claude.ai) when the person opens a Relay." }),
  appSwitch({ id: "open_with_chatgpt", app: "ChatGPT", list: CHAT_APPS, key: "chatApps", label: "Open Relays with ChatGPT", where: "You › Your AIs", description: "Offer ChatGPT when the person opens a Relay." }),
  appSwitch({ id: "open_with_claude_code", app: "Claude Code", list: AGENT_APPS, key: "agentApps", label: "Open Relays with Claude Code", where: "You › Your AIs", description: codingAppDescription("Claude Code", "opens a Relay") }),
  appSwitch({ id: "open_with_codex", app: "Codex", list: AGENT_APPS, key: "agentApps", label: "Open Relays with Codex", where: "You › Your AIs", description: codingAppDescription("Codex", "opens a Relay") }),
  {
    id: "open_with_conductor",
    label: "Open Relays with Conductor",
    where: "You › Your AIs",
    description: (ctx) => `Offer Conductor, which opens a new workspace per Relay${runsTasks(ctx) ? ", and as a button to run a Task on its card" : ""}. Shown in the pill only where Conductor is installed.`,
    type: "boolean",
    scope: "account",
    available: (ctx) => ctx.features?.conductor === true,
    read: (ctx) => accountSettings(readStore(ctx.options), ctx.accountKey).conductor !== false,
    write: (ctx, value) => patchAccount(ctx.accountKey, { conductor: value === true }, ctx.options),
  },
  {
    // Claude's own setting, in Claude's own file: Relay writes only this one
    // key (src/claude-inbound.cjs), after the person's Allow or their yes to
    // the agent in the conversation. The only setting where that yes is enough
    // (Shane, 2026-12-27): they are already there, and an agent that skips
    // prompts could edit the file anyway, so a card in another app added a step
    // and little protection. Relay shows the change with Undo instead.
    id: claudeInbound.SETTING_ID,
    label: "Messages between Claude sessions",
    where: "Claude's own settings (crossSessionInbound, \"Messages from your other sessions\")",
    outsideApp: true,
    description: "Whether every Claude Code session on this computer takes messages from other sessions whatever permission mode each runs in. Off leaves it to Claude, which holds a message between a session that skips permission prompts and one that does not, so a Relay note can fail to arrive.",
    confirmNote: "Claude will then deliver messages from other sessions and programs on this computer to every Claude session here, including ones that skip permission prompts. A message still cannot approve anything for you. Relay sets crossSessionInbound to accept in Claude's settings file.",
    type: "boolean",
    scope: "device",
    available: (ctx) => fs.existsSync(path.dirname(claudeInbound.settingsFile(ctx.options))),
    read: (ctx) => claudeInbound.inboundSetting(ctx.options) === "accept",
    write: (ctx, value) => claudeInbound.setAccept(value === true, ctx.options),
    raises: (_current, next) => next === true,
    yesInChat: claudeInbound.QUESTION,
    changedNote: "Claude now delivers messages from other sessions and programs on this computer to every Claude session here, including ones that skip permission prompts.",
    applyWithUndo: (ctx, saveUndo) => claudeInbound.setAccept(true, ctx.options, "", saveUndo),
    undo: (ctx, before) => claudeInbound.setAccept(false, ctx.options, before),
  },
  taskMode("claude", "Claude Code"),
  taskMode("codex", "Codex"),
  chatAgentField("claude", "model"),
  chatAgentField("claude", "effort"),
  chatAgentField("codex", "model"),
  chatAgentField("codex", "effort"),
  pillOnly({ id: "account", label: "Relay account", where: "You › Relay account", description: "Sign out, switch account, or open account settings on the web." }),
  pillOnly({ id: "blocked_contacts", label: "Blocked people", where: "You › Blocked people", description: "Block or unblock people." }),
];
const BY_ID = new Map(SETTINGS.map((setting) => [setting.id, setting]));

function availableSettings(ctx) {
  return SETTINGS.filter((setting) => !setting.available || setting.available(ctx));
}

function coerce(setting, value) {
  if (setting.type === "boolean") {
    if (typeof value === "boolean") return value;
    const word = String(value ?? "").trim().toLowerCase();
    if (["true", "on", "yes"].includes(word)) return true;
    if (["false", "off", "no"].includes(word)) return false;
    throw new Error(`${setting.id} is on or off: pass true or false.`);
  }
  if (setting.type === "choice") {
    const match = setting.options.find((option) => option.value === value || option.label.toLowerCase() === String(value ?? "").trim().toLowerCase());
    if (!match) throw new Error(`${setting.id} must be one of: ${setting.options.map((option) => option.value).join(", ")}.`);
    return match.value;
  }
  throw new Error(`${setting.id} is changed by the person in the Relay app: ${setting.where}.`);
}

/** How far an agent may make this change: agent, confirm or pill_only. */
function agentMode(setting, current, next) {
  if (setting.pillOnly) return "pill_only";
  if (setting.raises?.(current, next)) return "confirm";
  return "agent";
}

function describeAgentAccess(setting) {
  if (setting.pillOnly) return "pill_only";
  if (setting.yesInChat) return "restrict_now_raise_with_their_yes";
  return setting.raises ? "restrict_now_raise_with_approval" : "change";
}

async function listSettings(ctx) {
  const rows = [];
  for (const setting of availableSettings(ctx)) {
    const description = typeof setting.description === "function" ? setting.description(ctx) : setting.description;
    const row = { id: setting.id, label: setting.label, where: setting.where, description, scope: setting.scope, agent: describeAgentAccess(setting) };
    if (!setting.pillOnly) {
      try { row.value = await setting.read(ctx); } catch (error) { row.value = null; row.unavailable = error?.message || String(error); }
      if (setting.options) row.options = setting.options;
    }
    rows.push(row);
  }
  return rows;
}

function findSetting(ctx, id) {
  const setting = BY_ID.get(String(id || "").trim());
  if (!setting || (setting.available && !setting.available(ctx))) {
    throw new Error(`There is no Relay setting called ${JSON.stringify(String(id || ""))} here. Call relay_settings with action='list' for the ones that exist.`);
  }
  return setting;
}

/**
 * Change one setting. `actor` is "person" for the pill (no limits) or
 * "agent" for relay_settings. An agent's change that would give agents more
 * freedom becomes a request the person answers in the pill, except where their
 * answer in the conversation is enough (yesInChat): personAnswer passes it on.
 */
async function setSetting(ctx, id, rawValue, { actor = "agent", requestedBy = "", personAnswer = "" } = {}) {
  const setting = findSetting(ctx, id);
  if (setting.pillOnly) {
    return { status: "pill_only", setting: setting.id, where: setting.where };
  }
  const value = coerce(setting, rawValue);
  const current = await setting.read(ctx);
  if (current === value) return { status: "unchanged", setting: setting.id, value };
  if (actor === "agent") {
    const mode = agentMode(setting, current, value);
    if (mode === "confirm" && setting.yesInChat && personAnswer === "no") {
      updateStore((store) => settled(store, setting.id, false), ctx.options);
      return { status: "declined", setting: setting.id, value: current };
    }
    if (mode === "confirm" && setting.yesInChat && personAnswer === "yes") {
      if (!applyChatAnswer(ctx, setting, value, requestedBy)) return { status: "unchanged", setting: setting.id, value };
      return { status: "changed", setting: setting.id, value, previous: current, where: setting.where, ...(setting.outsideApp ? { outsideApp: true } : {}), undoShown: true };
    }
    if (mode === "confirm") {
      const request = addPendingRequest({ setting: setting.id, label: setting.label, type: setting.type, value, valueLabel: valueLabel(setting, value), note: setting.confirmNote, requestedBy }, ctx.options);
      return { status: "awaiting_approval", setting: setting.id, value, current, requestId: request.id, where: setting.where, expiresAt: request.expiresAt, ...(setting.yesInChat ? { yesInChat: true } : {}) };
    }
    if (mode !== "agent") return { status: "pill_only", setting: setting.id, where: setting.where };
  }
  await setting.write(ctx, value);
  // Changed again since: an older notice about it has nothing left to undo.
  if (recentChanges(readStore(ctx.options)).some((item) => item.setting === setting.id)) {
    updateStore((store) => { store.changes = recentChanges(store).filter((item) => item.setting !== setting.id); }, ctx.options);
  }
  return { status: "changed", setting: setting.id, value, previous: current, where: setting.where, ...(setting.outsideApp ? { outsideApp: true } : {}) };
}

// Two agents can pass on the same yes. Only the first should save Undo,
// and it must be on disk before Claude starts accepting messages.
function applyChatAnswer(ctx, setting, value, requestedBy) {
  const file = settingsPath(ctx.options);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const result = withJsonLockStrict(file, () => {
    const id = `chg_${crypto.randomBytes(6).toString("hex")}`;
    let saved = false;
    try {
      return setting.applyWithUndo(ctx, (before) => {
        updateStore((store) => {
          settled(store, setting.id, true);
          store.changes = [...recentChanges(store).filter((item) => item.setting !== setting.id), {
            id, setting: setting.id, label: setting.label, type: setting.type, value, valueLabel: valueLabel(setting, value), before,
            note: setting.changedNote, requestedBy: String(requestedBy || "").slice(0, 60) || "An agent", changedAt: new Date().toISOString(),
          }];
        }, ctx.options);
        saved = true;
      });
    } catch (error) {
      // Claude's write failed. Do not show a change that never happened.
      if (saved) updateStore((store) => { store.changes = recentChanges(store).filter((item) => item.id !== id); }, ctx.options);
      throw error;
    }
  });
  if (!result.ok) throw new Error("Relay could not save Undo. Claude's settings have not changed.");
  return result.value;
}

function valueLabel(setting, value) {
  if (setting.type === "boolean") return value ? "on" : "off";
  return setting.options?.find((option) => option.value === value)?.label || String(value);
}

// ---- Requests waiting for the person (confirm mode) ----

function pendingRequests(store, now = Date.now()) {
  return (Array.isArray(store.pending) ? store.pending : [])
    .filter((request) => request && typeof request.id === "string" && Date.parse(request.expiresAt) > now);
}

function addPendingRequest({ setting, label, type, value, valueLabel: shown, note, requestedBy }, options = {}) {
  const now = Date.now();
  const request = {
    id: `set_${crypto.randomBytes(6).toString("hex")}`,
    setting,
    label,
    type,
    value,
    valueLabel: shown,
    ...(note ? { note } : {}),
    requestedBy: String(requestedBy || "").slice(0, 60) || "An agent",
    requestedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + CONFIRM_TTL_MS).toISOString(),
  };
  updateStore((store) => {
    // One open request per setting: a newer ask replaces the older one.
    store.pending = [...pendingRequests(store, now).filter((item) => item.setting !== setting), request];
  }, options);
  return request;
}

/** The person's answer in the pill. Allow applies the value as theirs. */
async function answerPendingRequest(ctx, requestId, allow) {
  const store = readStore(ctx.options);
  const request = pendingRequests(store).find((item) => item.id === requestId);
  updateStore((next) => {
    next.pending = pendingRequests(next).filter((item) => item.id !== requestId);
    if (request) settled(next, request.setting, allow);
  }, ctx.options);
  if (!request) return { status: "expired" };
  if (!allow) return { status: "declined", setting: request.setting };
  return setSetting(ctx, request.setting, request.value, { actor: "person" });
}

/** The person answered about this setting: no card is left waiting, and a no is
 * remembered so that what Relay itself suggests is not suggested again. */
function settled(store, id, allowed) {
  store.pending = pendingRequests(store).filter((item) => item.setting !== id);
  const declined = { ...(store.declined || {}) };
  if (allowed) delete declined[id]; else declined[id] = new Date().toISOString();
  store.declined = declined;
}

/** Changes made on the person's yes in a conversation that they have not closed in the pill. */
function recentChanges(store) {
  return (Array.isArray(store.changes) ? store.changes : []).filter((change) => change && typeof change.id === "string");
}

/** The person's answer to such a notice: Undo puts back what was there before. */
async function answerChange(ctx, changeId, undo) {
  // A locked file is not an expired notice. Let the pill offer another try.
  const change = recentChanges(readStoreForWrite(ctx.options)).find((item) => item.id === changeId);
  if (!change) return { status: "expired" };
  if (undo) await findSetting(ctx, change.setting).undo(ctx, change.before);
  updateStore((store) => {
    store.changes = recentChanges(store).filter((item) => item.id !== changeId);
    if (undo) settled(store, change.setting, false);
  }, ctx.options);
  return { status: undo ? "undone" : "kept", setting: change.setting };
}

/** Whether the person last said no to an agent's request for this setting. */
function wasDeclined(id, options = {}) {
  return Boolean(readStore(options).declined?.[id]);
}

module.exports = {
  answerChange,
  wasDeclined,
  AGENT_APPS,
  CHAT_APPS,
  CONFIRM_TTL_MS,
  SETTINGS,
  TASK_DEFAULTS,
  TASK_MODES,
  taskPermission,
  accountKeyFor,
  adoptLegacy,
  agentMode,
  answerPendingRequest,
  listSettings,
  patchDevice,
  pendingRequests,
  pillSnapshot,
  readStore,
  readStoreForWrite,
  savePillChoices,
  setSetting,
  settingsPath,
};
