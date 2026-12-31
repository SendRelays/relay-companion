// The card that offers session boards, once (Shane, 2026-12-29), and its switch
// in You. Real renderer in headless Chromium with in-memory IPC.
// RELAY_PLAYWRIGHT_MODULE points at a Playwright module; RELAY_SHOTS=<folder>
// keeps pictures.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)(process.env.RELAY_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless:true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? { executablePath:process.env.RELAY_CHROMIUM_EXECUTABLE } : {}) });
const errors = [];

function setup({ theme, features = {}, ui = {} }) {
  window.given = { features, ui };
  localStorage.setItem("relay.test", "1");
  localStorage.setItem("relayThemeDefaultDark", "1"); localStorage.setItem("relayTheme", theme);
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  const account = { paired:true, userId:"usr_self", name:"Shane Acton", email:"shane@example.com", hasSentRelay:true };
  window.calls = []; window.events = {};
  const dana = { contactId:"c_dana", id:"c_dana", relayUserId:"usr_dana", name:"Dana Reyes", email:"dana@example.com" };
  const relays = Array.from({ length:6 }, (_, n) => ({ id:`relay-${n}`, relayId:`relay-${n}`, direction:"inbound", state:"read", kind:"message", relayNotificationKind:"plain_relay", title:"", forHuman:`Message ${n} from Dana about the watering plan`, forAgent:"", senderUserId:"usr_dana", senderName:dana.name, senderEmail:dana.email, createdAt:ago(n * 7), attachments:[] }));
  window.payload = (features = window.given?.features || {}, ui = window.given?.ui || {}) => ({ account, ui:{ soundsMuted:true, canDismiss:true, onboardingRequired:false, completedOnboardingVersion:1, theme, ...ui }, settings:{ pending:[], changes:[] }, features:{ requests:true, fullAppExpand:true, sessionBoards:false, sessionBoardsOffered:true, sessionBoardsAsk:true, ...features }, contacts:[dana], contactsKnown:true, sent:[], requests:[], chats:[], groups:[], relays });
  const api = {
    isTestOverlay:true, refresh:async () => window.payload(), refreshSent:async () => ({ items:[] }), contacts:async () => [dana], groups:async () => ({ ok:true, result:[] }), rendererReady:() => { window.ready = true; }, accountInfo:async () => ({ ...account, version:"0.1.700" }),
    boardsIntroReady:async () => { window.calls.push(["boardsIntroReady"]); const raise = !window.raised; window.raised = true; return raise; },
    boardsIntroEvent:(name) => { window.calls.push(["boardsIntroEvent", name]); },
    setSessionBoards:async (on, from) => { window.calls.push(["setSessionBoards", on, from]); return window.fail ? { ok:false, sessionBoards:!on } : { ok:true, sessionBoards:on }; },
    boardsWelcomed:async (opened) => { window.calls.push(["boardsWelcomed", opened]); return { ok:true }; },
    openUrl:(url) => { window.calls.push(["openUrl", url]); },
    canonicalChat:async () => ({ ok:false }), sessionsOverview:async () => ({ ok:true, result:{ now:{ needsMe:[], alerts:[], working:[], done:[] }, today:[], trail:[], unboarded:[], boards:[], invitations:[] } }),
  };
  window.relay = new Proxy(api, { get:(t, k) => k in t ? t[k] : String(k).startsWith("on") ? (cb) => { window.events[k] = cb; return () => {}; } : async (...args) => { window.calls.push([String(k), ...args]); return { ok:true }; } });
}
async function open({ width = 344, height = 600, theme = "dark", features, ui, motion = "reduce" } = {}) {
  const page = await browser.newPage({ viewport:{ width, height }, screen:{ width:1440, height:900 }, reducedMotion:motion });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  await page.addInitScript(setup, { theme, features, ui });
  await page.goto(new URL("../overlay/inbox.html", import.meta.url).href);
  await page.waitForFunction(() => window.ready && window.events.onOpenFull);
  await page.evaluate(() => { onPayload(window.payload()); });
  await page.waitForTimeout(400);
  return page;
}
const settle = (page) => page.waitForTimeout(350);
const shot = async (page, name) => { if (process.env.RELAY_SHOTS) await page.screenshot({ path:`${process.env.RELAY_SHOTS}/boards-${name}.png` }); };
const calls = (page, name) => page.evaluate((name) => window.calls.filter(([call]) => call === name), name);
const agentsTab = (page) => page.evaluate(() => !document.querySelector('[data-view="sessions"]').classList.contains("gone"));
const card = "#boardsIntro .bi";

try {
  { // A folded pill opens on the card, once. Turn on answers, and the tab appears.
    const page = await open();
    assert.equal(await page.evaluate(() => document.querySelector(".card").classList.contains("collapsed")), false, "it opened");
    assert.equal(await page.locator(card).isVisible(), true);
    assert.match(await page.locator(card).innerText(), /Your agents can talk to each other[\s\S]*Turn it on[\s\S]*Not now[\s\S]*What Relay saves/);
    assert.ok((await calls(page, "boardsIntroEvent")).length >= 1, "being seen is counted");
    assert.deepEqual(await page.evaluate(() => {
      const [a, b] = [document.querySelector("#boardsIntro"), document.querySelector(".card")].map((el) => el.getBoundingClientRect());
      return [a.width === b.width, a.height === b.height, document.querySelector("#scroll").inert];
    }), [true, true, true], "it takes the whole pill, and nothing under it can be reached");
    assert.equal(await page.evaluate(() => { const at = document.querySelector("#closeX").getBoundingClientRect(); return Boolean(document.elementFromPoint(at.x + 8, at.y + 8)?.closest("#closeX")); }), true, "the pill can still be put away");
    assert.equal(await agentsTab(page), false);
    await shot(page, "small-dark");
    await page.locator("[data-boards-details]").click(); await settle(page);
    assert.match(await page.locator(card).innerText(), /folders and files they work in[\s\S]*contacts can’t see it[\s\S]*wake a session/, "what is kept is said before the answer");
    assert.ok(await page.evaluate(() => document.querySelector("[data-boards-privacy]").getBoundingClientRect().bottom <= document.querySelector(".card").getBoundingClientRect().bottom), "opening it brings it into view");
    await shot(page, "small-details");
    await page.locator("[data-boards-privacy]").click();
    assert.deepEqual(await calls(page, "openUrl"), [["openUrl", "/privacy"]]);

    await page.evaluate(() => { window.fail = true; });
    await page.locator('[data-boards-answer="1"]').click(); await settle(page);
    assert.match(await page.locator(card).innerText(), /didn’t go through/, "a failure keeps the card");
    await page.evaluate(() => { window.fail = false; });
    await page.locator('[data-boards-answer="1"]').click(); await settle(page);
    assert.deepEqual((await calls(page, "setSessionBoards")).at(-1), ["setSessionBoards", true, "card"]);
    assert.match(await page.locator(card).innerText(), /They’re connected/);
    assert.equal(await agentsTab(page), true);
    await shot(page, "small-on");
    await page.locator("[data-boards-open]").click(); await settle(page);
    assert.equal(await page.evaluate(() => activeView), "sessions");
    assert.deepEqual(await page.evaluate(() => [document.querySelector("#scroll").inert, document.querySelector(".card").classList.contains("boards-launch")]), [false, false], "the pill is theirs again");
    assert.equal(await page.locator(card).count(), 0);
  }
  { // Not now is an answer: the card goes and nothing is turned on.
    const page = await open({ theme:"light" });
    await shot(page, "small-light");
    await page.locator('[data-boards-answer="0"]').click(); await settle(page);
    assert.deepEqual(await calls(page, "setSessionBoards"), [["setSessionBoards", false, "card"]]);
    assert.equal(await page.locator(card).count(), 0);
    assert.equal(await agentsTab(page), false);
  }
  { // Without a connection "Not now" still gives the pill back; the next start asks again.
    const page = await open();
    await page.evaluate(() => { window.fail = true; });
    await page.locator('[data-boards-answer="0"]').click(); await settle(page);
    assert.deepEqual(await calls(page, "setSessionBoards"), [["setSessionBoards", false, "card"]]);
    await page.evaluate(() => onPayload(window.payload())); await settle(page);
    assert.equal(await page.locator(card).count(), 0, "a refresh does not bring it back");
    assert.deepEqual(await page.evaluate(() => [document.querySelector("#scroll").inert, payload.features.sessionBoardsAsk]), [false, true], "the inbox is theirs, and the answer is not made up");
    await page.reload();
    await page.waitForFunction(() => window.ready && window.events.onOpenFull);
    await page.evaluate(() => onPayload(window.payload())); await settle(page);
    assert.equal(await page.locator(card).isVisible(), true, "asked again next start");
  }
  { // Allowing an agent's request to turn boards on is the answer: the launch does not ask it again.
    const page = await open();
    const asks = () => page.evaluate(() => onPayload({ ...window.payload(), settings:{ pending:[{ id:"req_boards", setting:"session_boards", label:"Session boards", type:"boolean", value:true, valueLabel:"on", requestedBy:"Codex" }], changes:[] } }));
    await asks(); await settle(page);
    await page.locator('[data-setting-request="req_boards"][data-allow="1"]').click();
    await page.evaluate(() => onPayload(window.payload())); await settle(page);
    assert.equal(await page.locator("#boardsIntro").isVisible(), false, "not while the account is being told");
    await page.evaluate(() => onPayload(window.payload({ sessionBoards:true, sessionBoardsAsk:false }))); await settle(page);
    assert.deepEqual([await page.locator("#boardsIntro").isVisible(), await agentsTab(page)], [false, true]);
  }
  { // Put away with a chat open, Relay does not come up: the launch could not be seen there.
    const page = await open({ features:{ sessionBoardsAsk:false } });
    await page.evaluate(() => { window.events.onOpenFull(); }); await settle(page);
    await page.locator("#relaysList .relay-arrival").first().click(); await settle(page);
    await page.evaluate(() => { document.querySelector(".card").classList.add("offstage"); });
    await page.evaluate(() => onPayload(window.payload({ sessionBoardsAsk:true }))); await settle(page);
    assert.equal((await calls(page, "boardsIntroReady")).length, 0, "and the one time is not used up");
  }
  { // From the keyboard: letters stay out of the inbox underneath, and a failure keeps your place.
    const page = await open();
    await page.keyboard.type("dana"); await settle(page);
    assert.equal(await page.evaluate(() => chatSearch.open), false, "no search opens under the launch");
    await page.evaluate(() => { window.fail = true; });
    await page.locator('[data-boards-answer="1"]').focus();
    await page.keyboard.press("Enter"); await settle(page);
    assert.match(await page.locator(card).innerText(), /didn’t go through/);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("data-boards-answer")), "1", "the same button, ready to press again");
    await page.locator('[data-boards-answer="1"]').click(); await settle(page);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector("#boardsIntro :focus-visible"))), false, "a click draws no ring");
  }
  { // Someone who had boards already: nothing to turn on, straight to Agents, once.
    const had = { sessionBoards:true, sessionBoardsAsk:false, sessionBoardsWelcome:true };
    const page = await open({ features:had });
    const text = await page.locator(card).innerText();
    assert.match(text, /Your agents can talk to each other[\s\S]*See them in Agents[\s\S]*Done[\s\S]*What Relay saves/);
    assert.doesNotMatch(text, /Turn it on|Not now/);
    assert.deepEqual(new Set((await calls(page, "boardsIntroEvent")).map(([, name]) => name)), new Set(["welcome_shown"]));
    await shot(page, "had-dark");
    await page.locator("[data-boards-open]").click(); await settle(page);
    assert.equal(await page.evaluate(() => activeView), "sessions");
    assert.deepEqual(await calls(page, "boardsWelcomed"), [["boardsWelcomed", true]]);
    assert.deepEqual(await calls(page, "setSessionBoards"), [], "their setting is not touched");
    await page.evaluate(() => onPayload(window.payload())); await settle(page);
    assert.equal(await page.locator(card).count(), 0, "gone even before the account answers");
    const light = await open({ features:had, theme:"light" });
    await shot(light, "had-light");
    await light.locator("[data-boards-close]").click(); await settle(light);
    assert.deepEqual(await calls(light, "boardsWelcomed"), [["boardsWelcomed", false]]);
    assert.equal(await light.locator(card).count(), 0);
  }
  { // The switch in You, both ways.
    const page = await open({ features:{ sessionBoardsAsk:false } });
    assert.equal(await page.locator(card).count(), 0, "someone who answered is not asked");
    assert.equal((await calls(page, "boardsIntroReady")).length, 0);
    await page.evaluate(() => { window.events.onOpenFull(); activeView = "settings"; commitNavigation(); }); await settle(page);
    const row = page.locator("#sessionBoardsRow");
    assert.match(await row.innerText(), /Session boards\s+Off\. Nothing about your sessions is sent\./);
    await row.scrollIntoViewIfNeeded();
    await shot(page, "settings");
    await row.locator('[role="switch"]').click(); await settle(page);
    assert.deepEqual(await calls(page, "setSessionBoards"), [["setSessionBoards", true, "settings"]]);
    assert.equal(await agentsTab(page), true);
    assert.match(await row.innerText(), /see each other’s work/);
    await row.locator('[role="switch"]').click(); await settle(page);
    assert.equal(await agentsTab(page), false);
  }
  { // An older server offers neither the card nor the switch; setup comes first.
    const old = await open({ features:{ sessionBoardsAsk:false, sessionBoardsOffered:false } });
    await old.evaluate(() => { window.events.onOpenFull(); activeView = "settings"; commitNavigation(); }); await settle(old);
    assert.equal(await old.locator("#sessionBoardsRow").count(), 0);
    // An open agent's request is answered first, and a folded pill is just the pill.
    const asked = await open();
    await asked.evaluate(() => { onPayload({ ...window.payload(), settings:{ pending:[{ id:"req_1", setting:"play_sounds", label:"sounds", type:"boolean", valueLabel:"on", requestedBy:"Codex" }], changes:[] } }); }); await settle(asked);
    assert.equal(await asked.locator("#boardsIntro").isVisible(), false);
    await asked.evaluate(() => onPayload(window.payload())); await settle(asked);
    assert.equal(await asked.locator(card).isVisible(), true);
    await asked.evaluate(() => { document.querySelector(".card").classList.add("collapsed"); });
    assert.equal(await asked.locator("#boardsIntro").isVisible(), false);
    const setupFirst = await open({ ui:{ onboardingRequired:true, completedOnboardingVersion:0 } });
    assert.equal((await calls(setupFirst, "boardsIntroReady")).length, 0, "setup is not interrupted");
  }
  { // It plays once when first seen, and polling does not start it over.
    const page = await open({ motion:"no-preference" });
    const says = () => page.evaluate(() => [...document.querySelectorAll("#boardsIntro .bi-say")].map((row) => Number(getComputedStyle(row).opacity) > .9));
    await shot(page, "motion-1");
    assert.equal((await says()).at(-1), false, "the last line has not been said yet");
    await page.waitForTimeout(1300); await shot(page, "motion-2");
    await page.waitForTimeout(2200);
    await page.evaluate(() => onPayload(window.payload())); await settle(page);
    assert.deepEqual(await says(), [true, true, true]);
  }
  { // The full window.
    const page = await open({ width:1440, height:900 });
    await page.evaluate(() => { window.events.onOpenFull(); setAppExpanded(true); }); await settle(page);
    assert.equal(await page.locator(card).isVisible(), true);
    await shot(page, "wide");
  }
  { // The full window with a chat open beside the list: it waits, and typing goes on.
    const page = await open({ width:1440, height:900, features:{ sessionBoardsAsk:false } });
    await page.evaluate(() => { window.events.onOpenFull(); setAppExpanded(true); }); await settle(page);
    const ask = () => page.evaluate(() => onPayload(window.payload({ sessionBoardsAsk:true })));
    const launched = () => page.locator("#boardsIntro").isVisible();
    await page.locator("#relaysList .relay-arrival").first().click(); await settle(page);
    await page.keyboard.type("Half a sen");
    await ask(); await settle(page);
    await page.keyboard.type("tence");
    assert.deepEqual([await launched(), await page.evaluate(() => document.querySelector("#thQrInput").value)], [false, "Half a sentence"]);
    await page.evaluate(() => openChatSearch()); await settle(page);
    await page.locator("#thBack").evaluate((back) => back.click()); await settle(page);
    assert.equal(await launched(), false, "a search is not covered either");
    await page.keyboard.type("dan");
    assert.equal(await page.locator("#chatSearchInput").inputValue(), "dan");
    await page.evaluate(() => closeChatSearch()); await settle(page);
    assert.equal(await launched(), true, "with the inbox alone it is asked");
  }
  assert.deepEqual(errors, []);
  console.log("boards intro: ok");
} finally { await browser.close(); }
