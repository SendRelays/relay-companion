// Arabic and Hebrew messages read from the right: in the inbox list, the room,
// the composer and the reader. A Latin word or a full stop inside one stays
// where the writer put it, and English beside it is untouched.
// Real renderer, isolated in-memory IPC.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.RELAY_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless:true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? { executablePath:process.env.RELAY_CHROMIUM_EXECUTABLE } : {}) });
const errors = [];
try {
  const page = await browser.newPage({ viewport:{ width:900, height:860 }, reducedMotion:"reduce" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.events = {};
    const relay = (id, threadId, name, words, minutes, extra = {}) => ({ id, threadId, state:"read", relayNotificationKind:"plain_relay", senderName:name, senderEmail:"", title:"", forHuman:words, forAgent:"",
      createdAt:new Date(Date.now() - minutes * 60000).toISOString(), attachments:[], ...extra });
    window.fixture = { account:{ paired:true, userId:"self", name:"Test User", email:"self@example.test", hasSentRelay:true }, ui:{ canDismiss:true, onboardingRequired:false, completedOnboardingVersion:1 },
      features:{ requests:false, todo:false, replyThreads:true }, contacts:[], sent:[], requests:[], chats:[], relays:[
        relay("ar", "room-ar", "Samir", "مرحبا، هل قرأت notes.txt قبل الاجتماع؟ شكرا!", 5),
        relay("letter", "room-letter", "Samir Two", "هذه هي الخطة.\n\n- أولا: الصفحة\n\nAnd one line in English.", 8, { title:"خطة الإطلاق.", forAgent:"x" }),
        relay("group", "room-group", "Jordan Nel", "شكرا!", 9, { recipientGroupId:"grp", recipientGroupName:"Launch" }),
        relay("en", "room-en", "Nadia", "See you at ten.", 12),
      ] };
    const api = { isTestOverlay:true, refresh:async () => structuredClone(window.fixture), refreshSent:async () => ({ items:[] }), contacts:async () => [], groups:async () => ({ ok:true, result:[] }),
      accountInfo:async () => window.fixture.account, agentSurfaces:async () => ({}), setupSnapshot:async () => ({ hosts:[], scannedAt:Date.now() }), canonicalChat:async () => ({ ok:false }) };
    window.relay = new Proxy(api, { get:(target, key) => key in target ? target[key] : String(key).startsWith("on") ? (cb) => { window.events[key] = cb; return () => {}; } : async () => ({ ok:true }) });
  });
  await page.goto(new URL("../overlay/inbox.html", import.meta.url).href);
  await page.waitForFunction(() => !!window.events.onOpenFull);
  await page.evaluate(() => window.events.onOpenFull());
  // Where a word is painted, from its left edge.
  const x = (selector, word) => page.locator(selector).first().evaluate((el, word) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node; (node = walk.nextNode());) {
      const at = node.data.indexOf(word);
      if (at < 0) continue;
      const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + word.length);
      return range.getBoundingClientRect().left;
    }
    throw new Error(`"${word}" is not in ${el.className}`);
  }, word);
  const fromTheRight = async (selector, words, message) => {
    const places = []; for (const word of words) places.push(await x(selector, word));
    assert.deepEqual(places, [...places].sort((a, b) => b - a), `${message}: ${words.join(" ")} at ${places.map(Math.round)}`);
  };

  const row = (thread) => `#relaysList [data-thread="${thread}"] .th-title`;
  await page.locator(row("room-ar")).waitFor();
  await fromTheRight(row("room-ar"), ["مرحبا", "notes"], "the list");
  await fromTheRight(row("room-group"), ["Jordan", "شكرا", "!"], "a sender's Latin name does not turn the message round");
  assert.ok(await x(row("room-en"), "See") < await x(row("room-en"), "ten"), "English reads from the left");

  await page.locator(`#relaysList [data-thread="room-ar"]`).click();
  const bubble = '[data-msg="ar"] .th-text-content';
  await page.locator(bubble).waitFor();
  await fromTheRight(bubble, ["مرحبا", "notes"], "the room");
  assert.ok(await page.locator(bubble).evaluate((el) => {
    const last = document.createRange(); const text = el.querySelector(".th-msg-title").lastChild; last.setStart(text, text.length - 1); last.setEnd(text, text.length);
    const clock = el.querySelector("time").getBoundingClientRect(), end = last.getBoundingClientRect();
    return Math.abs(clock.left - el.getBoundingClientRect().left) < 1 && (clock.right <= end.left || clock.top >= end.bottom - 4);
  }), "the clock is in the free corner, clear of the last word");
  await page.locator("#thQrInput").click();
  await page.keyboard.type("نعم، قرأت notes.txt!");
  await fromTheRight("#thQrInput", ["نعم", "notes", "!"], "what is being typed");

  await page.evaluate(() => openReader("letter", "relays"));
  await page.locator("#readerBody .rd-body p").first().waitFor();
  await fromTheRight("#readerBody .rd-headline", ["خطة", "."], "the letter's title");
  await fromTheRight("#readerBody .rd-body p", ["هذه", "الخطة", "."], "its first paragraph");
  assert.equal(await page.locator("#readerBody .md-list").evaluate((el) => getComputedStyle(el).direction), "rtl", "a list has its bullets on the right");
  const english = "#readerBody .rd-body p:last-child";
  assert.ok(await x(english, "And") < await x(english, "."), "and an English paragraph in it still reads from the left");
  assert.deepEqual(errors, []);
  console.log("right to left: ok");
} finally {
  await browser.close();
}
