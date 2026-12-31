// Cloud in the pill, and the steps an agent shows (docs/AUTO_EXECUTE.md,
// "Cloud"; the approved canvas "Relay Cloud: setup and Auto-execute",
// 2026-12-26). Real renderer in headless Chromium with in-memory IPC and the
// canvas's own sample words; never touches an installed app or account. Run
// with RELAY_PLAYWRIGHT_MODULE pointing at an installed Playwright module;
// RELAY_SHOTS=<folder> keeps a picture of each screen, by its frame's name.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.RELAY_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless:true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? { executablePath:process.env.RELAY_CHROMIUM_EXECUTABLE } : {}) });
const errors = [], pages = [];
const TOKEN = `sk-ant-oat01-${"a".repeat(40)}`;

function pageSetup({ executes = true, theme = "dark" } = {}) {
  localStorage.setItem("relay.test", "1");
  localStorage.setItem("relayThemeDefaultDark", "1"); localStorage.setItem("relayTheme", theme);
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const account = { paired:true, userId:"usr_self", name:"Shane Acton", email:"shane@example.com", hasSentRelay:true };
  const dana = { userId:"usr_dana", name:"Dana Reyes" };
  const REPOS = ["dana/plantpal", "sa/chess-system-pro"];
  const taskUrl = "https://claude.ai/code/routines/trig_1";
  window.cloudState = { state:"off", checks:{}, repositories:[], waiting:0 };
  window.guided = null; window.calls = []; window.events = {}; window.opened = [];
  window.permissions = []; window.runs = [];
  window.contactRows = [{ contactId:"c_dana", id:"c_dana", relayUserId:"usr_dana", name:"Dana Reyes", email:"dana@example.com" }];
  const computer = (deviceId, name, path) => ({ deviceId, name, platform:"darwin", online:true, runTasks:true, offPending:false, apps:["claude", "codex"], taskPermissions:{ claude:"auto", codex:"full" }, folders:[{ path, repo:"dana/plantpal", name:"plantpal", trusted:true }] });
  const board = { boardId:"brd_plant", name:"plantpal", kind:"repo", members:[dana] };
  const test = (extra = {}) => ({ state:"running", reason:"setup", startedAt:ago(0), accepted:true, session:true, opened:false, sessionUrl:"https://claude.ai/code/session_1", ...extra });
  window.fx = {
    ago, REPOS,
    creating:() => ({ state:"setup", step:"creating", checks:{ plan:{ state:"done" }, github:{ state:"done" }, relay:{ state:"done" }, create:{ state:"doing" } }, repositories:REPOS, waiting:0 }),
    step:(step) => ({ state:"setup", step, checks:{}, repositories:REPOS, taskUrl, waiting:0 }),
    testing:() => ({ state:"testing", checks:{}, repositories:REPOS, taskUrl, tokenAddedAt:ago(0), test:test(), waiting:0 }),
    ready:(extra = {}) => ({ state:"ready", checks:{}, repositories:REPOS, taskUrl, tokenAddedAt:ago(0), test:test({ state:"passed", opened:true, seconds:48, finishedAt:ago(0), ...extra }), waiting:0 }),
    app:(reason) => ({ kind:"app", id:"agt_night", name:"Nightshift", reason, task:{ id:"task-app", title:"Build the score screen", repository:"sa/ringshot" } }),
    first:(extra = {}, risk = "low") => ({ kind:"person", id:"usr_dana", name:"Dana Reyes", first:true, where:{ deviceId:"cloud", name:"Cloud", folder:"dana/plantpal" }, risk:"low", perDay:5, task:{ id:"task-1", title:"Add a watering reminder to PlantPal", ...(risk ? { risk } : {}) }, ...extra }),
    needs:(problem = "approval", waiting = 0) => ({ state:"needs_you", problem, checks:{}, repositories:REPOS, taskUrl, tokenAddedAt:ago(9), test:test({ state:"failed", finishedAt:ago(6) }), waiting }),
    permission:{ id:"aep_plant", name:"plantpal", boardId:"brd_plant", boardName:"plantpal", principals:[{ kind:"person", ...dana }], excludedUserIds:[], deviceId:"cloud", deviceName:"Cloud", folders:[{ path:"github.com/dana/plantpal", repo:"dana/plantpal" }], provider:"claude", permissionMode:"auto", instructions:"", holdHighRisk:true, risk:"low", hours:null, perDay:5, counts:{ working:0 }, startedToday:1, createdAt:ago(100) },
    run:(extra = {}) => ({ id:"aer_1", relayId:"task-1", taskTitle:"Add a watering reminder to PlantPal", senderUserId:"usr_dana", senderName:"Dana Reyes", permissionId:"aep_plant", permissionName:"plantpal", boardId:"brd_plant", boardName:"plantpal", place:"cloud", deviceId:"cloud", deviceName:"Cloud", trigger:"auto", provider:"claude", permissionMode:"auto", folder:"github.com/dana/plantpal", state:"running", sessionUrl:"https://claude.ai/code/session_2",
      steps:[{ at:ago(12), text:"Risk check: looks safe" }, { at:ago(12), text:"Started in the cloud" }, { at:ago(10), text:"Told Dana: Implementing the reminder" }], activity:"Testing the reminder on one plant", createdAt:ago(12), startedAt:ago(12), updatedAt:ago(0), usage:{ activeMs:0, inputTokens:0, outputTokens:0, cacheReadTokens:0, cacheWriteTokens:0, costUsd:0 }, ...extra }),
  };
  const ok = () => ({ ok:true, result:structuredClone(window.cloudState), running:window.agentRuns !== false, leftOut:window.leftOut || [] });
  const cloud = async (method, arg, patch) => {
    window.calls.push([method, ...(arg === undefined ? [] : [arg]), ...(patch === undefined ? [] : [patch])]);
    if (window.wait === method) await new Promise((done) => { window.answerNow = done; });
    if (window.fail === method) return { ok:false, error:"Relay didn’t answer." };
    if (method === "guidedSteps") return { ok:true, result:{ guidedSteps:window.guided } };
    if (method === "guidedStepsMove") { window.guided = { ...window.guided, ...(patch.step ? { step:patch.step } : { state:patch.state }) }; return { ok:true, result:{ guidedSteps:window.guided } }; }
    if (method === "cloudSetup") window.cloudState = { ...fx.creating(), repositories:arg };
    if (method === "cloudReport") window.cloudState = { ...fx.step(arg.step) };
    if (method === "cloudToken" || method === "cloudTest") window.cloudState = fx.testing();
    if (method === "cloudReplaceToken") window.cloudState = fx.step("edit");
    if (method === "cloudOwn") { if (window.ownMissing) return { ok:false, status:404, error:"Not found" }; window.cloudState = { ...window.cloudState, own:arg.setup && window.cloudState.own ? window.cloudState.own : { on:arg.on, risk:"medium", perDay:20 } }; }
    if (method === "cloudAsk") { const { ask, ...rest } = window.cloudState; window.cloudState = { ...rest, ...(ask.kind === "app" && arg.answer === "yes" ? { own:{ on:true, risk:"medium", perDay:20 } } : {}) }; }
    if (method === "cloudCancel" || method === "cloudOff") window.cloudState = { state:"off", checks:{}, repositories:fx.REPOS, waiting:0 };
    return ok();
  };
  const sets = () => window.permissions.map((permission) => ({ subject:{ kind:"board", boardId:"brd_plant", name:"plantpal" }, private:"", execution:"", autoExecute:permission }));
  const api = {
    isTestOverlay:true, refresh:async () => window.fixturePayload, refreshSent:async () => ({ items:[] }), contacts:async () => window.contactRows, groups:async () => ({ ok:true, result:[] }), rendererReady:() => { window.ready = true; }, accountInfo:async () => ({ ...account, version:"0.1.700" }),
    cloud, openUrl:(url) => { window.opened.push(url); }, autoExecutePickFolder:async () => ({ ok:true, path:"/code/other" }),
    autoExecute:async (method, ...args) => {
      window.calls.push([method, ...args]);
      if (method === "autoExecuteOverview") return { ok:true, result:{ paused:false, permissions:window.permissions, runs:window.runs, computers:[] } };
      if (method === "autoExecuteForm") return { ok:true, result:{ people:[dana], boards:[{ ...board, repos:["dana/plantpal", "sa/chess-system-pro", "sa/tax-notes"] }], computers:[computer("dev_laptop", "MacBook Pro", "~/code/plantpal"), computer("dev_mini", "Mac mini", "~/code/plantpal")] } };
      if (method === "autoExecuteAnswer") { window.runs = window.runs.map((run) => ({ ...run, state:"declined" })); return { ok:true, result:window.runs[0] }; }
      return { ok:true, result:{} };
    },
    taskInstructions:async (method, ...args) => {
      window.calls.push([method, ...args]);
      if (method === "instructionSets") return { ok:true, result:{ sets:sets(), waiting:[], people:[{ ...dana, boards:[{ boardId:"brd_plant", name:"plantpal" }], startsOn:[] }], boards:[board], autoExecute:{ paused:false, people:0, boards:window.permissions.length } } };
      if (method === "saveInstructionSet") return { ok:true, result:{ set:{} } };
      return { ok:true, result:{ instructions:[], choices:[], follows:[], skipped:false } };
    },
    sessionsOverview:async () => ({ ok:true, result:{ generatedAt:ago(0), dayStart:ago(600), now:{ needsMe:[], alerts:[], working:[], done:[] }, today:[], trail:[], unboarded:[], boards:[], invitations:[] } }),
    canonicalChat:async () => ({ ok:false }), taskRunPlan:async () => ({ ok:true, providers:[{ provider:"claude" }], folder:{ cwd:"/code/plantpal", name:"plantpal" }, options:[{ provider:"claude", cwd:"/code/plantpal" }] }),
  };
  window.relay = new Proxy(api, { get:(t, k) => k in t ? t[k] : String(k).startsWith("on") ? (cb) => { window.events[k] = cb; return () => {}; } : async (...args) => { window.calls.push([String(k), ...args]); return { ok:true }; } });
  window.relayRow = (extra) => ({ direction:"inbound", state:"read", kind:"message", relayNotificationKind:"plain_relay", forHuman:"x", forAgent:"x", senderName:"Shane Acton", senderEmail:"shane@example.com", createdAt:ago(5), attachments:[], ...extra });
  window.basePayload = (relays = []) => ({ account, ui:{ soundsMuted:true, canDismiss:true, onboardingRequired:false, completedOnboardingVersion:1, theme }, features:{ requests:true, taskExecution:executes, sessionBoards:true, fullAppExpand:true, replyThreads:true }, contacts:window.contactRows, contactsKnown:true, sent:[], requests:[], chats:[], groups:[], nativeExecutionEnabled:true, autoExecuteDeviceId:"dev_laptop", relays });
  window.fixturePayload = window.basePayload();
}

async function openPage(options = {}, viewport = { width:344, height:600 }) {
  const page = await browser.newPage({ viewport, screen:{ width:1440, height:900 }, reducedMotion:"reduce" });
  page.setDefaultTimeout(15000);
  pages.push(page);
  page.on("pageerror", (error) => { errors.push(error.stack || error.message); });
  await page.addInitScript(pageSetup, options);
  await page.goto(new URL("../overlay/inbox.html", import.meta.url).href);
  await page.waitForFunction(() => window.ready && window.events.onOpenFull);
  await page.evaluate((state) => { onPayload(window.fixturePayload); window.events.onOpenFull(); }, null);
  return page;
}
// Timed by the page itself, so that it is as patient as the page is slow: eleven run at once.
const settle = (page) => page.evaluate(() => new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 260)));
const shot = async (page, name, clip) => { if (!process.env.RELAY_SHOTS) return; await settle(page); await page.screenshot({ path:`${process.env.RELAY_SHOTS}/${name}${page.shotSuffix || ""}.png`, ...(clip ? { clip } : {}) }); };
const calls = (page, method) => page.evaluate((name) => window.calls.filter((call) => call[0] === name).map((call) => call.slice(1)), method);
const title = (page) => page.locator("#guideLayer .cl-title").innerText();
const become = async (page, make) => { await page.evaluate(make); await page.evaluate(() => window.events.onGuide()); await settle(page); };
const pasteToken = (page, text) => page.evaluate((value) => { const data = new DataTransfer(); data.setData("text", value); document.querySelector("[data-cl-token]").dispatchEvent(new ClipboardEvent("paste", { clipboardData:data, bubbles:true, cancelable:true })); }, text);
// Waits for the words: a busy computer takes longer than settle to show them.
const says = async (page, selector, words, message) => {
  const read = () => page.locator(selector).innerText();
  for (let tries = 0; tries < 30 && !words.test(await read()); tries += 1) await page.waitForTimeout(100);
  assert.match(await read(), words, message);
};
const press = (page, act) => page.locator(`#guideLayer [data-cl-act="${act}"]`).first().click();

const sections = {
  async setup(theme = "dark") {
    const page = await openPage({ theme });
    const keep = (name) => shot(page, theme === "dark" ? name : `${name}-${theme}`);
    await page.evaluate(() => { window.permissions = [{ ...fx.permission, deviceId:"dev_laptop", folders:[{ path:"/code/plantpal", repo:"dana/plantpal" }] }, { ...fx.permission, id:"aep_2", deviceId:"dev_laptop", folders:[{ path:"/code/chess", repo:"sa/chess-system-pro" }] }]; });
    await page.evaluate(() => aeLoad({ force:true }));
    await page.evaluate(() => guide.start());
    await page.locator('[data-cl-repo="sa/tax-notes"]').waitFor();
    assert.equal(await title(page), "Run Tasks while your computer is off");
    assert.deepEqual(await page.locator("[data-cl-repo]:checked").evaluateAll((boxes) => boxes.map((box) => box.getAttribute("data-cl-repo"))), ["dana/plantpal", "sa/chess-system-pro"], "what Auto-execute already uses is ticked");
    await keep("Main");
    const ticked = () => page.locator("[data-cl-repo]:checked").count();
    const all = page.locator("[data-cl-all]");
    assert.equal(await all.evaluate((box) => box.indeterminate), true, "some of the list is a dash");
    await all.click(); assert.equal(await ticked(), 3, "Select all ticks every repository");
    assert.equal(await page.evaluate(() => document.activeElement.hasAttribute("data-cl-all")), true, "and keeps the focus");
    await keep("Main-all");
    await all.click(); assert.equal(await ticked(), 0, "pressed again, it clears them");
    assert.equal(await page.locator('#guideLayer [data-cl-act="setup"]').isDisabled(), true);
    await all.click(); await page.locator('[data-cl-repo="sa/tax-notes"]').click();
    assert.equal(await all.evaluate((box) => box.indeterminate), true);
    await press(page, "setup");
    assert.deepEqual(await calls(page, "cloudSetup"), [[["dana/plantpal", "sa/chess-system-pro"]]]);
    await page.getByText("Creating Relay Tasks, with").waitFor();
    assert.equal(await title(page), "Creating Relay Tasks");
    await keep("A2");
    // The heading and each line follow the check that is running; only a finished one is stated as a fact.
    await page.locator('#guideLayer [data-cl-act="cancel"]').focus();
    const lines = () => page.locator("#guideLayer .cl-row").allInnerTexts();
    await become(page, () => { window.cloudState = { ...fx.creating(), checks:{ plan:{ state:"doing" } } }; });
    assert.equal(await title(page), "Checking your Claude plan");
    assert.deepEqual(await lines(), ["Checking that your Claude plan can run in the cloud", "Check that GitHub can reach both repositories", "Check that Relay is connected in Claude", "Create Relay Tasks, with Relay as its only connector"]);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("data-cl-act")), "cancel", "a new heading on the same screen keeps the focus");
    await keep("A2-plan");
    await become(page, () => { window.cloudState = { ...fx.creating(), checks:{ plan:{ state:"done" }, github:{ state:"doing" } } }; });
    assert.equal(await title(page), "Checking your repositories");
    assert.deepEqual((await lines()).slice(0, 2), ["Your Claude plan can run in the cloud", "Checking that GitHub can reach both repositories"]);
    await keep("A2-github");
    await become(page, () => { window.leftOut = [{ repo:"dana/plantpal", url:"" }]; window.cloudState = fx.creating(); });
    assert.equal((await lines())[1], "GitHub can reach 1 of 2 repositories");
    await keep("A2-create");
    await page.evaluate(() => { window.leftOut = []; });
    await become(page, () => { window.cloudState = fx.step("tools"); });
    assert.equal(await title(page), "Let Claude use Relay without asking");
    await keep("A3");
    await press(page, "allow"); await press(page, "next"); await settle(page);
    assert.deepEqual(await page.evaluate(() => window.opened), ["https://claude.ai/plugins/yours", "https://claude.ai/code/routines/trig_1"], "step 2 opens Relay Tasks");
    await keep("A4");
    await press(page, "next"); await settle(page); await keep("A5");
    await press(page, "next"); await settle(page); await keep("A6");
    await press(page, "next"); await settle(page);
    assert.equal(await page.evaluate(() => document.activeElement.id), "clToken", "the caret waits in the box");
    await page.evaluate(() => document.activeElement.blur()); await keep("A7");
    await pasteToken(page, "htt");
    assert.match(await page.locator("#clBad").innerText(), /didn’t paste properly/);
    assert.equal((await calls(page, "cloudToken")).length, 0, "what is not a token is never sent");
    assert.equal(await page.locator("#clToken").inputValue(), "•••", "and is not kept");
    await page.evaluate(() => document.activeElement.blur()); await keep("A8");
    await pasteToken(page, ` ${TOKEN}\n`);
    await page.getByText("Waiting for it to open the Task").waitFor();
    assert.deepEqual(await calls(page, "cloudToken"), [[TOKEN]]);
    assert.equal(await page.evaluate((token) => document.documentElement.outerHTML.includes(token), TOKEN), false, "the token is nowhere on the page");
    await keep("A9");
    await page.locator("#minimizeBtn").click(); await settle(page);
    assert.match(await page.locator("#guideFold").innerText(), /Testing Cloud\s+about a minute/);
    await become(page, () => { window.permissions = []; window.cloudState = fx.ready(); });
    assert.match(await page.locator("#guideFold").innerText(), /Cloud is ready/);
    await page.evaluate(() => aeLoad({ force:true }));
    await page.locator("#guideFold button").click();
    await says(page, "#guideLayer", /finished in 48 seconds, with nothing to approve[\s\S]*Tasks you send yourself\s+These start here by themselves, up to 20 a day\. That includes Tasks your own AIs and apps send as you\. High-risk ones wait for you\.\s+Tasks from other people still need your yes, one person at a time\.\s+Done\s+Choose other people’s Tasks/);
    const own = page.locator('#guideLayer [data-cl-act="own"]');
    assert.equal(await own.getAttribute("aria-checked"), "true");
    assert.deepEqual((await calls(page, "cloudOwn")).map(([call]) => [call.on, call.setup, typeof call.timeZone]), [[true, true, "string"]], "on once the page that says so is shown, one time");
    await page.evaluate(() => document.activeElement.blur());
    await keep("Main-ready");
    await own.click(); await settle(page);
    assert.equal(await own.getAttribute("aria-checked"), "false");
    await says(page, "#guideLayer", /These wait for you to start them/);
    await own.click(); await settle(page);
    await press(page, "close"); await settle(page);
    // Turned off while Relay is still turning it on: off is what they get.
    await page.evaluate(() => { window.calls = []; window.wait = "cloudOwn"; });
    await become(page, () => { window.cloudState = fx.ready({ startedAt:fx.ago(-1) }); }); await page.evaluate(() => guide.show("cloud")); await settle(page);
    assert.equal(await own.getAttribute("aria-checked"), "true");
    await own.click(); await settle(page);
    await page.evaluate(() => { window.wait = ""; window.answerNow(); }); await settle(page);
    assert.deepEqual((await calls(page, "cloudOwn")).map(([call]) => [call.on, call.setup]), [[true, true], [false, undefined]]);
    assert.equal(await own.getAttribute("aria-checked"), "false");
    await press(page, "close"); await settle(page);
    assert.equal(await page.locator("#guideLayer").isHidden(), true);
    await page.locator("#minimizeBtn").click(); await settle(page);
    await says(page, "#lockup", /unread/, "once seen, the pill is itself again");
    await become(page, () => { window.cloudState = fx.needs(); });
    await page.locator("#guideFold button").click();
    await keep("A11");
    await press(page, "test"); await settle(page);
    assert.equal(await title(page), "Testing it with a small Task");
    await page.close();
  },
  async trouble() {
    const page = await openPage();
    await become(page, () => { window.agentRuns = true; window.cloudState = { ...fx.creating(), checks:{ plan:{ state:"done" }, github:{ state:"failed", note:"Claude can’t reach one of these repositories on GitHub." } } }; });
    await page.evaluate(() => guide.show("cloud"));
    await says(page, "#guideLayer", /couldn’t finish[\s\S]*can’t reach one[\s\S]*Try again[\s\S]*Cancel setup/);
    await shot(page, "x-failed");
    await page.evaluate(() => { window.fail = "cloudCancel"; }); await press(page, "cancel"); await settle(page);
    await says(page, "#guideLayer", /Relay didn’t answer/);
    await page.evaluate(() => { window.fail = ""; }); await press(page, "cancel"); await settle(page);
    assert.equal(await page.locator("#guideLayer").isHidden(), true);
    // Repositories Claude can't reach are named, each with a way to fix it, and never stop the rest.
    const url = "https://claude.ai/customize/connectors/integration-github?check_repo=dana%2Fplantpal";
    await page.evaluate((link) => { window.leftOut = [{ repo:"dana/plantpal", url:link }]; }, url);
    await become(page, () => { window.cloudState = { ...fx.creating(), checks:{ plan:{ state:"done" }, github:{ state:"failed", note:"Claude can’t reach dana/plantpal on GitHub." } } }; });
    await page.evaluate(() => guide.show("cloud"));
    await says(page, "#guideLayer", /can’t reach 1 of 2 repositories[\s\S]*dana\/plantpal\s+Give access[\s\S]*Go on with the other one/);
    await shot(page, "x-blocked");
    await press(page, "access-0"); assert.equal(await page.evaluate(() => window.opened.at(-1)), url);
    // One repository picked, and that is the one.
    await become(page, () => { window.cloudState = { ...window.cloudState, repositories:["dana/plantpal"] }; });
    await shot(page, "x-blocked-only");
    assert.equal(await title(page), "Claude can’t reach your repository");
    await says(page, "#guideLayer", /Claude can’t reach the repository\s[\s\S]*It may be private to someone else/);
    await become(page, () => { window.cloudState = { ...window.cloudState, repositories:fx.REPOS }; });
    await press(page, "without"); await settle(page);
    assert.deepEqual((await calls(page, "cloudSetup")).at(-1), [["sa/chess-system-pro"]]);
    await become(page, () => { window.cloudState = { ...fx.step("tools"), repositories:["sa/chess-system-pro"] }; });
    await says(page, "#guideLayer", /Set up without this repository[\s\S]*dana\/plantpal/);
    await shot(page, "x-left-out");
    await become(page, () => { window.cloudState = { ...fx.ready(), repositories:["sa/chess-system-pro"] }; });
    await shot(page, "x-left-out-ready");
    // The switch that setup has just turned on is in sight, however many repositories there are.
    await become(page, () => { window.cloudState = { ...fx.ready(), repositories:Array.from({ length:30 }, (_, index) => `sa/project-${index}`) }; });
    await says(page, "#guideLayer", /sa\/project-2\s+27 more/);
    assert.ok(await page.evaluate(() => { const bottom = (sel) => document.querySelector(`#guideLayer ${sel}`).getBoundingClientRect().bottom; return bottom(".cl-choice") <= bottom(".cl-body") + 1; }));
    await page.evaluate(() => { window.leftOut = []; });
    for (const problem of ["token", "limit", "other"]) {
      await become(page, `window.cloudState = fx.needs("${problem}", 1)`);
      await page.evaluate(() => guide.show("cloud")); await shot(page, `x-${problem}`);
    }
    await page.close();
  },
  async folded() {
    const page = await openPage();
    await page.evaluate(() => setCollapsed(true));
    const clips = [];
    for (const [name, make] of [["step", 'window.cloudState = fx.step("edit")'], ["testing", "window.cloudState = fx.testing()"], ["ready", "window.cloudState = fx.ready()"], ["needs", 'window.cloudState = fx.needs("approval", 1)']]) {
      await become(page, make); await page.waitForTimeout(500);
      const box = await page.locator("#card").boundingBox();
      assert.equal(Math.round(box.width), 344); assert.equal(Math.round(box.height), 44);
      clips.push(await page.locator("#guideFold").innerText());
      await shot(page, `A12-${name}`, box);
    }
    assert.deepEqual(clips.map((text) => text.replace(/\s+/g, " ")), ["Step 2 of 5 Choose Edit Show", "Testing Cloud about a minute", "Cloud is ready Open", "Cloud needs you 1 Task waiting Fix"]);
    await page.close();
  },
  async guided() { // Steps an agent wrote, on an account without Auto-execute.
    const page = await openPage({ executes:false });
    await page.evaluate(() => setCollapsed(true));
    await become(page, () => { window.guided = { id:"gs_1", title:"Connect Lovable to GitHub", madeBy:"Claude Code", state:"open", step:1, updatedAt:new Date().toISOString(), steps:[{ title:"Open the project" }, { title:"Press Connect to GitHub", text:"It’s in the project’s settings, under Git. Choose the dana account.", url:"https://lovable.dev/projects/1" }, { title:"Choose the repository", warning:"Don’t choose All repositories." }] }; });
    assert.equal(await title(page), "Open the project", "new steps open the pill");
    assert.equal((await calls(page, "cloud")).length, 0, "Cloud is not asked for without Auto-execute");
    await become(page, () => { window.guided = { ...window.guided, step:2 }; });
    assert.equal(await title(page), "Press Connect to GitHub", "the agent moves it on");
    await press(page, "page"); assert.deepEqual(await page.evaluate(() => window.opened), ["https://lovable.dev/projects/1"]);
    await shot(page, "B1");
    await page.locator("#minimizeBtn").click(); await settle(page);
    assert.match(await page.locator("#guideFold").innerText(), /Step 2 of 3\s+Press Connect to GitHub/);
    await page.locator("#guideFold button").click();
    await press(page, "next"); await settle(page); await press(page, "next"); await settle(page);
    assert.deepEqual((await calls(page, "guidedStepsMove")).map((call) => call[1]), [{ step:3 }, { state:"done" }]);
    assert.equal(await page.locator("#guideLayer").isHidden(), true);
    await page.close();
  },
  async form() {
    const page = await openPage({}, { width:1440, height:900 });
    await page.locator("#wideToggle").click(); await page.waitForFunction(() => document.getElementById("card").classList.contains("wide"));
    const open = async () => { await page.evaluate(() => cu.open("board:brd_plant", { name:"plantpal", turningOn:true })); await page.locator(".cu-where-face").waitFor(); };
    await open();
    await page.click('[data-cu-risk="low"]'); await page.click(".cu-where-face");
    assert.match((await page.locator(".cu-where-list").innerText()).replace(/\n+/g, " | "), /This computer · .*plantpal \| Mac mini · .*plantpal \| Cloud · set it up Runs even when your computers are off \| Another folder…/);
    assert.ok(await page.evaluate(() => document.querySelector(".cu-where-list").getBoundingClientRect().bottom <= innerHeight), "the whole list is in view");
    await shot(page, "C1", await page.locator(".cu-dialog").boundingBox());
    await page.keyboard.press("Escape"); assert.equal(await page.locator(".cu-where-list").count(), 0); assert.equal(await page.locator(".cu-dialog").count(), 1, "Escape closes only the list");
    await page.click(".cu-where-face"); await page.click('[data-cu-place="cloud"]');
    await page.locator('[data-cl-repo="dana/plantpal"]').waitFor();
    await become(page, () => { window.cloudState = fx.ready(); }); await page.evaluate(() => guide.show("cloud"));
    await press(page, "whose"); await page.waitForTimeout(500);
    assert.match(await page.locator(".cu-where-face").innerText(), /Cloud · github\.com\/dana\/plantpal/, "the editor goes on with Cloud chosen");
    assert.equal(await page.locator("[data-cu-chat]").count(), 0);
    await shot(page, "C2", await page.locator(".cu-dialog").boundingBox());
    await page.click("[data-cu-next]");
    assert.match(await page.locator(".cu-dialog").innerText(), /in your Claude account, even when your computers are off\. It works in dana\/plantpal, but Relay Tasks can also reach sa\/chess-system-pro/);
    await shot(page, "C3", await page.locator(".cu-dialog").boundingBox());
    await page.click("[data-cu-accept]"); await settle(page);
    const [[saved]] = await calls(page, "saveInstructionSet");
    assert.deepEqual([saved.autoExecute.deviceId, saved.autoExecute.folders, saved.autoExecute.provider, saved.autoExecute.permissionMode, saved.autoExecute.chat], ["cloud", [{ path:"github.com/dana/plantpal", repo:"dana/plantpal" }], "claude", "auto", undefined]);
    await page.close();
  },
  async tasks() {
    const page = await openPage();
    const showTask = (extra) => page.evaluate((more) => {
      window.permissions = [fx.permission]; window.runs = [fx.run(more)];
      const row = relayRow({ id:"task-1", threadId:"t-dana", kind:"task", relayNotificationKind:"task", title:"Add a watering reminder to PlantPal", forHuman:"Can you add a daily reminder that tells people when to water each plant? Use the watering schedule we already save for each plant, and try it on my test link before it goes live.", senderName:"Dana Reyes", senderEmail:"dana@example.com", senderUserId:"usr_dana", autoExecute:window.runs[0], ...(more?.state === "held_cloud" ? {} : { taskStartedAt:fx.ago(12) }), autoStart:{ state:"started", place:"cloud", subject:{ kind:"board", id:"brd_plant", name:"plantpal" }, from:"Dana Reyes", risk:{ level:"low", limit:"low", ok:true } } });
      const payload = window.fixturePayload = basePayload([row]); onPayload(payload); openThreadDetail("t-dana", "Dana Reyes"); return aeLoad({ force:true });
    }, extra);
    await showTask();
    await page.locator('.ae-run[data-ae-state="running"]').waitFor();
    await shot(page, "C4");
    assert.equal(await page.locator('.ae-run [data-ae-answer="stop"]').count(), 0, "a cloud run is stopped in Claude");
    await page.locator(".ae-run [data-ae-session]").first().click();
    assert.deepEqual(await page.evaluate(() => window.opened), ["https://claude.ai/code/session_2"]);
    await become(page, () => { window.cloudState = fx.needs("approval", 1); });
    await showTask({ state:"held_cloud", hold:{ kind:"cloud", reason:"not_opened" }, steps:[{ at:new Date().toISOString(), text:"Started in the cloud" }], activity:"" });
    await page.locator('.ae-run[data-ae-state="held_cloud"]').waitFor(); await settle(page);
    await shot(page, "C5");
    await page.locator('[data-ae-cloud="fix"]').click(); assert.equal(await title(page), "Claude is still asking about Relay");
    await press(page, "test"); await become(page, () => { window.cloudState = fx.ready(); }); await press(page, "close"); await settle(page); // someone’s Tasks already run there, so there is nobody to choose
    await showTask({ state:"held_cloud", hold:{ kind:"cloud", reason:"not_opened" }, steps:[], activity:"" });
    assert.equal(await page.locator('.ae-run [data-ae-answer="carry_on"]').innerText(), "Try Cloud again", "once Cloud works, the Task can go there");
    await page.locator('[data-ae-cloud="here"]').click(); await page.waitForTimeout(500);
    assert.deepEqual(await calls(page, "autoExecuteAnswer"), [["aer_1", { kind:"not_now" }]]);
    assert.deepEqual((await calls(page, "taskExecute")).map((call) => call.slice(0, 2)), [["task-1", { provider:"claude", cwd:"/code/plantpal" }]]);
    await showTask({ state:"needs_you", hold:{ kind:"question", text:"Morning or evening?" }, activity:"" });
    await page.locator('.ae-run[data-ae-state="needs_you"]').waitFor(); await shot(page, "x-question");
    assert.equal(await page.locator('.ae-run [data-ae-answer="answer"]').count(), 0);
    await page.close();
  },
  async page(theme = "dark") {
    const page = await openPage({ theme });
    if (theme !== "dark") page.shotSuffix = `-${theme}`;
    // Their own permission is the switch, not one of other people's.
    await page.evaluate(() => { window.permissions = [fx.permission, { ...fx.permission, id:"aep_me", name:"Tasks you send yourself", boardId:undefined, boardName:undefined, principals:[{ kind:"person", userId:"usr_self", name:"Shane Acton" }] }]; return aeLoad({ force:true }); });
    await become(page, () => { window.cloudState = { ...fx.ready({ reason:"update" }), own:{ on:true, risk:"medium", perDay:20 } }; });
    await page.evaluate(() => aeOpenPage("settings", { view:"relays" })); await settle(page); await shot(page, "x-settings");
    await page.locator('[data-ae-cloud="page"]').click(); await page.locator(".cl-own").waitFor();
    assert.match((await page.locator(".cl-own").innerText()).replace(/\s+/g, " "), /Working Tested today at .*, after a Relay update Test Tasks you send yourself Start by themselves, up to 20 a day\. High-risk ones wait for you Other people’s Tasks plantpal: Dana Reyes, low risk, 5 a day Edit Repositories dana\/plantpal, sa\/chess-system-pro Change Token Added .* It can only start Relay Tasks Replace Relay Tasks .* Open Turn off Cloud/);
    await shot(page, "C6");
    await page.locator('.cl-own [data-cl-act="own"]').click(); await settle(page);
    assert.deepEqual((await calls(page, "cloudOwn")).map(([call]) => [call.on, call.setup]), [[false, undefined]]);
    assert.match((await page.locator(".cl-own").innerText()).replace(/\s+/g, " "), /Tasks you send yourself Wait for you to start them Other people’s Tasks/);
    await page.evaluate(() => document.activeElement.blur()); await shot(page, "CloudOff");
    await page.locator('.cl-own [data-cl-act="replace"]').click(); assert.equal(await title(page), "Open the menu and choose Edit");
    await press(page, "back"); await settle(page);
    await become(page, () => { window.cloudState = fx.ready({ reason:"update" }); });
    await press(page, "close"); await settle(page);
    await page.locator('.cl-own [data-cl-act="off"]').click(); await settle(page);
    assert.equal((await calls(page, "cloudOff")).length, 1);
    await shot(page, "x-off");
    await page.evaluate(() => { onPayload(window.fixturePayload = basePayload([relayRow({ id:"note-1", threadId:"t-self", title:"Cloud has stopped until you allow Relay’s tools again", autoExecuteNotice:{ kind:"cloud", problem:"approval" } })])); openThreadDetail("t-self", "Shane Acton"); });
    await page.locator(".cl-notice").waitFor();
    assert.equal(await page.locator("#sessionsView").isHidden(), true, "the Agents page is gone once a chat is open");
    await shot(page, "C7");
    await page.locator('.cl-notice [data-cl-act="test"]').click(); assert.equal(await title(page), "Testing it with a small Task");
    await page.close();
  },
  async asks(theme = "dark") {
    const page = await openPage({ theme });
    const keep = (name) => shot(page, theme === "dark" ? name : `${name}-${theme}`);
    const text = async () => (await page.locator("#guideLayer").innerText()).replace(/\s+/g, " ");
    const ask = async (make) => { await become(page, make); await page.evaluate(() => document.activeElement.blur()); };
    // 3a: it comes up by itself, folded or not, and leads into setup.
    await page.locator("#minimizeBtn").click(); await settle(page);
    await ask(() => { window.cloudState = { state:"off", checks:{}, repositories:[], waiting:0, ask:fx.app("not_set_up") }; });
    assert.equal(await title(page), "Nightshift has work for the cloud");
    assert.match(await text(), /It sent you a Task that can run with your computer off\. Cloud isn’t set up yet, so the Task is waiting\. Build the score screen sa\/ringshot Tasks run in your own Claude account, on your plan’s usage\. Once Cloud is set up, Tasks you send yourself start by themselves, up to 20 a day\. High-risk ones wait for you\. Set up Cloud Not now Relay asks once for each app\./);
    await page.waitForTimeout(600); await keep("AskSetup");
    await press(page, "ask-setup"); await settle(page);
    assert.deepEqual((await calls(page, "cloudAsk")).map(([call]) => [call.kind, call.id, call.taskId, call.answer]), [["app", "agt_night", "task-app", "setup"]]);
    assert.equal(await title(page), "Run Tasks while your computer is off");
    await press(page, "close"); await settle(page);
    // 3b.
    await ask(() => { window.cloudState = { ...fx.ready({ reason:"update" }), own:{ on:false, risk:"medium", perDay:20 }, ask:fx.app("off") }; });
    assert.match(await text(), /Nightshift’s Task is waiting You turned off starting your own Tasks by themselves\. Turn it on again and this one starts now\. Build the score screen sa\/ringshot It covers every Task you send yourself, not only Nightshift’s, up to 20 a day\. High-risk ones wait for you\. Turn it back on Keep it off Relay asks once for each app\./);
    await keep("AskOff");
    await press(page, "ask-yes"); await settle(page);
    assert.equal(await page.locator("#guideLayer").isHidden(), true, "it is on, and out of the way");
    await ask(() => { window.cloudState = { ...fx.ready({ reason:"update" }), ask:fx.app("never_on") }; });
    assert.match(await text(), /don’t start by themselves yet[\s\S]*Turn it on Keep it off/, "someone who never chose is not told they turned it off");
    await press(page, "ask-no"); await settle(page);
    // 4a and 4b.
    await ask(() => { window.cloudState = { ...fx.ready({ reason:"update" }), ask:fx.first() }; });
    assert.match(await text(), /DR Dana sent you a first Task Add a watering reminder to PlantPal Risk check: looks safe Should Dana’s Tasks start by themselves\? Where Cloud, in dana\/plantpal Change Limit Low risk only, up to 5 a day Change If you say yes, this Task starts too\. Riskier ones always wait for you\. No, I’ll start them Yes, start them Read the Task first Relay asks once for each person\./);
    await keep("FirstTask");
    await press(page, "ask-yes"); await settle(page);
    assert.match(await text(), /Dana’s Tasks now start by themselves Low risk only, up to 5 a day In Cloud, in dana\/plantpal This Task is starting now Dana sees that the Task started, and never sees your settings\. Done Change or turn off/);
    await page.evaluate(() => document.activeElement.blur()); await keep("FirstYes");
    await press(page, "close"); await settle(page);
    // Reading it first puts the question away until they leave the Task.
    await page.evaluate(() => { onPayload(window.fixturePayload = basePayload([relayRow({ id:"task-1", threadId:"t-dana", kind:"task", relayNotificationKind:"task", title:"Add a watering reminder to PlantPal", senderName:"Dana Reyes", senderEmail:"dana@example.com", senderUserId:"usr_dana" })])); });
    await ask(() => { window.cloudState = { ...fx.ready({ reason:"update" }), ask:fx.first({ first:false }, "high") }; });
    assert.match(await text(), /Dana sent you a Task Add [\s\S]* Risk check: high risk [\s\S]* This Task waits for you either way/);
    await press(page, "ask-read"); await settle(page);
    assert.equal(await page.locator("#guideLayer").isHidden(), true);
    assert.equal(await page.evaluate(() => activeView), "reader");
    await become(page, () => {}); assert.equal(await page.locator("#guideLayer").isHidden(), true, "not over what they are reading");
    await page.evaluate(() => { activeView = "relays"; commitNavigation(); }); await settle(page);
    assert.equal(await title(page), "Dana sent you a Task");
    // Nowhere to run it yet: a yes goes through the editor, which says so.
    await ask(() => { window.cloudState = { ...fx.ready({ reason:"update" }), ask:fx.first({ where:undefined }, "") }; });
    assert.match(await text(), /Risk check: not finished yet [\s\S]* Where Not chosen yet Choose/);
    await page.locator('#guideLayer .cl-even button').last().click();
    await page.locator(".cu-dialog").waitFor(); await settle(page);
    assert.equal(await page.locator("#guideLayer").isHidden(), true);
    assert.equal((await calls(page, "cloudAsk")).length, 4, "opening the editor answers nothing");
    await page.evaluate(() => cu.open("person:usr_dana", { name:"Dana Reyes" })); await settle(page);
    await page.locator("[data-cu-close]").first().click(); await page.waitForTimeout(500);
    assert.equal(await title(page), "Dana sent you a first Task", "closed without saving, it still asks");
    await press(page, "ask-no"); await settle(page);
    // Never over what they are typing.
    await page.evaluate(() => { const box = document.createElement("textarea"); box.id = "typing"; box.value = "Half a mess"; document.body.append(box); box.focus(); });
    await become(page, () => { window.cloudState = { ...fx.ready({ reason:"update" }), ask:fx.first() }; });
    assert.equal(await page.locator("#guideLayer").isHidden(), true);
    // Nor over instructions they are changing.
    await page.evaluate(() => { document.getElementById("typing").remove(); return cu.open("person:usr_dana", { name:"Dana Reyes", turningOn:true }); });
    await page.locator(".cu-dialog").waitFor(); await page.evaluate(() => document.activeElement.blur());
    await become(page, () => {});
    assert.equal(await page.locator("#guideLayer").isHidden(), true);
    await page.locator("[data-cu-close]").first().click();
    // A held-back question looks again every few seconds.
    await page.locator("#guideLayer .cl-title").waitFor({ timeout:20000 });
    await page.close();
  },
  async wideAsks() {
    const page = await openPage({}, { width:1440, height:900 });
    await page.locator("#wideToggle").click(); await page.waitForFunction(() => document.getElementById("card").classList.contains("wide"));
    await become(page, () => { window.cloudState = { ...fx.ready({ reason:"update" }), ask:fx.first() }; });
    assert.equal(await title(page), "Dana sent you a first Task");
    assert.equal(await page.evaluate(() => document.getElementById("card").classList.contains("wide")), true, "it stays in the big window");
    const box = await page.locator("#guideLayer .cl-page").boundingBox(), layer = await page.locator("#guideLayer").boundingBox();
    assert.ok(box.width <= 421 && Math.abs((box.x + box.width / 2) - (layer.x + layer.width / 2)) < 2, "one centred column");
    await page.evaluate(() => document.activeElement.blur()); await shot(page, "x-wide-ask");
    await press(page, "ask-no"); await settle(page);
    // A server from before the switch: the page that ends setup is the old one.
    await page.evaluate(() => { window.ownMissing = true; });
    await become(page, () => { window.cloudState = fx.ready(); }); await page.evaluate(() => guide.show("cloud")); await settle(page);
    await says(page, "#guideLayer", /No Task starts by itself yet[\s\S]*Choose whose Tasks/);
    await page.close();
  },
  async widePage() {
    const page = await openPage({}, { width:1440, height:900 });
    await page.locator("#wideToggle").click(); await page.waitForFunction(() => document.getElementById("card").classList.contains("wide"));
    await page.evaluate(() => aeOpenPage("settings", { view:"settings" }));
    await page.locator('[data-ae-cloud="page"]').click();
    await page.locator(".cl-own").waitFor(); await settle(page);
    assert.equal(await page.locator("#setupPage").count(), 0, "Your AIs is not shown in its place");
    assert.match(await page.locator(".cl-own").innerText(), /Set up/, "Cloud can be set up from here");
    await shot(page, "x-wide-page");
    await page.locator('[data-cl-act="page-back"]').click();
    await page.locator('[data-ae-cloud="page"]').waitFor();
    assert.equal(await page.locator(".cl-own").count(), 0, "Back returns to Settings");
    await page.close();
  },
};
const only = process.env.RELAY_SECTION?.split(",");
const chosen = Object.entries({ ...sections, light:() => sections.setup("light"), asksLight:() => sections.asks("light"), pageLight:() => sections.page("light") }).filter(([name]) => !only || only.includes(name));
try {
  const results = await Promise.allSettled(chosen.map(([, run]) => run()));
  if (process.env.RELAY_SHOTS) for (const [index, page] of pages.entries()) if (!page.isClosed()) await page.screenshot({ path:`${process.env.RELAY_SHOTS}/failed-${index}.png` }); // where a failed section stopped
  results.forEach((result, index) => { if (result.status === "rejected") console.error(`✗ ${chosen[index][0]}:`, result.reason?.stack || result.reason); });
  assert.deepEqual(errors, [], "no page errors");
  assert.ok(results.every((result) => result.status === "fulfilled"), "every section passes");
  console.log("cloud pill: ok");
} finally {
  await browser.close();
}
