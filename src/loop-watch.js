// Says what the daemon was doing while it was frozen. A frozen event loop
// cannot look at itself, so the inbox thread watches it: the loop moves a
// counter every second, and when the counter stops the thread samples the main
// thread's call stack (loop-watch-worker.js).
//
// WHY: Dino's daemon stopped for 36 s a minute after starting (2026-12-17).
// The report carried the duration and nothing else, so the cause could only be
// guessed at from the code.
//
// The thread also tells a freeze from a sleeping computer where the system
// cannot (Windows): it keeps ticking through a freeze and stops with the
// computer. A loop waiting on a disk or another program uses no CPU, so the
// CPU rule alone took every such freeze for sleep.
//
// Samples hold function names, file names of the program's code and line
// numbers only.
import { MessageChannel, receiveMessageOnPort } from "node:worker_threads";

const BEAT_MS = 1000;
// The thread's answer arrives just after the loop is free again.
const ANSWER_MS = 1500;

export function createLoopWatch({ lateMs = 10_000, beatMs = BEAT_MS, answerMs = ANSWER_MS } = {}) {
  // [0] moved by the main loop, [1] by the watching thread.
  const counts = new Int32Array(new SharedArrayBuffer(8));
  const timer = setInterval(() => Atomics.add(counts, 0, 1), beatMs);
  timer.unref();
  let seen = 0;
  let inbound = null;
  return {
    /** What a new inbox thread needs to watch this one; called again when it restarts. */
    attach() {
      inbound?.close();
      const { port1, port2 } = new MessageChannel();
      inbound = port1;
      inbound.unref();
      return { counts, port: port2, lateMs, beatMs };
    },
    /** How long the watching thread has been awake since this was last asked. */
    awakeMs() {
      const ticks = Atomics.load(counts, 1);
      const awake = (ticks - seen) * beatMs;
      seen = ticks;
      return awake;
    },
    /** What was seen during the freeze that just ended: { at10s: ["read fs.js:1", …] }. */
    async samples() {
      await new Promise((resolve) => setTimeout(resolve, answerMs));
      const found = {};
      for (let next = inbound && receiveMessageOnPort(inbound); next; next = receiveMessageOnPort(inbound)) {
        found[`at${Math.round(next.message.lateMs / 1000)}s`] = next.message.stack;
      }
      return found;
    },
    stop() { clearInterval(timer); inbound?.close(); inbound = null; },
  };
}
