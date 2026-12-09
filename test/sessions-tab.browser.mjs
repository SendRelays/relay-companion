// The Agents tab: each board as a feed of the work its sessions posted about,
// with what the board covers and who is on it, invitations, changes by
// majority vote and their history, Working now, the feed's filters and days,
// and a new board from a mandate, in the small card and in the expanded app. Real
// renderer in headless Chromium, in-memory IPC; never touches an installed app
// or account. Run with RELAY_PLAYWRIGHT_MODULE pointing at an installed
// Playwright module.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.RELAY_PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless:true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? {executablePath:process.env.RELAY_CHROMIUM_EXECUTABLE} : {}) });
const errors = [];

function fixtureScript() {
  return ({ sessionBoards = true, empty = false } = {}) => {
    const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
    const intent = (id, extra = {}) => ({ intentId:id, threadId:'th_1', goal:'Add the Agents tab', paths:['packages/companion/overlay/**'], interfaces:['sessionsOverview(tz)'], state:'active', updatedAt:ago(3), ...extra });
    const session = (id, extra = {}) => ({ memberId:id, label:`Session ${id}`, provider:'claude', placement:'local', state:'working', branch:'main', sharesCheckout:false,
      overviewLine:'Adding the Agents tab to the desktop app', lastActivityAt:ago(2), intents:[], boardId:'brd_relay', boardName:'relay', endeavour:'Relay', ...extra });
    const post = (id, extra = {}) => ({ postId:id, seq:1, boardId:'brd_relay', origin:'agent', by:'Session m_work', memberId:'m_work', nature:'plan', importance:'update', overviewLine:'', title:id, forAgent:'', createdAt:ago(30), ...extra });
    const evil = '<img src=x onerror="window.__xss=1">';
    const asking = session('m_ask', { state:'needs_input', reasons:['question'], pendingQuestion:'Should I drop the old table now?\nOr wait a release?', provider:'codex', placement:'cloud' });
    window.fixture = {
      overview: empty ? { generatedAt:ago(0), dayStart:ago(600), now:{needsMe:[],alerts:[],working:[],done:[]}, today:[], boards:[], trail:[], unboarded:[] } : {
        generatedAt:ago(0), dayStart:ago(600),
        now:{ needsMe:[asking], alerts:[], working:[session('m_work')], done:[] },
        today:[],
        boards:[
          { boardId:'brd_relay', name:'relay', key:'repo:github.com/SendRelays/relay', kind:'repo', endeavour:'Relay', live:2, sessions:3, updatedAt:ago(1), shared:true, openChanges:[{ changeId:'chg_1', status:'open', proposedBy:'Sven Wellmann', votes:[{ name:'Sven Wellmann', vote:'yes' }], yes:1, people:2, needed:2, proposedAt:ago(20), description:{ from:'', to:'Only the release pipeline.' }, reason:'Mobile has its own board now.' }],
            people:[{ relayUserId:'usr_self', name:'Preview Person', state:'active', you:true }, { relayUserId:'usr_sven', name:'Sven Wellmann', state:'active', you:false }] },
          { boardId:'brd_other', name:'Other project', key:'folder:other', kind:'folder', endeavour:'', live:0, sessions:1, updatedAt:ago(600) },
        ],
        trail:[{ noteId:'nt_1', from:'You', to:'Session m_work', toMemberId:'m_work', authority:'person', delivery:'note', forHuman:'Keep going', message:'Keep going', conversationId:'c2', turnNumber:1, maxTurns:6, state:'delivered', receipt:{}, createdAt:ago(8) }],
        unboarded:[{ aiSessionId:'ais_1', provider:'codex', placement:'local', title:'Loose session', projectName:'scratch', state:'idle', lastActiveAt:ago(50) }],
        invites:[{ boardId:'brd_design', name:'Design', kind:'mandate', mandate:'Product thinking about onboarding, pricing and how we explain the product.', sources:[],
          people:[{ relayUserId:'usr_kiara', name:'Kiara Moodley', state:'active', you:false }, { relayUserId:'usr_self', name:'Preview Person', state:'invited', you:true }],
          invitedBy:'Kiara Moodley', invitedAt:ago(10), mergesWith:[{ boardId:'brd_other', name:'Other project', sources:[] }] }],
      },
      board:{
        board:{ boardId:'brd_relay', name:'relay', key:'repo:github.com/SendRelays/relay', kind:'repo', endeavour:'Relay', createdAt:ago(900),
          sources:[{ key:'repo:github.com/SendRelays/relay', kind:'repo', name:'relay' }, { key:'repo:github.com/SendRelays/relay-companion', kind:'repo', name:'relay-companion' }],
          mandate:'', yourNote:'', termsVersion:3, shared:true, shareable:true,
          openChanges:[{ changeId:'chg_1', status:'open', proposedBy:'Sven Wellmann', votes:[{ name:'Sven Wellmann', vote:'yes' }], yes:1, people:2, needed:2, proposedAt:ago(20), description:{ from:'', to:'Only the release pipeline.' }, reason:'Mobile has its own board now.' }],
          people:[{ relayUserId:'usr_self', name:'Preview Person', state:'active', you:true }, { relayUserId:'usr_sven', name:'Sven Wellmann', state:'active', you:false }] },
        sessions:[
          session('m_work', { intents:[intent('int_live')], editedFiles:['packages/companion/overlay/inbox.html'], dirtyFiles:['a.js','b.js'],
            overlaps:[{ memberId:'m_other', label:'Other session', state:'working', goals:['Rewrite the tabs'], claimedPaths:['packages/companion/overlay/inbox.html'] }] }),
          asking,
          session('m_gone', { state:'ended', endedAt:ago(60), endedReason:'closed by you' }),
          session('m_sven', { label:'Session s_1', person:'Sven Wellmann', relayUserId:'usr_sven', overviewLine:'Reviewing the release' }),
        ],
        threads:[{ threadId:'th_1', title:'Agents tab', summary:'Building the pill view, one board at a time.', status:'open', by:'Session m_work', updatedAt:ago(4) },
          { threadId:'th_2', title:'Old work', summary:'Done.', status:'resolved', updatedAt:ago(400) }],
        posts:[
          post('pst_sven', { seq:5, by:'Session s_1', memberId:'m_sven', person:'Sven Wellmann', relayUserId:'usr_sven', nature:'decision', title:'Keep the old table a release', createdAt:ago(3) }),
          post('pst_find', { seq:4, threadId:'th_1', by:'Session m_ask', memberId:'m_ask', nature:'finding', title:'The old table is still read', forHuman:'Two readers left.', createdAt:ago(5) }),
          post('pst_loose', { seq:3, title:evil, forHuman:'A thought with no thread.', createdAt:ago(20) }),
          post('pst_start', { seq:2, threadId:'th_1', stateChange:'started', title:'Starting the Agents tab', forHuman:'Feed first.', forAgent:'Commit 0b0ee806 adds routes.', proof:{ pr:'#42' }, createdAt:ago(40) }),
          post('pst_done', { seq:1, threadId:'th_2', by:'Session m_gone', memberId:'m_gone', nature:'event', stateChange:'done', title:'Shipped the API', proof:{ url:'https://example.test/deploy/1' }, createdAt:ago(400) }),
        ],
        recentlyClosedIntents:[],
        notes:[{ noteId:'nt_board', from:'Session m_work', to:'Session m_ask', toMemberId:'m_ask', authority:'peer', delivery:'note', message:'Hold off', conversationId:'c1', turnNumber:1, maxTurns:6, state:'delivered', receipt:{}, createdAt:ago(6) }],
      },
    };
    const mandateBoard = (id, name, mandate) => ({ board:{ boardId:id, name, key:`mandate:${id}`, kind:'mandate', endeavour:'', sources:[], mandate, yourNote:'', termsVersion:1,
      shared:false, shareable:true, people:[{ relayUserId:'usr_self', name:'Preview Person', state:'active', you:true }], createdAt:ago(0) }, sessions:[], threads:[], posts:[], notes:[] });
    window.extraBoards = {};
    window.mandateBoard = mandateBoard;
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
      refreshSent:async()=>({items:[]}), contacts:async()=>[{ id:'c_kiara', name:'Kiara Moodley', email:'kiara@example.test', relayUserId:'usr_kiara', onRelay:true }, { id:'c_ana', name:'Ana Pillay', email:'ana@example.test', relayUserId:'usr_ana', onRelay:true }, { id:'c_sven', name:'Sven Wellmann', email:'sven@example.test', relayUserId:'usr_sven', onRelay:true }, { id:'c_gran', name:'Gran Offline', email:'gran@example.test', onRelay:false }], groups:async()=>({ok:true,result:[]}),
      accountInfo:async()=>structuredClone(window.fixturePayload.account), agentSurfaces:async()=>({}),
      openUrl:(url)=>{ window.opened.push(url); },
      sessionsOverview:async(tz)=>{ record('overview', tz); return {ok:true,result:structuredClone(window.fixture.overview)}; },
      sessionsBoard:async(id)=>{ record('board', id); if (window.extraBoards[id]) return {ok:true,result:structuredClone(window.extraBoards[id])};
        return id === 'brd_relay' ? {ok:true,result:structuredClone(window.fixture.board)} : {ok:false,error:'Board not found',code:'board_not_found',status:404}; },
      contactsSearch:async(q)=>{ record('contacts', q); return {ok:true,result:{matches:[{ contactId:'c_kiara', name:'Kiara Moodley', email:'kiara@example.test', relayUserId:'usr_kiara' }, { contactId:'c_sven', name:'Sven Wellmann', email:'sven@example.test', relayUserId:'usr_sven' }]}}; },
      sessionsBoardCreate:async(input)=>{ record('create', input); window.extraBoards.brd_new = mandateBoard('brd_new', input.name, input.mandate);
        window.fixture.overview.boards.push({ ...window.extraBoards.brd_new.board, live:0, sessions:0, updatedAt:ago(0) }); return {ok:true,result:{boardId:'brd_new',name:input.name,kind:'mandate',mandate:input.mandate}}; },
      sessionsBoardAction:async(id, action, input)=>{ record('action', id, action, input);
        const board = window.extraBoards[id]?.board || (id === 'brd_relay' ? window.fixture.board.board : null);
        if (action === 'vote') { const change = board.openChanges.find(c => c.changeId === input.changeId);
          Object.assign(change, { status:'passed', yes:2, decidedAt:ago(0), votes:[...change.votes, { name:'Preview Person', vote:input.vote, you:true }] });
          board.mandate = change.description.to; board.lastChange = change; board.openChanges = []; window.fixture.overview.boards[0].openChanges = [];
          window.changeHistory = [change]; return {ok:true,result:{change}}; }
        if (action === 'changes') return {ok:true,result:{ changes:structuredClone(window.changeHistory || []), createdAt:ago(900) }};
        if (action === 'sources') { board.sources = [...board.sources, { key:`repo:github.com/${input.repo}`, kind:'repo', name:input.repo }]; return {ok:true,result:{boardId:id,applied:true}}; }
        if (action === 'mandate') { board.mandate = input.mandate; return {ok:true,result:{boardId:id,mandate:input.mandate,termsVersion:4}}; }
        if (action === 'note') { board.yourNote = input.note; return {ok:true,result:{boardId:id,note:input.note}}; }
        if (action === 'invites') return {ok:true,result:{boardId:id,invited:{relayUserId:'usr_x',name:input.recipient.contactId === 'c_kiara' ? 'Kiara Moodley' : input.recipient.contactId === 'c_ana' ? 'Ana Pillay' : input.recipient.email}}};
        if (action === 'answer') { window.fixture.overview.invites = [];
          if (input.accept) { window.extraBoards[id] = mandateBoard(id, 'Design', 'Product thinking about onboarding, pricing and how we explain the product.');
            window.fixture.overview.boards.push({ ...window.extraBoards[id].board, live:0, sessions:0, updatedAt:ago(0) }); }
          return {ok:true,result:{boardId:id,state:input.accept ? 'active' : 'declined'}}; }
        if (action === 'disable' || action === 'enable') {
          const entry = window.fixture.overview.boards.find(b => b.boardId === id);
          for (const target of [board, entry]) { if (action === 'disable') { target.inactive = 'disabled'; target.disabledAt = ago(0); } else { delete target.inactive; delete target.disabledAt; } }
          return {ok:true,result:{boardId:id,state:action === 'disable' ? 'disabled' : 'active'}}; }
        if (action === 'leave') { window.fixture.overview.boards = window.fixture.overview.boards.filter(b => b.boardId !== id); delete window.extraBoards[id]; return {ok:true,result:{boardId:id,state:'left'}}; }
        return {ok:false,error:'unexpected'}; },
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
    assert.equal(await page.locator('.tab[data-view="sessions"]').isVisible(), false, 'no Agents tab without the sessionBoards row');
    assert.equal(await page.evaluate(() => window.calls.length), 0, 'nothing is fetched without the row');
    await page.close();
  }

  // ---- The small card opens on the latest board, as a feed.
  const page = await openPage({});
  const tab = page.locator('.tab[data-view="sessions"]');
  await tab.waitFor({ state:'visible' });
  assert.match(await tab.innerText(), /^Agents/);
  // One session needs the person, one invitation, one board whose terms changed.
  await page.waitForFunction(() => document.getElementById('sessionsBadge').textContent === '3' && !document.getElementById('sessionsBadge').classList.contains('gone'));
  await tab.click();
  await page.locator('.sx-board[data-sx-board="brd_relay"]').waitFor();
  const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.ok((await page.evaluate(() => window.calls.filter(c => c[0] === 'overview').map(c => c[1]))).every(value => value === tz), 'the overview is asked for in this computer\'s time zone');
  // Significant posts first: decisions, findings, questions and finished work.
  assert.deepEqual(await page.locator('.sx-feed > li').evaluateAll(items => items.map(item => item.id)), ['sx-post-pst_sven', 'sx-thread-th_1', 'sx-thread-th_2']);
  assert.deepEqual(await page.locator('.sx-filters .sx-filter').allInnerTexts(), ['Decisions & results', 'Plans', 'Everything']);
  assert.equal(await page.locator('.sx-filter.on').innerText(), 'Decisions & results');
  assert.ok((await page.locator('.sx-day-label').allInnerTexts()).every((label) => label === 'Today' || label === 'Yesterday'), 'the feed is grouped by day');
  // Another person's post carries their name.
  assert.match(await page.locator('#sx-post-pst_sven').innerText(), /Sven Wellmann · Session s_1/);
  // Plans: only what sessions set out to do.
  await page.locator('[data-sx-filter="plans"]').click();
  assert.deepEqual(await page.locator('.sx-feed > li').evaluateAll(items => items.map(item => item.id)), ['sx-thread-th_1', 'sx-post-pst_loose']);
  await page.locator('.sx-filters [data-sx-filter="all"]').click();
  await page.locator('#sx-post-pst_loose').waitFor();
  const text = await page.locator('#sessionsBody').innerText();
  for (const words of ['relay', 'Agents tab', 'In progress', 'Building the pill view', '2 posts from 2 sessions', 'A thought with no thread.', 'Old work', 'Finished', 'Other project']) {
    assert.ok(text.includes(words), `the feed shows ${words}`);
  }
  // Latest activity first: the other person's post, the thread with the newest post, then the loose post, then the finished thread.
  assert.deepEqual(await page.locator('.sx-feed > li').evaluateAll(items => items.map(item => item.id)), ['sx-post-pst_sven', 'sx-thread-th_1', 'sx-post-pst_loose', 'sx-thread-th_2']);
  // The header: what kind of board, its name, who it's synced with, what it
  // covers, Edit and Invite. The two texts sit below; people and leaving stay behind Edit.
  assert.equal(await page.locator('.sx-crumb').innerText(), 'Repository · Relay');
  assert.deepEqual(await page.locator('.sx-covers .sx-src-chip').allInnerTexts(), ['SendRelays/relay', 'SendRelays/relay-companion']);
  assert.equal(await page.locator('.sx-board-title-row [data-sx-invite]').innerText(), 'Invite to relay');
  assert.equal(await page.locator('.sx-board-title-row [data-sx-leave]').count(), 0, 'leaving sits behind Edit');
  assert.match(await page.locator('.sx-people-line').innerText(), /Synced with Sven Wellmann/);
  const boardText = await page.locator('.sx-board').innerText();
  for (const words of ['Covers', 'Description', 'Sven Wellmann sees it', 'Private instruction', 'only your agents see it', 'History']) {
    assert.ok(boardText.includes(words), `the board shows ${words}`);
  }
  for (const gone of ['What the sessions on this board are working on', 'refreshes every']) {
    assert.ok(!boardText.includes(gone), `${gone} stays out of sight`);
  }
  assert.equal(await page.evaluate(() => document.body.innerText.includes('refreshes every')), false, 'no refresh note');
  await page.locator('[data-sx-about-toggle]').click();
  const about = await page.locator('.sx-board-about').innerText();
  for (const words of ['People', 'Sven Wellmann', 'Rename', 'Leave this board']) {
    assert.ok(about.includes(words), `Edit shows ${words}`);
  }
  assert.ok(!/\bTopic/i.test(text), 'never Topic in copy');
  // No session cards, no notes, no stats: only the feed.
  for (const gone of ['Between sessions', 'Need you', 'Done today', 'Hold off', 'Keep going', 'Loose session', 'Overview']) {
    assert.ok(!text.includes(gone), `the feed leaves out ${gone}`);
  }
  assert.equal(await page.locator('#sessionsBody .sx-card, #sessionsBody .sx-stats, #sessionsBody .sx-note').count(), 0);
  // Working now, below the board: what asks the person first, then what's working here.
  const workingNow = await page.locator('#sessionsBody .sx-working').innerText();
  assert.match(workingNow, /Working now · 2/i);
  assert.match(workingNow, /Asks you a question · Answer/);
  assert.deepEqual(await page.locator('#sessionsBody .sx-working > *').evaluateAll(els => els.slice(1, 3).map(el => el.className)), ['sx-ask', 'sx-working-group'], 'the question comes first');
  // Everything is folded until opened.
  assert.equal(await page.locator('#sessionsBody details[open]').count(), 0, 'every card starts folded');
  assert.equal(await page.locator('#sx-post-pst_find').isVisible(), false, 'posts sit inside their folded thread');
  if (process.env.RELAY_SCREENSHOT_DIR) await page.screenshot({ path:`${process.env.RELAY_SCREENSHOT_DIR}/agents-narrow-feed.png`, fullPage:true });

  assert.match(await page.locator('#lockup #sessionsFresh').textContent(), /Updated .*Refresh now/s);
  const overviewCalls = await page.evaluate(() => window.calls.filter(c => c[0] === 'overview').length);
  await page.locator('#lockup #sessionsFresh [data-sx-refresh]').click();
  await page.waitForFunction((before) => window.calls.filter(c => c[0] === 'overview').length > before, overviewCalls);
  assert.equal(await page.evaluate(() => window.__xss), undefined, 'server strings are escaped');
  assert.ok(text.includes('<img src=x onerror="window.__xss=1">'), 'an escaped title still reads as typed');
  assert.equal(await page.locator('#sessionsBody .sx-rail-chips').count(), 1, 'the small card shows the boards as chips');

  // Open a thread: its posts, newest first, each naming its session.
  await page.locator('[data-sx-details="thread:th_1"] > summary').click();
  await page.locator('#sx-post-pst_find').waitFor();
  const thread = await page.locator('#sx-thread-th_1').innerText();
  assert.ok(thread.indexOf('The old table is still read') < thread.indexOf('Starting the Agents tab'), 'newest post first');
  for (const words of ['Finding', 'Started', 'Session m_ask', 'Session m_work', 'Two readers left.']) assert.ok(thread.includes(words), `the thread shows ${words}`);
  // The open fold survives a poll.
  await page.evaluate(() => loadSessions());
  await page.waitForTimeout(100);
  assert.equal(await page.locator('[data-sx-details="thread:th_1"]').evaluate(el => el.open), true, 'an open card survives the poll');
  // Proof opens in the browser, never in the pill.
  await page.locator('#sessionsBody .sx-proof', { hasText:'PR #42' }).click();
  assert.deepEqual(await page.evaluate(() => window.opened), ['https://github.com/SendRelays/relay/pull/42']);

  // A session's name opens that session: what it's doing, its question, and the person's acts.
  await page.locator('#sx-post-pst_find [data-sx-session="m_ask"]').click();
  await page.locator('[data-sx-session-view="m_ask"]').waitFor();
  const asked = await page.locator('#sessionsBody').innerText();
  for (const words of ['Session m_ask', 'Waiting for you', 'Codex', 'cloud', 'Asked you, word for word', 'Should I drop the old table now?', 'Its posts on this board (1)']) {
    assert.ok(asked.includes(words), `the session shows ${words}`);
  }
  assert.equal(await page.locator('#sessionsBody .sx-feed').count(), 0, 'the session replaces the feed');
  await page.locator('[data-sx-reply="m_ask"]').click();
  const field = page.locator('[data-sx-reply-text="m_ask"]');
  await field.fill('Wait a release.');
  await page.evaluate(() => loadSessions({ quiet:true }));
  await page.waitForTimeout(100);
  assert.equal(await field.inputValue(), 'Wait a release.', 'a poll while typing never takes the draft away');
  await page.locator('[data-sx-reply-send="m_ask"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('Woken through the Relay app on this computer.'));
  const note = await page.evaluate(() => window.calls.find(c => c[0] === 'note')[1]);
  assert.equal(note.toMemberId, 'm_ask');
  assert.equal(note.message, 'Wait a release.');
  assert.match(note.idempotencyKey, /^pill_session_note_/);
  await page.locator('[data-sx-clear="m_ask"]').click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'member' && c[2].clearQuestion === true));
  // A write the server refuses says so inline.
  await page.evaluate(() => { window.relay.sessionsMemberUpdate = async () => ({ ok:false, error:'Only the person, signed in to Relay, can do this', code:'person_required', status:403 }); });
  await page.locator('[data-sx-clear="m_ask"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('Relay did not take this from the app') && document.body.innerText.includes('Agents page of the website'));
  await page.evaluate(() => { window.relay.sessionsMemberUpdate = async (id, input) => { window.calls.push(['member', id, input]); return { ok:true, result:{ memberId:id } }; }; });
  // Back to the board.
  await page.locator('[data-sx-session=""]').click();
  await page.locator('#sessionsBody .sx-feed').waitFor();

  // The other session: its plan, overlaps and files are folded, and Close and Release take two taps.
  await page.locator('[data-sx-details="thread:th_1"] [data-sx-session="m_work"]').click();
  await page.locator('[data-sx-session-view="m_work"]').waitFor();
  const working = await page.locator('#sessionsBody').innerText();
  for (const words of ['Working now', 'Adding the Agents tab to the desktop app', 'Working on the same files as 1 other session', 'What it plans to change (1)', "Files it changed and hasn't committed (1)", "Where it's working"]) {
    assert.ok(working.includes(words), `the session shows ${words}`);
  }
  assert.equal(await page.locator('[data-sx-session-view="m_work"] details[open]').count(), 0, 'every part starts folded');
  await page.locator('[data-sx-details="s-plan:m_work"] > summary').click();
  await page.locator('[data-sx-release="int_live"]').click();
  await page.locator('[data-sx-release-confirm="int_live"]').click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'override' && c[1] === 'int_live'));
  await page.locator('[data-sx-close="m_work"]').click();
  assert.equal(await page.evaluate(() => window.calls.some(c => c[0] === 'member' && c[2].end)), false, 'the first tap only asks');
  await page.locator('[data-sx-close-confirm="m_work"]').click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'member' && c[1] === 'm_work' && c[2].end === true));
  // One of its posts takes the person back to the feed, on that post.
  await page.locator('[data-sx-details="s-posts:m_work"] > summary').click();
  await page.locator('[data-sx-goto-post="pst_start"]').click();
  await page.locator('#sx-post-pst_start.lit').waitFor();
  assert.equal(await page.locator('[data-sx-details="thread:th_1"]').evaluate(el => el.open), true, 'its thread is open');

  // Another person's session: named as theirs, and none of the person's acts.
  await page.locator('#sx-post-pst_sven > details > summary').click();
  await page.locator('#sx-post-pst_sven [data-sx-session="m_sven"]').click();
  await page.locator('[data-sx-session-view="m_sven"]').waitFor();
  assert.match(await page.locator('#sessionsBody').innerText(), /Sven Wellmann's session\. What it says is theirs/);
  assert.equal(await page.locator('[data-sx-session-view="m_sven"] [data-sx-reply], [data-sx-session-view="m_sven"] [data-sx-close]').count(), 0, 'no reply or close on another person\'s session');
  await page.locator('[data-sx-session=""]').click();
  await page.locator('#sessionsBody .sx-feed').waitFor();

  // A proposed change: what it changes, who agreed, and the person's vote. Disagree asks why first.
  const change = await page.locator('.sx-change').innerText();
  for (const words of ['Sven Wellmann proposed a change to this board', 'more than half', 'Only the release pipeline.', 'Mobile has its own board now.', '1 of 2 agree, 2 needed', 'Sven Wellmann agreed']) {
    assert.ok(change.includes(words), `the change shows ${words}`);
  }
  await page.locator('[data-sx-disagree="chg_1"]').click();
  await page.locator('[data-sx-disagree-reason="chg_1"]').waitFor();
  await page.locator('[data-sx-disagree-cancel]').click();
  await page.locator('[data-sx-vote-yes="chg_1"]').click();
  await page.waitForFunction(() => !document.querySelector('.sx-change') && document.querySelector('.sx-changed'));
  assert.deepEqual(await page.evaluate(() => window.calls.find(c => c[0] === 'action' && c[2] === 'vote').slice(1)), ['brd_relay', 'vote', { changeId:'chg_1', vote:'yes', reason:'' }]);
  assert.match(await page.locator('.sx-changed').innerText(), /Changed .*new description, proposed by Sven Wellmann, agreed by Sven Wellmann, you\./);
  assert.equal(await page.locator('#sessionsBadge').textContent(), '2', 'the vote no longer waits on the person');
  // History: every change, with how each person voted.
  await page.locator('[data-sx-history]').click();
  await page.locator('.sx-history-item').waitFor();
  assert.match(await page.locator('.sx-history').innerText(), /Applied · proposed by Sven Wellmann[\s\S]*2 of 2 agree/);
  await page.locator('[data-sx-history]').click();
  assert.equal(await page.locator('.sx-history').count(), 0);
  // Add a source: a repository, proposed to the others with a reason.
  await page.locator('[data-sx-add-source]').click();
  await page.locator('[data-sx-source-mode="repo"]').click();
  await page.locator('[data-sx-source-input]').fill('SendRelays/relay-mobile');
  assert.match(await page.locator('.sx-add-source').innerText(), /applies once more than half of you agree/);
  await page.locator('[data-sx-source-save="repo"]').click();
  await page.waitForFunction(() => !document.querySelector('.sx-add-source'));
  assert.deepEqual(await page.evaluate(() => window.calls.find(c => c[0] === 'action' && c[2] === 'sources').slice(2)), ['sources', { repo:'SendRelays/relay-mobile', reason:'' }]);

  // The shared mandate and the private note are edited in place.
  await page.locator('.sx-texts-links [data-sx-edit="both"]').click();
  await page.locator('[data-sx-edit-text="note"]').waitFor();
  await page.locator('[data-sx-edit-text="mandate"]').fill('Only the release pipeline and deploys.');
  assert.match(await page.locator('#sessionsBody').innerText(), /This is proposed to everyone on the board/);
  assert.equal(await page.locator('[data-sx-edit-save="mandate"]').innerText(), 'Save and propose');
  await page.locator('[data-sx-edit-save="mandate"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('Only the release pipeline and deploys.') && !document.querySelector('[data-sx-edit-text="mandate"]'));
  await page.locator('[data-sx-edit-text="note"]').fill("Don't post about mobile here.");
  await page.locator('[data-sx-edit-save="note"]').click();
  await page.waitForFunction(() => document.body.innerText.includes("Don't post about mobile here.") && !document.querySelector('[data-sx-edit-text]'));
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => c[0] === 'action' && ['mandate', 'note'].includes(c[2])).map(c => c.slice(2))),
    [['mandate', { mandate:'Only the release pipeline and deploys.', reason:'' }], ['note', { note:"Don't post about mobile here." }]]);

  // Invite: pick several from the contact book, plus a typed email address.
  await page.locator('[data-sx-invite]').click();
  await page.locator('[data-sx-invite-toggle="c:c_kiara"]').waitFor();
  assert.equal(await page.locator('[data-sx-invite-toggle="c:c_sven"]').isDisabled(), true, 'people already on the board are listed but cannot be picked');
  assert.equal(await page.locator('[data-sx-invite-toggle="c:c_gran"]').isDisabled(), true, 'a contact not on Relay cannot be picked');
  assert.equal(await page.locator('[data-sx-invite-send]').isDisabled(), true, 'nothing picked, nothing to send');
  await page.locator('[data-sx-invite-toggle="c:c_kiara"]').check();
  await page.locator('[data-sx-invite-toggle="c:c_ana"]').check();
  assert.equal((await page.locator('[data-sx-invite-send]').innerText()).trim(), 'Invite 2 people');
  await page.locator('[data-sx-invite-input]').fill('kia');
  assert.equal(await page.locator('[data-sx-invite-toggle="c:c_ana"]').count(), 0, 'the search narrows the list');
  assert.equal(await page.locator('[data-sx-invite-toggle="c:c_kiara"]').isChecked(), true, 'a pick survives the search');
  await page.locator('[data-sx-invite-input]').fill('new@example.test');
  await page.locator('[data-sx-invite-toggle="e:new@example.test"]').check();
  await page.locator('[data-sx-invite-input]').fill('');
  assert.equal(await page.locator('[data-sx-invite-toggle="e:new@example.test"]').isChecked(), true, 'a typed address stays picked');
  assert.equal((await page.locator('[data-sx-invite-send]').innerText()).trim(), 'Invite 3 people');
  if (process.env.RELAY_SCREENSHOT_DIR) await page.screenshot({ path:`${process.env.RELAY_SCREENSHOT_DIR}/agents-invite-picker.png` });
  await page.locator('[data-sx-invite-send]').click();
  await page.waitForFunction(() => document.body.innerText.includes('Invited Kiara Moodley, Ana Pillay and new@example.test'));
  assert.equal(await page.locator('[data-sx-invite-list]').count(), 0, 'the picker closes once everyone is invited');
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => c[0] === 'action' && c[2] === 'invites').map(c => c[3])),
    [{ recipient:{ contactId:'c_kiara' } }, { recipient:{ contactId:'c_ana' } }, { recipient:{ email:'new@example.test' } }]);
  assert.equal(await page.locator('[data-sx-remove], [data-sx-delete-post]').count(), 0, 'nobody removes a member or a post');

  // Leave asks first, and says the posts stay.
  await page.locator('[data-sx-leave="brd_relay"]').click();
  assert.match(await page.locator('.sx-board-head .sx-confirm').innerText(), /Everything already posted on it stays there for everyone else/);
  await page.locator('.sx-board-head [data-sx-armed-cancel]').click();
  assert.equal(await page.evaluate(() => window.calls.some(c => c[0] === 'action' && c[2] === 'leave')), false, 'cancel leaves nothing');

  // A session that left the board says so, and still lists its posts.
  await page.locator('[data-sx-details="thread:th_2"] > summary').click();
  await page.locator('#sx-thread-th_2 [data-sx-session="m_gone"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('Finished'));
  await page.locator('[data-sx-session=""]').click();

  // Rename the board.
  await page.locator('[data-sx-board-edit]').click();
  await page.locator('[data-sx-board-name]').fill('Relay monorepo');
  await page.locator('[data-sx-board-endeavour]').fill('Relay');
  await page.locator('[data-sx-board-save="brd_relay"]').click();
  await page.waitForFunction(() => document.querySelector('.sx-board .sx-view-title')?.textContent === 'Relay monorepo');
  assert.deepEqual(await page.evaluate(() => window.calls.find(c => c[0] === 'boardUpdate').slice(1)), ['brd_relay', { name:'Relay monorepo', endeavour:'Relay' }]);
  // Another board, from its chip: one the server refuses says so.
  await page.locator('.sx-rail-chip[data-sx-open="brd_other"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('Board not found') || document.body.innerText.includes('not one of yours'));
  await page.locator('.sx-rail-chip[data-sx-open="brd_relay"]').click();
  await page.locator('.sx-board[data-sx-board="brd_relay"]').waitFor();

  // An invitation says what joining shares before Accept, and offers Start fresh.
  const invite = await page.locator('[data-sx-invite-card="brd_design"]').innerText();
  for (const words of ['Kiara Moodley invited you to Design', 'Anything that matches its mandate', 'Product thinking about onboarding', 'fully synced',
    'files your sessions have changed and not committed', 'folder paths', 'session titles', 'every note between sessions', 'Other project', 'becomes visible to everyone', 'Accept', 'Start fresh', 'Decline']) {
    assert.ok(invite.includes(words), `the invitation says ${words}`);
  }
  await page.locator('[data-sx-answer="fresh"][data-sx-answer-board="brd_design"]').click();
  await page.locator('.sx-board[data-sx-board="brd_design"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.find(c => c[0] === 'action' && c[2] === 'answer').slice(1)), ['brd_design', 'answer', { accept:true, history:'fresh' }]);
  assert.equal(await page.locator('[data-sx-invite-card]').count(), 0, 'the answered invitation is gone');
  assert.equal(await page.locator('.sx-crumb').innerText(), 'Board for described work');
  assert.match(await page.locator('.sx-covers').innerText(), /Any project, when the work matches its description/);
  // A board nobody else is on is turned off, not left: it stays listed,
  // inactive, after the active boards, and can be turned back on.
  await page.locator('[data-sx-about-toggle]').click();
  assert.equal(await page.locator('[data-sx-leave="brd_design"]').innerText(), 'Turn off this board');
  await page.locator('[data-sx-leave="brd_design"]').click();
  assert.match(await page.locator('.sx-board-head .sx-confirm').innerText(), /stays in your list/);
  await page.locator('[data-sx-disable-confirm="brd_design"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('This board is turned off'));
  assert.deepEqual(await page.evaluate(() => window.calls.find(c => c[0] === 'action' && c[2] === 'disable').slice(1)), ['brd_design', 'disable', {}]);
  assert.equal(await page.locator('.sx-board[data-sx-board="brd_design"] [data-sx-leave]').count(), 0, 'a turned-off board offers no leave');
  if (await page.locator('.sx-rail-row').count()) {
    assert.equal(await page.locator('.sx-rail-row').last().getAttribute('data-sx-open'), 'brd_design', 'a turned-off board falls to the bottom of the list');
    assert.match(await page.locator('.sx-rail-row.off').innerText(), /turned off/);
  } else {
    assert.equal(await page.locator('.sx-rail-chip').last().getAttribute('data-sx-open'), 'brd_design', 'a turned-off board falls to the end of the chips');
  }
  await page.locator('[data-sx-enable="brd_design"]').click();
  await page.waitForFunction(() => !document.body.innerText.includes('This board is turned off'));
  assert.ok(await page.evaluate(() => window.calls.some(c => c[0] === 'action' && c[2] === 'enable')), 'turned back on');
  await page.locator('.sx-rail-chip[data-sx-open="brd_relay"], .sx-rail-row[data-sx-open="brd_relay"]').first().click();
  await page.locator('.sx-board[data-sx-board="brd_relay"]').waitFor();

  // New board: a name and a mandate of at least 20 characters.
  await page.locator('[data-sx-new-board]').click();
  await page.locator('[data-sx-create-name]').fill('Product thinking');
  await page.locator('[data-sx-create-mandate]').fill('Too short');
  await page.locator('[data-sx-create-save]').click();
  await page.waitForFunction(() => document.body.innerText.includes('Write at least 20 characters'));
  assert.equal(await page.evaluate(() => window.calls.some(c => c[0] === 'create')), false, 'a short mandate is not sent');
  await page.locator('[data-sx-create-mandate]').fill('Ideas and decisions about onboarding and pricing.');
  await page.locator('[data-sx-create-save]').click();
  await page.locator('.sx-board[data-sx-board="brd_new"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.find(c => c[0] === 'create')[1]), { name:'Product thinking', mandate:'Ideas and decisions about onboarding and pricing.' });
  await page.locator('.sx-rail-chip[data-sx-open="brd_relay"]').click();
  await page.locator('.sx-board[data-sx-board="brd_relay"]').waitFor();

  // ---- The expanded app: the boards are the sidebar.
  await page.setViewportSize({ width:1440, height:900 });
  await page.waitForFunction(() => !!window.events.onOpenFull);
  await page.evaluate(() => window.events.onOpenFull());
  await page.locator('#wideToggle').click();
  await page.waitForFunction(() => appExpanded && document.getElementById('card').classList.contains('wide'));
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#wideSide #sessionsSide').isVisible(), true, 'the boards are the sidebar');
  assert.equal(await page.locator('#sessionsBody .sx-rail-chips').count(), 0, 'no chips beside the rail');
  assert.equal(await page.locator('#sessionsSide [data-sx-open]').count(), 4, 'one row per board');
  assert.match(await page.locator('#sessionsSide .sx-working').innerText(), /Working now/i, 'Working now sits under the boards');
  assert.equal(await page.locator('#sessionsBody .sx-working').count(), 0, 'and not again beside the board');
  await page.locator('#sessionsSide [data-sx-open="brd_relay"]').click();
  await page.locator('.sx-board[data-sx-board="brd_relay"]').waitFor();
  assert.match(await page.evaluate(() => wideLitSelector), /sessionsSide/, 'the open board is lit in the rail');
  if (process.env.RELAY_SCREENSHOT_DIR) await page.screenshot({ path:`${process.env.RELAY_SCREENSHOT_DIR}/agents-wide.png` });

  // New board sits right under the last board while the list is short, and
  // pins to the sidebar's bottom while a long list scrolls beneath it.
  {
    const geometry = () => page.evaluate(() => {
      const list = document.getElementById('wideSideList').getBoundingClientRect();
      const rows = [...document.querySelectorAll('#sessionsSide [data-sx-open]')];
      const last = rows.at(-1).getBoundingClientRect();
      const add = document.querySelector('#sessionsSide [data-sx-new-board]').getBoundingClientRect();
      const foot = document.querySelector('#sessionsSide .sx-rail-foot').getBoundingClientRect();
      return { listBottom:list.bottom, lastBottom:last.bottom, addTop:add.top, footBottom:foot.bottom, hit:document.elementFromPoint(add.left + 20, add.top + add.height / 2)?.closest('[data-sx-new-board]') !== null };
    });
    assert.equal(await page.locator('.sx-top [data-sx-new-board]').isVisible(), false, 'the sidebar carries New board in the expanded app');
    const short = await geometry();
    assert.ok(short.addTop >= short.lastBottom - 1 && short.addTop - short.lastBottom < 24, `New board sits under the last board: ${JSON.stringify(short)}`);
    await page.evaluate(() => {
      const base = window.fixture.overview.boards[0];
      window.fixture.overview.boards = [...window.fixture.overview.boards, ...Array.from({ length:30 }, (_, i) => ({ ...base, boardId:`brd_more_${i}`, name:`more-${i}`, openChanges:[], live:0 }))];
      loadSessions();
    });
    await page.locator('#sessionsSide [data-sx-open="brd_more_29"]').waitFor({ state:'attached' });
    {
      const long = await geometry();
      assert.ok(Math.abs(long.footBottom - long.listBottom) < 2 && long.hit, `New board is pinned to the bottom and clickable: ${JSON.stringify(long)}`);
      await page.evaluate(() => { document.getElementById('wideSideList').scrollTop = 1e6; });
      const end = await geometry();
      assert.ok(end.addTop >= end.lastBottom - 1, `scrolled to the end, it sits under the last board: ${JSON.stringify(end)}`);
      if (process.env.RELAY_SCREENSHOT_DIR) await page.screenshot({ path:`${process.env.RELAY_SCREENSHOT_DIR}/agents-wide-long.png` });
    }
    await page.locator('#sessionsSide [data-sx-new-board]').click();
    await page.locator('[data-sx-create-name]').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-sx-create-name')), true, 'the name field takes the focus');
  }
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
  console.log('agents tab, small card and expanded app: ok');
} finally {
  await browser.close();
}
