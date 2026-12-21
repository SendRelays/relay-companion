(function (root, factory) {
  const base = typeof module === "object" && module.exports ? require("./auto-execute-view.cjs") : root.RelayAutoExecuteView;
  const api = factory(base);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.RelayTaskInstructionsView = api;
})(globalThis, function (base) {
  "use strict";
  // The tick under a Task card's box in the pill, "Use every time for Andrew"
  // (docs/CUSTOM_INSTRUCTIONS.md; frames 1a and 1b of the approved canvas
  // "Instructions for Tasks", 2026-12-18). It writes the person's or board's
  // execution instructions, which custom-instructions-view.cjs draws.
  //
  // Builders are pure; inbox.html owns the state, the IPC and the clicks
  // (data-ti-* attributes). Every string from the server goes through esc().
  const { esc, ICON, firstName } = base;
  const list = (value) => (Array.isArray(value) ? value : []);

  const CHECK = (size, width) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.4l3 3 6-6.6"/></svg>`;

  /** One person or board as a key: "person:usr_1", "board:sbrd_1", "everyone". */
  function keyOf(subject) { return !subject ? "" : subject.kind === "everyone" ? "everyone" : subject.kind === "board" ? `board:${subject.boardId}` : `person:${subject.userId}`; }
  /** Inside a sentence: "Andrew", "anyone on relay". */
  function forWords(subject) { return subject?.kind === "everyone" ? "anyone" : subject?.kind === "board" ? `anyone on ${subject.name}` : firstName(subject?.name) || "them"; }
  /** On a row of its own: "Andrew Smith", "Anyone on relay". */
  function rowName(subject) { return subject?.kind === "everyone" ? "Every Task" : subject?.kind === "board" ? `Anyone on ${subject.name}` : String(subject?.name || "Someone"); }

  // --- 1a–1d: the Task card ---------------------------------------------------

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

  return { keyOf, forWords, rowName, cardTickHtml };
});
