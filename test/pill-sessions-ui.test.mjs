// The pill's Sessions tab: the person's own AI sessions on their boards
// (docs/CLOUD_SESSION_RELAY_PLAN.md, section 11). These pin the layers the
// tab rides on (RelayClient → main proxy → preload bridge → renderer), the
// rule that the person's four writes name the Relay app, the developer row,
// the poll that runs only while the tab is on screen, and the view module's
// pure rules (escaping, receipts, "said" wording, proof links). The rendered
// tab itself is exercised headless in sessions-tab.browser.mjs.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const previousRelayConfig = process.env.RELAY_CONFIG;
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-sessions-tab-"));
process.env.RELAY_CONFIG = path.join(configDir, "config.json");
after(() => {
  if (previousRelayConfig === undefined) delete process.env.RELAY_CONFIG;
  else process.env.RELAY_CONFIG = previousRelayConfig;
  fs.rmSync(configDir, { recursive: true, force: true });
});

const { RelayClient, closeRelayConnections } = await import("../src/client.js");
const require = createRequire(import.meta.url);
const view = require("../overlay/session-boards-view.cjs");
const main = fs.readFileSync(new URL("../overlay/main.cjs", import.meta.url), "utf8");
const preload = fs.readFileSync(new URL("../overlay/preload.cjs", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../overlay/inbox.html", import.meta.url), "utf8");

test("RelayClient reads the overview and board, and names the Relay app on the person's four writes", async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, client: req.headers["x-relay-client"], body: body ? JSON.parse(body) : undefined });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const client = new RelayClient({ url: `http://127.0.0.1:${server.address().port}`, token: "test-token" });
    await client.sessionOverview({ timeZone: "Africa/Johannesburg" });
    await client.sessionBoard("brd 1");
    await client.updateSessionBoard("brd_1", { name: "relay", endeavour: "Relay" });
    await client.overrideSessionIntent("int_1");
    await client.updateSessionMember("mem_1", { clearQuestion: true });
    await client.personSessionNote({ toMemberId: "mem_1", message: "Wait", idempotencyKey: "k1" });
  } finally {
    server.close();
    await closeRelayConnections();
  }
  assert.deepEqual(seen.map(({ method, url, client }) => [method, url, client]), [
    ["GET", "/v1/session-overview?tz=Africa%2FJohannesburg", "relay-companion"],
    ["GET", "/v1/session-boards/brd%201", "relay-companion"],
    ["PATCH", "/v1/session-boards/brd_1", "relay-app"],
    ["POST", "/v1/session-boards/intents/int_1/override", "relay-app"],
    ["PATCH", "/v1/session-boards/members/mem_1", "relay-app"],
    ["POST", "/v1/session-notes/person", "relay-app"],
  ]);
  assert.deepEqual(seen[2].body, { name: "relay", endeavour: "Relay" });
  assert.deepEqual(seen[4].body, { clearQuestion: true });
  assert.deepEqual(seen[5].body, { toMemberId: "mem_1", message: "Wait", idempotencyKey: "k1" });
});

test("a shared board's votes, withdrawals and history go to the change routes, as the Relay app", async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, client: req.headers["x-relay-client"], body: body ? JSON.parse(body) : undefined });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const client = new RelayClient({ url: `http://127.0.0.1:${server.address().port}`, token: "test-token" });
    await client.sessionBoardAction("brd_1", "vote", { changeId: "chg 1", vote: "no", reason: "Not mobile" });
    await client.sessionBoardAction("brd_1", "withdraw", { changeId: "chg_2" });
    await client.sessionBoardAction("brd_1", "changes", {});
    await client.sessionBoardAction("brd_1", "mandate", { mandate: "Only the server", reason: "Mobile moved" });
    await client.sessionBoardAction("brd_1", "reply", { changeId: "chg_3", text: "Why mobile?" });
    await client.sessionBoardAction("brd_1", "sync", { sync: false });
    await client.sessionLocalRepos();
  } finally {
    server.close();
    await closeRelayConnections();
  }
  assert.deepEqual(seen.map(({ method, url, client, body }) => [method, url, client, body]), [
    ["POST", "/v1/session-boards/brd_1/changes/chg%201/vote", "relay-app", { vote: "no", reason: "Not mobile" }],
    ["POST", "/v1/session-boards/brd_1/changes/chg_2/withdraw", "relay-app", {}],
    ["GET", "/v1/session-boards/brd_1/changes", "relay-app", undefined],
    ["PUT", "/v1/session-boards/brd_1/mandate", "relay-app", { mandate: "Only the server", reason: "Mobile moved" }],
    ["POST", "/v1/session-boards/brd_1/changes/chg_3/reply", "relay-app", { text: "Why mobile?" }],
    ["POST", "/v1/session-boards/brd_1/sync", "relay-app", { sync: false }],
    ["GET", "/v1/session-boards/local-repos", "relay-companion", undefined],
  ]);
  for (const line of [
    'case "vote": return { changeId: String(input?.changeId || "").slice(0, 100), vote: input?.vote === "no" ? "no" : "yes", ...withReason(input) };',
    'case "withdraw": return { changeId: String(input?.changeId || "").slice(0, 100) };',
    'case "changes": return {};',
    'case "reply": return { changeId: String(input?.changeId || "").slice(0, 100), text: String(input?.text || "").trim().slice(0, 1000) };',
    'case "sync": return { sync: input?.sync === true };',
    'ipcMain.handle("relay:sessionsLocalRepos", () => sessionBoardCall((c) => c.sessionLocalRepos()));',
  ]) assert.ok(main.includes(line), line);
});

test("main proxies the six calls behind the sessionBoards row, with the server's error code", () => {
  assert.match(main, /const sessionBoardCall = async \(fn\) => \{\s*if \(currentProductFeatures\(\)\.sessionBoards !== true\)/);
  assert.match(main, /code = error && error\.body && typeof error\.body\.error === "string" \? error\.body\.error : ""/);
  for (const [channel, method] of [
    ["relay:sessionsOverview", "sessionOverview"], ["relay:sessionsBoard", "sessionBoard"], ["relay:sessionsMemberEdits", "sessionMemberEdits"], ["relay:sessionsBoardUpdate", "updateSessionBoard"],
    ["relay:sessionsIntentOverride", "overrideSessionIntent"], ["relay:sessionsMemberUpdate", "updateSessionMember"], ["relay:sessionsPersonNote", "personSessionNote"],
    ["relay:sessionsNoteDismiss", "dismissSessionNote"],
  ]) {
    assert.match(main, new RegExp(`ipcMain\\.handle\\("${channel}",[^\\n]*sessionBoardCall\\(\\(c\\) => c\\.${method}\\(`), channel);
  }
  // Only the two fields the person can change, and only the two member acts.
  assert.match(main, /\.\.\.\(input\?\.end === true \? \{ end: true \} : \{\}\),\s*\.\.\.\(input\?\.clearQuestion === true \? \{ clearQuestion: true \} : \{\}\),/);
  assert.match(main, /idempotencyKey: String\(input\?\.idempotencyKey \|\| `pill_session_note_\$\{randomUUID\(\)\}`\)/);
});

test("main proxies the shared-board acts, passing on only the fields each act takes", () => {
  for (const line of [
    'ipcMain.handle("relay:sessionsBoardCreate", (_e, input) => sessionBoardCall((c) => c.createMandateBoard({',
    'ipcMain.handle("relay:sessionsBoardInvites", () => sessionBoardCall((c) => c.boardInvites()));',
    'return sessionBoardCall((c) => c.sessionBoardAction(String(boardId || ""), String(action), payload));',
    'if (!payload) return { ok: false, error: "That is not something the app can do to a board.", code: "unknown_action" };',
    // An answer is accept or decline; accepting merges unless the person chose to start fresh.
    'input?.accept === true ? { accept: true, history: input?.history === "fresh" ? "fresh" : "merge" } : { accept: false }',
  ]) {
    assert.ok(main.includes(line), line);
  }
  for (const action of ["invites", "answer", "leave", "mandate", "accept-terms", "note", "sources"]) {
    assert.ok(main.includes(`case "${action}":`), action);
  }
});

test("the Topics tab is gone from the pill", () => {
  assert.doesNotMatch(main, /relay:topic/);
  assert.doesNotMatch(main, /topicStandingRules/);
  assert.doesNotMatch(preload, /topic/i);
  assert.doesNotMatch(html, /data-view="topics"|id="topicsView"|id="topicsSide"|topicsState|renderTopics|loadTopics/);
});

test("preload bridges every Sessions call", () => {
  for (const bridge of [
    'sessionsOverview: (timeZone) => ipcRenderer.invoke("relay:sessionsOverview", String(timeZone || ""))',
    'sessionsBoard: (boardId) => ipcRenderer.invoke("relay:sessionsBoard", String(boardId || ""))',
    'sessionsBoardUpdate: (boardId, input = {}) => ipcRenderer.invoke("relay:sessionsBoardUpdate", String(boardId || ""), input || {})',
    'sessionsIntentOverride: (intentId) => ipcRenderer.invoke("relay:sessionsIntentOverride", String(intentId || ""))',
    'sessionsMemberUpdate: (memberId, input = {}) => ipcRenderer.invoke("relay:sessionsMemberUpdate", String(memberId || ""), input || {})',
    'sessionsPersonNote: (input = {}) => ipcRenderer.invoke("relay:sessionsPersonNote", input || {})',
    'sessionsNoteDismiss: (noteId) => ipcRenderer.invoke("relay:sessionsNoteDismiss", String(noteId || ""))',
    'sessionsBoardCreate: (input = {}) => ipcRenderer.invoke("relay:sessionsBoardCreate", input || {})',
    'sessionsBoardInvites: () => ipcRenderer.invoke("relay:sessionsBoardInvites")',
    'sessionsLocalRepos: () => ipcRenderer.invoke("relay:sessionsLocalRepos")',
    'sessionsBoardAction: (boardId, action, input = {}) => ipcRenderer.invoke("relay:sessionsBoardAction", String(boardId || ""), String(action || ""), input || {})',
  ]) {
    assert.ok(preload.includes(bridge), bridge);
  }
});

test("the renderer keeps Agents on the developer row and polls only while it is on screen", () => {
  assert.match(html, /<button class="tab gone" type="button" data-view="sessions">Agents <span class="tab-badge amber gone" id="sessionsBadge">0<\/span><\/button>/);
  assert.match(html, /<script src="\.\/session-boards-view\.cjs"><\/script>/);
  assert.match(html, /\(view === "sessions" && payload\.features\?\.sessionBoards !== true\)/);
  assert.match(html, /if \(payload\.features\?\.sessionBoards !== true && activeView === "sessions"\) \{\s*activeView = "relays";/);
  assert.match(html, /if \(view === "sessions"\) return "sessions";/);
  assert.match(html, /sessionsSideEl\.hidden = !\(wide && side === "sessions"\);/);
  assert.match(html, /const SESSIONS_POLL_MS = 10_000;/);
  assert.match(html, /if \(sessionsEnabled\(\) && activeView === "sessions" && rendererSurfaceActive\(\)\) loadSessions\(\{ quiet:true \}\);\s*\}, SESSIONS_POLL_MS\);/);
  assert.match(html, /sessionsCall\(window\.relay\.sessionsOverview, sessionsTimeZone\(\)\)/);
  assert.match(html, /Intl\.DateTimeFormat\(\)\.resolvedOptions\(\)\.timeZone/);
  // Proof opens outside the pill, and only http(s).
  assert.match(html, /if \(\/\^https\?:\\\/\\\/\/i\.test\(url\)\) window\.relay\.openUrl\?\.\(url\);/);
  // A typing person is never repainted over.
  assert.match(html, /if \(!force && sessionsEditing\(\)\) return;/);
});

test("the view module escapes every server string", () => {
  const evil = '<img src=x onerror="alert(1)">';
  const session = { memberId: evil, label: evil, provider: evil, placement: evil, state: "working", branch: evil, worktree: evil, overviewLine: evil, pendingQuestion: evil,
    pendingAnswers: [evil], lastActivityAt: evil, reasons: ["question"], boardId: "b", boardName: evil, person: evil, dirtyFiles: [evil], editedFiles: [evil], aiSessionId: evil,
    intents: [{ intentId: evil, goal: evil, paths: [evil], interfaces: [evil], blockedOn: evil, state: "active", updatedAt: evil }],
    overlaps: [{ memberId: evil, label: evil, state: evil, claim: evil, goals: [evil], claimedPaths: [evil], editingNow: [evil], sharedInterfaces: [evil], person: evil }] };
  const post = { postId: evil, boardId: "b", by: evil, memberId: evil, threadId: evil, nature: "decision", stateChange: "done", overviewLine: evil, title: evil, forHuman: evil, forAgent: evil,
    person: evil, fromBoardName: evil, proof: { commit: evil, pr: evil, url: evil }, createdAt: new Date().toISOString() };
  const people = [{ relayUserId: "u_me", name: evil, state: "active", you: true }, { relayUserId: "u_x", name: evil, state: "active", you: false }, { relayUserId: "u_y", name: evil, state: "invited", invitedBy: evil, invitedAt: evil }];
  const sources = [{ key: `repo:${evil}`, kind: "repo", name: evil }, { key: `folder:${evil}`, kind: "folder", name: evil }];
  const change = { changeId: evil, status: "open", proposedBy: evil, addSources: sources, removeSources: sources, description: { from: evil, to: evil }, reason: evil,
    votes: [{ name: evil, vote: "no", reason: evil }], yes: 1, people: 2, needed: 2, proposedAt: evil, joined: evil, via: evil, merged: { name: evil, posts: 3 }, syncs: [evil], keptBack: [evil] };
  const org = { boardId: "o", name: evil, key: `org:${evil}`, kind: "repo", sources: [{ key: `org:github.com/${evil}`, kind: "org", name: evil }], people, alone: false, shared: true, mandate: evil, yourNote: evil,
    subBoards: [{ boardId: "b", name: evil, kind: "repo", synced: true, workingCount: 1, people }] };
  const board = { boardId: "b", name: evil, key: `repo:${evil}`, kind: "repo", parentBoardId: "o", sources, people, alone: false, shared: true, synced: true, live: 1, mandate: evil, yourNote: evil,
    parentMandate: { boardName: evil, mandate: evil }, openChanges: [change], lastChange: { ...change, status: "passed", decidedAt: evil },
    arbitrations: [{ userId: evil, name: evil, status: "proposed", picks: [{ boardId: evil, name: evil, sources, keeps: sources }], history: "fresh", note: evil, notBrought: [evil], proposedAt: evil }] };
  const invite = { boardId: "i", name: evil, kind: "repo", mandate: evil, sources, people, invitedBy: evil, invitedAt: evil, parentName: evil,
    mergesWith: [{ boardId: "b", name: evil, sources, posts: 4 }], subBoards: [{ boardId: evil, name: evil, kind: "repo", syncs: true, posts: 2 }, { boardId: evil, name: evil, kind: "repo", syncs: false, keptByInviter: true }],
    descriptions: [{ boardName: evil, mandate: evil }], needsChoice: { boards: [{ boardId: "b", name: evil, sources, extra: sources }] } };
  const choosing = { ...invite, boardId: "j", needsChoice: undefined, arbitration: { userId: evil, name: evil, status: "drafting", sharedSources: sources, picks: [], history: "fresh", note: evil, reason: evil, answeredBy: evil,
    candidates: [{ boardId: "b", name: evil, kind: "repo", mandate: evil, sources, overlaps: true, posts: 5 }, { boardId: "c", name: evil, kind: "mandate", mandate: evil, sources: [], overlaps: false }] } };
  const overview = { generatedAt: new Date().toISOString(), now: { needsMe: [session], alerts: [], working: [session], done: [{ ...session, state: "ended", endedAt: new Date().toISOString() }] },
    today: [], boards: [org, board], trail: [], unboarded: [], invites: [invite, choosing] };
  const detail = { board: { ...board, createdAt: evil }, sessions: [session], threads: [], posts: [post, { ...post, postId: "p2", nature: "plan", stateChange: "started" }], recentlyClosedIntents: [], notes: [] };
  const repos = [{ key: `repo:${evil}`, name: evil, onThisComputer: true, lastSeenAt: evil }];
  const contacts = [{ contactId: evil, name: evil, email: evil, onRelay: true }];
  const history = { boardId: "b", loading: false, createdAt: evil, changes: [change, { ...change, status: "failed" }] };
  const base = { now: Date.now(), detail, localRepos: repos, contacts, history, errors: { create: evil, invite: evil, edit: evil, [`member:${evil}`]: evil }, pending: new Set(),
    proposal: { changeId: evil, mode: "no", text: evil }, review: { userId: evil, text: evil }, answer: { memberId: evil, text: evil }, sent: { [evil]: evil }, chooseDrafts: new Map(), dismissed: { has: () => false } };
  const markup = [];
  for (const selected of ["b", "o", "invite:i", "invite:j"]) {
    for (const modal of [null, "new", "sub:o", "invite:o", "invite:b", "edit", "history", "leave"]) {
      const ctx = { ...base, selected, modal, drafts: {} };
      const parts = view.agentsHtml(overview, ctx);
      markup.push(parts.tree, parts.chips, parts.main, parts.rail, parts.dialog);
    }
  }
  markup.push(view.agentsHtml(overview, { ...base, selected: "b", session: evil, drafts: {} }).main);
  markup.push(view.agentsHtml({ ...overview, boards: [], invites: [] }, { ...base, drafts: { picker: { repo: false, org: true, desc: true, orgText: evil, mandate: evil, name: evil, pasted: evil, picked: [] } } }).main);
  markup.push(view.sessionPageHtml(session, board, org, { ...base, drafts: {} }), view.messageHtml(evil), view.freshHtml({ now: Date.now(), fetchedAt: Date.now(), staleError: evil }));
  const all = markup.join("\n");
  assert.doesNotMatch(all, /<img/);
  assert.ok(all.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
});

test("receipts, 'said' wording, proof and counts follow the website's rules", () => {
  const receipt = { accepted: true, delivered: true, seen: false, acted: true };
  assert.deepEqual(view.receiptLadder(receipt).map((step) => [step.key, step.done]), [["accepted", true], ["delivered", true], ["seen", false], ["acted", true]]);
  assert.equal(view.receiptReached(receipt), "delivered", "only an unbroken run from the start counts");
  assert.equal(view.receiptReached({}), null);
  assert.equal(view.saidVerb("plan"), "planned");
  assert.equal(view.saidVerb("finding"), "found");
  assert.equal(view.saidVerb("anything"), "said");
  assert.equal(view.stateLabel("dormant"), "Quiet");
  assert.equal(view.intentStateLabel({ state: "closed", closeReason: "overridden" }), "Closed: released by you");
  assert.equal(view.alertReason({ response: "needs_owner", receipt: {} }), "A session answered that this needs you");
  assert.equal(view.alertReason({ delivery: "urgent", response: "decline", receipt: {} }), "An urgent stop was declined");
  assert.deepEqual(view.noteHumanLine({ forHuman: "", message: "agent  words" }), { text: "agent words", fromAgentText: true });
  assert.deepEqual(view.proofLinks({ commit: "0b0ee806abcdef12", pr: "#42", url: "javascript:alert(1)" }, "repo:github.com/SendRelays/relay"), [
    { kind: "commit", label: "0b0ee806", href: "https://github.com/SendRelays/relay/commit/0b0ee806abcdef12" },
    { kind: "pr", label: "PR #42", href: "https://github.com/SendRelays/relay/pull/42" },
    { kind: "url", label: "javascript:alert(1)", href: undefined },
  ]);
  assert.deepEqual(view.proofLinks({ commit: "0b0ee806" }, "folder:scratch"), [{ kind: "commit", label: "0b0ee806", href: undefined }], "never guessed off GitHub");
  assert.deepEqual(view.overviewCounts({ now: { needsMe: [1], alerts: [1, 2], working: [1], done: [] }, boards: [1, 2] }), { needsMe: 3, working: 1, done: 0, boards: 2 });
  assert.equal(view.initials("Sven Tan"), "ST", "first and last name");
  assert.equal(view.initials("Sven"), "SV", "a single name gives its first two letters");
});

test("the small card answers a posted question after the session's turn ends, and opens only a session on this computer", () => {
  const page = (extra) => view.compactHtml({ now: { needsMe: [{ memberId: "m1", label: "Pricing", state: "idle", reasons: ["question"], lastActivityAt: new Date().toISOString(), boardId: "b1", ...extra }] }, boards: [{ boardId: "b1", name: "relay" }] }, { compact: { screen: "session:m1" } }).body;
  assert.match(page({ pendingQuestion: "Which price?" }), /data-sx-field="answer\.m1"/);
  const native = { provider: "codex", sessionId: "n1", deviceId: "dev_1" };
  assert.doesNotMatch(page({ state: "needs_input", native }), /data-sx-open-native/);
  assert.match(page({ state: "needs_input", native: { ...native, here: true } }), /data-sx-open-native="n1" data-sx-native-provider="codex">Open in Codex</);
});

test("people see significant posts by default; agents get every post", () => {
  for (const post of [{ nature: "decision" }, { nature: "finding" }, { nature: "question" }, { nature: "event" }, { nature: "plan", stateChange: "done" }, { nature: "plan", stateChange: "blocked" }]) {
    assert.equal(view.isSignificant(post), true, JSON.stringify(post));
  }
  for (const post of [{ nature: "plan" }, { nature: "opinion" }, { nature: "plan", stateChange: "started" }, { nature: "plan", stateChange: "milestone" }]) {
    assert.equal(view.isSignificant(post), false, JSON.stringify(post));
  }
  const posts = [
    { postId: "a", seq: 3, threadId: "t", nature: "finding", title: "found", createdAt: "2026-12-07T10:00:00Z" },
    { postId: "b", seq: 2, threadId: "t", nature: "plan", stateChange: "started", title: "start", createdAt: "2026-12-07T09:00:00Z" },
    { postId: "c", seq: 1, nature: "opinion", title: "loose", createdAt: "2026-12-07T08:00:00Z" },
    { postId: "d", seq: 4, nature: "finding", title: "copy", copyOfPostId: "a", createdAt: "2026-12-07T11:00:00Z" },
  ];
  assert.deepEqual(view.feedPosts(posts).map((post) => post.postId), ["a"], "results only, and a copy of a post already here shows once");
  assert.deepEqual(view.feedPosts(posts, "plans").map((post) => post.postId), ["b"]);
  assert.deepEqual(view.feedPosts(posts, "all").map((post) => post.postId), ["a", "b", "c"]);
});

test("a board says what it covers, plainly", () => {
  const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const me = { relayUserId: "u", name: "Shane Acton", state: "active", you: true };
  const page = (board, detail = { board, sessions: [], threads: [], posts: [] }) => text(view.agentsHtml({ boards: [board], invites: [], now: {} }, { now: Date.now(), selected: board.boardId, detail, drafts: {} }).main);
  assert.match(page({ boardId: "b", name: "relay", key: "repo:github.com/SendRelays/relay", kind: "repo", sources: [{ key: "repo:github.com/SendRelays/relay", kind: "repo", name: "github.com/SendRelays/relay" }], people: [me], alone: true }), /Covers SendRelays\/relay/, "named from the key, without the host");
  assert.match(page({ boardId: "m", name: "Product thinking", key: "mandate:m", kind: "mandate", sources: [], mandate: "Product thinking, at length.", people: [me], alone: true }), /Covers any project/);
  const folder = { boardId: "f", name: "Snail game", key: "folder:slow-post", kind: "folder", sources: [{ key: "folder:slow-post", kind: "folder", name: "slow-post" }], people: [me], alone: true };
  const html = view.agentsHtml({ boards: [folder], invites: [], now: {} }, { now: Date.now(), selected: "f", detail: { board: folder, sessions: [], threads: [], posts: [] }, drafts: {}, errors: { "open-folder": "Relay couldn’t find slow-post on this computer." } }).main;
  assert.match(html, /<button[^>]*data-sx-open-folder="slow-post"[^>]*>.*?slow-post<\/span><\/button>/, "a folder's tag opens it, by the folder's name and not the board's");
  assert.match(html, /role="alert">Relay couldn’t find slow-post/);
});

test("observed facts and declared lines stay apart, and the first run is the board picker", () => {
  const session = { memberId: "m", label: "S", provider: "codex", placement: "cloud", state: "working", branch: "main", worktree: "~/code/relay", overviewLine: "Doing the thing", lastActivityAt: "", intents: [], dirtyFiles: ["a.js", "b.js"] };
  const card = view.sessionPageHtml(session, { boardId: "b", name: "relay", people: [] }, null, { now: Date.now() });
  assert.match(card, /<p class="ag-mono-meta">You · main · ~\/code\/relay · 2 files changed, not committed<\/p>/);
  assert.match(card, /Doing the thing/);
  const first = view.agentsHtml({ boards: [], invites: [], now: {} }, { now: Date.now(), localRepos: [], drafts: {} }).main.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(first, /New board/);
  assert.match(first, /Follow a Git repository/);
  assert.match(first, /Follow a whole GitHub organisation/);
  assert.match(first, /Follow work that matches a description/);
});

test("the small card shows a session on two boards once, on the more specific board", () => {
  const at = new Date().toISOString();
  const overview = { boards: [{ boardId: "org", name: "Squench Studios", key: "org:github.com/squenchstudios", kind: "repo" }, { boardId: "repo", name: "dustup", key: "repo:github.com/squenchstudios/dustup", kind: "repo" }],
    invites: [], now: { needsMe: [], done: [], working: [
      { memberId: "m1", aiSessionId: "a1", label: "DustUp", state: "working", lastActivityAt: at, boardId: "org" },
      { memberId: "m2", aiSessionId: "a1", label: "DustUp", state: "working", lastActivityAt: at, boardId: "repo" },
      { memberId: "m3", label: "Other", state: "working", lastActivityAt: at, boardId: "org" }] } };
  const { groups, count } = view.compactWorking(overview, null);
  assert.equal(count, 2);
  assert.deepEqual(groups.map((group) => `${group.label}:${group.sessions.map((session) => session.memberId).join(",")}`), ["dustup:m2", "Squench Studios:m3"]);
  assert.equal(view.compactWorking(overview, "org").count, 2, "an open board keeps its own copy");
});
