// Custom instructions and bios in the desktop app (docs/CUSTOM_INSTRUCTIONS.md;
// the approved canvas "Custom instructions and bios", 2026-12-21): a board's
// page, a person's page beside their chat, the editor and its last step, your
// profile, the list, Task cards and the small card. Real renderer in headless
// Chromium with in-memory IPC and the canvas's own sample words; never touches
// an installed app or account. Run with RELAY_PLAYWRIGHT_MODULE pointing at an
// installed Playwright module; RELAY_SHOTS=<folder> keeps a picture of each screen.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.RELAY_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless:true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? { executablePath:process.env.RELAY_CHROMIUM_EXECUTABLE } : {}) });
const errors = [];

function pageSetup({ executes = true, empty = false } = {}) {
  localStorage.setItem("relay.test", "1");
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const account = { paired:true, userId:"usr_self", name:"Shane Acton", email:"shane@example.com", hasSentRelay:true };
  const andrew = { kind:"person", userId:"usr_andrew", name:"Andrew McInnes" };
  const chess = { kind:"board", boardId:"brd_chess", name:"chess-system-pro" };
  const permission = { id:"aep_chess", name:"chess-system-pro", boardId:"brd_chess", boardName:"chess-system-pro", principals:[andrew], excludedUserIds:[],
    deviceId:"dev_laptop", deviceName:"Shane’s laptop", folders:[{ path:"/code/chess-system-pro", repo:"andrew-dagoat/chess-system-pro" }], provider:"claude", permissionMode:"bypassPermissions",
    instructions:"", holdHighRisk:true, risk:"low", hours:null, perDay:5, timeZone:"Africa/Johannesburg", startedToday:3, createdAt:ago(9000), counts:{ working:1, needsYou:0, runs30d:11, runsTotal:14 } };
  window.sets = empty ? [] : [
    { subject:chess, private:"Say which branch you’re on in every post, and keep posts free of jargon.", execution:"Open a pull request, never push to main. Run the tests before finishing.", autoExecute:permission },
    { subject:andrew, private:"Keep messages short and plain. Always say what to click to see a change.", execution:"If a Task is unclear, ask Andrew one question before starting." },
    { subject:{ kind:"everyone", name:"Everyone" }, private:"Write in plain English.", execution:"" },
  ];
  window.waiting = empty ? [] : [{ id:"wai_1", part:"execution", subject:{ kind:"person", userId:"usr_dylan", name:"Dylan" }, text:"Never deploy without asking me.", writtenBy:"claude", updatedAt:ago(20) }];
  const computer = { deviceId:"dev_laptop", name:"Shane’s laptop", platform:"win32", online:true, runTasks:true, offPending:false, apps:["claude", "codex"], taskPermissions:{ claude:"bypassPermissions", codex:"full" },
    folders:[{ path:"/code/chess-system-pro", repo:"andrew-dagoat/chess-system-pro", name:"chess-system-pro", trusted:true }, { path:"/code/relay", repo:"SendRelays/relay", name:"relay", trusted:true }] };
  const people = [{ userId:"usr_andrew", name:"Andrew McInnes", boards:[{ boardId:"brd_chess", name:"chess-system-pro" }], startsOn:empty ? [] : ["chess-system-pro"] }, { userId:"usr_david", name:"David", boards:[], startsOn:[] }, { userId:"usr_dylan", name:"Dylan", boards:[], startsOn:[] }, { userId:"usr_sven", name:"Sven", boards:[], startsOn:[] }];
  const boards = [{ boardId:"brd_chess", name:"chess-system-pro", kind:"repo", members:[{ userId:"usr_andrew", name:"Andrew McInnes" }] }, { boardId:"brd_relay", name:"relay", kind:"repo", members:[] }];
  const overview = () => ({ sets:structuredClone(window.sets), waiting:structuredClone(window.waiting), people, boards, ...(executes ? { autoExecute:{ paused:window.paused === true, people:0, boards:window.sets.some((set) => set.autoExecute && !set.autoExecute.pausedAt) ? 1 : 0 } } : {}) });
  const same = (a, b) => a.kind === b.kind && a.userId === b.userId && a.boardId === b.boardId;
  const run = { id:"aer_1", relayId:"task-1", taskTitle:"Fix the clock showing 0:00 after a rematch", senderUserId:"usr_andrew", senderName:"Andrew McInnes", permissionId:"aep_chess", permissionName:"chess-system-pro", boardId:"brd_chess", boardName:"chess-system-pro",
    deviceId:"dev_laptop", deviceName:"Shane’s laptop", trigger:"auto", provider:"claude", permissionMode:"bypassPermissions", folder:"/code/chess-system-pro", state:"running", steps:[], activity:"", nativeSessionId:"sess_1", startedAt:ago(4), createdAt:ago(4), updatedAt:ago(1),
    usage:{ activeMs:0, inputTokens:0, outputTokens:0, cacheReadTokens:0, cacheWriteTokens:0, costUsd:0 } };
  const from = (subject, state, extra = {}) => ({ state, subject:{ kind:subject.kind, id:subject.userId || subject.boardId, name:subject.name }, from:"Andrew McInnes", risk:{ level:"low", limit:"low", ok:true }, today:{ count:3, perDay:5, ok:true }, ...extra });
  const review = (level) => ({ level, summary:"Changes the app.", method:"agent", checkedBy:"Claude Code", checkedAt:ago(5), risks:[] });
  const task = (id, threadId, senderName, title, forHuman, extra = {}) => ({ id, threadId, direction:"inbound", state:"read", kind:"task", relayNotificationKind:"task", title, forHuman, forAgent:"", senderName, senderEmail:`${senderName.split(" ")[0].toLowerCase()}@example.com`, senderUserId:`usr_${senderName.split(" ")[0].toLowerCase()}`, createdAt:ago(5), attachments:[], ...extra });
  window.fx = { run, from, review, task, permission, andrew, chess };
  const everyone = [{ relayUserId:"usr_self", name:"Shane Acton", state:"active", you:true }, { relayUserId:"usr_andrew", name:"Andrew McInnes", state:"active", you:false }];
  const mandate = empty ? "" : "Andrew’s chess app: openings, endgames and player profiles.";
  const summary = (id, name, extra = {}) => ({ boardId:id, name, key:`repo:github.com/x/${name}`, kind:"repo", live:0, sessions:0, updatedAt:ago(600), openChanges:[], ...extra });
  const chessBoard = summary("brd_chess", "chess-system-pro", { shared:true, mandate, people:everyone, updatedAt:ago(60) });
  const sessions = { generatedAt:ago(0), dayStart:ago(600), now:{ needsMe:[], alerts:[], working:[], done:[] }, today:[], trail:[], unboarded:[], boards:[summary("brd_agentos", "agentos"), chessBoard, summary("brd_dustup", "dustup"), summary("brd_relay", "relay")] };
  const page = { board:{ ...chessBoard, createdAt:ago(9000), sources:[{ key:"repo:github.com/andrew-dagoat/chess-system-pro", kind:"repo", name:"chess-system-pro" }], termsVersion:3, shareable:true }, sessions:[], recentlyClosedIntents:[], notes:[],
    threads:[{ threadId:"th_1", title:"Andrew’s header-by-header improvements to the chess app", summary:"Subheaders, sounds, bot and database pushed.", status:"resolved", by:"chess-system-pro-6a", updatedAt:ago(4320) }],
    posts:[{ postId:"p1", seq:1, boardId:"brd_chess", origin:"agent", by:"chess-system-pro-6a", memberId:"m1", nature:"event", importance:"update", stateChange:"done", threadId:"th_1", title:"Improvements pushed", forHuman:"Subheaders, sounds, bot and database pushed.", forAgent:"", proof:{ commit:"abc1234" }, createdAt:ago(4320) }] };
  window.calls = []; window.events = {}; window.fail = "";
  const instructions = async (method, ...args) => {
    window.calls.push([method, ...args]);
    if (window.fail === method) return { ok:false, error:"Relay didn’t answer." };
    if (method === "instructionSets") return { ok:true, result:overview() };
    if (method === "aboutPerson") {
      const who = people.find((person) => person.userId === args[0]);
      const subject = { kind:"person", userId:who.userId, name:who.name };
      return { ok:true, result:{ person:{ userId:who.userId, name:who.name, bio:who.userId === "usr_andrew" && !empty ? "I’m building a chess app with AI. I’m not a developer, so tell me what changed and what I should try." : "" }, boards:who.boards, set:structuredClone(window.sets.find((set) => same(set.subject, subject))) || { subject, private:"", execution:"" }, startsOn:who.startsOn, autoExecute:executes } };
    }
    if (method === "ownProfile") return { ok:true, result:{ name:account.name, bio:window.bio ?? "I run Relay and build games. Tell me the outcome first, in plain English, and what you need from me.", seenBy:{ name:"Andrew McInnes", board:"chess-system-pro" } } };
    if (method === "saveBio") { window.bio = args[0]; return { ok:true, result:{ bio:args[0] } }; }
    if (method === "saveInstructionSet") {
      const input = args[0];
      let set = window.sets.find((entry) => same(entry.subject, input.subject));
      if (!set) window.sets.push(set = { subject:{ ...input.subject, name:[...people, ...boards].find((entry) => (entry.userId || entry.boardId) === (input.subject.userId || input.subject.boardId))?.name || "Everyone" }, private:"", execution:"" });
      if (input.private !== undefined) set.private = input.private;
      if (input.execution !== undefined) set.execution = input.execution;
      if (input.autoExecute === null) delete set.autoExecute;
      else if (input.autoExecute) set.autoExecute = { ...permission, ...input.autoExecute, principals:(input.autoExecute.from || [input.subject.userId]).map((userId) => ({ kind:"person", userId, name:people.find((person) => person.userId === userId)?.name })), startedToday:0, counts:{ working:0, needsYou:0, runs30d:0, runsTotal:0 } };
      if (input.paused !== undefined && set.autoExecute) set.autoExecute.pausedAt = input.paused ? ago(0) : undefined;
      window.waiting = window.waiting.filter((entry) => !(input.takes || []).includes(entry.id));
      return { ok:true, result:{ set } };
    }
    if (method === "turnOnInstructions") { const wrote = window.waiting.find((entry) => entry.id === args[0]); window.waiting = window.waiting.filter((entry) => entry !== wrote); window.sets.push({ subject:wrote.subject, private:"", execution:wrote.text }); return { ok:true, result:{} }; }
    if (method === "taskInstructions") return { ok:true, result:{ instructions:[], choices:[andrew], follows:window.follows || [], skipped:window.skipped === true } };
    if (method === "skipTaskInstructions") { window.skipped = args[1].skipped; return { ok:true, result:{ instructions:[], choices:[andrew], follows:window.follows || [], skipped:window.skipped } }; }
    return { ok:false, error:"unknown" };
  };
  const contacts = people.map((person) => ({ contactId:`c_${person.userId}`, id:`c_${person.userId}`, relayUserId:person.userId, name:person.name, email:`${person.name.split(" ")[0].toLowerCase()}@example.com` }));
  const api = {
    isTestOverlay:true, refresh:async () => window.fixturePayload, refreshSent:async () => ({ items:window.fixturePayload.sent }), contacts:async () => contacts, groups:async () => ({ ok:true, result:[] }), rendererReady:() => { window.ready = true; }, agentSurfaces:async () => ({}),
    accountInfo:async () => ({ ...account, version:"0.1.700" }), autoExecutePickFolder:async () => ({ ok:true, path:"/code/other" }), setAccountName:async (name) => { window.calls.push(["setAccountName", name]); return { ok:true, name }; },
    autoExecute:async (method, ...args) => {
      window.calls.push([method, ...args]);
      if (method === "autoExecuteOverview") return { ok:true, result:{ paused:window.paused === true, permissions:window.sets.map((set) => set.autoExecute).filter(Boolean), runs:empty ? [] : [run], computers:[computer] } };
      if (method === "autoExecuteForm") return { ok:true, result:{ people:people.map((person) => ({ userId:person.userId, name:person.name })), boards:boards.map((board) => ({ ...board, repos:board.boardId === "brd_chess" ? ["andrew-dagoat/chess-system-pro"] : ["SendRelays/relay"], people:board.members })), computers:[computer], sender:null } };
      if (method === "autoExecutePauseAll") { window.paused = args[0]; return { ok:true, result:{} }; }
      return { ok:true, result:{} };
    },
    taskInstructions:instructions, canonicalChat:async () => ({ ok:false }),
    openChatWith:async (email, name) => ({ ok:true, recipient:{ email }, chat:{ chatId:"chat_new", kind:"direct", title:name, participants:[{ id:"self", name:account.name, self:true }, { id:"them", name, self:false, email }], items:[], unreadCount:0, messageCount:0, updatedAt:ago(1) } }),
    sessionsOverview:async () => ({ ok:true, result:structuredClone(sessions) }), sessionsBoard:async (id) => id === "brd_chess" ? { ok:true, result:structuredClone(page) } : { ok:false, error:"Board not found" }, sessionsLocalRepos:async () => ({ ok:true, result:[] }),
    taskRunPlan:async () => ({ ok:true, providers:[{ provider:"claude" }, { provider:"codex" }], folder:{ cwd:"/code/chess-system-pro", name:"chess-system-pro" }, options:[{ provider:"claude", cwd:"/code/chess-system-pro" }] }),
  };
  window.relay = new Proxy(api, { get:(t, k) => k in t ? t[k] : String(k).startsWith("on") ? (cb) => { window.events[k] = cb; return () => {}; } : async (...args) => { window.calls.push([String(k), ...args]); return { ok:true }; } });
  window.basePayload = (extra = {}) => ({ account, ui:{ soundsMuted:true, canDismiss:true, onboardingRequired:false, completedOnboardingVersion:1, theme:"dark" }, features:{ requests:true, taskExecution:executes, sessionBoards:true, fullAppExpand:true, replyThreads:true },
    contacts, contactsKnown:true, sent:[], requests:[], chats:[], groups:[], nativeExecutionEnabled:true, autoExecuteDeviceId:"dev_laptop", relays:[], ...extra });
  window.fixturePayload = window.basePayload({ relays:[task("task-1", "t-andrew", "Andrew McInnes", "Fix the clock showing 0:00 after a rematch", "The clock stays at zero when we play again. It should reset to the time we picked.", { taskReview:review("low"), autoStart:from(chess, "started") })] });
}

async function openPage(options = {}, viewport = { width:1440, height:880 }) {
  const page = await browser.newPage({ viewport, screen:viewport, reducedMotion:"reduce" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => { errors.push(error.stack || error.message); });
  await page.addInitScript(pageSetup, options);
  await page.goto(new URL("../overlay/inbox.html", import.meta.url).href);
  await page.waitForFunction(() => window.ready);
  if (viewport.width > 700) {
    await page.waitForFunction(() => !!window.events.onOpenFull);
    await page.evaluate(() => window.events.onOpenFull());
    await page.locator("#wideToggle").click();
    await page.waitForFunction(() => document.getElementById("card").classList.contains("wide"));
  }
  return page;
}
const calls = (page, method) => page.evaluate((name) => window.calls.filter((call) => call[0] === name).map((call) => call.slice(1)), method);
const settle = (page) => page.waitForTimeout(300);
const shot = async (page, name) => {
  if (!process.env.RELAY_SHOTS) return;
  // A tall small card, so one picture holds the whole screen.
  const small = page.viewportSize().width < 700;
  const tall = small ? await page.addStyleTag({ content:"#card, .card { height:900px !important; max-height:none !important; }" }) : null;
  if (small) await page.setViewportSize({ width:344, height:900 });
  await settle(page);
  await page.screenshot({ path:`${process.env.RELAY_SHOTS}/${name}.png` });
  await tall?.evaluate((style) => style.remove());
};
const board = async (page) => { await page.locator('.tab[data-view="sessions"]').click(); await page.locator('[data-sx-board="brd_chess"], [data-sx-open="brd_chess"]').first().click(); await page.locator(".cu-card").waitFor(); await settle(page); };

const sections = [
  async () => { // 1, 3, 5: a board's page, the editor, and the step before Auto-execute starts.
    const page = await openPage();
    await board(page);
    await shot(page, "Main");
    const card = page.locator(".cu-card");
    assert.match(await card.innerText(), /Description\s+Andrew sees it[\s\S]*Custom instructions\s+only you and your agents see them[\s\S]*Private instructions[\s\S]*Execution instructions[\s\S]*Auto-execute is on for low-risk Tasks from Andrew, up to 5 a day/i);
    assert.match(await page.locator(".ag-working").innerText(), /Fix the clock showing 0:00 after a rematch\s+Started by itself · Andrew’s Task · 4m/);
    await page.click('[data-cu-pause="board:brd_chess"]');
    await settle(page);
    assert.deepEqual((await calls(page, "saveInstructionSet")).at(-1), [{ subject:{ kind:"board", boardId:"brd_chess" }, paused:true }]);
    assert.match(await card.innerText(), /Auto-execute is paused/);
    await shot(page, "MainPaused");
    await page.click('[data-cu-pause="board:brd_chess"]');
    await settle(page);
    await page.click('[data-cu-edit="board:brd_chess"]');
    await page.locator("[data-cu-auto]").waitFor();
    await shot(page, "Editor");
    await page.fill("#cu-private", "Say which branch you’re on.");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#customLayer").isVisible(), true, "Escape never throws away what was typed");
    await page.click('[data-cu-risk="medium"]');
    assert.equal(await page.inputValue("#cu-private"), "Say which branch you’re on.", "a choice keeps the words");
    await page.click('[data-cu-hours="between"]');
    await page.click('[data-cu-per-day="1"]');
    await page.click('[data-cu-chat="on"]');
    await shot(page, "EditorChanged");
    await page.click("[data-cu-next]");
    await page.locator("[data-cu-accept]").waitFor();
    assert.match(await page.locator("#customLayer").innerText(), /Chat\.\s+Andrew McInnes can also type to your agent/);
    await shot(page, "Allow");
    await page.click("[data-cu-accept]");
    await page.locator("#customLayer").waitFor({ state:"hidden" });
    const saved = (await calls(page, "saveInstructionSet")).at(-1)[0];
    assert.equal(saved.private, "Say which branch you’re on.");
    assert.deepEqual(saved.autoExecute.chat, { enabled:true, about:"Chess system pro" });
    assert.deepEqual({ from:saved.autoExecute.from, risk:saved.autoExecute.risk, perDay:saved.autoExecute.perDay, hours:saved.autoExecute.hours, folders:saved.autoExecute.folders, paused:saved.paused },
      { from:["usr_andrew"], risk:"medium", perDay:6, hours:{ from:"08:00", to:"18:00" }, folders:[{ path:"/code/chess-system-pro", repo:"andrew-dagoat/chess-system-pro" }], paused:false });
    // Off removes it; a save that fails keeps the editor open with the words.
    await page.click('[data-cu-edit="board:brd_chess"]');
    await page.locator("[data-cu-auto]").waitFor();
    await page.click("[data-cu-auto]");
    await shot(page, "EditorOff");
    await page.evaluate(() => { window.fail = "saveInstructionSet"; });
    await page.click("[data-cu-save]");
    await settle(page);
    assert.match(await page.locator("#customLayer").innerText(), /Relay didn’t answer/);
    await page.evaluate(() => { window.fail = ""; });
    await page.click("[data-cu-save]");
    await page.locator("#customLayer").waitFor({ state:"hidden" });
    assert.equal((await calls(page, "saveInstructionSet")).at(-1)[0].autoExecute, null);
    // Never opened on empty fields when what is saved can't be read.
    await page.evaluate(() => { window.fail = "instructionSets"; });
    await page.click('[data-cu-edit="board:brd_chess"]');
    await settle(page);
    assert.equal(await page.locator("#cu-private").count(), 0);
    await shot(page, "EditorFailed");
    await page.close();
  },
  async () => { // 2, 4: a person's page beside their chat.
    const page = await openPage();
    await page.locator('.tab[data-view="contacts"]').click();
    await settle(page);
    await page.locator('[data-contact]').filter({ hasText:"Andrew McInnes" }).click();
    await page.locator("#cuAbout .cu-card").waitFor();
    await shot(page, "Person");
    assert.match(await page.locator("#cuAbout").innerText(), /About Andrew\s+Bio\s+written by Andrew[\s\S]*Auto-execute is off\s+Andrew’s Tasks wait until you press Execute, except on chess-system-pro, where it’s on\.[\s\S]*Boards you share\s+chess-system-pro/i);
    await page.click('#cuAbout [data-cu-edit="person:usr_andrew"]');
    await page.locator("[data-cu-auto]").waitFor();
    await shot(page, "EditorPerson");
    await page.click("[data-cu-close]");
    await page.click("#thAboutToggle");
    assert.equal(await page.locator("#cuAbout").isVisible(), false);
    assert.equal(await page.locator("#thAboutToggle").innerText(), "Show details");
    await shot(page, "PersonHidden");
    await page.close();
  },
  async () => { // 6, 8: your profile, and the list.
    const page = await openPage();
    await page.evaluate(() => window.events.onOpenSettings?.());
    if (!(await page.locator("[data-ae-open-settings]").isVisible())) await page.locator('.tab[data-view="settings"]').click();
    await page.click("[data-ae-open-settings]");
    await shot(page, "SettingsPage");
    await page.click('[data-cu-page="custom"]');
    await page.locator('[data-cu-turn-on]').waitFor();
    await shot(page, "List");
    await page.click("[data-cu-new]");
    await shot(page, "ListNew");
    await page.click("[data-cu-new]");
    await page.click("[data-cu-turn-on]");
    await settle(page);
    assert.equal(await page.locator("[data-cu-turn-on]").count(), 0);
    await page.click("[data-cu-pause-all]");
    await settle(page);
    assert.deepEqual(await calls(page, "autoExecutePauseAll"), [[true]]);
    await page.click("[data-cu-back-settings]");
    await page.click('[data-cu-page="profile"]');
    await page.locator("#cu-bio").waitFor();
    await shot(page, "Bio");
    await page.fill("#cu-bio", "I run Relay.");
    assert.match(await page.locator("#cuSeen").innerText(), /I run Relay\./, "what others see follows the typing");
    await page.click("[data-cu-save-profile]");
    await settle(page);
    assert.deepEqual(await calls(page, "saveBio"), [["I run Relay."]]);
    assert.equal((await calls(page, "setAccountName")).length, 0);
    await page.close();
  },
  async () => { // 9: nothing written yet.
    const page = await openPage({ empty:true });
    await board(page);
    assert.match(await page.locator(".cu-card").innerText(), /\+ Write a description for chess-system-pro[\s\S]*Tell your agents how to work on chess-system-pro, and whether its Tasks may start by themselves\.[\s\S]*\+ Write custom instructions/);
    await shot(page, "Empty");
    await page.locator('.tab[data-view="contacts"]').click();
    await settle(page);
    await page.locator('[data-contact]').filter({ hasText:"Dylan" }).click();
    await page.locator("#cuAbout .cu-card").waitFor();
    await shot(page, "EmptyPerson");
    assert.match(await page.locator("#cuAbout").innerText(), /Dylan hasn’t written one yet\.[\s\S]*Tell your agents how to work with Dylan/);
    await page.close();
  },
  // 7: a Task that started, one that waits, one where Auto-execute is off.
  ...[
    ["TaskStarted", () => { window.follows = [fx.andrew, fx.chess]; return fx.task("task-1", "t-andrew", "Andrew McInnes", "Fix the clock showing 0:00 after a rematch", "The clock stays at zero when we play again. It should reset to the time we picked.", { taskReview:fx.review("low"), taskStartedAt:fx.run.startedAt, taskState:"started", autoExecute:{ run:fx.run }, autoStart:fx.from(fx.chess, "started") }); }, /Started by itself · 4 min[\s\S]*From Andrew[\s\S]*Risk low[\s\S]*Today 3 of 5[\s\S]*Following your custom instructions for\s+Andrew and chess-system-pro/],
    ["TaskWaiting", () => { window.follows = [fx.andrew, fx.chess]; return fx.task("task-2", "t-andrew", "Andrew McInnes", "Move the saved games to a new database", "Copy everyone’s games across and switch the app over tonight.", { taskReview:fx.review("medium"), autoStart:fx.from(fx.chess, "waiting", { risk:{ level:"medium", limit:"low", ok:false } }) }); }, /Waiting for you: medium risk[\s\S]*Risk medium\. You start only low-risk Tasks\.[\s\S]*Will follow your custom instructions for\s+Andrew and chess-system-pro · Not this time/],
    ["TaskOff", () => { const sven = { kind:"person", userId:"usr_sven", name:"Sven" }; window.follows = [sven]; return fx.task("task-3", "t-sven", "Sven", "Shorten the welcome email", "Cut it to three lines and keep the download link.", { taskReview:fx.review("low"), autoStart:{ state:"off", subject:{ kind:"person", id:"usr_sven", name:"Sven" }, from:"Sven" } }); }, /Waiting for you[\s\S]*Auto-execute is off for Sven, so this starts when you press Execute\. Your instructions still apply\.[\s\S]*Sven · Not this time[\s\S]*Turn on Auto-execute/],
  ].map(([name, setup, expected]) => async () => {
    const page = await openPage({}, { width:344, height:640 });
    await page.evaluate((source) => { const task = (0, eval)(`(${source})`)(); onPayload(window.fixturePayload = basePayload({ relays:[task] })); openThreadDetail(task.threadId, task.senderName); }, setup.toString());
    await settle(page); await settle(page);
    await shot(page, name);
    assert.match(await page.locator("#thMessages, #threadsView").first().innerText(), expected, name);
    if (name === "TaskWaiting") {
      await page.click("[data-cu-skip]");
      await settle(page);
      assert.deepEqual(await calls(page, "skipTaskInstructions"), [["task-2", { skipped:true }]]);
      await shot(page, "TaskSkipped");
      await page.locator('[data-cu-from-task]').last().click();
      await page.locator("[data-cu-auto]").waitFor();
      await shot(page, "EditorSmall");
    }
    await page.close();
  }),
  async () => { // 14: the small card.
    const page = await openPage({}, { width:344, height:640 });
    await page.locator('.tab[data-view="sessions"]').click();
    await settle(page);
    await shot(page, "SmallAll");
    assert.match(await page.locator(".agc-row-title").innerText(), /Fix the clock/, "a run sits in Working now");
    assert.match(await page.locator(".cu-all.compact").innerText(), /Auto-execute is on for 1 board/);
    await page.click("[data-cu-pause-all]");
    await settle(page);
    assert.deepEqual(await calls(page, "autoExecutePauseAll"), [[true]]);
    assert.match(await page.locator(".cu-all.compact").innerText(), /paused everywhere\s+Resume all/);
    await page.click("[data-cu-pause-all]");
    await settle(page);
    await page.click("[data-cu-open-list]");
    await page.locator('.cu-page [data-cu-new]').waitFor();
    await page.locator('.tab[data-view="sessions"]').click();
    await settle(page);
    await page.evaluate(() => compactGo({ board:"brd_chess", screen:null }));
    await settle(page);
    await shot(page, "SmallBoard");
    await page.locator(".agc-about-row").click();
    await settle(page);
    await shot(page, "Compact");
    assert.match(await page.locator("#sessionsBody").innerText(), /‹ Agents\s+chess-system-pro[\s\S]*Synced with Andrew[\s\S]*Description\s+Andrew sees it[\s\S]*Low-risk Tasks from Andrew, up to 5 a day/i);
    await page.close();
  },
  async () => { // Light mode.
    const page = await openPage();
    await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    await board(page);
    await page.click('[data-cu-edit="board:brd_chess"]');
    await page.locator("[data-cu-auto]").waitFor();
    await shot(page, "LightEditor");
    await page.click("[data-cu-close]");
    await shot(page, "LightMain");
    await page.close();
  },
  async () => { // An account without Auto-execute has everything but it.
    const page = await openPage({ executes:false });
    await board(page);
    await shot(page, "MainOrdinary");
    assert.match(await page.locator(".cu-card").innerText(), /Private instructions[\s\S]*Execution instructions/);
    await page.click('[data-cu-edit="board:brd_chess"]');
    await page.locator("#cu-private").waitFor();
    assert.equal(await page.locator("[data-cu-auto]").count(), 0);
    assert.equal(await page.locator("[data-cu-next]").count(), 0, "one it had before leaves nothing to accept: just Save");
    await shot(page, "EditorOrdinary");
    await page.close();
  },
];

try {
  // Each has its own page and account, so they run side by side.
  const results = await Promise.allSettled(sections.map((section) => section()));
  const failed = results.filter((result) => result.status === "rejected").map((result) => String(result.reason.stack || result.reason).slice(0, 900));
  assert.deepEqual(failed, []);
  assert.deepEqual(errors, []);
  console.log("custom instructions in the pill: ok");
} finally {
  if (errors.length) console.error(errors.slice(0, 5).join("\n"));
  await browser.close();
}
