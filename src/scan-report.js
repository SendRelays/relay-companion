// How long each step of the current (or last) session scan took and how much
// it read, for the freeze and slow-scan reports. Counts, sizes and times only:
// never a file name or anything a file says.
const now = () => performance.now();
let scan = null;

export function startScan() {
  scan = { startedAt: now(), step: "", stepAt: 0, ms: {}, counts: {} };
}

/** Run one step of the scan under its name. */
export async function scanStep(name, work) {
  const mine = scan;
  if (!mine) return work();
  // Steps nest: the inner one is the one named while it runs.
  const outer = { step: mine.step, stepAt: mine.stepAt };
  const at = now();
  Object.assign(mine, { step: name, stepAt: at });
  try { return await work(); } finally {
    mine.ms[name] = (mine.ms[name] || 0) + Math.round(now() - at);
    Object.assign(mine, outer);
  }
}

export function scanCount(name, amount = 1) {
  if (scan) scan.counts[name] = (scan.counts[name] || 0) + amount;
}

export function finishScan() {
  if (scan && !scan.totalMs) scan.totalMs = Math.round(now() - scan.startedAt);
}

/** Flat facts for a diagnostics event, or null before the first scan. */
export function scanReport() {
  if (!scan) return null;
  const facts = { finished: Boolean(scan.totalMs), totalMs: scan.totalMs || Math.round(now() - scan.startedAt) };
  if (scan.step) Object.assign(facts, { step: scan.step, stepForMs: Math.round(now() - scan.stepAt) });
  for (const [name, ms] of Object.entries(scan.ms)) facts[`${name}Ms`] = ms;
  for (const [name, count] of Object.entries(scan.counts)) facts[name] = Math.round(count);
  return facts;
}
