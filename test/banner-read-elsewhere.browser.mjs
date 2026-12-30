// A banner waits on screen until the person is back at the machine, so its
// message can be read on a phone or the web first. A banner left with nothing
// to show must leave, not stand there as a blank card (Shane, 2026-12-30).
// Real renderer, mocked IPC.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.RELAY_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? { executablePath: process.env.RELAY_CHROMIUM_EXECUTABLE } : {}) });

async function openBanner(senders, { ghost = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 960, height: 820 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(8000);
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  await page.addInitScript((senders) => {
    window.events = {};
    window.calls = { attentionDone: [], notifDone: 0 };
    const now = new Date().toISOString();
    window.rows = senders.map((name) => {
      const key = name.toLowerCase();
      return { id: `relay_${key}`, threadId: `relay_${key}`, kind: "message", relayNotificationKind: "plain_relay", title: "",
        forHuman: `hello from ${name}`, forAgent: "", senderName: `${name} Tester`, senderEmail: `${key}@example.com`,
        createdAt: now, state: "unread", unread: true, source: { host: "relay-preview", clientVersion: "0.1.636" } };
    });
    window.fixture = { account: { paired: true, userId: "self", name: "Shane Acton", email: "shane@example.com", hasSentRelay: true },
      ui: { canDismiss: true, onboardingRequired: false, completedOnboardingVersion: 1, soundsMuted: true },
      features: { requests: true }, requests: [], chats: [], outbox: [], relays: [], sent: [],
      contacts: senders.map((name) => ({ id: `c_${name}`, name: `${name} Tester`, email: `${name.toLowerCase()}@example.com`, source: "manual" })) };
    const api = { isTestOverlay: true, refresh: async () => structuredClone(window.fixture), refreshSent: async () => ({ items: [] }),
      contacts: async () => window.fixture.contacts, groups: async () => ({ ok: true, result: [] }), accountInfo: async () => window.fixture.account, agentSurfaces: async () => ({}),
      attentionDone: (done) => { window.calls.attentionDone.push(done); }, notifDone: () => { window.calls.notifDone += 1; } };
    window.relay = new Proxy(api, { get: (target, key) => key in target ? target[key] : String(key).startsWith("on") ? (callback) => { window.events[key] = callback; return () => {}; } : async () => ({ ok: true }) });
    // Main's order after another device reads a message: only a new inbox.
    window.readElsewhere = (id) => {
      window.fixture.relays = window.fixture.relays.map((row) => row.id === id ? { ...row, unread: false, state: "read" } : row);
      window.events.onInbox(structuredClone(window.fixture));
    };
  }, senders);
  await page.goto(new URL("../overlay/inbox.html", import.meta.url).href);
  await page.waitForFunction(() => !!window.events.onNewRelay && !!window.events.onInbox);
  await page.waitForTimeout(300);
  await page.evaluate((ghost) => {
    if (ghost) resetOffstage(); else foldToPill();
    window.fixture.relays = window.rows;
    window.events.onInbox(structuredClone(window.fixture));
    // Nobody is at the machine: the dwell never starts by itself.
    window.events.onNewRelay(window.rows, { ghost, sequential: true, holdUntilPresent: true });
  }, ghost);
  await page.waitForFunction((count) => peeking && document.querySelectorAll(".relay-arrival").length === count, senders.length);
  return page;
}

try {
  {
    const page = await openBanner(["Andrew"]);
    await page.evaluate(() => window.readElsewhere("relay_andrew"));
    await page.waitForFunction(() => collapsed && !peeking);
    assert.deepEqual(await page.evaluate(() => window.calls.attentionDone), [{ ids: ["relay_andrew"], dwelled: false, interacted: false }],
      "main is told the banner is over, so the next message is not held behind it");
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  {
    const page = await openBanner(["Andrew"], { ghost: true });
    await page.evaluate(() => window.readElsewhere("relay_andrew"));
    await page.waitForFunction(() => window.calls.notifDone === 1 && cardEl.classList.contains("offstage"));
    assert.equal(await page.evaluate(() => window.calls.attentionDone.length), 1, "a banner over a dismissed pill fades and reports once");
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  {
    const page = await openBanner(["Andrew", "Sven"]);
    const before = await page.evaluate(() => H.t);
    await page.evaluate(() => window.readElsewhere("relay_andrew"));
    await page.waitForFunction(() => document.querySelectorAll(".relay-arrival").length === 1);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => peeking), true, "a banner with another unread message stays");
    assert.ok(await page.evaluate(() => H.t) < before, "and shrinks to what is left");
    assert.equal(await page.evaluate(() => window.calls.attentionDone.length), 0);
    await page.evaluate(() => window.readElsewhere("relay_sven"));
    await page.waitForFunction(() => collapsed && !peeking);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  {
    const page = await openBanner(["Andrew"]);
    const field = page.locator(".qr-banner .th-rich-composer");
    await field.click();
    await page.keyboard.type("on my way");
    await page.evaluate(() => window.readElsewhere("relay_andrew"));
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => peeking), true, "a reply being typed keeps the banner");
    assert.match(await field.evaluate((el) => String(el.value || el.textContent)), /on my way/, "and its words");
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  {
    // An arrival that beats its own payload still waits for its words.
    const page = await openBanner(["Andrew"]);
    await page.evaluate(() => {
      foldToPill();
      window.fixture.relays = [];
      window.events.onInbox(structuredClone(window.fixture));
      window.calls.attentionDone.length = 0;
      window.events.onNewRelay([window.rows[0]], { sequential: true, holdUntilPresent: true });
    });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => peeking), true, "a banner that has shown nothing yet is not closed");
    assert.equal(await page.evaluate(() => window.calls.attentionDone.length), 0);
    await page.evaluate(() => { window.fixture.relays = window.rows; window.events.onInbox(structuredClone(window.fixture)); });
    await page.locator(".relay-arrival").waitFor();
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  console.log("banner read elsewhere: ok");
} finally {
  await browser.close();
}
