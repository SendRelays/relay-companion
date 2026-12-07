// The Agents page tells the person whether their cloud sessions can join
// these boards, and helps them add Relay to their Claude account when they
// cannot (Shane, 2026-11-30). Run: node test/sessions-cloud.browser.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.RELAY_PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless:true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? {executablePath:process.env.RELAY_CHROMIUM_EXECUTABLE} : {}) });
const errors = [];

function fixtureScript() {
  return ({ connected = false } = {}) => {
    const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
    const session = (id, extra = {}) => ({ memberId:id, label:`Session ${id}`, provider:'claude', placement:'local', state:'working', branch:'main', sharesCheckout:false,
      overviewLine:'Adding the Sessions tab', lastActivityAt:ago(2), intents:[], boardId:'brd_relay', boardName:'relay', endeavour:'Relay', ...extra });
    const connector = { id:'dev_mcp', surface:'claude', kind:'connector', name:'Claude', createdAt:ago(60), lastUsedAt:ago(5) };
    window.setupState = { hosts:[], connections: connected ? [connector] : [] };
    window.connectAfterClick = () => { window.setupState = { ...window.setupState, connections:[connector], claudeConnector:{ started:true } }; };
    window.fixture = {
      overview:{ generatedAt:ago(0), dayStart:ago(600), now:{ needsMe:[], alerts:[], working:[session('m_work')], done:[] }, today:[],
        boards:[{ boardId:'brd_relay', name:'relay', key:'repo:github.com/SendRelays/relay', kind:'repo', endeavour:'Relay', live:1, sessions:1, updatedAt:ago(1) }],
        trail:[], unboarded:[] },
    };
    window.calls = [];
    window.events = {};
    window.fixturePayload = { account:{paired:true,userId:'usr_self',name:'Preview Person',email:'preview@example.com',hasSentRelay:true},
      ui:{canDismiss:true,onboardingRequired:false,completedOnboardingVersion:1}, features:{ sessionBoards:true, fullAppExpand:true },
      relays:[], sent:[], requests:[], chats:[] };
    const api = {
      isTestOverlay:true,
      refresh:async()=>structuredClone(window.fixturePayload),
      refreshSent:async()=>({items:[]}), contacts:async()=>[], groups:async()=>({ok:true,result:[]}),
      accountInfo:async()=>structuredClone(window.fixturePayload.account), agentSurfaces:async()=>({}),
      openUrl:()=>{},
      sessionsOverview:async()=>({ok:true,result:structuredClone(window.fixture.overview)}),
      setupSnapshot:async(userId)=>{ window.calls.push(['snapshot', userId]); return structuredClone(window.setupState); },
      setupConnectClaude:async(userId)=>{
        window.calls.push(['connectClaude', userId]);
        window.setupState = { ...window.setupState, claudeConnector:{ started:true } };
        return structuredClone(window.setupState);
      },
    };
    window.relay = new Proxy(api,{get:(target,key)=>{
      if(key in target) return target[key];
      if(String(key).startsWith('on')) return callback=>{window.events[key]=callback;return ()=>{};};
      return async()=>({ok:true});
    }});
  };
}

async function openSessions(options, viewport = { width:1100, height:860 }) {
  const page = await browser.newPage({ viewport, screen:viewport, reducedMotion:'reduce' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(fixtureScript(), options);
  await page.goto(new URL('../overlay/inbox.html', import.meta.url).href);
  await page.locator('.tab[data-view="sessions"]').click();
  await page.locator('#sessionsBody .sx-cloud').waitFor({ state:'attached' });
  // Not set up, the card is folded to one line at the top of the feed: open it.
  const fold = page.locator('[data-sx-details="cloud"] > summary');
  if (await fold.count()) await fold.click();
  return page;
}

try {
  // ---- Not set up: said plainly, with the step to fix it.
  const page = await openSessions({});
  let card = await page.locator('#sessionsBody .sx-cloud').innerText();
  assert.match(card, /Not set up\./);
  assert.match(card, /can.t see or join these boards until Relay is connected to your Claude account/);
  assert.match(card, /ChatGPT chats can.t read or send your Relays/);
  assert.match(card, /Codex cloud tasks, Gemini and Grok can.t connect to Relay yet/);
  assert.equal(await page.locator("[data-sx-cloud-open=\"chatgpt\"]").count(), 1, "ChatGPT has a setup button");
  if (process.env.RELAY_SCREENSHOT_DIR) await page.locator('#sessionsBody .sx-cloud').screenshot({ path:`${process.env.RELAY_SCREENSHOT_DIR}/sessions-cloud-not-set-up.png` });

  // ---- The button starts You › Your AIs' own Claude step, then shows what to click there.
  await page.locator('[data-sx-cloud-connect="claude"]').click();
  await page.waitForFunction(() => window.calls.some((call) => call[0] === 'connectClaude'));
  await page.locator('#sessionsBody .sx-cloud [data-sx-cloud-check]').waitFor();
  card = await page.locator('#sessionsBody .sx-cloud').innerText();
  assert.match(card, /Relay is filled in there\. Now:/);
  if (process.env.RELAY_SCREENSHOT_DIR) await page.locator('#sessionsBody .sx-cloud').screenshot({ path:`${process.env.RELAY_SCREENSHOT_DIR}/sessions-cloud-waiting.png` });

  // ---- Once Claude has it, the card says so.
  await page.evaluate(() => window.connectAfterClick());
  await page.locator('[data-sx-cloud-check]').click();
  await page.locator('#sessionsBody .sx-cloud.ok').waitFor();
  card = await page.locator('#sessionsBody .sx-cloud').innerText();
  assert.match(card, /Claude Code sessions in the cloud can join these boards/);
  assert.equal(await page.locator('[data-sx-cloud-connect]').count(), 0);
  if (process.env.RELAY_SCREENSHOT_DIR) await page.locator('#sessionsBody .sx-cloud').screenshot({ path:`${process.env.RELAY_SCREENSHOT_DIR}/sessions-cloud-connected.png` });
  // ChatGPT's setup lives in You › Your AIs: the button opens it there.
  await page.locator('[data-sx-cloud-open="chatgpt"]').click();
  await page.locator('#setupPage').waitFor();
  await page.close();

  // ---- Already connected: a single quiet line.
  const ready = await openSessions({ connected:true });
  assert.equal(await ready.locator('#sessionsBody .sx-cloud.ok').count(), 1);
  await ready.close();

  assert.deepEqual(errors, []);
  console.log('sessions cloud card: ok');
} finally {
  await browser.close();
}
