// A failure that repeats every few seconds is one fact, not thousands. While a
// computer is offline the daemon polls every four seconds, and each poll wrote
// several identical lines: one laptop's daemon.log reached 41 MB, nearly all of
// it "could not reach Relay" (2026-12-23). The first line is written at once;
// identical ones are counted and reported on the next line after `everyMs`.
export const REPEAT_LOG_MS = 10 * 60_000;
const MAX_KEYS = 200;
const FAILURE = /\b(failed|failure|unavailable|interrupted|error|retired)\b/i;

/** Wrap a log function so an identical failure line is written once per window. */
export function quietRepeats(write, { everyMs = REPEAT_LOG_MS, now = Date.now, isRepeatable = (message) => FAILURE.test(message) } = {}) {
  const seen = new Map();
  return (message) => {
    const text = String(message);
    if (!isRepeatable(text)) return write(text);
    const at = now();
    const last = seen.get(text);
    // A clock set back must not silence a failure until it catches up.
    if (last && at >= last.at && at - last.at < everyMs) {
      last.held += 1;
      return undefined;
    }
    seen.delete(text);
    if (seen.size >= MAX_KEYS) seen.delete(seen.keys().next().value);
    seen.set(text, { at, held: 0 });
    return write(last?.held ? `${text} (and ${last.held} more like this since the last line)` : text);
  };
}
