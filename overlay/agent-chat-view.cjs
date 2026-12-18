(function (root, factory) {
  const base = typeof module === "object" && module.exports ? require("./auto-execute-view.cjs") : root.RelayAutoExecuteView;
  const api = factory(base);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.RelayAgentChatView = api;
})(globalThis, function (AE) {
  "use strict";
  // The chats people you cover have with your agent (docs/AUTO_EXECUTE.md,
  // "Chat"; the approved canvas "Chat to my agent", 2026-12-18, whose frames
  // are the spec): the inbox row (4b) and reading along (4c).
  //
  // Builders are pure, like auto-execute-view.cjs: they take the API's shapes
  // (packages/shared/src/agent-chat.ts) and return markup. inbox.html owns the
  // state, the calls and the clicks (data-ac-* attributes). Every string from
  // the server goes through esc(), or through ctx.md, which escapes it.

  const { esc, firstName, svg, ICON, btn, stepRowHtml, clock, clockAmPm, formatTokens, formatUsd, formatDuration, totalTokens, costOf, appLabel } = AE;
  const list = (value) => (Array.isArray(value) ? value : []);
  const ACTIVE = ["working", "needs_you", "limit"];
  const PULSE = '<path d="M1.5 8.5h3l1.5-4 3 8 1.5-4h4"/>';
  const TURN = '<path d="M4 3v5a2 2 0 002 2h6M9.5 7.5L12 10l-2.5 2.5"/>';
  const FILE = '<path d="M4 2h5l3 3v9H4z"/><path d="M9 2v3h3"/>';
  const LINK = '<path d="M6 3.5h6.5V10M12.5 3.5l-8 8"/>';

  function markHtml(size) { return `<span class="ac-mark" style="--ac-mark:${size}px" aria-hidden="true">${svg(Math.round(size * 0.58), PULSE)}</span>`; }
  function titleOf(chat) { return `${firstName(chat.guestName) || "Someone"} & your agent`; }
  function oneLine(text) { return String(text || "").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim(); }

  // --- 4b: the inbox row ------------------------------------------------------

  function rowLineHtml(chat) {
    const active = chat.active;
    const about = esc(oneLine(active?.text));
    if (active && active.state === "needs_you") return `<span class="ac-amber">Needs you</span> · ${about}`;
    if (active && active.state === "limit") return `<span class="ac-amber">Out of usage</span> · ${about}`;
    if (active) return `<span class="ac-green">Working</span> · ${about}`;
    const preview = chat.preview;
    if (!preview) return "";
    const who = preview.from === "owner" ? "You: " : preview.from === "guest" ? `${esc(firstName(chat.guestName))}: ` : "";
    return `${who}${esc(oneLine(preview.text))}`;
  }
  /** `ctx`: { time }: the list's own short time. */
  function rowHtml(chat, ctx = {}) {
    return `
      <div class="relay-row ac-row" role="button" tabindex="0" data-ac-open="${esc(chat.id)}">
        ${markHtml(32)}
        <span class="rk-body"><span class="th-top"><span class="th-party">${esc(titleOf(chat))}</span><span class="th-time">${esc(ctx.time || "")}</span></span>
          <span class="rk-line"><span class="th-title ac-line">${rowLineHtml(chat)}</span></span></span>
      </div>`;
  }

  // --- 4c: reading along --------------------------------------------------------

  function headHtml(chat, ctx = {}) {
    const today = chat.activeMsToday > 0 ? `${formatDuration(chat.activeMsToday)} today` : "";
    const sub = [chat.about, chat.paused ? "paused" : "", today].filter(Boolean).join(" · ");
    const pause = chat.permissionId ? (chat.paused
      ? btn("Resume", "accent-line", { "data-ac-pause": "off" }, { disabled: ctx.busy })
      : btn("Pause", "line", { "data-ac-pause": "on" }, { disabled: ctx.busy })) : "";
    const menu = ctx.menu ? `<div class="ac-menu" role="menu"><button type="button" role="menuitem" data-ac-edit="${esc(chat.permissionId)}">Edit what you allow</button><button type="button" role="menuitem" data-ac-usage="1">Usage of your computer</button></div>` : "";
    return `<button type="button" class="ae-back" aria-label="Back" data-ac-back="1">${ICON.back()}</button>${markHtml(26)}<span class="ae-head-copy"><span class="ae-head-title">${esc(titleOf(chat))}</span><span class="ae-head-sub">${esc(sub)}</span></span>${pause}${chat.permissionId ? `<button type="button" class="ac-more" aria-label="More options" aria-haspopup="menu" aria-expanded="${ctx.menu ? "true" : "false"}" data-ac-menu="1">${svg(15, '<circle cx="3.5" cy="8" r=".8"/><circle cx="8" cy="8" r=".8"/><circle cx="12.5" cy="8" r=".8"/>', 1.6)}</button>` : ""}${menu}`;
  }

  function attachmentsHtml(message) {
    const files = list(message.attachments);
    return files.length ? `<div class="ac-files">${files.map((file) => `<button type="button" class="ac-file" data-ac-file="${esc(file.id)}">${svg(12, FILE)}<span>${esc(file.name)}</span></button>`).join("")}</div>` : "";
  }
  function bubbleHtml(message, chat) {
    const note = message.state === "queued" ? " · up next" : message.sentNow ? " · sent now" : "";
    const body = `${message.text ? `<span class="ac-words">${esc(message.text)}</span>` : ""}${attachmentsHtml(message)}`;
    const time = clockAmPm(message.sentAt);
    if (message.mine) return `<div class="ac-msg mine"><div class="ac-bubble">${body}</div><span class="ac-when">${esc(`You · ${time}${note}`)}</span></div>`;
    return `<div class="ac-msg"><span class="ac-who">${esc(firstName(message.fromName) || firstName(chat.guestName))}<span> · ${esc(`${time}${note}`)}</span></span><div class="ac-bubble">${body}</div></div>`;
  }

  function stepsHtml(message) {
    return list(message.steps).map((step) => (step.kind === "read"
      ? `<div class="ae-step"><span class="ae-step-mark">${svg(12, TURN, 1.5)}</span><span class="ae-step-text">${esc(step.text)}</span><span class="ae-step-at">${esc(clock(step.at))}</span></div>`
      : stepRowHtml(step.text, { at: clock(step.at) }))).join("");
  }
  function artefactsHtml(message, ctx) {
    const rows = list(message.artefacts).map((item, index) => {
      if (item.kind === "link") {
        let host = item.url;
        try { host = new URL(item.url).host; } catch { /* shown as it is */ }
        return `<button type="button" class="ac-art" data-ac-link="${esc(item.url)}">${svg(14, LINK, 1.2)}<span class="ac-art-copy"><span class="ac-art-title">${esc(item.title)}</span><span class="ac-art-sub">${esc(host)}</span></span>${ICON.chevRight()}</button>`;
      }
      const files = list(item.files);
      const key = `${message.id}:${index}`;
      const open = ctx.openFiles?.has?.(key);
      return `<button type="button" class="ac-art" aria-expanded="${open ? "true" : "false"}" data-ac-changes="${esc(key)}">${svg(14, FILE, 1.2)}<span class="ac-art-copy"><span class="ac-art-title">What changed</span><span class="ac-art-sub">${esc(`${files.length} ${files.length === 1 ? "file" : "files"}`)}</span></span>${open ? ICON.chevDown() : ICON.chevRight()}</button>${open ? `<div class="ac-changes">${files.map((file) => `<span><span class="ae-mono">${esc(file.path)}</span>${file.change === "changed" ? "" : `<span class="ae-muted"> ${esc(file.change)}</span>`}</span>`).join("")}</div>` : ""}`;
    });
    return rows.length ? `<div class="ac-arts">${rows.join("")}</div>` : "";
  }

  function turnDuration(ms) {
    const seconds = Math.max(1, Math.round((Number(ms) || 0) / 1000));
    return seconds < 60 ? `${seconds} sec` : formatDuration(ms);
  }
  /** The quiet line under a finished answer (agentChatDoneLine in the shared package, in the owner's words). */
  function doneLine(message, chat) {
    const count = list(message.steps).length;
    const steps = `${count} ${count === 1 ? "step" : "steps"}`;
    const tokens = totalTokens(message.usage);
    const spent = tokens ? ` · ${formatTokens(tokens)} tokens` : "";
    if (message.state === "moved") return `${steps} done · carries on below`;
    if (message.state === "stopped") return `${!message.stoppedBy || message.stoppedBy === "owner" ? "You" : firstName(chat.guestName)} stopped it · ${steps} done${spent}`;
    if (message.state === "failed") return `Something went wrong · ${steps} done${spent}`;
    const ms = (Date.parse(message.endedAt) || 0) - (Date.parse(message.startedAt) || 0);
    return count > 1 ? `Done in ${turnDuration(ms)} · ${steps}${spent}` : `Answered in ${turnDuration(ms)}${spent}`;
  }
  function finishedHtml(message, chat, ctx) {
    const open = ctx.open?.has?.(message.id);
    const icon = message.state === "moved" ? `<span class="ac-foot-mark">${svg(11, TURN, 1.5)}</span>`
      : message.state === "done" ? `<span class="ac-foot-mark green">${ICON.check(11)}</span>`
      : `<span class="ac-foot-mark red">${ICON.cross(11)}</span>`;
    const body = [message.reply ? `<div class="ac-reply">${ctx.md ? ctx.md(message.reply) : esc(message.reply)}</div>` : "",
      message.state === "failed" && message.error ? `<span class="ae-error">${esc(message.error)}</span>` : "", artefactsHtml(message, ctx)].join("");
    const steps = stepsHtml(message);
    return `<div class="ac-card done${body ? "" : " bare"}">${body}<button type="button" class="ac-foot" aria-expanded="${open ? "true" : "false"}" data-ac-fold="${esc(message.id)}"${steps ? "" : " disabled"}>${icon}<span class="ac-foot-text">${esc(doneLine(message, chat))}</span>${steps ? svg(11, open ? '<path d="M4.5 9.5L8 6l3.5 3.5"/>' : '<path d="M4.5 6.5L8 10l3.5-3.5"/>', 1.5) : ""}</button>${open && steps ? `<div class="ae-steps ac-steps">${steps}</div>` : ""}</div>`;
  }

  function askHtml(message, ctx) {
    const hold = message.hold || {};
    const app = appLabel(message.provider);
    const busy = ctx.busyTurn === message.id;
    const button = (kind, label, look, data = {}) => btn(label, look, { "data-ac-answer": kind, "data-ac-message": message.id, ...data }, { disabled: busy });
    if (message.answer) return '<span class="ae-text muted">Your answer is on its way to the agent.</span>';
    if (hold.kind === "trust" || hold.kind === "folder") {
      return `<div class="ae-ask-box"><span class="ae-ask-title">${esc(hold.title || `${app} doesn’t trust this folder yet`)}</span>${hold.folder ? `<span class="ae-command">${esc(AE.displayFolder(hold.folder))}</span>` : ""}<span class="ae-text muted">Open Terminal in this folder, type <span class="ae-mono-inline">claude</span>, and choose <strong>Yes, proceed</strong>. The chat carries on by itself.</span></div>`;
    }
    if (hold.kind === "question") {
      return `<div class="ae-ask-box"><span class="ae-ask-title">${esc(app)} asks you</span><span class="ae-text">${esc(`“${hold.text || ""}”`)}</span><textarea class="ae-answer" rows="2" maxlength="4000" data-ac-answer-text="${esc(message.id)}" aria-label="Your answer" placeholder="Your answer"></textarea></div><div class="ae-actions">${button("answer", "Send answer", "primary")}</div>`;
    }
    const options = list(hold.options);
    const allow = options.find((option) => option.kind === "allow_once") || options.find((option) => /^allow/.test(option.kind || ""));
    const deny = options.find((option) => /^(reject|deny)/.test(option.kind || ""));
    const title = hold.command ? `${app} asks to run a command` : hold.title ? `${app} asks: ${hold.title}` : `${app} asks for permission`;
    return `<div class="ae-ask-box"><span class="ae-ask-title">${esc(title)}</span>${hold.command ? `<span class="ae-command">${esc(hold.command)}</span>` : ""}${hold.explanation ? `<span class="ae-text muted">${esc(hold.explanation)}</span>` : ""}</div><div class="ae-actions">${button("allow", "Allow once", "primary", { "data-ac-option": allow?.optionId })}${button("deny", "Deny", "line", { "data-ac-option": deny?.optionId })}</div>`;
  }
  function liveHtml(message, chat, ctx) {
    const now = ctx.now || Date.now();
    const busy = ctx.busyTurn === message.id;
    const elapsed = message.startedAt ? formatDuration(now - Date.parse(message.startedAt)) : "";
    const several = list(message.steps).length > 0;
    let tone = "green", title = several ? `Working${elapsed ? ` · ${elapsed}` : ""}` : "Thinking", extra = "";
    if (message.state === "needs_you") { tone = "amber"; title = "Needs you"; extra = askHtml(message, ctx); }
    if (message.state === "limit") {
      const at = message.resumeAt || message.hold?.resetsAt;
      tone = "amber"; title = "Out of usage";
      extra = `<span class="ae-text muted">${esc(at ? `It carries on by itself at ${clockAmPm(at)}, when your usage limit resets.` : "It carries on by itself when your usage limit resets.")}</span>`;
    }
    const doing = message.state === "working" ? stepRowHtml(message.activityDetail || message.activity || "Reading the message", { mark: "live", at: "now" }) : "";
    const tokens = totalTokens(message.usage);
    const usage = tokens ? `<span class="ae-usage">${esc(`${formatTokens(tokens)} tokens so far · about ${formatUsd(costOf(message.provider, message.usage))} at API prices`)}</span>` : "";
    const session = message.nativeSessionId ? btn("Open session", "line", { "data-ac-session": message.id }) : "";
    return `<div class="ac-card live ${tone}"><div class="ae-status ${tone}"><span class="ae-status-dot"></span><span class="ae-status-text">${esc(title)}</span></div><div class="ae-steps">${stepsHtml(message)}${doing}</div>${extra}${usage}<div class="ae-actions">${btn("Stop", "danger", { "data-ac-stop": message.id }, { icon: ICON.stop(), disabled: busy })}${session}</div>${ctx.turnError?.id === message.id ? `<span class="ae-error">${esc(ctx.turnError.text)}</span>` : ""}</div>`;
  }
  /** Nothing can start: the computer is off, or you paused it. */
  function waitingHtml(chat) {
    if (chat.paused) return `<div class="ac-card live muted"><div class="ae-status muted"><span class="ae-status-dot"></span><span class="ae-status-text">You paused this</span></div><span class="ae-text muted">New messages wait until you resume it.</span></div>`;
    if (chat.online) return "";
    const since = chat.offSince ? ` It’s been off since ${AE.sameDay(AE.dateOf(chat.offSince), new Date()) ? clockAmPm(chat.offSince) : `${AE.dayMonth(chat.offSince)}, ${clockAmPm(chat.offSince)}`}.` : "";
    return `<div class="ac-card live muted"><div class="ae-status muted"><span class="ae-status-dot"></span><span class="ae-status-text">${esc(`Waiting for your ${chat.computer}`)}</span></div><span class="ae-text muted">${esc(`The agent starts when your ${chat.computer} is back.${since}`)}</span></div>`;
  }

  function dayWords(value, now) {
    const date = AE.dateOf(value);
    if (!date) return "";
    const today = new Date(now);
    if (AE.sameDay(date, today)) return "Today";
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    return AE.sameDay(date, yesterday) ? "Yesterday" : AE.dayMonth(value);
  }
  /** `ctx`: { now, md, open, openFiles, busyTurn, turnError }. */
  function historyHtml(detail, ctx = {}) {
    const { chat } = detail;
    const messages = list(detail.messages);
    const now = ctx.now || Date.now();
    const parts = [];
    if (detail.hasMore) parts.push(`<button type="button" class="ae-link left ac-earlier" data-ac-earlier="1">Earlier messages</button>`);
    // Days show only once the chat spans more than today.
    const days = new Set(messages.map((message) => AE.dayKey(message.sentAt)));
    const showDays = days.size > 1 || (messages.length > 0 && !AE.sameDay(AE.dateOf(messages[0].sentAt), new Date(now)));
    let day = "";
    let working = false;
    let queued = false;
    for (const message of messages) {
      const key = AE.dayKey(message.sentAt);
      if (showDays && key !== day) { day = key; parts.push(`<div class="ac-day">${esc(dayWords(message.sentAt, now))}</div>`); }
      parts.push(bubbleHtml(message, chat));
      if (message.state === "queued") queued = true;
      else if (ACTIVE.includes(message.state)) { working = true; parts.push(liveHtml(message, chat, ctx)); }
      else parts.push(finishedHtml(message, chat, ctx));
    }
    if (queued && !working) parts.push(waitingHtml(chat));
    return parts.join("");
  }
  function composerNote(chat) { return `${firstName(chat.guestName) || "They"} and the agent both see what you write.`; }

  return { titleOf, rowHtml, headHtml, historyHtml, composerNote, doneLine, ACTIVE };
});
