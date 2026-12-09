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
  } finally {
    server.close();
    await closeRelayConnections();
  }
  assert.deepEqual(seen.map(({ method, url, client, body }) => [method, url, client, body]), [
    ["POST", "/v1/session-boards/brd_1/changes/chg%201/vote", "relay-app", { vote: "no", reason: "Not mobile" }],
    ["POST", "/v1/session-boards/brd_1/changes/chg_2/withdraw", "relay-app", {}],
    ["GET", "/v1/session-boards/brd_1/changes", "relay-app", undefined],
    ["PUT", "/v1/session-boards/brd_1/mandate", "relay-app", { mandate: "Only the server", reason: "Mobile moved" }],
  ]);
  for (const line of [
    'case "vote": return { changeId: String(input?.changeId || "").slice(0, 100), vote: input?.vote === "no" ? "no" : "yes", ...withReason(input) };',
    'case "withdraw": return { changeId: String(input?.changeId || "").slice(0, 100) };',
    'case "changes": return {};',
  ]) assert.ok(main.includes(line), line);
});

test("main proxies the six calls behind the sessionBoards row, with the server's error code", () => {
  assert.match(main, /const sessionBoardCall = async \(fn\) => \{\s*if \(currentProductFeatures\(\)\.sessionBoards !== true\)/);
  assert.match(main, /code = error && error\.body && typeof error\.body\.error === "string" \? error\.body\.error : ""/);
  for (const [channel, method] of [
    ["relay:sessionsOverview", "sessionOverview"], ["relay:sessionsBoard", "sessionBoard"], ["relay:sessionsBoardUpdate", "updateSessionBoard"],
    ["relay:sessionsIntentOverride", "overrideSessionIntent"], ["relay:sessionsMemberUpdate", "updateSessionMember"], ["relay:sessionsPersonNote", "personSessionNote"],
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
    'sessionsBoardCreate: (input = {}) => ipcRenderer.invoke("relay:sessionsBoardCreate", input || {})',
    'sessionsBoardInvites: () => ipcRenderer.invoke("relay:sessionsBoardInvites")',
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
  const session = { memberId: evil, label: evil, provider: evil, placement: evil, state: evil, branch: evil, worktree: evil, overviewLine: evil, pendingQuestion: evil,
    lastActivityAt: evil, reasons: [evil], boardId: evil, boardName: evil, dirtyFiles: [evil], aiSessionId: evil,
    intents: [{ intentId: evil, goal: evil, paths: [evil], interfaces: [evil], blockedOn: evil, state: "active", updatedAt: evil }],
    overlaps: [{ memberId: evil, label: evil, state: evil, claim: evil, goals: [evil], claimedPaths: [evil], editingNow: [evil], sharedInterfaces: [evil] }] };
  const note = { noteId: evil, from: evil, to: evil, authority: evil, delivery: "urgent", forHuman: evil, message: evil, paths: [evil], state: evil, response: "agree",
    responseText: evil, flags: ["directive_not_in_forHuman"], receipt: { accepted: true, targetState: evil, wake: evil, escalated: true }, createdAt: evil };
  const post = { postId: evil, boardId: evil, by: evil, memberId: evil, threadId: evil, nature: evil, stateChange: evil, overviewLine: evil, title: evil, forHuman: evil, forAgent: evil, proof: { commit: evil, pr: evil, url: evil }, createdAt: evil };
  const overview = { dayStart: evil, now: { needsMe: [session], alerts: [note], working: [session], done: [session] },
    today: [{ endeavour: evil, boards: [{ boardId: evil, name: evil, achieved: [post], said: [post], latestLines: [{ memberId: evil, by: evil, overviewLine: evil, postId: evil, state: evil }] }] }],
    boards: [{ boardId: evil, name: evil, key: evil, endeavour: evil, live: 1, sessions: 1 }], trail: [note],
    unboarded: [{ aiSessionId: evil, provider: evil, placement: evil, title: evil, projectName: evil, repo: evil, branch: evil, state: evil, lastActiveAt: evil }] };
  const people = [{ relayUserId: evil, name: evil, state: "active", you: false, termsPending: true }, { relayUserId: evil, name: evil, state: "invited", invitedBy: evil }];
  const sources = [{ key: evil, kind: "repo", name: evil }, { key: evil, kind: "folder", name: evil }];
  const invite = { boardId: evil, name: evil, kind: "repo", mandate: evil, sources, people, invitedBy: evil, invitedAt: evil, mergesWith: [{ boardId: evil, name: evil }] };
  const detail = { board: { boardId: evil, name: evil, key: evil, kind: "repo", endeavour: evil, sources, mandate: evil, yourNote: evil, termsVersion: evil,
    termsPending: true, termsChangedBy: evil, termsChangedAt: evil, shared: true, shareable: true, people }, sessions: [session, { ...session, state: "ended", endedReason: evil }],
    threads: [{ threadId: evil, title: evil, summary: evil, status: evil, by: evil, updatedAt: evil }], posts: [post, { ...post, postId: "loose", threadId: undefined }],
    recentlyClosedIntents: [{ intentId: evil, goal: evil, paths: [evil], interfaces: [evil], state: "closed", closeReason: evil, by: evil, updatedAt: evil }], notes: [note] };
  const ctx = { now: Date.now(), replying: { memberId: evil, draft: evil }, wake: { [evil]: evil }, errors: { [`member:${evil}`]: evil }, staleError: evil, pending: new Set(), openDetails: new Set() };
  const markup = [
    view.headerHtml(), view.railHtml(overview, evil), view.railHtml({ boards: [...overview.boards, ...overview.boards] }, evil, { mode: "chips" }),
    view.boardHtml(detail, ctx), view.boardHtml(detail, { ...ctx, editingBoard: true }), view.boardHtml({ ...detail, threads: [], posts: [{ ...post, threadId: evil }] }, ctx),
    view.boardHtml(detail, { ...ctx, session: evil }), view.boardHtml(detail, { ...ctx, session: "nobody" }), view.messageHtml(evil),
    view.boardHtml(detail, { ...ctx, showAll: true, editing: "mandate", inviting: true, drafts: { mandate: evil, invite: evil }, notices: { invite: evil }, armed: `leave:${evil}` }),
    view.boardHtml(detail, { ...ctx, editing: "note", drafts: { note: evil } }),
    view.invitesHtml([invite, { ...invite, mergesWith: [] }], ctx), view.newBoardHtml({ ...ctx, createDraft: { name: evil, mandate: evil }, errors: { create: evil } }),
  ].join("\n");
  assert.doesNotMatch(markup, /<img/);
  assert.ok(markup.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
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
});

test("people see significant posts by default; agents get every post", () => {
  for (const post of [{ nature: "decision" }, { nature: "finding" }, { nature: "question" }, { nature: "event" }, { nature: "plan", stateChange: "done" }, { nature: "plan", stateChange: "blocked" }]) {
    assert.equal(view.isSignificant(post), true, JSON.stringify(post));
  }
  for (const post of [{ nature: "plan" }, { nature: "opinion" }, { nature: "plan", stateChange: "started" }, { nature: "plan", stateChange: "milestone" }]) {
    assert.equal(view.isSignificant(post), false, JSON.stringify(post));
  }
  const detail = { threads: [], posts: [
    { postId: "a", seq: 3, threadId: "t", nature: "finding", title: "found", createdAt: "2026-12-07T10:00:00Z" },
    { postId: "b", seq: 2, threadId: "t", nature: "plan", stateChange: "started", title: "start", createdAt: "2026-12-07T09:00:00Z" },
    { postId: "c", seq: 1, nature: "opinion", title: "loose", createdAt: "2026-12-07T08:00:00Z" },
  ] };
  const significant = view.boardFeed(detail, { significantOnly: true });
  assert.deepEqual(significant.map((item) => item.key), ["thread:t"]);
  assert.deepEqual(significant[0].shown.map((post) => post.postId), ["a"]);
  assert.equal(significant[0].posts.length, 2, "the thread still counts every post");
  assert.deepEqual(view.boardFeed(detail).map((item) => item.key), ["thread:t", "post-card:c"]);
});

test("a board says what it covers, plainly", () => {
  const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert.equal(text(view.sourcesHtml({ kind: "repo", sources: [{ key: "repo:github.com/SendRelays/relay", kind: "repo", name: "relay" }], mandate: "" })), "Covers Repository SendRelays/relay");
  assert.equal(text(view.sourcesHtml({ kind: "mandate", sources: [], mandate: "Product thinking, at length." })), "Covers Anything that matches its mandate");
  assert.equal(text(view.sourcesHtml({ kind: "folder", key: "folder:scratch", name: "scratch" })), "Covers Folder scratch", "an older summary without sources still says what it covers");
});

test("observed facts and declared lines stay apart, and the empty state is two plain sentences", () => {
  const session = { memberId: "m", label: "S", provider: "codex", placement: "cloud", state: "working", branch: "main", overviewLine: "Doing the thing", lastActivityAt: "", intents: [] };
  const card = view.sessionDetailHtml({ board: { name: "relay" }, sessions: [session], posts: [] }, "m", { now: Date.now() });
  assert.match(card, /<p class="sx-observed" title="Observed by Relay"><span>⎇ main<\/span><\/p>/);
  assert.match(card, /<p class="sx-said">Doing the thing<\/p>/);
  assert.match(card, /Codex<span class="sx-sep">·<\/span>cloud/);
  const empty = view.emptyHtml().replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(empty, /Your sessions appear here when a Claude Code or Codex session using Relay checks in or posts to its board\. That happens on this computer through the Relay app, or in the cloud through the Relay connector\./);
});
