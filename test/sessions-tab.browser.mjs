// The Sessions tab: the person's own AI sessions on their boards, in the
// small card and in the expanded app. Real renderer in headless Chromium,
// in-memory IPC; never touches an installed app or account.
// Run with RELAY_PLAYWRIGHT_MODULE pointing at an installed Playwright module.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.RELAY_PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless:true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? {executablePath:process.env.RELAY_CHROMIUM_EXECUTABLE} : {}) });
const errors = [];

function fixtureScript() {
  return ({ sessionBoards = true, empty = false } = {}) => {
    const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
    const receipt = (extra = {}) => ({ accepted:true, delivered:true, seen:false, acted:false, targetState:'working', wake:'Delivered at its next tool call.', ...extra });
    const intent = (id, extra = {}) => ({ intentId:id, threadId:null, goal:'Add the Sessions tab', paths:['packages/companion/overlay/**'], interfaces:['sessionsOverview(tz)'], state:'active', updatedAt:ago(3), ...extra });
    const session = (id, extra = {}) => ({ memberId:id, label:`Session ${id}`, provider:'claude', placement:'local', state:'working', branch:'main', sharesCheckout:false,
      overviewLine:'Adding the Sessions tab to the desktop app', lastActivityAt:ago(2), intents:[], boardId:'brd_relay', boardName:'relay', endeavour:'Relay', ...extra });
    const evil = '<img src=x onerror="window.__xss=1">';
    window.fixture = {
      overview: empty ? { generatedAt:ago(0), dayStart:ago(600), now:{needsMe:[],alerts:[],working:[],done:[]}, today:[], boards:[], trail:[], unboarded:[] } : {
        generatedAt:ago(0), dayStart:ago(600),
        now:{
          needsMe:[session('m_ask', { state:'needs_input', reasons:['question'], pendingQuestion:'Should I drop the old table now?\nOr wait a release?', provider:'codex', placement:'cloud' })],
          alerts:[{ noteId:'nt_alert', from:'Session m_a', to:'Session m_b', toMemberId:'m_b', authority:'peer', delivery:'urgent', message:'Stop editing schema.ts', conversationId:'c1', turnNumber:1, maxTurns:6, state:'answered', response:'needs_owner', receipt:receipt({ acted:true, seen:true }), createdAt:ago(5) }],
          working:[session('m_work', { label:evil, intents:[intent('int_live'), intent('int_stale', { state:'stale', goal:'Old claim' })], dirtyFiles:['a.js','b.js'],
            overlaps:[{ memberId:'m_other', label:'Other session', state:'working', claim:'live', goals:['Rewrite the tabs'], claimedPaths:['packages/companion/overlay/inbox.html'] }] })],
          done:[],
        },
        today:[{ endeavour:'Relay', boards:[{ boardId:'brd_relay', name:'relay',
          achieved:[{ postId:'pst_event', seq:3, boardId:'brd_relay', origin:'agent', by:'Session m_work', nature:'event', importance:'update', overviewLine:'', title:'Shipped the API', forAgent:'', proof:{ commit:'0b0ee806abcdef', pr:'#42' }, createdAt:ago(30) }],
          said:[{ postId:'pst_plan', seq:2, boardId:'brd_relay', origin:'agent', by:'Session m_ask', nature:'plan', importance:'update', overviewLine:'', title:'Will migrate later', forAgent:'', createdAt:ago(40) }],
          latestLines:[{ memberId:'m_work', by:'Session m_work', overviewLine:'Adding the Sessions tab', postId:'pst_event', state:'working' }] }] }],
        boards:[{ boardId:'brd_relay', name:'relay', key:'repo:github.com/SendRelays/relay', kind:'repo', endeavour:'Relay', live:2, sessions:3, updatedAt:ago(1) }],
        trail:[{ noteId:'nt_1', from:'You', to:'Session m_work', toMemberId:'m_work', authority:'person', delivery:'note', forHuman:'Keep going', message:'Keep going, agent text', conversationId:'c2', turnNumber:1, maxTurns:6, state:'delivered', flags:['directive_not_in_forHuman'], receipt:receipt(), createdAt:ago(8) }],
        unboarded:[{ aiSessionId:'ais_1', provider:'codex', placement:'local', title:'Loose session', projectName:'scratch', state:'idle', lastActiveAt:ago(50) }],
      },
      board:{
        board:{ boardId:'brd_relay', name:'relay', key:'repo:github.com/SendRelays/relay', kind:'repo', endeavour:'Relay', createdAt:ago(900) },
        sessions:[session('m_work', { intents:[intent('int_live')] }), session('m_gone', { state:'ended', endedAt:ago(60), endedReason:'closed by you' })],
        threads:[{ threadId:'th_1', title:'Sessions tab', summary:'Building the pill view.', status:'open', by:'Session m_work', updatedAt:ago(4) },
          { threadId:'th_2', title:'Old work', summary:'Done.', status:'resolved', updatedAt:ago(400) }],
        posts:[{ postId:'pst_event', seq:3, boardId:'brd_relay', origin:'agent', by:'Session m_work', nature:'event', importance:'update', stateChange:'done', overviewLine:'Adding the tab', title:'Shipped the API', forHuman:'The API is in.', forAgent:'Commit 0b0ee806 adds routes.', proof:{ url:'https://example.test/deploy/1' }, createdAt:ago(30) }],
        recentlyClosedIntents:[intent('int_closed', { state:'closed', closeReason:'overridden', by:'Session m_gone' })],
        notes:[],
      },
    };
    window.calls = [];
    window.opened = [];
    window.events = {};
    window.fixturePayload = { account:{paired:true,userId:'usr_self',name:'Preview Person',email:'preview@example.com',hasSentRelay:true},
      ui:{canDismiss:true,onboardingRequired:false,completedOnboardingVersion:1}, features:{ sessionBoards, fullAppExpand:true },
      relays:[], sent:[], requests:[], chats:[] };
    const record = (name, ...args) => { window.calls.push([name, ...args]); };
    const api = {
      isTestOverlay:true,
      refresh:async()=>structuredClone(window.fixturePayload),
      refreshSent:async()=>({items:[]}), contacts:async()=>[], groups:async()=>({ok:true,result:[]}),
      accountInfo:async()=>structuredClone(window.fixturePayload.account), agentSurfaces:async()=>({}),
      openUrl:(url)=>{ window.opened.push(url); },
      sessionsOverview:async(tz)=>{ record('overview', tz); return {ok:true,result:structuredClone(window.fixture.overview)}; },
      sessionsBoard:async(id)=>{ record('board', id); return id === 'brd_relay' ? {ok:true,result:structuredClone(window.fixture.board)} : {ok:false,error:'Board not found',code:'board_not_found',status:404}; },
      sessionsPersonNote:async(input)=>{ record('note', input); return {ok:true,result:{note:{noteId:'nt_new',receipt:{wake:'Woken through the Relay app on this computer.'}}}}; },
      sessionsMemberUpdate:async(id,input)=>{ record('member', id, input); return {ok:true,result:{memberId:id}}; },
      sessionsIntentOverride:async(id)=>{ record('override', id); return {ok:true,result:{intentId:id,state:'closed'}}; },
      sessionsBoardUpdate:async(id,input)=>{ record('boardUpdate', id, input); window.fixture.board.board.name = input.name; window.fixture.overview.boards[0].name = input.name; return {ok:true,result:{board:{boardId:id,...input}}}; },
    };
    window.relay = new Proxy(api,{get:(target,key)=>{
      if(key in target) return target[key];
      if(String(key).startsWith('on')) return callback=>{window.events[key]=callback;return ()=>{};};
      return async()=>({ok:true});
    }});
  };
}

async function openPage(options, viewport = { width:420, height:760 }) {
  const page = await browser.newPage({ viewport, screen:viewport, reducedMotion:'reduce' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(fixtureScript(), options);
  await page.goto(new URL('../overlay/inbox.html', import.meta.url).href);
  return page;
}

try {
  // ---- Off for accounts without the row: no tab, no calls.
  {
    const page = await openPage({ sessionBoards:false });
    await page.waitForFunction(() => !!window.events.onOpenFull);
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.tab[data-view="sessions"]').isVisible(), false, 'no Sessions tab without the sessionBoards row');
    assert.equal(await page.evaluate(() => window.calls.length), 0, 'nothing is fetched without the row');
    await page.close();
  }

  // ---- The small card.
  const page = await openPage({});
  const tab = page.locator('.tab[data-view="sessions"]');
  await tab.waitFor({ state:'visible' });
  // The badge is honest before the tab is opened: one session and one alert need you.
  await page.waitForFunction(() => document.getElementById('sessionsBadge').textContent === '2' && !document.getElementById('sessionsBadge').classList.contains('gone'));
  await tab.click();
  await page.locator('#sessionsBody .sx-stats').waitFor();
  const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.ok((await page.evaluate(() => window.calls.filter(c => c[0] === 'overview').map(c => c[1]))).every(value => value === tz), 'the overview is asked for in this computer\'s time zone');
  const text = await page.locator('#sessionsBody').innerText();
  for (const words of ['Need you', 'Working', 'Done today', 'Boards', 'Needs you · 2', 'Asked you, word for word', 'Should I drop the old table now?', 'Or wait a release?',
    'A session answered that this needs you', 'Overlaps with another session', 'Plan', 'Achieved', 'Shipped the API', 'Session m_ask planned:',
    'Between sessions', 'From you', 'Accepted', 'Delivered', 'directive the human line', 'Codex', 'cloud']) {
    assert.ok(text.toLowerCase().includes(words.toLowerCase()), `overview shows ${words}`);
  }
  if (process.env.RELAY_SCREENSHOT_DIR) {
    await page.setViewportSize({ width:420, height:2600 });
    await page.screenshot({ path:`${process.env.RELAY_SCREENSHOT_DIR}/sessions-narrow-overview.png` });
    await page.setViewportSize({ width:420, height:760 });
  }
  // The tab already says Sessions: no title or legend in the body. The refresh
  // line sits in the window's top row, beside the logo, and works from there.
  assert.equal(await page.locator('#sessionsBody .sx-title, #sessionsBody .sx-kicker, #sessionsBody .sx-legend, #sessionsBody .sx-fresh').count(), 0);
  assert.ok(!text.includes('Your AI sessions') && !text.includes('is what Relay observed'));
  assert.match(await page.locator('#lockup #sessionsFresh').textContent(), /Updated .*Refresh now/s);
  const overviewCalls = await page.evaluate(() => window.calls.filter(c => c[0] === 'overview').length);
  await page.locator('#lockup #sessionsFresh [data-sx-refresh]').click();
  await page.waitForFunction((before) => window.calls.filter(c => c[0] === 'overview').length > before, overviewCalls);
  assert.equal(await page.evaluate(() => document.getElementById('card').classList.contains('collapsed')), false, 'refreshing does not fold the card');
  assert.equal(await page.evaluate(() => window.__xss), undefined, 'server strings are escaped');
  assert.ok(text.includes('<img src=x onerror="window.__xss=1">'), 'an escaped label still reads as typed');
  assert.equal(await page.locator('#sessionsBody .sx-rail-chips').count(), 1, 'the small card shows the boards as chips');
  // Observed facts are mono; what a session said is not.
  assert.match(await page.locator('#sessionsBody .sx-observed').first().evaluate(el => getComputedStyle(el).fontFamily), /Plex Mono|monospace/);
  assert.doesNotMatch(await page.locator('#sessionsBody .sx-said').first().evaluate(el => getComputedStyle(el).fontFamily), /Plex Mono|monospace/);
  // Stacked when narrow.
  const columns = await page.locator('#sessionsBody .sx-now').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  assert.equal(columns, 1, 'Now stacks in the small card');

  // Proof opens in the browser, never in the pill.
  await page.locator('#sessionsBody .sx-proof', { hasText:'PR #42' }).click();
  assert.deepEqual(await page.evaluate(() => window.opened), ['https://github.com/SendRelays/relay/pull/42']);

  // The agent text stays folded through a repaint.
  await page.locator('[data-sx-details="note:nt_1"] summary').click();
  await page.evaluate(() => loadSessions());
  await page.waitForTimeout(100);
  assert.equal(await page.locator('[data-sx-details="note:nt_1"]').evaluate(el => el.open), true, 'an open fold survives the poll');

  // Reply: the person's words reach the session, and the wake line shows.
  await page.locator('[data-sx-reply="m_ask"]').click();
  const field = page.locator('[data-sx-reply-text="m_ask"]');
  await field.fill('Wait a release.');
  // A poll while typing never takes the draft away.
  await page.evaluate(() => loadSessions({ quiet:true }));
  await page.waitForTimeout(100);
  assert.equal(await field.inputValue(), 'Wait a release.');
  await page.locator('[data-sx-reply-send="m_ask"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('Woken through the Relay app on this computer.'));
  const note = await page.evaluate(() => window.calls.find(c => c[0] === 'note')[1]);
  assert.equal(note.toMemberId, 'm_ask');
  assert.equal(note.message, 'Wait a release.');
  assert.match(note.idempotencyKey, /^pill_session_note_/);

  // Clear question is one tap; Close and Release are two.
  await page.locator('[data-sx-clear="m_ask"]').click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'member' && c[2].clearQuestion === true));
  await page.locator('[data-sx-close="m_work"]').click();
  assert.equal(await page.evaluate(() => window.calls.some(c => c[0] === 'member' && c[2].end)), false, 'the first tap only asks');
  await page.locator('[data-sx-close-confirm="m_work"]').click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'member' && c[1] === 'm_work' && c[2].end === true));
  await page.locator('[data-sx-release="int_live"]').first().click();
  await page.locator('[data-sx-release-confirm="int_live"]').click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'override' && c[1] === 'int_live'));

  // A write the server refuses says so inline.
  await page.evaluate(() => { window.relay.sessionsMemberUpdate = async () => ({ ok:false, error:'Only the person, signed in to Relay, can do this', code:'person_required', status:403 }); });
  await page.locator('[data-sx-clear="m_ask"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('Relay did not take this from the app'));

  // A board, from its chip; Back returns to the overview.
  await page.locator('.sx-rail-chip[data-sx-open="brd_relay"]').click();
  await page.locator('.sx-board[data-sx-board="brd_relay"]').waitFor();
  const boardText = await page.locator('#sessionsBody').innerText();
  for (const words of ['Open threads', 'Sessions tab', 'Resolved threads (1)', 'ended', 'closed by you', 'Posts', 'example.test/deploy/1']) {
    assert.ok(boardText.includes(words), `board shows ${words}`);
  }
  assert.ok(!boardText.includes('Recently closed claims') && !boardText.includes('released by you'), 'a board lists no closed claims');
  // Label the board.
  await page.locator('[data-sx-board-edit]').click();
  await page.locator('[data-sx-board-name]').fill('Relay monorepo');
  await page.locator('[data-sx-board-endeavour]').fill('Relay');
  await page.locator('[data-sx-board-save="brd_relay"]').click();
  await page.waitForFunction(() => document.querySelector('.sx-board .sx-view-title')?.textContent === 'Relay monorepo');
  assert.deepEqual(await page.evaluate(() => window.calls.find(c => c[0] === 'boardUpdate').slice(1)), ['brd_relay', { name:'Relay monorepo', endeavour:'Relay' }]);
  await page.locator('[data-sx-back]').click();
  await page.locator('#sessionsBody .sx-now').waitFor();
  // Not on a board.
  await page.locator('.sx-rail-chip[data-sx-open="unboarded"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('Loose session'));
  if (process.env.RELAY_SCREENSHOT_DIR) await page.screenshot({ path:`${process.env.RELAY_SCREENSHOT_DIR}/sessions-narrow.png`, fullPage:true });

  // ---- The expanded app: the boards rail is the sidebar, the pane has columns.
  await page.setViewportSize({ width:1440, height:900 });
  await page.waitForFunction(() => !!window.events.onOpenFull);
  await page.evaluate(() => window.events.onOpenFull());
  await page.locator('.sx-rail-chip[data-sx-open=""]').click().catch(() => {});
  await page.locator('#wideToggle').click();
  await page.waitForFunction(() => appExpanded && document.getElementById('card').classList.contains('wide'));
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#wideSide #sessionsSide').isVisible(), true, 'the boards rail is the sidebar');
  assert.equal(await page.locator('#sessionsBody .sx-rail-chips').count(), 0, 'no chips beside the rail');
  await page.locator('#sessionsSide [data-sx-open=""]').click();
  await page.locator('#sessionsBody .sx-now').waitFor();
  const wideColumns = await page.locator('#sessionsBody .sx-now').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  assert.equal(wideColumns, 3, 'Needs me, Working and Done side by side in the expanded app');
  await page.locator('#sessionsSide [data-sx-open="brd_relay"]').click();
  await page.locator('.sx-board[data-sx-board="brd_relay"]').waitFor();
  assert.equal(await page.locator('[data-sx-back]').isVisible(), false, 'no Back beside the rail');
  assert.match(await page.evaluate(() => wideLitSelector), /sessionsSide/, 'the open board is lit in the rail');
  // Achieved links land on the post in its board.
  await page.locator('#sessionsSide [data-sx-open=""]').click();
  await page.locator('[data-sx-post="brd_relay"][data-sx-post-id="pst_event"]').first().click();
  await page.locator('#sx-post-pst_event.lit').waitFor();
  if (process.env.RELAY_SCREENSHOT_DIR) await page.screenshot({ path:`${process.env.RELAY_SCREENSHOT_DIR}/sessions-wide.png` });
  // Another tab and back keeps Sessions working.
  await page.locator('.tab[data-view="relays"]').click();
  await page.locator('.tab[data-view="sessions"]').click();
  await page.locator('#sessionsSide .sx-rail').waitFor();
  await page.close();

  // ---- No boards yet: the two sentences.
  {
    const empty = await openPage({ empty:true });
    await empty.locator('.tab[data-view="sessions"]').click();
    await empty.locator('.sx-empty').waitFor();
    assert.match(await empty.locator('.sx-empty').innerText(), /checks in or posts to its board[\s\S]*through the Relay app, or in the cloud through the Relay connector/);
    await empty.close();
  }

  assert.deepEqual(errors, []);
  console.log('sessions tab, small card and expanded app: ok');
} finally {
  await browser.close();
}
