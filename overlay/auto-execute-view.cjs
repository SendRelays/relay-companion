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
  function providerOf(provider) { return provider === "codex" ? "codex" : "claude"; }
  function modesOf(provider) { return MODES[providerOf(provider)]; }
  function modeOf(provider, mode) { return modesOf(provider).find((entry) => entry.id === mode) || null; }
  function modeLabel(provider, mode) { return modeOf(provider, mode)?.label || String(mode || ""); }
  function modeShort(provider, mode) { return modeOf(provider, mode)?.short || String(mode || ""); }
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
    cloud: (size = 12) => svg(size, '<path d="M4.6 12.5h6.9a2.7 2.7 0 00.4-5.4 4 4 0 00-7.7-.6 3 3 0 00.4 6z"/>'),
    plus: (size = 14) => svg(size, '<path d="M8 3.5v9M3.5 8h9"/>', 1.5),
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

  /** The board a Task's sender shares with you, for a new permission. */
  function boardsWith(form, userId) {
    return list(form?.boards).filter((board) => list(board.members).some((member) => member.userId === userId));
  }

  // --- 4a–4f: a received Task's run --------------------------------------------------

  const RUN_TONE = { running: "green", held_risk: "amber", held_folder: "amber", held_cloud: "amber", waiting_trust: "amber", needs_you: "amber", checking: "muted", limit: "red", stopped: "red", failed: "red", done: "done" };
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
  /**
   * One update on a Task: its highlight, and the text that opens under it when
   * it is pressed. `openAt` is the `at` of the one that is open, so two
   * are never open at once. An update from before highlights shows the
   * start of its text and opens to all of it; one short enough to read whole
   * has nothing to open.
   */
  const UPDATE_HIGHLIGHT_MAX = 60;
  function updateRowHtml(update, openAt = "") {
    const text = String(update.text || "");
    const highlight = String(update.highlight || "");
    const at = clock(update.at);
    if (highlight ? !text || text === highlight : text.length <= UPDATE_HIGHLIGHT_MAX) return stepRowHtml(highlight || text, { at });
    const open = Boolean(openAt) && openAt === update.at;
    return `<div class="ae-update${highlight ? "" : " plain"}"><button class="ae-step" type="button" data-ae-update="${esc(update.at)}" aria-expanded="${open}"><span class="ae-step-mark"><span class="ae-mark green">${ICON.check()}</span></span><span class="ae-step-text">${esc(highlight || text)}</span>${at ? `<span class="ae-step-at">${esc(at)}</span>` : ""}<svg class="ae-update-chev" width="9" height="6" viewBox="0 0 9 6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l3.5 3.5L8 1"/></svg></button>${highlight ? `<div class="ae-update-text">${esc(text)}</div>` : ""}</div>`;
  }
  function statusLineHtml(tone, text, end = "") {
    return `<div class="ae-status ${tone}"><span class="ae-status-dot"></span><span class="ae-status-text">${esc(text)}</span>${end}</div>`;
  }
  const inCloud = (run) => run?.place === "cloud";
  function runHeadHtml(run) {
    const name = run.permissionName ? `Auto-execute: ${run.permissionName}` : run.trigger === "phone" ? "Run from your phone" : "Auto-execute";
    return `<div class="ae-run-head"><span class="ae-bolt">${ICON.bolt()}</span><span class="ae-run-name">${esc(name)}</span><span class="ae-run-mode${inCloud(run) ? " cloud" : ""}">· ${inCloud(run) ? `${ICON.cloud()} Cloud` : esc(modeShort(run.provider, run.permissionMode))}</span></div>`;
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
    const cloud = inCloud(run);
    const openSession = cloud ? (run.sessionUrl ? btn(`Open in Claude${ICON.out()}`, "line", { "data-ae-session": run.relayId }) : "") : btn("Open session", "line", { "data-ae-session": run.relayId }, { disabled: busy });
    const hold = run.hold || {};
    const app = appLabel(run.provider);
    const tone = RUN_TONE[run.state] || "muted";
    let body = "";
    switch (run.state) {
      case "running": {
        const since = run.startedAt ? formatDuration(now - (dateOf(run.startedAt)?.getTime() || now)) : "";
        const activity = String(run.activity || "").replace(/\s+now$/, "");
        body += ctx.whyHtml || statusLineHtml("green", `${run.trigger === "phone" ? "Running" : "Running automatically"}${since ? ` · ${since}` : ""}`);
        body += `<div class="ae-steps">${stepsHtml(run.steps)}${activity ? stepRowHtml(activity, { mark: "live", at: "now" }) : ""}</div>`;
        body += usageLineHtml(run, { live: true });
        body += ctx.followsHtml || "";
        if (cloud) {
          body += '<span class="ae-note">It keeps going with your computer off. To stop it, open it in Claude.</span>';
          body += ctx.asking ? ctx.verbsHtml || "" : `<div class="ae-actions">${openSession}<span class="ae-grow"></span>${ctx.doneHtml || ""}</div>`;
          break;
        }
        body += ctx.asking ? ctx.verbsHtml || "" : `<div class="ae-actions">${btn("Stop", ctx.whyHtml ? "line" : "danger", { "data-ae-answer": "stop", "data-ae-run": id }, { icon: ctx.whyHtml ? "" : ICON.stop(), disabled: busy })}${openSession}<span class="ae-grow"></span>${ctx.doneHtml || ""}</div>`;
        break;
      }
      case "checking":
        body += statusLineHtml("muted", "Checking it for risks first");
        body += `<span class="ae-note">It starts by itself once the check says it may. Nothing has run.</span>`;
        break;
      case "held_risk":
        body += statusLineHtml("amber", "Held for you: the risk check said high");
        body += `<span class="ae-text muted">${esc(`This permission holds high-risk Tasks. Nothing has run. ${waitingOn}`)}</span>`;
        // Claude's cloud is handed the Task and nothing else.
        if (!cloud) body += `<label class="ae-own"><span class="ae-own-label">Your instructions for this run <span>· added to the permission’s</span></span><textarea rows="2" maxlength="4000" data-ae-run-instructions="${esc(id)}" aria-label="Your instructions for this run"${busy ? " disabled" : ""}></textarea></label>`;
        body += `<div class="ae-actions">${answer("run_anyway", "Run anyway", "amber", {}, { icon: ICON.play() })}${answer("not_now", "Not now", "line")}</div>`;
        body += `<span class="ae-note">Not now leaves it as an ordinary Task: Execute it later, or Reject it.</span>`;
        break;
      case "held_cloud": {
        const at = clock(run.heldSince || run.updatedAt);
        const [head, missed, why] = {
          refused: ["Waiting for you: Claude didn’t start it", "Claude refused to start it", "Claude may have removed or changed what Relay starts there. The Task hasn’t started."],
          limit: ["Waiting for you: your Claude plan is at its limit", "Claude won’t start more cloud sessions now", "Cloud tries this Task again by itself."],
          quiet: ["Waiting for you: nothing has come back", "Nothing heard from it for hours", "It opened the Task and then went quiet. Open it in Claude to see where it stopped."],
        }[hold.reason] || ["Waiting for you: Cloud didn’t start it", "Didn’t open the Task in 3 minutes", "Claude is probably asking before it uses Relay. The Task hasn’t started."];
        body += statusLineHtml("amber", head);
        body += `<div class="ae-steps">${stepsHtml(run.steps)}${list(run.steps).some((entry) => entry.text === missed) ? "" : stepRowHtml(missed, { mark: "cross", at })}</div>`;
        body += `<span class="ae-note">${esc(`${why} ${waitingOn}`)}</span>`;
        const first = hold.reason === "quiet" && openSession ? openSession.replace("ae-btn line", "ae-btn amber")
          : ctx.cloudReady || hold.reason === "limit" ? answer("carry_on", "Try Cloud again", "amber") : btn("Fix Cloud", "amber", { "data-ae-cloud": "fix" }, { disabled: busy });
        body += `<div class="ae-actions wrap">${first}${hold.reason === "quiet" ? "" : btn("Run on this computer", "line", { "data-ae-cloud": "here", "data-ae-run": id, "data-ae-task": run.relayId }, { disabled: busy })}${answer("not_now", "Not now", "line")}</div>`;
        break;
      }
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
          body += `<div class="ae-ask-box"><span class="ae-ask-title">${esc(app)} asks you</span><span class="ae-text">${esc(`“${hold.text || ""}”`)}</span>${cloud ? "" : ctx.answerHtml || ""}</div>`;
          if (cloud) {
            body += `<div class="ae-actions">${openSession}</div><span class="ae-note">${esc(`It runs in the cloud, so you answer it in Claude. ${waitingOn}`)}</span>`;
            break;
          }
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
    return `<div class="ae-run" data-tone="${tone}" data-ae-state="${esc(run.state)}">${risk}${run.state === "running" && ctx.whyHtml ? "" : runHeadHtml(run)}${body}${ctx.errorHtml || ""}</div>`;
  }

  // --- 6d–6f: the sender's view of a Task -----------------------------------------

  /** `ctx`: { host, done, doneAt, resultHtml, timeLeft, now, openAt }: openAt is the open update. */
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
      return updateRowHtml(update, ctx.openAt);
    });
    // The waiting step is the last update while it waits; if the update has not landed yet, the step still shows.
    if (waiting && !list(updates).some((update) => update.kind === "waiting")) rows.push(stepRowHtml("Their agent stopped to ask them something. You don’t need to do anything; it carries on when they answer.", { mark: "wait", strong: `Waiting on ${host}.` }));
    if (!ctx.done && !waiting) rows.push(stepRowHtml(`${host}’s agent is working on it`, { mark: "live", at: "now" }));
    return `<div class="ae-sender">${line}<span class="ae-label">${esc(`Updates from ${host}’s agent`)}</span><div class="ae-steps ae-updates">${rows.join("")}</div></div>`;
  }

  /**
   * The recipient's own copy of a Task being worked on: the same updates their
   * agent posts for the sender, so a run they started is never only "In
   * progress". `ctx`: { timeLeft, stopped, now, openAt }.
   */
  function ownUpdatesHtml(updates, ctx = {}) {
    const left = ctx.stopped ? "" : timeLeftWords(ctx.timeLeft, ctx.now);
    const rows = list(updates).filter((update) => update.kind !== "waiting" && update.text)
      .map((update) => updateRowHtml(update, ctx.openAt));
    if (!rows.length && !left) return "";
    if (!ctx.stopped) rows.push(stepRowHtml(`Working on it${left ? ` · ${left}` : ""}`, { mark: "live", at: "now" }));
    return `<div class="ae-sender ae-own"><span class="ae-label">Updates from your agent</span><div class="ae-steps ae-updates">${rows.join("")}</div></div>`;
  }

  // --- 3a, 1d: permissions -----------------------------------------------------------

  /** Agents' Needs you and Working now rows for runs (3a, 5d). */
  const NEEDS_WORDS = { held_risk: "held: high risk", held_folder: "wants another folder", held_cloud: "Cloud didn’t start it", waiting_trust: "waits for a trusted folder", limit: "stopped at your usage limit" };
  function agentsAsks(overview, { boardId = "", now = Date.now() } = {}) {
    return list(overview?.runs).filter((run) => ["held_risk", "held_folder", "held_cloud", "waiting_trust", "needs_you", "limit"].includes(run.state) && (!boardId || run.boardId === boardId))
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

  /** `ctx`: { permissions: [{ key, label, value, options:[[id,label]] }], runTasks, custom: { profile, instructions }, executes }. */
  function settingsPageHtml(ctx = {}) {
    const row = (name, sub, end) => `<div class="ae-set-row"><span class="ae-set-copy"><span class="ae-set-name">${esc(name)}</span><span class="ae-set-sub">${sub}</span></span>${end}</div>`;
    const select = (entry) => `<span class="ae-select"><select data-ae-task-permission="${esc(entry.key)}" aria-label="${esc(`${entry.label} Task permission`)}">${entry.options.map(([value, label]) => `<option value="${esc(value)}"${value === entry.value ? " selected" : ""}>${esc(label)}</option>`).join("")}</select><span class="ae-select-face">${esc(entry.options.find(([value]) => value === entry.value)?.[1] || entry.value)}${ICON.chevDown()}</span></span>`;
    let html = backHeadHtml("Settings", "", { "data-ae-back": "settings" });
    // Your profile and custom instructions are everyone's; the rest only where Tasks can run.
    const open = (name, sub, page) => `<button type="button" class="ae-set-row ae-set-open" data-cu-page="${page}"><span class="ae-set-copy"><span class="ae-set-name">${name}</span><span class="ae-set-sub">${sub}</span></span>${ICON.chevRight()}</button>`;
    if (ctx.custom) html += open("Your profile", "Your name and bio, as other people see them", "profile") + open("Custom instructions", "What your agents follow with each person and board", "custom");
    if (ctx.executes === false) return `<div class="ae-page" data-stop="1">${html}</div>`;
    if (list(ctx.permissions).length) {
      html += `<h2 class="ae-sec">Your agent</h2>${ctx.permissions.map((entry) => row(entry.label, "Task permission", select(entry))).join("")}`;
    }
    html += `<h2 class="ae-sec">This computer</h2>${row("Run Tasks on this computer", "Lets Execute, your phone and Auto-execute start work here.", switchHtml(ctx.runTasks, { "data-ae-run-tasks": ctx.runTasks ? "off" : "on", disabled: ctx.runTasksBusy }, "Run Tasks on this computer"))}`;
    if (ctx.cloud) html += `<button type="button" class="ae-set-row ae-set-open" data-ae-cloud="page"><span class="ae-set-copy"><span class="ae-set-name">Cloud</span><span class="ae-set-sub">${esc(ctx.cloud === "Off" ? "Run Tasks while your computers are off" : ctx.cloud)}</span></span>${ICON.chevRight()}</button>`;
    if (ctx.runTasksError) html += `<p class="ae-error pad">${esc(ctx.runTasksError)}</p>`;
    return `<div class="ae-page" data-stop="1">${html}</div>`;
  }
  // --- 2c, 2d: the form ------------------------------------------------------------------

  function formComputer(form, draft) {
    return list(form?.computers).find((computer) => computer.deviceId === draft.deviceId) || null;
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

  // --- Chat (docs/AUTO_EXECUTE.md, "Chat"; the approved canvas "Chat to my agent", frame 4a) ---

  /** "Chess app", from ~/code/chess-app: what the chat is about until you say. */
  function suggestedAbout(form, draft) {
    const folder = list(draft?.folders)[0];
    const name = String(folder || "").replace(/\\/g, "/").split("/").filter(Boolean).pop() || formBoard(form, draft)?.name || "";
    const words = name.replace(/[-_]+/g, " ").trim();
    return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 80);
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
    MODES, modeLabel, modeShort, appLabel,
    runBlockHtml, senderBlockHtml, ownUpdatesHtml, timeLeftWords,
    agentsAsks, agentsWorking,
    settingsPageHtml, newDraft, formFolders, formBoard,
    noticeHtml, usageHtml,
  };
});
