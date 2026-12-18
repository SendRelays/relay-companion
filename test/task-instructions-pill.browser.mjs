// Instructions for Tasks in the pill (docs/TASK_INSTRUCTIONS.md; the approved
// canvas "Instructions for Tasks: the whole flow", 2026-12-18): the tick that
// keeps what was typed, the saved ones on a card and leaving one out, the list
// and its page in Settings, an agent's draft, the Auto-execute form, and an
// ordinary account's Settings. Real renderer in headless Chromium with
// in-memory IPC; never touches an installed app or account. Run with
// RELAY_PLAYWRIGHT_MODULE pointing at an installed Playwright module;
// RELAY_SHOTS=<folder> also keeps a picture of each screen.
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
    taskInstructions:async (method, ...args) => window.tiApi(method, ...args),
    sessionsOverview:async () => ({ ok:true, result:structuredClone(window.sessionsFixture?.overview || { generatedAt:ago(0), dayStart:ago(600), now:{ needsMe:[], alerts:[], working:[], done:[] }, today:[], boards:[], trail:[], unboarded:[] }) }),
    sessionsBoard:async () => (window.sessionsFixture?.board ? { ok:true, result:structuredClone(window.sessionsFixture.board) } : { ok:false, error:"nope" }),
    taskRunPlan:async () => ({ ok:true, providers:[{ provider:"claude" }, { provider:"codex" }], folder:{ cwd:"C:\\Users\\shane\\Documents\\relay", name:"relay" }, options:[{ provider:"claude", cwd:"C:\\Users\\shane\\Documents\\relay" }] }),
  };
  // The account's instructions, as the API keeps them.
  const subjects = { andrew:{ kind:"person", userId:"usr_andrew", name:"Andrew" }, relay:{ kind:"board", boardId:"brd_relay", name:"relay" } };
  window.ti = { saved:[], leftOut:new Set(), fail:"" };
  window.tiSaved = (who, text, extra = {}) => { const row = { id:`tin_${who}`, subject:subjects[who], text, on:true, updatedAt:ago(5), ...extra }; window.ti.saved.push(row); return row; };
  window.tiApi = async (method, ...args) => {
    window.calls.push([method, ...args]);
    const applied = () => ({ instructions:window.ti.saved.filter((row) => row.on).sort((a, b) => Number(b.subject.kind === "board") - Number(a.subject.kind === "board")).map((row) => ({ ...row, leftOut:window.ti.leftOut.has(row.id) })), choices:[subjects.andrew, subjects.relay] });
    if (window.ti.fail && method === window.ti.fail) return { ok:false, error:"Relay didn’t answer." };
    if (method === "taskInstructions") return { ok:true, result:applied() };
    if (method === "leaveOutTaskInstructions") { window.ti.leftOut[args[1].leftOut ? "add" : "delete"](args[1].instructionId); return { ok:true, result:applied() }; }
    if (method === "taskInstructionSubjects") return { ok:true, result:{ instructions:structuredClone(window.ti.saved), people:[{ userId:"usr_andrew", name:"Andrew" }, { userId:"usr_dana", name:"Dana Reyes" }], boards:[{ boardId:"brd_relay", name:"relay" }] } };
    if (method === "saveTaskInstructions") return { ok:true, result:{ instruction:window.tiSaved(args[0].subject.kind === "board" ? "relay" : "andrew", args[0].text) } };
    if (method === "updateTaskInstructions") { const row = window.ti.saved.find((entry) => entry.id === args[0]); Object.assign(row, args[1], { subject:row.subject }); return { ok:true, result:{ instruction:row } }; }
    if (method === "deleteTaskInstructions") { window.ti.saved = window.ti.saved.filter((entry) => entry.id !== args[0]); return { ok:true, result:{ ok:true } }; }
    return { ok:false, error:"unknown" };
  };
  window.relay = new Proxy(api, { get:(t, k) => k in t ? t[k] : String(k).startsWith("on") ? (cb) => { window.events[k] = cb; return () => {}; } : async (...args) => { window.calls.push([String(k), ...args]); return { ok:true }; } });
  window.basePayload = (extra = {}) => ({ account, ui:{ soundsMuted:true, canDismiss:true, onboardingRequired:false, completedOnboardingVersion:1, theme:"dark" },
    features:{ requests:true, taskExecution:options.taskExecution !== false, sessionBoards:true }, contacts:[{ id:"c_andrew", name:"Andrew", email:"andrew@example.com" }, { id:"c_dana", name:"Dana Reyes", email:"dana@example.com" }], sent:[], outbox:[], agentApps:["claude", "codex"],
    nativeExecutionEnabled:true, autoExecuteDeviceId:"dev_mac", relays:[], ...extra });
  window.fixturePayload = window.basePayload();
}

async function openPage(options = {}, height = 640) {
  const page = await browser.newPage({ viewport:{ width:344, height }, screen:{ width:344, height }, deviceScaleFactor:1.5, reducedMotion:"reduce" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => { errors.push(error.message); });
  await page.addInitScript(pageSetup, options);
  await page.goto(new URL("../overlay/inbox.html", import.meta.url).href);
  await page.waitForFunction(() => window.ready);
  return page;
}
const calls = (page, method) => page.evaluate((name) => window.calls.filter((call) => call[0] === name).map((call) => call.slice(1)), method);
const settle = (page) => page.waitForTimeout(250);
const shot = async (page, name) => {
  if (!process.env.RELAY_SHOTS) return;
  // A tall window, so one picture holds the whole screen.
  const tall = await page.addStyleTag({ content:"#card, .card { height:780px !important; max-height:none !important; }" });
  await page.setViewportSize({ width:344, height:780 });
  await settle(page);
  await page.screenshot({ path:`${process.env.RELAY_SHOTS}/${name}.png` });
  await tall.evaluate((style) => style.remove());
};
async function openTask(page, title, body, summary = "Changes code in relay. Nothing outside the project.") {
  await page.evaluate(([title, forHuman, summary]) => {
    const task = { ...fx.reminder, id:"task-a", threadId:"t-andrew", title, forHuman, senderName:"Andrew", senderEmail:"andrew@example.com", senderUserId:"usr_andrew", createdAt:at(16, 40), taskReview:{ ...fx.review, summary } };
    onPayload(window.fixturePayload = basePayload({ relays:[task] }));
    openThreadDetail("t-andrew", "Andrew");
  }, [title, body, summary]);
  await settle(page);
}
const BOX = "[data-tk-instructions]";

// 1a, 1b: typed once, kept for every Task from them.
{
  const page = await openPage();
  await openTask(page, "Fix the sign-in test that fails on main", "The sign-in test has been failing since this morning. Can you find out why and fix it?");
  assert.equal(await page.locator("[data-ti-keep]").isVisible(), false, "nothing to keep until something is typed");
  await page.fill(BOX, "Commit and push when it works, then complete the Task. Don’t ask me first.");
  assert.equal(await page.locator("[data-ti-keep]").isVisible(), true);
  assert.equal(await page.locator("[data-ti-tick]").getAttribute("aria-checked"), "false", "keeping it is the person's choice");
  await page.click("[data-ti-tick]");
  await settle(page);
  assert.match(await page.locator("[data-ti-keep]").innerText(), /Use every time for\s+Andrew\s+Saved on Execute\. Andrew never sees it\./);
  await shot(page, "Save");
  await page.click("[data-ti-who]");
  await page.click('[data-ti-choose="board:brd_relay"]');
  await page.click("[data-ti-who]");
  assert.match(await page.locator("[data-ti-keep]").innerText(), /anyone on relay[\s\S]*They never see it\.[\s\S]*People who join later too/);
  await shot(page, "SaveBoard");
  await page.click('[data-ti-choose="person:usr_andrew"]');
  // A save that fails starts nothing and keeps the words.
  await page.evaluate(() => { window.ti.fail = "saveTaskInstructions"; });
  await page.click("[data-task-run]");
  await settle(page);
  assert.equal((await calls(page, "taskExecute")).length, 0);
  assert.match(await page.inputValue(BOX), /^Commit and push/);
  assert.match(await page.locator("body").innerText(), /Couldn’t save your instructions, so nothing started/);
  await page.evaluate(() => { window.ti.fail = ""; });
  await page.click("[data-task-run]");
  await settle(page);
  assert.deepEqual((await calls(page, "saveTaskInstructions")).at(-1), [{ subject:{ kind:"person", userId:"usr_andrew" }, text:"Commit and push when it works, then complete the Task. Don’t ask me first." }]);
  assert.equal((await calls(page, "taskExecute"))[0][1].instructions, "", "saved, so not sent twice");
  await page.close();
}

// 1c, 1d: the saved ones on a card; one left out of this Task and put back.
{
  const page = await openPage({}, 780);
  await page.evaluate(() => { tiSaved("andrew", "Commit and push when it works, then complete the Task. Don’t ask me first."); });
  await openTask(page, "Show the board name in the Task email", "The email only says “New Task”. Can you put the board’s name in the subject too?");
  assert.match(await page.locator(".tk-prep").innerText(), /Always for Andrew[\s\S]*Not this time[\s\S]*Just for this Task/);
  assert.equal(await page.locator("[data-ti-keep]").count(), 0);
  await shot(page, "Applied");
  await page.evaluate(() => { tiSaved("relay", "Run the tests that touch the change before you push."); tiForget(); return tiLoadTask("task-a"); });
  await settle(page);
  await page.fill(BOX, "Open a pull request for this one.");
  await page.click('[data-ti-leave-out="tin_andrew"]');
  await settle(page);
  assert.match(await page.locator(".tk-prep").innerText(), /Always for anyone on relay[\s\S]*Always for Andrew\s+Left out of this Task only\.\s+Put back/);
  assert.equal(await page.inputValue(BOX), "Open a pull request for this one.", "a repaint keeps what was typed");
  await shot(page, "Both");
  await page.click('[data-ti-put-back="tin_andrew"]');
  await settle(page);
  assert.deepEqual((await calls(page, "leaveOutTaskInstructions")).map((call) => call[1].leftOut), [true, false]);
  // Edit opens its page and comes back to the Task.
  await page.click('[data-ti-edit="tin_andrew"]');
  await settle(page);
  assert.match(await page.inputValue("[data-ti-text]"), /^Commit and push/);
  await page.click(".ti-page .ae-back");
  await settle(page);
  assert.equal(await page.locator(".tk-prep").isVisible(), true, "back on the Task");
  await page.close();
}

// 2a, 2b, 2c: Settings, one text's page, and a draft an agent wrote.
{
  const page = await openPage({}, 504);
  await page.evaluate(() => { tiSaved("andrew", "Commit and push when it works, then complete the Task. Don’t ask me first."); tiSaved("relay", "Run the tests that touch the change before you push."); activeView = "settings"; commitNavigation(); });
  await settle(page);
  await page.click("[data-ae-open-settings]");
  await settle(page);
  assert.equal(await page.locator(".ti-row").count(), 2);
  await page.evaluate(() => { scrollEl.scrollTop = document.querySelector(".ti-sec").offsetTop - 130; });
  await shot(page, "List");
  await page.locator(".ti-row").first().click();
  await settle(page);
  await shot(page, "Edit");
  await page.fill("[data-ti-text]", "Push when it works.");
  assert.equal(await page.locator("[data-ti-count]").innerText(), "19 / 4,000");
  await page.click("[data-ti-save]");
  await settle(page);
  assert.deepEqual((await calls(page, "updateTaskInstructions"))[0], ["tin_andrew", { subject:{ kind:"person", userId:"usr_andrew" }, text:"Push when it works." }]);
  assert.match(await page.locator(".ti-row").first().innerText(), /Push when it works\./);
  // Delete asks once more.
  await page.locator(".ti-row").nth(1).click();
  await settle(page);
  await page.click("[data-ti-delete]");
  assert.equal((await calls(page, "deleteTaskInstructions")).length, 0);
  await page.click("[data-ti-delete]");
  await settle(page);
  assert.equal(await page.locator(".ti-row").count(), 1);
  // An agent's draft does nothing until the person turns it on.
  await page.evaluate(() => { tiSaved("relay", "Run the tests that touch the change before you push.", { on:false, writtenBy:"claude" }); return tiLoadList({ force:true }); });
  await settle(page);
  assert.match(await page.locator(".ti-draft").innerText(), /Claude Code wrote this for you\s+Anyone on relay[\s\S]*It does nothing until you turn it on\./);
  await page.evaluate(() => { scrollEl.scrollTop = document.querySelector(".ti-sec").offsetTop - 130; });
  await shot(page, "Agent");
  await page.click("[data-ti-turn-on]");
  await settle(page);
  assert.deepEqual((await calls(page, "updateTaskInstructions")).at(-1), ["tin_relay", { on:true }]);
  assert.equal(await page.locator(".ti-draft").count(), 0);
  // New: whose, what, Save.
  await page.click("[data-ti-new]");
  await settle(page);
  await page.click("[data-ti-save]");
  assert.match(await page.locator(".ti-page").innerText(), /Choose whose Tasks these are for\./);
  await page.evaluate(() => { if (!ti.choosing) { ti.choosing = true; renderSettings(); } });
  await shot(page, "New");
  await page.click('[data-ti-subject="person:usr_dana"]');
  await page.fill("[data-ti-text]", "Keep it short.");
  await page.click("[data-ti-save]");
  await settle(page);
  assert.deepEqual((await calls(page, "saveTaskInstructions")).at(-1), [{ subject:{ kind:"person", userId:"usr_dana" }, text:"Keep it short." }]);
  await page.close();
}

// 3b: the saved ones stand in an Auto-execute permission for the same people, and Edit keeps the draft.
{
  const page = await openPage({}, 900);
  await page.evaluate(() => {
    tiSaved("andrew", "Commit and push when it works, then complete the Task. Don’t ask me first.");
    window.aeFixture.form = { people:[{ userId:"usr_andrew", name:"Andrew" }], boards:[], computers:[fx.computer], suggested:{ principals:[{ kind:"person", userId:"usr_andrew", name:"Andrew" }] }, origin:{ relayId:"task-a", senderUserId:"usr_andrew", senderName:"Andrew" } };
  });
  await page.evaluate(() => aeStartForm({}));
  await settle(page);
  await page.evaluate(() => { ae.draft.principals = [{ kind:"person", userId:"usr_andrew", name:"Andrew" }]; renderSettings(); });
  await page.fill('[data-ae-field="instructions"]', "Post an update to Andrew when you start and when the tests pass.");
  assert.match(await page.locator(".ae-instructions").innerText(), /Your instructions\s+Always for Andrew\s+Edit[\s\S]*Only when it runs by itself · optional/);
  await page.evaluate(() => { scrollEl.scrollTop = document.querySelector(".ae-instructions").offsetTop - 300; });
  await shot(page, "Auto");
  await page.click(".ae-instructions [data-ti-edit]");
  await settle(page);
  await page.click(".ti-foot [data-ti-cancel]");
  await settle(page);
  assert.match(await page.inputValue('[data-ae-field="instructions"]'), /^Post an update/);
  await page.close();
}

// An account that can't run Tasks here still has its instructions, and only those.
{
  const page = await openPage({ taskExecution:false }, 504);
  await page.evaluate(() => { tiSaved("andrew", "Push when it works."); activeView = "settings"; commitNavigation(); });
  await settle(page);
  await page.click("[data-ae-open-settings]");
  await settle(page);
  const text = await page.locator(".ae-page").innerText();
  assert.match(text, /Instructions for Tasks/i);
  assert.doesNotMatch(text, /Auto-execute|Run Tasks/i);
  await page.locator(".ti-row").click();
  await settle(page);
  assert.doesNotMatch(await page.locator(".ti-page").innerText(), /Auto-execute|your phone/);
  await shot(page, "Ordinary");
  await page.click(".ti-page .ae-back");
  await settle(page);
  await page.click("[data-ae-back]");
  assert.equal(await page.locator("[data-ae-open-settings]").isVisible(), true);
  await page.close();
}

assert.deepEqual(errors, []);
await browser.close();
console.log("Instructions for Tasks in the pill: ok");
