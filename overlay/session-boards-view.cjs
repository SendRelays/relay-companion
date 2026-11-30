(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.RelaySessionsView = api;
})(globalThis, function () {
  "use strict";
  // The Sessions tab (docs/CLOUD_SESSION_RELAY_PLAN.md, section 11): the
  // person's own Claude Code and Codex sessions, local and cloud, on their
  // boards. A port of the website's console (apps/web/src/lib/session-boards.ts
  // and apps/web/src/app/app/sessions/*) into plain HTML strings for the pill.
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
  function sectionTitle(title, count, aside = "") {
    return `<div class="sx-section-head"><h2>${esc(title)}${count === undefined ? "" : `<span class="sx-count">${Number(count) || 0}</span>`}</h2>${aside}</div>`;
  }
  function eyebrow(text) { return `<p class="sx-eyebrow">${esc(text)}</p>`; }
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
    if (session.state === "ended") return "";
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

  function sessionCardHtml(session, ctx, { showBoard = false, detailed = false } = {}) {
    const ended = session.state === "ended";
    const intents = list(session.intents);
    const dirty = list(session.dirtyFiles);
    return `<article class="sx-card${ended ? " ended" : ""}" data-sx-member="${esc(session.memberId)}">
      <header class="sx-card-head">${dot(session.state)}<h3>${esc(session.label)}</h3>${providerBadge(session.provider, session.placement)}<span class="sx-when" title="${esc(session.lastActivityAt)}">${esc(relativeTime(session.lastActivityAt, ctx?.now))}</span></header>
      <div class="sx-chips">${stateBadge(session.state)}${list(session.reasons).map((reason) => chip(esc(reasonLabel(reason)), reason === "failed" ? "bad" : "warn")).join("")}${showBoard && session.boardId ? `<button type="button" class="sx-board-link" data-sx-open="${esc(session.boardId)}">${esc(session.boardName || "Board")}</button>` : ""}</div>
      ${observedLineHtml(session, false, ctx?.now)}
      ${session.overviewLine ? `<p class="sx-said">${esc(session.overviewLine)}</p>` : `<p class="sx-said none">No overview line posted yet.</p>`}
      ${session.pendingQuestion ? pendingQuestionHtml(session.pendingQuestion) : ""}
      ${ended ? `<p class="sx-obs">ended ${esc(relativeTime(session.endedAt || session.lastActivityAt, ctx?.now))}${session.endedReason ? ` · ${esc(session.endedReason)}` : ""}</p>` : ""}
      ${intents.length ? `<ul class="sx-intents">${intents.map((intent) => intentHtml(intent, ctx, { releasable: !ended })).join("")}</ul>` : ""}
      ${overlapsHtml(session.overlaps)}
      ${detailed && list(session.editedFiles).length ? labelled("Changed by this session", session.editedFiles, 20) : ""}
      ${detailed && dirty.length ? details(ctx, `dirty:${session.memberId}`, `Uncommitted files in ${session.sharesCheckout ? "the shared checkout" : "the checkout"} (${dirtySummary(session, ctx?.now)?.shownOfTotal})`, `<div class="sx-details-body">${monoList(dirty, 50, session.dirtyCount)}</div>`) : ""}
      ${detailed && session.aiSessionId ? `<p class="sx-obs faint sx-break">${esc(session.aiSessionId)}</p>` : ""}
      ${sessionActionsHtml(session, ctx)}
    </article>`;
  }

  // ---------------------------------------------------------------------------
  // Notes: the between-sessions trail

  function receiptHtml(note) {
    const receipt = note.receipt || {};
    const steps = receiptLadder(receipt).map((step, index) => `${index ? `<span class="sx-rung-line${step.done ? " done" : ""}" aria-hidden="true"></span>` : ""}<span class="sx-rung${step.done ? " done" : ""}"><span class="sx-rung-dot" aria-hidden="true"></span>${esc(step.label)}<span class="sx-sr">${step.done ? " (reached)" : " (not yet)"}</span></span>`).join("");
    return `<div class="sx-receipt"><div class="sx-ladder" role="list" aria-label="Receipt">${steps}<span class="sx-obs">target ${esc(stateLabel(receipt.targetState).toLowerCase())}</span>${receipt.escalated ? chip("Escalated to you", "bad") : ""}</div>
      ${receipt.wake ? `<p class="sx-wake">${esc(receipt.wake)}</p>` : ""}</div>`;
  }

  function noteHtml(note, ctx, { alert = false } = {}) {
    const line = noteHumanLine(note);
    const urgent = note.delivery === "urgent";
    const tone = note.authority === "person" ? "good" : note.authority === "peer_advisory" ? "warn" : "neutral";
    const agent = `<pre class="sx-agent-text">${esc(note.message)}</pre><p class="sx-obs">turn ${Number(note.turnNumber) || 0} of ${Number(note.maxTurns) || 0} · ${esc(note.state)}</p>`;
    return `<li class="sx-note${alert || urgent ? " loud" : ""}">
      ${alert ? `<p class="sx-alert-reason">${esc(alertReason(note))}</p>` : ""}
      <div class="sx-note-head"><span class="sx-strong">${esc(note.from)}</span><span class="sx-arrow" aria-label="to">→</span><span class="sx-strong">${esc(note.to || "an ended session")}</span>${urgent ? chip("Urgent stop", "bad") : chip("Note")}${chip(esc(authorityLabel(note.authority)), tone)}<span class="sx-when" title="${esc(note.createdAt)}">${esc(relativeTime(note.createdAt, ctx?.now))}</span></div>
      <p class="sx-note-line">${esc(line.text)}${line.fromAgentText ? `<span class="sx-muted"> (no human line; start of the agent text)</span>` : ""}</p>
      ${hasHiddenDirective(note) ? `<p class="sx-directive" role="alert">The agent text carries a directive the human line doesn’t mention. Read it before you act on this.</p>` : ""}
      ${labelled("Paths", note.paths, 6)}
      ${receiptHtml(note)}
      ${note.response ? `<p class="sx-response"><span class="sx-strong">${esc(responseLabel(note.response))}</span>${note.responseText ? `: ${esc(note.responseText)}` : ""}${note.answeredAt ? ` <span class="sx-obs">${esc(relativeTime(note.answeredAt, ctx?.now))}</span>` : ""}</p>` : ""}
      ${details(ctx, `note:${note.noteId}`, "Agent text", agent)}
    </li>`;
  }

  // ---------------------------------------------------------------------------
  // Posts and threads

  const NATURE_TONE = { event: "good", question: "warn" };
  function postHtml(post, ctx, boardKey) {
    return `<li class="sx-post" id="sx-post-${esc(post.postId)}">
      <div class="sx-post-head">${chip(esc(post.nature), NATURE_TONE[post.nature] || "neutral")}${post.stateChange ? chip(esc(post.stateChange)) : ""}<span class="sx-strong">${esc(post.by)}</span><span class="sx-when" title="${esc(post.createdAt)}">${esc(relativeTime(post.createdAt, ctx?.now))}</span></div>
      <p class="sx-post-title">${esc(post.title)}</p>
      ${post.overviewLine ? `<p class="sx-meta">Overview line: ${esc(post.overviewLine)}</p>` : ""}
      ${post.forHuman ? `<p class="sx-post-body">${esc(post.forHuman)}</p>` : ""}
      ${proofLinksHtml(post, boardKey)}
      ${post.forAgent ? details(ctx, `post:${post.postId}`, "Agent detail", `<pre class="sx-agent-text">${esc(post.forAgent)}</pre>`) : ""}
    </li>`;
  }

  function threadHtml(thread, ctx, resolved = false) {
    return `<li class="sx-thread${resolved ? " resolved" : ""}">
      <div class="sx-thread-head"><p class="sx-thread-title">${esc(thread.title)}</p>${resolved ? "" : chip(esc(thread.status), "good")}</div>
      ${thread.summary ? `<p class="sx-thread-summary">${esc(thread.summary)}</p>` : ""}
      <p class="sx-obs">${thread.by ? `${esc(thread.by)} · ` : ""}${esc(relativeTime(thread.updatedAt, ctx?.now))}</p>
    </li>`;
  }

  // ---------------------------------------------------------------------------
  // Views

  /** The boards rail: a list in the expanded app's sidebar, chips in the small card. */
  function railHtml(overview, selected, { mode = "side" } = {}) {
    const boards = list(overview?.boards);
    const unboarded = list(overview?.unboarded).length;
    const isOn = (value) => (value === null ? !selected : selected === value);
    if (mode === "chips") {
      const item = (value, inner, on) => `<button type="button" class="sx-rail-chip${on ? " on" : ""}" data-sx-open="${esc(value)}"${on ? ' aria-current="page"' : ""}>${inner}</button>`;
      return `<nav class="sx-rail-chips" aria-label="Boards">${item("", "Overview", isOn(null))}${boards.map((board) => item(board.boardId,
        `${board.live > 0 ? '<span class="sx-dot s-working" aria-hidden="true"></span>' : ""}<span class="sx-chip-name">${esc(board.name)}</span>`, isOn(board.boardId))).join("")}${unboarded ? item(UNBOARDED, `Not on a board · ${unboarded}`, isOn(UNBOARDED)) : ""}</nav>`;
    }
    const row = (value, title, detail, live, on) => `<button type="button" class="sx-rail-row${on ? " on" : ""}" data-sx-open="${esc(value)}"${on ? ' aria-current="page"' : ""}>
      <span class="sx-rail-text"><span class="sx-rail-name">${esc(title)}</span>${detail ? `<span class="sx-rail-meta">${esc(detail)}</span>` : ""}</span>
      ${live > 0 ? `<span class="sx-rail-live"><span class="sx-dot s-working" aria-hidden="true"></span>${Number(live)}</span>` : ""}
    </button>`;
    if (!overview) return `<nav class="sx-rail" aria-label="Boards">${row("", "Overview", "Now, today and notes", 0, true)}</nav>`;
    return `<nav class="sx-rail" aria-label="Boards">
      ${row("", "Overview", "Now, today and notes", 0, isOn(null))}
      ${boards.length ? `<p class="sx-rail-label">Boards</p>` : ""}
      ${boards.map((board) => row(board.boardId, board.name, `${board.endeavour ? `${board.endeavour} · ` : ""}${plural(Number(board.sessions) || 0, "session")}`, Number(board.live) || 0, isOn(board.boardId))).join("")}
      ${unboarded ? `<div class="sx-rail-rule"></div>${row(UNBOARDED, "Not on a board", plural(unboarded, "session"), 0, isOn(UNBOARDED))}` : ""}
    </nav>`;
  }

  /** Title, summary counts, freshness and the legend for observed vs declared. */
  function headerHtml(overview, ctx) {
    const counts = overviewCounts(overview);
    const stat = (label, value, warn) => `<div class="sx-stat${warn && value > 0 ? " warn" : ""}"><span class="sx-stat-n">${value}</span><span class="sx-stat-l">${esc(label)}</span></div>`;
    return `<div class="sx-top">
      <div class="sx-title-row"><div><p class="sx-kicker">Your AI sessions</p><h1 class="sx-title">Sessions</h1></div>
        <button type="button" class="sx-btn quiet" data-sx-web>Open on the website</button></div>
      <div class="sx-stats">${stat("Need you", counts.needsMe, true)}${stat("Working", counts.working)}${stat("Done today", counts.done)}${stat("Boards", counts.boards)}</div>
      <p class="sx-fresh">Updated ${esc(ctx?.fetchedAt ? clockTime(new Date(ctx.fetchedAt).toISOString()) : "…")}<span class="sx-faint"> · refreshes every few seconds while this tab is open</span>
        <button type="button" class="sx-btn quiet" data-sx-refresh>Refresh now</button>${ctx?.staleError ? `<span class="sx-error">Last refresh failed: ${esc(ctx.staleError)}</span>` : ""}</p>
      <p class="sx-legend"><span class="sx-obs">mono</span> is what Relay observed; plain text is what a session said.</p>
    </div>`;
  }

  function emptyHtml() {
    return `<section class="sx-empty"><h2>No sessions yet</h2>
      <p>Your sessions appear here when a Claude Code or Codex session using Relay checks in or posts to its board. That happens on this computer through the Relay app, or in the cloud through the Relay connector.</p></section>`;
  }

  function nowHtml(overview, ctx) {
    const now = overview.now || {};
    const needsMe = list(now.needsMe), alerts = list(now.alerts), working = list(now.working), done = list(now.done);
    const cards = (sessions) => sessions.map((session) => sessionCardHtml(session, ctx, { showBoard: true })).join("");
    return `<section class="sx-section" aria-label="Now">${sectionTitle("Now")}
      <div class="sx-now">
        <div class="sx-col">${eyebrow(`Needs you · ${needsMe.length + alerts.length}`)}
          ${needsMe.length + alerts.length === 0 ? `<p class="sx-none">Nothing is waiting on you.</p>` : ""}
          ${cards(needsMe)}
          ${alerts.length ? `<ul class="sx-notes">${alerts.map((note) => noteHtml(note, ctx, { alert: true })).join("")}</ul>` : ""}
        </div>
        <div class="sx-col">${eyebrow(`Working · ${working.length}`)}
          ${working.length ? cards(working) : `<p class="sx-none">No session is working right now.</p>`}
        </div>
        <div class="sx-col">${eyebrow(`Done · ${done.length}`)}
          ${done.length ? cards(done) : `<p class="sx-none">No session has finished today.</p>`}
        </div>
      </div></section>`;
  }

  function todayHtml(overview, ctx) {
    const keys = new Map(list(overview.boards).map((board) => [board.boardId, board.key]));
    const groups = list(overview.today);
    const postLink = (boardId, postId, text) => `<button type="button" class="sx-inline-link" data-sx-post="${esc(boardId)}" data-sx-post-id="${esc(postId || "")}">${esc(text)}</button>`;
    return `<section class="sx-section" aria-label="Today">${sectionTitle("Today")}
      <p class="sx-note-text">Since ${esc(clockTime(overview.dayStart))}. Achieved lists only posts a session labelled as events, with proof. Everything else is what a session said.</p>
      ${groups.length ? "" : `<p class="sx-none">No session has posted today.</p>`}
      ${groups.map((group) => `<div class="sx-endeavour">${eyebrow(endeavourLabel(group.endeavour))}
        ${list(group.boards).map((board) => `<article class="sx-today">
          <button type="button" class="sx-today-name" data-sx-open="${esc(board.boardId)}">${esc(board.name)}</button>
          ${list(board.achieved).length ? `<div class="sx-today-part"><p class="sx-part-label ok">Achieved</p><ul>${list(board.achieved).map((post) => `<li>
              ${postLink(board.boardId, post.postId, post.title)} <span class="sx-meta">${esc(post.by)}, ${esc(relativeTime(post.createdAt, ctx?.now))}</span> ${proofLinksHtml(post, keys.get(board.boardId))}</li>`).join("")}</ul></div>` : ""}
          ${list(board.said).length ? `<div class="sx-today-part"><p class="sx-part-label">Said</p><ul>${list(board.said).map((post) => `<li>
              <span class="sx-muted">${esc(post.by)} ${esc(saidVerb(post.nature))}: </span>${postLink(board.boardId, post.postId, post.title)}</li>`).join("")}</ul></div>` : ""}
          ${list(board.latestLines).length ? `<div class="sx-today-part"><p class="sx-part-label">Latest from each session</p><ul>${list(board.latestLines).map((line) => `<li class="sx-latest">
              ${dot(line.state)}<span><span class="sx-muted">${esc(line.by)}: </span>${postLink(board.boardId, line.postId, line.overviewLine)}</span></li>`).join("")}</ul></div>` : ""}
        </article>`).join("")}
      </div>`).join("")}
    </section>`;
  }

  function trailHtml(overview, ctx) {
    const trail = list(overview.trail);
    const notes = ctx?.trailAll ? trail : trail.slice(0, 12);
    return `<section class="sx-section" aria-label="Between sessions">${sectionTitle("Between sessions", trail.length)}
      <p class="sx-note-text">Notes your sessions sent each other, and yours to them, in the last two days.</p>
      ${trail.length ? `<ul class="sx-notes">${notes.map((note) => noteHtml(note, ctx)).join("")}</ul>` : `<p class="sx-none">No notes yet.</p>`}
      ${trail.length > notes.length ? `<button type="button" class="sx-btn quiet" data-sx-trail-all>Show all ${trail.length}</button>` : ""}
    </section>`;
  }

  // Sessions Relay only observed: they have not checked in, so there is nothing they said.
  function observedListHtml(sessions, ctx) {
    return `<ul class="sx-grid">${list(sessions).map((session) => `<li class="sx-card">
          <div class="sx-card-head">${dot(session.state === "active" ? "working" : session.state)}<h3>${esc(session.title || session.projectName || "Untitled session")}</h3>${providerBadge(session.provider, session.placement)}</div>
          <p class="sx-observed">${[esc(session.state), session.projectName ? esc(session.projectName) : "", session.repo ? `<span class="sx-break">${esc(session.repo)}</span>` : "",
            session.branch ? `⎇ ${esc(session.branch)}` : "", esc(relativeTime(session.lastActiveAt, ctx?.now))].filter(Boolean).join('<span class="sx-sep">·</span>')}</p>
          ${labelled("Changed, not committed", session.editedFiles, 5)}
        </li>`).join("")}</ul>`;
  }

  function unboardedHtml(sessions, ctx) {
    const items = list(sessions);
    return `<section class="sx-section" aria-label="Not on a board">
      <h2 class="sx-view-title">Not on a board</h2>
      <p class="sx-note-text">The Relay app sees these sessions on your computer today, but cannot tell which repository or project folder they are in, or their board is archived. Relay knows only what it observed.</p>
      ${items.length ? observedListHtml(items, ctx) : `<p class="sx-none">Every session Relay sees today is on a board.</p>`}
    </section>`;
  }

  function overviewHtml(overview, ctx) {
    if (!list(overview?.boards).length) {
      return emptyHtml() + (list(overview?.unboarded).length ? unboardedHtml(overview.unboarded, ctx) : "");
    }
    return `${nowHtml(overview, ctx)}<div class="sx-two">${todayHtml(overview, ctx)}${trailHtml(overview, ctx)}</div>`;
  }

  function boardHeaderHtml(board, ctx) {
    if (ctx?.editingBoard) {
      const draft = ctx.boardDraft || { name: board.name, endeavour: board.endeavour };
      return `<div class="sx-board-edit">
        <label>Board name<input class="cv-input" data-sx-board-name maxlength="120" value="${esc(draft.name || "")}" /></label>
        <label>Endeavour (groups boards in Today)<input class="cv-input" data-sx-board-endeavour maxlength="120" placeholder="For example: Relay" value="${esc(draft.endeavour || "")}" /></label>
        <div class="sx-actions"><button type="button" class="sx-btn primary" data-sx-board-save="${esc(board.boardId)}"${busy(ctx, "board")}>${ctx?.pending?.has?.("board") ? "Saving…" : "Save"}</button><button type="button" class="sx-btn quiet" data-sx-board-cancel>Cancel</button>${errorLine(ctx, "board")}</div>
      </div>`;
    }
    return `<div class="sx-board-head">
      <button type="button" class="gd-back" data-sx-open="" data-sx-back>‹ Overview</button>
      <p class="sx-meta">${esc(endeavourLabel(board.endeavour))}</p>
      <h2 class="sx-view-title">${esc(board.name)}</h2>
      <p class="sx-obs sx-break">${board.kind === "repo" ? "repository" : "folder"} · ${esc(String(board.key || "").replace(/^(repo|folder):/, ""))}</p>
      <div class="sx-actions"><button type="button" class="sx-btn" data-sx-board-edit>Edit name or endeavour</button>${errorLine(ctx, "board")}</div>
    </div>`;
  }

  function boardHtml(detail, ctx) {
    const sessions = list(detail.sessions);
    const live = sessions.filter((session) => session.state !== "ended");
    const tombstones = sessions.filter((session) => session.state === "ended");
    const threads = list(detail.threads);
    const open = threads.filter((thread) => thread.status !== "resolved");
    const resolved = threads.filter((thread) => thread.status === "resolved");
    const posts = list(detail.posts);
    const closed = list(detail.recentlyClosedIntents);
    const notes = list(detail.notes);
    const ordered = [...live, ...tombstones];
    const observed = list(detail.observed);
    return `<div class="sx-board" data-sx-board="${esc(detail.board.boardId)}">
      ${boardHeaderHtml(detail.board, ctx)}
      <section class="sx-section" aria-label="Sessions on this board">${sectionTitle("Sessions", live.length, tombstones.length ? `<span class="sx-meta">${tombstones.length} ended</span>` : "")}
        ${ordered.length ? `<div class="sx-grid">${ordered.map((session) => sessionCardHtml(session, ctx, { detailed: true })).join("")}</div>` : `<p class="sx-none">No session has checked in to this board in the last day.</p>`}
      </section>
      ${observed.length ? `<section class="sx-section" aria-label="Seen here, not checked in">${sectionTitle("Seen here, not checked in", observed.length)}
        <p class="sx-note-text">The Relay app sees these sessions working in this ${detail.board.kind === "repo" ? "repository" : "folder"}, but they have not checked in to the board, so Relay knows only what it observed.</p>
        ${observedListHtml(observed, ctx)}
      </section>` : ""}
      <div class="sx-board-cols">
        <section class="sx-section" aria-label="Posts">${sectionTitle("Posts", posts.length)}
          <p class="sx-note-text">Each post is a session’s own report. Only events carry proof.</p>
          ${posts.length ? `<ol class="sx-posts">${posts.map((post) => postHtml(post, ctx, detail.board.key)).join("")}</ol>` : `<p class="sx-none">No posts yet.</p>`}
        </section>
        <div class="sx-side-stack">
          <section class="sx-section" aria-label="Threads">${sectionTitle("Open threads", open.length)}
            ${open.length ? `<ul class="sx-threads">${open.map((thread) => threadHtml(thread, ctx)).join("")}</ul>` : `<p class="sx-none">No open threads.</p>`}
            ${resolved.length ? details(ctx, "resolved-threads", `Resolved threads (${resolved.length})`, `<ul class="sx-threads">${resolved.map((thread) => threadHtml(thread, ctx, true)).join("")}</ul>`) : ""}
          </section>
          <section class="sx-section" aria-label="Recently closed claims">${sectionTitle("Recently closed claims", closed.length)}
            ${closed.length ? `<ul class="sx-intents">${closed.map((intent) => intentHtml(intent, ctx, { releasable: false,
              by: intent.by ? `${intent.by} · ${intent.closeReason ? closeReasonLabel(intent.closeReason) : "closed"}` : "" })).join("")}</ul>` : `<p class="sx-none">None in the last day.</p>`}
          </section>
          <section class="sx-section" aria-label="Notes on this board">${sectionTitle("Notes", notes.length)}
            ${notes.length ? `<ul class="sx-notes">${notes.map((note) => noteHtml(note, ctx)).join("")}</ul>` : `<p class="sx-none">No notes between sessions on this board.</p>`}
          </section>
        </div>
      </div>
    </div>`;
  }

  function messageHtml(text, { retry = false, back = false, tone = "" } = {}) {
    return `<div class="sx-message${tone ? ` ${tone}` : ""}">${back ? `<button type="button" class="gd-back" data-sx-open="" data-sx-back>‹ Overview</button>` : ""}<p>${esc(text)}</p>${retry ? `<button type="button" class="sx-btn quiet" data-sx-refresh>Try again</button>` : ""}</div>`;
  }

  return {
    UNBOARDED, esc,
    providerLabel, stateLabel, stateTone, reasonLabel, saidVerb, receiptLadder, receiptReached, clipText, noteHumanLine,
    authorityLabel, responseLabel, alertReason, hasHiddenDirective, endeavourLabel, intentStateLabel, closeReasonLabel,
    proofLinks, overviewCounts, relativeTime, clockTime,
    railHtml, headerHtml, emptyHtml, overviewHtml, unboardedHtml, boardHtml, sessionCardHtml, noteHtml, postHtml, messageHtml,
  };
});
