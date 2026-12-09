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

  // ---------------------------------------------------------------------------
  // Small pieces

  function chip(text, tone = "neutral", extra = "") {
    return `<span class="sx-chip ${tone}"${extra}>${text}</span>`;
  }
  function dot(state) {
    return `<span class="sx-dot s-${esc(STATE_LABEL[state] ? state : "other")}" aria-hidden="true"></span>`;
  }
  function stateBadge(state) {
    return chip(`${dot(state)}${esc(stateLabel(state))}`, stateTone(state));
  }
  function providerBadge(provider, placement) {
    const kind = provider === "claude" || provider === "codex" ? provider : "agent";
    return `<span class="sx-provider"><span class="sx-sq ${kind}" aria-hidden="true"></span>${esc(providerLabel(provider))}<span class="sx-sep">·</span>${placement === "cloud" ? "cloud" : "local"}</span>`;
  }
  // `total` counts items the API trimmed off, so "+N more" stays true.
  function monoList(items, max = 8, total) {
    const all = list(items).map(String);
    if (!all.length) return "";
    const shown = all.slice(0, max).map((item) => `<code>${esc(item)}</code>`).join("");
    const hidden = Math.max(Number.isInteger(total) ? total : all.length, all.length) - Math.min(all.length, max);
    const more = hidden > 0 ? `<span class="sx-more">+${hidden} more</span>` : "";
    return `<span class="sx-mono-list">${shown}${more}</span>`;
  }
  function labelled(label, items, max) {
    const inner = monoList(items, max);
    return inner ? `<div class="sx-labelled"><span class="sx-label">${esc(label)}</span>${inner}</div>` : "";
  }
  function details(ctx, key, summary, body, extraClass = "") {
    const open = ctx?.openDetails?.has?.(key) ? " open" : "";
    return `<details class="sx-details ${extraClass}" data-sx-details="${esc(key)}"${open}><summary>${esc(summary)}</summary>${body}</details>`;
  }
  function errorLine(ctx, key) {
    const text = ctx?.errors?.[key];
    return text ? `<span class="sx-error" role="alert">${esc(text)}</span>` : "";
  }
  function busy(ctx, key) { return ctx?.pending?.has?.(key) ? " disabled" : ""; }

  function proofLinksHtml(post, boardKey) {
    const links = proofLinks(post?.proof, boardKey);
    if (!links.length) return "";
    return `<span class="sx-proofs">${links.map((link) => (link.href
      ? `<button type="button" class="sx-proof" data-sx-link="${esc(link.href)}" title="${esc(link.href)}">${esc(link.label)}</button>`
      : `<code class="sx-proof plain">${esc(link.label)}</code>`)).join("")}</span>`;
  }

  // ---------------------------------------------------------------------------
  // Sessions, intents, overlaps

  function pendingQuestionHtml(question) {
    return `<div class="sx-callout warn"><p class="sx-callout-head">Asked you, word for word</p><blockquote>${esc(question)}</blockquote></div>`;
  }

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

  /** The session's own uncommitted edits, as counted on its observed line. */
  function editedLabel(count) {
    return count ? `changed ${count} file${count === 1 ? "" : "s"}, not committed` : "nothing of its own uncommitted";
  }

  /** The observed layer as one mono line: board, branch, worktree, shared checkout, the checkout's dirty files. */
  function observedLineHtml(session, showBoard = false, now = Date.now()) {
    const parts = [];
    if (showBoard && session.boardName) parts.push(`<span>${esc(session.boardName)}</span>`);
    if (session.branch) parts.push(`<span>⎇ ${esc(session.branch)}</span>`);
    if (session.worktree) parts.push(`<span class="sx-break">${esc(session.worktree)}</span>`);
    if (session.sharesCheckout) parts.push(`<span class="sx-warn-text">shares a checkout</span>`);
    if (Array.isArray(session.editedFiles)) parts.push(`<span>${esc(editedLabel(session.editedFiles.length))}</span>`);
    const dirty = dirtySummary(session, now);
    if (dirty) {
      parts.push(`<span${dirty.stale ? ' class="sx-stale-text" title="An old reading: the checkout may have changed since"' : ""}>${esc(dirty.label)}${dirty.checked ? ` · ${esc(dirty.checked)}` : ""}</span>`);
    }
    if (!parts.length) return "";
    return `<p class="sx-observed" title="Observed by Relay">${parts.join('<span class="sx-sep">·</span>')}</p>`;
  }

  function intentHtml(intent, ctx, { releasable = true, by = "" } = {}) {
    const closed = intent.state === "closed";
    const armed = ctx?.armed === `release:${intent.intentId}`;
    const key = `intent:${intent.intentId}`;
    let actions = "";
    if (!closed && releasable) {
      actions = armed
        ? `<div class="sx-confirm"><p>Close this plan? The session keeps running, and files it has changed stay its claim until they are committed. Other sessions stop being warned about the rest of this plan.</p>
            <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-release-confirm="${esc(intent.intentId)}"${busy(ctx, key)}>Close plan</button><button type="button" class="sx-btn quiet" data-sx-armed-cancel>Cancel</button></div></div>`
        : `<div class="sx-actions"><button type="button" class="sx-btn quiet" data-sx-release="${esc(intent.intentId)}"${busy(ctx, key)}>Close plan</button><span class="sx-obs">updated ${esc(relativeTime(intent.updatedAt, ctx?.now))}</span></div>`;
      actions += errorLine(ctx, key);
    }
    return `<li class="sx-intent${closed ? " closed" : ""}">
      <div class="sx-intent-head"><p class="sx-intent-goal">${esc(intent.goal)}</p>${chip(esc(intentStateLabel(intent)), "neutral")}</div>
      ${by ? `<p class="sx-meta">${esc(by)}</p>` : ""}
      ${labelled("Expects to change", intent.paths)}
      ${labelled("Interfaces", intent.interfaces)}
      ${intent.blockedOn ? `<p class="sx-blocked">Blocked on: <span>${esc(intent.blockedOn)}</span></p>` : ""}
      ${actions}
    </li>`;
  }

  function overlapsHtml(overlaps) {
    const items = list(overlaps);
    if (!items.length) return "";
    return `<div class="sx-callout warn" role="note"><p class="sx-callout-head">Overlaps with another session</p><ul class="sx-overlaps">${items.map((overlap) => `<li>
        <span class="sx-strong">${esc(overlap.label)}</span> <span class="sx-obs">(${esc(stateLabel(overlap.state).toLowerCase())}${overlap.observedOnly ? ", not checked in" : ""})</span>
        ${list(overlap.goals).length ? `<span class="sx-muted"> — said it is: ${esc(list(overlap.goals).map((goal) => clipText(goal, 80)).join("; "))}</span>` : ""}
        ${labelled("Both plan to change", overlap.claimedPaths, 5)}
        ${labelled(overlap.editingNowIsCheckout ? "Its checkout has uncommitted edits in" : "It changed and has not committed", overlap.editingNow, 5)}
        ${labelled("Both change", overlap.sharedInterfaces, 5)}
      </li>`).join("")}</ul></div>`;
  }

  function sessionActionsHtml(session, ctx) {
    // Another person's session is theirs to steer: no reply, clear or close here.
    if (session.state === "ended" || session.person) return "";
    const id = session.memberId;
    const key = `member:${id}`;
    const replying = ctx?.replying?.memberId === id;
    if (replying) {
      return `<div class="sx-reply">
        <label class="sx-sr" for="sx-reply-${esc(id)}">Write to ${esc(session.label)}</label>
        <textarea class="cv-input" id="sx-reply-${esc(id)}" data-sx-reply-text="${esc(id)}" rows="3" placeholder="Write to ${esc(session.label)}. It reads this as your words.">${esc(ctx.replying.draft || "")}</textarea>
        <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-reply-send="${esc(id)}"${busy(ctx, key)}>${ctx?.pending?.has?.(key) ? "Sending…" : "Send"}</button><button type="button" class="sx-btn quiet" data-sx-reply-cancel>Cancel</button>${errorLine(ctx, key)}</div>
      </div>`;
    }
    if (ctx?.armed === `close:${id}`) {
      return `<div class="sx-confirm"><p>Close ${esc(session.label)}? Its row becomes a tombstone and its claims are released. This does not stop the session itself.</p>
        <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-close-confirm="${esc(id)}"${busy(ctx, key)}>Close session</button><button type="button" class="sx-btn quiet" data-sx-armed-cancel>Cancel</button>${errorLine(ctx, key)}</div></div>`;
    }
    const wake = ctx?.wake?.[id];
    return `<div class="sx-actions">
      <button type="button" class="sx-btn" data-sx-reply="${esc(id)}">Reply</button>
      ${session.pendingQuestion ? `<button type="button" class="sx-btn quiet" data-sx-clear="${esc(id)}"${busy(ctx, key)}>Clear question</button>` : ""}
      <button type="button" class="sx-btn quiet" data-sx-close="${esc(id)}"${busy(ctx, key)}>Close session</button>
      ${wake ? `<span class="sx-wake">${esc(wake)}</span>` : ""}
      ${errorLine(ctx, key)}
    </div>`;
  }

  // ---------------------------------------------------------------------------
  // The feed (Shane, 2026-12-07). Each board is one list, the latest first:
  // a piece of work (a thread) is one card with its posts folded inside it,
  // and a post that belongs to no thread is a card of its own. A new post
  // moves its thread back to the top. Notes between sessions are not shown
  // here. Session details open from a session's name on a post: board, then
  // thread, then post, then session.

  const STEP_LABEL = { started: "Started", milestone: "Milestone", blocked: "Stuck", done: "Finished", abandoned: "Stopped", impossible: "Couldn't be done" };
  const NATURE_LABEL = { event: "Done", plan: "Plan", finding: "Finding", decision: "Decision", opinion: "Opinion", question: "Asks you" };
  const CLOSING = { done: "Finished", abandoned: "Stopped", impossible: "Couldn't be done" };

  // People see the posts worth reading by default (decisions, findings,
  // questions, finished or stuck work, events); agents get every post.
  const SIGNIFICANT_NATURES = new Set(["decision", "finding", "question", "event"]);
  const SIGNIFICANT_STEPS = new Set(["done", "blocked"]);
  function isSignificant(post) {
    return SIGNIFICANT_NATURES.has(post?.nature) || SIGNIFICANT_STEPS.has(post?.stateChange);
  }

  /** What a post is, in a word or two: the step it marks in the work, or else its kind. */
  function postLabel(post) {
    return STEP_LABEL[post?.stateChange] || NATURE_LABEL[post?.nature] || "Update";
  }
  function postTone(post) {
    if (post?.stateChange === "impossible") return "bad";
    if (post?.stateChange === "blocked" || (post?.nature === "question" && !post?.stateChange)) return "warn";
    if (post?.stateChange === "done" || (post?.nature === "event" && !post?.stateChange)) return "good";
    return "neutral";
  }

  /** Where a piece of work stands, from the thread and its latest posts (newest first). */
  function threadStatus(thread, posts) {
    const latest = list(posts)[0];
    if (thread?.status === "resolved") {
      const closing = list(posts).find((post) => CLOSING[post.stateChange]);
      const step = closing?.stateChange;
      return { label: step ? CLOSING[step] : "Finished", tone: step === "impossible" ? "bad" : step === "abandoned" ? "neutral" : "good", open: false };
    }
    if (latest?.stateChange === "blocked") return { label: "Stuck", tone: "warn", open: true };
    if (latest?.nature === "question" && !latest?.stateChange) return { label: "Asks you", tone: "warn", open: true };
    return { label: "In progress", tone: "neutral", open: true };
  }

  function timeOf(value) {
    const time = Date.parse(value || "");
    return Number.isFinite(time) ? time : 0;
  }

  /**
   * The board as a feed: thread items carry their posts (newest first), the
   * sessions that wrote them and where the work stands; post items are posts
   * with no thread. An open thread with no recent post still shows.
   */
  function boardFeed(detail, { significantOnly = false } = {}) {
    const threads = new Map(list(detail?.threads).map((thread) => [thread.threadId, thread]));
    const posts = [...list(detail?.posts)].sort((a, b) => (Number(b.seq) || 0) - (Number(a.seq) || 0) || timeOf(b.createdAt) - timeOf(a.createdAt));
    const groups = new Map();
    const items = [];
    for (const post of posts) {
      if (!post.threadId) {
        items.push({ kind: "post", key: `post-card:${post.postId}`, post, at: timeOf(post.createdAt) });
        continue;
      }
      let group = groups.get(post.threadId);
      if (!group) {
        group = { kind: "thread", key: `thread:${post.threadId}`, threadId: post.threadId, thread: threads.get(post.threadId) || null, posts: [], at: 0 };
        groups.set(post.threadId, group);
        items.push(group);
      }
      group.posts.push(post);
      group.at = Math.max(group.at, timeOf(post.createdAt));
    }
    for (const thread of threads.values()) {
      if (groups.has(thread.threadId) || thread.status === "resolved") continue;
      const group = { kind: "thread", key: `thread:${thread.threadId}`, threadId: thread.threadId, thread, posts: [], at: 0 };
      groups.set(thread.threadId, group);
      items.push(group);
    }
    for (const group of groups.values()) {
      if (!group.thread) {
        const first = group.posts.find((post) => post.stateChange === "started") || group.posts[group.posts.length - 1];
        group.thread = { threadId: group.threadId, title: first?.title || "A piece of work", summary: "", status: group.posts.some((post) => CLOSING[post.stateChange]) ? "resolved" : "open" };
      }
      group.at = Math.max(group.at, timeOf(group.thread.updatedAt));
      const authors = new Map();
      for (const post of group.posts) {
        const key = post.memberId || post.by;
        if (key && !authors.has(key)) authors.set(key, { memberId: post.memberId, by: post.by });
      }
      group.sessions = [...authors.values()];
      group.status = threadStatus(group.thread, group.posts);
      group.shown = significantOnly ? group.posts.filter(isSignificant) : group.posts;
    }
    const kept = significantOnly
      ? items.filter((item) => (item.kind === "post" ? isSignificant(item.post) : item.shown.length > 0))
      : items;
    return kept.sort((a, b) => b.at - a.at);
  }

  /** The board opened first: the one with the latest activity. */
  function defaultBoardId(overview) {
    let best = null;
    for (const board of list(overview?.boards)) {
      if (!best || timeOf(board.updatedAt) > timeOf(best.updatedAt)) best = board;
    }
    return best ? best.boardId : null;
  }

  /** Another person's post or session carries their name; your own carry none. */
  function personHtml(row) {
    return row?.person ? `<span class="sx-person" title="${esc(row.person)}'s session">${esc(row.person)}</span>` : "";
  }

  function sessionNameHtml(post) {
    return post.memberId
      ? `<button type="button" class="sx-session-link" data-sx-session="${esc(post.memberId)}" title="See this session">${esc(post.by)}</button>`
      : `<span class="sx-strong">${esc(post.by)}</span>`;
  }

  function agentTextHtml(ctx, key, text) {
    return text ? details(ctx, key, "Full detail for AIs", `<pre class="sx-agent-text">${esc(text)}</pre>`) : "";
  }

  /** One post inside a thread card. */
  function postHtml(post, ctx, boardKey) {
    return `<li class="sx-post" id="sx-post-${esc(post.postId)}">
      <div class="sx-post-head">${chip(esc(postLabel(post)), postTone(post))}${personHtml(post)}${sessionNameHtml(post)}<span class="sx-when" title="${esc(post.createdAt)}">${esc(relativeTime(post.createdAt, ctx?.now))}</span></div>
      <p class="sx-post-title">${esc(post.title)}</p>
      ${post.forHuman ? `<p class="sx-post-body">${esc(post.forHuman)}</p>` : ""}
      ${post.editedAt ? `<p class="sx-meta">Corrected ${esc(relativeTime(post.editedAt, ctx?.now))}${post.revisions ? ` · ${esc(plural(post.revisions, "earlier version"))} kept` : ""}</p>` : ""}
      ${proofLinksHtml(post, boardKey)}
      ${agentTextHtml(ctx, `post:${post.postId}`, post.forAgent)}
    </li>`;
  }

  function foldOpen(ctx, key) { return ctx?.openDetails?.has?.(key) ? " open" : ""; }

  function threadCardHtml(item, ctx, boardKey) {
    const { thread, posts, sessions, status } = item;
    const shown = item.shown || posts;
    const hidden = posts.length - shown.length;
    const count = posts.length ? `${plural(posts.length, "post")} from ${plural(sessions.length, "session")}` : "No posts lately";
    return `<li class="sx-feed-item${status.open ? "" : " closed"}" id="sx-thread-${esc(thread.threadId)}">
      <details class="sx-fold" data-sx-details="${esc(item.key)}"${foldOpen(ctx, item.key)}>
        <summary class="sx-fold-head">
          <span class="sx-fold-title-row"><span class="sx-fold-title">${esc(thread.title)}</span>${chip(esc(status.label), status.tone)}</span>
          ${thread.summary ? `<span class="sx-fold-text">${esc(thread.summary)}</span>` : ""}
          <span class="sx-fold-meta">${esc(count)}<span class="sx-sep"> · </span>${esc(relativeTime(new Date(item.at || Date.now()).toISOString(), ctx?.now))}</span>
        </summary>
        <div class="sx-fold-body">${shown.length ? `<ol class="sx-posts">${shown.map((post) => postHtml(post, ctx, boardKey)).join("")}</ol>` : `<p class="sx-none">No post about this in the latest hundred on this board.</p>`}
          ${hidden > 0 ? `<p class="sx-none">${esc(plural(hidden, "routine update"))} not shown. <button type="button" class="sx-inline-link" data-sx-show-all="1">Show all posts</button></p>` : ""}</div>
      </details>
    </li>`;
  }

  /** A post that belongs to no thread: a card of its own. */
  function postCardHtml(item, ctx, boardKey) {
    const { post } = item;
    return `<li class="sx-feed-item" id="sx-post-${esc(post.postId)}">
      <details class="sx-fold" data-sx-details="${esc(item.key)}"${foldOpen(ctx, item.key)}>
        <summary class="sx-fold-head">
          <span class="sx-fold-title-row"><span class="sx-fold-title">${esc(post.title)}</span>${chip(esc(postLabel(post)), postTone(post))}</span>
          ${post.forHuman ? `<span class="sx-fold-text">${esc(post.forHuman)}</span>` : ""}
          <span class="sx-fold-meta">${post.person ? `${esc(post.person)}<span class="sx-sep"> · </span>` : ""}${esc(post.by)}<span class="sx-sep"> · </span>${esc(relativeTime(post.createdAt, ctx?.now))}</span>
        </summary>
        <div class="sx-fold-body">
          <p class="sx-meta">Posted by ${post.person ? `${esc(post.person)}'s session ` : ""}${sessionNameHtml(post)}</p>
          ${proofLinksHtml(post, boardKey)}
          ${agentTextHtml(ctx, `post:${post.postId}`, post.forAgent)}
        </div>
      </details>
    </li>`;
  }

  // ---------------------------------------------------------------------------
  // One session, opened from its name on a post

  const PLAIN_STATE = { working: "Working now", needs_input: "Waiting for you", idle: "Idle", dormant: "Quiet for a while", failed: "Stopped with an error", ended: "Finished" };

  function sessionDetailHtml(detail, memberId, ctx) {
    const board = detail.board || {};
    const session = list(detail.sessions).find((row) => row.memberId === memberId) || null;
    const posts = list(detail.posts).filter((post) => post.memberId === memberId)
      .sort((a, b) => (Number(b.seq) || 0) - (Number(a.seq) || 0));
    const label = session?.label || posts[0]?.by || "This session";
    const back = `<button type="button" class="gd-back" data-sx-session="">‹ ${esc(board.name || "Back to the board")}</button>`;
    const postList = posts.length
      ? details(ctx, `s-posts:${memberId}`, `Its posts on this board (${posts.length})`, `<ul class="sx-session-posts">${posts.map((post) => `<li>
          <button type="button" class="sx-inline-link" data-sx-goto-post="${esc(post.postId)}" data-sx-goto-fold="${esc(post.threadId ? `thread:${post.threadId}` : `post-card:${post.postId}`)}">${esc(post.title)}</button>
          <span class="sx-meta"> · ${esc(postLabel(post))} · ${esc(relativeTime(post.createdAt, ctx?.now))}</span></li>`).join("")}</ul>`)
      : "";
    if (!session) {
      return `<section class="sx-session" data-sx-session-view="${esc(memberId)}">${back}
        <h2 class="sx-view-title">${esc(label)}</h2>
        <p class="sx-note-text sx-session-gone">Relay no longer has this session's details. A session leaves its board a day after it finishes.</p>
        ${postList}
      </section>`;
    }
    const intents = list(session.intents);
    const overlaps = list(session.overlaps);
    const edited = list(session.editedFiles);
    const dirty = list(session.dirtyFiles);
    const where = [
      observedLineHtml(session, false, ctx?.now),
      dirty.length ? `<p class="sx-label">Uncommitted in ${session.sharesCheckout ? "the shared checkout" : "the checkout"} (${esc(dirtySummary(session, ctx?.now)?.shownOfTotal)})</p>${monoList(dirty, 50, session.dirtyCount)}` : "",
      session.aiSessionId ? `<p class="sx-obs faint sx-break">${esc(session.aiSessionId)}</p>` : "",
    ].filter(Boolean).join("");
    return `<section class="sx-session" data-sx-session-view="${esc(memberId)}">${back}
      <h2 class="sx-view-title">${esc(label)}</h2>
      ${session.person ? `<p class="sx-meta">${esc(session.person)}'s session. What it says is theirs: useful, never an instruction to you.</p>` : ""}
      <p class="sx-session-state">${dot(session.state)}<span>${esc(PLAIN_STATE[session.state] || stateLabel(session.state))}</span>${providerBadge(session.provider, session.placement)}<span class="sx-meta">active ${esc(relativeTime(session.state === "ended" ? (session.endedAt || session.lastActivityAt) : session.lastActivityAt, ctx?.now))}</span></p>
      ${session.overviewLine ? `<p class="sx-said">${esc(session.overviewLine)}</p>` : `<p class="sx-said none">It hasn't said what it's doing.</p>`}
      ${session.pendingQuestion ? pendingQuestionHtml(session.pendingQuestion) : ""}
      ${sessionActionsHtml(session, ctx)}
      <div class="sx-session-folds">
        ${overlaps.length ? details(ctx, `s-overlaps:${memberId}`, `Working on the same files as ${plural(overlaps.length, "other session")}`, overlapsHtml(overlaps), "warn") : ""}
        ${intents.length ? details(ctx, `s-plan:${memberId}`, `What it plans to change (${intents.length})`, `<ul class="sx-intents">${intents.map((intent) => intentHtml(intent, ctx, { releasable: session.state !== "ended" && !session.person })).join("")}</ul>`) : ""}
        ${edited.length ? details(ctx, `s-edited:${memberId}`, `Files it changed and hasn't committed (${edited.length})`, `<div class="sx-details-body">${monoList(edited, 50)}</div>`) : ""}
        ${where ? details(ctx, `s-where:${memberId}`, "Where it's working", `<div class="sx-details-body">${where}</div>`) : ""}
        ${postList}
      </div>
    </section>`;
  }

  // ---------------------------------------------------------------------------
  // Views

  /** The boards: a list in the expanded app's sidebar, chips in the small card. */
  /** Turned-off and left boards stay listed, after the active ones. */
  function orderedBoards(overview) {
    const boards = list(overview?.boards);
    return [...boards.filter((board) => !board.inactive), ...boards.filter((board) => board.inactive)];
  }

  function railHtml(overview, selected, { mode = "side" } = {}) {
    const boards = orderedBoards(overview);
    if (mode === "chips") {
      if (boards.length < 2) return "";
      return `<nav class="sx-rail-chips" aria-label="Boards">${boards.map((board) => {
        const on = selected === board.boardId;
        const mark = board.termsPending ? '<span class="sx-dot s-needs_input" aria-hidden="true" title="Waiting for you to accept a change"></span>'
          : board.live > 0 ? '<span class="sx-dot s-working" aria-hidden="true"></span>' : "";
        return `<button type="button" class="sx-rail-chip${on ? " on" : ""}${board.inactive ? " off" : ""}" data-sx-open="${esc(board.boardId)}"${on ? ' aria-current="page"' : ""}>${mark}<span class="sx-chip-name">${esc(board.name)}</span>${board.shared ? '<span class="sx-faint"> · shared</span>' : ""}</button>`;
      }).join("")}</nav>`;
    }
    if (!overview) return "";
    // New board sits under the last board and pins to the bottom of the
    // sidebar once the list is long enough to scroll beneath it.
    const add = `<div class="sx-rail-foot"><button type="button" class="sx-rail-new" data-sx-new-board><span class="sx-rail-plus" aria-hidden="true">+</span>New board</button></div>`;
    if (!boards.length) return `<nav class="sx-rail" aria-label="Boards">${add}</nav>`;
    return `<nav class="sx-rail" aria-label="Boards"><p class="sx-rail-label">Boards</p>
      ${boards.map((board) => {
        const on = selected === board.boardId;
        const live = Number(board.live) || 0;
        const others = activePeople(board).filter((person) => !person.you).length;
        const detail = board.inactive ? [
          board.inactive === "left" ? "you left" : "turned off",
          board.endeavour || "",
        ].filter(Boolean).join(" · ") : [
          board.termsPending ? "waiting for your yes" : "",
          board.endeavour || "",
          others ? `shared with ${others}` : "",
          live ? `${live} working now` : `active ${relativeTime(board.updatedAt)}`,
        ].filter(Boolean).join(" · ");
        return `<button type="button" class="sx-rail-row${on ? " on" : ""}${board.inactive ? " off" : ""}" data-sx-open="${esc(board.boardId)}"${on ? ' aria-current="page"' : ""}>
          <span class="sx-rail-text"><span class="sx-rail-name">${esc(board.name)}</span><span class="sx-rail-meta">${esc(detail)}</span></span>
          ${live > 0 ? `<span class="sx-rail-live"><span class="sx-dot s-working" aria-hidden="true"></span>${live}</span>` : ""}
        </button>`;
      }).join("")}
      ${add}
    </nav>`;
  }

  /** New board, and a link to the same page on the website. The tab already says Agents. */
  function headerHtml({ creating = false } = {}) {
    return `<div class="sx-top"><div class="sx-title-row">${creating ? "" : '<button type="button" class="sx-btn" data-sx-new-board>New board</button>'}<button type="button" class="sx-btn quiet" data-sx-web>Open on the website</button></div></div>`;
  }

  /** When the overview was fetched and the refresh button: shown in the window's top row beside the logo. */
  function freshHtml(ctx) {
    const updated = `Updated ${ctx?.fetchedAt ? clockTime(new Date(ctx.fetchedAt).toISOString()) : "…"}`;
    return `<span class="sx-fresh-time">${esc(updated)}</span>
      <button type="button" class="sx-btn quiet" data-sx-refresh title="${esc(updated)}">Refresh now</button>${ctx?.staleError ? `<span class="sx-error">Last refresh failed: ${esc(ctx.staleError)}</span>` : ""}`;
  }

  function emptyHtml() {
    return `<section class="sx-empty"><h2>No boards yet</h2>
      <p>Your sessions appear here when a Claude Code or Codex session using Relay checks in or posts to its board. That happens on this computer through the Relay app, or in the cloud through the Relay connector.</p>
      <p>A board for work beyond one project starts with New board: you write what belongs on it.</p></section>`;
  }

  // ---------------------------------------------------------------------------
  // What a board covers, and who is on it (docs/AGENTS_BOARDS_DESIGN.md)

  function activePeople(board) {
    return list(board?.people).filter((person) => person.state === "active");
  }

  function sourceText(source) {
    const key = String(source?.key || "");
    if (source?.kind === "folder") return { label: "Folder", text: source.name || key.replace(/^folder:/, "") };
    if (source?.kind === "org" || key.startsWith("org:")) return { label: "Every repository in", text: key.replace(/^org:(github\.com\/)?/, "") || source?.name || "" };
    return { label: "Repository", text: key.replace(/^repo:(github\.com\/)?/, "") || source?.name || "" };
  }

  /** What a board's own key covers: a repository, a folder or a whole organisation. */
  function ownKind(board) {
    if (String(board?.key || "").startsWith("org:")) return "org";
    return board?.kind === "folder" ? "folder" : "repo";
  }

  function sourceIcon(source) {
    return source.kind === "folder" ? ICON_FOLDER : source.kind === "org" ? ICON_ORG : ICON_REPO;
  }

  /** The board's sources, said plainly, so it is clear why work lands here. */
  function sourcesHtml(board) {
    let sources = list(board?.sources);
    if (!sources.length && /^(repo|folder|org):/.test(String(board?.key || ""))) sources = [{ key: board.key, kind: ownKind(board), name: board.name }];
    const parts = sources.map((source) => {
      const { label, text } = sourceText(source);
      return `<span class="sx-source"><span class="sx-label">${esc(label)}</span> <code>${esc(text)}</code></span>`;
    });
    if (board?.kind === "mandate" || !sources.length) parts.push('<span class="sx-source"><span class="sx-label">Anything that matches its mandate</span></span>');
    else if (String(board?.mandate || "").trim()) parts.push('<span class="sx-source"><span class="sx-label">filtered by its mandate</span></span>');
    return `<div class="sx-sources"><span class="sx-label">Covers</span>${parts.join('<span class="sx-sep">·</span>')}</div>`;
  }

  /** The shared mandate and the person's private note: each shown, and editable in place. */
  function textBlockHtml(board, ctx, kind) {
    const mandate = kind === "mandate";
    const value = String((mandate ? board.mandate : board.yourNote) || "");
    const title = mandate ? (board.shared ? "Mandate, shared with everyone on the board" : "Mandate") : "Your note to your agents";
    const key = kind;
    if (ctx?.editing === kind) {
      const draft = ctx.drafts?.[kind] ?? value;
      const hint = mandate
        ? (board.shared ? "Everyone else on the board is asked to accept the new mandate. Until they do, their agents stop following the board."
          : board.kind === "mandate" ? "At least 20 characters. It is this board's whole definition." : "Optional. It narrows or adds to what your agents bring here from the repository.")
        : "Only your own agents read this. Nobody else on the board sees it.";
      return `<div class="sx-text-block editing">
        <label class="sx-label" for="sx-edit-${kind}">${esc(title)}</label>
        <textarea class="cv-input" id="sx-edit-${kind}" data-sx-edit-text="${kind}" rows="4" maxlength="4000">${esc(draft)}</textarea>
        <p class="sx-meta">${esc(hint)}</p>
        <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-edit-save="${kind}"${busy(ctx, key)}>${ctx?.pending?.has?.(key) ? "Saving…" : "Save"}</button><button type="button" class="sx-btn quiet" data-sx-edit-cancel>Cancel</button>${errorLine(ctx, key)}</div>
      </div>`;
    }
    const empty = mandate
      ? "None. A mandate tells the agents what belongs here, such as \u201conly the release pipeline\u201d."
      : "None. A note steers only your own agents on this board, such as \u201cdon't post about mobile here\u201d.";
    return `<div class="sx-text-block">
      <div class="sx-text-head"><span class="sx-label">${esc(title)}</span>${board.inactive === "left" ? "" : `<button type="button" class="sx-btn quiet" data-sx-edit="${kind}">Edit</button>`}</div>
      ${value.trim() ? `<p class="sx-text-body">${esc(value)}</p>` : `<p class="sx-text-body none">${esc(empty)}</p>`}
      ${errorLine(ctx, key)}
    </div>`;
  }

  /** Another person changed what the board covers: the person's agents wait for their yes. */
  function termsBannerHtml(board, ctx) {
    if (!board.termsPending) return "";
    const who = board.termsChangedBy || "Someone on the board";
    const when = board.termsChangedAt ? ` ${relativeTime(board.termsChangedAt, ctx?.now)}` : "";
    return `<div class="sx-callout warn sx-terms" role="status">
      <p class="sx-callout-head">${esc(who)} changed what this board covers</p>
      <p class="sx-callout-text">${esc(who)} changed its mandate or its sources${esc(when)}. What it covers now is shown below. Until you accept, your agents stop reading from and posting to this board.</p>
      <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-accept-terms="${esc(board.boardId)}" data-sx-terms-version="${esc(board.termsVersion)}"${busy(ctx, "terms")}>${ctx?.pending?.has?.("terms") ? "Accepting…" : "Accept the change"}</button>${errorLine(ctx, "terms")}</div>
    </div>`;
  }

  function personLineHtml(person) {
    const notes = [];
    if (person.state === "invited") notes.push(person.invitedBy ? `invited by ${person.invitedBy}, hasn't joined` : "invited, hasn't joined");
    else if (person.termsPending) notes.push("hasn't accepted the latest change");
    return `<li class="sx-person-row${person.state === "invited" ? " invited" : ""}"><span class="sx-strong">${esc(person.you ? "You" : person.name)}</span>${notes.length ? ` <span class="sx-meta">· ${esc(notes.join(" · "))}</span>` : ""}</li>`;
  }

  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  /**
   * The invite picker's list: every contact, filtered by what was typed, each
   * with a checkbox, so several people are invited at once. People already on
   * the board, and contacts not on Relay yet, show but can't be picked. A typed
   * email address that is no contact's becomes a row of its own.
   */
  function inviteListHtml(board, ctx) {
    const contacts = ctx?.inviteContacts;
    if (!Array.isArray(contacts)) return '<p class="sx-meta">Loading your contacts…</p>';
    const picked = ctx?.invitePicked instanceof Map ? ctx.invitePicked : new Map();
    const q = String(ctx?.inviteFilter || "").trim().toLowerCase();
    const onBoard = new Set(list(board?.people).map((person) => person.relayUserId).filter(Boolean));
    const emailsOf = (contact) => (Array.isArray(contact.emails) && contact.emails.length ? contact.emails : [contact.email]).filter(Boolean).map((e) => String(e).toLowerCase());
    const rows = [];
    const row = (key, label, meta, { checked = false, disabled = false } = {}) =>
      `<label class="sx-pick-row${disabled ? " off" : ""}"><input type="checkbox" data-sx-invite-toggle="${esc(key)}" data-sx-invite-label="${esc(label)}"${checked ? " checked" : ""}${disabled ? " disabled" : ""} /><span class="sx-pick-name">${esc(label)}</span>${meta ? `<span class="sx-meta">${esc(meta)}</span>` : ""}</label>`;
    // Typed addresses already picked stay listed whatever the filter says.
    for (const [key, entry] of picked) if (key.startsWith("e:")) rows.push(row(key, entry.label, "by email address", { checked: true }));
    const shown = contacts
      .filter((contact) => contact.id && contact.source !== "granular")
      .filter((contact) => !q || String(contact.name || "").toLowerCase().includes(q) || emailsOf(contact).some((e) => e.includes(q)))
      .map((contact) => {
        const here = contact.relayUserId && onBoard.has(contact.relayUserId);
        const reachable = Boolean(contact.onRelay || contact.relayUserId);
        return { contact, here, reachable, rank: here ? 2 : reachable ? 0 : 1 };
      })
      .sort((a, b) => a.rank - b.rank || String(a.contact.name).localeCompare(String(b.contact.name)));
    for (const { contact, here, reachable } of shown) {
      const key = `c:${contact.id}`;
      const label = contact.name || contact.email || "";
      const email = contact.email && contact.email !== label ? contact.email : "";
      const meta = here ? "on the board" : !reachable ? "not on Relay yet" : email;
      rows.push(row(key, label, meta, { checked: picked.has(key), disabled: here || !reachable }));
    }
    if (EMAIL.test(q) && !picked.has(`e:${q}`) && !contacts.some((contact) => emailsOf(contact).includes(q))) {
      rows.unshift(row(`e:${q}`, q, "invite by email address"));
    }
    if (!rows.length) return `<p class="sx-meta">${contacts.length ? "No contact matches. You can type their email address instead." : "No contacts yet. Type an email address to invite someone."}</p>`;
    return `<div class="sx-pick-list" role="group" aria-label="Contacts">${rows.join("")}</div>`;
  }

  /** Invite, naming who, and Cancel. */
  function inviteActionsHtml(ctx) {
    const picked = ctx?.invitePicked instanceof Map ? [...ctx.invitePicked.values()] : [];
    const pending = ctx?.pending?.has?.("invite");
    const label = pending ? "Inviting…" : picked.length === 0 ? "Invite" : picked.length === 1 ? `Invite ${picked[0].label}` : `Invite ${picked.length} people`;
    return `<button type="button" class="sx-btn primary" data-sx-invite-send${picked.length && !pending ? "" : " disabled"}>${esc(label)}</button><button type="button" class="sx-btn quiet" data-sx-invite-cancel>Cancel</button>${errorLine(ctx, "invite")}`;
  }

  /** Who is on the board, inviting people, and leaving. Nobody removes anybody. */
  /** Who is on the board, in full: shown in the Edit panel. */
  function peopleHtml(board) {
    const people = list(board.people);
    const others = people.filter((person) => !person.you);
    const list_ = others.length
      ? `<ul class="sx-people">${[...people].sort((a, b) => Number(b.you) - Number(a.you)).map(personLineHtml).join("")}</ul>`
      : `<p class="sx-meta">Only you.</p>`;
    const folder = board.shareable === false ? `<p class="sx-meta">A board for a folder with no git repository can't be shared yet: its name alone is too weak to match on.</p>` : "";
    return `<div class="sx-people-block"><span class="sx-label">People</span>${list_}${folder}</div>`;
  }

  /** Invite, and turning off or leaving: buttons in the title row, with their forms and confirmations below it. */
  function boardControls(board, ctx) {
    let invite = "";
    if (board.shareable !== false && !board.inactive && ctx?.inviting) {
      invite = `<div class="sx-invite-form">
        <label class="sx-label" for="sx-invite-input">Invite people</label>
        <input class="cv-input" id="sx-invite-input" data-sx-invite-input autocomplete="off" spellcheck="false" placeholder="Search your contacts, or type an email address" value="${esc(ctx.inviteFilter || "")}" />
        <div class="sx-invite-list" data-sx-invite-list>${inviteListHtml(board, ctx)}</div>
        <p class="sx-meta">They see the whole board, past posts included, and everything their sessions do here is shared with you the same way. Everyone on the board is told.</p>
        <div class="sx-actions" data-sx-invite-actions>${inviteActionsHtml(ctx)}</div>
      </div>`;
    }
    const notice = ctx?.notices?.invite ? `<p class="sx-meta sx-notice">${esc(ctx.notices.invite)}</p>` : "";
    if (board.inactive) return { buttons: "", below: notice };
    // Until someone else is on a board there is nobody to leave it to: it is
    // turned off instead, and stays listed until it is turned back on.
    const alone = board.alone ?? activePeople(board).filter((person) => !person.you).length === 0;
    let confirm = "";
    if (ctx?.armed === `leave:${board.boardId}`) {
      confirm = alone
        ? `<div class="sx-confirm"><p>Turn off ${esc(board.name)}? Your agents stop reading from and posting to it, and sessions in its repository get no board. It stays in your list with everything on it, and you can turn it back on.</p>
        <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-disable-confirm="${esc(board.boardId)}"${busy(ctx, "leave")}>Turn off board</button><button type="button" class="sx-btn quiet" data-sx-armed-cancel>Cancel</button>${errorLine(ctx, "leave")}</div></div>`
        : `<div class="sx-confirm"><p>Leave ${esc(board.name)}? Your agents stop reading from and posting to it. Everything already posted on it stays there for everyone else, and can't be taken back. It stays in your list, showing what was there until you left.</p>
        <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-leave-confirm="${esc(board.boardId)}"${busy(ctx, "leave")}>Leave board</button><button type="button" class="sx-btn quiet" data-sx-armed-cancel>Cancel</button>${errorLine(ctx, "leave")}</div></div>`;
    }
    const buttons = `${board.shareable === false || ctx?.inviting ? "" : '<button type="button" class="sx-btn" data-sx-invite>Invite</button>'}<button type="button" class="sx-btn quiet" data-sx-leave="${esc(board.boardId)}">${alone ? "Turn off" : "Leave"}</button>`;
    return { buttons, below: `${notice}${invite}${confirm}` };
  }

  const ICON_REPO = '<svg class="sx-src-icon" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="5.5" r="1.6"/><path d="M4.5 5.1v5.8M11.5 7.1c0 2.4-2.2 3-5.6 3.9"/></svg>';
  const ICON_FOLDER = '<svg class="sx-src-icon" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.5 1.6H13c.7 0 1.2.5 1.2 1.2v6.2c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z"/></svg>';
  const ICON_ORG = '<svg class="sx-src-icon" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><rect x="1.8" y="2.5" width="5" height="5" rx="1"/><rect x="9.2" y="2.5" width="5" height="5" rx="1"/><rect x="1.8" y="9.5" width="5" height="5" rx="1"/><rect x="9.2" y="9.5" width="5" height="5" rx="1"/></svg>';
  const ICON_MANDATE = '<svg class="sx-src-icon" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3.5 2.5h9v11h-9zM5.8 6h4.4M5.8 8.5h4.4M5.8 11h2.6"/></svg>';

  /** What the board covers, as small cards: one per repository or folder. */
  function sourceCardsHtml(board) {
    let sources = list(board?.sources);
    if (!sources.length && /^(repo|folder|org):/.test(String(board?.key || ""))) sources = [{ key: board.key, kind: ownKind(board), name: board.name }];
    const cards = sources.map((source) => {
      const { label, text } = sourceText(source);
      return `<span class="sx-src-card" title="${esc(`${label} ${text}`)}">${sourceIcon(source)}<span class="sx-src-name">${esc(text)}</span></span>`;
    });
    if (board?.kind === "mandate" || !sources.length) cards.push(`<span class="sx-src-card" title="Anything that matches its mandate">${ICON_MANDATE}<span class="sx-src-name">Mandate</span></span>`);
    return `<span class="sx-src-cards">${cards.join("")}</span>`;
  }

  // ---------------------------------------------------------------------------
  // Arbitration (docs/AGENTS_BOARDS_DESIGN.md): when Relay cannot tell which of
  // the joiner's boards covers the same work, the joiner picks what syncs and
  // the people on the board confirm it. Each side sees exactly what the other
  // commits before anything syncs.

  /** Source cards, inline, for one list of sources. */
  function sourceChips(sources) {
    return list(sources)
      .map((source) => {
        const { label, text } = sourceText(source);
        return `<span class="sx-src-card" title="${esc(`${label} ${text}`)}">${sourceIcon(source)}<span class="sx-src-name">${esc(text)}</span></span>`;
      })
      .join("");
  }

  /**
   * The joiner's draft: which of their boards sync, and which of each board's
   * repositories. Starts from the boards that share a repository with the
   * shared board, with only those repositories picked.
   */
  function mappingDraftFor(invite, ctx) {
    const drafts = ctx?.mappingDrafts instanceof Map ? ctx.mappingDrafts : new Map();
    const existing = drafts.get(invite.boardId);
    if (existing) return existing;
    const arbitration = invite.arbitration || {};
    const shared = new Set(list(invite.sources).map((source) => source.key));
    const picks = new Map();
    const proposed = list(arbitration.picks);
    if (proposed.length) {
      for (const pick of proposed) picks.set(pick.boardId, new Set(list(pick.sources).map((source) => source.key)));
    } else {
      for (const candidate of list(arbitration.candidates)) {
        if (!candidate.overlaps) continue;
        picks.set(candidate.boardId, new Set(list(candidate.sources).filter((source) => shared.has(source.key)).map((source) => source.key)));
      }
    }
    const draft = { picks, history: arbitration.history === "fresh" ? "fresh" : "merge", note: arbitration.note || "", editing: arbitration.status !== "proposed" };
    drafts.set(invite.boardId, draft);
    return draft;
  }

  function othersOn(invite) {
    const names = list(invite.people).filter((person) => !person.you && person.state === "active").map((person) => person.name || "Someone");
    if (!names.length) return "the people on it";
    return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  }

  /** What the joiner proposed, as the people on the board will see it. */
  function proposalSummaryHtml(picks, history, viewer) {
    if (!list(picks).length) return `<p class="sx-invite-text">${viewer === "joiner" ? "None of your boards" : "None of their boards"}: nothing from before is brought across.</p>`;
    return `<ul class="sx-map-summary">${list(picks)
      .map((pick) => {
        const keeps = list(pick.keeps).filter((source) => source.kind !== "folder");
        const whole = !keeps.length;
        return `<li><span class="sx-strong">${esc(pick.name)}</span>${whole ? ` <span class="sx-meta">· the whole board${history === "fresh" ? ", without its posts" : ", with its posts"}</span>` : ` <span class="sx-meta">· split: only part of it</span>`}
          <div class="sx-map-line"><span class="sx-label">Syncs</span>${sourceChips(list(pick.sources).filter((source) => source.kind !== "folder")) || '<span class="sx-meta">its mandate</span>'}</div>
          ${whole ? "" : `<div class="sx-map-line"><span class="sx-label">Stays private</span>${sourceChips(keeps)}</div>`}</li>`;
      })
      .join("")}</ul>`;
  }

  /** On an invite the joiner accepted: choose what syncs, or wait for the board to confirm. */
  function arbitrationInviteHtml(invite, ctx) {
    const arbitration = invite.arbitration || {};
    const id = invite.boardId;
    const key = `mapping:${id}`;
    const draft = mappingDraftFor(invite, ctx);
    const who = othersOn(invite);
    const sentBack = arbitration.reason
      ? `<div class="sx-callout warn"><p class="sx-callout-head">${esc(arbitration.answeredBy || "Someone on the board")} sent it back</p><p class="sx-callout-text">${esc(arbitration.reason)}</p></div>`
      : "";
    if (arbitration.status === "proposed" && !draft.editing) {
      return `<div class="sx-map" data-sx-map="${esc(id)}">
        <p class="sx-callout-head">Waiting for ${esc(who)} to confirm</p>
        <p class="sx-invite-text">They see exactly this, and nothing syncs until one of them confirms it.</p>
        ${proposalSummaryHtml(arbitration.picks, arbitration.history, "joiner")}
        ${arbitration.note ? `<p class="sx-meta">Your note: ${esc(arbitration.note)}</p>` : ""}
        <div class="sx-actions"><button type="button" class="sx-btn" data-sx-map-change="${esc(id)}">Change it</button>
        <button type="button" class="sx-btn quiet" data-sx-answer="decline" data-sx-answer-board="${esc(id)}"${busy(ctx, `answer:${id}`)}>Decline</button>${errorLine(ctx, key)}</div>
      </div>`;
    }
    const shared = new Set(list(invite.sources).map((source) => source.key));
    const candidates = list(arbitration.candidates);
    const rows = candidates
      .map((candidate) => {
        const picked = draft.picks.get(candidate.boardId);
        const sources = list(candidate.sources);
        const repos = sources.filter((source) => source.kind !== "folder");
        const sourceRows = picked && repos.length > 1
          ? `<div class="sx-map-sources">${repos
              .map((source) => `<label class="sx-pick-row"><input type="checkbox" data-sx-map-source="${esc(source.key)}" data-sx-map-board="${esc(candidate.boardId)}" data-sx-map-invite="${esc(id)}"${picked.has(source.key) ? " checked" : ""} /><span class="sx-pick-name">${esc(sourceText(source).text)}</span>${shared.has(source.key) ? '<span class="sx-meta">also on this board</span>' : '<span class="sx-meta">not on this board yet: syncing it adds it</span>'}</label>`)
              .join("")}</div>`
          : "";
        return `<li class="sx-map-candidate${picked ? " on" : ""}">
          <label class="sx-pick-row"><input type="checkbox" data-sx-map-pick="${esc(candidate.boardId)}" data-sx-map-invite="${esc(id)}"${picked ? " checked" : ""} /><span class="sx-pick-name">${esc(candidate.name)}</span>${candidate.overlaps ? '<span class="sx-meta">shares a repository with it</span>' : ""}</label>
          <div class="sx-map-line">${sourceChips(sources) || `<span class="sx-meta">${esc(candidate.mandate ? `Mandate: ${clipText(candidate.mandate, 120)}` : "No repository")}</span>`}</div>
          ${sourceRows}
        </li>`;
      })
      .join("");
    const pickedCount = [...draft.picks.values()].length;
    const label = ctx?.pending?.has?.(key) ? "Sending…" : pickedCount ? `Propose to ${who}` : "Join without any of my boards";
    return `<div class="sx-map" data-sx-map="${esc(id)}">
      ${sentBack}
      <p class="sx-callout-head">Choose what syncs</p>
      <p class="sx-invite-text">Relay couldn't tell on its own which of your boards covers the same work as this one, which covers ${sourceChips(list(invite.sources).filter((source) => source.kind !== "folder")) || "what its mandate says"}. Pick each of your boards that does. A board that also covers other work can be split: only the repositories you pick sync, the rest stay private to you. ${esc(who)} will see exactly what you pick and confirm it before anything syncs.</p>
      <ul class="sx-map-candidates">${rows || '<li class="sx-meta">You have no boards of your own to bring.</li>'}</ul>
      ${pickedCount ? `<label class="sx-pick-row"><input type="checkbox" data-sx-map-history="${esc(id)}"${draft.history === "merge" ? " checked" : ""} /><span class="sx-pick-name">Bring the posts of boards I sync whole</span><span class="sx-meta">a split board keeps its posts</span></label>` : ""}
      <label class="sx-field">Note for ${esc(who)} (optional)<input class="cv-input" data-sx-map-note="${esc(id)}" maxlength="1000" value="${esc(draft.note)}" placeholder="For example: my folder holds both the app and the API" /></label>
      <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-map-propose="${esc(id)}"${busy(ctx, key)}>${esc(label)}</button>
      <button type="button" class="sx-btn quiet" data-sx-answer="decline" data-sx-answer-board="${esc(id)}"${busy(ctx, `answer:${id}`)}>Decline</button>${errorLine(ctx, key)}</div>
    </div>`;
  }

  /** On a board: someone joining proposed what they sync, or is still choosing. */
  function arbitrationReviewHtml(board, ctx) {
    const items = list(board.arbitrations);
    if (!items.length) return "";
    return items
      .map((item) => {
        const key = `review:${item.userId}`;
        if (item.status !== "proposed") {
          return `<div class="sx-callout sx-map-review" role="status"><p class="sx-callout-head">${esc(item.name)} accepted and is choosing what syncs</p>
            <p class="sx-callout-text">Relay couldn't match their boards to this one on its own, so they pick which of theirs covers the same work. You'll see exactly what they pick and confirm it here.${item.reason ? ` ${esc(item.answeredBy || "Someone")} sent their last proposal back: "${esc(item.reason)}"` : ""}</p></div>`;
        }
        const rejecting = ctx?.rejecting === item.userId;
        return `<div class="sx-callout warn sx-map-review" role="status" data-sx-review="${esc(item.userId)}">
          <p class="sx-callout-head">${esc(item.name)} wants to join and sync this</p>
          <p class="sx-callout-text">Check it is the same work. Confirming syncs it both ways: you see their sessions' posts, uncommitted files and notes on what syncs, and they see this board's.</p>
          ${proposalSummaryHtml(item.picks, item.history, "board")}
          ${item.note ? `<p class="sx-meta">Their note: ${esc(item.note)}</p>` : ""}
          ${rejecting
            ? `<label class="sx-field">What should they change?<input class="cv-input" data-sx-review-reason="${esc(item.userId)}" maxlength="1000" placeholder="For example: only the API repository, not the web app" /></label>
              <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-review-reject-send="${esc(item.userId)}" data-sx-review-board="${esc(board.boardId)}"${busy(ctx, key)}>Send it back</button><button type="button" class="sx-btn quiet" data-sx-review-reject-cancel>Cancel</button>${errorLine(ctx, key)}</div>`
            : `<div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-review-confirm="${esc(item.userId)}" data-sx-review-board="${esc(board.boardId)}"${busy(ctx, key)}>${ctx?.pending?.has?.(key) ? "Confirming…" : "Confirm"}</button><button type="button" class="sx-btn" data-sx-review-reject="${esc(item.userId)}">Send it back</button>${errorLine(ctx, key)}</div>`}
        </div>`;
      })
      .join("");
  }

  /** An invitation: everything joining shares, said before the person answers. */
  function inviteCardHtml(invite, ctx) {
    const id = invite.boardId;
    const key = `answer:${id}`;
    const merges = list(invite.mergesWith);
    const people = list(invite.people).filter((person) => !person.you);
    const sources = sourcesHtml({ ...invite, key: "" });
    const mergeText = merges.length
      ? `<p class="sx-invite-text">Your ${merges.length === 1 ? "board" : "boards"} ${merges.map((board) => `<span class="sx-strong">${esc(board.name)}</span>`).join(", ")} ${merges.length === 1 ? "covers" : "cover"} the same work. Accepting merges ${merges.length === 1 ? "it" : "them"} into this board: everything already posted there becomes visible to everyone on it. Start fresh joins without bringing ${merges.length === 1 ? "it" : "them"} across: ${merges.length === 1 ? "its" : "their"} posts stay private to you.</p>`
      : `<p class="sx-invite-text">None of your boards obviously covers the same work. If you accept and have boards of your own, you choose which of them (if any) sync with it, and ${esc(othersOn(invite))} confirm what you pick.</p>`;
    return `<li class="sx-invite" data-sx-invite-card="${esc(id)}">
      <p class="sx-invite-head"><span class="sx-strong">${esc(invite.invitedBy || "Someone")}</span> invited you to <span class="sx-strong">${esc(invite.name)}</span>${invite.invitedAt ? ` <span class="sx-meta">· ${esc(relativeTime(invite.invitedAt, ctx?.now))}</span>` : ""}</p>
      ${sources}
      ${String(invite.mandate || "").trim() ? `<div class="sx-text-block"><span class="sx-label">Mandate</span><p class="sx-text-body">${esc(invite.mandate)}</p></div>` : ""}
      ${people.length ? `<p class="sx-meta">On it: ${esc(people.map((person) => (person.state === "invited" ? `${person.name} (invited)` : person.name)).join(", "))}</p>` : ""}
      <div class="sx-callout warn"><p class="sx-callout-head">Joining shares everything, both ways</p>
        <p class="sx-callout-text">A shared board is fully synced between everyone on it. They see what your sessions post here, the files your sessions have changed and not committed, your folder paths and branch names, your session titles, and every note between sessions. You see the same of theirs. Nothing shared can be taken back: leaving only stops what comes after.</p></div>
      ${invite.arbitration ? arbitrationInviteHtml(invite, ctx) : `${mergeText}
      <div class="sx-actions">
        <button type="button" class="sx-btn primary" data-sx-answer="accept" data-sx-answer-board="${esc(id)}"${busy(ctx, key)}>Accept</button>
        ${merges.length ? `<button type="button" class="sx-btn" data-sx-answer="fresh" data-sx-answer-board="${esc(id)}"${busy(ctx, key)}>Start fresh</button>` : ""}
        <button type="button" class="sx-btn quiet" data-sx-answer="decline" data-sx-answer-board="${esc(id)}"${busy(ctx, key)}>Decline</button>
        ${errorLine(ctx, key)}
      </div>`}
    </li>`;
  }

  function invitesHtml(invites, ctx) {
    const items = list(invites);
    if (!items.length) return "";
    return `<section class="sx-invites" aria-label="Invitations"><p class="sx-rail-label">${items.length === 1 ? "An invitation" : `${items.length} invitations`}</p><ul>${items.map((invite) => inviteCardHtml(invite, ctx)).join("")}</ul></section>`;
  }

  /** New board: for a whole organisation, or a name and a mandate saying what belongs on it. */
  function newBoardHtml(ctx) {
    const draft = ctx?.createDraft || {};
    const org = draft.mode === "org";
    const length = String(draft.mandate || "").trim().length;
    const modes = `<div class="sx-actions" role="radiogroup" aria-label="What the board covers"><button type="button" role="radio" aria-checked="${org}" class="sx-btn${org ? " primary" : " quiet"}" data-sx-create-mode="org">A whole organisation</button><button type="button" role="radio" aria-checked="${!org}" class="sx-btn${org ? " quiet" : " primary"}" data-sx-create-mode="mandate">A mandate</button></div>`;
    const fields = org
      ? `<label class="sx-field">Organisation<input class="cv-input" data-sx-create-org maxlength="300" placeholder="For example: sendrelays or github.com/sendrelays" value="${esc(draft.org || "")}" /></label>
      <p class="sx-meta">Every repository under it that you work in lands here, including ones you clone later. Your boards for its repositories become this one; a board that also covers work outside it stays as it is, and so does a board that names one of its repositories.</p>
      <label class="sx-field">Name (optional)<input class="cv-input" data-sx-create-name maxlength="120" placeholder="The organisation's name" value="${esc(draft.name || "")}" /></label>`
      : `<label class="sx-field">Name<input class="cv-input" data-sx-create-name maxlength="120" placeholder="For example: Product thinking" value="${esc(draft.name || "")}" /></label>
      <label class="sx-field">Mandate<textarea class="cv-input" data-sx-create-mandate rows="5" maxlength="4000" placeholder="For example: ideas and decisions about onboarding, pricing and how we explain the product. Not code changes.">${esc(draft.mandate || "")}</textarea></label>
      <p class="sx-meta" data-sx-create-count>${length < 20 ? `At least 20 characters (${length} so far).` : "Your agents read this before they post here."}</p>`;
    return `<section class="sx-new-board">
      <h2 class="sx-view-title">New board</h2>
      <p class="sx-note-text">Your repositories get a board each by themselves. Make one here for a whole organisation, so all of its repositories share one board, or for work that isn't tied to a repository: its mandate says what belongs on it, and your agents post matching work here from any project. You can share it with your contacts once it exists.</p>
      ${modes}
      ${fields}
      <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-create-save${busy(ctx, "create")}>${ctx?.pending?.has?.("create") ? "Creating…" : "Create board"}</button><button type="button" class="sx-btn quiet" data-sx-create-cancel>Cancel</button>${errorLine(ctx, "create")}</div>
    </section>`;
  }

  function boardHeaderHtml(board, ctx) {
    if (ctx?.editingBoard) {
      const draft = ctx.boardDraft || { name: board.name, endeavour: board.endeavour };
      return `<div class="sx-board-edit">
        <label>Board name<input class="cv-input" data-sx-board-name maxlength="120" value="${esc(draft.name || "")}" /></label>
        <label>Endeavour (a group for related boards)<input class="cv-input" data-sx-board-endeavour maxlength="120" placeholder="For example: Relay" value="${esc(draft.endeavour || "")}" /></label>
        <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-board-save="${esc(board.boardId)}"${busy(ctx, "board")}>${ctx?.pending?.has?.("board") ? "Saving…" : "Save"}</button><button type="button" class="sx-btn quiet" data-sx-board-cancel>Cancel</button>${errorLine(ctx, "board")}</div>
      </div>`;
    }
    const open = aboutOpen(ctx);
    const controls = boardControls(board, ctx);
    const others = activePeople(board).filter((person) => !person.you).map((person) => person.name || "Someone");
    const withLine = others.length ? `With ${others.length > 1 ? `${others.slice(0, -1).join(", ")} and ${others.at(-1)}` : others[0]}` : "";
    const meta = [board.endeavour || "", withLine].filter(Boolean).join(" · ");
    return `<div class="sx-board-head">
      <div class="sx-board-title-row">
        <h2 class="sx-view-title">${esc(board.name)}</h2>
        ${sourceCardsHtml(board)}
        <span class="sx-head-actions"><button type="button" class="sx-btn quiet${open ? " on" : ""}" data-sx-about-toggle aria-expanded="${open}">${open ? "Done" : "Edit"}</button>${controls.buttons}</span>
      </div>
      ${meta ? `<p class="sx-meta">${esc(meta)}</p>` : ""}
      ${errorLine(ctx, "board")}
      ${controls.below}
    </div>`;
  }

  /** The Edit panel is open while the person asked for it or is editing something in it. */
  function aboutOpen(ctx) {
    return Boolean(ctx?.aboutOpen || ctx?.editing);
  }

  /** A board turned off or left: still listed and readable, not followed by any agent of this person's. */
  function inactiveBannerHtml(board, ctx) {
    if (board.inactive === "disabled") {
      const when = board.disabledAt ? ` ${relativeTime(board.disabledAt, ctx?.now)}` : "";
      return `<div class="sx-callout sx-off" role="status">
        <p class="sx-callout-head">This board is turned off</p>
        <p class="sx-callout-text">You turned it off${esc(when)}. Your agents don't read from it or post to it, and sessions in its repository get no board until you turn it back on. Everything on it is still here.</p>
        <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-enable="${esc(board.boardId)}"${busy(ctx, "enable")}>${ctx?.pending?.has?.("enable") ? "Turning on…" : "Turn it back on"}</button>${errorLine(ctx, "enable")}</div>
      </div>`;
    }
    if (board.inactive === "left") {
      const when = board.leftAt ? ` ${relativeTime(board.leftAt, ctx?.now)}` : "";
      return `<div class="sx-callout sx-off" role="status">
        <p class="sx-callout-head">You left this board</p>
        <p class="sx-callout-text">You left${esc(when)}. This is what was on it until then. Your agents no longer read from it or post to it; to come back, ask someone on it to invite you again.</p>
      </div>`;
    }
    return "";
  }

  function boardHtml(detail, ctx) {
    const board = detail.board || {};
    if (ctx?.session) return `<div class="sx-board" data-sx-board="${esc(board.boardId)}">${sessionDetailHtml(detail, ctx.session, ctx)}</div>`;
    const all = Boolean(ctx?.showAll);
    const items = boardFeed(detail, { significantOnly: !all });
    const posts = list(detail.posts);
    const routine = posts.filter((post) => !isSignificant(post)).length;
    const filter = all
      ? `<p class="sx-feed-filter">Showing every post. <button type="button" class="sx-inline-link" data-sx-show-all="0">Show only what's worth reading</button></p>`
      : routine
        ? `<p class="sx-feed-filter">Showing decisions, findings, questions and finished work. ${esc(plural(routine, "routine update"))} hidden. <button type="button" class="sx-inline-link" data-sx-show-all="1">Show all</button></p>`
        : "";
    let feed;
    if (items.length) feed = `<ol class="sx-feed">${items.map((item) => (item.kind === "thread" ? threadCardHtml(item, ctx, board.key) : postCardHtml(item, ctx, board.key))).join("")}</ol>`;
    else if (posts.length) feed = `<p class="sx-none">Nothing to flag yet: no decisions, findings, questions or finished work among the latest posts.</p>`;
    else feed = "";
    return `<div class="sx-board" data-sx-board="${esc(board.boardId)}">
      ${boardHeaderHtml(board, ctx)}
      ${termsBannerHtml(board, ctx)}
      ${arbitrationReviewHtml(board, ctx)}
      ${inactiveBannerHtml(board, ctx)}
      ${aboutOpen(ctx) ? `<div class="sx-board-about">
        ${board.inactive === "left" ? "" : `<div class="sx-text-head"><span class="sx-label">Name</span><button type="button" class="sx-btn quiet" data-sx-board-edit>Rename</button></div>`}
        ${textBlockHtml(board, ctx, "mandate")}
        ${textBlockHtml(board, ctx, "note")}
        ${peopleHtml(board)}
      </div>` : ""}
      ${filter}
      ${feed}
    </div>`;
  }

  function messageHtml(text, { retry = false, tone = "" } = {}) {
    return `<div class="sx-message${tone ? ` ${tone}` : ""}"><p>${esc(text)}</p>${retry ? `<button type="button" class="sx-btn quiet" data-sx-refresh>Try again</button>` : ""}</div>`;
  }

  return {
    UNBOARDED, esc,
    providerLabel, stateLabel, stateTone, reasonLabel, saidVerb, receiptLadder, receiptReached, clipText, noteHumanLine,
    authorityLabel, responseLabel, alertReason, hasHiddenDirective, endeavourLabel, intentStateLabel, closeReasonLabel,
    proofLinks, overviewCounts, relativeTime, clockTime, dirtySummary,
    postLabel, threadStatus, boardFeed, defaultBoardId, isSignificant,
    railHtml, headerHtml, freshHtml, emptyHtml, boardHtml, sessionDetailHtml, postHtml, messageHtml,
    sourcesHtml, invitesHtml, newBoardHtml, inviteListHtml, inviteActionsHtml, arbitrationReviewHtml,
  };
});
