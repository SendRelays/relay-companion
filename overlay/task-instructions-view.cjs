(function (root, factory) {
  const base = typeof module === "object" && module.exports ? require("./auto-execute-view.cjs") : root.RelayAutoExecuteView;
  const api = factory(base);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.RelayTaskInstructionsView = api;
})(globalThis, function (base) {
  "use strict";
  // Instructions for Tasks in the pill (docs/TASK_INSTRUCTIONS.md; the approved
  // canvas "Instructions for Tasks: the whole flow", 2026-12-18, whose frames
  // are the spec): the tick under a Task card's box (1a, 1b), the saved ones on
  // the card (1c, 1d), the list in Settings (2a, 2c), the page that edits one
  // (2b) and the saved ones in the Auto-execute form (3b).
  //
  // Builders are pure; inbox.html owns the state, the IPC and the clicks
  // (data-ti-* attributes). Every string from the server goes through esc().
  const { esc, btn, ICON, firstName, avatarHtml, backHeadHtml } = base;
  const list = (value) => (Array.isArray(value) ? value : []);
  const MAX = 4000;

  const PEOPLE_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="5.4" r="2.2"/><path d="M1.8 13c.4-2.4 2.1-3.6 4.2-3.6s3.8 1.2 4.2 3.6"/><circle cx="11.4" cy="5.8" r="1.7"/><path d="M11 9.4c1.7 0 2.9 1 3.2 3"/></svg>';
  const CHECK = (size, width) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.4l3 3 6-6.6"/></svg>`;
  const APPS = { claude: ["Claude Code", "claudeCodeMark.svg"], codex: ["Codex", "codexMark.svg"] };

  /** One person or board as a key: "person:usr_1", "board:sbrd_1". */
  function keyOf(subject) { return !subject ? "" : subject.kind === "board" ? `board:${subject.boardId}` : `person:${subject.userId}`; }
  /** Inside a sentence: "Andrew", "anyone on relay". */
  function forWords(subject) { return subject?.kind === "board" ? `anyone on ${subject.name}` : firstName(subject?.name) || "them"; }
  /** On a row of its own: "Andrew Smith", "Anyone on relay". */
  function rowName(subject) { return subject?.kind === "board" ? `Anyone on ${subject.name}` : String(subject?.name || "Someone"); }
  function markHtml(subject) {
    return subject?.kind === "board" ? `<span class="ti-board" aria-hidden="true">${PEOPLE_ICON}</span>` : avatarHtml(subject?.name, 24, "ti-av");
  }

  // --- 1a–1d: the Task card ---------------------------------------------------

  /** The saved ones that apply to this Task, in the order they are used. */
  function cardSavedHtml(id, entries, { busy = "", error = "" } = {}) {
    const boxes = list(entries).map((entry) => {
      const off = busy ? " disabled" : "";
      const act = (name, label, cls = "") => `<button type="button" class="ti-act${cls}" ${name}="${esc(entry.id)}" data-ti-task="${esc(id)}"${off}>${label}</button>`;
      return entry.leftOut
        ? `<div class="ti-box off"><span class="ti-box-name">${esc(`Always for ${forWords(entry.subject)}`)}</span><span class="ti-box-text">Left out of this Task only.</span><span class="ti-acts">${act("data-ti-put-back", "Put back")}</span></div>`
        : `<div class="ti-box"><span class="ti-box-name">${esc(`Always for ${forWords(entry.subject)}`)}</span><span class="ti-box-text">${esc(entry.text)}</span><span class="ti-acts">${act("data-ti-edit", "Edit")}${act("data-ti-leave-out", "Not this time", " quiet")}</span></div>`;
    }).join("");
    return boxes + (error ? `<span class="ti-error" role="alert">${esc(error)}</span>` : "");
  }

  /**
   * Under the box: keep what was typed for every Task from this person, or
   * from anyone on a board they share. Hidden until something is typed.
   */
  function cardTickHtml(id, choices, { on = false, key = "", open = false, hidden = false } = {}) {
    const all = list(choices);
    if (!all.length) return "";
    const chosen = all.find((choice) => keyOf(choice) === key) || all[0];
    const words = forWords(chosen);
    const many = all.length > 1;
    const who = many
      ? `<button type="button" class="ti-who" aria-haspopup="listbox" aria-expanded="${open}" data-ti-who="${esc(id)}">${esc(words)}${ICON.chevDown(11)}</button>`
      : `<strong class="ti-who-one">${esc(words)}</strong>`;
    const never = chosen.kind === "board" ? "They never see it." : `${words} never sees it.`;
    const menu = open && many ? `<div class="ti-menu" role="listbox" aria-label="Whose Tasks">${all.map((choice) => {
      const picked = choice === chosen;
      return `<button type="button" role="option" aria-selected="${picked}" class="ti-opt${picked ? " on" : ""}" data-ti-choose="${esc(keyOf(choice))}" data-ti-task="${esc(id)}"><span class="ti-opt-copy"><span class="ti-opt-name">${esc(forWords(choice))}</span>${choice.kind === "board" ? '<span class="ti-opt-sub">People who join later too</span>' : ""}</span>${picked ? `<span class="ti-opt-mark">${CHECK(13, 1.8)}</span>` : ""}</button>`;
    }).join("")}</div>` : "";
    return `<div class="ti-keep" data-ti-keep="${esc(id)}"${hidden ? " hidden" : ""}><div class="ti-tick-row"><button type="button" role="checkbox" aria-checked="${on}" aria-label="Use these instructions every time" class="ti-tick" data-ti-tick="${esc(id)}">${on ? CHECK(12, 2) : ""}</button>`
      + `<span class="ti-tick-copy"><span class="ti-tick-line">Use every time for ${who}</span>${on ? `<span class="ti-tick-cap">${esc(`Saved on Execute. ${never}`)}</span>` : ""}</span></div>${menu}</div>`;
  }

  // --- 2a, 2c: the list in Settings -------------------------------------------

  function listSectionHtml({ instructions = null, error = "", busy = "" } = {}) {
    let html = `<h2 class="ae-sec ti-sec">Instructions for Tasks</h2><p class="ti-lead">Your agent follows these whenever it does a Task from these people. Only you see them.</p>`;
    if (error) html += `<p class="ae-error pad" role="alert">${esc(error)}</p>`;
    if (!instructions) return html + (error ? "" : '<p class="ae-quiet">Loading…</p>');
    for (const entry of instructions.filter((item) => !item.on)) {
      const app = APPS[entry.writtenBy];
      const off = busy === entry.id;
      html += `<div class="ti-draft"><span class="ti-draft-head">${app ? `<img src="${app[1]}" alt="">` : ""}<span>${esc(`${app ? app[0] : "Your agent"} wrote this for you`)}</span></span>`
        + `<span class="ti-draft-body">${markHtml(entry.subject)}<span class="ti-row-copy"><span class="ti-row-name">${esc(rowName(entry.subject))}</span><span class="ti-draft-text">${esc(entry.text)}</span></span></span>`
        + `<span class="ti-draft-note">It does nothing until you turn it on.</span>`
        + `<span class="ti-draft-btns">${btn("Turn on", "primary", { "data-ti-turn-on": entry.id, disabled: off })}${btn("Edit", "line", { "data-ti-edit": entry.id, disabled: off })}${btn("Delete", "text-danger", { "data-ti-delete": entry.id, disabled: off })}</span></div>`;
    }
    for (const entry of instructions.filter((item) => item.on)) {
      html += `<button type="button" class="ti-row" data-ti-edit="${esc(entry.id)}">${markHtml(entry.subject)}<span class="ti-row-copy"><span class="ti-row-name">${esc(rowName(entry.subject))}</span><span class="ti-row-text">${esc(entry.text)}</span></span><span class="ti-row-chev">${ICON.chevRight(12)}</span></button>`;
    }
    return `${html}<div class="ti-new"><button type="button" class="ae-link strong" data-ti-new="1">+ New instructions</button></div>`;
  }

  // --- 2b: one text -----------------------------------------------------------

  function countWords(text) { return `${String(text || "").length.toLocaleString("en-US")} / ${MAX.toLocaleString("en-US")}`; }
  /** `edit`: { id, subject, text, waiting }, `ctx`: { people, boards, executes, choosing, confirming, busy, error }. */
  function editPageHtml(edit, ctx = {}) {
    const subject = edit.subject;
    const options = [
      ...list(ctx.people).map((person) => ({ kind: "person", userId: person.userId, name: person.name })),
      ...list(ctx.boards).map((board) => ({ kind: "board", boardId: board.boardId, name: board.name })),
    ];
    const menu = ctx.choosing ? `<div class="ti-menu page" role="listbox" aria-label="Whose Tasks">${options.map((option) => {
      const picked = keyOf(option) === keyOf(subject);
      return `<button type="button" role="option" aria-selected="${picked}" class="ti-opt${picked ? " on" : ""}" data-ti-subject="${esc(keyOf(option))}">${markHtml(option)}<span class="ti-opt-copy"><span class="ti-opt-name">${esc(rowName(option))}</span>${option.kind === "board" ? '<span class="ti-opt-sub">People who join later too</span>' : ""}</span>${picked ? `<span class="ti-opt-mark">${CHECK(13, 1.8)}</span>` : ""}</button>`;
    }).join("") || '<span class="ae-quiet">Nobody to choose yet. Your contacts on Relay and people on your boards show here.</span>'}</div>` : "";
    // Only where this account can run Tasks here are those ways named.
    const ways = ctx.executes ? ", however it starts: Execute, your phone, Auto-execute, or you asking Claude Code or Codex." : " whenever you ask Claude Code or Codex to do it.";
    const off = Boolean(ctx.busy);
    return `<div class="ae-page ti-page" data-stop="1">${backHeadHtml("Instructions for Tasks", "Only you see them", { "data-ti-cancel": "1" })}`
      + `<div class="ti-fsec"><span class="ae-fsec-title">Whose Tasks</span><button type="button" class="ti-picker" aria-haspopup="listbox" aria-expanded="${Boolean(ctx.choosing)}" data-ti-choosing="1">${subject ? markHtml(subject) : ""}<span class="ti-picker-name${subject ? "" : " none"}">${esc(subject ? rowName(subject) : "Choose a person or a board")}</span>${ICON.chevDown(12)}</button>${menu}<span class="ae-fsec-cap">One person, or everyone on a board.</span></div>`
      + `<div class="ti-fsec"><label class="ti-field"><span class="ae-fsec-title">What your agent should always do</span><textarea class="ti-textarea" rows="5" maxlength="${MAX}" data-ti-text="1"></textarea></label><span class="ae-count" data-ti-count="1">${esc(countWords(edit.text))}</span></div>`
      + `<div class="ti-fsec ti-notes"><span>${esc(`They win where they differ from the Task${ways}`)}</span><span>They don’t change what Claude Code or Codex may do. If yours asks before a push, it still asks.</span></div>`
      + (ctx.error ? `<p class="ae-error pad" role="alert">${esc(ctx.error)}</p>` : "")
      + `<div class="ti-foot">${edit.id ? btn(ctx.confirming ? "Delete them?" : "Delete", "text-danger", { "data-ti-delete": edit.id, disabled: off }) : ""}<span class="ti-grow"></span>${btn("Cancel", "line", { "data-ti-cancel": "1" })}${btn("Save", "primary", { "data-ti-save": "1", disabled: off })}</div></div>`;
  }

  // --- 3b: the Auto-execute form ----------------------------------------------

  /** The saved ones this permission's Tasks use, above its own. */
  function formSavedHtml(instructions, principals) {
    const covered = new Set(list(principals).map(keyOf));
    return list(instructions).filter((entry) => entry.on && covered.has(keyOf(entry.subject)))
      .sort((a, b) => Number(b.subject.kind === "board") - Number(a.subject.kind === "board"))
      .map((entry) => `<div class="ti-box form"><span class="ti-box-top"><span class="ti-box-name">${esc(`Always for ${forWords(entry.subject)}`)}</span><button type="button" class="ti-act" data-ti-edit="${esc(entry.id)}">Edit</button></span><span class="ti-box-text">${esc(entry.text)}</span></div>`).join("");
  }

  return { MAX, keyOf, forWords, rowName, countWords, cardSavedHtml, cardTickHtml, listSectionHtml, editPageHtml, formSavedHtml };
});
