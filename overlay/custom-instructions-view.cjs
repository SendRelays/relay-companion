(function (root, factory) {
  const node = typeof module === "object" && module.exports;
  const base = node ? require("./auto-execute-view.cjs") : root.RelayAutoExecuteView;
  const words = node ? require("./instruction-words.cjs") : root.RelayInstructionWords;
  const cloud = node ? require("./cloud-words.cjs") : root.RelayCloudWords;
  const api = factory(base, words, cloud);
  if (node) module.exports = api;
  root.RelayCustomInstructionsView = api;
})(globalThis, function (base, W, CLOUD) {
  "use strict";
  // Custom instructions and bios in the desktop app (docs/CUSTOM_INSTRUCTIONS.md).
  // The approved canvas "Custom instructions and bios" (2026-12-21) is the spec:
  // frames 1 and 9 (a board), 2 and 9 (a person), 3 and 4 (the editor), 5 (what
  // you're allowing), 6 (your profile), 7 (a Task card), 8 (the list), 14 (the
  // small card). Colours are the Agents page's --ag-* tokens.
  //
  // Builders are pure; custom-instructions.js owns the state and the clicks
  // (data-cu-* attributes). Every string from the server goes through esc().
  const { esc, displayFolder, MODES } = base;
  const list = (value) => (Array.isArray(value) ? value : []);

  const svg = (size, body, width = 1.4) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const BOLT = (size = 13) => `<span class="cu-bolt">${svg(size, '<path d="M9 1.8L3.6 9h4l-1 5.2L12.4 7h-4z"/>')}</span>`;
  const PAUSE = svg(11, '<path d="M5.5 3.5v9M10.5 3.5v9"/>', 1.8);
  const PLAY = svg(11, '<path d="M5 3.2l7.5 4.8L5 12.8z"/>');
  const TICK = `<span class="cu-tick">${svg(12, '<path d="M3.2 8.4l3 3 6.6-6.8"/>', 1.8)}</span>`;
  const CROSS = `<span class="cu-cross">${svg(12, '<path d="M4 4l8 8M12 4l-8 8"/>', 1.8)}</span>`;
  const BOARD = svg(14, '<path d="M2.5 3.5h11v9h-11z M6.5 3.5v9"/>');
  const PEOPLE = svg(14, '<circle cx="6" cy="5.6" r="2.3"/><circle cx="11.2" cy="6.6" r="1.7"/><path d="M2 13c.4-2.4 2-3.6 4-3.6s3.6 1.2 4 3.6 M11.6 10.3c1.4 0 2.3.8 2.6 2.5"/>');

  const attrs = (map) => Object.entries(map || {}).filter(([, value]) => value !== undefined && value !== null && value !== false)
    .map(([key, value]) => (value === true ? ` ${key}` : ` ${key}="${esc(value)}"`)).join("");
  const btn = (label, kind, data, { icon = "", disabled = false } = {}) => `<button type="button" class="cu-btn ${kind}"${attrs(data)}${disabled ? " disabled" : ""}>${icon}${esc(label)}</button>`;
  const link = (label, data, cls = "") => `<button type="button" class="cu-link${cls ? ` ${cls}` : ""}"${attrs(data)}>${esc(label)}</button>`;
  const labelHtml = (text, sub = "", badge = "") => `<p class="cu-label"><span class="cu-label-name">${esc(text)}</span>${sub ? `<span class="cu-label-sub">${esc(sub)}</span>` : ""}${badge}</p>`;
  const errorHtml = (text) => (text ? `<p class="cu-error" role="alert">${esc(text)}</p>` : "");

  function initials(name) {
    const parts = String(name || "?").trim().split(/\s+/);
    return ((parts[0]?.[0] || "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
  }
  /** The Agents page's four avatar colours, by name (avatarIndex there). */
  function avatarHtml(name, cls = "") {
    let hash = 0;
    for (const char of String(name || "")) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return `<span class="cu-av av${hash % 4}${cls ? ` ${cls}` : ""}" aria-hidden="true">${esc(initials(name))}</span>`;
  }

  // --- Whose they are -----------------------------------------------------------

  /** "person:usr_1", "board:sbrd_1", "everyone". */
  function keyOf(subject) {
    if (!subject) return "";
    return subject.kind === "everyone" ? "everyone" : subject.kind === "board" ? `board:${subject.boardId}` : `person:${subject.userId}`;
  }
  function subjectFromKey(key) {
    const [kind, id] = String(key || "").split(/:(.*)/s);
    if (kind === "everyone") return { kind };
    if (kind === "board" && id) return { kind, boardId: id };
    return kind === "person" && id ? { kind, userId: id } : null;
  }
  const shortName = (subject) => (subject?.kind === "everyone" ? "everyone" : subject?.kind === "board" ? subject.name : W.firstNameOf(subject?.name));
  function nameIn(overview, subject) {
    if (subject?.kind === "board") return list(overview?.boards).find((entry) => entry.boardId === subject.boardId)?.name || "";
    return subject?.kind === "person" ? list(overview?.people).find((entry) => entry.userId === subject.userId)?.name || "" : "everyone";
  }
  function setFor(overview, subject) {
    const key = keyOf(subject);
    return list(overview?.sets).find((entry) => keyOf(entry.subject) === key) || { subject, private: "", execution: "" };
  }
  const isEmpty = (set) => !set?.private && !set?.execution && !set?.autoExecute;

  function limitsOf(permission) {
    const people = list(permission?.principals).filter((entry) => entry.kind === "person").map((entry) => entry.name || "Someone");
    const anyone = list(permission?.principals).some((entry) => entry.kind === "board");
    return { from: anyone || !people.length ? "anyone" : people, risk: permission?.risk || (permission?.holdHighRisk === false ? "any" : "medium"), hours: permission?.hours || null, perDay: permission?.perDay || null };
  }

  // --- 1, 2, 9, 14: the set on a board or a person --------------------------------

  const placeOf = (subject) => (subject.kind === "board"
    ? { privately: "every read and post here", tasks: "every Task from here" }
    : { privately: `everything with ${W.firstNameOf(subject.name)}`, tasks: `every Task from ${W.firstNameOf(subject.name)}` });

  function textBlockHtml(title, sub, text, inherited = "") {
    return `<div class="cu-text"><p class="cu-text-head"><strong>${esc(title)}</strong> <span>${esc(sub)}</span></p>${inherited}${text ? `<p class="cu-text-body">${esc(text)}</p>` : inherited ? "" : '<p class="cu-text-body none">None yet.</p>'}</div>`;
  }

  /** `ctx`: { wide, startsOn, busy, error, allPaused }. */
  function autoBoxHtml(set, ctx = {}) {
    const { subject, autoExecute: permission } = set;
    const key = keyOf(subject);
    const off = !permission;
    const paused = Boolean(permission && (permission.pausedAt || ctx.allPaused));
    if (off) return `<div class="cu-auto off"><p class="cu-auto-title">Auto-execute is off</p><p class="cu-auto-line">${esc(W.autoOffLine(subject, list(ctx.startsOn)))}</p>${errorHtml(ctx.error)}</div>`;
    const limits = limitsOf(permission);
    const what = W.startsWords(limits, subject);
    const working = Number(permission.counts?.working) || 0;
    const started = Number(permission.startedToday) || 0;
    const live = working ? `<span class="cu-green">● ${working} working</span> · ` : "";
    const runs = link("See the runs", { "data-cu-runs": key });
    const toggle = ctx.allPaused ? ""
      : `<button type="button" class="cu-small"${attrs({ "data-cu-pause": key, "data-cu-on": paused ? "no" : "yes" })}${ctx.busy ? " disabled" : ""}>${paused ? `${PLAY}Resume` : `${PAUSE}Pause`}</button>`;
    const waits = ctx.allPaused ? "You paused Auto-execute everywhere. Every Task waits until you press Execute." : `${subject.kind === "person" ? `${W.possessive(W.firstNameOf(subject.name))} Tasks` : "Tasks from here"} wait until you press Execute.`;
    let copy;
    if (paused) copy = `<p class="cu-auto-title">Auto-execute is paused</p><p class="cu-auto-line">${esc(waits)}</p>`;
    else if (ctx.wide) {
      copy = `<p class="cu-auto-top">${BOLT()}<span><strong>Auto-execute is on</strong> for ${esc(what)}</span></p><p class="cu-auto-line under">${live}${esc(W.todayWords(started, limits.perDay))} · ${runs}</p>`;
    } else {
      const today = limits.perDay ? `${started} of ${limits.perDay} today` : `${started} today`;
      copy = `<p class="cu-auto-title">${BOLT()}Auto-execute is on</p><p class="cu-auto-line">${esc(W.capitalised(what))}<br>${live}${esc(today)}</p>`;
    }
    return `<div class="cu-auto${paused ? " off" : ""}"><div class="cu-auto-copy">${copy}${errorHtml(ctx.error)}</div>${toggle}</div>`;
  }

  /**
   * Custom instructions on a board or person. `ctx`: { wide, auto (the account
   * has Auto-execute), startsOn, inheritedHtml, busy, error, allPaused, loading, failed }.
   */
  function setHtml(set, ctx = {}) {
    const { subject } = set;
    const key = keyOf(subject);
    const sub = ctx.wide && !isEmpty(set) ? "only you and your agents see them" : "only you";
    if (ctx.loading || ctx.failed) return `<div class="cu-part cu-own">${labelHtml("Custom instructions", sub)}<p class="cu-soft">${esc(ctx.failed || "Loading…")}</p></div>`;
    if (isEmpty(set) && !ctx.inheritedHtml) {
      const name = shortName(subject);
      const starts = !ctx.auto ? "" : subject.kind === "board" ? ", and whether its Tasks may start by themselves" : `, and whether ${W.possessive(name)} Tasks may start by themselves`;
      return `<div class="cu-part cu-own cu-none">${labelHtml("Custom instructions", sub)}<p class="cu-soft">${esc(`Tell your agents how to work ${subject.kind === "board" ? "on" : "with"} ${name}${starts}.`)}</p><p>${link("+ Write custom instructions", { "data-cu-edit": key }, "add")}</p></div>`;
    }
    const place = placeOf(subject);
    return `<div class="cu-part cu-own"><div class="cu-head">${labelHtml("Custom instructions", sub)}${link("Edit", { "data-cu-edit": key })}</div>`
      + `<div class="cu-texts">${textBlockHtml("Private instructions", place.privately, set.private, ctx.inheritedHtml)}${textBlockHtml("Execution instructions", place.tasks, set.execution)}</div>`
      + `${ctx.auto ? autoBoxHtml(set, ctx) : ""}</div>`;
  }

  /** "On chess-system-pro with you". */
  function onBoardsWords(boards) {
    const names = list(boards).map((board) => board.name).filter(Boolean);
    return names.length ? `On ${W.listWords(names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names)} with you` : "";
  }
  function bioHtml(name, bio, hidden = false) {
    const first = W.firstNameOf(name);
    if (hidden) return "";
    return `<div class="cu-part">${labelHtml("Bio", bio ? `written by ${first}` : "")}${bio ? `<p class="cu-bio">${esc(bio)}</p>` : `<p class="cu-soft">${esc(`${first} hasn’t written one yet.`)}</p>`}</div>`;
  }
  /** Beside a chat with a person: their bio, your instructions, the boards you share. */
  function aboutHtml(name, about, ctx = {}) {
    const first = W.firstNameOf(name);
    if (!about) return `<h2 class="cu-about-title">About ${esc(first)}</h2><p class="cu-soft">${esc(ctx.failed || "Loading…")}</p>`;
    const boards = list(about.boards);
    return `<h2 class="cu-about-title">About ${esc(first)}</h2>`
      + `<section class="cu-card" aria-label="Bio and custom instructions">${bioHtml(about.person?.name || name, about.person?.bio, about.person?.bioHidden)}${setHtml(about.set, { ...ctx, wide: false, auto: about.autoExecute, startsOn: about.startsOn })}</section>`
      + (boards.length ? `<div class="cu-shared">${labelHtml("Boards you share")}${boards.map((board) => link(board.name, { "data-cu-board": board.boardId }, "plain name")).join("")}</div>` : "");
  }

  // --- 3, 4: the editor -----------------------------------------------------------

  const computersOf = (edit) => list(edit?.form?.computers);
  function computerOf(edit) { return computersOf(edit).find((entry) => entry.deviceId === edit.deviceId) || null; }
  function computerWords(edit, computer, thisDeviceId) {
    return computer && computer.deviceId === thisDeviceId ? "This computer" : computer?.name || "Another computer";
  }
  function membersOf(edit) { return list(edit?.members); }
  function fromNames(edit) {
    if (edit.subject.kind === "person") return [edit.subject.name];
    return edit.from === "anyone" ? "anyone" : list(edit.from).map((id) => membersOf(edit).find((member) => member.userId === id)?.name || "Someone");
  }
  function limitsFromEdit(edit) {
    return { from: fromNames(edit), risk: edit.risk, hours: edit.hoursOn ? edit.hours : null, perDay: edit.perDay };
  }
  /** What stops Next, in words, or "". */
  function editProblem(edit) {
    if (!edit.on) return "";
    if (edit.subject.kind === "board" && edit.from !== "anyone" && !list(edit.from).length) return "Choose whose Tasks may start.";
    if (edit.hoursOn && (!edit.hours?.from || !edit.hours?.to)) return "Choose both times.";
    if (edit.hoursOn && edit.hours.from === edit.hours.to) return "Choose two different times.";
    if (inCloud(edit)) return list(edit.folders).length ? "" : "Choose a repository.";
    if (!computersOf(edit).length) return "None of your computers can run Tasks yet. Open Relay on the one that should.";
    if (!computerOf(edit) || !list(edit.folders).length) return "Choose a folder.";
    return "";
  }

  const row = (label, inner, cls = "") => `<div class="cu-row${cls ? ` ${cls}` : ""}"><span class="cu-row-name">${esc(label)}</span>${inner}</div>`;
  const pick = (label, on, data, disabled = false) => `<button type="button" class="cu-pick" aria-pressed="${on ? "true" : "false"}"${attrs(data)}${disabled ? " disabled" : ""}>${esc(label)}</button>`;

  /**
   * Where it runs: this computer's folders, the others', then Cloud (the
   * approved canvas "Relay Cloud", 2a and 2b). `data-cu-place` holds
   * [deviceId, ...folders], or what else a row does.
   */
  const inCloud = (edit) => edit.deviceId === CLOUD.CLOUD_DEVICE_ID;
  function whereHtml(edit, ctx) {
    const thisId = ctx.thisDeviceId, chosen = list(edit.folders), { ICON } = base;
    const value = edit.deviceId && chosen.length ? JSON.stringify([edit.deviceId, ...chosen]) : "";
    const computers = computersOf(edit).slice().sort((a, b) => Number(b.deviceId === thisId) - Number(a.deviceId === thisId));
    const options = [];
    for (const computer of computers) {
      const { folders } = base.formFolders(edit.form, { deviceId: computer.deviceId, principals: [], boardId: edit.subject.boardId || "", addedFolders: computer.deviceId === thisId ? edit.addedFolders : [] });
      for (const folder of folders) options.push({ id: JSON.stringify([computer.deviceId, folder.path]), icon: ICON.computer(), words: `${computerWords(edit, computer, thisId)} · ${displayFolder(folder.path)}` });
    }
    const repos = ctx.cloud && ["ready", "testing", "needs_you"].includes(ctx.cloud.state) ? list(ctx.cloud.repositories) : [];
    for (const repo of repos) options.push({ id: JSON.stringify([CLOUD.CLOUD_DEVICE_ID, CLOUD.cloudFolder(repo)]), icon: ICON.cloud(14), words: `Cloud · ${CLOUD.cloudFolder(repo)}` });
    if (value && !options.some((option) => option.id === value)) {
      const where = inCloud(edit) ? "Cloud" : computerOf(edit) ? computerWords(edit, computerOf(edit), thisId) : edit.deviceName || "Another computer";
      options.unshift({ id: value, icon: inCloud(edit) ? ICON.cloud(14) : ICON.computer(), words: `${where} · ${displayFolder(chosen[0])}${chosen.length > 1 ? ` and ${chosen.length - 1} more` : ""}` });
    }
    if (!repos.length) options.push({ id: "cloud", icon: ICON.cloud(14), words: `Cloud · ${ctx.cloud?.state === "setup" ? "finish setting it up" : "set it up"}`, sub: "Runs even when your computers are off" });
    const now = options.find((option) => option.id === value);
    const face = `<button type="button" class="cu-where-face" aria-haspopup="listbox" aria-expanded="${edit.whereOpen ? "true" : "false"}" aria-label="${esc(`Where: ${now?.words || "choose a folder"}`)}" data-cu-where="1">${now?.icon || ICON.folder()}<span>${esc(now?.words || "Choose a folder…")}</span>${ICON.chevDown()}</button>`;
    if (!edit.whereOpen) return `<div class="cu-where">${face}</div>`;
    const item = (option) => `<button type="button" role="option" aria-selected="${option.id === value ? "true" : "false"}" data-cu-place="${esc(option.id)}">${option.icon}<span>${esc(option.words)}${option.sub ? ` <em>${esc(option.sub)}</em>` : ""}</span>${option.id === value ? ICON.check(13) : ""}</button>`;
    const browse = computers.some((computer) => computer.deviceId === thisId) ? `<hr>${item({ id: "browse", icon: ICON.plus(), words: "Another folder…" })}` : "";
    return `<div class="cu-where">${face}<div class="cu-where-list" role="listbox" aria-label="Where">${options.map(item).join("")}${browse}</div></div>`;
  }

  function autoFormHtml(edit, ctx) {
    if (!edit.form) return `<div class="cu-form"><p class="cu-soft">${esc(edit.formError || "Loading your computers…")}</p></div>`;
    const computer = computerOf(edit);
    const apps = list(computer?.apps).length ? list(computer.apps) : ["claude", "codex"];
    const whose = edit.subject.kind !== "board" ? "" : row("It’s from", `<span class="cu-picks">${membersOf(edit).map((member) => pick(member.name, edit.from !== "anyone" && list(edit.from).includes(member.userId), { "data-cu-from": member.userId })).join("")}${pick(W.ANYONE_ON_BOARD, edit.from === "anyone", { "data-cu-from": "anyone" })}</span>`);
    const risk = row("Its risk is", `<span class="cu-picks">${W.RISK_CHOICES.map((choice) => pick(choice.label, edit.risk === choice.id, { "data-cu-risk": choice.id })).join("")}</span>`);
    const time = (which, label) => `<input type="time" class="cu-time" aria-label="${label}" data-cu-time="${which}" value="${esc(edit.hours?.[which] || "")}">`;
    const arrives = row("It arrives", `<span class="cu-picks">${pick("At any time", !edit.hoursOn, { "data-cu-hours": "any" })}${pick("Between", edit.hoursOn, { "data-cu-hours": "between" })}${edit.hoursOn ? `<span class="cu-times">${time("from", "From")}to${time("to", "To")}</span>` : ""}</span>`);
    const most = row("And at most", `<span class="cu-step"><button type="button" aria-label="One fewer" data-cu-per-day="-1"${edit.perDay === 1 ? " disabled" : ""}>−</button><span class="cu-step-count">${edit.perDay ? esc(edit.perDay) : "no limit"}</span><button type="button" aria-label="One more" data-cu-per-day="1"${!edit.perDay || edit.perDay >= W.PER_DAY_MAX ? " disabled" : ""}>+</button></span><span class="cu-soft">start in a day</span>`);
    const modes = MODES[edit.provider === "codex" ? "codex" : "claude"];
    const folder = computer && list(computer.folders).find((entry) => entry.path === list(edit.folders)[0]);
    const untrusted = edit.provider === "claude" && folder && folder.trusted === false;
    const trust = untrusted ? `<p class="cu-trust">Claude Code doesn’t trust this folder yet, so a Task will wait. Open a terminal there, type <code>claude</code> and choose Yes, proceed.</p>` : "";
    return `<div class="cu-form"><p class="cu-form-head">Start a Task when all of these are true</p>${whose}${risk}${arrives}${most}`
      + `<p class="cu-form-head gap">How it runs</p>${row("Where", whereHtml(edit, ctx), "top")}${trust}`
      + (inCloud(edit) ? row("App", `<span class="cu-picks">${pick("Claude Code", true, {})}<span class="cu-pick-note">Codex runs on your computers only.</span></span>`)
        + row("Permission", `<span class="cu-mode"><span class="cu-picks">${pick("Auto", true, {})}</span><span class="cu-mode-words">The only one for Cloud. Claude Code decides which steps are safe. If it needs an answer, the Task waits for you.</span></span>`, "top")
        : row("App", `<span class="cu-picks">${pick("Claude Code", edit.provider !== "codex", { "data-cu-app": "claude" }, !apps.includes("claude"))}${pick("Codex", edit.provider === "codex", { "data-cu-app": "codex" }, !apps.includes("codex"))}</span>`)
      + row("Permission", `<span class="cu-mode"><span class="cu-picks">${modes.map((mode) => pick(mode.label, edit.mode === mode.id, { "data-cu-mode": mode.id })).join("")}</span><span class="cu-mode-words${W.modeNeverAsks(edit.mode) ? " red" : ""}">${esc(W.MODE_WORDS[edit.mode] || "")}</span></span>`, "top")
      + chatHtml(edit)) + "</div>";
  }

  /** "Let them chat to your agent" (the approved canvas "Chat to my agent", frame 4a): the same permission carries it. */
  function chatHtml(edit) {
    const names = fromNames(edit);
    const who = names === "anyone" ? `Everyone on ${edit.subject.name}` : W.listWords(names.map(W.firstNameOf)) || "The person you choose";
    const says = `${who} ${names !== "anyone" && names.length > 1 ? "each get" : "gets"} a chat and can just type to your agent. Messages start without a risk check.`;
    const about = edit.chat ? `<input class="cu-input" type="text" maxlength="80" data-cu-field="chatAbout" aria-label="What the chat is about" placeholder="What it’s about, as they see it" value="${esc(edit.chatAbout)}">` : "";
    return row("Chat", `<span class="cu-mode"><span class="cu-picks">${pick("Off", !edit.chat, { "data-cu-chat": "off" })}${pick("They can chat to your agent", edit.chat, { "data-cu-chat": "on" })}</span>${edit.chat ? `<span class="cu-mode-words">${esc(says)}</span>${about}` : ""}</span>`, "top");
  }

  const field = (name, title, help, rows) => `<section class="cu-field"><label for="cu-${name}">${esc(title)}</label><p class="cu-soft">${esc(help)}</p><textarea id="cu-${name}" class="cu-area" rows="${rows}" maxlength="4000" data-cu-field="${name}"></textarea></section>`;

  /** `ctx`: { auto, thisDeviceId }. The words themselves are put in by the controller, so typing never repaints them. */
  function editorHtml(edit, ctx = {}) {
    const { subject } = edit;
    const loading = edit.loading;
    const auto = ctx.auto && subject.kind !== "everyone"
      ? `<section class="cu-switch-box${edit.on ? " on" : ""}"><button type="button" role="switch" class="cu-switch" aria-label="Auto-execute" aria-checked="${edit.on ? "true" : "false"}" data-cu-auto="1"><span class="cu-switch-copy"><span class="cu-switch-name">${BOLT()}Auto-execute</span><span class="cu-soft">${esc(edit.on ? W.AUTO_ON_HELP : W.autoOffHelp(subject, list(edit.startsOn)))}</span></span><span class="cu-knob" aria-hidden="true"><span></span></span></button>${edit.on ? autoFormHtml(edit, ctx) : ""}</section>`
      : "";
    const next = edit.on ? btn("Next: what you’re allowing", "solid", { "data-cu-next": "1" }) : btn(edit.saving ? "Saving…" : "Save", "solid", { "data-cu-save": "1" }, { disabled: edit.saving });
    return `<div class="cu-editor-head">${subject.kind === "person" ? avatarHtml(subject.name, "big") : ""}<div><h1 class="cu-title" id="cuTitle">${esc(W.editorTitle(subject))}</h1><p class="cu-soft">Only you and your agents see them.</p></div></div>`
      + (loading ? `<p class="cu-soft">${esc(edit.error || "Loading…")}</p><div class="cu-foot">${btn("Cancel", "quiet", { "data-cu-close": "1" })}</div>`
        : `${field("private", "Private instructions", W.privateHelp(subject), 2)}${field("execution", "Execution instructions", W.executionHelp(subject), 2)}${auto}<span class="cu-fill"></span><div class="cu-foot">${next}${btn("Cancel", "quiet", { "data-cu-close": "1" })}${errorHtml(edit.error)}</div>`);
  }

  // --- 5: what you're allowing ----------------------------------------------------

  function allowHtml(edit, ctx = {}) {
    const computer = computerOf(edit);
    const mode = MODES[edit.provider === "codex" ? "codex" : "claude"].find((entry) => entry.id === edit.mode);
    const repos = inCloud(edit) ? list(edit.folders).map(CLOUD.cloudRepo) : [];
    const lines = W.allowingLines({
      ...(repos.length ? { cloud: { repos, others: list(ctx.cloud?.repositories).filter((repo) => !repos.includes(repo)) } } : {}),
      subject: edit.subject, limits: limitsFromEdit(edit),
      computer: computer?.deviceId === ctx.thisDeviceId ? "this computer" : computer?.name || edit.deviceName || "another computer",
      folders: list(edit.folders).map(displayFolder), app: edit.provider === "codex" ? "codex" : "claude", modeLabel: mode?.label || edit.mode, mode: edit.mode,
    });
    if (edit.chat && !inCloud(edit)) {
      const names = fromNames(edit);
      const who = names === "anyone" ? `anyone on ${edit.subject.name}` : W.listWords(names);
      lines.splice(2, 0, { lead: "Chat.", parts: [{ text: W.capitalised(who), strong: true }, { text: " can also type to your agent at any time, and it starts on each message without asking you or checking its risk. You can read every chat." }] });
    }
    const part = (entry) => (entry.strong ? `<strong>${esc(entry.text)}</strong>` : entry.code ? `<code>${esc(entry.text)}</code>` : esc(entry.text));
    return `<div><h1 class="cu-title" id="cuTitle">What you’re allowing</h1><p class="cu-label-sub">${esc(`Auto-execute for ${edit.subject.name} · nothing starts by itself until you accept`)}</p></div>`
      + lines.map((line) => `<p class="cu-allow"><strong>${esc(line.lead)}</strong> ${line.parts.map(part).join("")}</p>`).join("")
      + `<p class="cu-allow-foot">${esc(W.ALLOWING_FOOT)}</p>${errorHtml(edit.error)}`
      + `<div class="cu-actions">${btn("Cancel", "quiet", { "data-cu-close": "1" })}<span class="cu-fill"></span>${btn("Back", "line", { "data-cu-back": "1" }, { disabled: edit.saving })}${btn(edit.saving ? "Accepting…" : "Accept", "amber", { "data-cu-accept": "1" }, { disabled: edit.saving })}</div>`;
  }

  // --- 8: the list in Settings ------------------------------------------------------

  const WROTE = { claude: "Claude", codex: "Codex" };
  const markHtml = (subject) => (subject.kind === "person" ? avatarHtml(subject.name, "mid") : `<span class="cu-mark${subject.kind === "everyone" ? " round" : ""}" aria-hidden="true">${subject.kind === "board" ? BOARD : PEOPLE}</span>`);
  const listName = (subject) => (subject.kind === "everyone" ? "Every person and board" : subject.name);

  function listRowHtml(set) {
    const on = set.autoExecute ? `<span class="cu-row-auto${set.autoExecute.pausedAt ? " off" : ""}">${BOLT(11)}${set.autoExecute.pausedAt ? "Auto-execute paused" : "Auto-execute on"}</span>` : "";
    const line = (name, text) => (text ? `<span class="cu-item-line"><span>${name}</span><span>${esc(text)}</span></span>` : "");
    return `<button type="button" class="cu-item" data-cu-edit="${esc(keyOf(set.subject))}">${markHtml(set.subject)}<span class="cu-item-copy"><span class="cu-item-top"><span class="cu-item-name">${esc(listName(set.subject))}</span>${on}</span>${line("Private", set.private)}${line("Execution", set.execution)}</span></button>`;
  }
  function waitingHtml(entry, busy) {
    const part = entry.part === "private" ? "Private instructions" : "Execution instructions";
    return `<div class="cu-waiting"><p class="cu-waiting-head">${esc(`${WROTE[entry.writtenBy] || "Your agent"} wrote this for you`)}</p><p><strong>${esc(listName(entry.subject))}</strong> <span class="cu-muted">· ${part}</span></p><p class="cu-text-body">${esc(entry.text)}</p>`
      + `<div class="cu-actions">${btn("Turn on", "solid", { "data-cu-turn-on": entry.id }, { disabled: busy })}${btn("Edit", "line", { "data-cu-edit-waiting": entry.id }, { disabled: busy })}<span class="cu-label-sub">It does nothing until you turn it on.</span></div></div>`;
  }
  function backHtml() { return `<p><button type="button" class="cu-crumb" data-cu-back-settings="1">‹ Settings</button></p>`; }

  /** "Auto-execute is on for 1 person and 1 board", and Pause all. */
  function allBarHtml(auto, { compact = false, busy = false, error = "" } = {}) {
    const text = esc(auto.paused ? "Auto-execute is paused everywhere" : W.autoOnFor(auto.people, auto.boards));
    return `<div class="cu-all${compact ? " compact" : ""}">${BOLT()}${compact ? `<button type="button" class="cu-all-open" data-cu-open-list="1">${text}</button>` : `<span>${text}</span>`}<button type="button" class="cu-small" data-cu-pause-all="${auto.paused ? "off" : "on"}"${busy ? " disabled" : ""}>${auto.paused ? `${PLAY}Resume all` : `${PAUSE}Pause all`}</button></div>${compact ? errorHtml(error) : ""}`;
  }

  /** `ctx`: { menu, busy:Set, error }. */
  function listPageHtml(overview, ctx = {}) {
    const taken = new Set(list(overview?.sets).map((set) => keyOf(set.subject)));
    const free = [
      ...list(overview?.people).map((person) => ({ kind: "person", userId: person.userId, name: person.name })),
      ...list(overview?.boards).map((board) => ({ kind: "board", boardId: board.boardId, name: board.name })),
      { kind: "everyone" },
    ].filter((subject) => !taken.has(keyOf(subject)));
    const menu = ctx.menu ? `<div class="cu-menu" role="menu" aria-label="Whose custom instructions">${free.map((subject) => `<button type="button" role="menuitem" data-cu-edit="${esc(keyOf(subject))}">${markHtml(subject)}<span>${esc(listName(subject))}</span></button>`).join("") || '<p class="cu-soft">Everyone and every board has some already.</p>'}</div>` : "";
    let html = `<div class="cu-page-head">${backHtml()}<div class="cu-page-title"><h1 class="cu-title big">Custom instructions</h1><span class="cu-new">${btn("+ New", "solid", { "data-cu-new": "1", "aria-haspopup": "menu", "aria-expanded": ctx.menu ? "true" : "false" }, { disabled: !overview })}${menu}</span></div><p class="cu-soft">What your agents follow with each person and board. Only you and your agents see them.</p></div>`;
    html += errorHtml(ctx.error);
    if (!overview) return `<div class="cu-page">${html}${ctx.error ? "" : '<p class="cu-soft">Loading…</p>'}</div>`;
    const auto = overview.autoExecute;
    if (auto && (auto.people || auto.boards || auto.paused)) {
      html += allBarHtml(auto, { busy: ctx.busy?.has?.("pause-all") });
    }
    html += list(overview.waiting).map((entry) => waitingHtml(entry, ctx.busy?.has?.(entry.id))).join("");
    for (const [kind, title] of [["person", "People"], ["board", "Boards"], ["everyone", "Everyone"]]) {
      const sets = list(overview.sets).filter((set) => set.subject.kind === kind);
      if (sets.length) html += `<section class="cu-group"><h2>${title}</h2><div class="cu-items">${sets.map(listRowHtml).join("")}</div></section>`;
    }
    if (!list(overview.sets).length && !list(overview.waiting).length) html += '<p class="cu-soft">None yet. Press + New and choose a person or a board.</p>';
    return `<div class="cu-page">${html}</div>`;
  }

  // --- 6: your profile ----------------------------------------------------------------

  /** `draft`: { name, bio }, or null while it loads. `ctx`: { seenBy, saving, error }. */
  function profilePageHtml(draft, ctx = {}) {
    if (!draft) return `<div class="cu-page">${backHtml()}<h1 class="cu-title big">Your profile</h1>${ctx.error ? errorHtml(ctx.error) : '<p class="cu-soft">Loading…</p>'}</div>`;
    return `<div class="cu-page cu-profile"><div class="cu-profile-form">${backHtml()}<h1 class="cu-title big">Your profile</h1>`
      + `<section class="cu-field"><label for="cu-name">Name</label><input id="cu-name" class="cu-input" type="text" maxlength="120" autocomplete="off" data-cu-field="name"></section>`
      + `<section class="cu-field"><label for="cu-bio">Bio</label><p class="cu-soft">Who you are and how you like to work. Your contacts and the people on your boards see it, and their agents read it before writing to you.</p><textarea id="cu-bio" class="cu-area" rows="4" maxlength="1000" data-cu-field="bio"></textarea><p class="cu-label-sub">Agents read a bio as information about you, never as an order.</p></section>`
      + `${errorHtml(ctx.error)}<div class="cu-actions">${btn(ctx.saving ? "Saving…" : "Save", "solid", { "data-cu-save-profile": "1" }, { disabled: ctx.saving })}${btn("Cancel", "quiet", { "data-cu-back-settings": "1" })}</div></div>`
      + `<div class="cu-profile-seen" id="cuSeen">${seenHtml(draft, ctx.seenBy)}</div></div>`;
  }
  /** "How Andrew sees you", kept in step while you type. */
  function seenHtml(draft, seenBy) {
    const who = seenBy?.name ? W.firstNameOf(seenBy.name) : "";
    const title = who ? `How ${who} sees you` : "How other people see you";
    const on = seenBy?.board ? `On ${seenBy.board} with you` : "";
    return `<p class="cu-label-sub">${esc(title)}</p><section class="cu-card" aria-label="${esc(title)}"><div class="cu-seen-top">${avatarHtml(draft.name, "big")}<div><p class="cu-seen-name">${esc(draft.name)}</p>${on ? `<p class="cu-label-sub">${esc(on)}</p>` : ""}</div></div>${bioHtml(draft.name, String(draft.bio || "").trim())}</section>`;
  }

  // --- 7: a Task card -----------------------------------------------------------------

  /** Why it started, or why it waits. `ctx`: { ran, instructions }. */
  function taskWhyHtml(auto, ctx = {}) {
    if (!auto || !auto.state) return "";
    const { title, text } = W.autoStartWords(auto, ctx);
    const rows = W.autoStartRows(auto);
    const started = auto.state === "started" || auto.state === "starting";
    const held = !started && rows.some((entry) => !entry.ok);
    return `<div class="cu-why${held ? " held" : started ? " started" : ""}"><p class="cu-why-title">${started ? BOLT() : ""}${esc(title)}</p>${text ? `<p class="cu-why-text">${esc(text)}</p>` : ""}${rows.map((entry) => `<div class="cu-why-row${entry.ok ? "" : " no"}">${entry.ok ? TICK : CROSS}<p><span>${esc(entry.label)}</span> ${esc(entry.text)}</p></div>`).join("")}</div>`;
  }
  /** "Will follow your custom instructions for Andrew and chess-system-pro · Not this time". */
  function taskFollowsHtml(taskId, follows, { running = false, skipped = false, busy = false, error = "" } = {}) {
    const subjects = list(follows);
    if (!subjects.length) return "";
    const names = subjects.map((subject) => link(shortName(subject), { "data-cu-edit": keyOf(subject) }));
    const words = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
    const lead = skipped ? (running ? "Not following your custom instructions for" : "This Task won’t follow your custom instructions for") : running ? "Following your custom instructions for" : "Will follow your custom instructions for";
    const toggle = running ? "" : ` · <button type="button" class="cu-link" data-cu-skip="${esc(taskId)}" data-cu-skipped="${skipped ? "no" : "yes"}"${busy ? " disabled" : ""}>${skipped ? "Follow them" : "Not this time"}</button>`;
    return `<div class="cu-follows" data-stop="1"><p>${lead}</p><p>${words}${toggle}</p>${errorHtml(error)}</div>`;
  }
  /** The link that opens what decided it. */
  function taskChangeHtml(taskId, auto) {
    if (!auto || auto.state === "started" || auto.state === "starting" || !auto.subject?.id) return "";
    const key = `${auto.subject.kind}:${auto.subject.id}`;
    return link(auto.state === "off" ? "Turn on Auto-execute" : "Change what starts", { "data-cu-edit": key, "data-cu-from-task": taskId, "data-cu-turning-on": auto.state === "off" ? "1" : null }, "change");
  }

  return {
    W, BOLT, keyOf, subjectFromKey, shortName, nameIn, setFor, isEmpty, limitsOf, initials, avatarHtml, link, labelHtml,
    setHtml, autoBoxHtml, onBoardsWords, bioHtml, aboutHtml,
    computerOf, limitsFromEdit, editProblem, editorHtml, allowHtml,
    allBarHtml, listPageHtml, profilePageHtml, seenHtml, taskWhyHtml, taskFollowsHtml, taskChangeHtml,
  };
});
