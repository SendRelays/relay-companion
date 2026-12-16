import { spawn } from "node:child_process";

// What writing to a command that has already exited gives: Linux and macOS say
// EPIPE or ECONNRESET, Windows EPIPE or EOF.
const INPUT_CLOSED = new Set(["EPIPE", "ECONNRESET", "EOF"]);

/**
 * Run a Node script to its end: { code, signal, stdout, stderr }, once all its
 * output is in ("close", not "exit", which can come before the last of it).
 * A command may refuse and exit without reading its input; that is its result,
 * not a failure of the test. Any other input error is.
 */
export function runNode(args, { env = process.env, input = "" } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
    child.stdin.on("error", (error) => { if (!INPUT_CLOSED.has(error.code)) reject(error); });
    child.stdin.end(input);
  });
}
