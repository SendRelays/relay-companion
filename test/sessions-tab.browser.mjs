// The Agents tab as the approved canvas draws it: each board's page (what it
// covers, who is on it, its post cards by day and their filters), Working now,
// a session and its question, a change put to a vote, the dialogs (Edit,
// History, Leave, Invite, New board) over the page, an invitation, and the
// first run, in the expanded app's three columns; and the small card's own
// compact view (the approved "Small pill" frames P1–P7). Real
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
  return ({ sessionBoards = true, empty = false, org = false, alert = false } = {}) => {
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
        // A note one session answered "needs_owner": the person has to decide, and no session is asking them.
        now:{ needsMe:alert ? [] : [asking], alerts:alert ? [{ noteId:'nt_alert', boardId:'brd_other', from:'Picture overlays', fromMemberId:'m_from', to:'Image fullscreen scrolling in the editor', toMemberId:'m_to', authority:'peer', delivery:'note',
          message:'Please commit and push your viewer work so I can rebase on it.', conversationId:'c9', turnNumber:1, maxTurns:6, state:'answered', response:'needs_owner',
          responseText:`I was stopped mid-run, so I cannot commit without the person. ${evil}`, receipt:{ accepted:true, delivered:true, seen:true, acted:true }, createdAt:ago(190), answeredAt:ago(185),
          answerTo:{ memberId:'m_to', label:'Image fullscreen scrolling in the editor', native:{ provider:'claude', sessionId:'native-to', deviceId:'dev_1', here:true } } }] : [], working:[session('m_work')], done:[] },
        today:[],
        boards:[
          { boardId:'brd_relay', name:'relay', key:'repo:github.com/SendRelays/relay', kind:'repo', endeavour:'Relay', live:2, sessions:3, updatedAt:ago(1), shared:true, openChanges:[{ changeId:'chg_1', status:'open', proposedBy:'Sven Wellmann', votes:[{ name:'Sven Wellmann', vote:'yes' }], yes:1, people:2, needed:2, proposedAt:ago(20), description:{ from:'', to:'Only the release pipeline.' }, reason:'Mobile has its own board now.' }],
            people:[{ relayUserId:'usr_self', name:'Preview Person', state:'active', you:true }, { relayUserId:'usr_sven', name:'Sven Wellmann', state:'active', you:false }] },
          { boardId:'brd_other', name:'Other project', key:'folder:other', kind:'folder', endeavour:'', live:0, sessions:1, updatedAt:ago(600) },
          ...(org ? [
            { boardId:'brd_org', name:'Acme', key:'org:github.com/acme', kind:'org', sources:[{ key:'org:github.com/acme', kind:'org', name:'acme' }], live:0, sessions:0, updatedAt:ago(5), subBoards:['brd_api', 'brd_web'] },
            { boardId:'brd_api', name:'api', key:'repo:github.com/acme/api', kind:'repo', parentBoardId:'brd_org', synced:true, live:0, sessions:0, updatedAt:ago(5) },
            { boardId:'brd_web', name:'web', key:'repo:github.com/acme/web', kind:'repo', parentBoardId:'brd_org', synced:true, live:0, sessions:0, updatedAt:ago(5) },
          ] : []),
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
      sessionsMemberEdits:async(id)=>{ record('edits', id);
        const files = [{ path:'src/session-index.js', edits:3, firstAt:ago(40), lastAt:ago(4) }, { path:'docs/<b>notes.md', edits:1, firstAt:ago(3000), lastAt:ago(3000) },
          ...Array.from({ length:20 }, (_, index) => ({ path:`test/case-${index + 1}.test.js`, edits:1, firstAt:ago(4000 + index), lastAt:ago(4000 + index) })),
          ...'abcdefghijklmnopqrst'.split('').map((letter, index) => ({ path:`src/part-${letter}.js`, edits:1, firstAt:ago(5000 + index), lastAt:ago(5000 + index) })),
          { path:'package-lock.json', edits:1, firstAt:ago(9), lastAt:ago(9), possible:true }];
        return {ok:true,result:id === 'm_ask' ? { memberId:id, known:true, files, fileCount:files.length - 1, possibleCount:1, readAt:ago(0) } : { memberId:id, known:false, files:[], fileCount:0 }}; },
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
        if (action === 'edit') {
          board.sources = [...board.sources.filter((source) => !(input.remove || []).includes(source.key)),
            ...(input.add || []).map((item) => item.org ? { key:`org:${item.org}`, kind:'org', name:item.org.split('/').pop() } : { key:`repo:${item.repo}`, kind:'repo', name:item.repo.split('/').slice(1).join('/') })];
          if (input.mandate !== undefined) board.mandate = input.mandate;
          return {ok:true,result:{boardId:id,applied:true,sources:board.sources}}; }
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
        if (action === 'remove') { window.fixture.overview.boards = window.fixture.overview.boards.filter(b => b.boardId !== id); return {ok:true,result:{boardId:id,state:'removed'}}; }
        if (action === 'leave') { window.fixture.overview.boards = window.fixture.overview.boards.filter(b => b.boardId !== id); delete window.extraBoards[id]; return {ok:true,result:{boardId:id,state:'left'}}; }
        return {ok:false,error:'unexpected'}; },
      sessionsLocalRepos:async()=>{ record('localRepos'); return {ok:true,result:{repos:[{ key:'repo:github.com/SendRelays/relay', name:'github.com/SendRelays/relay', onThisComputer:true, lastSeenAt:ago(5) }]}}; },
      sessionsOpenFolder:async(name)=>{ record('openFolder', name); return window.folderGone ? {ok:false,error:`Relay couldn’t find ${name} on this computer.`} : {ok:true,result:{path:`/work/${name}`}}; },
      sessionsNoteDismiss:async(id)=>{ record('noteDismiss', id); window.fixture.overview.now.alerts = window.fixture.overview.now.alerts.filter(n => n.noteId !== id); return {ok:true,result:{ok:true,noteId:id}}; },
      sessionsPersonNote:async(input)=>{ record('note', input); if (input.conversationId === 'c9') window.fixture.overview.now.alerts = []; return {ok:true,result:{note:{noteId:'nt_new',receipt:{wake:'Woken through the Relay app on this computer.'}}}}; },
      sessionsOpenNative:async(input)=>{ record('openNative', input); return {ok:true,result:{opened:true}}; },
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
// The expanded app: the full Agents page.
async function expand(page) {
  await page.setViewportSize({ width:1440, height:900 });
  await page.waitForFunction(() => !!window.events.onOpenFull);
  await page.evaluate(() => window.events.onOpenFull());
  await page.locator('#wideToggle').click();
  await page.waitForFunction(() => appExpanded && document.getElementById('card').classList.contains('wide'));
}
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

  // ---- The small card: what needs you, who is working, a question, a vote,
  // one board's latest; ↗ opens the full page at the same spot (frames P1–P7).
  {
    const small = await openPage({});
    const tab = small.locator('.tab[data-view="sessions"]');
    await tab.waitFor({ state:'visible' });
    assert.match(await tab.innerText(), /^Agents/);
    // One session asks the person, one invitation, one board waiting on their vote.
    await small.waitForFunction(() => document.getElementById('sessionsBadge').textContent === '3' && !document.getElementById('sessionsBadge').classList.contains('gone'));
    await tab.click();
    await small.locator('.agc .agc-ask').first().waitFor();
    const tz = await small.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.ok((await small.evaluate(() => window.calls.filter(c => c[0] === 'overview').map(c => c[1]))).every(value => value === tz), 'the overview is asked for in this computer\'s time zone');
    assert.equal((await callsOf(small, 'localRepos')).length + (await callsOf(small, 'board')).length, 0, 'no board or repository is fetched for the list');
    assert.equal(await small.locator('#sessionsBody .ag-picks, #sessionsBody .ag-board, #sessionsBody .ag-working').count(), 0, 'none of the full page in the small card');
    assert.equal((await small.locator('#lockup #sessionsFresh').innerText()).trim(), 'Refresh now', 'the top row shows only Refresh now');
    // P1: Needs you (the question, the vote, the invitation), Working now by board.
    assert.equal(await small.locator('.agc-filter-btn').innerText(), 'All boards');
    assert.equal(await small.locator('.agc-filter-count').innerText(), '1 working');
    assert.deepEqual(await small.locator('.agc-head').allInnerTexts(), ['NEEDS YOU · 3', 'WORKING NOW · 1']);
    assert.deepEqual(await small.locator('.agc-ask-title').allInnerTexts(), ['Session m_ask', 'Sven proposes a change to relay', 'Kiara invited you to Design']);
    assert.match(await small.locator('.agc-ask').first().innerText(), /Asks you a question · relay · 2m/);
    assert.match(await small.locator('.agc-ask').nth(1).innerText(), /Your vote · 1 of 2 agree so far/);
    assert.deepEqual(await small.locator('.agc-group').allInnerTexts(), ['RELAY']);
    assert.match(await small.locator('.agc-row').innerText(), /Session m_work\s+You · 2m/);
    assert.match(await small.locator('.agc-foot').innerText(), /Finished this hour: 0\s+Full page/);
    if (shots) await small.locator('#card').screenshot({ path:`${shots}/agents-small-home.png` });
    // P4, P5: the board menu narrows the list to one board and its latest results.
    await small.locator('[data-sx-cpick]').click();
    assert.deepEqual(await small.locator('.agc-menu-item .agc-menu-name').allInnerTexts(), ['All boards', 'relay', 'Other project']);
    assert.match(await small.locator('.agc-menu-item[data-sx-cboard="brd_relay"]').innerText(), /● 1 · 2 need you/);
    assert.match(await small.locator('.agc-menu').innerText(), /New board, invite, edit: full page/);
    await small.locator('[data-sx-cboard="brd_relay"]').click();
    await small.locator('.agc-post').first().waitFor();
    assert.deepEqual(await small.locator('.agc-post-title').allInnerTexts(), ['Keep the old table a release', 'The old table is still read', 'Shipped the API'], 'decisions and results, newest first, three at most');
    assert.equal(await small.locator('.agc-post-meta').first().innerText(), 'Decision · Sven · 3 min');
    assert.deepEqual(await small.locator('.agc-ask-title').allInnerTexts(), ['Session m_ask', 'Sven proposes a change to relay'], 'the invitation shows under All boards only');
    assert.match(await small.locator('.agc-foot').innerText(), /Synced with Sven\s+Open relay/);
    if (shots) await small.locator('#card').screenshot({ path:`${shots}/agents-small-board.png` });
    await small.locator('[data-sx-cpick]').click();
    await small.locator('.agc-menu [data-sx-cboard=""]').click();
    await small.locator('.agc-filter-btn', { hasText:'All boards' }).waitFor();
    // P2: a question, answered in the person's words; a poll never takes the draft.
    await small.locator('[data-sx-cscreen="session:m_ask"]').click();
    assert.match(await small.locator('.agc-page').innerText(), /Waiting for your answer[\s\S]*Session m_ask[\s\S]*It asks you[\s\S]*Should I drop the old table now\?/);
    const answer = small.locator('[data-sx-field="answer.m_ask"]');
    await answer.fill('Wait a release.');
    await small.evaluate(() => loadSessions({ quiet:true }));
    await small.waitForTimeout(100);
    assert.equal(await answer.inputValue(), 'Wait a release.', 'a poll while typing never takes the draft away');
    await small.locator('[data-sx-answer-send="m_ask"]').click();
    await small.locator('.agc-filter').waitFor();
    const note = (await callsOf(small, 'note'))[0][1];
    assert.deepEqual([note.toMemberId, note.message], ['m_ask', 'Wait a release.']);
    assert.match(note.idempotencyKey, /^pill_session_note_/);
    assert.deepEqual((await callsOf(small, 'member'))[0].slice(1), ['m_ask', { clearQuestion:true }]);
    // P3: a vote, with what it changes; Agree goes back to the list.
    await small.locator('[data-sx-cscreen="change:brd_relay:chg_1"]').click();
    assert.match(await small.locator('.agc-page').innerText(), /Sven proposes a change to relay[\s\S]*Only the release pipeline\.[\s\S]*Mobile has its own board now\.[\s\S]*1 of 2/);
    if (shots) await small.locator('#card').screenshot({ path:`${shots}/agents-small-vote.png` });
    await small.locator('[data-sx-cvote="yes"]').click();
    await small.locator('.agc-filter').waitFor();
    assert.deepEqual((await callsOf(small, 'action', 'vote'))[0].slice(1), ['brd_relay', 'vote', { changeId:'chg_1', vote:'yes' }]);
    // P6: an invitation says what joining shares; Decline asks once more.
    await small.locator('[data-sx-cscreen="invite:brd_design"]').click();
    assert.match(await small.locator('.agc-page').innerText(), /Kiara invited you to Design[\s\S]*Joining shares everything, both ways[\s\S]*Nothing shared can be taken back/);
    await small.locator('[data-sx-decline="brd_design"]').click();
    await small.locator('[data-sx-answer="decline"][data-sx-answer-board="brd_design"]').click();
    await small.locator('.agc-filter').waitFor();
    assert.deepEqual((await callsOf(small, 'action', 'answer'))[0].slice(1), ['brd_design', 'answer', { accept:false }]);
    // ↗ opens the full page at the same board and session.
    await small.locator('[data-sx-cscreen="session:m_work"]').click();
    await small.locator('[data-sx-cfull-session="m_work"]').click();
    await small.waitForFunction(() => appExpanded);
    await small.locator('[data-sx-session-view="m_work"]').waitFor();
    assert.equal(await small.locator('.agc').count(), 0, 'the expanded app is the full page');
    await small.close();
  }
  // ---- A note between two sessions that needs the person: the tab's count is
  // explained by a row under Needs you, which opens the note and dismisses it;
  // the full page shows the same note as a card in Working now.
  {
    const small = await openPage({ alert:true });
    const tab = small.locator('.tab[data-view="sessions"]');
    await tab.waitFor({ state:'visible' });
    // The note, one invitation, one board waiting on their vote.
    await small.waitForFunction(() => document.getElementById('sessionsBadge').textContent === '3' && !document.getElementById('sessionsBadge').classList.contains('gone'));
    await tab.click();
    await small.locator('.agc .agc-ask').first().waitFor();
    assert.deepEqual(await small.locator('.agc-head').allInnerTexts(), ['NEEDS YOU · 3', 'WORKING NOW · 1']);
    assert.deepEqual(await small.locator('.agc-ask-title').allInnerTexts(), ['Image fullscreen scrolling in the editor needs you to decide', 'Sven proposes a change to relay', 'Kiara invited you to Design']);
    assert.match(await small.locator('.agc-ask').first().innerText(), /Asked by Picture overlays · Other project · 3h/);
    if (shots) await small.locator('#card').screenshot({ path:`${shots}/agents-small-note-home.png` });
    // Narrowed to another board, the note is not that board's.
    await small.locator('[data-sx-cpick]').click();
    assert.match(await small.locator('.agc-menu-item[data-sx-cboard="brd_other"]').innerText(), /1 needs you/);
    await small.locator('[data-sx-cboard="brd_relay"]').click();
    await small.locator('.agc-filter-btn', { hasText:'relay' }).waitFor();
    assert.deepEqual(await small.locator('.agc-ask-title').allInnerTexts(), ['Sven proposes a change to relay']);
    await small.locator('[data-sx-cpick]').click();
    await small.locator('.agc-menu [data-sx-cboard=""]').click();
    await small.locator('.agc-filter-btn', { hasText:'All boards' }).waitFor();
    // The note's screen: what was asked, what the session answered, and their answer to it.
    await small.locator('[data-sx-cscreen="note:nt_alert"]').click();
    assert.match(await small.locator('.agc-page').innerText(), /Needs you · Other project[\s\S]*Image fullscreen scrolling in the editor needs you to decide[\s\S]*Picture overlays asked[\s\S]*Please commit and push[\s\S]*It answered that only you can decide[\s\S]*I was stopped mid-run[\s\S]*Dismiss/i);
    assert.equal(await small.evaluate(() => window.__xss), undefined, 'a session\'s words are text, never markup');
    assert.equal(await small.locator('[data-sx-cfull-session="m_to"]').count(), 1, 'the session that answered opens on the full page');
    if (shots) await small.locator('#card').screenshot({ path:`${shots}/agents-small-note.png` });
    // Their answer goes to that session, in the note's own conversation, and the note is gone.
    await small.locator('[data-sx-open-native="native-to"]').click();
    assert.deepEqual((await callsOf(small, 'openNative')).map(c => c[1]), [{ provider:'claude', sessionId:'native-to' }]);
    assert.equal(await small.locator('[data-sx-note-answer="nt_alert"]').isDisabled(), true, 'nothing to send yet');
    await small.locator('[data-sx-field="answer.note:nt_alert"]').fill('Yes, commit it.');
    if (shots) await small.locator('#card').screenshot({ path:`${shots}/agents-small-note-answer.png` });
    await small.locator('[data-sx-note-answer="nt_alert"]').click();
    await small.locator('.agc-page', { hasText:'Sent to “Image fullscreen scrolling in the editor”: “Yes, commit it.”' }).waitFor();
    const [answered] = (await callsOf(small, 'note')).map(c => c[1]);
    assert.deepEqual({ ...answered, idempotencyKey:'' }, { toMemberId:'m_to', message:'Yes, commit it.', conversationId:'c9', idempotencyKey:'' });
    assert.deepEqual(await callsOf(small, 'noteDismiss'), []);
    await small.locator('[data-sx-cback]').click();
    await small.locator('.agc-filter').waitFor();
    assert.deepEqual(await small.locator('.agc-ask-title').allInnerTexts(), ['Sven proposes a change to relay', 'Kiara invited you to Design']);
    await small.waitForFunction(() => document.getElementById('sessionsBadge').textContent === '2');
    await small.close();

    const wide = await openPage({ alert:true }, { width:1280, height:800 });
    await wide.locator('.tab[data-view="sessions"]').click();
    await wide.locator('[data-sx-cfull=""]').last().click();
    await wide.waitForFunction(() => appExpanded);
    const card = wide.locator('.ag-working .ag-note');
    await card.waitFor();
    assert.match(await card.innerText(), /Image fullscreen scrolling in the editor needs you to decide[\s\S]*Other project · Asked by Picture overlays · 3h[\s\S]*I was stopped mid-run[\s\S]*Send[\s\S]*Open in Claude[\s\S]*Open session[\s\S]*Dismiss/);
    if (shots) await wide.screenshot({ path:`${shots}/agents-wide-note.png` });
    await card.locator('[data-sx-note-dismiss="nt_alert"]').click();
    await wide.waitForFunction(() => !document.querySelector('.ag-working .ag-note'));
    assert.deepEqual((await callsOf(wide, 'noteDismiss')).map(c => c[1]), ['nt_alert']);
    await wide.close();
  }
  // ---- No boards yet: the small card asks to set one up on the full page (P7).
  {
    const empty = await openPage({ empty:true });
    await empty.locator('.tab[data-view="sessions"]').click();
    await empty.locator('.agc-first').waitFor();
    assert.match(await empty.locator('.agc-first').innerText(), /See what your AI sessions are doing[\s\S]*Set up a board[\s\S]*Opens the full page\./);
    await empty.locator('.agc-first [data-sx-cfull]').click();
    await empty.waitForFunction(() => appExpanded);
    await empty.locator('.ag-first').waitFor();
    await empty.close();
  }

  // ---- The full page, in the expanded app: the board's page and Working now.
  const page = await openPage({});
  const tab = page.locator('.tab[data-view="sessions"]');
  await tab.waitFor({ state:'visible' });
  await expand(page);
  await tab.click();
  await page.locator('.ag-board[data-sx-board="brd_relay"]').waitFor();
  assert.equal(await page.evaluate(() => document.body.innerText.includes('refreshes every')), false, 'no refresh note');
  assert.ok((await page.locator('#sessionsSide [data-sx-open]').evaluateAll(els => els.map(el => el.getAttribute('data-sx-open')))).includes('brd_relay'));

  // The header: kind, name, who it syncs with, what it covers, Edit and Invite.
  assert.equal(await page.locator('.ag-board .ag-crumb').innerText(), 'Repository');
  assert.equal(await page.locator('.ag-board .ag-h1').innerText(), 'relay');
  assert.match(await page.locator('.ag-board .ag-people').innerText(), /Synced with Sven/);
  assert.equal(await page.locator('.ag-board .ag-people .ag-av').count(), 2, 'both people as avatars');
  assert.deepEqual(await page.locator('.ag-covers .ag-chip-text').allInnerTexts(), ['SendRelays/relay', 'SendRelays/relay-companion'], 'named from the key, never the board');
  assert.equal((await page.locator('.ag-head [data-sx-invite="brd_relay"]').innerText()).trim(), 'Invite to relay');

  // A folder board's tag opens the folder in the file explorer, or says it is not here.
  await page.locator('#sessionsSide [data-sx-open="brd_other"]').click();
  const folderTag = page.locator('.ag-covers [data-sx-open-folder="other"]');
  await folderTag.click();
  assert.deepEqual(await callsOf(page, 'openFolder'), [['openFolder', 'other']]);
  await page.waitForFunction(() => !document.querySelector('[data-sx-open-folder]').disabled);
  assert.equal(await page.locator('.ag-head .ag-error').count(), 0);
  if (shots) { await folderTag.hover(); await page.screenshot({ path:`${shots}/agents-folder-tag.png` }); }
  await page.evaluate(() => { window.folderGone = true; });
  await folderTag.click();
  await page.locator('.ag-head .ag-error', { hasText:'couldn’t find other on this computer' }).waitFor();
  if (shots) await page.screenshot({ path:`${shots}/agents-folder-tag-missing.png` });
  await page.locator('#sessionsSide [data-sx-open="brd_relay"]').click();
  await page.locator('.ag-board[data-sx-board="brd_relay"]').waitFor();
  assert.equal(await page.locator('.ag-covers [data-sx-open-folder], .ag-head .ag-error').count(), 0, 'a repository\'s tag stays plain');

  // The feed: one card per piece of work, by day, decisions and results first.
  const feed = () => page.locator('.ag-feed [data-sx-post]').evaluateAll(items => items.map(item => item.id));
  assert.deepEqual(await page.locator('.ag-pills .ag-pill').allInnerTexts(), ['Decisions & results', 'Plans', 'Everything', 'Everyone', 'Mine', 'Others']);
  assert.deepEqual(await page.locator('.ag-pill.on').allInnerTexts(), ['Decisions & results', 'Everyone']);
  // A piece of work keeps all its posts when any of them passes the filter.
  assert.deepEqual(await feed(), ['sx-post-pst_sven', 'sx-post-pst_find', 'sx-post-pst_start', 'sx-post-pst_done']);
  assert.ok((await page.locator('.ag-day-label').allInnerTexts()).every(label => label === 'Today' || label === 'Yesterday'), 'the feed is grouped by day');
  assert.match(await page.locator('#sx-post-pst_sven').innerText(), /^Decision · single post · 3 min\s+Keep the old table a release\s+SW\s+Sven\s+·/);
  // One person over several sessions: the card names the person, each post its session.
  assert.match(await page.locator('.ag-tcard', { has:page.locator('#sx-post-pst_find') }).locator('.ag-tc-left').innerText(), /^● In progress · 2 posts · last 5 min\s+Agents tab\s+You$/);
  assert.match(await page.locator('#sx-post-pst_find').innerText(), /Finding\s+·\s+Session m_ask\s+·\s+5 min\s+The old table is still read\. Two readers left\./);
  await page.locator('[data-sx-filter="plans"]').click();
  assert.deepEqual(await feed(), ['sx-post-pst_find', 'sx-post-pst_start', 'sx-post-pst_loose']);
  await page.locator('[data-sx-filter="all"]').click();
  assert.deepEqual(await feed(), ['sx-post-pst_sven', 'sx-post-pst_find', 'sx-post-pst_start', 'sx-post-pst_loose', 'sx-post-pst_done']);
  const text = await page.locator('#sessionsBody').innerText();
  assert.equal(await page.evaluate(() => window.__xss), undefined, 'server strings are escaped');
  assert.ok(text.includes('<img src=x onerror="window.__xss=1">'), 'an escaped title still reads as typed');
  assert.ok(!/\bTopic/i.test(text), 'never Topic in copy');
  assert.ok(!text.includes('Commit 0b0ee806 adds routes.'), 'what a post says to agents stays out of the feed');
  // Proof opens outside the pill.
  await page.locator('#sx-post-pst_start .ag-proof', { hasText:'PR #42' }).click();
  assert.deepEqual(await page.evaluate(() => window.opened), ['https://github.com/SendRelays/relay/pull/42']);
  await page.locator('[data-sx-filter="results"]').click();

  // Working now, the question first.
  const working = page.locator('#sessionsBody .ag-working');
  assert.equal(await working.locator('.ag-working-head').innerText(), 'Working now');
  assert.equal(await working.locator('.ag-working-count').innerText(), '2 sessions');
  assert.equal(await working.locator('.ag-ask').count(), 1);
  assert.match(await working.locator('.ag-ask').innerText(), /Asks you a question · Answer/);
  assert.deepEqual(await working.evaluate(el => [...el.children].slice(1, 3).map(child => child.className.split(' ')[0])), ['ag-ask', 'ag-rail-group'], 'the question comes first');

  // A proposed change: agree, and the board says what changed.
  assert.match(await page.locator('.ag-board').innerText(), /Only the release pipeline\./);
  assert.match(await page.locator('.ag-callout').first().innerText(), /Sven proposes a change to relay\s*Needs your vote/);
  if (shots) await page.locator('.ag-callout').first().screenshot({ path:`${shots}/agents-proposal.png` });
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
  // Every file the session edited, committed or not, and when: the first 20, then the rest.
  await page.locator('.ag-edit').first().waitFor();
  assert.equal(await page.locator('.ag-edit').count(), 20);
  assert.match(await page.locator('.ag-edit').first().innerText(), /src\/session-index\.js\s+3 edits · /);
  assert.match(await page.locator('.ag-edit').nth(1).innerText(), /docs\/<b>notes\.md\s+1 edit · /);
  if (shots) await page.screenshot({ path:`${shots}/agents-session-edits.png` });
  // Files whose names differ only in their numbers are one row, which opens.
  const fold = page.locator('[data-sx-edits-fold]');
  assert.equal(await fold.count(), 1);
  assert.match(await fold.innerText(), /test\/case-\*\.test\.js\s+20 files · 20 edits · /);
  await fold.click();
  assert.equal(await page.locator('.ag-edits.nested .ag-edit').count(), 20);
  assert.match(await page.locator('.ag-edits.nested .ag-edit').first().innerText(), /^case-1\.test\.js\s+1 edit · /);
  if (shots) await page.screenshot({ path:`${shots}/agents-session-fold.png` });
  await fold.click();
  assert.equal(await page.locator('.ag-edits.nested').count(), 0);
  assert.equal(await page.locator('[data-sx-edits-all]').innerText(), 'Show 4 more');
  await page.locator('[data-sx-edits-all]').click();
  assert.equal(await page.locator('.ag-edit').count(), 24);
  // A file that only changed while one of its commands ran is said to be a guess.
  assert.match(await page.locator('.ag-edit').last().innerText(), /package-lock\.json\s+Possibly · 1 edit · /);
  assert.ok((await page.locator('[data-sx-session-view="m_ask"]').innerText()).toLowerCase().includes('every file it edited · 42, and 1 possibly'));
  if (shots) { await page.locator('.ag-edit').last().scrollIntoViewIfNeeded(); await page.screenshot({ path:`${shots}/agents-session-possibly.png` }); }
  assert.equal(await page.locator('[data-sx-edits-all]').count(), 0);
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
  assert.equal(await page.locator('[data-sx-session-view="m_sven"] .ag-edit').count(), 0, 'another session shows none of the last one\'s files');
  await page.locator('[data-sx-session-view="m_sven"] [data-sx-open="brd_relay"]', { hasText:'‹ relay' }).click();
  await page.locator('.ag-board[data-sx-board="brd_relay"] .ag-feed').first().waitFor();

  // ---- The dialogs open inside the pill, over a dimmed page.
  const layer = page.locator('#agentsLayer');
  const dialogOpen = () => page.evaluate(() => !document.getElementById('agentsLayer').hidden && document.querySelector('.card-surface').classList.contains('ag-modal-open'));

  // Edit: the name; under Git an organisation and a repository told apart as
  // they are typed, a source marked for removal; the shared description. One
  // save is one change (Shane, 2026-12-10).
  await page.locator('.ag-head > [data-sx-modal="edit"]').click();
  await layer.locator('[data-sx-field="edit.name"]').waitFor();
  assert.equal(await dialogOpen(), true);
  assert.match(await layer.innerText(), /Sven votes on the source and the description/);
  assert.match(await layer.innerText(), /GIT[\s\S]*Organisations[\s\S]*Repositories/i);
  await layer.locator('[data-sx-field="edit.name"]').fill('Relay monorepo');
  await layer.locator('[data-sx-field="edit.adding"]').fill('SendRelays');
  assert.match(await layer.innerText(), /Organisation github\.com\/sendrelays: every repository under it lands on this board/);
  assert.equal(await layer.locator('[data-sx-edit-add]').innerText(), 'Add organisation');
  await layer.locator('[data-sx-field="edit.adding"]').fill('github.com/SendRelays/relay-mobile');
  assert.equal(await layer.locator('[data-sx-edit-add]').innerText(), 'Add repository');
  await layer.locator('[data-sx-edit-add]').click();
  await layer.locator('[data-sx-edit-remove="repo:github.com/SendRelays/relay-companion"]').click();
  assert.equal(await layer.locator('.ag-src.off').count(), 1, 'marked, not gone');
  assert.match(await layer.innerText(), /relay-companion: removed if the change passes/);
  if (shots) await page.screenshot({ path:`${shots}/agents-edit.png` });
  await layer.locator('[data-sx-field="edit.mandate"]').fill('Only the release pipeline and deploys.');
  await layer.locator('[data-sx-edit-save="brd_relay"]').click();
  await page.waitForFunction(() => document.getElementById('agentsLayer').hidden);
  assert.deepEqual((await callsOf(page, 'boardUpdate'))[0].slice(1), ['brd_relay', { name:'Relay monorepo' }]);
  assert.deepEqual((await callsOf(page, 'action', 'edit')).map((call) => call.slice(2)), [['edit', { mandate:'Only the release pipeline and deploys.', add:[{ repo:'github.com/sendrelays/relay-mobile' }], remove:['repo:github.com/SendRelays/relay-companion'] }]]);
  assert.equal((await callsOf(page, 'action', 'sources')).length + (await callsOf(page, 'action', 'mandate')).length, 0, 'no write per field');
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

  // Remove: a board only you are on. It asks first, then leaves the list and another board opens.
  await page.evaluate(() => {
    window.extraBoards.brd_loose = { board:{ boardId:'brd_loose', name:'dustup', key:'repo:github.com/shane/dustup', kind:'repo', sources:[{ key:'repo:github.com/shane/dustup', kind:'repo', name:'shane/dustup' }], mandate:'', yourNote:'',
      people:[{ relayUserId:'usr_self', name:'Preview Person', state:'active', you:true }], shareable:true, createdAt:new Date().toISOString() }, sessions:[], threads:[], posts:[], notes:[] };
    window.fixture.overview.boards.push({ ...window.extraBoards.brd_loose.board, live:0, sessions:0, updatedAt:new Date().toISOString() });
    window.events.onSessionsChanged?.();
  });
  await page.evaluate(() => document.querySelector('[data-sx-open="brd_relay"]').click());
  await page.locator('[data-sx-open="brd_loose"]').first().waitFor({ timeout:20000 });
  await page.locator('[data-sx-open="brd_loose"]').first().click();
  await page.locator('.ag-head > [data-sx-modal="edit"]').click();
  assert.equal(await layer.locator('[data-sx-modal="leave"]').count(), 0, 'nobody else is on it: there is nothing to leave');
  await layer.locator('[data-sx-modal="remove"]').click();
  assert.match(await layer.innerText(), /Remove dustup\?[\s\S]*Nothing posted on it is deleted[\s\S]*comes back if you work there again/);
  if (process.env.RELAY_SHOT_DIR) await page.screenshot({ path:`${process.env.RELAY_SHOT_DIR}/pill-remove.png` });
  await layer.locator('[data-sx-remove="brd_loose"]').click();
  await page.waitForFunction(() => document.getElementById('agentsLayer').hidden);
  assert.equal((await callsOf(page, 'action', 'remove')).length, 1);
  assert.equal(await page.locator('[data-sx-open="brd_loose"]').count(), 0, 'it is off the list');
  if (process.env.RELAY_SHOT_DIR) await page.screenshot({ path:`${process.env.RELAY_SHOT_DIR}/pill-removed.png` });
  assert.equal(await page.locator('.ag-h1').count(), 1, 'another board is open instead');
  await page.locator('[data-sx-open="brd_relay"]').first().click();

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
  await page.locator('#sessionsSide [data-sx-open="invite:brd_design"]').click();
  await page.locator('[data-sx-invite-card="brd_design"]').waitFor();
  const invite = await page.locator('[data-sx-invite-card="brd_design"]').innerText();
  for (const words of ['Kiara', 'Design', 'Product thinking about onboarding', 'Other project', 'Nothing shared can be taken back', 'Accept and merge', 'Start fresh', 'Decline']) {
    assert.ok(invite.includes(words), `the invitation says ${words}`);
  }
  await page.locator('[data-sx-answer="fresh"][data-sx-answer-board="brd_design"]').click();
  await page.waitForFunction(() => !document.querySelector('[data-sx-invite-card]'));
  assert.deepEqual((await callsOf(page, 'action', 'answer'))[0].slice(1), ['brd_design', 'answer', { accept:true, history:'fresh' }]);
  await page.locator('#sessionsSide [data-sx-open="brd_design"]').click();
  await page.locator('.ag-board[data-sx-board="brd_design"]').waitFor();
  assert.equal(await page.locator('.ag-board .ag-crumb').innerText(), 'Board for described work');
  assert.match(await page.locator('.ag-covers').innerText(), /any project/);

  // ---- New board: follow work that matches a description.
  await page.locator('#sessionsSide [data-sx-new-board]').click();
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

  // ---- The expanded app's columns: the tree, the board, and Working now on the right.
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
  // The dividers drag, and the widths are kept (Shane, 2026-12-10).
  const drag = async (sel, dx) => {
    const box = await page.locator(sel).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + 200, { steps:4 });
    await page.mouse.up();
  };
  await drag('#agentsSeam', 80);
  await drag('#sessionsBody [data-sx-divider="right"]', -100);
  await page.waitForTimeout(100); // reduced motion still runs a 1ms transition
  const widths = await page.evaluate(() => ({ side:Math.round(document.querySelector('#sessionsSide .ag-tree').getBoundingClientRect().width), rail:Math.round(document.querySelector('#sessionsBody .ag-working').getBoundingClientRect().width), kept:JSON.parse(localStorage.getItem('relay.agents.columns')) }));
  assert.deepEqual(widths.kept, { left:360, right:400 });
  const used = await page.evaluate(() => ({ ...agentsColumns(), card:document.getElementById('card').clientWidth }));
  assert.equal(widths.rail, used.right, 'the column takes the width in use');
  assert.ok(used.right > 300 && used.left > 280 && used.card - used.left - used.right >= 420, `both widened, the board keeps 420px: ${JSON.stringify(used)}`);
  // A post card opens in the right-hand column in place of Working now; x goes back.
  await page.locator('[data-sx-filter="all"]').click();
  await page.locator('.ag-feed [data-sx-post="pst_start"]').click();
  await page.locator('.ag-postpanel').waitFor();
  const panel = await page.locator('.ag-postpanel').innerText();
  for (const words of ['Starting the Agents tab', 'Feed first.', 'Commit 0b0ee806 adds routes.', 'In this thread · 2']) assert.ok(panel.toLowerCase().includes(words.toLowerCase()), words);
  assert.equal(await page.locator('#sessionsBody [aria-label="Working now"]').count(), 0);
  if (shots) await page.screenshot({ path:`${shots}/agents-post.png` });
  await page.locator('.ag-postpanel [data-sx-post="pst_find"]').click();
  await page.waitForFunction(() => document.querySelector('.ag-postpanel-title')?.textContent === 'The old table is still read');
  await page.locator('[data-sx-post-close]').click();
  await page.locator('#sessionsBody [aria-label="Working now"]').waitFor();
  await page.locator('.ag-feed [data-sx-post="pst_start"]').click();
  await page.keyboard.press('Escape');
  await page.locator('#sessionsBody [aria-label="Working now"]').waitFor();
  // New board from the tree opens the same dialog; another tab and back keeps the tree.
  await page.locator('#sessionsSide [data-sx-new-board]').click();
  await layer.locator('.ag-option-mark[data-sx-toggle="picker.repo"]').waitFor();
  await layer.locator('[data-sx-modal-close]').first().click();
  await page.locator('.tab[data-view="relays"]').click();
  await page.locator('.tab[data-view="sessions"]').click();
  await page.locator('#sessionsSide .ag-tree').waitFor();
  await page.close();

  // ---- The pencil beside the board's name renames it in place; Escape closes it, Enter saves.
  {
    const named = await openPage({});
    await expand(named);
    await named.locator('.tab[data-view="sessions"]').click();
    await named.locator('.ag-board[data-sx-board="brd_relay"]').waitFor();
    await named.locator('[data-sx-rename="brd_relay"]').click();
    const nameField = named.locator('[data-sx-field="rename.name"]');
    await nameField.waitFor();
    assert.equal(await nameField.inputValue(), 'relay');
    assert.equal(await nameField.evaluate(el => el === document.activeElement), true, 'the field takes the focus');
    assert.match(await named.locator('.ag-board').innerText(), /Only you see this name/, 'a shared board says the name is yours alone');
    await nameField.press('Escape');
    await nameField.waitFor({ state:'detached' });
    await named.locator('[data-sx-rename="brd_relay"]').click();
    await nameField.fill('relay server');
    // Enter and Escape that pick or drop a word still being composed are not answers.
    await nameField.evaluate(el => { for (const key of ['Enter', 'Escape']) el.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing:true, bubbles:true, cancelable:true })); });
    assert.equal(await nameField.inputValue(), 'relay server');
    assert.deepEqual(await callsOf(named, 'boardUpdate'), [], 'nothing is saved mid-word');
    await nameField.press('Enter');
    await named.locator('.ag-board .ag-h1', { hasText:'relay server' }).waitFor();
    assert.deepEqual((await callsOf(named, 'boardUpdate')).map(call => call.slice(1)), [['brd_relay', { name:'relay server' }]]);
    await named.close();
  }

  // ---- An organisation board folds its sub-boards away under the caret
  // (Shane, 2026-12-11), stays folded on this computer, and still shows the
  // sub-board that is open.
  {
    const folding = await openPage({ org:true });
    await expand(folding);
    await folding.locator('.tab[data-view="sessions"]').click();
    const side = folding.locator('#sessionsSide');
    const rows = () => side.locator('[data-sx-open]').evaluateAll(els => els.map(el => el.getAttribute('data-sx-open')));
    await side.locator('[data-sx-open="brd_api"]').waitFor();
    assert.ok((await rows()).includes('brd_web'));
    assert.equal(await side.locator('[data-sx-collapse="brd_relay"]').count(), 0, 'a board without sub-boards has no caret');
    if (shots) await side.screenshot({ path:`${shots}/agents-tree-open.png` });
    await side.locator('[data-sx-collapse="brd_org"]').click();
    await side.locator('[data-sx-open="brd_api"]').waitFor({ state:'detached' });
    assert.ok(!(await rows()).includes('brd_web'), 'folded: no sub-boards');
    assert.ok((await rows()).includes('brd_org'), 'the organisation stays');
    assert.equal(await side.locator('[data-sx-modal="sub:brd_org"]').count(), 0, 'folded: no + Sub-board');
    assert.equal(await side.locator('[data-sx-collapse="brd_org"]').getAttribute('aria-expanded'), 'false');
    if (shots) await side.screenshot({ path:`${shots}/agents-tree-folded.png` });
    await folding.reload();
    await folding.locator('.tab[data-view="sessions"]').click().catch(() => {});
    await expand(folding).catch(() => {});
    await folding.locator('.tab[data-view="sessions"]').click();
    await side.locator('[data-sx-open="brd_org"]').waitFor();
    assert.ok(!(await rows()).includes('brd_api'), 'still folded after a reload');
    await side.locator('[data-sx-collapse="brd_org"]').click();
    await side.locator('[data-sx-open="brd_api"]').click();
    await side.locator('[data-sx-collapse="brd_org"]').click();
    await folding.waitForFunction(() => !document.querySelector('#sessionsSide [data-sx-open="brd_web"]'));
    assert.deepEqual((await rows()).filter(id => id.startsWith('brd_api') || id.startsWith('brd_web')), ['brd_api'], 'folded, the open sub-board still shows');
    await folding.close();
  }

  // ---- No boards yet: the board picker is the full page.
  {
    const empty = await openPage({ empty:true });
    await expand(empty);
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
