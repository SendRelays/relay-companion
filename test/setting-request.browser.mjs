// An agent's request for the person's Allow brings Relay up, and its card is in
// view whatever is open (2026-12-27: it waited in a pill that had been put away).
// Real renderer in headless Chromium with in-memory IPC. RELAY_PLAYWRIGHT_MODULE
// points at a Playwright module; RELAY_SHOTS=<folder> keeps pictures.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)(process.env.RELAY_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless:true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? { executablePath:process.env.RELAY_CHROMIUM_EXECUTABLE } : {}) });
const errors = [];

function setup(theme) {
  localStorage.setItem("relay.test", "1");
  localStorage.setItem("relayThemeDefaultDark", "1"); localStorage.setItem("relayTheme", theme);
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const account = { paired:true, userId:"usr_self", name:"Shane Acton", email:"shane@example.com", hasSentRelay:true };
  window.calls = []; window.events = {};
  const dana = { contactId:"c_dana", id:"c_dana", relayUserId:"usr_dana", name:"Dana Reyes", email:"dana@example.com" };
  const relays = Array.from({ length:30 }, (_, n) => ({ id:`relay-${n}`, relayId:`relay-${n}`, direction:"inbound", state:"read", kind:"message", relayNotificationKind:"plain_relay", title:"", forHuman:`Message ${n} from Dana about the watering plan`, forAgent:"", senderUserId:"usr_dana", senderName:dana.name, senderEmail:dana.email, createdAt:ago(n * 7), attachments:[] }));
  window.payload = (pending = [], changes = []) => ({ account, ui:{ soundsMuted:true, canDismiss:true, onboardingRequired:false, completedOnboardingVersion:1, theme }, settings:{ pending, changes }, features:{ requests:true, sessionBoards:true, fullAppExpand:true }, contacts:[dana], contactsKnown:true, sent:[], requests:[], chats:[], groups:[], relays });
  const api = {
    isTestOverlay:true, refresh:async () => window.payload(), refreshSent:async () => ({ items:[] }), contacts:async () => [dana], groups:async () => ({ ok:true, result:[] }), rendererReady:() => { window.ready = true; }, accountInfo:async () => ({ ...account, version:"0.1.700" }),
    answerSettingChange:async (...args) => { window.calls.push(["answerSettingChange", ...args]); return { ok:!window.failUndo }; },
    canonicalChat:async () => ({ ok:false }), sessionsOverview:async () => ({ ok:true, result:{ now:{ needsMe:[], alerts:[], working:[], done:[] }, today:[], trail:[], unboarded:[], boards:[], invitations:[] } }),
  };
  window.relay = new Proxy(api, { get:(t, k) => k in t ? t[k] : String(k).startsWith("on") ? (cb) => { window.events[k] = cb; return () => {}; } : async (...args) => { window.calls.push([String(k), ...args]); return { ok:true }; } });
  window.request = { id:"set_1", setting:"claude_session_messages", label:"Messages between Claude sessions", type:"boolean", value:true, valueLabel:"on", requestedBy:"Claude Code", note:"Claude will then deliver messages from other sessions and programs on this computer to every Claude session here, including ones that skip permission prompts." };
}
async function open({ width = 344, height = 600, theme = "dark" } = {}) {
  const page = await browser.newPage({ viewport:{ width, height }, screen:{ width:1440, height:900 }, reducedMotion:"reduce" });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  await page.addInitScript(setup, theme);
  await page.goto(new URL("../overlay/inbox.html", import.meta.url).href);
  await page.waitForFunction(() => window.ready && window.events.onOpenFull);
  await page.evaluate(() => { onPayload(window.payload()); });
  return page;
}
const shows = (page) => page.evaluate(() => window.calls.filter(([name]) => name === "guideShow").length);
const ask = (page) => page.evaluate(() => { onPayload(window.payload([window.request])); });
const settle = (page) => page.waitForTimeout(350);
const shot = async (page, name) => { if (process.env.RELAY_SHOTS) await page.screenshot({ path:`${process.env.RELAY_SHOTS}/request-${name}.png` }); };
/** The Allow button is what a click at its middle would hit. */
const pressable = (page) => page.evaluate(() => {
  const button = document.querySelector('[data-setting-request="set_1"][data-allow="1"]');
  const box = button?.getBoundingClientRect();
  return Boolean(box?.width && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === button);
});

try {
  { // Folded or put away: it comes up once, not again on every refresh.
    const page = await open();
    assert.equal(await shows(page), 0);
    await ask(page); await settle(page);
    assert.equal(await shows(page), 1);
    assert.equal(await page.evaluate(() => document.querySelector(".card").classList.contains("collapsed")), false);
    assert.equal(await pressable(page), true);
    await shot(page, "small");
    await ask(page); await settle(page);
    assert.equal(await shows(page), 1, "putting Relay away afterwards is respected");
    await page.locator('[data-setting-request="set_1"][data-allow="1"]').click();
    assert.deepEqual(await page.evaluate(() => window.calls.find(([name]) => name === "answerSettingRequest")), ["answerSettingRequest", "set_1", true]);
    assert.equal(await page.locator(".setting-request").count(), 0);
  }
  { // In a list scrolled down, and in a chat.
    const page = await open({ theme:"light" });
    await page.evaluate(() => window.events.onOpenFull()); await settle(page);
    await page.evaluate(() => { document.getElementById("scroll").scrollTop = 500; });
    await ask(page); await settle(page);
    assert.equal(await pressable(page), true, "a scrolled list");
    const row = page.locator("#relaysView").getByText("Dana Reyes").first();
    if (await row.count()) { await row.click(); await settle(page); await settle(page); }
    await shot(page, "chat");
    assert.equal(await pressable(page), true, "an open chat");
  }
  { // A yes in the conversation already changed it: the notice, with Undo.
    const page = await open();
    const notice = (id) => page.evaluate((id) => { onPayload(window.payload([], [{ ...window.request, note:"Claude now delivers messages from other sessions and programs on this computer to every Claude session here, including ones that skip permission prompts.", id, before:"", changedAt:new Date().toISOString() }])); }, id);
    await notice("chg_1"); await settle(page);
    assert.equal(await shows(page), 1, "it brings Relay up");
    assert.match(await page.locator(".setting-request").innerText(), /Messages between Claude sessions turned on\.[\s\S]*Claude Code said you agreed/);
    await shot(page, "changed");
    await page.evaluate(() => { window.failUndo = true; });
    await page.locator('[data-setting-change="chg_1"][data-undo]').click();
    await page.getByText("Relay couldn’t undo this. Try again.").waitFor();
    await page.evaluate(() => { window.failUndo = false; });
    await page.locator('[data-setting-change="chg_1"][data-undo]').click(); await settle(page);
    assert.equal(await page.locator(".setting-request").count(), 0);
    await notice("chg_2"); await settle(page);
    await page.locator('[data-setting-change="chg_2"]:not([data-undo])').click(); await settle(page);
    assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name === "answerSettingChange").at(-1)), ["answerSettingChange", "chg_2", false]);
  }
  { // The full window.
    const page = await open({ width:1440, height:900 });
    await page.evaluate(() => { window.events.onOpenFull(); setAppExpanded(true); }); await settle(page);
    await ask(page); await settle(page);
    await shot(page, "wide");
    assert.equal(await pressable(page), true, "the full window");
    await page.evaluate(() => { activeView = "sessions"; commitNavigation(); }); await settle(page);
    await shot(page, "wide-agents");
    assert.equal(await pressable(page), true, "the full window's Agents page");
    const [page_, scroll] = await page.evaluate(() => ["sessionsView", "scroll"].map((id) => document.getElementById(id).getBoundingClientRect().bottom));
    assert.ok(page_ <= scroll + 1, "the bottom of the Agents page stays reachable");
  }
  assert.deepEqual(errors, []);
  console.log("setting request: ok");
} finally { await browser.close(); }
