// Auto-execute in the pill (docs/AUTO_EXECUTE.md; the approved canvas
// "Auto-execute: the whole flow", 2026-12-14): an ordinary account sees none
// of it; a developer account gets the line on a received Task, the form and
// its Accept, the run block and its answers, the Settings page and its Run
// Tasks switch, the joined notice, and the Agents section. Real renderer in
// headless Chromium with in-memory IPC; never touches an installed app or
// account. Run with RELAY_PLAYWRIGHT_MODULE pointing at an installed
// Playwright module.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.RELAY_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless:true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? { executablePath:process.env.RELAY_CHROMIUM_EXECUTABLE } : {}) });
const errors = [];

function pageSetup(options = {}) {
  const at = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  window.at = at; window.ago = ago;
  const account = { paired:true, userId:"usr_self", name:"Shane Acton", email:"shane@example.com", hasSentRelay:true };
  const review = { level:"low", summary:"Changes app code in dana/plantpal and publishes a test build. Nothing outside the project.", method:"agent", checkedBy:"Claude Code", checkedAt:at(14, 14), risks:[{ title:"a" }, { title:"b" }] };
  const reminder = { id:"task-1", threadId:"t-dana", direction:"inbound", state:"delivered", kind:"task", relayNotificationKind:"task", title:"Add a watering reminder to PlantPal",
    forHuman:"Can you add a daily reminder that tells people when to water each plant? Use the watering schedule we already save for each plant, and try it on my test link before it goes live.",
    forAgent:"x", senderName:"Dana Reyes", senderEmail:"dana@example.com", senderUserId:"usr_dana", createdAt:at(14, 14), attachments:[], taskReview:review };
  const board = { boardId:"brd_plant", name:"plantpal", members:[{ userId:"usr_self", name:"Shane Acton", you:true }, { userId:"usr_dana", name:"Dana Reyes" }] };
  const permission = (extra = {}) => ({ id:"aep_plant", name:"plantpal", boardId:"brd_plant", boardName:"plantpal",
    principals:[{ kind:"person", userId:"usr_dana", name:"Dana Reyes" }, { kind:"board", boardId:"brd_plant", name:"plantpal", members:board.members }],
    excludedUserIds:[], deviceId:"dev_mac", deviceName:"Shane’s MacBook Pro", folders:[{ path:"/Users/shane/code/plantpal", repo:"dana/plantpal" }],
    provider:"claude", permissionMode:"bypassPermissions", instructions:"", holdHighRisk:true, createdAt:ago(9000), counts:{ working:0, needsYou:0, runs30d:11, runsTotal:14 }, ...extra });
  const usage = (extra = {}) => ({ activeMs:0, inputTokens:0, outputTokens:0, cacheReadTokens:0, cacheWriteTokens:0, costUsd:0, ...extra });
  const run = (extra = {}) => ({ id:"aer_1", relayId:"task-1", taskTitle:reminder.title, senderUserId:"usr_dana", senderName:"Dana Reyes", permissionId:"aep_plant", permissionName:"plantpal",
    boardId:"brd_plant", boardName:"plantpal", deviceId:"dev_mac", deviceName:"Shane’s MacBook Pro", trigger:"auto", provider:"claude", permissionMode:"bypassPermissions",
    folder:"/Users/shane/code/plantpal", state:"running", steps:[], activity:"", nativeSessionId:"sess_1", startedAt:at(14, 14), usage:usage(), createdAt:at(14, 14), updatedAt:at(14, 16), ...extra });
  const computer = { deviceId:"dev_mac", name:"Shane’s MacBook Pro", platform:"darwin", online:true, runTasks:true, offPending:false, apps:["claude", "codex"],
    folders:[{ path:"/Users/shane/code/plantpal", repo:"dana/plantpal", name:"plantpal", trusted:true }, { path:"/Users/shane/code/plantpal-supabase", repo:"dana/plantpal-supabase", name:"plantpal-supabase", trusted:false }, { path:"/Users/shane/code/relay", repo:"SendRelays/relay", name:"relay", trusted:true }],
    taskPermissions:{ claude:"bypassPermissions", codex:"full" } };
  window.fx = { account, review, reminder, board, permission, usage, run, computer };
  window.aeFixture = { overview:{ paused:false, permissions:[], runs:[], computers:[computer] }, form:null, usage:null };
  window.calls = [];
  window.events = {};
  const api = {
    isTestOverlay:true,
    refresh:async () => window.fixturePayload,
    contacts:async () => [], rendererReady:() => { window.ready = true; },
    accountInfo:async () => ({ ...account, version:"0.1.700" }),
    runTasksSet:async (on) => { window.calls.push(["runTasksSet", on]); return { ok:true, enabled:on }; },
    autoExecutePickFolder:async () => ({ ok:true, path:"/Users/shane/code/other" }),
    autoExecuteOpenSession:async (run) => { window.calls.push(["openSession", run.provider, run.nativeSessionId]); return { ok:true }; },
    autoExecute:async (method, ...args) => {
      window.calls.push([method, ...args]);
      if (method === "autoExecuteOverview") return { ok:true, result:structuredClone(window.aeFixture.overview) };
      if (method === "autoExecuteForm") return { ok:true, result:structuredClone(window.aeFixture.form) };
      if (method === "autoExecuteUsage") return { ok:true, result:structuredClone(window.aeFixture.usage) };
      return { ok:true, result:{} };
    },
    sessionsOverview:async () => ({ ok:true, result:structuredClone(window.sessionsFixture?.overview || { generatedAt:ago(0), dayStart:ago(600), now:{ needsMe:[], alerts:[], working:[], done:[] }, today:[], boards:[], trail:[], unboarded:[] }) }),
    sessionsBoard:async () => (window.sessionsFixture?.board ? { ok:true, result:structuredClone(window.sessionsFixture.board) } : { ok:false, error:"nope" }),
    taskRunPlan:async () => ({ ok:true, providers:[{ provider:"claude" }, { provider:"codex" }], folder:{ cwd:"/Users/shane/code/plantpal", name:"plantpal" }, options:[{ provider:"claude", cwd:"/Users/shane/code/plantpal" }] }),
  };
  window.relay = new Proxy(api, { get:(t, k) => k in t ? t[k] : String(k).startsWith("on") ? (cb) => { window.events[k] = cb; return () => {}; } : async (...args) => { window.calls.push([String(k), ...args]); return { ok:true }; } });
  window.basePayload = (extra = {}) => ({ account, ui:{ soundsMuted:true, canDismiss:true, onboardingRequired:false, completedOnboardingVersion:1, theme:"dark" },
    features:{ requests:true, taskExecution:options.taskExecution !== false, sessionBoards:true }, contacts:[{ id:"c_dana", name:"Dana Reyes", email:"dana@example.com" }], sent:[], outbox:[], agentApps:["claude", "codex"],
    nativeExecutionEnabled:true, autoExecuteDeviceId:"dev_mac", relays:[], ...extra });
  window.fixturePayload = window.basePayload();
}


async function openPage(options = {}, height = 760) {
  const page = await browser.newPage({ viewport:{ width:344, height }, screen:{ width:344, height }, reducedMotion:"reduce" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(pageSetup, options);
  await page.goto(new URL("../overlay/inbox.html", import.meta.url).href);
  await page.waitForFunction(() => window.ready);
  return page;
}
const calls = (page, method) => page.evaluate((name) => window.calls.filter((call) => call[0] === name).map((call) => call.slice(1)), method);
const settle = (page) => page.waitForTimeout(250);

try {
  // An ordinary account: no run block, no calls, and a Settings row for its profile and custom instructions.
  {
    const page = await openPage({ taskExecution:false });
    await page.evaluate(() => { const f = window.fixturePayload = basePayload({ relays:[{ ...fx.reminder, autoExecute:fx.run() }] }); onPayload(f); openThreadDetail("t-dana", "Dana Reyes"); });
    await settle(page);
    assert.equal(await page.locator(".ae-run").count(), 0, "an ordinary account sees no Auto-execute on a Task");
    await page.evaluate(() => { activeView = "settings"; commitNavigation(); });
    await settle(page);
    const row = page.locator("[data-ae-open-settings]");
    assert.match(await row.innerText(), /Your profile, Custom instructions/);
    assert.doesNotMatch(await row.innerText(), /Auto-execute|Run Tasks/, "the row names nothing this account doesn't have");
    await row.click();
    await page.locator(".ae-page").waitFor();
    assert.doesNotMatch(await page.locator(".ae-page").innerText(), /Auto-execute|Run Tasks on this computer/, "nor does its page");
    assert.deepEqual(await calls(page, "autoExecuteOverview"), [], "an ordinary account never asks for the overview");
    await page.close();
  }

  // 4a–4e: the run block answers the run.
  {
    const page = await openPage();
    await page.evaluate(() => {
      aeFixture.overview.permissions = [fx.permission()];
      aeFixture.overview.runs = [fx.run({ state:"running", startedAt:ago(12) })];
      const f = window.fixturePayload = basePayload({ relays:[{ ...fx.reminder, autoExecute:aeFixture.overview.runs[0] }] }); onPayload(f); openThreadDetail("t-dana", "Dana Reyes");
    });
    await page.locator(".ae-run[data-ae-state=\"running\"]").waitFor();
    assert.match(await page.locator(".ae-run").innerText(), /Running automatically · 12 min/);
    await page.locator("[data-ae-answer=\"stop\"]").click();
    await settle(page);
    assert.deepEqual(await calls(page, "autoExecuteAnswer"), [["aer_1", { kind:"stop", from:"computer" }]]);
    await page.locator("[data-ae-session]").first().click();
    await settle(page);
    assert.deepEqual(await calls(page, "openSession"), [["claude", "sess_1"]], "Open session opens the run’s own session");

    await page.evaluate(() => {
      const held = fx.run({ state:"held_risk", hold:{ kind:"risk" }, heldSince:ago(2), updatedAt:new Date().toISOString() });
      aeFixture.overview.runs = [held];
      window.calls = [];
      const f = window.fixturePayload = basePayload({ relays:[{ ...fx.reminder, autoExecute:held }] }); onPayload(f); return aeLoad({ force:true });
    });
    await page.locator("[data-ae-run-instructions]").waitFor();
    await page.locator("[data-ae-run-instructions]").fill("Back up the table first.");
    await page.locator("[data-ae-answer=\"run_anyway\"]").click();
    await settle(page);
    assert.deepEqual(await calls(page, "autoExecuteAnswer"), [["aer_1", { kind:"run_anyway", instructions:"Back up the table first." }]], "Run anyway carries the instructions for this run");

    await page.evaluate(() => {
      const asking = fx.run({ state:"needs_you", heldSince:ago(3), updatedAt:new Date(Date.now() + 1000).toISOString(), hold:{ kind:"permission", title:"Claude Code asks to run a command", command:"npx supabase functions deploy", explanation:"", options:[{ optionId:"allow_once", name:"Allow once", kind:"allow_once" }, { optionId:"deny", name:"Deny", kind:"reject_once" }] } });
      aeFixture.overview.runs = [asking];
      window.calls = [];
      const f = window.fixturePayload = basePayload({ relays:[{ ...fx.reminder, autoExecute:asking }] }); onPayload(f); return aeLoad({ force:true });
    });
    await page.locator("[data-ae-answer=\"allow\"]").waitFor();
    await page.locator("[data-ae-answer=\"allow\"]").click();
    await settle(page);
    assert.deepEqual(await calls(page, "autoExecuteAnswer"), [["aer_1", { kind:"allow", optionId:"allow_once" }]]);
    await page.close();
  }

  // Updates on a Task: highlights, one open at a time, for its sender and for
  // the person whose agent works on it (2026-12-23).
  for (const mine of [true, false]) {
    const page = await openPage();
    await page.evaluate((sent) => {
      window.updates = [
        { at:at(16, 10), kind:"relay", text:"Started on Shane's computer" },
        { at:at(16, 15), kind:"agent", text:"The check now filters by source, time control, gambits and joke openings, and splits White from Black, flags the m…" },
        { at:at(16, 41), kind:"agent", highlight:"Repertoire check finished", text:"It splits White from Black and follows theoretical games to move 30." },
        { at:at(16, 56), kind:"agent", highlight:"Random endgames added", text:"A shuffle button deals a random seven-piece tablebase position in six flavours." },
      ];
      window.taskRow = { ...fx.reminder, taskState:"started", taskStartedAt:at(16, 10), taskTimeLeft:{ minutes:25, saidAt:ago(0), expectedAt:new Date(Date.now() + 25 * 60000).toISOString() },
        ...(sent ? { direction:"outbound", senderUserId:"usr_self", senderName:"Shane Acton", senderEmail:"shane@example.com", recipientUserId:"usr_dana", recipientName:"Dana Reyes", recipientEmail:"dana@example.com", recipient:{ name:"Dana Reyes", email:"dana@example.com" } } : {}) };
      window.show = () => { const row = { ...taskRow, taskUpdates:window.updates }; const f = window.fixturePayload = basePayload(sent ? { sent:[row] } : { relays:[row] }); onPayload(f); };
      show(); openThreadDetail("t-dana", "Dana Reyes");
    }, mine);
    const rows = page.locator("[data-ae-update]");
    await rows.first().waitFor();
    assert.equal(await rows.count(), 3, "a line short enough to read whole has nothing to open");
    const open = () => page.locator('[data-ae-update][aria-expanded="true"]').allInnerTexts();
    assert.deepEqual(await open(), [], "every update starts closed");
    assert.equal(await page.locator(".ae-update-text:visible").count(), 0);
    const right = await page.locator(".ae-updates").evaluate((el) => el.getBoundingClientRect().right);
    assert.ok(right <= 344, `a long line never widens the card past the window: ${right}`);
    if (process.env.RELAY_UPDATES_SCREENSHOT) await page.screenshot({ path:`${process.env.RELAY_UPDATES_SCREENSHOT}-${mine ? "sender" : "own"}-closed.png` });
    await rows.nth(1).click();
    assert.match((await open()).join(), /^Repertoire check finished/);
    assert.equal(await page.locator(".ae-update-text:visible").innerText(), "It splits White from Black and follows theoretical games to move 30.");
    if (process.env.RELAY_UPDATES_SCREENSHOT) await page.screenshot({ path:`${process.env.RELAY_UPDATES_SCREENSHOT}-${mine ? "sender" : "own"}-open.png` });
    await page.evaluate(() => { window.updates = [...window.updates, { at:at(16, 58), kind:"agent", highlight:"Tests pass", text:"All of them." }]; show(); });
    await page.getByText("Tests pass").waitFor();
    assert.match((await open()).join(), /^Repertoire check finished/, "a new update closes nothing");
    await rows.nth(2).click();
    assert.equal((await open()).length, 1, "one at a time");
    assert.match((await open()).join(), /^Random endgames added/);
    await rows.nth(2).click();
    assert.deepEqual(await open(), [], "pressed again, it closes");
    await page.close();
  }

  // 1e: Settings › Run Tasks on this computer.
  {
    const page = await openPage();
    await page.evaluate(() => { onPayload(basePayload()); activeView = "settings"; commitNavigation(); });
    await page.locator("[data-ae-open-settings]").click();
    await page.locator(".ae-page").waitFor();
    assert.match(await page.locator(".ae-page").innerText(), /Custom instructions/);
    await page.locator("[data-ae-run-tasks=\"off\"]").click();
    await settle(page);
    assert.deepEqual(await calls(page, "runTasksSet"), [[false]]);
    assert.equal(await page.locator("[data-ae-run-tasks=\"on\"]").count(), 1, "the switch reads off once it is off");
    await page.close();
  }

  // 7a: the joined notice stops covering the new member.
  {
    const page = await openPage();
    await page.evaluate(() => {
      aeFixture.overview.permissions = [fx.permission()];
      const n = { id:"note-2", threadId:"t-self", direction:"inbound", state:"delivered", kind:"message", relayNotificationKind:"plain_relay", title:"Leo Park joined plantpal, and is now covered", forHuman:"x", forAgent:"x",
        senderName:"Shane Acton", senderEmail:"shane@example.com", createdAt:ago(5), attachments:[],
        autoExecuteNotice:{ kind:"joined", permissionId:"aep_plant", userId:"usr_leo", userName:"Leo Park", boardName:"plantpal", invitedByName:"Dana Reyes", deviceName:"Shane’s MacBook Pro", provider:"claude", permissionMode:"bypassPermissions" } };
      const f = window.fixturePayload = basePayload({ relays:[n] }); onPayload(f); openThreadDetail("t-self", "Shane Acton");
    });
    await page.locator(".ae-notice.joined").waitFor();
    await page.locator("[data-ae-uncover]").click();
    await settle(page);
    assert.deepEqual(await calls(page, "autoExecuteUpdate"), [["aep_plant", { exclude:"usr_leo" }]]);
    await page.close();
  }

  assert.deepEqual(errors, [], "no page errors");
  console.log("auto-execute pill: ok");
} finally {
  await browser.close();
}
