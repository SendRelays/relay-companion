// The full window's top row says which cloud AIs can reach Relay, and links
// the setup of the ones that can't (the approved Agents canvas). Run: node test/sessions-cloud.browser.mjs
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

async function openSessions(options, viewport = { width:1440, height:900 }) {
  const page = await browser.newPage({ viewport, screen:viewport, reducedMotion:'reduce' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(fixtureScript(), options);
  await page.goto(new URL('../overlay/inbox.html', import.meta.url).href);
  await page.locator('.tab[data-view="sessions"]').click();
  await page.waitForFunction(() => !!window.events.onOpenFull);
  await page.evaluate(() => window.events.onOpenFull());
  await page.locator('#wideToggle').click();
  await page.locator('.ag-cloud-line').waitFor();
  return page;
}

try {
  // ---- Not set up: a link for each, and Claude's starts You › Your AIs' own Claude step.
  const page = await openSessions({});
  assert.equal(await page.locator('.ag-cloud-line').innerText(), 'Cloud: Add Relay to Claude · Set up ChatGPT');
  await page.locator('[data-sx-cloud-connect="claude"]').click();
  await page.waitForFunction(() => window.calls.some((call) => call[0] === 'connectClaude'));
  await page.close();

  // ---- Claude has it: said, not linked. ChatGPT's setup lives in You › Your AIs.
  const ready = await openSessions({ connected:true });
  assert.equal(await ready.locator('.ag-cloud-line').innerText(), 'Cloud: Claude connected · Set up ChatGPT');
  await ready.locator('[data-sx-cloud-open="chatgpt"]').click();
  await ready.locator('#setupPage').waitFor();
  await ready.close();

  assert.deepEqual(errors, []);
  console.log('cloud AIs in the top row: ok');
} finally {
  await browser.close();
}
