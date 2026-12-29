"use strict";

// Session boards are opt-in (Shane, 2026-12-29). A person who has not answered
// is asked once, by a launch that takes over the pill, and someone who had
// boards already is shown the same launch once, with where to find them in
// place of the question ("welcome"). Relay brings itself up
// for it one time per account on this computer: put away or kept hidden, but
// never over someone who is away, and never once they pressed Quit. After that
// it waits in the inbox until it is answered. This decides when, and
// counts what people do with it as content-free events (how many saw it, how
// many turned boards on), sent fire-and-forget.

const EVENTS = new Set(["card_raised", "card_shown", "card_turned_on", "card_declined", "card_failed", "welcome_raised", "welcome_shown", "welcome_opened", "welcome_closed", "setting_on", "setting_off"]);
const { SHOWN_EVERY_MS } = require("./teaching-telemetry.cjs");

function createBoardsIntro({ send, raisedFor = [], remember = () => {}, now = Date.now } = {}) {
  const raised = new Set(raisedFor.filter(Boolean).map(String));
  let shownAt = -Infinity;
  const record = (name, context) => {
    if (!EVENTS.has(name) || typeof send !== "function") return false;
    if (name === "card_shown" || name === "welcome_shown") {
      if (now() - shownAt < SHOWN_EVERY_MS) return false;
      shownAt = now();
    }
    try { Promise.resolve(send(`boards_${name}`, context)).catch(() => {}); } catch {}
    return true;
  };
  return {
    record,
    /**
     * Whether to bring Relay up for the card now. Asking uses the one time up
     * unless it is not a good moment; then the next refresh asks again.
     */
    raise(userId, { ask, welcome, away, busy, onScreen, keptHidden }) {
      const id = String(userId || "");
      if (!id || (ask !== true && welcome !== true) || raised.has(id) || away || busy) return false;
      raised.add(id);
      remember([...raised]);
      record(ask === true ? "card_raised" : "welcome_raised", { from: onScreen ? "open" : keptHidden ? "kept_hidden" : "put_away" });
      return !onScreen;
    },
    /** Another account signs in: its card has not been seen yet. */
    reset() { shownAt = -Infinity; },
  };
}

module.exports = { createBoardsIntro };
