// The Agents tab as the approved canvas draws it: each board's page (what it
// covers, who is on it, its post cards by day and their filters), Working now,
// a session and its question, a change put to a vote, the dialogs (Edit,
// History, Leave, Invite, New board) over the page, an invitation, and the
// first run, in the small card and in the expanded app's three columns. Real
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
      sessionsLocalRepos:async()=>{ record('localRepos'); return {ok:true,result:{repos:[{ key:'repo:github.com/SendRelays/relay', name:'github.com/SendRelays/relay', onThisComputer:true, lastSeenAt:ago(5) }]}}; },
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

const shots = process.env.RELAY_SCREENSHOT_DIR;
const callsOf = (page, name, action) => page.evaluate(([n, a]) => window.calls.filter(c => c[0] === n && (!a || c[2] === a)), [name, action]);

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

  // ---- The small card: the boards as chips, then the open board's page.
  const page = await openPage({});
  const tab = page.locator('.tab[data-view="sessions"]');
  await tab.waitFor({ state:'visible' });
  assert.match(await tab.innerText(), /^Agents/);
  // One session asks the person, one invitation, one board waiting on their vote.
  await page.waitForFunction(() => document.getElementById('sessionsBadge').textContent === '3' && !document.getElementById('sessionsBadge').classList.contains('gone'));
  await tab.click();
  await page.locator('.ag-board[data-sx-board="brd_relay"]').waitFor();
  const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.ok((await page.evaluate(() => window.calls.filter(c => c[0] === 'overview').map(c => c[1]))).every(value => value === tz), 'the overview is asked for in this computer\'s time zone');
  assert.equal(await page.evaluate(() => window.calls.filter(c => c[0] === 'localRepos').length), 0, 'the local repositories wait for a picker');
  assert.equal(await page.evaluate(() => document.body.innerText.includes('refreshes every')), false, 'no refresh note');

  // The chips: the invitation first, every board, then New board.
  assert.deepEqual(await page.locator('#sessionsBody .ag-picks [data-sx-open]').evaluateAll(els => els.map(el => el.getAttribute('data-sx-open'))), ['invite:brd_design', 'brd_relay', 'brd_other']);
  assert.equal(await page.locator('#sessionsBody .ag-pick.on').getAttribute('data-sx-open'), 'brd_relay');
  assert.equal(await page.locator('#sessionsBody .ag-picks [data-sx-new-board]').innerText(), '+ New board');

  // The header: kind, name, who it syncs with, what it covers, Edit and Invite.
  assert.equal(await page.locator('.ag-board .ag-crumb').innerText(), 'Repository');
  assert.equal(await page.locator('.ag-board .ag-h1').innerText(), 'relay');
  assert.match(await page.locator('.ag-board .ag-people').innerText(), /Synced with Sven/);
  assert.equal(await page.locator('.ag-board .ag-people .ag-av').count(), 2, 'both people as avatars');
  assert.deepEqual(await page.locator('.ag-covers .ag-chip-text').allInnerTexts(), ['relay', 'relay-companion']);
  assert.equal((await page.locator('.ag-head [data-sx-invite="brd_relay"]').innerText()).trim(), 'Invite to relay');

  // The feed: post cards by day, decisions and results first.
  const feed = () => page.locator('.ag-feed > li').evaluateAll(items => items.map(item => item.id));
  assert.deepEqual(await page.locator('.ag-pills .ag-pill').allInnerTexts(), ['Decisions & results', 'Plans', 'Everything']);
  assert.equal(await page.locator('.ag-pill.on').innerText(), 'Decisions & results');
  assert.deepEqual(await feed(), ['sx-post-pst_sven', 'sx-post-pst_find', 'sx-post-pst_done']);
  assert.ok((await page.locator('.ag-day-label').allInnerTexts()).every(label => label === 'Today' || label === 'Yesterday'), 'the feed is grouped by day');
  assert.equal(await page.locator('#sx-post-pst_sven .ag-post-meta').innerText(), 'Decision · relay · Sven · 3 min');
  assert.match(await page.locator('#sx-post-pst_find').innerText(), /Finding · relay · You · 5 min\s+The old table is still read\s+Two readers left\./);
  await page.locator('[data-sx-filter="plans"]').click();
  assert.deepEqual(await feed(), ['sx-post-pst_loose', 'sx-post-pst_start']);
  await page.locator('[data-sx-filter="all"]').click();
  assert.deepEqual(await feed(), ['sx-post-pst_sven', 'sx-post-pst_find', 'sx-post-pst_loose', 'sx-post-pst_start', 'sx-post-pst_done']);
  const text = await page.locator('#sessionsBody').innerText();
  assert.equal(await page.evaluate(() => window.__xss), undefined, 'server strings are escaped');
  assert.ok(text.includes('<img src=x onerror="window.__xss=1">'), 'an escaped title still reads as typed');
  assert.ok(!/\bTopic/i.test(text), 'never Topic in copy');
  assert.ok(!text.includes('Commit 0b0ee806 adds routes.'), 'what a post says to agents stays out of the feed');
  // Proof opens outside the pill.
  await page.locator('#sx-post-pst_start .ag-proof', { hasText:'PR #42' }).click();
  assert.deepEqual(await page.evaluate(() => window.opened), ['https://github.com/SendRelays/relay/pull/42']);
  await page.locator('[data-sx-filter="results"]').click();

  // Working now sits under the board in the small card, the question first.
  const working = page.locator('#sessionsBody .ag-working');
  assert.match(await working.locator('.ag-working-head').innerText(), /Working now · 2/i);
  assert.equal(await working.locator('.ag-ask').count(), 1);
  assert.match(await working.locator('.ag-ask').innerText(), /Asks you a question · Answer/);
  assert.deepEqual(await working.evaluate(el => [...el.children].slice(1, 3).map(child => child.className.split(' ')[0])), ['ag-ask', 'ag-rail-group'], 'the question comes first');
  await page.locator('#lockup #sessionsFresh [data-sx-refresh]').waitFor({ state:'attached' });
  assert.match(await page.locator('#lockup #sessionsFresh').textContent(), /Updated .*Refresh now/s);

  // A proposed change: agree, and the board says what changed.
  assert.match(await page.locator('.ag-board').innerText(), /Only the release pipeline\./);
  await page.locator('[data-sx-proposal-mode="no"][data-sx-change="chg_1"]').click();
  await page.locator('[data-sx-field="proposal.text"]').waitFor();
  await page.locator('[data-sx-proposal-cancel]').click();
  await page.locator('[data-sx-vote-yes="chg_1"]').click();
  await page.waitForFunction(() => document.getElementById('sessionsBadge').textContent === '2');
  assert.deepEqual((await callsOf(page, 'action', 'vote'))[0].slice(1), ['brd_relay', 'vote', { changeId:'chg_1', vote:'yes' }]);
  await page.locator('[data-sx-vote-yes="chg_1"]').waitFor({ state:'detached' });

  // ---- A session, from Working now: its question, answered in the person's words.
  await working.locator('.ag-ask').click();
  await page.locator('[data-sx-session-view="m_ask"]').waitFor();
  const asked = await page.locator('[data-sx-session-view="m_ask"]').innerText();
  for (const words of ['Waiting for your answer', 'Codex in the cloud', 'It asks you', 'Should I drop the old table now?']) assert.ok(asked.includes(words), `the session shows ${words}`);
  assert.equal(await page.locator('#sessionsBody .ag-feed').count(), 0, 'the session replaces the feed');
  const answer = page.locator('[data-sx-field="answer.m_ask"]');
  await answer.fill('Wait a release.');
  await page.evaluate(() => loadSessions({ quiet:true }));
  await page.waitForTimeout(100);
  assert.equal(await answer.inputValue(), 'Wait a release.', 'a poll while typing never takes the draft away');
  await page.locator('[data-sx-answer-send="m_ask"]').click();
  await page.waitForFunction(() => document.body.innerText.includes('It reads your answer at its next step.'));
  const note = (await callsOf(page, 'note'))[0][1];
  assert.equal(note.toMemberId, 'm_ask');
  assert.equal(note.message, 'Wait a release.');
  assert.match(note.idempotencyKey, /^pill_session_note_/);
  assert.deepEqual((await callsOf(page, 'member'))[0].slice(1), ['m_ask', { clearQuestion:true }]);
  // Someone else's session: what it says, and no answer box.
  await page.evaluate(() => selectSessions('brd_relay', { session:'m_sven' }));
  await page.locator('[data-sx-session-view="m_sven"]').waitFor();
  assert.match(await page.locator('[data-sx-session-view="m_sven"] .ag-mono-meta').innerText(), /^Sven · main/);
  assert.equal(await page.locator('[data-sx-session-view="m_sven"] [data-sx-field]').count(), 0);
  await page.locator('[data-sx-session-view="m_sven"] [data-sx-open="brd_relay"]', { hasText:'‹ relay' }).click();
  await page.locator('.ag-board[data-sx-board="brd_relay"] .ag-feed').first().waitFor();

  // ---- The dialogs open inside the pill, over a dimmed page.
  const layer = page.locator('#agentsLayer');
  const dialogOpen = () => page.evaluate(() => !document.getElementById('agentsLayer').hidden && document.querySelector('.card-surface').classList.contains('ag-modal-open'));

  // Edit: the name, a source, the shared description.
  await page.locator('.ag-head > [data-sx-modal="edit"]').click();
  await layer.locator('[data-sx-field="edit.name"]').waitFor();
  assert.equal(await dialogOpen(), true);
  assert.match(await layer.innerText(), /Sven votes on the source and the description/);
  await layer.locator('[data-sx-field="edit.name"]').fill('Relay monorepo');
  await layer.locator('[data-sx-field="edit.adding"]').fill('github.com/SendRelays/relay-mobile');
  await layer.locator('[data-sx-edit-add]').click();
  await layer.locator('[data-sx-field="edit.mandate"]').fill('Only the release pipeline and deploys.');
  await layer.locator('[data-sx-edit-save="brd_relay"]').click();
  await page.waitForFunction(() => document.getElementById('agentsLayer').hidden);
  assert.deepEqual((await callsOf(page, 'boardUpdate'))[0].slice(1), ['brd_relay', { name:'Relay monorepo' }]);
  assert.deepEqual((await callsOf(page, 'action', 'sources'))[0].slice(2), ['sources', { repo:'github.com/SendRelays/relay-mobile' }]);
  assert.deepEqual((await callsOf(page, 'action', 'mandate'))[0].slice(2), ['mandate', { mandate:'Only the release pipeline and deploys.' }]);
  await page.waitForFunction(() => document.querySelector('.ag-board .ag-h1')?.textContent === 'Relay monorepo');

  // History: every change, as the server keeps it.
  await page.locator('.ag-board [data-sx-modal="history"]').first().click();
  await layer.locator('.ag-hist-main').first().waitFor();
  assert.match(await layer.innerText(), /Relay monorepo: changes[\s\S]*Sven proposed a new description[\s\S]*Sven yes · You yes · 2 of 2[\s\S]*You created Relay monorepo/);
  await layer.locator('[data-sx-modal-close]').first().click();
  await page.waitForFunction(() => document.getElementById('agentsLayer').hidden);

  // Leave asks first; Cancel leaves nothing, and a press on the dimmed page closes it.
  await page.locator('.ag-head > [data-sx-modal="edit"]').click();
  await layer.locator('[data-sx-modal="leave"]').click();
  assert.match(await layer.innerText(), /Leave Relay monorepo\?/);
  await layer.locator('[data-sx-modal-close]').first().click();
  assert.equal((await callsOf(page, 'action', 'leave')).length, 0, 'cancel leaves nothing');
  await page.locator('.ag-head > [data-sx-modal="edit"]').click();
  await layer.locator('[data-sx-scrim]').click({ position:{ x:6, y:6 } });
  await page.waitForFunction(() => document.getElementById('agentsLayer').hidden);

  // Invite: contacts on Relay who aren't on the board yet.
  await page.locator('.ag-head [data-sx-invite="brd_relay"]').click();
  await layer.locator('[data-sx-invite-toggle="c:c_kiara"]').waitFor();
  assert.equal(await layer.locator('[data-sx-invite-toggle="c:c_sven"]').count(), 0, 'people already on the board are not offered');
  assert.equal(await layer.locator('[data-sx-invite-toggle="c:c_gran"]').count(), 0, 'a contact not on Relay is not offered');
  assert.equal(await layer.locator('[data-sx-invite-send]').isDisabled(), true, 'nothing picked, nothing to send');
  await layer.locator('[data-sx-invite-toggle="c:c_kiara"]').click();
  await layer.locator('[data-sx-invite-toggle="c:c_ana"]').click();
  assert.equal((await layer.locator('[data-sx-invite-send]').innerText()).trim(), 'Invite 2 people');
  assert.match(await layer.innerText(), /Sharing is two-way and can’t be taken back/);
  await layer.locator('[data-sx-invite-send]').click();
  await page.waitForFunction(() => document.getElementById('agentsLayer').hidden);
  assert.deepEqual((await callsOf(page, 'action', 'invites')).map(c => c[3]), [{ recipient:{ contactId:'c_kiara' } }, { recipient:{ contactId:'c_ana' } }]);
  assert.equal(await page.locator('[data-sx-remove], [data-sx-delete-post]').count(), 0, 'nobody removes a member or a post');

  // ---- An invitation says what joining shares before Accept, and offers Start fresh.
  await page.locator('#sessionsBody .ag-picks [data-sx-open="invite:brd_design"]').click();
  await page.locator('[data-sx-invite-card="brd_design"]').waitFor();
  const invite = await page.locator('[data-sx-invite-card="brd_design"]').innerText();
  for (const words of ['Kiara', 'Design', 'Product thinking about onboarding', 'Other project', 'Nothing shared can be taken back', 'Accept and merge', 'Start fresh', 'Decline']) {
    assert.ok(invite.includes(words), `the invitation says ${words}`);
  }
  await page.locator('[data-sx-answer="fresh"][data-sx-answer-board="brd_design"]').click();
  await page.waitForFunction(() => !document.querySelector('[data-sx-invite-card]'));
  assert.deepEqual((await callsOf(page, 'action', 'answer'))[0].slice(1), ['brd_design', 'answer', { accept:true, history:'fresh' }]);
  await page.locator('#sessionsBody .ag-picks [data-sx-open="brd_design"]').click();
  await page.locator('.ag-board[data-sx-board="brd_design"]').waitFor();
  assert.equal(await page.locator('.ag-board .ag-crumb').innerText(), 'Board for described work');
  assert.match(await page.locator('.ag-covers').innerText(), /any project/);

  // ---- New board: follow work that matches a description.
  await page.locator('#sessionsBody .ag-picks [data-sx-new-board]').click();
  await layer.locator('.ag-option-mark[data-sx-toggle="picker.desc"]').waitFor();
  await layer.locator('[data-sx-toggle="picker.picked"][data-sx-value="repo:github.com/SendRelays/relay"]').waitFor();
  assert.ok((await callsOf(page, 'localRepos')).length >= 1, 'the picker lists the repositories the server saw on this computer');
  for (const words of ['Follow a Git repository', 'Follow a whole GitHub organisation', 'Follow work that matches a description']) assert.ok((await layer.innerText()).includes(words), words);
  assert.equal(await layer.locator('[data-sx-toggle="picker.picked"][data-sx-value="repo:github.com/SendRelays/relay"]').getAttribute('aria-checked'), 'true', 'the newest repository starts picked');
  assert.equal(await layer.locator('[data-sx-create="picker"]').isDisabled(), false);
  await layer.locator('.ag-option-mark[data-sx-toggle="picker.repo"]').click();
  await layer.locator('.ag-option-mark[data-sx-toggle="picker.desc"]').click();
  await layer.locator('[data-sx-field="picker.name"]').fill('Product thinking');
  assert.equal(await layer.locator('[data-sx-create="picker"]').isDisabled(), true, 'no description, nothing to create');
  await layer.locator('[data-sx-field="picker.mandate"]').fill('Ideas and decisions about onboarding and pricing.');
  await layer.locator('[data-sx-create="picker"]').click();
  await page.locator('.ag-board[data-sx-board="brd_new"]').waitFor();
  const created = (await callsOf(page, 'create'))[0][1];
  assert.equal(created.name, 'Product thinking');
  assert.equal(created.mandate, 'Ideas and decisions about onboarding and pricing.');
  if (shots) await page.screenshot({ path:`${shots}/agents-small.png` });

  // ---- The expanded app: the tree, the board, and Working now on the right.
  await page.setViewportSize({ width:1440, height:900 });
  await page.evaluate(() => window.events.onOpenFull());
  await page.locator('#wideToggle').click();
  await page.waitForFunction(() => appExpanded && document.getElementById('card').classList.contains('wide'));
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#wideSide #sessionsSide .ag-tree').isVisible(), true, 'the boards are the sidebar');
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('card')).getPropertyValue('--wide-side').trim()), '280px');
  assert.equal(await page.locator('#sessionsBody .ag-picks').count(), 0, 'no chips beside the tree');
  assert.deepEqual(await page.locator('#sessionsSide .ag-tree [data-sx-open]').evaluateAll(els => els.map(el => el.getAttribute('data-sx-open'))), ['brd_relay', 'brd_other', 'brd_design', 'brd_new']);
  const columns = await page.evaluate(() => {
    const box = (sel) => document.querySelector(sel)?.getBoundingClientRect();
    return { side:box('#sessionsSide .ag-tree'), main:box('#sessionsBody .ag-main'), rail:box('#sessionsBody .ag-working') };
  });
  assert.ok(columns.side.right <= columns.main.left + 1 && columns.main.right <= columns.rail.left + 1, `three columns: ${JSON.stringify(columns)}`);
  assert.equal(Math.round(columns.rail.width), 300, 'Working now is a 300px rail');
  await page.locator('#sessionsSide [data-sx-open="brd_relay"]').click();
  await page.locator('.ag-board[data-sx-board="brd_relay"]').waitFor();
  assert.match(await page.evaluate(() => wideLitSelector), /sessionsSide/, 'the open board is lit in the tree');
  if (shots) await page.screenshot({ path:`${shots}/agents-wide.png` });
  // New board from the tree opens the same dialog; another tab and back keeps the tree.
  await page.locator('#sessionsSide [data-sx-new-board]').click();
  await layer.locator('.ag-option-mark[data-sx-toggle="picker.repo"]').waitFor();
  await layer.locator('[data-sx-modal-close]').first().click();
  await page.locator('.tab[data-view="relays"]').click();
  await page.locator('.tab[data-view="sessions"]').click();
  await page.locator('#sessionsSide .ag-tree').waitFor();
  await page.close();

  // ---- No boards yet: the board picker is the page.
  {
    const empty = await openPage({ empty:true });
    await empty.locator('.tab[data-view="sessions"]').click();
    await empty.locator('.ag-first').waitFor();
    const first = await empty.locator('.ag-first').innerText();
    for (const words of ['Follow a Git repository', 'Follow a whole GitHub organisation', 'Follow work that matches a description']) assert.ok(first.includes(words), words);
    assert.equal(await empty.locator('#sessionsBody .ag-picks').count(), 0, 'no chips before there is a board');
    await empty.close();
  }

  assert.deepEqual(errors, []);
  console.log('agents tab, small card and expanded app: ok');
} finally {
  await browser.close();
}
