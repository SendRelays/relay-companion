// One piece of code that can run two ways. The work is a generator: it yields
// each slow call it needs (a file read, a command) and is sent the result.
// runSteps makes the calls on the spot; runStepsAsync awaits them, so the
// daemon's event loop keeps running in between.
//
// WHY: on 2026-12-17 the daemon stopped for 36 s a minute after starting. Its
// first scan read hundreds of session files and waited for Windows' process
// lookups without letting anything else run. Two copies of each scan, one for
// each way, would drift apart.
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";

export function runSteps(steps, perform) {
  let step = steps.next();
  while (!step.done) {
    let value;
    try { value = perform(...step.value); } catch (error) { step = steps.throw(error); continue; }
    step = steps.next(value);
  }
  return step.value;
}

export async function runStepsAsync(steps, perform) {
  let step = steps.next();
  while (!step.done) {
    let value;
    try { value = await perform(...step.value); } catch (error) { step = steps.throw(error); continue; }
    step = steps.next(value);
  }
  return step.value;
}

/** File steps: ["readFile", path, "utf8"], ["stat", path], ["readdir", path, options]. */
export const fileStep = (method, ...args) => fs[`${method}Sync`](...args);
export const fileStepAsync = (method, ...args) => fs.promises[method](...args);

/** A command's output, or "" when it fails, is missing or takes too long. */
export function commandOutput(command, args, options = {}) {
  try {
    return String(execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3_000, ...options }) || "");
  } catch {
    return "";
  }
}

export function commandOutputAsync(command, args, options = {}) {
  return new Promise((resolve) => {
    try {
      const child = execFile(command, args, { encoding: "utf8", timeout: 3_000, windowsHide: true, ...options }, (error, stdout) => resolve(error ? "" : String(stdout || "")));
      child.stdin?.on("error", () => {});
      child.stdin?.end();
    } catch {
      resolve("");
    }
  });
}
