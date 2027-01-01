(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.RelaySessionsView = api;
})(globalThis, function () {
  "use strict";
  // The Agents tab (docs/AGENTS_BOARDS_DESIGN.md): Claude Code and Codex
  // sessions, local and cloud, on boards the person keeps alone or shares with
  // their contacts. A board says what it covers (its sources and mandate) and
  // who is on it; another person's sessions and posts carry their name. A port of the website's console (apps/web/src/lib/session-boards.ts
  // and apps/web/src/app/app/agents/*) into plain HTML strings for the pill.
  //
  // Every line here is a session's own report. Plans and findings are worded
  // as what a session said, "achieved" comes only from posts the API labelled
  // as events, and observed facts (what Relay saw: state, branch, worktree,
  // dirty files) are set in mono and muted, apart from declared lines.
  //
  // Every string from the server goes through esc(). Builders are pure: they
  // take the API's view and a context of UI state and return markup; the
  // renderer in inbox.html owns state, IPC and events (data-sx-* attributes).

  const UNBOARDED = "unboarded";

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ---------------------------------------------------------------------------
  // Pure helpers, the same rules as the website's lib

  function providerLabel(provider) {
    if (provider === "claude") return "Claude Code";
    if (provider === "codex") return "Codex";
    return "Agent";
  }

  const STATE_LABEL = { working: "Working", needs_input: "Needs input", idle: "Idle", dormant: "Quiet", failed: "Failed", ended: "Ended" };
  function stateLabel(state) { return STATE_LABEL[state] || String(state || ""); }
  function stateTone(state) {
    if (state === "working") return "good";
    if (state === "needs_input") return "warn";
    if (state === "failed") return "bad";
    return "neutral";
  }

  const REASON_LABEL = { question: "Asked you a question", failed: "Failed", needs_input: "Waiting for input" };
  function reasonLabel(reason) { return REASON_LABEL[reason] || String(reason || ""); }

  /** How a session's own post reads in "Said": a plan is planned, never done. */
  function saidVerb(nature) {
    switch (nature) {
      case "plan": return "planned";
      case "finding": return "found";
      case "decision": return "decided";
      case "opinion": return "thinks";
      case "question": return "asked";
      case "event": return "reported";
      default: return "said";
    }
  }

  /** The four receipt steps (plan, section 6), each marked reached or not. */
  function receiptLadder(receipt) {
    const r = receipt || {};
    return [
      { key: "accepted", label: "Accepted", done: Boolean(r.accepted) },
      { key: "delivered", label: "Delivered", done: Boolean(r.delivered) },
      { key: "seen", label: "Seen", done: Boolean(r.seen) },
      { key: "acted", label: "Answered", done: Boolean(r.acted) },
    ];
  }

  /** The furthest step reached, counting only an unbroken run from the start. */
  function receiptReached(receipt) {
    let reached = null;
    for (const step of receiptLadder(receipt)) {
      if (!step.done) break;
      reached = step.key;
    }
    return reached;
  }

  function clipText(value, max) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    return text.length > max ? `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…` : text;
  }

  /** The human line for a note: its forHuman, or the start of its agent text. */
  function noteHumanLine(note, max = 180) {
    if (note?.forHuman && String(note.forHuman).trim()) return { text: clipText(note.forHuman, max), fromAgentText: false };
    return { text: clipText(note?.message || "", max), fromAgentText: true };
  }

  function authorityLabel(authority) {
    if (authority === "person") return "From you";
    if (authority === "peer_advisory") return "Peer, advisory only";
    if (authority === "other_person") return "Another person's session, information only";
    return "Peer";
  }

  function responseLabel(response) {
    switch (response) {
      case "agree": return "Agreed";
      case "decline": return "Declined";
      case "needs_owner": return "Needs you";
      case "acknowledged": return "Acknowledged";
      default: return "";
    }
  }

  /** Why a note is in front of the person, matching the API's alert rules. */
  function alertReason(note) {
    if (note?.response === "needs_owner") return "A session answered that this needs you";
    if (note?.delivery === "urgent" && note?.response === "decline") return "An urgent stop was declined";
    if (note?.receipt?.escalated) return "An urgent stop has had no answer";
    return "Needs a look";
  }

  /**
   * A note between sessions that the API put in front of the person
   * (alertReason), in words for a row: which session it is and what happened.
   */
  function noteAlertWords(note) {
    const to = note?.to || "A session";
    const from = note?.from || "another session";
    if (note?.response === "needs_owner") return { title: `${to} needs you to decide`, what: `Asked by ${from}`, said: "It answered that only you can decide" };
    if (note?.delivery === "urgent" && note?.response === "decline") return { title: `${to} declined an urgent stop`, what: `Asked by ${from}`, said: "It declined, and the two sessions did not settle it" };
    return { title: `${to} has not answered an urgent stop`, what: `Asked by ${from}`, said: "It has not answered" };
  }

  /**
   * The session a note's answer goes to. The API names it (it is the person's
   * own even when the note went to someone else's); an older API leaves it out.
   */
  function noteAnswerTo(note) {
    return note?.answerTo?.memberId ? note.answerTo : { memberId: note?.toMemberId || "", label: note?.to || "that session" };
  }

  /** Open a session's own conversation in its app: only for one on this computer (main marks it). */
  function openNativeAttrs(native) {
    if (!native?.here || !native.sessionId) return null;
    return { "data-sx-open-native": native.sessionId, "data-sx-native-provider": native.provider === "codex" ? "codex" : "claude" };
  }
  function openNativeLabel(native) { return native?.provider === "codex" ? "Open in Codex" : "Open in Claude"; }

  /** The notes that need the person: all of them, or one board's and its sub-boards'. */
  function noteAlerts(overview, boardId = "") {
    const scope = boardId ? boardFamily(list(overview?.boards), boardId) : null;
    return list(overview?.now?.alerts).filter((note) => note?.noteId && (!scope || scope.has(note.boardId || "")));
  }

  function hasHiddenDirective(note) {
    return Array.isArray(note?.flags) && note.flags.includes("directive_not_in_forHuman");
  }

  function endeavourLabel(endeavour) { return String(endeavour || "").trim() || "No endeavour"; }

  function closeReasonLabel(reason) {
    switch (reason) {
      case "overridden": return "released by you";
      case "lapsed": return "lapsed (a cloud session went quiet for a day)";
      case "session_ended": return "the session ended";
      case "done": return "done";
      case "abandoned": return "abandoned";
      case "impossible": return "impossible";
      default: return String(reason || "");
    }
  }

  function intentStateLabel(intent) {
    if (intent?.state === "closed") return intent.closeReason ? `Closed: ${closeReasonLabel(intent.closeReason)}` : "Closed";
    return "Plan";
  }

  function safeHttpUrl(value) {
    try {
      const url = new URL(String(value || ""));
      return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Links for a post's proof. A commit or a bare PR number becomes a GitHub
   * link only when the board is keyed on a github.com repository; anything
   * else is shown as text rather than guessed at.
   */
  function proofLinks(proof, boardKey = "") {
    if (!proof || typeof proof !== "object") return [];
    const repo = /^repo:github\.com\/([^/]+\/[^/]+)$/.exec(String(boardKey || ""))?.[1];
    const links = [];
    if (proof.commit) {
      const sha = String(proof.commit).trim();
      const hex = /^[0-9a-f]{7,40}$/i.test(sha);
      const href = safeHttpUrl(sha) ?? (repo && hex ? `https://github.com/${repo}/commit/${sha}` : undefined);
      links.push({ kind: "commit", label: hex ? sha.slice(0, 8) : clipText(sha, 40), href });
    }
    if (proof.pr) {
      const pr = String(proof.pr).trim();
      const number = /^#?(\d+)$/.exec(pr)?.[1];
      const href = safeHttpUrl(pr) ?? (repo && number ? `https://github.com/${repo}/pull/${number}` : undefined);
      const fromUrl = /\/pull\/(\d+)/.exec(pr)?.[1];
      links.push({ kind: "pr", label: number || fromUrl ? `PR #${number || fromUrl}` : clipText(pr, 40), href });
    }
    if (proof.url) {
      const href = safeHttpUrl(String(proof.url).trim());
      let label = clipText(proof.url, 40);
      if (href) {
        const url = new URL(href);
        label = clipText(`${url.host}${url.pathname === "/" ? "" : url.pathname}`, 40);
      }
      links.push({ kind: "url", label, href });
    }
    return links;
  }

  function overviewCounts(overview) {
    const now = overview?.now || {};
    return {
      needsMe: (now.needsMe?.length || 0) + (now.alerts?.length || 0),
      working: now.working?.length || 0,
      done: now.done?.length || 0,
      boards: overview?.boards?.length || 0,
    };
  }

  function relativeTime(value, now = Date.now()) {
    if (!value) return "";
    const then = Date.parse(value);
    if (!Number.isFinite(then)) return "";
    const diff = Math.max(0, now - then);
    const minute = 60_000, hour = 60 * minute, day = 24 * hour;
    if (diff < minute) return "just now";
    if (diff < hour) return `${Math.round(diff / minute)}m ago`;
    if (diff < day) return `${Math.round(diff / hour)}h ago`;
    if (diff < 7 * day) return `${Math.round(diff / day)}d ago`;
    return new Date(then).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function clockTime(value) {
    if (!value) return "";
    const then = new Date(value);
    if (Number.isNaN(then.getTime())) return "";
    return then.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }

  const list = (value) => (Array.isArray(value) ? value : []);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  // A dirty-file reading older than this is dimmed: the checkout may have moved on.
  const DIRTY_STALE_MS = 10 * 60_000;

  /**
   * How the checkout's uncommitted files read on a session: "19 uncommitted in
   * the checkout · checked 7m ago". The files are the checkout's, not the
   * session's, and the reading is from a moment in time, so both are said.
   */
  function dirtySummary(session, now = Date.now()) {
    const shown = list(session.dirtyFiles).length;
    const total = Math.max(Number.isInteger(session.dirtyCount) ? session.dirtyCount : shown, shown);
    if (!total) return null;
    const count = `${total}${session.dirtyCountAtLeast ? "+" : ""}`;
    const checked = session.dirtyCheckedAt ? relativeTime(session.dirtyCheckedAt, now) : "";
    const checkedAt = session.dirtyCheckedAt ? Date.parse(session.dirtyCheckedAt) : NaN;
    return {
      label: `${count} uncommitted in ${session.sharesCheckout ? "the shared checkout" : "the checkout"}`,
      checked: checked ? `checked ${checked}` : "",
      shownOfTotal: shown < total || session.dirtyCountAtLeast ? `${shown} of ${count}` : `${total}`,
      stale: Number.isFinite(checkedAt) && now - checkedAt > DIRTY_STALE_MS,
    };
  }

  // ---------------------------------------------------------------------------
  // The feed, the tree and Working now: the same rules as the website's lib
  // (apps/web/src/lib/session-boards.ts).

  // People see the posts worth reading by default (decisions, findings,
  // questions, finished or stuck work, events); agents get every post.
  const SIGNIFICANT_NATURES = new Set(["decision", "finding", "question", "event"]);
  const SIGNIFICANT_STEPS = new Set(["done", "blocked"]);
  function isSignificant(post) {
    return SIGNIFICANT_NATURES.has(post?.nature) || SIGNIFICANT_STEPS.has(post?.stateChange);
  }

  /** A plan, or a session starting or reaching a step of its work. */
  function isPlanPost(post) {
    return post?.nature === "plan" || post?.stateChange === "started" || post?.stateChange === "milestone";
  }

  function timeOf(value) {
    const time = Date.parse(value || "");
    return Number.isFinite(time) ? time : 0;
  }

  /** Turned-off and left boards stay listed, after the active ones. */
  function orderedBoards(boards) {
    const all = list(boards);
    return [...all.filter((board) => !board.inactive), ...all.filter((board) => board.inactive)];
  }

  /** The board opened first: the one with the latest activity, an active one when there is one. */
  function defaultBoardId(overview) {
    const boards = list(overview?.boards);
    const active = boards.filter((board) => !board.inactive);
    let best = null;
    for (const board of active.length ? active : boards) if (!best || timeOf(board.updatedAt) > timeOf(best.updatedAt)) best = board;
    return best ? best.boardId : null;
  }

  function ownKind(board) {
    const key = String(board?.key || "");
    if (key.startsWith("org:")) return "org";
    if (key.startsWith("folder:") || board?.kind === "folder") return "folder";
    return "repo";
  }

  /** What a board covers: its sources, or its own key when it has none listed. */
  function boardSources(board) {
    if (Array.isArray(board?.sources)) return board.sources;
    const key = String(board?.key || "");
    if (key.startsWith("org:")) return [{ key, kind: "org", name: "" }];
    if (board?.kind === "repo" || board?.kind === "folder") return [{ key, kind: board.kind, name: board.kind === "folder" ? board.name : "" }];
    return [];
  }

  /** "github.com/sendrelays/" for each organisation a board covers, lower-cased. */
  function orgPrefixes(board) {
    return boardSources(board)
      .filter((source) => source.kind === "org")
      .map((source) => `${String(source.key).replace(/^org:/, "").toLowerCase().replace(/\/+$/, "")}/`);
  }

  /**
   * The boards as a tree. A sub-board names its organisation board
   * (parentBoardId); a repository's board inside an organisation another board
   * follows sits under it too. Everything else stands alone. Turned-off and
   * left boards come last.
   */
  function boardTree(boards) {
    const ordered = orderedBoards(boards);
    const orgs = ordered.filter((board) => orgPrefixes(board).length > 0);
    const ids = new Set(ordered.map((board) => board.boardId));
    const parentOf = new Map();
    for (const board of ordered) if (board.parentBoardId && ids.has(board.parentBoardId)) parentOf.set(board.boardId, board.parentBoardId);
    for (const board of ordered) {
      if (parentOf.has(board.boardId) || board.parentBoardId) continue;
      if (board.kind === "mandate" || orgPrefixes(board).length) continue;
      const repos = boardSources(board).filter((source) => source.kind === "repo");
      if (!repos.length) continue;
      const parent = orgs.find((org) => {
        const prefixes = orgPrefixes(org);
        return repos.every((source) => prefixes.some((prefix) => String(source.key).replace(/^repo:/, "").toLowerCase().startsWith(prefix)));
      });
      if (parent && parent.boardId !== board.boardId) parentOf.set(board.boardId, parent.boardId);
    }
    return ordered
      .filter((board) => !parentOf.has(board.boardId))
      .map((board) => ({ board, children: ordered.filter((child) => parentOf.get(child.boardId) === board.boardId) }));
  }

  /** The organisation board a board sits inside, if any. */
  function parentBoard(boards, boardOrId) {
    const id = typeof boardOrId === "string" ? boardOrId : boardOrId?.boardId;
    const board = typeof boardOrId === "string" ? list(boards).find((item) => item.boardId === id) : boardOrId;
    if (board?.parentBoardId) {
      const parent = list(boards).find((item) => item.boardId === board.parentBoardId);
      if (parent) return parent;
    }
    return boardTree(boards).find((node) => node.children.some((child) => child.boardId === id))?.board;
  }

  /** Initials for a person's avatar: "SA" for Shane Acton, the first two letters of a one-word name. */
  function initials(name) {
    const words = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return "?";
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
  }

  /** Whether the viewer still has to vote on one of the board's open changes. */
  function needsYourVote(board) {
    return list(board?.openChanges).some((change) => change.status !== "passed" && change.status !== "failed" && change.status !== "withdrawn" && !change.yourVote);
  }

  /** The other people on a board (not the viewer), active first. */
  function otherPeople(people) {
    return list(people).filter((person) => !person.you)
      .sort((a, b) => (a.state === b.state ? String(a.name || "").localeCompare(String(b.name || "")) : a.state === "active" ? -1 : 1));
  }

  function isOrg(board) {
    return orgPrefixes(board).length > 0 || Boolean(board?.subBoards);
  }

  /** A session closed or went quiet within the last hour: "Finished in the last hour". */
  const FINISHED_WINDOW_MS = 60 * 60_000;

  /**
   * The "Working now" rail: sessions that ask this person something first,
   * then the working ones grouped by where they are. On a board: that board,
   * then "Elsewhere in" its organisation, then the rest (named by its board
   * when it is one session, "Other boards" otherwise). On an organisation: one
   * group per sub-board, then "Other boards". On a board for described work:
   * "Matching its description", then "Everything else".
   */
  /**
   * One row per AI session. A session that checked in to two boards (a
   * repository's and an organisation's or described work's) comes back once
   * per board; show it once, on the open board when it is one of them, else on
   * a board inside another board, else on a repository's board.
   */
  function distinctSessions(sessions, boards, selected = "") {
    const byId = new Map(list(boards).map((board) => [board.boardId, board]));
    const rank = (session) => {
      const board = byId.get(session.boardId || "");
      if (selected && session.boardId === selected) return 0;
      if (board?.parentBoardId) return 1;
      return board?.kind === "repo" && !String(board.key || "").startsWith("org:") ? 2 : 3;
    };
    const kept = new Map();
    for (const session of list(sessions)) {
      const key = session.aiSessionId || session.memberId;
      const held = kept.get(key);
      if (!held || rank(session) < rank(held)) kept.set(key, session);
    }
    const keep = new Set(kept.values());
    return list(sessions).filter((session) => keep.has(session));
  }

  function workingNow(overview, selected, now = Date.now()) {
    const boards = list(overview?.boards);
    const asks = distinctSessions(overview?.now?.needsMe, boards, selected || "");
    const working = distinctSessions(list(overview?.now?.working).filter((session) => session.state === "working"), boards, selected || "");
    const tree = boardTree(boards);
    const parentId = new Map();
    for (const node of tree) for (const child of node.children) parentId.set(child.boardId, node.board.boardId);
    const byId = new Map(boards.map((board) => [board.boardId, board]));
    const nameOf = (boardId, fallback = "Another board") => (boardId ? byId.get(boardId)?.name : undefined) ?? fallback;
    const family = (boardId) => (boardId ? parentId.get(boardId) ?? boardId : "");
    const pathOf = (session) => {
      const boardId = session.boardId || "";
      const parent = parentId.get(boardId);
      const name = nameOf(boardId, session.boardName || "Another board");
      return parent ? `${nameOf(parent, "")} › ${name}` : name;
    };
    const groups = new Map();
    const add = (key, label, session) => {
      if (!groups.has(key)) groups.set(key, { key, label, sessions: [] });
      groups.get(key).sessions.push(session);
    };
    const here = selected || "";
    const herBoard = byId.get(here);
    const org = Boolean(herBoard && tree.some((node) => node.board.boardId === here && (node.children.length || orgPrefixes(node.board).length)));
    const described = herBoard?.kind === "mandate" && !parentId.has(here);
    const others = [];
    for (const session of working) {
      const boardId = session.boardId || "";
      if (!here) add(`board:${boardId}`, pathOf(session), session);
      else if (org) {
        if (family(boardId) === here) add(`board:${boardId}`, nameOf(boardId, session.boardName), session);
        else others.push(session);
      } else if (described) {
        if (boardId === here) add("here", "Matching its description", session);
        else others.push(session);
      } else if (boardId === here) add("here", nameOf(here), session);
      else if (family(boardId) === family(here) && parentId.has(here)) add("family", `Elsewhere in ${nameOf(family(here), "")}`, session);
      else others.push(session);
    }
    if (others.length) {
      const label = org ? "Other boards" : described ? "Everything else" : others.length === 1 ? pathOf(others[0]) : "Other boards";
      for (const session of others) add("others", label, session);
    }
    const order = (group) => (group.key === "here" ? 0 : group.key === "family" ? 1 : group.key === "others" ? 3 : 2);
    const finished = list(overview?.now?.done).filter((session) => now - timeOf(session.endedAt || session.lastActivityAt) <= FINISHED_WINDOW_MS);
    return { asks, groups: [...groups.values()].sort((a, b) => order(a) - order(b)), count: asks.length + working.length, finished };
  }

  const FEED_FILTERS = [
    { key: "results", label: "Decisions & results" },
    { key: "plans", label: "Plans" },
    { key: "all", label: "Everything" },
  ];

  /** A board's posts under one filter, the latest first; a post copied in from a sub-board shows once. */
  function feedPosts(posts, filter = "results") {
    const all = list(posts);
    return all
      .filter((post) => !post.copyOfPostId || !all.some((other) => other.postId === post.copyOfPostId))
      .filter((post) => (filter === "all" ? true : filter === "plans" ? isPlanPost(post) : isSignificant(post)))
      .sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));
  }

  /** "Today", "Yesterday", or the date, in the reader's time zone. */
  function dayLabel(at, now = Date.now()) {
    const start = (time) => { const date = new Date(time); date.setHours(0, 0, 0, 0); return date.getTime(); };
    const days = Math.round((start(now) - start(at)) / 86_400_000);
    if (days <= 0) return "Today";
    if (days === 1) return "Yesterday";
    const date = new Date(at);
    return date.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) });
  }

  function feedDays(items, now = Date.now()) {
    const days = [];
    for (const item of items) {
      const label = dayLabel(item.at || now, now);
      const last = days[days.length - 1];
      if (last && last.label === label) last.items.push(item);
      else days.push({ label, items: [item] });
    }
    return days;
  }

  /** "2m", "6m", "1h", "1d", "now". */
  /** A session's own estimate of the time left: the words of packages/shared/src/time-left.ts. */
  function timeLeftWords(timeLeft, now = Date.now()) {
    const expected = timeLeft ? Date.parse(timeLeft.expectedAt) : NaN;
    if (!Number.isFinite(expected)) return "";
    const minutes = Math.ceil((expected - now) / 60000);
    if (minutes <= 0) return "taking longer than expected";
    if (minutes < 60) return `about ${minutes} min left`;
    const hours = Math.floor(minutes / 60);
    const rest = Math.round((minutes % 60) / 5) * 5;
    if (rest === 60) return `about ${hours + 1} h left`;
    return rest ? `about ${hours} h ${rest} min left` : `about ${hours} h left`;
  }
  function shortAgo(value, now = Date.now()) {
    return relativeTime(value, now).replace(/ ago$/, "")
      .replace(/^(\d+) min$/, "$1m")
      .replace(/^(\d+) hours?$/, "$1h")
      .replace(/^(\d+) days?$/, "$1d")
      .replace(/^just now$/, "now");
  }

  function firstName(name) {
    return name ? String(name).split(/\s+/)[0] : "You";
  }

  function listNames(items) {
    const all = list(items);
    if (all.length <= 1) return all.join("");
    return `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
  }

  function names(people) {
    return listNames(list(people).map((person) => firstName(person.name)));
  }

  function possessive(name) {
    return /s$/i.test(String(name || "")) ? `${name}’` : `${name}’s`;
  }

  function sameDay(at, now) {
    if (!at) return false;
    return new Date(at).toDateString() === new Date(now).toDateString();
  }

  function clock(at) {
    return new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  }

  /** The short name of a source: "relay" for github.com/sendrelays/relay. */
  function shortSource(source) {
    // A repository is owner/name and an organisation its owner, from the key:
    // never the board's name standing in for the repository it covers.
    const match = /^(repo|org):(.+)$/.exec(String(source?.key || ""));
    const name = match ? match[2].split("/").slice(1).join("/") || match[2] : String(source?.name || source?.key || "").replace(/^(repo|org|folder):/, "");
    return name.split("/").filter(Boolean).pop() ?? name;
  }

  function repoAddress(key) {
    return String(key || "").replace(/^repo:/, "");
  }

  /** "sendrelays", "github.com/sendrelays", a URL or a repository in it: the organisation's address. */
  function orgAddress(input) {
    const text = String(input || "").trim().replace(/^https?:\/\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
    if (!text) return "";
    const parts = text.split("/").filter(Boolean);
    if (parts.length === 1) return `github.com/${parts[0]}`;
    if (/\./.test(parts[0])) return `${parts[0]}/${parts[1] ?? ""}`.replace(/\/$/, "");
    return `github.com/${parts[0]}`;
  }

  // ---------------------------------------------------------------------------
  // The building blocks, to the approved canvas's measurements (the --ag-*
  // tokens in inbox.html). Content passed in is markup: callers escape it.

  const ICONS = {
    org: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="1.8" y="2.5" width="5" height="5" rx="1"/><rect x="9.2" y="2.5" width="5" height="5" rx="1"/><rect x="1.8" y="9.5" width="5" height="5" rx="1"/><rect x="9.2" y="9.5" width="5" height="5" rx="1"/></svg>',
    mandate: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M3.5 2.5h9v11h-9zM5.8 6h4.4M5.8 8.5h4.4M5.8 11h2.6"/></svg>',
    folder: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.5h4l1.5 1.5H14v7H2z"/></svg>',
    repo: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="5.5" r="1.6"/><path d="M4.5 5.1v5.8M11.5 7.1c0 2.4-2.2 3-5.6 3.9"/></svg>',
  };
  function icon(kind) { return ICONS[kind] || ICONS.repo; }
  const CARET = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';

  function avatarIndex(name) {
    let hash = 0;
    for (const char of String(name || "")) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return hash % 4;
  }

  /** A person's initials in their colour, ringed in the colour behind it. */
  function avatar(name, { size = 22, ring = "bg", overlap = false } = {}) {
    const box = size + 4;
    return `<span class="ag-av av${avatarIndex(name)} ring-${ring}${overlap ? " overlap" : ""}" title="${esc(name)}" style="width:${box}px;height:${box}px">${esc(initials(name))}</span>`;
  }

  /** A source as the canvas draws it: an icon and the address in mono, in a thin box. */
  function chipHtml(text, kind = "repo") {
    return `<span class="ag-chip"><span class="ag-chip-icon">${icon(kind)}</span><span class="ag-chip-text">${esc(text)}</span></span>`;
  }
  function sourceChip(source, short = false) {
    // A repository is owner/name and an organisation its owner, read from the key:
    // never the board's name standing in for the repository it covers.
    const match = /^(repo|org):(.+)$/.exec(String(source?.key || ""));
    const name = match ? match[2].split("/").slice(1).join("/") || match[2] : String(source?.name || source?.key || "").replace(/^folder:/, "");
    return chipHtml(short ? shortSource(source) : name, source?.kind === "org" || source?.kind === "folder" || source?.kind === "mandate" ? source.kind : "repo");
  }

  /** A source in a board's Covers row: a project folder opens in the file explorer. */
  function coverChip(source, ctx) {
    const name = /^folder:(.+)$/.exec(String(source?.key || ""))?.[1];
    if (!name) return sourceChip(source);
    const label = source.name || name;
    return `<button type="button" class="ag-chip ag-chip-open" title="${esc(`Open ${label} in your file explorer`)}" data-sx-open-folder="${esc(name)}"${pending(ctx, "open-folder") ? " disabled" : ""}>${icon("folder")}<span class="ag-chip-text">${esc(label)}</span></button>`;
  }

  function attrs(map) {
    return Object.entries(map || {}).filter(([, value]) => value !== undefined && value !== null && value !== false)
      .map(([key, value]) => (value === true ? ` ${key}` : ` ${key}="${esc(value)}"`)).join("");
  }

  function btn(kind, label, attrMap = {}, disabled = false) {
    return `<button type="button" class="ag-btn ${kind}"${attrs(attrMap)}${disabled ? " disabled" : ""}>${label}</button>`;
  }
  function textLink(label, attrMap = {}, cls = "") {
    return `<button type="button" class="ag-link${cls ? ` ${cls}` : ""}"${attrs(attrMap)}>${label}</button>`;
  }
  function sectionLabel(text, cls = "") {
    return `<p class="ag-section${cls ? ` ${cls}` : ""}">${text}</p>`;
  }
  function tag(text, tone = "amber") {
    return `<span class="ag-tag ${tone}">${esc(text)}</span>`;
  }
  function callout(head, body, { tone = "warn", extra = "" } = {}) {
    return `<div class="ag-callout ${tone}"><p class="ag-callout-head">${head}</p>${body ? `<div class="ag-callout-body">${body}</div>` : ""}${extra}</div>`;
  }
  function box(on) {
    return `<span class="ag-box${on ? " on" : ""}" aria-hidden="true">${on ? "✓" : ""}</span>`;
  }
  /** A tick box with its label: a button that says what it is and whether it's on. */
  function check({ on, attrMap = {}, label, meta = "", disabled = false }) {
    return `<button type="button" role="checkbox" aria-checked="${on ? "true" : "false"}" class="ag-check${disabled ? " disabled" : ""}"${attrs(attrMap)}${disabled ? " disabled" : ""}>${box(on)}<span class="ag-check-label">${label}</span>${meta ? `<span class="ag-check-meta">${meta}</span>` : ""}</button>`;
  }
  /** A picker option: a tick box with a title and body, opening to its fields when ticked. */
  function option({ on, attrMap = {}, title, body, children = "", radio = false }) {
    const mark = radio ? `<span class="ag-radio${on ? " on" : ""}" aria-hidden="true"></span>` : box(on);
    return `<div class="ag-option${on ? " on" : ""}">
      <button type="button" class="ag-option-mark" role="${radio ? "radio" : "checkbox"}" aria-checked="${on ? "true" : "false"}" aria-label="${esc(title)}"${attrs(attrMap)}>${mark}</button>
      <div class="ag-option-main"><button type="button" class="ag-option-title"${attrs(attrMap)}>${esc(title)}</button><span class="ag-option-body">${body}</span>${on && children ? `<div class="ag-option-fields">${children}</div>` : ""}</div>
    </div>`;
  }
  function field({ label = "", value = "", placeholder = "", rows = 0, mono = false, bind = "", autofocus = false, extra = {} }) {
    const common = `class="ag-field${mono ? " mono" : ""}"${bind ? ` data-sx-field="${esc(bind)}"` : ""}${placeholder ? ` placeholder="${esc(placeholder)}"` : ""}${autofocus ? " data-sx-autofocus" : ""}${attrs(extra)}`;
    const control = rows ? `<textarea ${common} rows="${rows}">${esc(value)}</textarea>` : `<input ${common} value="${esc(value)}" />`;
    if (!label) return control;
    return `<label class="ag-field-label">${label}${control}</label>`;
  }
  function h2(text) { return `<h2 class="ag-h2">${text}</h2>`; }
  function para(text, tone = "soft", cls = "") { return `<p class="ag-p ${tone}${cls ? ` ${cls}` : ""}">${text}</p>`; }
  function row(content, cls = "") { return `<div class="ag-row${cls ? ` ${cls}` : ""}">${content}</div>`; }
  function errorText(ctx, key) {
    const text = ctx?.errors?.[key];
    return text ? `<span class="ag-error" role="alert">${esc(text)}</span>` : "";
  }
  function pending(ctx, key) { return Boolean(ctx?.pending?.has?.(key)); }
  /** A dialog over the dimmed page, 56px below the header, as on the canvas. */
  function dialog(width, label, content) {
    return `<div class="ag-scrim" data-sx-scrim><section class="ag-dialog" role="dialog" aria-label="${esc(label)}" style="max-width:${width + 58}px">${content}</section></div>`;
  }
  /** A diff line: "Covers + chip", "Description struck and added", "Why". */
  function diffRow(what, content) {
    return `<div class="ag-diff"><span class="ag-diff-what">${esc(what)}</span><span class="ag-diff-body">${content}</span></div>`;
  }
  /** A description changed from one text to another: the removed words struck in red, the added ones in green. */
  function textDiff(from, to) {
    const a = String(from || "").split(/(\s+)/);
    const b = String(to || "").split(/(\s+)/);
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
    const same = a.slice(0, start).join("");
    const removed = a.slice(start, endA).join("").trim();
    const added = b.slice(start, endB).join("").trim();
    const tail = a.slice(endA).join("");
    const gapBefore = same && !/\s$/.test(same) && (removed || added) ? " " : "";
    const gapAfter = tail && !/^\s/.test(tail) && (removed || added) ? " " : "";
    return `<span>${esc(same)}${gapBefore}${removed ? `<s class="ag-red">${esc(removed)}</s>` : ""}${removed && added ? " " : ""}${added ? `<span class="ag-green">${esc(added)}</span>` : ""}${gapAfter}${esc(tail)}</span>`;
  }

  // ---------------------------------------------------------------------------
  // The boards, as a tree: an organisation with its sub-boards inside it and
  // "+ Sub-board" under them, then the boards that stand alone, then New board.

  const QUIET_MS = 3 * 86_400_000;

  function postsToday(overview, boardId) {
    for (const group of list(overview?.today)) for (const board of list(group.boards)) if (board.boardId === boardId) return list(board.achieved).length + list(board.said).length;
    return 0;
  }

  function rowEndHtml(board, overview, parent, active, now) {
    const people = otherPeople(board.people);
    const toConfirm = list(board.arbitrations).filter((item) => item.status === "proposed").length;
    const asks = list(overview?.now?.needsMe).filter((session) => session.boardId === board.boardId).length;
    const parentShared = parent && otherPeople(parent.people).some((person) => person.state === "active");
    const today = board.kind === "mandate" ? postsToday(overview, board.boardId) : 0;
    const votes = list(board.openChanges).filter((change) => (!change.status || change.status === "open") && !change.yourVote).length;
    let end = "";
    let note = "";
    if (board.inactive) note = board.inactive === "left" ? "left" : "off";
    else if (needsYourVote(board)) end = `<span class="ag-end amber">${votes || 1} to vote</span>`;
    else if (toConfirm) end = `<span class="ag-end amber">${toConfirm} to confirm</span>`;
    else if (Number(board.live) > 0) end = `<span class="ag-end ${asks ? "amber" : "green"}">● ${Number(board.live)}</span>`;
    else if (today) end = `<span class="ag-end muted">${today} today</span>`;
    else if (now - timeOf(board.updatedAt) > QUIET_MS) end = '<span class="ag-end muted">quiet</span>';
    else if (!people.length && !board.subBoards?.length) note = "just you";
    if (parentShared && board.synced === false) note = "not synced";
    const avatars = people.length ? `<span class="ag-avs">${people.slice(0, 3).map((person, index) => avatar(person.name, { size: 20, ring: active ? "line" : "bg", overlap: index > 0 })).join("")}</span>` : "";
    return `${avatars}${note ? `<span class="ag-note">${esc(note)}</span>` : ""}${end}`;
  }

  function treeRowHtml(board, top, active, overview, parent, now) {
    const quiet = top && !Number(board.live) && now - timeOf(board.updatedAt) > QUIET_MS;
    return `<button type="button" class="ag-tree-row${top ? " top" : " child"}${active ? " on" : ""}${quiet ? " quiet" : ""}${board.inactive ? " off" : ""}" data-sx-open="${esc(board.boardId)}"${active ? ' aria-current="page"' : ""}>
      ${board.kind === "mandate" ? `<span class="ag-tree-icon" aria-label="A board for described work">${icon("mandate")}</span>` : ""}<span class="ag-tree-name">${esc(board.name)}</span>${rowEndHtml(board, overview, parent, active, now)}</button>`;
  }

  function inviteLine(invite, now) {
    const arbitration = invite.arbitration;
    if (arbitration?.reason) return `${firstName(arbitration.answeredBy || "They")} sent it back`;
    if (arbitration) return arbitration.status === "proposed" ? "proposed · waiting to be confirmed" : "accepted · choosing what syncs";
    return `from ${firstName(invite.invitedBy)} · ${relativeTime(invite.invitedAt, now).replace(/ ago$/, "").replace(/^(\d+)m$/, "$1 min")}`;
  }

  /**
   * The tree row lit while a page or dialog is open, as the canvas shows it:
   * the open board, or the board being invited to; none while New board or a
   * Sub-board dialog is open (that row is lit instead).
   */
  function treeLit(ctx) {
    const modal = ctx?.modal || "";
    if (modal === "new" || modal.startsWith("sub:")) return "";
    if (modal.startsWith("invite:")) return modal.slice(7);
    return ctx?.selected || "";
  }

  function treeHtml(overview, ctx) {
    const now = ctx?.now ?? Date.now();
    const selected = treeLit(ctx);
    const modal = ctx?.modal || null;
    const tree = boardTree(overview?.boards);
    const invites = list(overview?.invites);
    const firstRun = !list(overview?.boards).length && !invites.length;
    const inviteRows = invites.length
      ? `${sectionLabel("Invitations", "ag-tree-label")}${invites.map((invite) => {
        const on = selected === `invite:${invite.boardId}`;
        return `<button type="button" class="ag-invite-row${on ? " on" : ""}" data-sx-open="invite:${esc(invite.boardId)}"${on ? ' aria-current="page"' : ""}><span class="ag-invite-name">${esc(invite.parentName ? `${invite.parentName} › ${invite.name}` : invite.name)}</span><span class="ag-invite-line">${esc(inviteLine(invite, now))}</span></button>`;
      }).join("")}`
      : "";
    // A board with sub-boards folds away under the caret left of its name
    // (Shane, 2026-12-11). Folded, it still shows the sub-board that is open.
    const groups = tree.map((node, index) => {
      const id = node.board.boardId;
      const folds = node.children.length > 0;
      const shut = folds && Boolean(ctx?.collapsed?.has?.(id));
      const children = shut ? node.children.filter((child) => child.boardId === selected) : node.children;
      const caret = folds
        ? `<button type="button" class="ag-tree-caret${shut ? " shut" : ""}" data-sx-collapse="${esc(id)}" aria-expanded="${shut ? "false" : "true"}" aria-label="${esc(`${shut ? "Show" : "Hide"} the sub-boards of ${node.board.name}`)}">${CARET}</button>`
        : "";
      return `<div class="ag-tree-group${index ? " gap" : ""}${folds ? " folds" : ""}">
      <div class="ag-tree-head">${caret}${treeRowHtml(node.board, true, id === selected, overview, undefined, now)}</div>
      ${children.map((child) => treeRowHtml(child, false, child.boardId === selected, overview, node.board, now)).join("")}
      ${!shut && (node.children.length || node.board.subBoards) ? `<button type="button" class="ag-tree-sub${modal === `sub:${id}` ? " on" : ""}" data-sx-modal="sub:${esc(id)}"><span class="ag-plus">+</span>Sub-board</button>` : ""}
    </div>`;
    }).join("");
    const newOn = modal === "new" || firstRun;
    return `<nav class="ag-tree" aria-label="Boards">${inviteRows}${groups}
      <button type="button" class="ag-tree-new${newOn ? " on" : ""}" data-sx-new-board data-sx-modal="new"><span class="ag-tree-plus" aria-hidden="true">+</span>New board</button></nav>`;
  }

  /** The small card's board list: the same boards and invitations as chips, then New board. */
  function chipsHtml(overview, ctx) {
    const selected = ctx?.selected || "";
    const invites = list(overview?.invites).map((invite) => {
      const on = selected === `invite:${invite.boardId}`;
      return `<button type="button" class="ag-pick invite${on ? " on" : ""}" data-sx-open="invite:${esc(invite.boardId)}">${esc(invite.name)}<span class="ag-pick-note">${esc(inviteLine(invite, ctx?.now ?? Date.now()))}</span></button>`;
    }).join("");
    const boards = boardTree(overview?.boards).flatMap((node) => [node.board, ...node.children]).map((board) => {
      const on = selected === board.boardId;
      const parent = parentBoard(overview?.boards, board);
      const mark = needsYourVote(board) || list(board.arbitrations).some((item) => item.status === "proposed") ? '<span class="ag-pick-dot amber" aria-hidden="true"></span>'
        : Number(board.live) > 0 ? '<span class="ag-pick-dot" aria-hidden="true"></span>' : "";
      return `<button type="button" class="ag-pick${on ? " on" : ""}${board.inactive ? " off" : ""}" data-sx-open="${esc(board.boardId)}"${on ? ' aria-current="page"' : ""}>${mark}${parent ? `<span class="ag-pick-parent">${esc(parent.name)} ›</span> ` : ""}${esc(board.name)}</button>`;
    }).join("");
    return `<nav class="ag-picks" aria-label="Boards">${invites}${boards}<button type="button" class="ag-pick new" data-sx-new-board data-sx-modal="new">+ New board</button></nav>`;
  }

  // ---------------------------------------------------------------------------
  // Working now: what asks this person something, then every working session.

  /** A board's short name for a row's grey line: "relay", not "sendrelays/relay". */
  function shortBoardName(name) {
    return String(name || "").split("/").filter(Boolean).pop() || "";
  }

  /**
   * One session in Working now, on two lines (Shane, 2026-12-10): its words, up to two
   * lines, then a grey line with the board (for another board's session), who, how long
   * ago and, on this board, which AI.
   */
  const ctxBolt = '<span class="cu-bolt"><svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 1.8L3.6 9h4l-1 5.2L12.4 7h-4z"/></svg></span>';
  function railItemHtml(session, now, on, { board = "", provider = false, finished = false } = {}) {
    const title = session.overviewLine || session.label;
    const age = shortAgo(finished ? (session.endedAt || session.lastActivityAt) : session.lastActivityAt, now);
    // Its own estimate, while it works: "about 12 min left", then "taking longer than expected".
    const left = finished ? "" : timeLeftWords(session.timeLeft, now);
    const meta = [board ? esc(board) : "", `<span class="${session.person ? "ag-rail-person" : ""}">${esc(firstName(session.person))}</span>`, esc(age), provider && session.provider ? esc(providerLabel(session.provider)) : "", esc(left)].filter(Boolean).join(" · ");
    return `<button type="button" class="ag-rail-item${on ? " on" : ""}" data-sx-open-session="${esc(session.memberId)}" data-sx-session-board="${esc(session.boardId || "")}" title="${esc(title)}">
      <span class="ag-rail-dot${finished ? " done" : ""}" aria-hidden="true"></span><span class="ag-rail-body"><span class="ag-rail-text">${esc(title)}</span><span class="ag-rail-meta">${meta}</span></span></button>`;
  }

  /** A Task that started by itself: "Started by itself · Andrew’s Task · 4m". */
  function railRunHtml(run, now) {
    return `<button type="button" class="ag-rail-item" data-ae-open-task="${esc(run.relayId)}" title="${esc(run.taskTitle)}">
      <span class="ag-rail-dot" aria-hidden="true"></span><span class="ag-rail-body"><span class="ag-rail-text">${esc(run.taskTitle)}</span><span class="ag-rail-meta ag-rail-auto">${ctxBolt}<span>${esc(`Started by itself · ${possessive(firstName(run.senderName))} Task · ${shortAgo(run.startedAt || run.createdAt, now)}`)}</span></span></span></button>`;
  }

  function askCardHtml(session, selected, on) {
    const reasons = list(session.reasons);
    const what = reasons.includes("question") ? "asks you a question" : reasons.includes("failed") ? "stopped with an error" : "is waiting for you";
    const where = session.boardId && session.boardId !== selected ? `${session.boardName || ""} · ${what}` : what.charAt(0).toUpperCase() + what.slice(1);
    return `<button type="button" class="ag-ask${on ? " on" : ""}" data-sx-open-session="${esc(session.memberId)}" data-sx-session-board="${esc(session.boardId || "")}">
      <span class="ag-ask-head"><span class="ag-ask-dot" aria-hidden="true"></span><span class="ag-ask-title">${esc(session.overviewLine || session.label)}</span></span>
      <span class="ag-ask-line">${esc(where)} · Answer</span></button>`;
  }

  /** A note that needs the person, in Working now: what happened, the answer, and the two things they can do. */
  function noteCardHtml(note, overview, ctx, now) {
    const words = noteAlertWords(note);
    const board = list(overview?.boards).find((item) => item.boardId === note.boardId);
    const where = board && board.boardId !== (ctx?.boardSelected || "") ? `${shortBoardName(board.name)} · ` : "";
    const key = `note:${note.noteId}`;
    const answer = clipText(note.responseText || noteHumanLine(note, 220).text, 220);
    const to = noteAnswerTo(note);
    const native = openNativeAttrs(to.native);
    const busy = pending(ctx, key);
    const draft = ctx?.answer?.memberId === key ? ctx.answer.text || "" : "";
    return `<div class="ag-ask ag-note">
      <span class="ag-ask-head"><span class="ag-ask-dot" aria-hidden="true"></span><span class="ag-ask-title" title="${esc(words.title)}">${esc(words.title)}</span></span>
      <span class="ag-ask-line">${esc(`${where}${words.what} · ${shortAgo(note.answeredAt || note.createdAt, now)}`)}</span>
      ${answer ? `<span class="ag-note-text">${esc(`“${answer}”`)}</span>` : ""}
      <div class="ag-note-answer">${field({ value: draft, rows: 2, bind: `answer.${key}`, placeholder: `Your answer to “${to.label}”…`, extra: { "aria-label": "Your answer" } })}</div>
      <span class="ag-note-acts"><button type="button" class="ag-link" data-sx-note-answer="${esc(note.noteId)}"${busy || !draft.trim() ? " disabled" : ""}>Send</button>${native ? `<button type="button" class="ag-link"${attrs(native)}>${openNativeLabel(to.native)}</button>` : ""}<button type="button" class="ag-link" data-sx-open-session="${esc(note.toMemberId || "")}" data-sx-session-board="${esc(note.boardId || "")}">Open session</button><button type="button" class="ag-link" data-sx-note-dismiss="${esc(note.noteId)}"${busy ? " disabled" : ""}>Dismiss</button></span>${errorText(ctx, key)}</div>`;
  }

  /** The post opened from the feed, when it is on the board being shown. */
  function openPostOf(overview, ctx) {
    const id = ctx?.openPost;
    const detail = ctx?.detail;
    if (!id || !detail || detail.board?.boardId !== ctx?.boardSelected) return null;
    const posts = list(detail.posts);
    const post = posts.find((item) => item.postId === id);
    if (!post) return null;
    const boards = list(overview?.boards);
    const boardOf = boards.find((item) => item.boardId === post.boardId);
    const thread = post.threadId ? posts.filter((item) => item.threadId === post.threadId).sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt)) : [post];
    return { post, boardName: post.fromBoardName || boardOf?.name || detail.board?.name || "", boardKey: boardOf?.key || detail.board?.key || "", thread };
  }

  function fullTime(at) {
    return new Date(at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  }

  /** A post opened from the feed, in the right-hand column in place of Working now. */
  function postPanelHtml(open, overview, ctx) {
    const now = ctx?.now ?? Date.now();
    const { post, boardName, boardKey, thread } = open;
    const kind = postKind(post);
    const links = proofLinks(post.proof, boardKey);
    const live = overview?.now || {};
    const author = post.memberId ? [...list(live.needsMe), ...list(live.working), ...list(live.done)].find((row) => row.memberId === post.memberId) : null;
    const edited = post.editedAt ? ` · edited ${postAge(post.editedAt, now)}${post.revisions ? `, ${post.revisions} earlier ${post.revisions === 1 ? "version" : "versions"}` : ""}` : "";
    return `<section class="ag-working ag-postpanel" aria-label="Post">
      <div class="ag-row nowrap"><h2 class="ag-working-head ag-fill">Post</h2><button type="button" class="ag-src-x big" data-sx-post-close title="Back to Working now" aria-label="Close the post and show Working now">×</button></div>
      <p class="ag-post-meta ${kind.tone}">${esc(`${kind.label} · ${boardName}`)}</p>
      <h3 class="ag-postpanel-title">${esc(post.title)}</h3>
      <p class="ag-small ag-muted">${esc(`${post.person ? firstName(post.person) : "You"} · ${fullTime(post.createdAt)} · ${postAge(post.createdAt, now)}${edited}`)}</p>
      ${author ? `<button type="button" class="ag-postpanel-session" data-sx-open-session="${esc(author.memberId)}" data-sx-session-board="${esc(author.boardId || post.boardId)}"><span class="ag-rail-dot${author.state === "working" ? "" : " done"}" aria-hidden="true"></span><span class="ag-rail-title">${esc(author.overviewLine || author.label)}</span><span class="ag-small ag-muted">Session</span></button>` : ""}
      ${post.overviewLine && post.overviewLine !== post.title ? `<p class="ag-soft ag-postpanel-text">${esc(post.overviewLine)}</p>` : ""}
      ${post.forHuman ? `<p class="ag-postpanel-text">${esc(post.forHuman)}</p>` : ""}
      ${links.length ? `<p class="ag-row">${links.map((link) => (link.href ? `<button type="button" class="ag-proof" data-sx-link="${esc(link.href)}" title="${esc(link.href)}">${esc(link.label)}</button>` : `<span class="ag-proof plain">${esc(link.label)}</span>`)).join("")}</p>` : ""}
      ${post.forAgent ? `<div class="ag-col gap6">${sectionLabel("For agents")}<p class="ag-postpanel-agent">${esc(post.forAgent)}</p></div>` : ""}
      ${thread.length > 1 ? `<div class="ag-col gap4">${sectionLabel(esc(`In this thread · ${thread.length}`))}${thread.map((item) => {
        const itemKind = postKind(item);
        const current = item.postId === post.postId;
        return `<button type="button" class="ag-postpanel-thread${current ? " on" : ""}" data-sx-post="${esc(item.postId)}" data-sx-post-keep${current ? " disabled" : ""}><span class="ag-tiny ${itemKind.tone}">${esc(`${itemKind.label} · ${postAge(item.createdAt, now)}`)}</span><span class="ag-rail-title">${esc(item.title)}</span></button>`;
      }).join("")}</div>` : ""}
    </section>`;
  }

  function workingRailHtml(overview, ctx) {
    const open = openPostOf(overview, ctx);
    if (open) return postPanelHtml(open, overview, ctx);
    const now = ctx?.now ?? Date.now();
    const selected = ctx?.boardSelected || null;
    const session = ctx?.session || null;
    const rail = workingNow(overview, selected, now);
    const show = Boolean(ctx?.showFinished);
    const byId = new Map(list(overview?.boards).map((board) => [board.boardId, board]));
    const boardOf = (item) => shortBoardName(byId.get(item.boardId)?.name || item.boardName);
    // The approved rail (Shane, 2026-12-10): "Working now" over a rule, this board's sessions
    // in a tinted panel, then a ruled "Other boards" divider and every other session as a
    // two-line row with its board in the grey line.
    const mine = selected ? rail.groups.filter((group) => group.key !== "family" && group.key !== "others") : [];
    const rest = rail.groups.filter((group) => !mine.includes(group)).flatMap((group) => group.sessions);
    const here = mine.flatMap((group) => group.sessions);
    const hereName = byId.get(selected)?.name || "";
    const runs = list(ctx?.autoExecute?.runs);
    const runsHere = selected ? runs.filter((run) => run.boardId === selected) : [];
    const runsElsewhere = runs.filter((run) => !runsHere.includes(run));
    const count = rail.count + runs.length;
    const panel = here.length ? `<div class="ag-rail-group ag-rail-here"><p class="ag-rail-label">${esc(`${hereName} · this board`)}</p>${here.map((item) => railItemHtml(item, now, item.memberId === session, { board: item.boardId !== selected ? boardOf(item) : "", provider: true })).join("")}</div>` : "";
    const others = rest.length || runsElsewhere.length ? `<div class="ag-rail-group ag-rail-rest">${selected ? '<p class="ag-rail-divider"><span>Other boards</span></p>' : ""}${runsElsewhere.map((run) => railRunHtml(run, now)).join("")}${rest.map((item) => railItemHtml(item, now, item.memberId === session, { board: boardOf(item) })).join("")}</div>` : "";
    return `<section class="ag-working" aria-label="Working now">
      <div class="ag-working-top"><h2 class="ag-working-head">Working now</h2>${rail.count ? `<span class="ag-working-count">${esc(`${rail.count} ${rail.count === 1 ? "session" : "sessions"}`)}</span>` : ""}</div>
      ${rail.asks.map((ask) => askCardHtml(ask, selected, ask.memberId === session)).join("")}
      ${noteAlerts(overview).map((note) => noteCardHtml(note, overview, ctx, now)).join("")}
      ${runsHere.length ? `<div class="ag-rail-group ag-rail-runs">${runsHere.map((run) => railRunHtml(run, now)).join("")}</div>` : ""}
      ${panel}${others}
      ${count ? "" : '<p class="ag-rail-empty">Nothing is running. When a Claude Code or Codex session starts work in one of your repositories, it shows here.</p>'}
      <span class="ag-rail-fill"></span>
      ${rail.finished.length ? `<div class="ag-rail-group ag-rail-rest">${show ? rail.finished.map((item) => railItemHtml(item, now, item.memberId === session, { board: boardOf(item), finished: true })).join("") : ""}
        <p class="ag-rail-done">Finished in the last hour: ${rail.finished.length} · <button type="button" class="ag-link" data-sx-finished aria-expanded="${show ? "true" : "false"}">${show ? "Hide" : "Show"}</button></p></div>` : ""}
    </section>`;
  }

  // ---------------------------------------------------------------------------
  // One board: the header, its descriptions, proposals, notices, sub-boards and feed.

  function peopleLine(board, parent, now) {
    const others = otherPeople(board.people);
    const active = others.filter((person) => person.state === "active");
    const invited = others.filter((person) => person.state === "invited");
    const confirming = list(board.arbitrations).find((item) => item.status === "proposed");
    if (confirming) return esc(`${firstName(confirming.name)} accepted · waiting for you to confirm what syncs`);
    if (parent && board.synced === false) return "Not synced: you keep it private";
    if (active.length) {
      if (isOrg(board)) return esc(`Synced with ${names(active)} · its sub-boards sync too, unless one is opted out`);
      if (board.kind === "mandate" && !parent) return esc(`Shared with ${names(active)} · posts from any project that match`);
      if (parent) return esc(`Synced with ${names(active)}, with the rest of ${parent.name}`);
      return esc(`Synced with ${names(active)}`);
    }
    if (invited.length) {
      const sent = invited[0]?.joinedAt ?? invited[0]?.invitedAt;
      return `${esc(names(invited))} ${invited.length > 1 ? "are" : "is"} invited · hasn’t answered yet${sent ? `<span class="ag-muted"> · sent ${esc(shortAgo(sent, now).replace(/m$/, " min"))} ago</span>` : ""}`;
    }
    return "";
  }

  const PENCIL = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.8 2.7l2.5 2.5-7.6 7.6-3.1.6.6-3.1z M9.4 4.1l2.5 2.5"/></svg>';

  /** The board's name, with a small pencil beside it that renames it in place. Each person keeps their own name for a shared board. */
  function boardNameHtml(board, ctx) {
    const draft = ctx?.drafts?.rename;
    if (draft?.boardId !== board.boardId) {
      return `<h1 class="ag-h1" style="display:flex;align-items:center;gap:8px;min-width:0"><span style="min-width:0;overflow-wrap:anywhere">${esc(board.name)}</span><button type="button" class="ag-btn quiet" style="padding:6px;line-height:0;flex-shrink:0" title="Rename" aria-label="${esc(`Rename ${board.name}`)}" data-sx-rename="${esc(board.boardId)}">${PENCIL}</button></h1>`;
    }
    const name = String(draft.name ?? "");
    const shared = otherPeople(board.people).some((person) => person.state === "active");
    return `<div class="ag-stack">
      ${field({ value: name, bind: "rename.name", autofocus: true, extra: { "data-sx-enter": "rename-save", maxlength: "120", "aria-label": "Board name" } })}
      ${row(`${btn("primary", pending(ctx, "rename") ? "Saving…" : "Save", { "data-sx-rename-save": board.boardId }, pending(ctx, "rename") || !name.trim())}${btn("quiet", "Cancel", { "data-sx-rename-cancel": true })}${errorText(ctx, "rename")}`)}
      ${shared ? `<p class="ag-small ag-muted">Only you see this name. Everyone else on the board keeps their own.</p>` : ""}
    </div>`;
  }

  function boardHeaderHtml(board, parent, ctx) {
    const now = ctx?.now ?? Date.now();
    const kind = isOrg(board) ? "Organisation" : board.kind === "mandate" && !parent ? "Board for described work" : parent ? "sub-board" : board.kind === "folder" ? "Folder" : "Repository";
    const sources = boardSources(board).filter((source) => board.kind !== "mandate" || source.kind !== "repo" || list(board.sources).length);
    const people = [...list(board.people)].sort((a, b) => (a.you === b.you ? 0 : a.you ? -1 : 1));
    const line = peopleLine(board, parent, now);
    const newToday = sources.some((source) => sameDay(source.addedAt, now));
    const crumb = parent ? `${textLink(esc(parent.name), { "data-sx-open": parent.boardId }, "soft")} › ${esc(kind)}` : esc(kind);
    const syncKey = `sync:${board.boardId}`;
    return `<div class="ag-head">
      <div class="ag-head-main">
        <p class="ag-crumb">${crumb}</p>
        ${boardNameHtml(board, ctx)}
        ${line ? `<p class="ag-people">${people.length > 1 ? people.map((person, index) => avatar(person.name, { overlap: index > 0 })).join("") : ""}<span>${line}</span>${parent && board.synced === false ? textLink(pending(ctx, syncKey) ? "Syncing…" : "Sync it", { "data-sx-sync": board.boardId, "data-sx-sync-on": "true" }) : ""}</p>` : ""}
        <div class="ag-covers"><span class="ag-covers-label">Covers</span>${board.kind === "mandate" && !list(board.sources).length ? chipHtml("any project", "mandate") : sources.map((source) => coverChip(source, ctx)).join("")}${newToday ? tag("new today", "green") : textLink(board.kind === "mandate" && !parent ? "+ Limit it to a repository or organisation" : "+ Add a source", { "data-sx-modal": "edit" }, "small")}</div>
        ${errorText(ctx, "open-folder")}${errorText(ctx, syncKey)}
      </div>
      ${btn("line", "Edit", { "data-sx-modal": "edit" })}
      ${board.shareable !== false ? btn("line", esc(board.kind === "mandate" && !parent ? "Invite" : `Invite to ${board.name}`), { "data-sx-modal": `invite:${board.boardId}`, "data-sx-invite": board.boardId }) : ""}
    </div>`;
  }

  function textLineHtml(from, text, here, tagHtml = "") {
    return `<p class="ag-textline" title="${esc(text)}"><span class="ag-textline-from${here ? " here" : ""}">${esc(from)}</span><span class="ag-textline-text${here ? " here" : ""}">${esc(text)}</span>${tagHtml}</p>`;
  }

  /**
   * The board's card (docs/CUSTOM_INSTRUCTIONS.md; the approved canvas, 2026-12-21,
   * frames 1, 9 and 14): the description everyone on it sees, then the person's own
   * custom instructions, which the pill builds (`ctx.custom`).
   */
  function descriptionsHtml(board, parent, ctx, { wide = true } = {}) {
    const now = ctx?.now ?? Date.now();
    const others = otherPeople(board.people);
    const active = others.filter((person) => person.state === "active");
    const invited = others.filter((person) => person.state === "invited");
    const solo = !active.length;
    const open = list(board.openChanges).find((change) => (!change.status || change.status === "open") && change.description);
    const changedToday = board.lastChange?.status === "passed" && board.lastChange.description && sameDay(board.lastChange.decidedAt, now);
    const sub = solo ? (invited.length ? `${names(invited)} ${invited.length > 1 ? "see" : "sees"} it if they join` : "") : `${names(active)} ${active.length > 1 ? "see" : "sees"} it`;
    const above = parent?.mandate ? [parent.name, parent.mandate] : board.parentMandate?.mandate ? [board.parentMandate.boardName, board.parentMandate.mandate] : null;
    const edit = { "data-sx-modal": "edit" };
    const link = (label, data, cls = "") => `<button type="button" class="cu-link${cls}"${Object.entries(data).map(([key, value]) => (value === true ? ` ${key}` : ` ${key}="${esc(value)}"`)).join("")}>${esc(label)}</button>`;
    const badge = `${changedToday ? tag("changed today", "green") : ""}${open ? tag("change proposed") : ""}`;
    const links = wide && board.mandate ? `<span class="cu-links">${solo ? "" : `${link("History", { "data-sx-modal": "history", "data-sx-history": true })} · `}${link("Edit", edit)}</span>` : "";
    const description = `<div class="cu-head"><p class="cu-label"><span class="cu-label-name">Description</span>${sub ? `<span class="cu-label-sub">${esc(sub)}</span>` : ""}${badge}</p>${links}</div>
      ${above ? `<p class="cu-desc"><span class="cu-from">From ${esc(above[0])}</span>${esc(above[1])}</p>` : ""}
      ${board.mandate ? `<p class="cu-desc">${above ? `<span class="cu-from">${esc(board.name)}</span>` : ""}${esc(board.mandate)}</p>` : wide ? `<p>${link(`+ Write a description for ${isOrg(board) ? "all of " : ""}${board.name}`, edit, " add")}</p>` : above ? "" : '<p class="cu-soft">None yet.</p>'}`;
    // An organisation's private instructions are read on its sub-boards too.
    const inherited = parent ? ctx?.custom?.privateFor?.(parent.boardId) : "";
    const inheritedHtml = inherited ? `<p class="cu-text-body"><span class="cu-from">From ${esc(parent.name)}</span>${esc(inherited)}</p>` : "";
    return `<section class="cu-card${wide ? " wide" : ""}" aria-label="About this board"><div class="cu-part">${description}</div>${ctx?.custom?.boardSetHtml?.(board, { wide, inheritedHtml }) || ""}</section>`;
  }

  /**
   * What a change does, in full: the board's sources with the ones it adds (+)
   * and takes off (−, struck through) among those that stay, and the
   * description as the old text (−) and the new (+). Shane, 2026-12-10: the
   * cards have to show the change itself, in the + and − style.
   */
  function changeDiffHtml(change, sources = []) {
    const adds = list(change.addSources);
    const removes = list(change.removeSources);
    const touched = new Set([...adds, ...removes].map((source) => source.key));
    const kept = list(sources).filter((source) => !touched.has(source.key))
      .map((source) => `<span class="ag-add" title="Stays on the board"><span class="ag-diff-mark"></span>${sourceChip(source)}</span>`);
    const removed = (source) => `<span class="ag-add ag-remove" title="Taken off the board"><span class="ag-red">−</span>${sourceChip(source).replace('<span class="ag-chip">', '<span class="ag-chip" style="text-decoration:line-through;opacity:.7">')}</span>`;
    const covers = adds.length || removes.length
      ? [...kept, ...adds.map((source) => `<span class="ag-add" title="Added to the board"><span class="ag-green">+</span>${sourceChip(source)}</span>`), ...removes.map(removed)]
      : [];
    const from = String(change.description?.from || "");
    const to = String(change.description?.to || "");
    const description = !change.description ? ""
      : `<span class="ag-desc-diff">${from ? `<span class="ag-desc-line" title="The description now"><span class="ag-red">−</span><s class="ag-red ag-struck">${esc(from)}</s></span>` : ""}${to ? `<span class="ag-desc-line" title="The description proposed"><span class="ag-green">+</span><span class="ag-green">${esc(to)}</span></span>` : '<span class="ag-muted">No description</span>'}</span>`;
    return `${covers.length ? diffRow("Covers", covers.join("")) : ""}${description ? diffRow("Description", description) : ""}`;
  }

  function voteChipHtml(name, label, state, tone) {
    return `<span class="ag-vote">${avatar(name, { size: 20, ring: "amber" })}<span class="ag-vote-name">${esc(label)}</span><span class="ag-vote-state ${tone}">${esc(state)}</span></span>`;
  }

  function proposalHtml(board, change, ctx) {
    const key = `change:${change.changeId}`;
    const busy = pending(ctx, key);
    const mode = ctx?.proposal?.changeId === change.changeId ? ctx.proposal.mode : null;
    const text = ctx?.proposal?.changeId === change.changeId ? ctx.proposal.text || "" : "";
    const people = list(board.people).filter((person) => person.state === "active")
      .sort((a, b) => Number(b.you ? Boolean(change.yours) : b.name === change.proposedBy) - Number(a.you ? Boolean(change.yours) : a.name === change.proposedBy));
    const voteOf = (person) => list(change.votes).find((vote) => (person.you ? vote.you : vote.name === person.name));
    const proposer = change.yours ? "You" : firstName(change.proposedBy);
    const votes = people.map((person) => {
      const vote = voteOf(person);
      const proposed = person.you ? change.yours : person.name === change.proposedBy;
      const state = vote ? `${vote.vote}${proposed ? " · proposed it" : ""}${vote.reason ? `: “${vote.reason}”` : ""}` : "not voted";
      return voteChipHtml(person.name, person.you ? "You" : firstName(person.name), state, vote ? (vote.vote === "yes" ? "green" : "red") : "muted");
    }).join("");
    // Comments, under the votes: anyone on the board, with no vote attached. The pill posts them
    // with the "reply" write, so the mode keeps that name.
    const comments = list(change.replies).map((reply) => diffRow(reply.you ? "You" : firstName(reply.name), `<span class="ag-text">${esc(`“${reply.text}”`)}</span><span class="ag-small ag-muted">${esc(shortAgo(reply.at, ctx?.now ?? Date.now()))}</span>`)).join("");
    const comment = btn(change.yours ? "line" : "quiet", "Comment", { "data-sx-proposal-mode": "reply", "data-sx-change": change.changeId }, busy);
    // Your own proposal has your yes already: you comment on it or withdraw it, never vote against it.
    const choices = change.yours
      ? `${comment}${btn("quiet", "Withdraw it", { "data-sx-withdraw": change.changeId }, busy)}`
      : `${change.yourVote !== "yes" ? btn("primary", "Agree", { "data-sx-vote-yes": change.changeId }, busy) : ""}${change.yourVote !== "no" ? btn("line", "Disagree", { "data-sx-proposal-mode": "no", "data-sx-change": change.changeId }, busy) : ""}${comment}`;
    const actions = mode
      ? `<div class="ag-stack">${field({ value: text, rows: 2, autofocus: true, bind: "proposal.text", placeholder: mode === "no" ? "Why not? Everyone on the board sees it (optional)" : "Add a comment. Everyone on the board sees it" })}
          ${row(`${btn("primary", mode === "no" ? "Disagree" : "Comment", { "data-sx-proposal-send": change.changeId }, busy || (mode !== "no" && !text.trim()))}${btn("quiet", "Cancel", { "data-sx-proposal-cancel": change.changeId })}${errorText(ctx, key)}`)}</div>`
      : row(`${choices}${errorText(ctx, key)}`, "top4");
    const ago = shortAgo(change.proposedAt, ctx?.now ?? Date.now()).replace(/m$/, " minutes").replace(/h$/, " hours").replace(/d$/, " days");
    // Whoever still has to vote: the proposer sees who the change waits for.
    const waitingFor = people.filter((person) => !person.you && !voteOf(person)).map((person) => firstName(person.name));
    const head = change.yours ? `Your change to ${board.name}${waitingFor.length ? ` is waiting for ${listNames(waitingFor)}` : " is waiting"}` : `${proposer} proposes a change to ${board.name}`;
    return callout(`${esc(head)} ${tag(change.yours || change.yourVote ? "Pending approval" : "Needs your vote")}`,
      esc(`${change.yours ? "Nothing has changed yet. " : ""}Proposed ${ago} ago. It applies once more than half of ${board.name}’s people agree. Until then everyone’s agents keep following the current description and sources.`),
      { extra: `<div class="ag-callout-extra">${changeDiffHtml(change, boardSources(board))}${change.reason ? diffRow("Why", esc(`“${change.reason}”`)) : ""}
        <p class="ag-votes">${votes}<span class="ag-votes-count">${esc(`${change.yes} of ${change.people} · needs ${change.needed}, more than half`)}</span></p>${comments ? `<div class="ag-stack">${comments}</div>` : ""}${actions}</div>` });
  }

  function changedHtml(board, change, ctx) {
    if (ctx?.dismissed?.has?.(`changed.${change.changeId}`)) return "";
    const who = change.yours ? "Your" : `${firstName(change.proposedBy)}’s`;
    const agreed = change.people === 2 && change.yes === 2 ? "you both agreed" : `${change.yes} of ${change.people} agreed`;
    return callout(esc(`${board.name} changed at ${clock(change.decidedAt || change.proposedAt)}`),
      esc(`${who} proposal passed: ${agreed}. Every agent on ${board.name} was told at its next read, and the board now says so wherever it shows the description.`),
      { tone: "neutral", extra: `<div class="ag-callout-extra">${changeDiffHtml(change, boardSources(board))}<p class="ag-small top4">${textLink("See the change history", { "data-sx-modal": "history" })} <span class="ag-muted">·</span> <button type="button" class="ag-quietlink" data-sx-dismiss="changed.${esc(change.changeId)}">Dismiss</button></p></div>` });
  }

  function joinedHtml(change, ctx) {
    if (ctx?.dismissed?.has?.(`joined.${change.changeId}`) || !change.joined) return "";
    const parts = [];
    if (change.merged) parts.push(`and merged their ${change.merged.name} board (${change.merged.posts} posts).`);
    const tail = [list(change.syncs).length ? `${listNames(change.syncs)} now sync` : "", list(change.keptBack).length ? `${listNames(change.keptBack)} ${change.keptBack.length > 1 ? "stay" : "stays"} yours` : ""].filter(Boolean).join("; ");
    return `<div class="ag-joined">${avatar(change.joined)}<span class="ag-joined-text"><span class="ag-text">${esc(`${firstName(change.joined)} joined ${change.via || "this board"}`)}</span>${esc(`${parts.length ? ` ${parts.join(" ")}` : ""}${tail ? ` ${tail}.` : parts.length ? "" : "."}`)}</span><span class="ag-joined-age">${esc(shortAgo(change.proposedAt, ctx?.now ?? Date.now()).replace(/m$/, " min"))}</span></div>`;
  }

  /** The inviter's review of what a joiner wants to sync. */
  function reviewHtml(board, ctx) {
    const item = list(board.arbitrations).find((entry) => entry.status === "proposed");
    if (!item) return "";
    const who = firstName(item.name);
    const key = `review:${item.userId}`;
    const busy = pending(ctx, key);
    const back = ctx?.review?.userId === item.userId ? ctx.review.text ?? "" : null;
    const picks = list(item.picks).map((pick) => {
      const split = list(pick.keeps).length > 0;
      return `<div class="ag-review-card">
        <p><span class="ag-serif16">${esc(pick.name)}</span> <span class="ag-small ag-muted">· ${esc(split ? `split: only part of it${item.history === "fresh" ? ", without its posts" : ""}` : `whole board${item.history === "merge" ? ", with its posts" : ""}`)}</span></p>
        <p class="ag-review-row"><span class="ag-review-what">Syncs</span>${list(pick.sources).map((source) => sourceChip(source, true)).join("")}</p>
        ${split ? `<p class="ag-review-row"><span class="ag-review-what">Stays private</span>${list(pick.keeps).map((source) => sourceChip(source, true)).join("")}</p>` : ""}
        ${list(item.notBrought).length ? `<p class="ag-review-row"><span class="ag-review-what">Not brought</span><span class="ag-soft">${esc(item.notBrought.join(", "))}</span></p>` : ""}
      </div>`;
    }).join("");
    const actions = back === null
      ? row(`${btn("primary", "Confirm", { "data-sx-review-confirm": item.userId, "data-sx-review-board": board.boardId }, busy)}${btn("amber", "Send it back", { "data-sx-review-back": item.userId })}${errorText(ctx, key)}`)
      : `<div class="ag-stack">${field({ value: back, rows: 2, autofocus: true, bind: "review.text", placeholder: `Tell ${who} what to change` })}
        ${row(`${btn("amber", "Send it back", { "data-sx-review-send": item.userId, "data-sx-review-board": board.boardId }, busy || !back.trim())}${btn("quiet", "Cancel", { "data-sx-review-cancel": item.userId })}${errorText(ctx, key)}`)}</div>`;
    return callout(esc(`${who} wants to join and sync this`),
      esc(`Check it’s the same work. Confirming syncs it both ways: you see their sessions’ posts, uncommitted files and notes on what syncs, and ${who} sees all of ${board.name}.`),
      { extra: `<div class="ag-callout-extra roomy">${picks}${list(item.picks).length ? "" : `<p class="ag-soft">${esc(`None of ${who}’s boards: they join with nothing of theirs.`)}</p>`}
        ${item.note ? `<p class="ag-soft">${esc(`${who}’s note: “${item.note}”`)}</p>` : ""}
        <p class="ag-small ag-muted">${esc(`Their agents will follow ${board.name}’s shared description. Any private instructions of theirs stay private to them.`)}</p>${actions}</div>` });
  }

  function subBoardsOf(board, boards) {
    if (Array.isArray(board.subBoards)) return board.subBoards;
    return boardTree(boards).find((node) => node.board.boardId === board.boardId)?.children
      .map((child) => ({ boardId: child.boardId, name: child.name, kind: child.kind, synced: child.synced !== false, workingCount: child.live, people: child.people })) ?? [];
  }

  function subBoardCardsHtml(board, boards, ctx) {
    const shared = otherPeople(board.people).some((person) => person.state === "active");
    const cards = subBoardsOf(board, boards).map((sub) => {
      const others = otherPeople(sub.people).filter((person) => person.state === "active");
      const working = sub.workingCount ? ` · ${sub.workingCount} working` : "";
      const status = sub.kind === "mandate"
        ? `Work across ${board.name} that matches its description${shared ? (sub.synced ? " · synced" : " · not synced") : ""}`
        : shared ? (sub.synced ? `Synced${working}` : `Not synced: you keep it private${working}`) : `Just you${working}`;
      return `<div class="ag-subcard">
        <button type="button" class="ag-subcard-open" data-sx-open="${esc(sub.boardId)}"><span class="ag-subcard-icon">${icon(sub.kind === "mandate" ? "mandate" : "repo")}</span><span class="ag-subcard-text"><span class="ag-subcard-name">${esc(sub.name)}</span><span class="ag-subcard-status">${esc(status)}</span></span></button>
        ${shared && !sub.synced ? `<button type="button" class="ag-subcard-sync" data-sx-sync="${esc(sub.boardId)}" data-sx-sync-on="true">Sync it</button>` : others.slice(0, 3).map((person) => avatar(person.name, { ring: "card" })).join("")}
      </div>`;
    }).join("");
    return `<div class="ag-subcards">${cards}<button type="button" class="ag-subcard-add" data-sx-modal="sub:${esc(board.boardId)}">+ Add a sub-board</button></div>${errorText(ctx, "sync")}`;
  }

  function postKind(post) {
    const step = post?.stateChange;
    if (step === "done") return { label: "Finished", tone: "green" };
    if (step === "impossible") return { label: "Can’t be done", tone: "red" };
    if (step === "abandoned") return { label: "Stopped", tone: "muted" };
    if (step === "blocked") return { label: "Blocked", tone: "amber" };
    if (step === "started") return { label: "Started", tone: "soft" };
    if (step === "milestone") return { label: "Milestone", tone: "green" };
    switch (post?.nature) {
      case "event": return { label: "Finished", tone: "green" };
      case "decision": return { label: "Decision", tone: "purple" };
      case "finding": return { label: "Finding", tone: "blue" };
      case "question": return { label: "Question", tone: "amber" };
      case "plan": return { label: "Plan", tone: "soft" };
      case "opinion": return { label: "Opinion", tone: "soft" };
      default: return { label: "Update", tone: "soft" };
    }
  }

  function postAge(at, now) {
    return shortAgo(at, now).replace(/^(\d+)m$/, "$1 min");
  }

  // The approved canvas "Board feed: threads as cards" (frame "For fun 2 ·
  // Two columns", Shane, 2026-12-11), as on the website: one card per piece
  // of work, its status, name and author on the left and its posts down a
  // line on the right, newest first. One session wrote it all: the card names
  // the session. One person over several sessions: the card names the person
  // and each post its session. Several people: each post names its person and
  // session. A post outside any thread is a card of its own.
  const WHO_FILTERS = [
    { key: "everyone", label: "Everyone" },
    { key: "mine", label: "Mine" },
    { key: "others", label: "Others" },
  ];

  const isMine = (post) => !post.person;
  const personKey = (post) => (post.person ? post.relayUserId || post.person : "you");
  const sessionKey = (post) => post.memberId || post.by;

  /** A post's words: its headline in bold, then what it says, unless the headline only repeats the thread's name. */
  function postWords(post, threadTitle, lead) {
    const body = post.forHuman || (post.overviewLine !== post.title ? post.overviewLine : "");
    if (threadTitle && String(post.title).trim() === String(threadTitle).trim()) return { title: "", body: body || post.overviewLine || "" };
    return lead || !threadTitle ? { title: post.title, body } : { title: "", body: post.title };
  }

  /** Where the work stands: the thread's own status, or Blocked when its latest post says so. */
  function threadState(thread, posts) {
    const closing = posts.find((post) => ["done", "abandoned", "impossible"].includes(post.stateChange));
    const resolved = thread ? thread.status === "resolved" : Boolean(closing && closing === posts[0]);
    if (resolved && closing) {
      const kind = postKind(closing);
      return { label: kind.label, mark: closing.stateChange === "done" ? "✓" : closing.stateChange === "impossible" ? "✕" : "–", tone: kind.tone };
    }
    if (posts[0]?.stateChange === "blocked") return { label: "Blocked", mark: "■", tone: "amber" };
    return { label: "In progress", mark: "●", tone: "green" };
  }

  /** The feed's cards: a thread's posts together, newest first, and each post outside a thread on its own. */
  function feedCards(posts, threads) {
    const all = list(posts);
    const threadOf = new Map(list(threads).map((thread) => [thread.threadId, thread]));
    const cards = [];
    const byThread = new Map();
    for (const post of all.filter((item) => !item.copyOfPostId || !all.some((other) => other.postId === item.copyOfPostId)).sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt))) {
      if (!post.threadId) { cards.push({ kind: "post", key: post.postId, at: timeOf(post.createdAt), posts: [post] }); continue; }
      let card = byThread.get(post.threadId);
      if (!card) {
        card = { kind: "thread", key: post.threadId, at: timeOf(post.createdAt), thread: threadOf.get(post.threadId), title: "", posts: [] };
        byThread.set(post.threadId, card);
        cards.push(card);
      }
      card.posts.push(post);
    }
    for (const card of byThread.values()) {
      const started = [...card.posts].reverse().find((post) => post.stateChange === "started");
      card.title = card.thread?.title || started?.title || card.posts[card.posts.length - 1].title;
    }
    return cards;
  }

  /** The cards a filter keeps: any of a card's posts passing keeps the whole card. */
  function filterCards(cards, filter = "results", who = "everyone", openPost = "") {
    const passes = (post) => post.postId === openPost || (filter === "all" ? true : filter === "plans" ? isPlanPost(post) : isSignificant(post));
    const whose = (post) => who === "everyone" || (who === "mine" ? isMine(post) : !isMine(post));
    return list(cards).filter((card) => card.posts.some(passes) && card.posts.some(whose));
  }

  function youFace() {
    return '<span class="ag-you-face" aria-hidden="true">You</span>';
  }

  function sessionName(name, working) {
    return `<span class="ag-tc-session"><span class="ag-tc-sdot${working ? " on" : ""}" aria-hidden="true"></span><span class="ag-tc-sname">${esc(name)}</span></span>`;
  }

  /** Who wrote a card: the session, the person, or every face in a mixed thread. */
  function authorChipHtml(posts, scope, working) {
    const first = posts[0];
    if (scope === "mixed") {
      const people = [...new Map(posts.map((post) => [personKey(post), post])).values()].sort((a, b) => (isMine(a) === isMine(b) ? 0 : isMine(a) ? -1 : 1));
      const faces = people.map((post, index) => `<span class="ag-tc-face${index ? " overlap" : ""}">${isMine(post) ? youFace() : avatar(post.person, { size: 14, ring: "card" })}</span>`).join("");
      return `<span class="ag-tc-mixed"><span class="ag-tc-faces">${faces}</span>${esc(listNames(people.map((post) => (isMine(post) ? "You" : firstName(post.person)))))}</span>`;
    }
    const session = scope === "session" ? `<span class="ag-tc-sep">·</span>${sessionName(first.by, working(first))}` : "";
    if (isMine(first)) return `<span class="ag-tc-chip mine"><span class="ag-tc-who">You</span>${session}</span>`;
    return `<span class="ag-tc-chip other">${avatar(first.person, { size: 14, ring: "line" })}<span class="ag-tc-who strong">${esc(firstName(first.person))}</span>${session}</span>`;
  }

  function wordsHtml(post, threadTitle, lead, boardKey) {
    const { title, body } = postWords(post, threadTitle, lead);
    const links = proofLinks(post.proof, boardKey).map((link) => (link.href
      ? `<button type="button" class="ag-proof" data-sx-link="${esc(link.href)}" title="${esc(link.href)}">${esc(link.label)}</button>`
      : `<span class="ag-proof plain">${esc(link.label)}</span>`)).join("");
    return `<span class="ag-tc-words${lead ? " lead" : ""}">${title ? `<b>${esc(title)}.</b>${body ? " " : ""}` : ""}${esc(body || "")}${links}</span>`;
  }

  function threadCardHtml(card, here, boardName, boardKey, now, openPost, working) {
    const posts = card.posts;
    const state = threadState(card.thread, posts);
    const scope = new Set(posts.map(personKey)).size > 1 ? "mixed" : new Set(posts.map(sessionKey)).size > 1 ? "person" : "session";
    const steps = posts.map((post, index) => {
      const lead = index === 0;
      const end = index === posts.length - 1;
      const kind = postKind(post);
      const open = post.postId === openPost;
      const meta = [
        !(lead && kind.label === state.label) ? `<span class="ag-tc-kind ${kind.tone}">${esc(kind.label)}</span>` : "",
        scope === "mixed" ? `<span class="ag-tc-by">${isMine(post) ? youFace() : avatar(post.person, { size: 12, ring: "card" })}<span class="ag-tc-who${isMine(post) ? "" : " strong"}">${esc(isMine(post) ? "You" : firstName(post.person))}</span></span>` : "",
        scope !== "session" ? `<span>${esc(post.by)}</span>` : "",
        `<span>${esc(postAge(post.createdAt, now))}</span>`,
      ].filter(Boolean).join('<span>·</span>');
      return `<li class="ag-step${open ? " on" : ""}" id="sx-post-${esc(post.postId)}" data-sx-post="${esc(post.postId)}" role="button" tabindex="0" aria-pressed="${open ? "true" : "false"}">
        <span class="ag-step-rail" aria-hidden="true"><span class="ag-step-dot${lead ? ` lead ${kind.tone}` : ""}"></span>${end ? "" : '<span class="ag-step-line"></span>'}</span>
        <span class="ag-step-body${end ? "" : " gap"}"><span class="ag-tc-meta">${meta}</span>${wordsHtml(post, card.title, lead, boardKey)}</span>
      </li>`;
    }).join("");
    return `<li class="ag-tcard">
      <div class="ag-tc-left">
        <span class="ag-tc-status"><span class="${state.tone}">${esc(`${state.mark} ${state.label}`)}</span>${esc(` · ${posts.length} ${posts.length === 1 ? "post" : "posts"} · last ${postAge(posts[0].createdAt, now)}${boardName !== here ? ` · ${boardName}` : ""}`)}</span>
        <span class="ag-tc-title">${esc(card.title)}</span>
        <span>${authorChipHtml(posts, scope, working)}</span>
      </div>
      <ol class="ag-tc-steps">${steps}</ol>
    </li>`;
  }

  function loneCardHtml(post, here, boardName, boardKey, now, open, working) {
    const kind = postKind(post);
    return `<li class="ag-tcard lone${open ? " on" : ""}" id="sx-post-${esc(post.postId)}" data-sx-post="${esc(post.postId)}" role="button" tabindex="0" aria-pressed="${open ? "true" : "false"}">
      <div class="ag-tc-left">
        <span class="ag-tc-status"><span class="${kind.tone}">${esc(kind.label)}</span>${esc(` · single post · ${postAge(post.createdAt, now)}${boardName !== here ? ` · ${boardName}` : ""}`)}</span>
        <span class="ag-tc-title">${esc(post.title)}</span>
        <span>${authorChipHtml([post], "session", working)}</span>
      </div>
      <div class="ag-tc-lone">${wordsHtml(post, post.title, false, boardKey)}</div>
    </li>`;
  }

  function feedHtml(board, posts, boards, ctx, note = "", threads = [], sessions = []) {
    const now = ctx?.now ?? Date.now();
    const filter = ctx?.filter || "results";
    const who = ctx?.who || "everyone";
    const nameOf = new Map(list(boards).map((item) => [item.boardId, item.name]));
    const keyOf = new Map(list(boards).map((item) => [item.boardId, item.key]));
    const workingIds = new Set(list(sessions).filter((row) => row.state === "working").map((row) => row.memberId));
    const working = (post) => Boolean(post.memberId && workingIds.has(post.memberId));
    const nameFor = (post) => post.fromBoardName || nameOf.get(post.boardId) || board.name;
    const keyFor = (post) => keyOf.get(post.boardId) || board.key;
    const cards = feedCards(posts, threads);
    const shown = filterCards(cards, filter, who, ctx?.openPost);
    const days = feedDays(shown, now);
    const pills = FEED_FILTERS.map((item) => `<button type="button" class="ag-pill${filter === item.key ? " on" : ""}" data-sx-filter="${item.key}" aria-pressed="${filter === item.key ? "true" : "false"}">${esc(item.label)}</button>`).join("");
    const whoPills = WHO_FILTERS.map((item) => `<button type="button" class="ag-pill${who === item.key ? " on" : ""}" data-sx-who="${item.key}" aria-pressed="${who === item.key ? "true" : "false"}">${esc(item.label)}</button>`).join("");
    const empty = who !== "everyone" && cards.length
      ? (who === "mine" ? "Nothing of yours here under this filter." : "Nothing from anyone else here under this filter.")
      : filter === "results" ? "No decisions or results yet. Plans and updates are under Plans and Everything." : filter === "plans" ? "No plans posted yet." : "Nothing posted yet. Your agents post here as they work.";
    return `<div class="ag-row ag-feed-bar"><div class="ag-pills" role="group" aria-label="Show">${pills}</div><span class="ag-pill-divider" aria-hidden="true"></span><div class="ag-pills" role="group" aria-label="Whose">${whoPills}</div>${note ? `<span class="ag-feed-note">${esc(note)}</span>` : ""}</div>
      ${days.map((day) => `<section class="ag-day"><h2 class="ag-day-label">${esc(day.label)}</h2><ol class="ag-feed">${day.items.map((card) => (card.kind === "thread"
        ? threadCardHtml(card, board.name, nameFor(card.posts[0]), keyFor(card.posts[0]), now, ctx?.openPost, working)
        : loneCardHtml(card.posts[0], board.name, nameFor(card.posts[0]), keyFor(card.posts[0]), now, card.posts[0].postId === ctx?.openPost, working))).join("")}</ol></section>`).join("")}
      ${days.length ? "" : `<p class="ag-muted">${esc(empty)}</p>`}`;
  }

  // ---------------------------------------------------------------------------
  // A session, opened from the rail.

  function whereLine(session) {
    const provider = providerLabel(session.provider);
    if (session.placement === "cloud") return `${provider} in the cloud`;
    return session.person ? `${provider} on ${firstName(session.person)}’s computer` : `${provider} on this computer`;
  }

  /** "Today, 14:02–14:40", "12 Dec, 09:10 – 15 Dec, 14:40": when a file was first and last edited. */
  function editedWhen(file, now) {
    const stamp = file?.lastAt || file?.firstAt;
    if (!stamp) return "";
    const first = file.firstAt || stamp;
    const day = (at) => (sameDay(at, now) ? "Today" : new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" }));
    if (!sameDay(first, stamp)) return `${day(first)}, ${clock(first)} – ${day(stamp)}, ${clock(stamp)}`;
    return clock(first) === clock(stamp) ? `${day(stamp)}, ${clock(stamp)}` : `${day(stamp)}, ${clock(first)}–${clock(stamp)}`;
  }

  const EDITS_SHOWN = 20;
  const EDITS_FOLD_FROM = 3;
  /**
   * The edited files as rows: three or more in one folder whose names differ
   * only in their numbers (case-1.test.js, case-2.test.js) are one row,
   * "case-*.test.js", where the newest of them stands. Same as the website's
   * foldEdits.
   */
  function foldEdits(files) {
    const groups = new Map();
    for (const file of files) {
      const path = String(file.path);
      const at = path.lastIndexOf("/") + 1;
      const key = `${file.possible ? "?" : ""}${path.slice(0, at)}${path.slice(at).replace(/\d+/g, "*")}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(file);
    }
    const rows = [];
    for (const [key, members] of groups) {
      if (members.length < EDITS_FOLD_FROM) { rows.push(...members.map((file) => ({ file, files: [file] }))); continue; }
      // Only the numbers that differ become a star: step2-*.js, not step*-*.js.
      const at = String(members[0].path).lastIndexOf("/") + 1;
      const numbers = members.map((file) => String(file.path).slice(at).match(/\d+/g));
      let index = -1;
      const name = String(members[0].path).slice(at).replace(/\d+/g, (digits) => { index += 1; return numbers.every((own) => own[index] === digits) ? digits : "*"; });
      const times = members.flatMap((file) => [file.firstAt, file.lastAt]).filter(Boolean).sort();
      rows.push({ key, files: members, file: { path: String(members[0].path).slice(0, at) + name, edits: members.reduce((sum, file) => sum + (Number(file.edits) || 1), 0), ...(times.length ? { firstAt: times[0], lastAt: times[times.length - 1] } : {}), ...(members[0].possible ? { possible: true } : {}) } });
    }
    // A pair that was not folded goes back to its own places in the list.
    const place = new Map(files.map((file, index) => [file, index]));
    return rows.sort((a, b) => place.get(a.files[0]) - place.get(b.files[0]));
  }
  /** Every file the person's own session edited, committed or not, and when. */
  function editHistoryHtml(session, ctx) {
    const edits = ctx?.edits;
    if (session.person || !edits?.known || edits.memberId !== session.memberId || !list(edits.files).length) return "";
    const now = ctx?.now ?? Date.now();
    const files = list(edits.files);
    const folded = foldEdits(files);
    const shown = ctx.editsAll === session.memberId ? folded : folded.slice(0, EDITS_SHOWN);
    const hidden = folded.slice(shown.length).reduce((sum, item) => sum + item.files.length, 0);
    const total = Number.isInteger(edits.fileCount) ? edits.fileCount : files.length;
    const possible = Number.isInteger(edits.possibleCount) ? edits.possibleCount : 0;
    const beyond = !hidden ? total + possible - files.length : 0;
    const heading = total || !possible ? `Every file it edited · ${total}${possible ? `, and ${possible} possibly` : ""}` : `Files it possibly edited · ${possible}`;
    const line = (file, path, files = 1) => {
      const count = Number(file.edits) || 1;
      return `<span class="ag-edit-path">${path}</span><span class="ag-small ag-muted">${esc([file.possible ? "Possibly" : "", files > 1 ? `${files} files` : "", `${count} edit${count === 1 ? "" : "s"}`, editedWhen(file, now)].filter(Boolean).join(" · "))}</span>`;
    };
    const rows = shown.map(({ key, file, files: members }) => {
      if (!key) return `<li class="ag-edit">${line(file, esc(file.path))}</li>`;
      const id = `${session.memberId}|${key}`;
      const open = Boolean(ctx.editsOpen?.has?.(id));
      return `<li class="ag-edit-group"><button type="button" class="ag-edit ag-edit-fold${open ? "" : " shut"}" data-sx-edits-fold="${esc(id)}" aria-expanded="${open}">${line(file, `${CARET}${esc(file.path)}`, members.length)}</button>${open ? `<ul class="ag-edits nested">${members.map((member) => `<li class="ag-edit">${line(member, esc(member.path.split("/").pop()))}</li>`).join("")}</ul>` : ""}</li>`;
    }).join("");
    return `${sectionLabel(esc(heading))}<ul class="ag-edits">${rows}</ul>${hidden ? `<p class="ag-small">${textLink(esc(`Show ${hidden} more`), { "data-sx-edits-all": session.memberId })}</p>` : ""}<p class="ag-small ag-muted">${esc(`Committed or not.${beyond > 0 ? ` ${beyond} more ${beyond === 1 ? "is" : "are"} not listed.` : ""}${possible ? " Possibly: the file changed while one of its commands ran, so someone else may have saved it." : ""} Only you see this.`)}</p>`;
  }

  function sessionPageHtml(session, board, parent, ctx) {
    const now = ctx?.now ?? Date.now();
    const key = `member:${session.memberId}`;
    const busy = pending(ctx, key);
    const asking = Boolean(session.pendingQuestion);
    const status = asking ? { text: "Waiting for your answer", tone: "amber" }
      : session.state === "working" ? { text: "Working", tone: "green" }
        : session.state === "failed" ? { text: "Stopped with an error", tone: "red" }
          : session.state === "ended" ? { text: "Ended", tone: "muted" } : { text: "Idle", tone: "muted" };
    const files = Array.isArray(session.editedFiles) ? session.editedFiles : list(session.dirtyFiles);
    const dirty = Number.isInteger(session.dirtyCount) ? session.dirtyCount : list(session.dirtyFiles).length;
    const meta = [session.person ? firstName(session.person) : "You", session.branch, session.worktree, dirty ? `${dirty} file${dirty === 1 ? "" : "s"} changed, not committed` : ""].filter(Boolean).join(" · ");
    const follows = [parent?.mandate || board.parentMandate?.mandate ? (parent?.name ?? board.parentMandate?.boardName) : "", board.mandate ? board.name : ""].filter(Boolean);
    const followLine = [follows.length ? `the description${follows.length > 1 ? "s" : ""} of ${listNames(follows)}` : "", board.yourNote && !session.person ? `your private instructions on ${board.name}` : ""].filter(Boolean).join(", and ");
    const plan = list(session.intents).filter((intent) => intent.state !== "closed").map((intent) => intent.goal);
    const answer = ctx?.answer?.memberId === session.memberId ? ctx.answer.text || "" : "";
    const sent = ctx?.sent?.[session.memberId];
    const options = list(session.pendingAnswers).map((choice, index) => btn(index === 0 ? "primary" : "amber", esc(choice), { "data-sx-answer-option": choice, "data-sx-answer-member": session.memberId }, busy)).join("");
    const ask = asking && !session.person ? callout("It asks you", esc(`“${session.pendingQuestion}”`), { extra: `<div class="ag-callout-extra roomy">${field({ value: answer, rows: 2, bind: `answer.${session.memberId}`, placeholder: "Write an answer, or pick one below…" })}${row(`${options}${btn("quiet", "Send", { "data-sx-answer-send": session.memberId }, busy)}${errorText(ctx, key)}`)}</div>` })
      : asking ? callout(esc(`It asks ${firstName(session.person)}`), esc(`“${session.pendingQuestion}”`)) : "";
    const overlaps = list(session.overlaps).map((overlap) => {
      const paths = list(overlap.editingNow).length ? list(overlap.editingNow) : list(overlap.claimedPaths);
      const owner = overlap.person ? `${firstName(overlap.person)}’s` : "Your";
      return para(`${esc(`${owner} “${overlap.label}” ${paths.length ? "has uncommitted edits in " : "plans to change the same files."}`)}${paths.map((file, index) => `${index ? ", " : ""}<span class="ag-mono-text">${esc(String(file).split("/").pop())}</span>`).join("")}${paths.length ? "." : ""}`, "amber");
    }).join("");
    return `<div class="ag-session" data-sx-session-view="${esc(session.memberId)}">
      <p class="ag-small">${textLink(esc(`‹ ${board.name}`), { "data-sx-open": board.boardId }, "soft")}</p>
      <div class="ag-stack6">
        <p class="ag-status ${status.tone}">${esc(`● ${status.text} · ${whereLine(session)} · ${postAge(session.lastActivityAt, now)}${session.state === "working" && timeLeftWords(session.timeLeft, now) ? ` · ${timeLeftWords(session.timeLeft, now)}` : ""}`)}</p>
        <h1 class="ag-h1 s28">${esc(session.overviewLine || session.label)}</h1>
        <p class="ag-mono-meta">${esc(meta)}</p>
        ${followLine ? `<p class="ag-small ag-muted">${esc(`Follows ${followLine} · `)}${textLink("See them", { "data-sx-open": board.boardId })}</p>` : ""}
      </div>
      ${ask}
      ${sent ? para(esc(`Sent: “${sent}”. It reads your answer at its next step.`), "muted") : ""}
      ${plan.length ? `${sectionLabel("Its plan")}${plan.map((goal) => para(esc(goal), "text")).join("")}` : ""}
      ${files.length ? `${sectionLabel("Files it changed")}<p class="ag-chips">${files.map((file) => chipHtml(file)).join("")}</p>` : ""}
      ${editHistoryHtml(session, ctx)}
      ${overlaps ? `${sectionLabel("Overlaps")}${overlaps}` : ""}
    </div>`;
  }

  /** One board's page, or a session on it. */
  function boardPageHtml(summary, overview, ctx) {
    const detail = ctx?.detail && ctx.detail.board?.boardId === summary.boardId ? ctx.detail : null;
    const board = detail ? { ...summary, ...detail.board } : summary;
    const boards = list(overview?.boards);
    const parent = parentBoard(boards, summary);
    if (ctx?.session) {
      const all = [...list(detail?.sessions), ...list(overview?.now?.needsMe), ...list(overview?.now?.working), ...list(overview?.now?.done)];
      const found = all.find((item) => item.memberId === ctx.session);
      if (found) return sessionPageHtml(found, board, parent, ctx);
      if (!detail) return para("Loading…", "muted");
      return `<p class="ag-small">${textLink(esc(`‹ ${board.name}`), { "data-sx-open": board.boardId }, "soft")}</p>${para("That session has ended and is no longer on this board.", "muted")}`;
    }
    const now = ctx?.now ?? Date.now();
    const open = list(board.openChanges).filter((change) => !change.status || change.status === "open");
    const last = board.lastChange;
    const recent = last && now - timeOf(last.decidedAt || last.proposedAt) < 86_400_000;
    const reviewing = list(board.arbitrations).some((item) => item.status === "proposed");
    const feed = detail ? feedHtml(board, detail.posts, boards, ctx, isOrg(board) ? "Showing every sub-board" : "", detail.threads, [...list(detail.sessions), ...list(overview?.now?.working)])
      : ctx?.detailError ? `<p class="ag-red">${esc(ctx.detailError)}</p>${btn("line", "Try again", { "data-sx-refresh": true })}` : para("Loading the board…", "muted");
    return `<div class="ag-board" data-sx-board="${esc(board.boardId)}">
      ${boardHeaderHtml(board, parent, ctx)}
      ${reviewing ? reviewHtml(board, ctx) : descriptionsHtml(board, parent, ctx)}
      ${open.map((change) => proposalHtml(board, change, ctx)).join("")}
      ${!open.length && recent && last?.status === "passed" && (last.description || list(last.addSources).length || list(last.removeSources).length) && !last.joined ? changedHtml(board, last, ctx) : ""}
      ${!open.length && recent && last?.joined ? joinedHtml(last, ctx) : ""}
      ${isOrg(board) ? subBoardCardsHtml(board, boards, ctx) : ""}
      ${feed}
    </div>`;
  }

  // ---------------------------------------------------------------------------
  // The invitee's side: the invitation, the one Relay can't match on its own,
  // choosing what syncs, and the same after it was sent back.

  // The canvas words this twice: in full for an organisation (Invited), shorter
  // for one board (ArbInvite).
  const SHARE_ALL = (inviter, org, name) => org
    ? `${inviter} sees what your sessions post here, the files they’ve changed and not committed, your folder paths and branch names, your session titles, and every note between sessions. You see the same of ${inviter}’s. New sub-boards of ${name} sync too; you can opt out of any of them. Nothing shared can be taken back.`
    : `${inviter} sees what your sessions post here, their uncommitted files, folder paths, branch names, session titles and notes. You see the same of ${inviter}’s. Nothing shared can be taken back.`;

  function monthDay(at) {
    return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }

  function declineHtml(invite, ctx) {
    const key = `answer:${invite.boardId}`;
    if (ctx?.armed === `decline:${invite.boardId}`) {
      return `<div class="ag-confirm">${para(esc(`Decline the invitation to ${invite.name}? Nothing of yours is shared.`), "soft")}${row(`${btn("primary", "Decline", { "data-sx-answer": "decline", "data-sx-answer-board": invite.boardId }, pending(ctx, key))}${btn("quiet", "Cancel", { "data-sx-armed-cancel": true })}`)}</div>`;
    }
    return "";
  }

  function invitationHtml(invite, boards, ctx) {
    const inviter = firstName(invite.invitedBy);
    const key = `answer:${invite.boardId}`;
    const busy = pending(ctx, key);
    const subs = list(invite.subBoards);
    const syncs = subs.filter((sub) => sub.syncs).map((sub) => sub.name);
    const keptBack = subs.filter((sub) => !sub.syncs && sub.keptByInviter).map((sub) => sub.name);
    const org = list(invite.sources).some((source) => source.kind === "org") || subs.length > 0;
    const onIt = list(invite.people).filter((person) => !person.you && person.state === "active");
    const descriptions = (Array.isArray(invite.descriptions) ? invite.descriptions : invite.mandate ? [{ boardName: invite.name, mandate: invite.mandate }] : []).map((line) => ({ from: line.boardName, text: line.mandate }));
    const merges = list(invite.mergesWith);
    const unclear = list(invite.needsChoice?.boards);
    const yourOwn = merges.map((merge) => list(boards).find((board) => board.boardId === merge.boardId)).find((board) => board?.mandate);
    const sourcesRow = `${invite.kind === "mandate" && !list(invite.sources).length ? "" : list(invite.sources).map((source) => sourceChip(source)).join("")}${syncs.length || keptBack.length
      ? `<span class="ag-small ag-muted">${esc(`${syncs.length ? `${listNames(syncs)} sync with you` : ""}${syncs.length && keptBack.length ? " · " : ""}${keptBack.length ? `${inviter} keeps ${listNames(keptBack)} to themselves` : ""}`)}</span>` : ""}`;
    const match = unclear.length
      ? `<div class="ag-panel">${sectionLabel("Relay can’t match this on its own")}${unclear.map((board) => {
        const extra = list(board.extra);
        const own = list(board.sources).filter((source) => !extra.some((item) => item.key === source.key)).map(shortSource);
        return `<div class="ag-stack"><p class="ag-row"><span class="ag-soft">Your board</span><span class="ag-serif16">${esc(board.name)}</span><span class="ag-soft">covers</span>${list(board.sources).map((source) => sourceChip(source, true)).join("")}</p>
          ${para(esc(`${extra.length ? `It covers ${listNames(own)}, and ${listNames(extra.map(shortSource))} too, which isn’t on this board. ` : ""}If you accept, you choose what syncs: all of it, part of it, or none. ${inviter} sees exactly what you pick and confirms it before anything syncs.`))}</div>`;
      }).join("")}</div>`
      : merges.length ? `<div class="ag-panel">${sectionLabel(merges.length > 1 ? "Your boards that cover the same work" : "Your board that covers the same work")}
        ${merges.map((merge) => `<p class="ag-row wide"><span class="ag-serif16">${esc(merge.name)}</span>${list(merge.sources).map((source) => sourceChip(source, true)).join("")}<span class="ag-small ag-muted">${esc(`${merge.posts !== undefined ? `${merge.posts} posts · ` : ""}keeps your name for it`)}</span></p>`).join("")}
        ${para(esc(`Accepting merges ${merges.length > 1 ? "them" : "it"} into ${possessive(inviter)} ${merges.length === 1 && syncs.includes(merges[0].name) ? merges[0].name : invite.name}: ${merges.length > 1 ? "their" : "its"} ${merges.length === 1 && merges[0].posts !== undefined ? `${merges[0].posts} ` : ""}posts become visible to ${inviter}. Start fresh joins without them; your board stays as a private archive.`))}</div>` : "";
    const buttons = unclear.length ? btn("primary", "Accept and choose", { "data-sx-answer": "merge", "data-sx-answer-board": invite.boardId }, busy)
      : merges.length ? `${btn("primary", "Accept and merge", { "data-sx-answer": "merge", "data-sx-answer-board": invite.boardId }, busy)}${btn("line", "Start fresh", { "data-sx-answer": "fresh", "data-sx-answer-board": invite.boardId }, busy)}`
        : btn("primary", "Accept", { "data-sx-answer": "fresh", "data-sx-answer-board": invite.boardId }, busy);
    return `<div class="ag-invitation" data-sx-invite-card="${esc(invite.boardId)}">
      <p class="ag-crumb">Invitation</p>
      <h1 class="ag-h1">${esc(`${inviter} invited you to ${invite.name}`)}</h1>
      ${sourcesRow ? row(sourcesRow) : ""}
      ${invite.postCount !== undefined ? `<p class="ag-people">${onIt.map((person) => avatar(person.name)).join("")}<span>${esc(`On it: ${names(onIt)} · ${invite.postCount} posts${invite.since ? ` since ${monthDay(invite.since)}` : ""}`)}</span></p>` : ""}
      ${descriptions.length ? `<div class="ag-panel tight">${sectionLabel("Descriptions your agents would follow")}${descriptions.map((line, index) => textLineHtml(line.from, line.text, index === descriptions.length - 1)).join("")}
        ${yourOwn?.mandate && merges[0] ? `<p class="ag-small ag-muted top2">${esc(`Your board’s own description (“${yourOwn.mandate}”) becomes your private instructions on ${merges[0].name}. Only your agents see it.`)}</p>` : ""}</div>` : ""}
      ${callout("Joining shares everything, both ways", esc(SHARE_ALL(inviter, org, invite.name)))}
      ${match}
      ${row(`${buttons}${btn("quiet", "Decline", { "data-sx-decline": invite.boardId }, busy)}${errorText(ctx, key)}`)}
      ${declineHtml(invite, ctx)}
    </div>`;
  }

  /** The joiner's draft of what syncs, seeded from an earlier proposal or the boards that share a repository. */
  function chooseDraftFor(invite, ctx) {
    const arbitration = invite.arbitration || {};
    const shared = list(arbitration.sharedSources).length ? arbitration.sharedSources : list(invite.sources);
    const sharedKeys = new Set(shared.map((source) => source.key));
    const drafts = ctx?.chooseDrafts;
    let draft = drafts?.get?.(invite.boardId);
    if (!draft) {
      const picks = {};
      for (const candidate of list(arbitration.candidates)) {
        const earlier = list(arbitration.picks).find((pick) => pick.boardId === candidate.boardId);
        const sources = earlier ? list(earlier.sources).map((source) => source.key) : candidate.overlaps ? list(candidate.sources).filter((source) => sharedKeys.has(source.key)).map((source) => source.key) : [];
        picks[candidate.boardId] = { on: Boolean(earlier) || Boolean(candidate.overlaps), sources, posts: arbitration.history === "merge" };
      }
      draft = { picks, note: arbitration.note || "" };
      drafts?.set?.(invite.boardId, draft);
    }
    return { draft, shared, sharedKeys };
  }

  /** What the joiner's draft proposes: the boards picked, with the sources ticked, and whether any brings its posts. */
  function choosePlan(invite, draft) {
    const candidates = list(invite.arbitration?.candidates);
    const chosen = candidates.filter((candidate) => draft.picks[candidate.boardId]?.on && draft.picks[candidate.boardId].sources.length);
    const whole = (candidate) => list(candidate.sources).length > 0 && list(candidate.sources).every((source) => draft.picks[candidate.boardId]?.sources.includes(source.key));
    const anyMerge = chosen.some((candidate) => whole(candidate) && draft.picks[candidate.boardId].posts);
    return { chosen, whole, anyMerge, picks: chosen.map((candidate) => ({ boardId: candidate.boardId, sources: [...draft.picks[candidate.boardId].sources] })), history: anyMerge ? "merge" : "fresh" };
  }

  function chooseWhatSyncsHtml(invite, ctx) {
    const arbitration = invite.arbitration;
    const inviter = firstName(arbitration.answeredBy || invite.invitedBy);
    const { draft, shared, sharedKeys } = chooseDraftFor(invite, ctx);
    const candidates = list(arbitration.candidates);
    const { chosen, whole } = choosePlan(invite, draft);
    const adds = chosen.flatMap((candidate) => list(candidate.sources).filter((source) => draft.picks[candidate.boardId].sources.includes(source.key) && !sharedKeys.has(source.key)));
    const proposed = arbitration.status === "proposed";
    const back = Boolean(arbitration.reason);
    const key = `mapping:${invite.boardId}`;
    const busy = pending(ctx, key) || pending(ctx, `answer:${invite.boardId}`);
    const base = { "data-sx-choose": invite.boardId };
    const cards = candidates.map((candidate) => {
      const pick = draft.picks[candidate.boardId] || { on: false, sources: [], posts: false };
      const isWhole = whole(candidate);
      const sourceRows = pick.on && list(candidate.sources).length ? `<div class="ag-indent">${list(candidate.sources).map((source) => {
        const on = pick.sources.includes(source.key);
        return check({ on, disabled: proposed, label: sourceChip(source, true), attrMap: { ...base, "data-sx-choose-board": candidate.boardId, "data-sx-choose-source": source.key },
          meta: esc(sharedKeys.has(source.key) ? `also on ${invite.name}` : on ? `not on ${invite.name} yet: syncing it adds it` : "stays private to you") });
      }).join("")}</div>` : "";
      const wholeRows = pick.on && pick.sources.length ? (isWhole
        ? `<p class="ag-small ag-soft indent top4">${esc(`Whole board: everything on ${candidate.name} syncs.`)}</p>${candidate.posts > 0 ? `<div class="ag-indent-pad">${check({ on: pick.posts, disabled: proposed, label: esc(`Bring its ${candidate.posts} posts`), attrMap: { ...base, "data-sx-choose-board": candidate.boardId, "data-sx-choose-posts": true } })}</div>` : ""}`
        : `<p class="ag-small ag-amber indent top4">${esc(`Split: ${candidate.name} keeps its ${candidate.posts !== undefined ? `${candidate.posts} ` : ""}posts, since Relay can’t tell which were about ${invite.name}.`)}</p>`) : "";
      const mandate = pick.on && candidate.mandate && !isWhole ? `<p class="ag-small ag-muted indent top4">${esc(`Its description, “${candidate.mandate}”, becomes your private instructions on ${invite.name}. ${inviter} never sees it.`)}</p>`
        : !pick.on && candidate.mandate ? `<p class="ag-small ag-muted indent">${esc(`“${candidate.mandate}” Stays private.`)}</p>` : "";
      return `<div class="ag-choose-card${pick.on ? " on" : ""}">
        ${check({ on: pick.on, disabled: proposed, label: `<span class="ag-serif16">${esc(candidate.name)}</span>`, attrMap: { ...base, "data-sx-choose-board": candidate.boardId, "data-sx-choose-pick": true },
          meta: candidate.overlaps ? "shares a repository with it" : candidate.kind === "mandate" ? "described board" : "" })}
        ${sourceRows}${wholeRows}${mandate}
      </div>`;
    }).join("");
    const summary = !back && chosen.length ? `<div class="ag-panel">${sectionLabel(esc(`${inviter} will see`))}${chosen.map((candidate) => {
      const keeps = list(candidate.sources).filter((source) => !draft.picks[candidate.boardId].sources.includes(source.key));
      return `<p class="ag-row"><span class="ag-text">${esc(`${candidate.name} · ${keeps.length ? "split" : "whole"}`)}</span><span class="ag-muted">Syncs</span>${list(candidate.sources).filter((source) => draft.picks[candidate.boardId].sources.includes(source.key)).map((source) => sourceChip(source, true)).join("")}${keeps.length ? '<span class="ag-muted">Stays private</span>' : ""}${keeps.map((source) => sourceChip(source, true)).join("")}</p>`;
    }).join("")}</div>` : "";
    return `<div class="ag-invitation" data-sx-invite-card="${esc(invite.boardId)}">
      <p class="ag-crumb">${esc(`Joining ${invite.name} · step 1 of 2`)}</p>
      <h1 class="ag-h1">Choose what syncs</h1>
      ${back ? callout(esc(`${inviter} sent it back`), esc(`“${arbitration.reason}”`))
        : `<p class="ag-flow">${esc(`${invite.name} covers `)}${shared.map((source) => `<span class="ag-inline-chip">${sourceChip(source, true)}</span>`).join("")}. Pick which of your boards covers the same work. A board that also covers other work can be split: only what you tick syncs, the rest stays private to you.</p>`}
      ${proposed ? callout(esc(`Sent to ${inviter}`), esc(`${inviter} sees exactly what you picked and confirms it, or sends it back with a reason. Nothing syncs until then.`), { tone: "neutral" }) : ""}
      <div class="ag-choose">${cards}</div>
      ${adds.length ? `<p class="ag-flow ag-muted">Adding ${adds.map((source) => `<span class="ag-inline-chip">${sourceChip(source, true)}</span>`).join("")} ${esc(`changes what ${invite.name} covers, so ${inviter} accepts it when confirming, and anyone else on ${invite.name} is asked too.`)}</p>` : ""}
      ${field({ label: esc(`Note for ${inviter} (optional)`), value: draft.note, bind: `choose.${invite.boardId}.note` })}
      ${summary}
      ${row(`${btn("primary", esc(back || proposed ? "Propose again" : `Propose to ${inviter}`), { "data-sx-propose": invite.boardId }, busy || !chosen.length)}${btn("line", "Join without any of my boards", { "data-sx-propose": invite.boardId, "data-sx-propose-none": true }, busy)}${btn("quiet", "Decline", { "data-sx-decline": invite.boardId }, busy)}${errorText(ctx, key)}${errorText(ctx, `answer:${invite.boardId}`)}`)}
      ${declineHtml(invite, ctx)}
    </div>`;
  }

  // ---------------------------------------------------------------------------
  // The dialogs: New board (and the same picker on the first-run page), Add a
  // sub-board, Invite, Edit, the change history and Stop syncing. Each form's
  // fields write their draft back through data-sx-field ("form.key").

  const DESC_BODY = "Work that isn’t tied to one repository, like product decisions. Write a few sentences; your agents post anything that matches, from any project. With a repository or organisation ticked, it narrows what belongs instead.";

  function orgBoards(boards) {
    return boardTree(boards).map((node) => node.board).filter((board) => orgPrefixes(board).length > 0 || Boolean(board.subBoards));
  }

  function repoListHtml(form, repos, draft) {
    const picked = list(draft.picked);
    const rows = repos.map((repo) => check({ on: picked.includes(repo.key), label: chipHtml(repoAddress(repo.name || repo.key)), meta: repo.onThisComputer ? "on this computer" : "",
      attrMap: { "data-sx-toggle": `${form}.picked`, "data-sx-value": repo.key } })).join("");
    return `<div class="ag-col">${rows}${repos.length ? "" : para("No repository has checked in from this computer yet. Paste one’s address below.", "muted")}</div>
      ${draft.pasted === null || draft.pasted === undefined ? `<p class="ag-small">${textLink("+ Paste a repository’s address", { "data-sx-set": `${form}.pasted`, "data-sx-value": "" })}</p>`
        : field({ value: draft.pasted, mono: true, autofocus: true, bind: `${form}.pasted`, placeholder: "github.com/owner/repository" })}`;
  }

  function pickerPlan(overview, draft, repos) {
    const address = orgAddress(draft.orgText);
    const orgName = address.split("/").pop() || "";
    const onlyDesc = draft.desc && !draft.repo && !draft.org;
    const repoKeys = [...list(draft.picked).map(repoAddress), ...(String(draft.pasted || "").trim() ? [String(draft.pasted).trim()] : [])];
    const ready = Boolean((draft.repo && repoKeys.length > 0) || (draft.org && address) || (draft.desc && String(draft.mandate || "").trim() && (!onlyDesc || String(draft.name || "").trim())));
    const inOrg = address ? list(repos).filter((item) => repoAddress(item.key).toLowerCase().startsWith(`${address.toLowerCase()}/`)) : [];
    return { address, orgName, onlyDesc, repoKeys, ready, inOrg };
  }

  /** The New board picker's draft, ticked on a repository with the first one this computer knows picked. */
  function pickerDraft(ctx) {
    const draft = ctx?.drafts?.picker || { repo: true, org: false, desc: false, picked: [], pasted: null, orgText: "", mandate: "", name: "", place: "" };
    const repos = list(ctx?.localRepos);
    if (!draft.seeded && repos.length) { draft.seeded = true; if (!list(draft.picked).length) draft.picked = [repos[0].key]; }
    if (ctx?.drafts && !ctx.drafts.picker) ctx.drafts.picker = draft;
    return draft;
  }

  function pickerHtml(overview, ctx, inDialog) {
    const draft = pickerDraft(ctx);
    const repos = list(ctx?.localRepos);
    const { address, orgName, onlyDesc, ready, inOrg } = pickerPlan(overview, draft, repos);
    const orgs = orgBoards(overview?.boards);
    const busy = pending(ctx, "create");
    const orgFields = `${field({ value: draft.orgText, mono: true, placeholder: "sendrelays", bind: "picker.orgText", extra: { "aria-label": "Organisation" } })}
      <p class="ag-small ag-muted pull">Read as <span class="ag-mono-soft">${esc(address || "github.com/…")}</span>. A URL or any repository in it works too.</p>
      ${address && inOrg.length ? `<div class="ag-org-preview"><p class="ag-row">${inOrg.map((item) => chipHtml(shortSource({ key: item.key, name: item.name }))).join("")}<span class="ag-soft">become its sub-boards, with their posts.</span></p>
        <p class="ag-small ag-muted">${esc(`When you share ${orgName}, its sub-boards sync with it, new ones included, unless you opt one out. A board of yours that also covers work outside ${orgName} stays as it is.`)}</p></div>` : ""}`;
    const place = inDialog && !draft.org && orgs.length ? `<div class="ag-place"><span class="ag-soft">Put it</span><span class="ag-select">${esc(draft.place ? `Inside ${orgs.find((org) => org.boardId === draft.place)?.name ?? ""}` : "On its own")}<span class="ag-muted">▾</span>
        <select data-sx-field="picker.place" aria-label="Where the board goes"><option value=""${draft.place ? "" : " selected"}>On its own</option>${orgs.map((org) => `<option value="${esc(org.boardId)}"${draft.place === org.boardId ? " selected" : ""}>Inside ${esc(org.name)}</option>`).join("")}</select></span>
        <span class="ag-small ag-muted">${esc(`or inside ${listNames(orgs.map((org) => org.name)).replace(/ and /, " or ")}, as a sub-board`)}</span></div>` : "";
    return `${h2("New board")}
      ${onlyDesc ? field({ label: "Name", value: draft.name, placeholder: "For example: Product thinking", autofocus: true, bind: "picker.name" }) : ""}
      <div class="ag-options">
        ${option({ on: draft.repo, attrMap: { "data-sx-toggle": "picker.repo" }, title: "Follow a Git repository", body: "Pick one or more. Sessions in any checkout of them land here.", children: repoListHtml("picker", repos, draft) })}
        ${option({ on: draft.org, attrMap: { "data-sx-toggle": "picker.org" }, title: "Follow a whole GitHub organisation", body: "Every repository in it, including ones you clone later, each as a sub-board.", children: orgFields })}
        ${option({ on: draft.desc, attrMap: { "data-sx-toggle": "picker.desc" }, title: "Follow work that matches a description", body: esc(DESC_BODY),
          children: field({ label: onlyDesc ? "Description: what belongs here. Anyone you invite sees it" : "Description: narrows what belongs here. Anyone you invite sees it", value: draft.mandate, rows: 2, bind: "picker.mandate", placeholder: "For example: ideas and decisions about onboarding and pricing. Not code changes." }) })}
      </div>
      ${place}
      ${row(`${btn("primary", esc(draft.org && address ? `Follow ${orgName}` : "Create board"), { "data-sx-create": "picker" }, busy || !ready)}${inDialog ? btn("quiet", "Cancel", { "data-sx-modal-close": true }) : ""}${errorText(ctx, "create")}`)}`;
  }

  function subBoardDialogHtml(org, overview, ctx) {
    const draft = ctx?.drafts?.sub || { name: "", mode: "desc", picked: [], pasted: null, mandate: "", note: "", keep: false };
    if (ctx?.drafts && !ctx.drafts.sub) ctx.drafts.sub = draft;
    const prefixes = orgPrefixes(org);
    const repos = list(ctx?.localRepos).filter((item) => !prefixes.length || prefixes.some((prefix) => repoAddress(item.key).toLowerCase().startsWith(prefix)));
    const others = otherPeople(org.people).filter((person) => person.state === "active");
    const repoKeys = [...list(draft.picked).map(repoAddress), ...(String(draft.pasted || "").trim() ? [String(draft.pasted).trim()] : [])];
    const ready = String(draft.name || "").trim() && (draft.mode === "repos" ? repoKeys.length > 0 : String(draft.mandate || "").trim());
    return dialog(660, "Add a sub-board", `<p class="ag-small ag-muted">${esc(`${org.name} › new sub-board`)}</p>
      ${h2("Add a sub-board")}
      ${field({ label: "Name", value: draft.name, autofocus: true, bind: "sub.name", placeholder: "For example: Release pipeline" })}
      <div class="ag-options">
        ${option({ on: draft.mode === "repos", attrMap: { "data-sx-set": "sub.mode", "data-sx-value": "repos" }, title: `Follow some of ${possessive(org.name)} repositories`, body: esc(`Pick one or more. The rest of ${org.name} stays where it is.`), children: repoListHtml("sub", repos, draft) })}
        ${option({ on: draft.mode === "desc", attrMap: { "data-sx-set": "sub.mode", "data-sx-value": "desc" }, title: `Follow work across ${org.name} that matches a description`, body: esc(`Any session in any ${org.name} repository whose work matches posts here too. The post is written once and shows on both boards.`),
          children: `${field({ label: "Description: what belongs here. Anyone you invite sees it", value: draft.mandate, rows: 2, bind: "sub.mandate", placeholder: "For example: ideas and decisions about onboarding and pricing. Not code changes." })}${others.length ? field({ label: "Private instruction (optional): only your agents see it", value: draft.note, bind: "sub.note", placeholder: "For example: say which branch you’re on in every post" }) : ""}` })}
      </div>
      <div class="ag-col tight">
        ${others.length ? `<p class="ag-p lh ag-soft ag-inline-avs">${others.slice(0, 3).map((person) => avatar(person.name, { size: 18 })).join("")} ${esc(`It syncs with ${names(others)}, like the rest of ${org.name}. ${others.length > 1 ? "They" : firstName(others[0].name)} can opt out of it; so can you.`)}</p>
          ${check({ on: Boolean(draft.keep), label: "Keep it to myself", meta: "don’t sync this sub-board", attrMap: { "data-sx-toggle": "sub.keep" } })}` : ""}
        ${org.mandate ? `<p class="ag-small ag-muted">${esc(`Its agents also follow ${possessive(org.name)} description.`)}</p>` : ""}
      </div>
      ${row(`${btn("primary", "Add sub-board", { "data-sx-create": "sub", "data-sx-create-parent": org.boardId }, pending(ctx, "create") || !ready)}${btn("quiet", "Cancel", { "data-sx-modal-close": true })}${errorText(ctx, "create")}`)}`);
  }

  function inviteDialogHtml(board, boards, ctx) {
    const contacts = list(ctx?.contacts).map((contact) => ({ contactId: contact.contactId || contact.id, name: contact.name || contact.email || "", email: contact.email, onRelay: contact.onRelay, relayUserId: contact.relayUserId }))
      .filter((contact) => contact.contactId && contact.name);
    const onBoard = new Set(list(board.people).map((person) => String(person.name || "").toLowerCase()));
    const onBoardIds = new Set(list(board.people).map((person) => person.relayUserId).filter(Boolean));
    const choices = contacts.filter((contact) => contact.onRelay !== false && !onBoard.has(contact.name.toLowerCase()) && !(contact.relayUserId && onBoardIds.has(contact.relayUserId)));
    const subs = subBoardsOf(board, boards);
    const org = subs.length > 0 || orgPrefixes(board).length > 0;
    let draft = ctx?.drafts?.invite;
    if (!draft) {
      draft = { picked: [], email: "", scope: "all", ticked: subs.filter((sub) => sub.synced !== false).map((sub) => sub.boardId), one: subs[0]?.boardId || "" };
      if (ctx?.drafts) ctx.drafts.invite = draft;
    }
    const contactsLoaded = !(ctx?.contacts === null || ctx?.contacts === undefined);
    // One person to choose from is chosen already, once the contacts are in.
    if (!draft.seeded && contactsLoaded) {
      if (!list(draft.picked).length && choices.length === 1) draft.picked = [choices[0].contactId];
      draft.seeded = true;
    }
    const pickedNames = [...choices.filter((contact) => draft.picked.includes(contact.contactId)).map((contact) => contact.name), ...(String(draft.email || "").trim() ? [String(draft.email).trim()] : [])];
    const named = pickedNames.length ? listNames(pickedNames.map((value) => (value.includes("@") ? value : firstName(value)))) : "";
    const one = pickedNames.length === 1;
    const key = "invite";
    const loading = ctx?.contacts === null || ctx?.contacts === undefined;
    const people = `<div class="ag-contacts">${choices.map((contact) => check({ on: draft.picked.includes(contact.contactId), label: esc(contact.name), meta: contact.email ? esc(`${String(contact.email).split("@")[0]}@…`) : "",
      attrMap: { "data-sx-toggle": "invite.picked", "data-sx-value": contact.contactId, "data-sx-invite-toggle": `c:${contact.contactId}` } })).join("")}
      ${!choices.length ? `<div class="ag-contacts-email">${loading ? para("Loading your contacts…", "muted") : ""}<input class="ag-bare" data-sx-field="invite.email" value="${esc(draft.email || "")}" placeholder="Their email address" /></div>` : ""}</div>`;
    const scope = org ? `<div class="ag-col gap8">
        <div class="ag-option-plain${draft.scope === "all" ? " on" : ""}" role="radio" aria-checked="${draft.scope === "all" ? "true" : "false"}" tabindex="0" data-sx-set="invite.scope" data-sx-value="all">
          <p class="ag-strong mb4">${esc(`All of ${board.name}`)}</p><p class="ag-soft mb4">Its sub-boards sync with it, and so does every new one. Untick one to keep it to yourself.</p>
          ${draft.scope === "all" ? subs.map((sub) => check({ on: draft.ticked.includes(sub.boardId), label: esc(sub.name), meta: draft.ticked.includes(sub.boardId) ? "" : "kept to yourself", attrMap: { "data-sx-toggle": "invite.ticked", "data-sx-value": sub.boardId } })).join("") : ""}
        </div>
        ${option({ radio: true, on: draft.scope === "one", attrMap: { "data-sx-set": "invite.scope", "data-sx-value": "one" }, title: "Only one sub-board", body: esc(`Share ${subs[0]?.name ?? "one"}, say, and nothing else in ${board.name}.`),
          children: `<select class="ag-select-plain" data-sx-field="invite.one" aria-label="Which sub-board">${subs.map((sub) => `<option value="${esc(sub.boardId)}"${draft.one === sub.boardId ? " selected" : ""}>${esc(sub.name)}</option>`).join("")}</select>` })}
      </div>` : "";
    return dialog(640, `Invite to ${board.name}`, `${h2(esc(`Invite to ${board.name}`))}${people}${scope}
      ${para(esc(`${named ? possessive(named) : "Their"} agents will follow the descriptions of ${org ? `${board.name} and of each sub-board` : board.name}. Your private instructions stay yours: ${one ? `${named} never sees them` : "they never see them"}.`))}
      ${callout("Sharing is two-way and can’t be taken back", esc(`${named || "They"} will see the whole history of what syncs: posts, your sessions’ titles, branch names, folder paths, uncommitted files and notes. You see the same of ${one ? possessive(named) : "theirs"}. Leaving later stops what comes after, not what was already shared.`))}
      ${row(`${btn("primary", esc(pickedNames.length === 1 ? `Invite ${pickedNames[0]}` : pickedNames.length ? `Invite ${pickedNames.length} people` : "Invite"), { "data-sx-invite-send": board.boardId }, pending(ctx, key) || !pickedNames.length)}${btn("quiet", "Cancel", { "data-sx-modal-close": true })}${errorText(ctx, key)}`)}`);
  }

  /** What someone typed into "Add": an organisation (owner), a repository (owner/name, a URL or a git remote) or a folder path. */
  function classifySource(input) {
    const raw = String(input || "").trim();
    if (!raw) return null;
    if (/^[./~]/.test(raw) || /^[a-z]:[\\/]/i.test(raw) || raw.includes("\\")) return { kind: "folder", address: raw, key: `folder:${raw}`, label: raw };
    let rest = raw.replace(/^@/, "");
    const scp = /^([^/@]+@)?([^/:]+):(?!\/)(.+)$/.exec(rest);
    if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(rest)) rest = `${scp[2]}/${scp[3]}`;
    else rest = rest.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    let parts = rest.replace(/\.git\/?$/i, "").split("/").map((part) => part.trim()).filter(Boolean);
    let host = (parts[0] || "").replace(/^.*@/, "").replace(/:\d+$/, "").toLowerCase();
    if (host.includes(".") || host === "localhost") parts = parts.slice(1);
    else host = "github.com";
    if (host === "www.github.com") host = "github.com";
    if (!parts.length) return null;
    const owner = parts[0].toLowerCase();
    if (parts.length === 1) return { kind: "org", address: `${host}/${owner}`, key: `org:${host}/${owner}`, label: owner };
    const repo = `${owner}/${parts.slice(1).join("/").toLowerCase()}`;
    return { kind: "repo", address: `${host}/${repo}`, key: `repo:${host}/${repo}`, label: repo };
  }

  /** The Edit dialog's sources as they stand: what's typed, whether it can be added, and whether a source is left. */
  function editPlan(board, draft) {
    const sources = boardSources(board);
    const added = list(draft?.added).filter((item) => item && typeof item === "object");
    const removed = list(draft?.removed);
    const typed = classifySource(draft?.adding);
    const problem = !typed ? "" : typed.kind === "folder" ? "Folders can’t be added here: a folder joins when a session works in it."
      : sources.some((source) => source.key === typed.key) || added.some((item) => item.key === typed.key) ? `${typed.label} is already here.` : "";
    const left = sources.length - removed.length + added.length + (typed && !problem ? 1 : 0);
    return { sources, added, removed, typed, problem, emptied: board.kind !== "mandate" && left < 1 };
  }

  function editDialogHtml(board, boards, ctx) {
    const parent = parentBoard(boards, board);
    const others = otherPeople(board.people).filter((person) => person.state === "active");
    const shared = others.length > 0;
    const who = names(others);
    let draft = ctx?.drafts?.edit;
    if (!draft || draft.boardId !== board.boardId) {
      draft = { boardId: board.boardId, name: board.name || "", adding: "", added: [], removed: [], mandate: board.mandate || "" };
      if (ctx?.drafts) ctx.drafts.edit = draft;
    }
    const plan = editPlan(board, draft);
    const { sources, added, removed, typed, problem } = plan;
    const kind = isOrg(board) ? "Organisation" : parent ? `${parent.name} › sub-board` : board.kind === "mandate" ? "Board for described work" : "Repository";
    const xBtn = (label, attrMap, undo = false) => `<button type="button" class="ag-src-x${undo ? " undo" : ""}" title="${esc(label)}" aria-label="${esc(label)}"${attrs(attrMap)}>${undo ? "↺" : "×"}</button>`;
    const have = (source) => {
      const off = removed.includes(source.key);
      return `<span class="ag-src${off ? " off" : ""}">${off ? '<span class="ag-red">−</span>' : ""}<span class="ag-src-chip">${sourceChip(source)}</span>${xBtn(off ? `Keep ${shortSource(source)}` : `Remove ${shortSource(source)}`, { "data-sx-edit-remove": source.key }, off)}</span>`;
    };
    const fresh = (item) => `<span class="ag-src"><span class="ag-green">+</span>${chipHtml(item.label, item.kind)}${xBtn(`Don’t add ${item.label}`, { "data-sx-edit-unadd": item.key })}</span>`;
    const gitRow = (label, list1, list2, none) => `<div class="ag-git-row"><span class="ag-git-label">${esc(label)}</span><span class="ag-git-items">${list1.map(have).join("")}${list2.map(fresh).join("")}${list1.length || list2.length ? "" : `<span class="ag-small ag-faint">${esc(none)}</span>`}</span></div>`;
    const folders = sources.filter((source) => source.kind === "folder");
    const hint = problem ? `<p class="ag-small ag-red">${esc(problem)}</p>`
      : typed?.kind === "org" ? `<p class="ag-small ag-muted">Organisation <span class="ag-mono ag-soft">${esc(typed.address)}</span>: every repository under it lands on this board.</p>`
      : typed?.kind === "repo" ? `<p class="ag-small ag-muted">Repository <span class="ag-mono ag-soft">${esc(typed.address)}</span>.</p>`
      : '<p class="ag-small ag-muted">An organisation (owner) or one repository (owner/name), as a name, URL or git remote.</p>';
    const addLabel = typed?.kind === "org" && !problem ? "Add organisation" : typed?.kind === "repo" && !problem ? "Add repository" : "Add";
    const removedNames = sources.filter((source) => removed.includes(source.key)).map(shortSource);
    return dialog(700, `Edit ${board.name}`, `<div class="ag-row baseline gap12">${h2(esc(`Edit ${board.name}`))}<span class="ag-small ag-muted">${esc(`${kind}${shared ? ` · synced with ${who}` : ""}`)}</span></div>
      ${field({ label: esc(shared ? `Your name for it · only you see it, and ${who} names it whatever they like` : "Name"), value: draft.name, bind: "edit.name" })}
      <div class="ag-col gap10">${sectionLabel("Git")}
        ${gitRow("Organisations", sources.filter((source) => source.kind === "org"), added.filter((item) => item.kind === "org"), "None: add one and every repository under it lands here")}
        ${gitRow("Repositories", sources.filter((source) => source.kind === "repo"), added.filter((item) => item.kind === "repo"), board.kind === "mandate" && !sources.length ? "None: any project that matches the description" : "None")}
        ${folders.length ? gitRow("Folders", folders, [], "") : ""}
        <div class="ag-row nowrap"><input class="ag-field mono pick tight" data-sx-field="edit.adding" data-sx-enter="edit-add" value="${esc(draft.adding || "")}" placeholder="github.com/owner  or  github.com/owner/repository" />${btn("line", addLabel, { "data-sx-edit-add": true }, !typed || Boolean(problem))}</div>
        ${hint}
        ${removedNames.length ? `<p class="ag-small ag-soft"><span class="ag-red">−</span> ${esc(`${listNames(removedNames)}: ${shared ? "removed if the change passes" : "removed when you save"}. Sessions working there find a board of their own again.`)}</p>` : ""}
        ${plan.emptied ? '<p class="ag-small ag-red">Keep at least one organisation or repository, or add another first.</p>' : ""}</div>
      <div class="ag-col gap6">${sectionLabel(esc(`Description${shared ? ` · ${who} ${others.length > 1 ? "see" : "sees"} it` : ""}`))}
        ${parent?.mandate ? `<p class="ag-textline"><span class="ag-textline-from">${esc(parent.name)}</span><span class="ag-textline-text">${esc(parent.mandate)}</span></p><p class="ag-tiny ag-faint pullup">${esc(`From ${parent.name}: change it there.`)}</p>` : ""}
        ${field({ value: draft.mandate, rows: 2, bind: "edit.mandate", placeholder: "What belongs on this board" })}</div>
      ${shared ? callout(esc(`${who} ${others.length > 1 ? "vote" : "votes"} on the source and the description`), esc(`They apply once more than half of ${possessive(board.name)} people agree${others.length === 1 ? ": with two of you, that’s both" : ""}. Until then the current ones stay.`), { tone: "neutral" }) : ""}
      <div class="ag-row ag-foot">${btn("primary", shared ? "Save and propose" : "Save", { "data-sx-edit-save": board.boardId }, pending(ctx, "edit") || plan.emptied)}${btn("quiet", "Cancel", { "data-sx-modal-close": true })}${errorText(ctx, "edit")}<span class="ag-fill"></span>${shared && board.inactive !== "left" ? btn("danger", esc(parent ? `Stop syncing ${board.name}` : `Leave ${board.name}`), { "data-sx-modal": "leave" }) : btn("danger", esc(`Remove ${board.name}`), { "data-sx-modal": "remove" })}</div>`);
  }

  function historyDate(at) {
    const date = new Date(at);
    if (date.toDateString() === new Date().toDateString()) return `Today ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
    return date.toLocaleDateString("en-GB", { month: "short", day: "numeric" }).replace(/^(\d+) (\w+)$/, "$2 $1");
  }

  function historySummary(change) {
    const who = change.yours ? "You" : firstName(change.proposedBy);
    const adds = list(change.addSources).map(shortSource);
    const removes = list(change.removeSources).map(shortSource);
    if (adds.length && removes.length) return `${who} proposed adding ${listNames(adds)} and removing ${listNames(removes)}`;
    if (adds.length) return `${who} proposed adding ${listNames(adds)}`;
    if (removes.length) return `${who} proposed removing ${listNames(removes)}`;
    if (change.description) return `${who} proposed a new description`;
    return `${who} proposed a change`;
  }

  function historyDialogHtml(board, boards, ctx) {
    const parent = parentBoard(boards, board);
    const history = ctx?.history?.boardId === board.boardId ? ctx.history : null;
    const changes = list(history?.changes);
    const entry = (when, status, tone, who, lines, votes = "") => `<div class="ag-hist"><div class="ag-hist-when"><span class="ag-soft">${esc(when)}</span><span class="ag-hist-status ${tone}">${esc(status)}</span></div>
      <div class="ag-hist-main"><p class="ag-text">${esc(who)}</p>${lines}${votes ? `<p class="ag-small ag-muted">${esc(votes)}</p>` : ""}</div></div>`;
    const rows = changes.map((change) => {
      if (change.joined) return entry(historyDate(change.proposedAt), "Synced", "muted", `${firstName(change.joined)} joined${change.via ? ` through ${change.via}` : ""}`, "", "Changes need a majority from here on.");
      const status = change.status === "passed" ? ["Passed", "green"] : change.status === "failed" ? ["Didn’t pass", "red"] : change.status === "withdrawn" ? ["Withdrawn", "muted"] : ["Open", "amber"];
      const votes = list(change.votes).map((vote) => `${vote.you ? "You" : firstName(vote.name)} ${vote.vote}${vote.reason ? `: “${vote.reason}”` : ""}`);
      const comments = list(change.replies).map((reply) => diffRow(reply.you ? "You" : firstName(reply.name), esc(`“${reply.text}”`))).join("");
      return entry(historyDate(change.decidedAt || change.proposedAt), status[0], status[1], historySummary(change), `${changeDiffHtml(change)}${comments}`, [...votes, `${change.yes} of ${change.people}`].join(" · "));
    }).join("");
    let created = "";
    if (history?.createdAt) {
      const passed = changes.filter((change) => change.status === "passed");
      const added = new Set(passed.flatMap((change) => list(change.addSources).map((source) => source.key)));
      // What it covered when it was made: today's sources, less the ones changes added, plus the ones they took off.
      const taken = passed.flatMap((change) => list(change.removeSources)).filter((source, index, all) => all.findIndex((other) => other.key === source.key) === index);
      const first = [...boardSources(board), ...taken.filter((source) => !boardSources(board).some((other) => other.key === source.key))].filter((source) => !added.has(source.key));
      created = entry(historyDate(history.createdAt), "Created", "muted", `${list(board.people).find((person) => person.you) ? "You" : "Someone"} created ${board.name}`, first.length ? diffRow("Covers", first.map((source) => sourceChip(source)).join("")) : "");
    }
    const state = !history || history.loading ? para("Loading…", "muted") : history.error ? `<p class="ag-red">${esc(history.error)}</p>` : "";
    return dialog(700, `${board.name}: changes`, `<div class="ag-row baseline gap12">${h2(esc(`${board.name}: changes`))}<span class="ag-small ag-muted">description and what it covers</span></div>
      <div class="ag-hist-list">${rows}${created}${state}</div>
      <p class="ag-small ag-muted">${esc(`${parent ? `${possessive(parent.name)} own description has its own history, on ${parent.name}. ` : ""}Names and private instructions aren’t listed: each person keeps their own.`)}</p>
      ${row(btn("line", "Close", { "data-sx-modal-close": true }))}`);
  }

  function stopSyncingDialogHtml(board, boards, ctx) {
    const parent = parentBoard(boards, board);
    const others = otherPeople(board.people).filter((person) => person.state === "active");
    const who = names(others) || "the others";
    const title = parent ? `Stop syncing ${board.name}?` : `Leave ${board.name}?`;
    return dialog(560, title, `${h2(esc(title))}
      ${para(esc(`${board.name} stops syncing between you and ${who}.${parent ? ` The rest of ${parent.name} keeps syncing.` : ""} Your agents stop seeing their sessions on ${board.name}, and theirs stop seeing yours.`))}
      ${para(esc(`You ${others.length === 1 ? "both" : "all"} keep a copy of ${board.name} with everything posted so far, which can’t be taken back. Yours keeps its description, with your private instructions added to it, since nobody else is on it.`))}
      ${callout(parent ? "You can sync it again later" : "You can join it again later", esc(parent ? "Syncing it again is a new invitation, and the two copies merge the way a joining board does." : "Joining again is a new invitation, and the two copies merge the way a joining board does."), { tone: "neutral" })}
      ${row(`${btn("primary", esc(parent ? `Stop syncing ${board.name}` : `Leave ${board.name}`), { "data-sx-stop": board.boardId, "data-sx-stop-parent": parent ? parent.boardId : "" }, pending(ctx, "leave"))}${btn("quiet", "Cancel", { "data-sx-modal-close": true })}${errorText(ctx, "leave")}`)}`);
  }

  /** What removing a board does, and how it comes back. The website says the same (removalWords in apps/web/src/app/app/agents/Dialogs.tsx). */
  function removalWords(board, boards) {
    if (board.inactive === "left") {
      return { what: `${board.name} comes off your list. It stays with the people on it, and you stop seeing what was posted before you left.`, back: "You can join it again later", how: "Joining again is a new invitation." };
    }
    const subs = list(boards).filter((item) => item.parentBoardId === board.boardId).length;
    const invited = otherPeople(board.people).filter((person) => person.state === "invited");
    const what = [
      `${board.name} comes off your list. Nothing posted on it is deleted.`,
      subs ? `Its ${subs === 1 ? "sub-board stays" : `${subs} sub-boards stay`} in your list, ${subs === 1 ? "on its own" : "each on its own"}.` : "",
      invited.length ? `Your invitation to ${names(invited)} is withdrawn.` : "",
    ].filter(Boolean).join(" ");
    if (isOrg(board)) return { what, back: "You can add it again later", how: "Make a board for the same organisation and this one returns, with everything on it." };
    if (board.kind === "mandate") return { what, back: "It doesn’t come back by itself", how: "Remove it only when you’re done with it." };
    return { what, back: "It comes back if you work there again", how: `When one of your agents starts work there, the board returns with everything on it${board.inactive === "disabled" ? ", turned on" : ""}.` };
  }

  function removeDialogHtml(board, boards, ctx) {
    const words = removalWords(board, boards);
    const title = `Remove ${board.name}?`;
    return dialog(560, title, `${h2(esc(title))}
      ${para(esc(words.what))}
      ${callout(esc(words.back), esc(words.how), { tone: "neutral" })}
      ${row(`${btn("primary", esc(`Remove ${board.name}`), { "data-sx-remove": board.boardId }, pending(ctx, "remove"))}${btn("quiet", "Cancel", { "data-sx-modal-close": true })}${errorText(ctx, "remove")}`)}`);
  }

  function dialogHtml(overview, ctx) {
    const modal = ctx?.modal;
    if (!modal) return "";
    const boards = list(overview?.boards);
    const firstRun = !boards.length && !list(overview?.invites).length;
    const find = (id) => boards.find((item) => item.boardId === id);
    const detail = ctx?.detail;
    const current = find(ctx?.boardSelected);
    const board = current ? (detail?.board?.boardId === current.boardId ? { ...current, ...detail.board } : current) : null;
    if (modal === "new" && !firstRun) return dialog(660, "New board", pickerHtml(overview, ctx, true));
    if (modal.startsWith("sub:")) { const org = find(modal.slice(4)); return org ? subBoardDialogHtml(org, overview, ctx) : ""; }
    if (modal.startsWith("invite:")) {
      const target = find(modal.slice(7));
      const merged = target && board && target.boardId === board.boardId ? board : target;
      return merged ? inviteDialogHtml(merged, boards, ctx) : "";
    }
    if (board && modal === "edit") return editDialogHtml(board, boards, ctx);
    if (board && modal === "history") return historyDialogHtml(board, boards, ctx);
    if (board && modal === "leave") return stopSyncingDialogHtml(board, boards, ctx);
    if (board && modal === "remove") return removeDialogHtml(board, boards, ctx);
    return "";
  }

  // ---------------------------------------------------------------------------
  // The whole tab: the tree, the page and Working now, and a dialog over them.

  /** Which board or invitation is open: the asked-for one when it exists, else the first invitation on an empty list, else the latest board. */
  function resolveSelection(overview, asked) {
    const boards = list(overview?.boards);
    const invites = list(overview?.invites);
    if (asked && String(asked).startsWith("invite:") && invites.some((item) => `invite:${item.boardId}` === asked)) return asked;
    if (asked && boards.some((board) => board.boardId === asked)) return asked;
    if (!boards.length && invites.length) return `invite:${invites[0].boardId}`;
    return defaultBoardId(overview);
  }

  function mainHtml(overview, ctx) {
    const boards = list(overview?.boards);
    const invites = list(overview?.invites);
    const firstRun = !boards.length && !invites.length;
    if (firstRun) return `<div class="ag-first">${pickerHtml(overview, ctx, false)}</div>`;
    const selected = ctx?.selected || "";
    const invite = invites.find((item) => `invite:${item.boardId}` === selected);
    if (invite) return invite.arbitration ? chooseWhatSyncsHtml(invite, ctx) : invitationHtml(invite, boards, ctx);
    const board = boards.find((item) => item.boardId === selected);
    if (board) return boardPageHtml(board, overview, ctx);
    return para("That board is not one of yours, or it was archived.", "muted");
  }

  function agentsHtml(overview, ctx) {
    const boards = list(overview?.boards);
    const boardSelected = boards.some((board) => board.boardId === ctx?.selected) ? ctx.selected : null;
    const full = { ...ctx, boardSelected };
    return {
      tree: treeHtml(overview, full),
      chips: chipsHtml(overview, full),
      main: mainHtml(overview, full),
      rail: workingRailHtml(overview, full),
      dialog: dialogHtml(overview, full),
    };
  }

  // ---------------------------------------------------------------------------
  // The small card (approved "Small pill" canvas page, 2026-12-10, frames
  // P1–P7): what needs you, who is working, answering a question, voting,
  // picking one board and its latest few results. Everything else (new board,
  // invite, edit, descriptions, history, joining, the full feed, a session's
  // plan and files) is on the full Agents page, which ↗ opens at the same spot.

  const C_ARROW = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M6 3.5h6.5V10M12.5 3.5l-8 8"/></svg>';
  const C_CHEVRON = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg>';
  const C_CHECK = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';
  const C_FIRST = '<svg viewBox="0 0 40 40" width="36" height="36" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><rect x="6" y="8" width="28" height="24" rx="4"/><path d="M12 16h10M12 21h16M12 26h7"/><circle class="agc-first-dot" cx="29" cy="16" r="2" stroke="none"/></svg>';
  const C_STATE = {
    needs_input: ["Waiting for your answer", "amber"], working: ["Working now", "green"], idle: ["Idle", "muted"],
    dormant: ["Quiet for a while", "muted"], failed: ["Stopped with an error", "red"], ended: ["Finished", "muted"],
  };

  /** A board and the boards inside it in the tree (an organisation's repositories). */
  function boardFamily(boards, boardId) {
    const ids = new Set(boardId ? [boardId] : []);
    const node = boardTree(boards).find((item) => item.board.boardId === boardId);
    for (const child of node ? node.children : []) ids.add(child.boardId);
    return ids;
  }

  function openChangeFor(change) {
    return change && !["passed", "failed", "withdrawn"].includes(change.status) && !change.yours && !change.yourVote;
  }

  /**
   * What waits on the person, newest kinds first as on frame P1: a session's
   * question, a note between sessions that needs them, a proposal they have
   * not voted on, someone waiting for them to confirm what syncs, an invitation. One board narrows it to that board and
   * the boards inside it; invitations show only under All boards.
   */
  function compactAsks(overview, boardId, now = Date.now()) {
    const boards = list(overview?.boards);
    const scope = boardId ? boardFamily(boards, boardId) : null;
    const nameOf = (id, fallback = "") => boards.find((board) => board.boardId === id)?.name ?? fallback;
    const items = [];
    for (const session of distinctSessions(overview?.now?.needsMe, boards, boardId || "")) {
      if (scope && !scope.has(session.boardId || "")) continue;
      const where = scope ? "" : nameOf(session.boardId, session.boardName || "");
      items.push({ kind: "question", key: `q:${session.memberId}`, boardId: session.boardId || "", title: session.label,
        detail: ["Asks you a question", where, shortAgo(session.lastActivityAt, now)].filter(Boolean).join(" · "), screen: `session:${session.memberId}` });
    }
    for (const note of noteAlerts(overview, boardId || "")) {
      const words = noteAlertWords(note);
      const where = scope ? "" : nameOf(note.boardId, "");
      items.push({ kind: "note", key: `n:${note.noteId}`, boardId: note.boardId || "", title: words.title,
        detail: [words.what, where, shortAgo(note.answeredAt || note.createdAt, now)].filter(Boolean).join(" · "), screen: `note:${note.noteId}` });
    }
    for (const board of boards) {
      if (scope && !scope.has(board.boardId)) continue;
      for (const change of list(board.openChanges)) {
        if (!openChangeFor(change)) continue;
        items.push({ kind: "vote", key: `v:${change.changeId}`, boardId: board.boardId, title: `${firstName(change.proposedBy)} proposes a change to ${board.name}`,
          detail: `Your vote · ${change.yes || 0} of ${change.people || 0} agree so far`, screen: `change:${board.boardId}:${change.changeId}` });
      }
      for (const item of list(board.arbitrations)) {
        if (item.status !== "proposed") continue;
        items.push({ kind: "review", key: `r:${board.boardId}:${item.userId}`, boardId: board.boardId, title: `${firstName(item.name)} wants to join ${board.name}`,
          detail: "Confirm what syncs, on the full page", full: board.boardId });
      }
    }
    if (!scope) for (const invite of list(overview?.invites)) {
      items.push({ kind: "invite", key: `i:${invite.boardId}`, boardId: invite.boardId, title: `${firstName(invite.invitedBy)} invited you to ${invite.name}`,
        detail: `Invitation · ${shortAgo(invite.invitedAt, now)}`, screen: `invite:${invite.boardId}` });
    }
    return items;
  }

  /** Sessions working now, by board (frame P1); on one board its own come first, unlabelled (frame P5). */
  function compactWorking(overview, boardId) {
    const boards = list(overview?.boards);
    const scope = boardId ? boardFamily(boards, boardId) : null;
    const groups = new Map();
    for (const session of distinctSessions(overview?.now?.working, boards, boardId || "")) {
      if (session.state !== "working") continue;
      const id = session.boardId || "";
      if (scope && !scope.has(id)) continue;
      const key = boardId && id === boardId ? "here" : `board:${id}`;
      if (!groups.has(key)) groups.set(key, { key, label: key === "here" ? "" : boards.find((board) => board.boardId === id)?.name ?? session.boardName ?? "Another board", sessions: [] });
      groups.get(key).sessions.push(session);
    }
    const ordered = [...groups.values()].sort((a, b) => (a.key === "here" ? -1 : b.key === "here" ? 1 : 0));
    return { groups: ordered, count: ordered.reduce((total, group) => total + group.sessions.length, 0) };
  }

  /** What the board menu says beside a board (frame P4): "● 2 · 2 need you", "2 today", "just you" or "quiet". */
  function compactPickerMeta(overview, board) {
    const family = boardFamily(list(overview?.boards), board.boardId);
    const working = distinctSessions(overview?.now?.working, overview?.boards, board.boardId).filter((session) => session.state === "working" && family.has(session.boardId || "")).length;
    const asks = compactAsks(overview, board.boardId).filter((item) => item.boardId === board.boardId).length;
    if (working || asks) return { text: [working ? `● ${working}` : "", asks ? `${asks} need${asks === 1 ? "s" : ""} you` : ""].filter(Boolean).join(" · "), tone: asks ? "amber" : "green" };
    const today = postsToday(overview, board.boardId);
    if (today) return { text: `${today} today`, tone: "muted" };
    if (board.inactive) return { text: "off", tone: "muted" };
    return { text: otherPeople(board.people).some((person) => person.state === "active") ? "quiet" : "just you", tone: "muted" };
  }

  function compactSession(overview, memberId) {
    const now = overview?.now || {};
    return [...list(now.needsMe), ...list(now.working), ...list(now.done)].find((session) => session.memberId === memberId) || null;
  }

  function cAttrs(map) { return attrs(map); }
  function cFull(label, target, extra = {}, cls = "agc-full") {
    return `<button type="button" class="${cls}"${cAttrs({ "data-sx-cfull": target, ...extra })}><span class="agc-full-label">${label}</span>${C_ARROW}</button>`;
  }
  function cHead(text, tone = "") { return `<h2 class="agc-head${tone ? ` ${tone}` : ""}">${text}</h2>`; }

  function compactAskHtml(item) {
    const act = item.full ? { "data-sx-cfull": item.full } : { "data-sx-cscreen": item.screen };
    return `<button type="button" class="agc-ask${item.kind === "note" ? " note" : ""}"${cAttrs(act)}><span class="agc-ask-top"><span class="agc-dot amber" aria-hidden="true"></span><span class="agc-ask-title">${esc(item.title)}</span></span><span class="agc-ask-detail">${esc(item.detail)}</span></button>`;
  }

  function compactWorkingRowHtml(session, now) {
    const who = firstName(session.person);
    return `<button type="button" class="agc-row" data-sx-cscreen="session:${esc(session.memberId)}"><span class="agc-dot green" aria-hidden="true"></span><span class="agc-row-title">${esc(session.label)}</span><span class="agc-row-meta${session.person ? " person" : ""}">${esc(who)} · ${esc(shortAgo(session.lastActivityAt, now))}</span></button>`;
  }

  function compactMenuHtml(overview, ctx) {
    const selected = ctx?.compact?.board || null;
    const item = (label, { board = "", child = false, serif = false, meta = null, on = false } = {}) =>
      `<button type="button" role="menuitem" class="agc-menu-item${child ? " child" : ""}${on ? " on" : ""}" data-sx-cboard="${esc(board)}"><span class="agc-menu-name${serif ? " serif" : ""}">${esc(label)}</span>${meta ? `<span class="agc-menu-meta ${meta.tone}">${esc(meta.text)}</span>` : ""}${on ? `<span class="agc-menu-check">${C_CHECK}</span>` : ""}</button>`;
    const rows = [item("All boards", { on: !selected })];
    for (const node of boardTree(list(overview?.boards))) {
      rows.push(item(node.board.name, { board: node.board.boardId, serif: true, meta: compactPickerMeta(overview, node.board), on: selected === node.board.boardId }));
      for (const child of node.children) rows.push(item(child.name, { board: child.boardId, child: true, meta: compactPickerMeta(overview, child), on: selected === child.boardId }));
    }
    return `<div class="agc-menu" role="menu" aria-label="Boards">${rows.join("")}<span class="agc-menu-rule" aria-hidden="true"></span>${cFull("New board, invite, edit: full page", selected || "", { role: "menuitem" }, "agc-menu-full")}</div>`;
  }

  function compactHomeHtml(overview, ctx) {
    const now = ctx?.now || Date.now();
    const compact = ctx?.compact || {};
    const boards = list(overview?.boards);
    const boardId = boards.some((board) => board.boardId === compact.board) ? compact.board : null;
    const board = boardId ? boards.find((item) => item.boardId === boardId) : null;
    const parent = boardId ? parentBoard(boards, boardId) : null;
    const asks = compactAsks(overview, boardId, now);
    const { groups, count: sessionCount } = compactWorking(overview, boardId);
    // Auto-execute (docs/AUTO_EXECUTE.md, frames 1d, 3a, 5d): its runs join
    // Needs you and Working now, and its section follows them. The pill builds
    // them (auto-execute-view.cjs); only the developer pill passes any.
    const ae = ctx?.autoExecute || null;
    const aeAsks = list(ae?.asks);
    const aeWorking = list(ae?.working);
    const count = sessionCount + aeWorking.length;
    const finished = list(overview?.now?.done).filter((session) => now - timeOf(session.endedAt || session.lastActivityAt) <= FINISHED_WINDOW_MS);
    const label = `<span class="agc-filter-name">${board ? `${parent ? `<span class="agc-filter-parent">${esc(parent.name)} › </span>` : ""}${esc(board.name)}` : "All boards"}</span>`;
    const about = board && ctx?.custom ? `<button type="button" class="agc-about-row" data-sx-cscreen="about:${esc(boardId)}">${ctx.autoExecute?.boardOn ? ctxBolt : ""}<span>Description and custom instructions</span><span aria-hidden="true">›</span></button>` : "";
    let body = `<div class="agc-filter"><button type="button" class="agc-filter-btn${board ? " on" : ""}" data-sx-cpick aria-haspopup="menu" aria-expanded="${compact.picker ? "true" : "false"}">${label}${C_CHEVRON}</button><span class="agc-grow"></span><span class="agc-filter-count">${count} working</span></div>`;
    const askCount = asks.length + aeAsks.length;
    if (askCount) body += `${cHead(`Needs you · ${askCount}`, "amber")}<div class="agc-asks">${aeAsks.map((item) => item.html).join("")}${asks.map(compactAskHtml).join("")}</div>`;
    body += about;
    body += cHead(`Working now · ${count}`, askCount || about ? "gap" : "");
    if (!count) body += `<p class="agc-quiet">No session is working right now.</p>`;
    for (const group of groups) body += `${group.label ? `<p class="agc-group">${esc(group.label)}</p>` : ""}${group.sessions.map((session) => compactWorkingRowHtml(session, now)).join("")}`;
    body += aeWorking.map((item) => item.html).join("");
    if (!board && ctx?.custom) body += ctx.custom.allLineHtml?.() || "";
    if (board) {
      const posts = compact.posts && compact.postsFor === boardId ? feedPosts(compact.posts, "results").slice(0, 3) : [];
      if (posts.length) {
        body += `${cHead("Latest", "gap")}${posts.map((post, index) => {
          const kind = postKind(post);
          return `<button type="button" class="agc-post${index === posts.length - 1 ? " last" : ""}" data-sx-cfull="${esc(boardId)}" data-sx-cfull-post="${esc(post.postId)}"><span class="agc-post-meta ${kind.tone}">${esc(`${kind.label} · ${firstName(post.person)} · ${postAge(post.createdAt, now)}`)}</span><span class="agc-post-title">${esc(post.title)}</span></button>`;
        }).join("")}`;
      }
    } else if (compact.finished && finished.length) {
      body += `${cHead("Finished this hour", "gap")}${finished.map((session) => `<button type="button" class="agc-row done" data-sx-cscreen="session:${esc(session.memberId)}"><span class="agc-dot done" aria-hidden="true"></span><span class="agc-row-title">${esc(session.label)}</span><span class="agc-row-meta">${esc(`${firstName(session.person)} · ${shortAgo(session.endedAt || session.lastActivityAt, now)}`)}</span></button>`).join("")}`;
    }
    let foot;
    if (board) {
      const people = list(board.people).filter((person) => person.state === "active");
      const others = otherPeople(people);
      const synced = others.length ? `Synced with ${listNames(others.map((person) => firstName(person.name)))}` : "Just you";
      foot = `<span class="agc-foot-text">${others.length ? `<span class="agc-avs">${people.slice(0, 3).map((person, index) => `<span class="agc-av av${avatarIndex(person.name)}${index ? " overlap" : ""}">${esc(initials(person.name))}</span>`).join("")}</span>` : ""}${esc(synced)}</span><span class="agc-grow"></span>${cFull(`Open ${esc(board.name)}`, boardId)}`;
    } else {
      foot = `<span class="agc-foot-text">Finished this hour: ${finished.length}${finished.length ? ` · <button type="button" class="agc-link" data-sx-cfinished>${compact.finished ? "Hide" : "Show"}</button>` : ""}</span><span class="agc-grow"></span>${cFull("Full page", "")}`;
    }
    return { body, foot, menu: compact.picker ? compactMenuHtml(overview, ctx) : "" };
  }

  function compactBackHtml(right = "") {
    return `<div class="agc-back"><button type="button" class="agc-back-btn" data-sx-cback>‹ Agents</button><span class="agc-grow"></span>${right}</div>`;
  }

  /** A board on the small card: its description and your custom instructions (frame 14). */
  function compactAboutHtml(overview, ctx, boardId) {
    const boards = list(overview?.boards);
    const board = boards.find((item) => item.boardId === boardId);
    if (!board) return `${compactBackHtml()}<div class="agc-page"><p class="agc-text muted">This board is no longer yours.</p></div>`;
    const people = list(board.people).filter((person) => person.state === "active").sort((a, b) => Number(b.you === true) - Number(a.you === true));
    const others = otherPeople(people);
    const who = others.length ? `<p class="agc-about-who"><span>${people.slice(0, 4).map((person, index) => `<span class="cu-av av${avatarIndex(person.name)}${index ? " overlap" : ""}">${esc(initials(person.name))}</span>`).join("")}</span>${esc(`Synced with ${listNames(others.map((person) => firstName(person.name)))}`)}</p>` : "";
    return `<div class="agc-about"><div><button type="button" class="cu-crumb" data-sx-cback>‹ Agents</button><h1>${esc(board.name)}</h1>${who}</div>${descriptionsHtml(board, parentBoard(boards, board), ctx, { wide: false })}</div>`;
  }

  function compactSessionHtml(overview, ctx, memberId) {
    const now = ctx?.now || Date.now();
    const session = compactSession(overview, memberId);
    if (!session) {
      const sent = ctx?.sent?.[memberId];
      return `${compactBackHtml()}<div class="agc-page"><p class="agc-text muted">${esc(sent ? `Sent: “${sent}”. The session has your answer.` : "This session is no longer on your boards.")}</p></div>`;
    }
    const boards = list(overview?.boards);
    const boardName = boards.find((board) => board.boardId === session.boardId)?.name || session.boardName || "";
    // A question posted to the board stands after the session's turn ends, so it is answered whatever the state.
    const asking = Boolean(session.pendingQuestion) && !session.person;
    const [stateText, tone] = C_STATE[asking ? "needs_input" : session.state] || [String(session.state || ""), "muted"];
    const files = Number(session.dirtyCount ?? list(session.dirtyFiles).length) || 0;
    const meta = [firstName(session.person), session.branch, boardName, files ? `${files} file${files === 1 ? "" : "s"} changed` : ""].filter(Boolean).join(" · ");
    const key = `member:${session.memberId}`;
    const busy = pending(ctx, key);
    let page = `<p class="agc-kicker ${tone}">● ${esc(stateText)} · ${esc(postAge(session.lastActivityAt, now))}</p><h1 class="agc-title">${esc(session.label)}</h1><p class="agc-mono">${esc(meta)}</p>`;
    if (asking) {
      const text = ctx?.answer?.memberId === session.memberId ? ctx.answer.text ?? "" : "";
      const options = list(session.pendingAnswers).map((choice, index) => `<button type="button" class="agc-btn ${index === 0 ? "primary" : "amber"}" data-sx-answer-option="${esc(choice)}" data-sx-answer-member="${esc(session.memberId)}"${busy ? " disabled" : ""}>${esc(choice)}</button>`).join("");
      page += `<div class="agc-ask-box"><p class="agc-ask-head">It asks you</p><p class="agc-ask-q">${esc(`“${session.pendingQuestion}”`)}</p>
        <textarea class="agc-answer" rows="1" aria-label="Your answer" data-sx-field="answer.${esc(session.memberId)}" placeholder="Write an answer, or pick one below…">${esc(text)}</textarea>
        <div class="agc-actions">${options}<span class="agc-grow"></span><button type="button" class="agc-btn quiet" data-sx-answer-send="${esc(session.memberId)}"${busy ? " disabled" : ""}>Send</button></div>${errorText(ctx, key)}</div>`;
    } else if (session.overviewLine) {
      page += `<p class="agc-text">${esc(session.overviewLine)}</p>`;
    }
    // Waiting on something only its own window can take (a permission, a choice), or just easier there.
    const native = session.person ? null : openNativeAttrs(session.native);
    if (native) page += `${asking ? "" : `<p class="agc-text muted">${session.state === "needs_input" ? "It is waiting for you in its own window." : "Carry on with it in its own window."}</p>`}<div class="agc-actions top"><button type="button" class="agc-btn ${asking ? "line" : "primary roomy"}"${cAttrs(native)}>${openNativeLabel(session.native)}</button></div>${errorText(ctx, "open-native")}`;
    const overlap = list(session.overlaps)[0];
    if (overlap) {
      const file = list(overlap.editingNow)[0] || list(overlap.claimedPaths)[0] || "";
      page += `<p class="agc-overlap">Overlaps ${esc(overlap.person ? `${firstName(overlap.person)}’s` : "your")} “${esc(overlap.label || "session")}”${file ? ` in <span class="agc-mono-inline">${esc(String(file).split("/").pop())}</span>` : ""}</p>`;
    }
    return `${compactBackHtml(cFull("Full details", session.boardId || "", { "data-sx-cfull-session": session.memberId }))}<div class="agc-page">${page}</div>`;
  }

  /** A note that needs the person: what was asked, what the session answered, and their answer to it. */
  function compactNoteHtml(overview, ctx, noteId) {
    const now = ctx?.now || Date.now();
    const note = list(overview?.now?.alerts).find((item) => item.noteId === noteId);
    const sent = ctx?.sent?.[`note:${noteId}`];
    if (!note) return `${compactBackHtml()}<div class="agc-page"><p class="agc-text muted">${esc(sent ? `Sent to “${sent.to}”: “${sent.text}”` : "This no longer needs you.")}</p></div>`;
    const words = noteAlertWords(note);
    const boardName = list(overview?.boards).find((board) => board.boardId === note.boardId)?.name || "";
    const key = `note:${note.noteId}`;
    const to = noteAnswerTo(note);
    const native = openNativeAttrs(to.native);
    const busy = pending(ctx, key);
    const draft = ctx?.answer?.memberId === key ? ctx.answer.text || "" : "";
    const asked = noteHumanLine(note, 400).text;
    const parts = [];
    if (asked) parts.push(`<span class="agc-label">${esc(`${note.from || "Another session"} asked`)}</span><span class="agc-box-text">${esc(`“${asked}”`)}</span>`);
    parts.push(`<span class="agc-label">${esc(words.said)}</span>${note.responseText ? `<span class="agc-box-text">${esc(`“${clipText(note.responseText, 700)}”`)}</span>` : ""}`);
    return `${compactBackHtml(cFull("Open session", note.boardId || "", { "data-sx-cfull-session": note.toMemberId || "" }))}<div class="agc-page">
      <p class="agc-kicker amber">${esc(["Needs you", boardName, postAge(note.answeredAt || note.createdAt, now)].filter(Boolean).join(" · "))}</p>
      <h1 class="agc-title">${esc(words.title)}</h1>
      <div class="agc-box">${parts.join("")}</div>
      <div class="agc-ask-box"><p class="agc-ask-head">${esc(`Your answer to “${to.label}”`)}</p>
        <textarea class="agc-answer" rows="2" aria-label="Your answer" data-sx-field="answer.${esc(key)}" placeholder="Write what you decided…">${esc(draft)}</textarea>
        <div class="agc-actions"><button type="button" class="agc-btn primary roomy" data-sx-note-answer="${esc(note.noteId)}"${busy || !draft.trim() ? " disabled" : ""}>Send</button>${native ? `<button type="button" class="agc-btn amber"${cAttrs(native)}>${openNativeLabel(to.native)}</button>` : ""}<span class="agc-grow"></span><button type="button" class="agc-btn quiet" data-sx-note-dismiss="${esc(note.noteId)}"${busy ? " disabled" : ""}>Dismiss</button></div>${errorText(ctx, key)}${errorText(ctx, "open-native")}</div></div>`;
  }

  function compactChangeHtml(overview, ctx, boardId, changeId) {
    const now = ctx?.now || Date.now();
    const board = list(overview?.boards).find((item) => item.boardId === boardId);
    const change = list(board?.openChanges).find((item) => item.changeId === changeId);
    if (!board || !change) return `${compactBackHtml()}<div class="agc-page"><p class="agc-text muted">This proposal has been decided or withdrawn.</p></div>`;
    const key = `change:${change.changeId}`;
    const busy = pending(ctx, key);
    const parts = [];
    const add = list(change.addSources), remove = list(change.removeSources);
    if (add.length || remove.length) parts.push(`<span class="agc-label">Covers</span>${add.map((source) => `<span class="agc-src add">+ ${esc(String(source.key || "").replace(/^(repo|org|folder):/, "") || source.name)}</span>`).join("")}${remove.map((source) => `<span class="agc-src remove">− ${esc(String(source.key || "").replace(/^(repo|org|folder):/, "") || source.name)}</span>`).join("")}`);
    if (change.description) parts.push(`<span class="agc-label">Description</span><span class="agc-box-text">${textDiffInline(change.description.from || "", change.description.to || "")}</span>`);
    if (change.reason) parts.push(`<span class="agc-label">Why</span><span class="agc-box-text">${esc(`“${change.reason}”`)}</span>`);
    const votes = list(change.votes).filter((vote) => !vote.you);
    const you = change.yourVote ? `You, ${change.yourVote}` : "You, not yet";
    const youName = ctx?.youName || "You";
    return `${compactBackHtml()}<div class="agc-page">
      <p class="agc-kicker amber">${esc(`Proposal · ${board.name} · ${postAge(change.proposedAt, now)}`)}</p>
      <h1 class="agc-title">${esc(`${firstName(change.proposedBy)} proposes a change to ${board.name}`)}</h1>
      <p class="agc-text muted">${esc(`It applies once more than half of ${board.name}’s people agree. Until then, agents follow the current description.`)}</p>
      <div class="agc-box">${parts.join("")}</div>
      <p class="agc-votes">${votes.map((vote) => `<span class="agc-av av${avatarIndex(vote.name)}">${esc(initials(vote.name))}</span><span class="agc-vote-on">${esc(`${firstName(vote.name)}, ${vote.vote === "yes" ? "yes" : "no"}`)}</span>`).join("")}<span class="agc-av av${avatarIndex(youName)} gap">${esc(initials(youName))}</span><span>${esc(you)}</span><span class="agc-grow"></span><span>${esc(`${change.yes || 0} of ${change.people || 0}`)}</span></p>
      <div class="agc-actions top"><button type="button" class="agc-btn primary roomy" data-sx-cvote="yes" data-sx-cvote-board="${esc(board.boardId)}" data-sx-cvote-change="${esc(change.changeId)}"${busy ? " disabled" : ""}>Agree</button><button type="button" class="agc-btn line" data-sx-cvote="no" data-sx-cvote-board="${esc(board.boardId)}" data-sx-cvote-change="${esc(change.changeId)}"${busy ? " disabled" : ""}>Disagree</button><span class="agc-grow"></span>${cFull(`Reply to ${esc(firstName(change.proposedBy))}`, board.boardId)}</div>
      ${errorText(ctx, key)}</div>`;
  }

  /** The old and new description: the words they share, the old ending struck, the new one added. */
  function textDiffInline(from, to) {
    const a = String(from).split(/(\s+)/), b = String(to).split(/(\s+)/);
    let index = 0;
    while (index < a.length && index < b.length && a[index] === b[index]) index += 1;
    const same = a.slice(0, index).join(""), removed = a.slice(index).join("").trim(), added = b.slice(index).join("").trim();
    return `${esc(same)}${removed ? `<del>${esc(removed)}</del>` : ""}${removed && added ? " " : ""}${added ? `<ins>${esc(added)}</ins>` : ""}`;
  }

  function compactInviteHtml(overview, ctx, boardId) {
    const now = ctx?.now || Date.now();
    const invite = list(overview?.invites).find((item) => item.boardId === boardId);
    if (!invite) return `${compactBackHtml()}<div class="agc-page"><p class="agc-text muted">This invitation has been answered.</p></div>`;
    const inviter = firstName(invite.invitedBy);
    const subs = list(invite.subBoards);
    const syncing = subs.filter((sub) => sub.syncs).map((sub) => sub.name);
    const kept = subs.filter((sub) => sub.keptByInviter).map((sub) => sub.name);
    const onIt = otherPeople(invite.people).filter((person) => person.state === "active");
    const sinceDate = invite.since ? new Date(invite.since) : null;
    const since = sinceDate && !Number.isNaN(sinceDate.getTime()) ? `${sinceDate.toLocaleDateString("en-US", { month: "short" })} ${sinceDate.getDate()}` : "";
    const choice = Boolean(invite.needsChoice) || list(invite.mergesWith).length > 0;
    const key = `answer:${invite.boardId}`;
    const armed = ctx?.armed === `decline:${invite.boardId}`;
    const actions = armed
      ? `<p class="agc-text">${esc(`Decline the invitation to ${invite.name}? Nothing of yours is shared.`)}</p><div class="agc-actions"><button type="button" class="agc-btn primary" data-sx-answer="decline" data-sx-answer-board="${esc(invite.boardId)}"${pending(ctx, key) ? " disabled" : ""}>Decline</button><button type="button" class="agc-btn quiet" data-sx-armed-cancel>Cancel</button></div>`
      : `<div class="agc-actions top">${cFull("Review and join", `invite:${invite.boardId}`, {}, "agc-btn primary mid")}<button type="button" class="agc-btn line mid" data-sx-decline="${esc(invite.boardId)}">Decline</button></div>`;
    return `${compactBackHtml()}<div class="agc-page">
      <p class="agc-kicker amber">${esc(`Invitation · ${postAge(invite.invitedAt, now)}`)}</p>
      <h1 class="agc-title">${esc(`${inviter} invited you to ${invite.name}`)}</h1>
      <p class="agc-text soft">${esc(`${syncing.length ? `${listNames(syncing)} would sync with you.` : `${invite.name} would sync with you.`}${kept.length ? ` ${inviter} keeps ${listNames(kept)} to themselves.` : ""}`)}</p>
      ${onIt.length ? `<p class="agc-onit">${onIt.slice(0, 3).map((person) => `<span class="agc-av av${avatarIndex(person.name)}">${esc(initials(person.name))}</span>`).join("")}${esc(`On it: ${listNames(onIt.map((person) => firstName(person.name)))}${invite.postCount !== undefined ? ` · ${invite.postCount} posts${since ? ` since ${since}` : ""}` : ""}`)}</p>` : ""}
      <div class="agc-box"><p class="agc-box-head">Joining shares everything, both ways</p><p class="agc-box-text">Posts, uncommitted files, folder paths, branch names and notes between sessions. Nothing shared can be taken back.</p></div>
      <p class="agc-text muted">${esc(choice ? "You have a board that covers the same work, so joining needs a choice. The full page walks you through it." : "You choose what syncs on the full page before anything is shared.")}</p>
      ${actions}${errorText(ctx, key)}</div>`;
  }

  function compactFirstHtml() {
    return `<div class="agc-first"><span class="agc-first-icon">${C_FIRST}</span><h1 class="agc-title">See what your AI sessions are doing</h1>
      <p class="agc-text muted">A board collects what your Claude Code and Codex sessions plan, decide and finish in a repository. Once you have one, their questions show up here for you to answer.</p>
      <div class="agc-actions top">${cFull("Set up a board", "", {}, "agc-btn primary first")}</div><p class="agc-first-note">Opens the full page.</p></div>`;
  }

  /** The small card's Agents tab: { body, foot, menu } for the screen it is on. */
  function compactHtml(overview, ctx) {
    const boards = list(overview?.boards);
    const screen = String(ctx?.compact?.screen || "");
    // Auto-execute’s own pages need no board.
    if (screen.startsWith("ae:") && ctx?.autoExecute?.screenHtml) return { body: ctx.autoExecute.screenHtml, foot: "", menu: "" };
    if (!boards.length && !list(overview?.invites).length) return { body: compactFirstHtml(), foot: "", menu: "" };
    if (screen.startsWith("session:")) return { body: compactSessionHtml(overview, ctx, screen.slice(8)), foot: "", menu: "" };
    if (screen.startsWith("change:")) { const [, boardId, changeId] = screen.split(":"); return { body: compactChangeHtml(overview, ctx, boardId, changeId), foot: "", menu: "" }; }
    if (screen.startsWith("invite:")) return { body: compactInviteHtml(overview, ctx, screen.slice(7)), foot: "", menu: "" };
    if (screen.startsWith("about:")) return { body: compactAboutHtml(overview, ctx, screen.slice(6)), foot: "", menu: "" };
    if (screen.startsWith("note:")) return { body: compactNoteHtml(overview, ctx, screen.slice(5)), foot: "", menu: "" };
    return compactHomeHtml(overview, ctx);
  }

  /** When the overview was fetched and the refresh button: shown in the window's top row beside the logo. */
  function freshHtml(ctx) {
    const updated = `Updated ${ctx?.fetchedAt ? clockTime(new Date(ctx.fetchedAt).toISOString()) : "…"}`;
    return `<span class="sx-fresh-time">${esc(updated)}</span>
      <button type="button" class="sx-btn quiet" data-sx-refresh title="${esc(updated)}">Refresh now</button>${ctx?.staleError ? `<span class="sx-error">Last refresh failed: ${esc(ctx.staleError)}</span>` : ""}`;
  }

  function messageHtml(text, { retry = false, tone = "" } = {}) {
    return `<div class="ag-message${tone ? ` ${tone}` : ""}"><p>${esc(text)}</p>${retry ? btn("line", "Try again", { "data-sx-refresh": true }) : ""}</div>`;
  }

  return {
    UNBOARDED, esc,
    providerLabel, stateLabel, stateTone, reasonLabel, saidVerb, receiptLadder, receiptReached, clipText, noteHumanLine,
    authorityLabel, responseLabel, alertReason, noteAlertWords, noteAlerts, noteAnswerTo, hasHiddenDirective, endeavourLabel, intentStateLabel, closeReasonLabel,
    proofLinks, overviewCounts, relativeTime, clockTime, dirtySummary,
    defaultBoardId, isSignificant, isPlanPost, boardSources, orgPrefixes, boardTree, parentBoard, initials, needsYourVote, otherPeople,
    workingNow, feedPosts, feedCards, filterCards, threadState, dayLabel, feedDays, FEED_FILTERS, WHO_FILTERS, orgAddress, classifySource, editPlan, shortSource, textDiff, postKind,
    treeLit, pickerPlan, pickerDraft, chooseDraftFor, choosePlan, subBoardsOf, resolveSelection,
    proposalHtml, changeDiffHtml, openPostOf, postPanelHtml,
    treeHtml, chipsHtml, workingRailHtml, boardPageHtml, sessionPageHtml, invitationHtml, chooseWhatSyncsHtml, reviewHtml, dialogHtml, mainHtml, agentsHtml,
    freshHtml, messageHtml,
    compactHtml, compactAsks, compactWorking, compactPickerMeta, distinctSessions,
  };
});
