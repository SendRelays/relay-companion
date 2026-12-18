(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.RelayAutoExecuteView = api;
})(globalThis, function () {
  "use strict";
  // Auto-execute in the pill (docs/AUTO_EXECUTE.md; the approved canvas
  // "Auto-execute: the whole flow", 2026-12-14, whose frames are the spec):
  // the line on a received Task that starts a permission (1a), the board's
  // panel (1d), Settings (1e, 3b), the two-step form (2c, 2d), the list in
  // Agents (3a), a received Task in each state (4a–4f), the notices filed to
  // the host (5c, 7a), the sender's progress (6d–6f) and usage (8c).
  //
  // Builders are pure: they take the API's shapes (packages/shared/src/
  // auto-execute.ts) and a context, and return markup. inbox.html owns the
  // state, the IPC and the clicks (data-ae-* attributes). Every string from
  // the server goes through esc().

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  const list = (value) => (Array.isArray(value) ? value : []);
  function firstName(name) { return String(name || "").trim().split(/\s+/)[0] || ""; }
  function initials(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    return ((parts[0]?.[0] || "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
  }
  // The board's and chat's own disc colours, by name.
  const AVATAR_TONES = ["#3f6f6a", "#5a6f8c", "#8a6a3e", "#6d5a8c", "#7a5a5a", "#4f6f4a"];
  function avatarTone(name) {
    let hash = 0;
    for (const ch of String(name || "")) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    return AVATAR_TONES[hash % AVATAR_TONES.length];
  }
  function avatarHtml(name, size = 20, cls = "") {
    return `<span class="ae-av${cls ? ` ${cls}` : ""}" style="--ae-av:${avatarTone(name)};--ae-av-size:${size}px" aria-hidden="true">${esc(initials(name))}</span>`;
  }
  /** "Dana", "Dana and Sven", "Dana, Sven and Leo". */
  function listNames(names, joiner = "and") {
    const items = names.filter(Boolean);
    if (items.length <= 1) return items[0] || "";
    return `${items.slice(0, -1).join(", ")} ${joiner} ${items[items.length - 1]}`;
  }

  // --- The shared words and numbers (copied from packages/shared/src/auto-execute.ts) ---

  const MODES = Object.freeze({
    claude: [
      { id: "default", label: "Ask before each step", short: "Ask before each step", detail: "Stops before every file change and command until you answer. Runs will often wait for you.", how: "it stops before every file change and command until you answer" },
      { id: "acceptEdits", label: "Accept edits", short: "Accept edits", detail: "Changes files without asking. Asks before running commands.", how: "it changes files without asking and asks before running commands" },
      { id: "auto", label: "Auto", short: "Auto mode", detail: "Claude Code decides which steps are safe and asks only about risky ones.", how: "it asks only about risky steps" },
      { id: "bypassPermissions", label: "Bypass permissions", short: "Bypass permissions", detail: "Never asks. Changes, deletes and runs anything in the folder: installs, deploys, git pushes.", how: "no step is checked" },
    ],
    codex: [
      { id: "ask", label: "Ask for approval", short: "Ask for approval", detail: "Stops before commands and changes outside the folder until you answer. Runs will often wait for you.", how: "it stops before commands and changes outside the folder until you answer" },
      { id: "guardian", label: "Approve for me", short: "Approve for me", detail: "Codex approves its own steps inside the folder and asks only about risky ones.", how: "it asks only about risky steps" },
      { id: "full", label: "Full access", short: "Full access", detail: "Never asks. Changes, deletes and runs anything: installs, deploys, git pushes.", how: "no step is checked" },
    ],
  });
  // Your usual Task permission, as Settings › Your agent names it.
  const TASK_PERMISSION_LABEL = { auto: "Auto", default: "Ask before each step", acceptEdits: "Accept edits", bypassPermissions: "Bypass permissions", full: "Full access", guardian: "Approve for me", ask: "Ask for approval" };
  function providerOf(provider) { return provider === "codex" ? "codex" : "claude"; }
  function modesOf(provider) { return MODES[providerOf(provider)]; }
  function modeOf(provider, mode) { return modesOf(provider).find((entry) => entry.id === mode) || null; }
  function modeLabel(provider, mode) { return modeOf(provider, mode)?.label || String(mode || ""); }
  function modeShort(provider, mode) { return modeOf(provider, mode)?.short || String(mode || ""); }
  function neverAsks(provider, mode) { return providerOf(provider) === "codex" ? mode === "full" : mode === "bypassPermissions"; }
  function appLabel(provider) { return providerOf(provider) === "codex" ? "Codex" : "Claude Code"; }
  function planLabel(provider) { return providerOf(provider) === "codex" ? "ChatGPT" : "Claude"; }

  function formatTokens(count) {
    const n = Math.max(0, Math.round(Number(count) || 0));
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2).replace(/\.?0+$/, "")}M`;
    if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
    return String(n);
  }
  function formatUsd(amount) { return `$${Math.max(0, Number(amount) || 0).toFixed(2)}`; }
  function formatDuration(ms) {
    const minutes = Math.max(0, Math.round((Number(ms) || 0) / 60_000));
    if (minutes < 60) return `${Math.max(1, minutes)} min`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours}h ${rest}m` : `${hours}h`;
  }
  function totalTokens(usage) {
    return (usage?.inputTokens || 0) + (usage?.outputTokens || 0) + (usage?.cacheReadTokens || 0) + (usage?.cacheWriteTokens || 0);
  }
  // An estimate at API list prices, for a provider that reports no cost (the shared table).
  const API_PRICES = { claude: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }, codex: { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 1.25 } };
  function costOf(provider, usage) {
    if (Number(usage?.costUsd) > 0) return Number(usage.costUsd);
    const price = API_PRICES[providerOf(provider)];
    return ((usage?.inputTokens || 0) * price.input + (usage?.outputTokens || 0) * price.output
      + (usage?.cacheReadTokens || 0) * price.cacheRead + (usage?.cacheWriteTokens || 0) * price.cacheWrite) / 1_000_000;
  }

  function dateOf(value) {
    const date = new Date(value || "");
    return Number.isNaN(date.getTime()) ? null : date;
  }
  /**
   * An agent's estimate of the time left (packages/shared/src/time-left.ts,
   * the same words): "about 12 min left", and once that time has passed
   * "taking longer than expected". Never zero, never "done".
   */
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
  /** "2:14" in a step's time column. */
  function clock(value) {
    const date = dateOf(value);
    if (!date) return "";
    const hours = date.getHours() % 12 || 12;
    return `${hours}:${String(date.getMinutes()).padStart(2, "0")}`;
  }
  /** "2:41 pm" in a sentence. */
  function clockAmPm(value) {
    const date = dateOf(value);
    return date ? `${clock(value)} ${date.getHours() < 12 ? "am" : "pm"}` : "";
  }
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  /** "10 Dec". */
  function dayMonth(value) {
    const date = dateOf(value);
    return date ? `${date.getDate()} ${MONTHS[date.getMonth()]}` : "";
  }
  /** "3m", "11m", "2h", "3d". */
  function shortAgo(value, now = Date.now()) {
    const date = dateOf(value);
    if (!date) return "";
    const minutes = Math.max(0, Math.round((now - date.getTime()) / 60_000));
    if (minutes < 60) return `${Math.max(1, minutes)}m`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h`;
    return `${Math.round(hours / 24)}d`;
  }
  function sameDay(a, b) { return a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  /** "joined today", "joined 12 Dec". */
  function joinedWords(value, now = Date.now()) {
    const date = dateOf(value);
    if (!date) return "";
    return sameDay(date, new Date(now)) ? "joined today" : `joined ${dayMonth(value)}`;
  }
  /** "~/code/plantpal": a home folder shortened, slashes forward. */
  function displayFolder(folder) {
    const clean = String(folder || "").replace(/\\/g, "/");
    return clean.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\/Users\/[^/]+)(?=\/|$)/, "~");
  }

  // --- Icons (the canvas's own) ---

  const svg = (size, body, width = 1.4) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON = {
    bolt: (size = 12) => svg(size, '<path d="M9 1.8L3.6 9h4l-1 5.2L12.4 7h-4z"/>'),
    check: (size = 12) => svg(size, '<path d="M3.2 8.4l3 3 6.6-6.8"/>', 1.7),
    cross: (size = 12) => svg(size, '<path d="M4 4l8 8M12 4l-8 8"/>'),
    chevDown: (size = 12) => svg(size, '<path d="M4.5 6.5L8 10l3.5-3.5"/>'),
    chevRight: (size = 11) => svg(size, '<path d="M6 3.5L10.5 8 6 12.5"/>', 1.5),
    back: () => svg(14, '<path d="M10 3.5L5.5 8l4.5 4.5"/>', 1.6),
    folder: () => svg(12, '<path d="M1.8 4.2c0-.6.5-1 1-1h3.4l1.5 1.6h5.5c.6 0 1 .4 1 1v6.4c0 .6-.4 1-1 1H2.8c-.5 0-1-.4-1-1z"/>'),
    computer: () => svg(13, '<rect x="1.8" y="2.6" width="12.4" height="8.4" rx="1.2"/><path d="M5.5 13.6h5M8 11v2.6"/>'),
    next: () => svg(12, '<path d="M3 8h10M9 4l4 4-4 4"/>', 1.6),
    warn: (size = 12) => svg(size, '<path d="M8 2.2L14.3 13H1.7z"/><path d="M8 6.4v3.2M8 11.4v.1"/>'),
    bell: () => svg(12, '<path d="M4 11V7.2a4 4 0 018 0V11l1.2 1.4H2.8z"/><path d="M6.6 14h2.8"/>'),
    pause: () => svg(11, '<path d="M5.5 3.5v9M10.5 3.5v9"/>', 1.7),
    play: () => svg(11, '<path d="M5 3.2l7.5 4.8L5 12.8z"/>'),
    stop: () => svg(11, '<rect x="4" y="4" width="8" height="8" rx="1.2"/>'),
    out: () => svg(11, '<path d="M6 3.5h6.5V10M12.5 3.5l-8 8"/>', 1.5),
    board: () => svg(12, '<rect x="2" y="2.5" width="12" height="11" rx="1.6"/><path d="M2 6h12M6 6v7.5"/>'),
  };

  const attrs = (map) => Object.entries(map).filter(([, value]) => value !== undefined && value !== null && value !== false)
    .map(([key, value]) => (value === true ? ` ${key}` : ` ${key}="${esc(value)}"`)).join("");
  function btn(label, kind, data = {}, { icon = "", disabled = false, cls = "" } = {}) {
    return `<button type="button" class="ae-btn ${kind}${cls ? ` ${cls}` : ""}"${attrs(data)}${disabled ? " disabled" : ""}>${icon}${label}</button>`;
  }
  function backHeadHtml(title, sub, data) {
    return `<div class="ae-head"><button type="button" class="ae-back" aria-label="Back"${attrs(data)}>${ICON.back()}</button><span class="ae-head-copy"><span class="ae-head-title">${esc(title)}</span>${sub ? `<span class="ae-head-sub">${esc(sub)}</span>` : ""}</span></div>`;
  }
  function switchHtml(on, data, label) {
    return `<button type="button" role="switch" class="ae-switch" aria-checked="${on ? "true" : "false"}" aria-label="${esc(label)}"${attrs(data)}><span class="ae-switch-knob"></span></button>`;
  }

  // --- Who a permission covers ---------------------------------------------------

  function principalsWords(permission) {
    const people = list(permission?.principals).filter((p) => p.kind === "person").map((p) => firstName(p.name) || "Someone");
    const boards = list(permission?.principals).filter((p) => p.kind === "board").map((p) => `everyone on ${p.name || "a board"}`);
    const words = [...people, ...boards].join(", ");
    return !boards.length && permission?.boardName ? `${words}, on ${permission.boardName}` : words;
  }
  /** "Dana, or anyone on plantpal": the people a permission lets in, for its warnings. */
  function whoWords(principals) {
    const people = list(principals).filter((p) => p.kind === "person").map((p) => firstName(p.name) || "Someone");
    const boards = list(principals).filter((p) => p.kind === "board").map((p) => `anyone on ${p.name || "a board"}`);
    if (!boards.length) return listNames(people, "or");
    return [listNames(people, "or"), listNames(boards, "or")].filter(Boolean).join(", or ");
  }
  /** The board a Task's sender shares with you, for a new permission. */
  function boardsWith(form, userId) {
    return list(form?.boards).filter((board) => list(board.members).some((member) => member.userId === userId));
  }

  // --- 1a: the line on a received Task --------------------------------------------

  function alwaysLineHtml(taskId, senderName) {
    return `<button type="button" class="ae-always" data-ae-always="${esc(taskId)}"><span class="ae-always-bolt">${ICON.bolt()}</span><span class="ae-always-text">Always execute Tasks from ${esc(firstName(senderName) || senderName || "them")}…</span>${ICON.chevRight()}</button>`;
  }

  // --- 4a–4f: a received Task's run --------------------------------------------------

  const RUN_TONE = { running: "green", held_risk: "amber", held_folder: "amber", waiting_trust: "amber", needs_you: "amber", checking: "muted", limit: "red", stopped: "red", failed: "red", done: "done" };
  function stepRowHtml(text, { mark = "check", at = "", strong = "" } = {}) {
    const icon = mark === "live" ? '<span class="ae-live-dot"></span>'
      : mark === "cross" ? `<span class="ae-mark red">${ICON.cross()}</span>`
      : mark === "wait" ? `<span class="ae-mark amber">${ICON.pause()}</span>`
      : `<span class="ae-mark green">${ICON.check()}</span>`;
    return `<div class="ae-step"><span class="ae-step-mark">${icon}</span><span class="ae-step-text">${strong ? `<strong>${esc(strong)}</strong> ` : ""}${esc(text)}</span>${at ? `<span class="ae-step-at">${esc(at)}</span>` : ""}</div>`;
  }
  function stepsHtml(steps, { times = true } = {}) {
    return list(steps).map((step) => stepRowHtml(step.text, { at: times ? clock(step.at) : "" })).join("");
  }
  function statusLineHtml(tone, text, end = "") {
    return `<div class="ae-status ${tone}"><span class="ae-status-dot"></span><span class="ae-status-text">${esc(text)}</span>${end}</div>`;
  }
  function runHeadHtml(run) {
    const name = run.permissionName ? `Auto-execute: ${run.permissionName}` : run.trigger === "phone" ? "Run from your phone" : "Auto-execute";
    return `<div class="ae-run-head"><span class="ae-bolt">${ICON.bolt()}</span><span class="ae-run-name">${esc(name)}</span><span class="ae-run-mode">· ${esc(modeShort(run.provider, run.permissionMode))}</span></div>`;
  }
  function usageLineHtml(run, { live }) {
    const tokens = totalTokens(run.usage);
    if (!tokens && !(run.usage?.costUsd > 0)) return "";
    const cost = `about ${formatUsd(costOf(run.provider, run.usage))} at API prices`;
    if (live) return `<span class="ae-usage">${esc(`${formatTokens(tokens)} tokens so far · ${cost}`)}</span>`;
    const cached = run.usage?.cacheReadTokens || 0;
    const time = run.usage?.activeMs ? `${formatDuration(run.usage.activeMs)} · ` : "";
    return `<span class="ae-usage">${esc(`${time}${formatTokens(tokens)} tokens${cached ? `, ${formatTokens(cached)} of them cached` : ""} · ${cost}`)}</span>`;
  }
  /**
   * The run on a received Task, for the host. `ctx`: { now, taskId, sender,
   * host, riskHtml, instructionsHtml, verbsHtml, resultHtml, busy, asking }.
   * `verbsHtml` is the card's own Done (and ask) row; `riskHtml` its risk check.
   */
  function runBlockHtml(run, ctx = {}) {
    if (!run || run.state === "declined") return "";
    const now = ctx.now || Date.now();
    const sender = firstName(ctx.sender) || "They";
    const host = firstName(ctx.host) || "you";
    const waitingOn = `${sender} sees “Waiting on ${host}”.`;
    const id = run.id;
    const busy = Boolean(ctx.busy);
    const answer = (kind, label, cls, extra = {}, opts = {}) => btn(label, cls, { "data-ae-answer": kind, "data-ae-run": id, ...extra }, { disabled: busy, ...opts });
    const openSession = btn("Open session", "line", { "data-ae-session": run.relayId }, { disabled: busy });
    const hold = run.hold || {};
    const app = appLabel(run.provider);
    const tone = RUN_TONE[run.state] || "muted";
    let body = "";
    switch (run.state) {
      case "running": {
        const since = run.startedAt ? formatDuration(now - (dateOf(run.startedAt)?.getTime() || now)) : "";
        const activity = String(run.activity || "").replace(/\s+now$/, "");
        body += statusLineHtml("green", `${run.trigger === "phone" ? "Running" : "Running automatically"}${since ? ` · ${since}` : ""}`);
        body += `<div class="ae-steps">${stepsHtml(run.steps)}${activity ? stepRowHtml(activity, { mark: "live", at: "now" }) : ""}</div>`;
        body += usageLineHtml(run, { live: true });
        body += ctx.asking ? ctx.verbsHtml || "" : `<div class="ae-actions">${btn("Stop", "danger", { "data-ae-answer": "stop", "data-ae-run": id }, { icon: ICON.stop(), disabled: busy })}${openSession}<span class="ae-grow"></span>${ctx.doneHtml || ""}</div>`;
        break;
      }
      case "checking":
        body += statusLineHtml("muted", "Checking it for risks first");
        body += `<span class="ae-note">It starts by itself once the check says it may. Nothing has run.</span>`;
        break;
      case "held_risk":
        body += statusLineHtml("amber", "Held for you: the risk check said high");
        body += `<span class="ae-text muted">${esc(`This permission holds high-risk Tasks. Nothing has run. ${waitingOn}`)}</span>`;
        body += `<label class="ae-own"><span class="ae-own-label">Your instructions for this run <span>· added to the permission’s</span></span><textarea rows="2" maxlength="4000" data-ae-run-instructions="${esc(id)}" aria-label="Your instructions for this run"${busy ? " disabled" : ""}></textarea></label>`;
        body += `<div class="ae-actions">${answer("run_anyway", "Run anyway", "amber", {}, { icon: ICON.play() })}${answer("not_now", "Not now", "line")}</div>`;
        body += `<span class="ae-note">Not now leaves it as an ordinary Task: Execute it later, or Reject it.</span>`;
        break;
      case "held_folder":
      case "waiting_trust": {
        const folder = displayFolder(hold.folder || run.folder);
        const listed = run.state === "waiting_trust" || hold.listed === true;
        const trusted = providerOf(run.provider) === "codex" || hold.trusted === true;
        const name = run.permissionName ? `Auto-execute: ${run.permissionName}` : "this permission";
        body += statusLineHtml("amber", run.state === "waiting_trust" ? `Waiting for you to trust ${folder}` : "Held for you: the agent wants another folder");
        if (hold.reason) body += `<span class="ae-text">${esc(`“${hold.reason}”`)}</span>`;
        body += `<div class="ae-folder-box"><span class="ae-folder-path">${ICON.folder()}${esc(folder)}</span>${listed ? "" : `<span class="ae-folder-why">${esc(`Not on the list for ${name}`)}</span>`}${trusted ? "" : `<span class="ae-folder-why">Not trusted in ${esc(app)} yet</span>`}</div>`;
        body += `<div class="ae-actions">${listed ? "" : answer("approve_folder", "Approve folder", "amber")}${answer("not_now", "Not now", "line")}</div>`;
        const trust = `trust it in ${esc(app)}: open Terminal there, type <span class="ae-mono-inline">claude</span>, choose Yes, proceed.`;
        body += `<span class="ae-note">${listed
          ? `Then ${trust} The run starts by itself once it’s trusted.`
          : trusted
            ? `Approve adds it to ${esc(name)} on this computer. The run starts by itself.`
            : `Approve adds it to ${esc(name)} on this computer. Then ${trust} The run starts by itself once both are done.`}</span>`;
        break;
      }
      case "needs_you": {
        body += statusLineHtml("amber", `Needs you since ${clockAmPm(run.heldSince || run.updatedAt)}`);
        if (hold.kind === "question") {
          body += `<div class="ae-ask-box"><span class="ae-ask-title">${esc(app)} asks you</span><span class="ae-text">${esc(`“${hold.text || ""}”`)}</span>${ctx.answerHtml || ""}</div>`;
          body += `<div class="ae-actions">${answer("answer", "Send answer", "primary")}<span class="ae-grow"></span>${openSession}</div>`;
        } else {
          const title = hold.command ? `${app} asks to run a command` : hold.title ? `${app} asks: ${hold.title}` : `${app} asks for permission`;
          body += `<div class="ae-ask-box"><span class="ae-ask-title">${esc(title)}</span>${hold.command ? `<span class="ae-command">${esc(hold.command)}</span>` : ""}${hold.explanation ? `<span class="ae-text muted">${esc(hold.explanation)}</span>` : ""}</div>`;
          const allow = list(hold.options).find((option) => option.kind === "allow_once") || list(hold.options).find((option) => /^allow/.test(option.kind || ""));
          const deny = list(hold.options).find((option) => option.kind === "reject_once") || list(hold.options).find((option) => /^reject|deny/.test(option.kind || ""));
          body += `<div class="ae-actions">${answer("allow", "Allow once", "primary", { "data-ae-option": allow?.optionId })}${answer("deny", "Deny", "line", { "data-ae-option": deny?.optionId })}<span class="ae-grow"></span>${openSession}</div>`;
        }
        const never = providerOf(run.provider) === "codex" ? "In Full access Codex never asks, so only questions reach you." : "In Bypass permissions Claude Code never asks, so only questions reach you.";
        body += `<span class="ae-note">${esc(`It waits and won’t time out. ${waitingOn} ${never}`)}</span>`;
        break;
      }
      case "limit": {
        const resets = hold.resetsAt || run.carryOnAt || "";
        const stoppedAt = clockAmPm(run.heldSince || run.updatedAt);
        body += statusLineHtml("red", `Stopped: your ${planLabel(run.provider)} usage limit was reached`);
        body += `<div class="ae-steps">${stepsHtml(run.steps)}${stepRowHtml(`${app} stopped at ${stoppedAt}${hold.message ? `: “${hold.message}”` : "."}`, { mark: "cross" })}</div>`;
        body += `<span class="ae-note">${esc(`Not retried: waiting is the only fix. ${waitingOn}`)}</span>`;
        const scheduled = run.carryOnAt && run.answer?.kind === "carry_on";
        body += `<div class="ae-actions wrap">${resets ? answer("carry_on", scheduled ? `Carries on at ${clockAmPm(resets)}` : `Carry on at ${clockAmPm(resets)}`, "accent-line", { "data-ae-at": resets }, { disabled: busy || scheduled }) : ""}${answer("carry_on", "Carry on now", "line")}${openSession}</div>`;
        break;
      }
      case "stopped":
      case "failed": {
        const at = clockAmPm(run.endedAt || run.updatedAt);
        const detail = run.state === "failed" ? (hold.message || "The run stopped with an error.") : hold.detail || "";
        body += statusLineHtml("red", run.state === "failed" ? "Stopped: the run failed" : `Stopped by ${hold.by && hold.by !== "you" ? hold.by : "you"} · ${at}`);
        body += `<div class="ae-steps">${stepsHtml(run.steps)}${detail ? stepRowHtml(run.state === "failed" ? `${app} stopped at ${at}: “${detail}”` : detail, { mark: "cross" }) : ""}</div>`;
        body += `<span class="ae-note">${esc(`Nothing runs again by itself. ${waitingOn}`)}</span>`;
        body += ctx.asking ? ctx.verbsHtml || "" : `<div class="ae-actions">${run.state === "failed" ? answer("carry_on", "Carry on now", "line") : ""}${openSession}<span class="ae-grow"></span>${ctx.doneHtml || ""}</div>`;
        break;
      }
      case "done": {
        body += statusLineHtml("green", `${run.trigger === "phone" ? "Done" : "Done automatically"} · ${clockAmPm(run.endedAt || run.updatedAt)}`, `<span class="ae-grow"></span>${ctx.resultHtml || ""}`);
        const has = `${firstName(ctx.sender) || "They"} has the result`;
        const doneSteps = list(run.steps).some((step) => step.text === has) ? list(run.steps) : [...list(run.steps), { text: has }];
        body += `<div class="ae-steps">${stepsHtml(doneSteps, { times: false })}</div>`;
        body += usageLineHtml(run, { live: false });
        body += `<div class="ae-links">${run.nativeSessionId ? `<button type="button" class="ae-link" data-ae-session="${esc(run.relayId)}">Session</button>` : ""}${run.boardId ? `<button type="button" class="ae-link" data-ae-usage="${esc(run.boardId)}">Usage on ${esc(run.boardName || "the board")}</button>` : ""}</div>`;
        break;
      }
      default:
        return "";
    }
    const risk = run.state === "held_risk" || run.state === "held_folder" ? ctx.riskHtml || "" : "";
    return `<div class="ae-run" data-tone="${tone}" data-ae-state="${esc(run.state)}">${risk}${runHeadHtml(run)}${body}${ctx.errorHtml || ""}</div>`;
  }

  // --- 6d–6f: the sender's view of a Task -----------------------------------------

  /** `ctx`: { host, done, doneAt, resultHtml, timeLeft, now }. */
  function senderBlockHtml(updates, waiting, ctx = {}) {
    const host = firstName(ctx.host) || "Their";
    let line;
    if (ctx.done) line = statusLineHtml("green", `Done · ${clockAmPm(ctx.doneAt)}`, `<span class="ae-grow"></span>${ctx.resultHtml || ""}`);
    else if (waiting) line = statusLineHtml("amber", `Waiting on ${host}`);
    else {
      const left = timeLeftWords(ctx.timeLeft, ctx.now);
      line = statusLineHtml("accent", left ? `In progress · ${left}` : "In progress");
    }
    const rows = list(updates).map((update) => {
      if (update.kind === "waiting") return stepRowHtml("Their agent stopped to ask them something. You don’t need to do anything; it carries on when they answer.", { mark: "wait", at: clock(update.at), strong: `Waiting on ${host}.` });
      return stepRowHtml(update.text, { at: clock(update.at) });
    });
    // The waiting step is the last update while it waits; if the update has not landed yet, the step still shows.
    if (waiting && !list(updates).some((update) => update.kind === "waiting")) rows.push(stepRowHtml("Their agent stopped to ask them something. You don’t need to do anything; it carries on when they answer.", { mark: "wait", strong: `Waiting on ${host}.` }));
    if (!ctx.done && !waiting) rows.push(stepRowHtml(`${host}’s agent is working on it`, { mark: "live", at: "now" }));
    return `<div class="ae-sender">${line}<span class="ae-label">${esc(`Updates from ${host}’s agent`)}</span><div class="ae-steps">${rows.join("")}</div></div>`;
  }

  /**
   * The recipient's own copy of a Task being worked on: the same updates their
   * agent posts for the sender, so a run they started is never only "In
   * progress". `ctx`: { timeLeft, stopped, now }.
   */
  function ownUpdatesHtml(updates, ctx = {}) {
    const left = ctx.stopped ? "" : timeLeftWords(ctx.timeLeft, ctx.now);
    const rows = list(updates).filter((update) => update.kind !== "waiting" && update.text)
      .map((update) => stepRowHtml(update.text, { at: clock(update.at) }));
    if (!rows.length && !left) return "";
    if (!ctx.stopped) rows.push(stepRowHtml(`Working on it${left ? ` · ${left}` : ""}`, { mark: "live", at: "now" }));
    return `<div class="ae-sender ae-own"><span class="ae-label">Updates from your agent</span><div class="ae-steps">${rows.join("")}</div></div>`;
  }

  // --- 3a, 1d: permissions -----------------------------------------------------------

  function countsHtml(permission) {
    const counts = permission.counts || { working: 0, needsYou: 0, runs30d: 0, runsTotal: 0 };
    const parts = [];
    if (counts.working) parts.push(`<span class="ae-green">● ${esc(counts.working)} working</span>`);
    if (counts.needsYou) parts.push(`<span class="ae-amber">${parts.length ? "· " : ""}${esc(counts.needsYou)} needs you</span>`);
    parts.push(`<span class="ae-muted">${parts.length ? "· " : ""}${esc(`${counts.runs30d} ${counts.runs30d === 1 ? "run" : "runs"} in 30 days`)}</span>`);
    return parts.join(" ");
  }
  function permissionCardHtml(permission, ctx = {}) {
    const paused = Boolean(permission.pausedAt);
    const off = paused || Boolean(ctx.allPaused);
    const counts = permission.counts || { runsTotal: 0 };
    const folders = list(permission.folders).map((folder) => displayFolder(folder.path)).join(", ");
    const who = principalsWords(permission);
    const mode = `${appLabel(permission.provider)} · ${modeLabel(permission.provider, permission.permissionMode)}`;
    const busy = ctx.pending?.has?.(`perm:${permission.id}`);
    const toggle = paused
      ? btn("Resume", "accent-line small", { "data-ae-resume": permission.id }, { icon: ICON.play(), disabled: busy })
      : btn("Pause", "line small", { "data-ae-pause": permission.id }, { icon: ICON.pause(), disabled: busy || ctx.allPaused });
    const state = paused
      ? `<span class="ae-amber">${esc(`Paused by you on ${dayMonth(permission.pausedAt)}`)}</span> <span class="ae-muted">${esc(`· ${counts.runsTotal || 0} ${counts.runsTotal === 1 ? "run" : "runs"}`)}</span>`
      : countsHtml(permission);
    const links = [
      `<button type="button" class="ae-link" data-ae-runs="${esc(permission.id)}">Runs</button>`,
      paused || !permission.boardId ? "" : `<button type="button" class="ae-link" data-ae-usage="${esc(permission.boardId)}">Usage</button>`,
      `<button type="button" class="ae-link" data-ae-edit="${esc(permission.id)}">Edit</button>`,
    ].join("");
    return `<div class="ae-perm${off ? " off" : ""}"><span class="ae-perm-top"><span class="ae-bolt${off ? " off" : ""}">${ICON.bolt()}</span><span class="ae-perm-name">${esc(permission.name)}</span>${toggle}</span>
      <span class="ae-perm-line">${state}</span>
      <span class="ae-perm-line ae-muted">${esc(`${who}${folders ? ` · ${folders}` : ""}`)}</span>
      <span class="ae-perm-line ${neverAsks(permission.provider, permission.permissionMode) && !off ? "ae-red" : "ae-muted"}">${esc(mode)}</span>
      <span class="ae-perm-links">${links}</span>${ctx.errors?.[`perm:${permission.id}`] ? `<span class="ae-error">${esc(ctx.errors[`perm:${permission.id}`])}</span>` : ""}</div>`;
  }
  /** Agents › Auto-execute (3a): the list, Pause all and New. */
  function agentsSectionHtml(overview, ctx = {}) {
    const permissions = list(overview?.permissions);
    const busy = ctx.pending?.has?.("pause-all");
    const pauseAll = overview?.paused
      ? btn("Resume all", "accent-line small", { "data-ae-pause-all": "off" }, { icon: ICON.play(), disabled: busy })
      : btn("Pause all", "line small", { "data-ae-pause-all": "on" }, { icon: ICON.pause(), disabled: busy || !permissions.length });
    const anyPaused = overview?.paused || permissions.some((permission) => permission.pausedAt);
    return `<div class="ae-section-head"><h2 class="agc-head amber ae-h">Auto-execute · ${esc(permissions.length)}</h2>${permissions.length ? pauseAll : ""}</div>
      ${permissions.map((permission) => permissionCardHtml(permission, { ...ctx, allPaused: overview?.paused })).join("")}
      <div class="ae-new-row"><button type="button" class="ae-link strong" data-ae-new="agents">+ New Auto-execute permission</button></div>
      ${anyPaused ? '<p class="ae-foot-note">Paused: matching Tasks arrive as ordinary Tasks. A run already going carries on.</p>' : ""}
      ${ctx.errors?.["pause-all"] ? `<p class="ae-error pad">${esc(ctx.errors["pause-all"])}</p>` : ""}`;
  }
  /** A board's page in Agents (1d): the off panel, or the permissions on it. */
  function boardPanelHtml(board, overview, ctx = {}) {
    if (!board) return "";
    const permissions = list(overview?.permissions).filter((permission) => permission.boardId === board.boardId
      || list(permission.principals).some((principal) => principal.kind === "board" && principal.boardId === board.boardId));
    if (permissions.length) return `<div class="ae-board-perms">${permissions.map((permission) => permissionCardHtml(permission, { ...ctx, allPaused: overview?.paused })).join("")}</div>`;
    const others = list(board.people).filter((person) => person.state === "active" && !person.you).map((person) => firstName(person.name));
    const who = others.length ? `${listNames(others, "or")}, or anyone on ${board.name},` : `anyone on ${board.name}`;
    return `<div class="ae-panel"><span class="ae-panel-title"><span class="ae-bolt">${ICON.bolt()}</span>Auto-execute is off</span>
      <span class="ae-panel-text">${esc(`Let Tasks from ${who} start on this computer without asking you. Only you see this.`)}</span>
      <span>${btn("Set up Auto-execute", "accent-line", { "data-ae-new": `board:${board.boardId}` })}</span></div>`;
  }
  /** Agents' Needs you and Working now rows for runs (3a, 5d). */
  const NEEDS_WORDS = { held_risk: "held: high risk", held_folder: "wants another folder", waiting_trust: "waits for a trusted folder", limit: "stopped at your usage limit" };
  function agentsAsks(overview, { boardId = "", now = Date.now() } = {}) {
    return list(overview?.runs).filter((run) => ["held_risk", "held_folder", "waiting_trust", "needs_you", "limit"].includes(run.state) && (!boardId || run.boardId === boardId))
      .map((run) => {
        const what = run.state === "needs_you"
          ? (run.hold?.kind === "question" ? "asks you a question" : run.hold?.command ? "asks to run a command" : "asks for permission")
          : NEEDS_WORDS[run.state];
        return { key: `ae:${run.id}`, html: `<button type="button" class="agc-ask ae-ask" data-ae-open-task="${esc(run.relayId)}"><span class="agc-ask-top"><span class="agc-dot amber" aria-hidden="true"></span><span class="agc-ask-title">${esc(run.taskTitle)}</span></span><span class="agc-ask-detail ae-ask-detail">${ICON.bolt(10)}${esc(`${firstName(run.senderName)}’s Task · ${what} · ${shortAgo(run.heldSince || run.updatedAt, now)}`)}</span></button>` };
      });
  }
  function agentsWorking(overview, { boardId = "", now = Date.now() } = {}) {
    return list(overview?.runs).filter((run) => run.state === "running" && (!boardId || run.boardId === boardId))
      .map((run) => ({ key: `ae:${run.id}`, nativeSessionId: run.nativeSessionId || "", html: `<button type="button" class="agc-row" data-ae-open-task="${esc(run.relayId)}"><span class="agc-dot green" aria-hidden="true"></span><span class="agc-row-title">${esc(run.taskTitle)}</span><span class="agc-row-meta ae-row-meta">${ICON.bolt(10)}${esc(`${firstName(run.senderName)} · ${shortAgo(run.startedAt || run.createdAt, now)}`)}</span></button>` }));
  }

  // --- 1e, 3b: Settings ------------------------------------------------------------------

  /** `ctx`: { permissions: [{ key, label, value, options:[[id,label]] }], runTasks, overview, instructionsHtml, executes }. */
  function settingsPageHtml(ctx = {}) {
    const row = (name, sub, end) => `<div class="ae-set-row"><span class="ae-set-copy"><span class="ae-set-name">${esc(name)}</span><span class="ae-set-sub">${sub}</span></span>${end}</div>`;
    const select = (entry) => `<span class="ae-select"><select data-ae-task-permission="${esc(entry.key)}" aria-label="${esc(`${entry.label} Task permission`)}">${entry.options.map(([value, label]) => `<option value="${esc(value)}"${value === entry.value ? " selected" : ""}>${esc(label)}</option>`).join("")}</select><span class="ae-select-face">${esc(entry.options.find(([value]) => value === entry.value)?.[1] || entry.value)}${ICON.chevDown()}</span></span>`;
    let html = backHeadHtml("Settings", "", { "data-ae-back": "settings" });
    // An account that can't run Tasks here keeps only its instructions for them.
    if (ctx.executes === false) return `<div class="ae-page" data-stop="1">${html}${ctx.instructionsHtml || ""}</div>`;
    if (list(ctx.permissions).length) {
      html += `<h2 class="ae-sec">Your agent</h2>${ctx.permissions.map((entry) => row(entry.label, "Task permission", select(entry))).join("")}`;
    }
    html += `<h2 class="ae-sec">This computer</h2>${row("Run Tasks on this computer", "Lets Execute, your phone and Auto-execute start work here.", switchHtml(ctx.runTasks, { "data-ae-run-tasks": ctx.runTasks ? "off" : "on", disabled: ctx.runTasksBusy }, "Run Tasks on this computer"))}`;
    if (ctx.runTasksError) html += `<p class="ae-error pad">${esc(ctx.runTasksError)}</p>`;
    html += ctx.instructionsHtml || "";
    html += `<h2 class="ae-sec amber">Auto-execute</h2>`;
    const permissions = list(ctx.overview?.permissions);
    if (!ctx.overview) {
      html += `<p class="ae-quiet">${esc(ctx.overviewError || "Loading…")}</p>`;
    } else if (!permissions.length) {
      html += `<div class="ae-empty"><span class="ae-empty-title">No Auto-execute permissions yet.</span><span class="ae-empty-text">One lets Tasks from people or boards you choose start here without asking you, in folders you choose. Only you can see it or change it.</span><span>${btn("+ New Auto-execute permission", "accent-line", { "data-ae-new": "settings" })}</span></div>`;
    } else {
      const working = permissions.reduce((sum, permission) => sum + (permission.counts?.working || 0), 0);
      const needs = permissions.reduce((sum, permission) => sum + (permission.counts?.needsYou || 0), 0);
      const sub = [working ? `<span class="ae-green">● ${esc(working)} working</span>` : "", needs ? `${esc(needs)} needs you` : ""].filter(Boolean).join(" · ")
        || esc(overviewPausedWords(ctx.overview, permissions));
      html += row(`${permissions.length} ${permissions.length === 1 ? "permission" : "permissions"}`, sub, `<button type="button" class="ae-link nowrap" data-ae-open-agents="1">Open in Agents${ICON.chevRight()}</button>`);
      html += `<div class="ae-new-row settings"><button type="button" class="ae-link strong" data-ae-new="settings">+ New Auto-execute permission</button></div>`;
    }
    return `<div class="ae-page" data-stop="1">${html}</div>`;
  }
  function overviewPausedWords(overview, permissions) {
    if (overview?.paused) return "All paused";
    const paused = permissions.filter((permission) => permission.pausedAt).length;
    return paused === permissions.length ? "Paused" : "Nothing running";
  }

  // --- 2c, 2d: the form ------------------------------------------------------------------

  function formComputer(form, draft) {
    return list(form?.computers).find((computer) => computer.deviceId === draft.deviceId) || null;
  }
  function principalName(form, principal) {
    if (principal.kind === "board") return list(form?.boards).find((board) => board.boardId === principal.boardId)?.name || principal.name || "a board";
    return list(form?.people).find((person) => person.userId === principal.userId)?.name || principal.name || "Someone";
  }
  function namedPrincipals(form, draft) {
    return list(draft.principals).map((principal) => ({ ...principal, name: principalName(form, principal) }));
  }
  /** The board a permission lives on: a covered board, or the board it was opened from. */
  function formBoard(form, draft) {
    const covered = list(draft.principals).find((principal) => principal.kind === "board");
    const id = covered?.boardId || draft.boardId || "";
    return id ? list(form?.boards).find((board) => board.boardId === id) || null : null;
  }
  /** The computer's folders, the board's checkouts first, then any added here. */
  function formFolders(form, draft) {
    const computer = formComputer(form, draft);
    const board = formBoard(form, draft);
    const repos = list(board?.repos).map((repo) => String(repo).toLowerCase().replace(/^.*github\.com\//, ""));
    const ofBoard = (folder) => Boolean(folder.repo && repos.includes(String(folder.repo).toLowerCase()));
    const reported = list(computer?.folders).slice().sort((a, b) => Number(ofBoard(b)) - Number(ofBoard(a)));
    const known = new Set(reported.map((folder) => folder.path));
    const added = list(draft.addedFolders).filter((path) => !known.has(path)).map((path) => ({ path, added: true }));
    return { folders: [...reported, ...added], board, repos, ofBoard };
  }
  function formNameFor(form, draft) {
    const board = formBoard(form, draft);
    if (board) return board.name;
    const person = namedPrincipals(form, draft).find((principal) => principal.kind === "person");
    return person ? `${firstName(person.name)}’s Tasks` : "Auto-execute";
  }
  /** The input the API takes, from the draft. */
  function formInput(form, draft) {
    const board = formBoard(form, draft);
    const { folders } = formFolders(form, draft);
    const ticked = folders.filter((folder) => list(draft.folders).includes(folder.path));
    return {
      name: String(draft.name || formNameFor(form, draft)).slice(0, 120),
      ...(board ? { boardId: board.boardId } : {}),
      principals: list(draft.principals).map((principal) => (principal.kind === "board" ? { kind: "board", boardId: principal.boardId } : { kind: "person", userId: principal.userId })),
      deviceId: draft.deviceId,
      folders: ticked.map((folder) => ({ path: folder.path, ...(folder.repo ? { repo: folder.repo } : {}) })),
      provider: providerOf(draft.provider),
      permissionMode: draft.mode,
      instructions: String(draft.instructions || "").slice(0, 4000),
      holdHighRisk: draft.holdHighRisk !== false,
      ...(draft.chat === true || draft.hadChat ? { chat: { enabled: draft.chat === true, about: String(draft.chatAbout || "").trim().slice(0, 80) } } : {}),
      ...(draft.originRelayId ? { originRelayId: draft.originRelayId } : {}),
    };
  }
  /** What stops Next, in words, or "". */
  function formProblem(form, draft) {
    if (!list(draft.principals).length) return "Choose whose Tasks start here.";
    if (!formComputer(form, draft)) return "Choose a computer.";
    const { folders } = formFolders(form, draft);
    if (!folders.some((folder) => list(draft.folders).includes(folder.path))) return "Tick at least one folder.";
    if (!modeOf(draft.provider, draft.mode)) return "Choose a permission mode.";
    return "";
  }

  // --- Chat (docs/AUTO_EXECUTE.md, "Chat"; the approved canvas "Chat to my agent", frame 4a) ---

  /** Who gets the chat: "Andrew", "Andrew and Dana", "Everyone on plantpal". */
  function chatWho(principals) {
    const people = list(principals).filter((p) => p.kind === "person").map((p) => firstName(p.name) || "Someone");
    const boards = list(principals).filter((p) => p.kind === "board").map((p) => `everyone on ${p.name || "a board"}`);
    const words = listNames([...people, ...boards]) || "The person you choose";
    return { words: words.charAt(0).toUpperCase() + words.slice(1), one: people.length === 1 && !boards.length, several: people.length + boards.length > 1 };
  }
  /** "Chess app", from ~/code/chess-app: what the chat is about until you say. */
  function suggestedAbout(form, draft) {
    const folder = list(draft?.folders)[0];
    const name = String(folder || "").replace(/\\/g, "/").split("/").filter(Boolean).pop() || formBoard(form, draft)?.name || "";
    const words = name.replace(/[-_]+/g, " ").trim();
    return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 80);
  }
  function chatBlockHtml(form, draft, ctx = {}) {
    const on = draft.chat === true;
    const who = chatWho(namedPrincipals(form, draft));
    const agent = `${firstName(ctx.host) || "Your"}${firstName(ctx.host) ? "’s" : ""} agent`;
    const says = `${who.words} ${who.several ? "each get" : "gets"} a chat called “${agent}” and can just type. It uses everything you set here.`;
    return `<div class="ae-fsec ae-chat"><span class="ae-fsec-title">Let them chat to your agent</span><div class="ae-hold"><span class="ae-fsec-cap">${esc(says)}</span>${switchHtml(on, { "data-ae-chat": "1" }, "Let them chat to your agent")}</div>${on ? `<label class="ae-chat-about">${esc(`What the chat is about, as ${who.one ? who.words : "they"} ${who.one ? "sees" : "see"} it`)}<input class="ae-input" type="text" maxlength="80" data-ae-field="chatAbout"></label>` : ""}</div>`;
  }

  function formStepOneHtml(form, draft, ctx = {}) {
    const computer = formComputer(form, draft);
    const provider = providerOf(draft.provider);
    const app = appLabel(provider);
    const { folders, board, ofBoard } = formFolders(form, draft);
    let html = backHeadHtml(ctx.editing ? "Edit Auto-execute permission" : "New Auto-execute permission", "Step 1 of 2 · only you see it", { "data-ae-form-cancel": "1" });
    const section = (title, caption, inner) => `<div class="ae-fsec"><span class="ae-fsec-title">${esc(title)}</span>${caption ? `<span class="ae-fsec-cap">${caption}</span>` : ""}${inner}</div>`;
    // Whose Tasks
    const chips = namedPrincipals(form, draft).map((principal, index) => principal.kind === "board"
      ? `<span class="ae-chip"><span class="ae-chip-icon">${ICON.board()}</span>${esc(`Everyone on ${principal.name}`)}<button type="button" class="ae-chip-x" aria-label="${esc(`Remove everyone on ${principal.name}`)}" data-ae-principal-remove="${index}">${ICON.cross(10)}</button></span>`
      : `<span class="ae-chip">${avatarHtml(principal.name, 18, "chip")}${esc(principal.name)}<button type="button" class="ae-chip-x" aria-label="${esc(`Remove ${principal.name}`)}" data-ae-principal-remove="${index}">${ICON.cross(10)}</button></span>`).join("");
    const chosen = new Set(list(draft.principals).map((principal) => (principal.kind === "board" ? `b:${principal.boardId}` : `p:${principal.userId}`)));
    const addable = [
      ...list(form?.people).filter((person) => !chosen.has(`p:${person.userId}`)).map((person) => `<button type="button" class="ae-add-item" data-ae-principal-add="person:${esc(person.userId)}">${avatarHtml(person.name, 18, "chip")}${esc(person.name)}</button>`),
      ...list(form?.boards).filter((entry) => !chosen.has(`b:${entry.boardId}`)).map((entry) => `<button type="button" class="ae-add-item" data-ae-principal-add="board:${esc(entry.boardId)}"><span class="ae-chip-icon">${ICON.board()}</span>${esc(`Everyone on ${entry.name}`)}</button>`),
    ];
    const adder = ctx.adding ? `<div class="ae-add-menu">${addable.length ? addable.join("") : '<span class="ae-quiet">Nobody else to add. People on your boards show here.</span>'}</div>` : "";
    html += section("Whose Tasks", "A board covers everyone on it, people who join later too.", `<div class="ae-chips">${chips}<button type="button" class="ae-chip add" data-ae-principal-adding="1" aria-expanded="${ctx.adding ? "true" : "false"}">+ Add</button></div>${adder}`);
    html += chatBlockHtml(form, draft, ctx);
    // Computer
    const computers = list(form?.computers);
    const nameOf = (entry) => `${entry.name || "A computer"}${entry.deviceId === ctx.thisDeviceId ? " · this one" : ""}`;
    html += section("Computer", "", `<label class="ae-picker">${ICON.computer()}<span class="ae-picker-text">${computer ? `${esc(computer.name || "A computer")}${computer.deviceId === ctx.thisDeviceId ? ' <span class="ae-muted">· this one</span>' : ""}` : '<span class="ae-muted">Choose a computer</span>'}</span>${ICON.chevDown()}<select data-ae-computer aria-label="Computer">${computer ? "" : '<option value="" selected></option>'}${computers.map((entry) => `<option value="${esc(entry.deviceId)}"${entry.deviceId === draft.deviceId ? " selected" : ""}>${esc(nameOf(entry))}</option>`).join("")}</select></label>`);
    // Folders
    const here = computer && computer.deviceId === ctx.thisDeviceId;
    const folderRows = folders.map((folder) => {
      const on = list(draft.folders).includes(folder.path);
      const checkout = board && list(board.repos).length
        ? (ofBoard(folder) ? `Checkout of ${folder.repo}` : `Not a checkout of ${board.name}’s repositories`)
        : folder.repo ? `Checkout of ${folder.repo}` : "";
      const trust = provider === "codex" || folder.added ? ""
        : folder.trusted !== false ? `<span class="ae-ok-line">${ICON.check(10)}Trusted in ${esc(app)}</span>`
        : `<span class="ae-warn-line">${ICON.warn(11)}Not trusted in ${esc(app)} yet</span><span class="ae-trust-box">To trust it: open Terminal in this folder, type <span class="ae-mono-inline">claude</span>, and choose <strong>Yes, proceed</strong> when Claude Code asks whether you trust the files here. Then come back; Relay checks again.</span>`;
      return `<button type="button" role="checkbox" aria-checked="${on ? "true" : "false"}" class="ae-folder${on ? " on" : ""}" data-ae-folder="${esc(folder.path)}"><span class="ae-check">${on ? ICON.check(10) : ""}</span><span class="ae-folder-copy"><span class="ae-mono">${esc(displayFolder(folder.path))}</span>${checkout ? `<span class="ae-folder-sub">${esc(checkout)}</span>` : ""}${trust}</span></button>`;
    }).join("");
    const foldersCaption = `${board && folders.some(ofBoard) ? esc(`Your checkouts of ${board.name}’s repositories first. `) : ""}With several ticked, the agent picks one per Task.`;
    html += section(here || !computer ? "Folders on this computer" : `Folders on ${computer.name}`, foldersCaption,
      `<div class="ae-folders">${folderRows || `<span class="ae-quiet">${esc(computer ? (computer.online ? "This computer reports no folders yet." : "This computer is offline, so it has not said which folders it has.") : "Choose a computer first.")}</span>`}${here ? '<button type="button" class="ae-link strong left" data-ae-folder-browse="1">+ Another folder…</button>' : ""}</div>`);
    // App
    const apps = computer && list(computer.apps).length ? list(computer.apps) : ["claude", "codex"];
    const appButton = (id) => `<button type="button" class="ae-app${provider === id ? " on" : ""}" data-ae-provider="${id}"${apps.includes(id) ? "" : " disabled"} aria-pressed="${provider === id ? "true" : "false"}">${id === "codex" ? '<span class="ae-app-codex"></span>' : '<span class="ae-app-claude"></span>'}${esc(appLabel(id))}</button>`;
    html += section("App", "", `<div class="ae-apps">${appButton("claude")}${appButton("codex")}</div>`);
    // Permission mode
    const usual = computer?.taskPermissions?.[provider] || ctx.usualPermission?.[provider] || "";
    const who = whoWords(namedPrincipals(form, draft)) || "the people you choose";
    const modes = modesOf(provider).map((mode) => {
      const on = draft.mode === mode.id;
      const danger = on && neverAsks(provider, mode.id);
      const radio = `<span class="ae-radio${on ? " on" : ""}">${on ? "<span></span>" : ""}</span>`;
      const warning = danger ? `<span class="ae-mode-warn"><span class="ae-red-icon">${ICON.warn()}</span><span>${esc(`Nothing checks the agent’s steps. A Task from ${who}${/, or /.test(who) ? "," : ""} can make it delete files, push to GitHub, publish the app, or use keys and passwords it finds in the folder. Only the risk check and your instructions stand in the way.${draft.chat === true ? " Chat messages skip the risk check." : ""}`)}</span></span>` : "";
      return `<button type="button" role="radio" aria-checked="${on ? "true" : "false"}" class="ae-mode${on ? " on" : ""}${danger ? " danger" : ""}" data-ae-mode="${esc(mode.id)}"><span class="ae-mode-row">${radio}<span class="ae-mode-copy"><span class="ae-mode-name">${esc(mode.label)}</span><span class="ae-mode-detail">${esc(mode.detail)}</span></span></span>${warning}</button>`;
    }).join("");
    html += section("Permission mode", esc(`For these runs only; your usual Task permission is ${TASK_PERMISSION_LABEL[usual] || usual || "unchanged"}.`), `<div class="ae-modes" role="radiogroup" aria-label="Permission mode">${modes}</div>`);
    // Instructions
    // The saved ones for these people come first (frame 3b, "Instructions for
    // Tasks"); the box holds what only Auto-execute adds.
    html += `<div class="ae-fsec ae-instructions"><span class="ae-fsec-title">Your instructions</span>${ctx.savedInstructionsHtml || ""}<label class="ae-own"><span class="ae-own-label">Only when it runs by itself <span>· optional</span></span>${draft.chat === true ? '<span class="ae-fsec-cap">In a chat, this is also what the agent keeps to. It steers anything else back.</span>' : ""}<textarea class="ae-textarea" rows="3" maxlength="4000" data-ae-field="instructions"></textarea></label></div>`;
    // Hold
    html += section("Hold high-risk Tasks for me", "", `<div class="ae-hold"><span class="ae-fsec-cap">${draft.chat === true ? "For Tasks. Chat messages skip this check, so replies stay quick." : "A Task the risk check calls high waits for you. Low and medium start once checked."}</span>${switchHtml(draft.holdHighRisk !== false, { "data-ae-hold": "1" }, "Hold high-risk Tasks for me")}</div>`);
    html += `<div class="ae-form-foot"><span class="ae-fsec-cap">Next shows what you’re allowing. Nothing turns on until you accept it.</span>${ctx.error ? `<span class="ae-error">${esc(ctx.error)}</span>` : ""}<div class="ae-form-btns">${btn("Cancel", "line", { "data-ae-form-cancel": "1" })}${btn(`Next${ICON.next()}`, "primary", { "data-ae-form-next": "1" })}</div></div>`;
    return `<div class="ae-page ae-form" data-stop="1">${html}</div>`;
  }

  function formStepTwoHtml(form, draft, ctx = {}) {
    const computer = formComputer(form, draft);
    const provider = providerOf(draft.provider);
    const board = formBoard(form, draft);
    const principals = namedPrincipals(form, draft);
    const b = (text) => `<strong>${esc(text)}</strong>`;
    const people = principals.filter((principal) => principal.kind === "person");
    const boards = principals.filter((principal) => principal.kind === "board");
    const boardWords = boards.map((principal) => {
      const members = list(list(form?.boards).find((entry) => entry.boardId === principal.boardId)?.members);
      const names = [...members.filter((member) => !member.you && member.userId !== ctx.selfUserId).map((member) => firstName(member.name)), ...(members.some((member) => member.you || member.userId === ctx.selfUserId) ? ["you"] : [])];
      return `${b(`anyone on ${principal.name}`)} (${names.length ? `today ${esc(listNames(names))}; ` : ""}people who join later too)`;
    });
    const who = [listNames(people.map((person) => b(person.name))), ...boardWords].filter(Boolean);
    const whoText = who.length > 1 ? `${who[0]}, and from ${who.slice(1).join(", and from ")},` : who[0] || "";
    const { folders } = formFolders(form, draft);
    const ticked = folders.filter((folder) => list(draft.folders).includes(folder.path)).map((folder) => b(displayFolder(folder.path)));
    const mode = modeOf(provider, draft.mode);
    const hold = draft.holdHighRisk !== false ? "High-risk Tasks wait for you." : "High-risk Tasks start too.";
    const seers = [...new Set([
      ...people.map((person) => firstName(person.name)),
      ...boards.flatMap((principal) => list(list(form?.boards).find((entry) => entry.boardId === principal.boardId)?.members).filter((member) => !member.you && member.userId !== ctx.selfUserId).map((member) => firstName(member.name))),
    ].filter(Boolean))];
    const seen = seers.length ? `${esc(listNames(seers))} ${seers.length === 1 ? "sees" : "see"} progress and the result, never this permission or your instructions.` : "The sender sees progress and the result, never this permission or your instructions.";
    const para = (lead, text) => `<p class="ae-allow"><span class="ae-allow-lead">${lead}</span> ${text}</p>`;
    let html = backHeadHtml("What you’re allowing", "Step 2 of 2", { "data-ae-form-edit": "1" });
    html += `<div class="ae-allows">`;
    html += para("Who.", `Tasks from ${whoText} start without asking you.`);
    if (draft.chat === true) {
      const chat = chatWho(principals);
      html += para("Chat.", `${b(chat.words)} can also type to your agent at any time, and it starts on each message without asking you or checking its risk. You can read every chat.`);
    }
    html += para("Where.", `On ${b(computer?.name || "your computer")}, in ${listNames(ticked, "or")} only. Another folder waits for your yes.`);
    html += para("How.", `In ${b(appLabel(provider))} with ${b(mode?.label || draft.mode)}: ${esc(mode?.how || "")}. ${esc(hold)}`);
    html += para("Paid by.", `Your ${b(`${planLabel(provider)} subscription`)}. Runs count against your usage limits. Relay shows an estimate of what each person used.`);
    html += para("Seen by.", `You see every run, here${board ? ` and on the ${esc(board.name)} board` : ""}, and can stop it or pause this at any time. ${seen}`);
    html += `<p class="ae-allow-note">Only you, in the Relay app, can turn this on, loosen it or resume it. An agent, a Relay or a board post never can.</p></div>`;
    html += `${ctx.error ? `<p class="ae-error pad">${esc(ctx.error)}</p>` : ""}<div class="ae-allow-btns">${btn("Cancel", "plain", { "data-ae-form-cancel": "1" })}<span class="ae-grow"></span>${btn("Edit", "line", { "data-ae-form-edit": "1" }, { disabled: ctx.busy })}${btn(ctx.busy ? "Accepting…" : "Accept", "amber", { "data-ae-form-accept": "1" }, { icon: ICON.bolt(), disabled: ctx.busy })}</div>`;
    return `<div class="ae-page ae-form" data-stop="1">${html}</div>`;
  }

  /** A fresh draft: from a Task (its sender, and the board you share), a board, or nothing. */
  function newDraft(form, { origin = "", relayId = "", boardId = "", thisDeviceId = "", usualPermission = {} } = {}) {
    const principals = [];
    if (form?.sender?.userId) principals.push({ kind: "person", userId: form.sender.userId, name: form.sender.name });
    const shared = boardId ? list(form?.boards).find((board) => board.boardId === boardId) : form?.sender?.userId ? boardsWith(form, form.sender.userId)[0] : null;
    if (shared && (origin === "task" || origin === "board")) principals.push({ kind: "board", boardId: shared.boardId, name: shared.name });
    const computers = list(form?.computers);
    const computer = computers.find((entry) => entry.deviceId === thisDeviceId) || computers[0] || null;
    const provider = computer && list(computer.apps).length && !list(computer.apps).includes("claude") ? "codex" : "claude";
    const repos = list(shared?.repos).map((repo) => String(repo).toLowerCase().replace(/^.*github\.com\//, ""));
    const folders = list(computer?.folders).filter((folder) => folder.repo && repos.includes(String(folder.repo).toLowerCase())).map((folder) => folder.path);
    return {
      principals, deviceId: computer?.deviceId || "", folders, addedFolders: [], provider,
      mode: computer?.taskPermissions?.[provider] && modeOf(provider, computer.taskPermissions[provider]) ? computer.taskPermissions[provider] : modeOf(provider, usualPermission[provider]) ? usualPermission[provider] : modesOf(provider)[0].id,
      instructions: "", holdHighRisk: true, chat: false, chatAbout: "", boardId: shared?.boardId || boardId || "", ...(relayId ? { originRelayId: relayId } : {}),
    };
  }
  /** A draft from a permission, to edit it. */
  function draftFromPermission(permission) {
    return {
      principals: list(permission.principals).map((principal) => ({ ...principal })),
      deviceId: permission.deviceId, folders: list(permission.folders).map((folder) => folder.path), addedFolders: [],
      provider: providerOf(permission.provider), mode: permission.permissionMode, instructions: permission.instructions || "",
      holdHighRisk: permission.holdHighRisk !== false, chat: permission.chat?.enabled === true, hadChat: Boolean(permission.chat), chatAbout: permission.chat?.about || "", boardId: permission.boardId || "", name: permission.name,
    };
  }

  // --- 5c, 7a: notices filed to the host ------------------------------------------------

  const RESOLUTION_WORDS = { allow: "You allowed it", deny: "You denied it", answer: "You answered it", stop: "You stopped it", run_anyway: "You ran it anyway", not_now: "You left it as an ordinary Task", approve_folder: "You approved the folder", carry_on: "You carried it on", running: "It carried on", done: "It finished", stopped: "It stopped", failed: "It failed", declined: "It became an ordinary Task" };
  /** `ctx`: { at, title, host, permission, busy }. */
  function noticeHtml(notice, ctx = {}) {
    if (!notice || !notice.kind) return "";
    const host = firstName(ctx.host) || "you";
    if (notice.kind === "joined") {
      const person = notice.userName || "Someone";
      const first = firstName(person);
      const board = notice.boardName || ctx.permission?.boardName || "the board";
      const provider = notice.provider || ctx.permission?.provider;
      const mode = notice.permissionMode || ctx.permission?.permissionMode;
      const device = notice.deviceName || ctx.permission?.deviceName || "your computer";
      const others = list(ctx.permission?.principals).filter((principal) => principal.kind === "person" && principal.userId !== notice.userId).map((principal) => firstName(principal.name));
      const resolved = notice.resolution;
      const pending = ctx.busy;
      const actions = resolved
        ? `<span class="ae-text muted">${esc(resolved.kind === "stopped_covering" ? `You stopped covering ${first} · ${clockAmPm(resolved.at)}. ${first}’s Tasks arrive as ordinary Tasks.` : `You kept covering ${first} · ${clockAmPm(resolved.at)}.`)}</span>${resolved.kind === "stopped_covering" && notice.permissionId ? `<div class="ae-actions">${btn(`Cover ${esc(first)} again`, "line", { "data-ae-cover": notice.permissionId, "data-ae-user": notice.userId, "data-ae-notice": ctx.id }, { disabled: pending })}</div>` : ""}`
        : `<div class="ae-actions">${btn(`Stop covering ${esc(first)}`, "danger", { "data-ae-uncover": notice.permissionId, "data-ae-user": notice.userId, "data-ae-notice": ctx.id }, { disabled: pending })}${btn("Keep", "line", { "data-ae-keep": notice.permissionId, "data-ae-user": notice.userId, "data-ae-notice": ctx.id }, { disabled: pending })}</div>
           <span class="ae-note">${esc(`Stop covering ${first} keeps the permission for ${others.length ? `${listNames(others)} and everyone else` : "everyone else"} on ${board}. ${first}’s Tasks then arrive as ordinary Tasks.`)}</span>`;
      return `<div class="ae-notice joined" data-stop="1"><span class="ae-notice-kicker">${ICON.bolt(11)}${esc(`Auto-execute · ${board} · ${clockAmPm(ctx.at)}`)}</span>
        <span class="ae-notice-who">${avatarHtml(person, 26, "big")}<span class="ae-notice-title">${esc(`${person} joined ${board}, and is now covered`)}</span></span>
        <span class="ae-notice-text">${esc(`${notice.invitedByName ? `${firstName(notice.invitedByName)} invited ${first} to ${board}. ` : ""}Your Auto-execute permission for ${board} covers everyone on the board, so ${first}’s Tasks now start on ${device} without asking you, in ${appLabel(provider)} with ${modeLabel(provider, mode)}.`)}</span>
        ${actions}${ctx.errorHtml || ""}</div>`;
    }
    const sender = notice.senderName || "Someone";
    const where = notice.permissionName ? ` running under Auto-execute: ${notice.permissionName}` : " running on your computer";
    const resolved = notice.resolution;
    const tail = resolved
      ? `<span class="ae-text muted">${esc(`${RESOLUTION_WORDS[resolved.kind] || "Answered"} at ${clockAmPm(resolved.at)}.`)}</span>`
      : `<span class="ae-text muted">${esc(`It’s waiting and won’t time out. ${firstName(sender)} sees “Waiting on ${host}”.`)}</span>`;
    return `<div class="ae-notice needs${resolved ? " resolved" : ""}" data-stop="1"><span class="ae-notice-kicker">${ICON.bell()}${esc(`Needs you · Relay on this computer · ${clockAmPm(ctx.at)}`)}</span>
      <span class="ae-notice-title">${esc(ctx.title || `${firstName(sender)}’s Task needs you`)}</span>
      <span class="ae-notice-text"><strong>${esc(notice.taskTitle || "The Task")}</strong>${esc(`, from ${sender},${where}${notice.folder ? ` in ${displayFolder(notice.folder)}` : ""}.`)}</span>
      ${notice.needs === "question" && notice.question ? `<span class="ae-notice-text">${esc(`“${notice.question}”`)}</span>` : notice.command ? `<span class="ae-command">${esc(notice.command)}</span>` : ""}
      ${tail}<span>${notice.agentChatId ? btn("Open the chat", resolved ? "line" : "primary", { "data-ac-open": notice.agentChatId }) : btn("Open the Task", resolved ? "line" : "primary", { "data-ae-open-task": notice.taskRelayId })}</span></div>`;
  }

  // --- 8c: usage -------------------------------------------------------------------------

  /** `ctx`: { boardName, period, loading, error, all, now, person }. */
  function usageHtml(usage, ctx = {}) {
    const now = ctx.now || Date.now();
    const period = ctx.period || "30d";
    let html = backHeadHtml("Usage of your computer", `${ctx.boardName ? `${ctx.boardName} · ` : ""}only you see it`, { "data-ae-usage-back": "1" });
    html += `<div class="ae-periods">${[["7d", "7 days"], ["30d", "30 days"], ["month", "Month"]].map(([id, label]) => `<button type="button" class="ae-period${period === id ? " on" : ""}" data-ae-period="${id}" aria-pressed="${period === id ? "true" : "false"}">${label}</button>`).join("")}</div>`;
    if (!usage) return `<div class="ae-page" data-stop="1">${html}<p class="ae-quiet">${esc(ctx.error || "Loading…")}</p></div>`;
    const totals = usage.totals || {};
    html += `<p class="ae-usage-sum"><strong>${esc(formatDuration(totals.activeMs || 0))}</strong> in ${esc(totals.runs || 0)} ${totals.runs === 1 ? "run" : "runs"}, about <strong>${esc(formatUsd(totals.costUsd || 0))}</strong> at API prices.</p>`;
    html += `<p class="ae-usage-cap">An estimate; your subscription covers it.</p>`;
    const people = list(usage.people);
    if (people.length) {
      html += `<h2 class="ae-sec tight">People</h2>${people.map((person) => person.runs
        ? `<button type="button" class="ae-person${ctx.person === person.userId ? " on" : ""}" data-ae-person="${esc(person.userId || "")}">${avatarHtml(person.name, 20)}<span class="ae-grow">${esc(person.name)}</span><span class="ae-muted small">${esc(`${person.runs} ${person.runs === 1 ? "run" : "runs"}`)}</span><span>${esc(formatUsd(person.costUsd))}</span><span class="ae-chev">${ICON.chevRight()}</span></button>`
        : `<span class="ae-person quiet">${avatarHtml(person.name, 20)}<span class="ae-grow">${esc(person.name)}</span><span class="small">${esc(joinedWords(person.joinedAt, now) || "no runs yet")}</span></span>`).join("")}`;
    }
    const runs = list(usage.runs);
    const shown = ctx.all ? runs : runs.slice(0, 3);
    html += `<h2 class="ae-sec tight">Latest runs</h2>${shown.length ? shown.map((run) => {
      const live = run.state === "running";
      const cost = formatUsd(costOf(run.provider, run.usage));
      const minutes = formatDuration(run.usage?.activeMs || (live && run.startedAt ? now - (dateOf(run.startedAt)?.getTime() || now) : 0));
      return `<button type="button" class="ae-urun" ${run.agentChatId ? `data-ac-open="${esc(run.agentChatId)}"` : `data-ae-open-task="${esc(run.relayId)}"`}><span class="ae-urun-copy"><span class="ae-urun-title">${esc(run.taskTitle)}</span>${live ? `<span class="ae-urun-sub ae-green">${esc(`● Running · ${minutes}`)}</span>` : `<span class="ae-urun-sub">${esc(`${dayMonth(run.startedAt || run.createdAt)} · ${minutes}`)}</span>`}</span><span class="${live ? "ae-muted" : ""}">${esc(live ? `so far ${cost}` : cost)}</span></button>`;
    }).join("") : '<p class="ae-quiet">No runs in this period.</p>'}`;
    html += `<div class="ae-usage-links">${runs.length > 3 && !ctx.all ? '<button type="button" class="ae-link" data-ae-usage-all="1">All runs</button>' : ""}<button type="button" class="ae-link" data-ae-usage-web="1">Details on the website${ICON.out()}</button></div>`;
    return `<div class="ae-page" data-stop="1">${html}</div>`;
  }

  return {
    esc, firstName, displayFolder, ICON, svg, btn, avatarHtml, backHeadHtml, stepRowHtml, dayKey: (value) => { const date = dateOf(value); return date ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` : ""; }, sameDay, dateOf, suggestedAbout, formatTokens, formatUsd, formatDuration, totalTokens, costOf, clock, clockAmPm, dayMonth,
    MODES, modeLabel, modeShort, neverAsks, appLabel, whoWords, principalsWords,
    alwaysLineHtml, runBlockHtml, senderBlockHtml, ownUpdatesHtml, timeLeftWords,
    permissionCardHtml, agentsSectionHtml, boardPanelHtml, agentsAsks, agentsWorking,
    settingsPageHtml, formStepOneHtml, formStepTwoHtml, formInput, formProblem, newDraft, draftFromPermission, formFolders, formBoard,
    noticeHtml, usageHtml,
  };
});
