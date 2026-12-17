import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";

const diagnostics = createRequire(import.meta.url)("../bootstrap/diagnostics.cjs");

// A thread owns its own event loop and HTTP pool, and dies with its daemon.
// An unexpected thread exit is retried without starting a second receiver.
// The thread also watches the main loop for freezes (loop-watch.js).
export function startInboxWorker({ intervalMs = 4000, log = () => {}, WorkerImpl = Worker, restartMs = 2000, loopWatch = null,
  record = (event) => diagnostics.record(event) } = {}) {
  let stopped = false;
  let worker;
  let restart;
  const launch = () => {
    if (stopped) return;
    try {
      const watch = loopWatch?.attach();
      worker = new WorkerImpl(new URL("./inbox-receiver-worker.js", import.meta.url), {
        workerData: { intervalMs, ...(watch ? { loopWatch: watch } : {}) },
        ...(watch ? { transferList: [watch.port] } : {}),
        // Without a young-generation limit V8 allows this thread 192 MB more.
        resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 24 },
      });
      worker.on("error", (error) => {
        log(`inbox worker failed: ${error.message}`);
        if (error.code === "ERR_WORKER_OUT_OF_MEMORY") record({ component: "daemon", stage: "inbox-background", outcome: "failed", code: "worker-out-of-memory" });
      });
      worker.on("exit", (code) => {
        if (stopped) return;
        log(`inbox worker exited (${code}); restarting`);
        restart = setTimeout(launch, restartMs);
      });
    } catch (error) {
      log(`inbox worker could not start: ${error.message}`);
      restart = setTimeout(launch, restartMs);
    }
  };
  launch();
  return { stop() { stopped = true; clearTimeout(restart); return worker?.terminate(); } };
}
