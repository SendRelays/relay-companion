// The chats people you cover have with your agent, in the pill (docs/AUTO_EXECUTE.md,
// "Chat"; the approved canvas "Chat to my agent", frames 4a-4c). Real renderer in
// headless Chromium with in-memory IPC; never touches an installed app or account.
// Run with RELAY_PLAYWRIGHT_MODULE pointing at an installed Playwright module; set
// RELAY_SHOTS to a folder to keep the pictures.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.RELAY_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless:true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? { executablePath:process.env.RELAY_CHROMIUM_EXECUTABLE } : {}) });
const errors = [];

function pageSetup(options) {
  // 2:27 in the afternoon, whatever the day.
  const RealDate = Date, base = new RealDate(); base.setHours(14, 27, 0, 0);
  const shift = base.getTime() - RealDate.now();
  window.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [RealDate.now() + shift])); } static now() { return RealDate.now() + shift; } };
  const at = (h, m, s = 0) => { const d = new Date(); d.setHours(h, m, s, 0); return d.toISOString(); };
  const account = { paired:true, userId:"usr_self", name:"Shane Acton", email:"shane@example.com", hasSentRelay:true };
  const usage = (extra) => ({ activeMs:0, inputTokens:0, outputTokens:0, cacheReadTokens:0, cacheWriteTokens:0, costUsd:0, ...extra });
  const message = (extra) => ({ from:"guest", fromName:"Andrew Reyes", mine:false, attachments:[], sentNow:false, steps:[], activity:"", reply:"", artefacts:[], ...extra });
  const chat = { id:"agc_1", role:"owner", ownerName:"Shane Acton", guestName:"Andrew Reyes", about:"Chess app", computer:"laptop", online:true, paused:false, unreadCount:1, preview:{ from:"guest", text:"make the clock bigger" },
    active:{ messageId:"agm_2", state:"working", text:"make the clock bigger" }, hasMessages:true, updatedAt:at(14, 27), permissionId:"aep_1", deviceId:"dev_1", activeMsToday:41 * 60000 };
  window.chat = chat;
  window.detail = { chat, hasMore:false, messages:[
    message({ id:"agm_1", text:"How should the clock feel in a fast game? Mine’s kind of boring", sentAt:at(14, 14), state:"done", reply:"I’d start with the red edge. You notice it without looking away from the board.", startedAt:at(14, 14), endedAt:at(14, 14, 20), steps:[{ at:at(14, 14), text:"Read the clock", kind:"step" }], usage:usage({ inputTokens:9000 }), provider:"claude" }),
    message({ id:"agm_2", text:"I like the red one. Build it, and make the clock bigger", sentAt:at(14, 16), state:"working", startedAt:at(14, 16), steps:[{ at:at(14, 20), text:"Made the clock twice as big", kind:"step" }, { at:at(14, 26), text:"Added the red edge under 10 seconds", kind:"step" }], activity:"Testing the clock", activityDetail:"Running npm test -- clock", nativeSessionId:"sess_1", usage:usage({ inputTokens:140000, costUsd:.85 }), provider:"claude" }),
    message({ id:"agm_3", from:"owner", fromName:"Shane Acton", mine:true, text:"Keep the old clock as an option too.", sentAt:at(14, 27), state:"queued" }),
  ] };
  const computer = { deviceId:"dev_1", name:"Shane’s laptop", platform:"win32", online:true, runTasks:true, offPending:false, apps:["claude", "codex"], folders:[{ path:"/Users/shane/code/chess-app", name:"chess-app", trusted:true }], taskPermissions:{ claude:"auto", codex:"full" } };
  window.overview = { paused:false, permissions:[], runs:[], computers:[computer] };
  window.form = { people:[{ userId:"usr_andrew", name:"Andrew" }], boards:[], computers:[computer], sender:{ userId:"usr_andrew", name:"Andrew" } };
  window.calls = []; window.at = at;
  const relays = [["r1", "Andrew", "Thanks!! trying it now", at(13, 52)], ["r2", "Sven", "Docs: the install page is ready", at(11, 8)], ["r3", "Dino", "I’ll look tonight", at(9, 0)]].map(([id, name, text, when]) => ({ id, threadId:`t-${id}`, direction:"inbound", state:"delivered", kind:"message", relayNotificationKind:"plain_relay", title:text, forHuman:text, forAgent:"", senderName:name, senderEmail:`${name.toLowerCase()}@example.com`, createdAt:when, attachments:[] }));
  const api = { isTestOverlay:true, refresh:async () => window.fixturePayload, contacts:async () => [], rendererReady:() => { window.ready = true; }, accountInfo:async () => ({ ...account, version:"0.1.700" }),
    autoExecuteOpenSession:async (run) => { window.calls.push(["openSession", run.provider, run.nativeSessionId]); return { ok:true }; },
    openUrl:(url) => window.calls.push(["openUrl", url]),
    autoExecute:async (method, ...args) => { window.calls.push([method, ...args]); return { ok:true, result:structuredClone(method === "autoExecuteOverview" ? window.overview : method === "autoExecuteForm" ? window.form : {}) }; },
    agentChat:async (method, ...args) => { window.calls.push([method, ...args]); return { ok:true, result:structuredClone(method === "agentChats" ? { chats:[window.chat] } : method === "agentChat" ? window.detail : {}) }; } };
  window.relay = new Proxy(api, { get:(t, k) => k in t ? t[k] : String(k).startsWith("on") ? () => () => {} : async (...args) => { window.calls.push([String(k), ...args]); return { ok:true }; } });
  window.fixturePayload = { account, ui:{ soundsMuted:true, canDismiss:true, onboardingRequired:false, completedOnboardingVersion:1, theme:options.theme || "dark" }, features:{ requests:true, taskExecution:options.taskExecution !== false, sessionBoards:true }, contacts:relays.map((row) => ({ id:`c_${row.id}`, name:row.senderName, email:row.senderEmail })), sent:[], outbox:[], agentApps:["claude", "codex"], nativeExecutionEnabled:true, autoExecuteDeviceId:"dev_1", relays };
}
async function openPage(options = {}, height = 720, width = 344) {
  const page = await browser.newPage({ viewport:{ width, height }, screen:{ width, height }, reducedMotion:"reduce", deviceScaleFactor:1.5 });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(pageSetup, options);
  await page.goto(new URL("../overlay/inbox.html", import.meta.url).href);
  await page.waitForFunction(() => window.ready);
  await page.evaluate(() => onPayload(window.fixturePayload));
  await page.waitForTimeout(300);
  return page;
}
const shot = async (page, name) => { if (process.env.RELAY_SHOTS) { await page.waitForTimeout(250); await page.screenshot({ path:join(process.env.RELAY_SHOTS, `${name}.png`) }); } };
const calls = (page, method) => page.evaluate((name) => window.calls.filter((call) => call[0] === name).map((call) => call.slice(1)), method);

try {
  {
    const page = await openPage({ taskExecution:false });
    assert.equal(await page.locator(".ac-row").count(), 0, "an ordinary account sees no agent chat");
    assert.deepEqual(await calls(page, "agentChats"), [], "and never asks for one");
    await page.close();
  }
  { // 4b: the row, newest first
    const page = await openPage({}, 520);
    const rows = await page.locator("#relaysList .relay-row").allInnerTexts();
    assert.match(rows[0], /Andrew & your agent[\s\S]*Working · make the clock bigger/);
    assert.equal(rows.length, 4);
    await shot(page, "D2");
    await page.close();
  }
  { // 4c: reading along, joining in, stopping
    const page = await openPage();
    await page.locator(".ac-row").click();
    await page.locator(".ac-card.live").waitFor();
    await shot(page, "D3");
    await page.evaluate(() => { document.getElementById("acHistory").scrollTop = 0; });
    await shot(page, "D3-top");
    assert.match(await page.locator(".ac-head").innerText(), /Andrew & your agent\s+Chess app · 41 min today/);
    assert.match(await page.locator(".ac-card.live").innerText(), /Working · 11 min[\s\S]*Running npm test -- clock\s+now[\s\S]*140k tokens so far · about \$0\.85 at API prices/);
    assert.deepEqual(await calls(page, "agentChatRead"), [["agc_1"]], "opening it reads it");
    await page.locator(".ac-foot").click();
    assert.match(await page.locator(".ac-steps").innerText(), /Read the clock/, "a finished answer opens again");
    await page.locator("#acText").fill("Nice <b>work</b>");
    await page.evaluate(() => { window.detail.messages[1].activityDetail = "Reading board.ts"; return acLoad(); });
    assert.equal(await page.locator("#acText").inputValue(), "Nice <b>work</b>", "a step arriving keeps the words being typed");
    await page.locator("#acText").press("Enter");
    await page.waitForFunction(() => window.calls.some((call) => call[0] === "agentChatSend"));
    const [[id, sent]] = await calls(page, "agentChatSend");
    assert.equal(id, "agc_1"); assert.equal(sent.text, "Nice <b>work</b>");
    assert.equal(await page.locator("#acText").inputValue(), "");
    await page.locator("[data-ac-stop]").click();
    await page.locator("[data-ac-session]").click();
    assert.deepEqual(await calls(page, "agentChatStop"), [["agc_1", "agm_2"]]);
    assert.deepEqual(await calls(page, "openSession"), [["claude", "sess_1"]]);
    await page.locator("[data-ac-pause]").click();
    await page.waitForFunction(() => window.calls.some((call) => call[0] === "autoExecuteUpdate"));
    assert.deepEqual(await calls(page, "autoExecuteUpdate"), [["aep_1", { paused:true }]]);
    // It needs an answer.
    await page.evaluate(() => { Object.assign(window.detail.messages[1], { state:"needs_you", hold:{ kind:"permission", title:"x", command:"npx eas submit", options:[{ optionId:"a1", kind:"allow_once", name:"Yes" }, { optionId:"d1", kind:"reject_once", name:"No" }] } }); return acLoad(); });
    await shot(page, "D3-needs-you");
    await page.locator("[data-ac-answer=allow]").click();
    assert.deepEqual(await calls(page, "autoExecuteAnswer"), [["agm_2", { kind:"allow", optionId:"a1" }]]);
    // Finished, with something to open; a script in an answer stays text.
    await page.evaluate(() => { Object.assign(window.detail.messages[1], { state:"done", endedAt:at(14, 30), reply:"Done. <img src=x onerror=alert(1)> Try a **1-minute** game.", artefacts:[{ kind:"link", title:"Open your test link", url:"https://chess-app-test.vercel.app/" }, { kind:"files", files:[{ path:"src/Clock.tsx", change:"changed" }, { path:"src/Edge.tsx", change:"added" }] }] }); window.detail.chat.online = false; window.detail.chat.offSince = at(13, 0); return acLoad(); });
    await page.locator("[data-ac-changes]").click();
    await shot(page, "D3-done");
    assert.equal(await page.locator(".ac-reply img").count(), 0);
    await page.locator("[data-ac-link]").click();
    assert.deepEqual(await calls(page, "openUrl"), [["https://chess-app-test.vercel.app/"]]);
    await page.locator("[data-ac-back]").click();
    await page.locator(".ac-row").waitFor();
    await page.close();
  }
  { // The list keeps its rows between refreshes, whatever the words in them.
    const page = await openPage();
    const kept = await page.evaluate(async () => {
      window.fixturePayload.relays[0].forHuman = window.fixturePayload.relays[0].title = `I don't know "why" & <so> on`;
      onPayload(structuredClone(window.fixturePayload));
      const row = document.querySelector("#relaysList .relay-arrival");
      onPayload(structuredClone(window.fixturePayload));
      return { said:document.getElementById("relaysList").innerText, same:row.isConnected };
    });
    assert.match(kept.said, /don't/);
    assert.equal(kept.same, true, "an unchanged list is not rebuilt under the pointer");
    await page.close();
  }
  { // Two chats: one's words, history and errors never reach the other.
    const page = await openPage();
    await page.evaluate(() => {
      window.gates = {};
      const other = { ...window.chat, id:"agc_2", guestName:"Dino Park", unreadCount:0 };
      const line = (id, text) => ({ ...window.detail.messages[0], id, text, reply:"" });
      window.answer = {};
      window.held = new Set();
      const api = async (method, id, input) => {
        window.calls.push([method, id, input]);
        const key = `${method}:${id}${input?.before ? ":before" : ""}`;
        if (window.held.has(key)) await new Promise((resolve) => { (window.gates[key] ||= []).push(resolve); });
        if (method === "agentChats") return { ok:true, result:{ chats:[window.chat, other] } };
        if (method === "agentChatSend") return window.answer.send || { ok:true, result:{} };
        if (method !== "agentChat") return { ok:true, result:{} };
        if (input?.before) return { ok:true, result:{ chat:window.chat, hasMore:false, messages:[line("agm_old", "An old word from Andrew")] } };
        return { ok:true, result:id === "agc_2" ? { chat:other, hasMore:false, messages:[line("agm_d", "Hello from Dino")] } : structuredClone({ ...window.detail, hasMore:true }) };
      };
      window.let = (key) => { window.held.delete(key); for (const go of window.gates[key] || []) go(); window.gates[key] = []; };
      Object.defineProperty(window, "relay", { value:new Proxy(window.relay, { get:(t, k) => k === "agentChat" ? api : t[k] }), configurable:true });
    });
    const history = page.locator("#acHistory");
    // The second chat is opened while the first still loads.
    await page.evaluate(() => { window.held.add("agentChat:agc_1"); acOpen("agc_1"); acOpen("agc_2"); });
    await page.evaluate(() => window.let("agentChat:agc_1"));
    await history.getByText("Hello from Dino").waitFor({ timeout:2000 });
    // Earlier messages: two taps, one page; and left for another chat, none.
    await page.evaluate(() => acOpen("agc_1"));
    await history.getByText("How should the clock feel").waitFor();
    await page.evaluate(() => { window.held.add("agentChat:agc_1:before"); const tap = () => acClick(document.querySelector("[data-ac-earlier]")); tap(); tap(); });
    await page.evaluate(() => window.let("agentChat:agc_1:before"));
    await history.getByText("An old word").first().waitFor();
    assert.equal(await history.getByText("An old word").count(), 1, "a double tap shows the page once");
    await page.evaluate(() => { window.detail.messages.shift(); return acLoad(); });
    assert.equal(await history.getByText("How should the clock feel").count(), 1, "a message pushed out of the newest page stays");
    await page.evaluate(() => { acOpen("agc_2"); });
    await history.getByText("Hello from Dino").waitFor();
    await page.evaluate(() => acOpen("agc_1"));
    await history.getByText("I like the red one").waitFor();
    await page.evaluate(() => { window.held.add("agentChat:agc_1:before"); acClick(document.querySelector("[data-ac-earlier]")); acOpen("agc_2"); });
    await history.getByText("Hello from Dino").waitFor();
    await page.evaluate(() => window.let("agentChat:agc_1:before"));
    await page.waitForTimeout(100);
    assert.doesNotMatch(await history.innerText(), /An old word/, "one person's messages never show in another's chat");
    // Words typed while a message sends stay in the box.
    await page.locator("#acText").fill("First");
    await page.evaluate(() => window.held.add("agentChatSend:agc_2"));
    await page.locator("#acText").press("Enter");
    await page.locator("#acText").fill("First and more");
    await page.evaluate(() => window.let("agentChatSend:agc_2"));
    await page.waitForFunction(() => document.getElementById("acText").value !== "First and more");
    assert.equal(await page.locator("#acText").inputValue(), "and more");
    // A send that fails is said in its own chat.
    await page.evaluate(() => { window.answer.send = { ok:false, error:"Not sent." }; window.held.add("agentChatSend:agc_2"); });
    await page.locator("#acText").press("Enter");
    await page.evaluate(() => { acOpen("agc_1"); window.let("agentChatSend:agc_2"); });
    await page.waitForTimeout(100);
    assert.doesNotMatch(await page.locator("#acNote").innerText(), /Not sent/);
    await page.close();
  }
  if (process.env.RELAY_SHOTS) { // day theme
    const page = await openPage();
    await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    await page.locator(".ac-row").click();
    await page.locator(".ac-card.live").waitFor();
    await shot(page, "D3-day");
    await page.close();
  }
  assert.deepEqual(errors, [], "no page errors");
  console.log("agent chat pill: ok");
} finally { await browser.close(); }
