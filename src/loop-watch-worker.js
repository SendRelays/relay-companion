// The watching side of loop-watch.js. It runs in the inbox thread, which the
// daemon has anyway: a thread of its own would cost another 13 MB. It takes short profiles of the main thread
// rather than pausing it in a debugger: if this thread dies halfway, the daemon
// carries on. One long native call (a file read, a child process) answers only
// when it returns, and the first sample then still names its caller.
import { Session } from "node:inspector";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const PROFILE_MS = 1000;
const FRAMES = 12;
// A daemon frozen this long may be stopped before it can report anything.
const STILL_FROZEN_MS = 120_000;

/** The call stack most of the samples shared, innermost first. */
export function busiestStack({ nodes = [], samples = [] }) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parent = new Map();
  for (const node of nodes) for (const child of node.children || []) parent.set(child, node.id);
  const hits = new Map();
  for (const id of samples) hits.set(id, (hits.get(id) || 0) + 1);
  let best = [];
  let most = 0;
  for (const [leaf, count] of hits) {
    if (count <= most) continue;
    const frames = [];
    for (let id = leaf; id !== undefined; id = parent.get(id)) {
      const { functionName, url, lineNumber } = byId.get(id)?.callFrame || {};
      // "(idle)", "(program)" and "(root)" are the profiler's, not code.
      if (functionName?.startsWith("(") && functionName !== "(garbage collector)") continue;
      const file = path.posix.basename(String(url || "").replaceAll("\\", "/"));
      frames.push(`${functionName || "anonymous"}${file ? ` ${file}:${lineNumber + 1}` : ""}`.slice(0, 160));
    }
    if (frames.length) { best = frames; most = count; }
  }
  return best.slice(0, FRAMES);
}

export function watchMainLoop({ counts, port, lateMs, beatMs }) {
  let session = null;
  const post = (method, params) => new Promise((resolve, reject) => {
    session.post(method, params, (error, result) => (error ? reject(error) : resolve(result)));
  });

  async function sample(late) {
    session = new Session();
    try {
      session.connectToMainThread();
      // Sent together: a native call that returns runs all three at once, while
      // its caller is still on the stack.
      await Promise.all([post("Profiler.enable"), post("Profiler.setSamplingInterval", { interval: 20_000 }), post("Profiler.start")]);
      await new Promise((resolve) => setTimeout(resolve, PROFILE_MS));
      const { profile } = await post("Profiler.stop");
      const stack = busiestStack(profile);
      if (stack.length) port.postMessage({ lateMs: late, stack });
      return stack;
    } catch { return []; } finally {
      try { session.disconnect(); } catch {}
      session = null;
    }
  }

  let beat = Atomics.load(counts, 0);
  let beatAt = performance.now();
  let checkedAt = beatAt;
  let nextSampleMs = lateMs;
  let lastStack = [];
  let reported = false;

  setInterval(() => {
    const now = performance.now();
    // This thread was itself held up (the computer slept, or is starved): that
    // time says nothing about the loop, so it is not held against it.
    const own = now - checkedAt;
    checkedAt = now;
    if (own > 3 * beatMs) beatAt += own;
    else Atomics.add(counts, 1, 1);
    const latest = Atomics.load(counts, 0);
    if (latest !== beat) {
      beat = latest; beatAt = now; nextSampleMs = lateMs; lastStack = []; reported = false;
      return;
    }
    const late = now - beatAt;
    if (late >= nextSampleMs && !session) {
      nextSampleMs = Math.max(nextSampleMs, late) * 2;
      void sample(late).then((stack) => { if (stack.length) lastStack = stack; });
    }
    if (late >= STILL_FROZEN_MS && !reported) {
      reported = true;
      require("../bootstrap/diagnostics.cjs").record({ component: "daemon", stage: "event-loop", outcome: "failed", code: "event-loop-blocked", elapsedMs: late,
        evidence: { stillFrozen: true, ...(lastStack.length ? { stack: lastStack } : {}) } });
    }
  }, beatMs);
}
