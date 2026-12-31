import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CodexAppServerClient, sharedCodexAppServer, withCodexAppServer } from "../src/codex-app-server.js";

const gone = (proc) => proc.exitCode !== null || proc.signalCode !== null;
async function until(check, ms = 5_000) {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  return check();
}
/** Node standing in for `codex app-server`. */
const server = (script) => ({ command: process.execPath, args: ["-e", script] });
const ANSWERS = `require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id) console.log(JSON.stringify({ id, result: {} }));
  if (method === "turn/start") setTimeout(() => process.exit(3), 100);
});`;

test("a Codex that does not answer in time is not left running", async (t) => {
  process.env.RELAY_APP_SERVER_TIMEOUT_MS = "300";
  t.after(() => { delete process.env.RELAY_APP_SERVER_TIMEOUT_MS; });
  const client = new CodexAppServerClient(server("setInterval(() => {}, 1000)"));
  const starting = client.start();
  const proc = client.proc;
  t.after(() => proc.kill());
  await assert.rejects(() => starting, /Timed out waiting for initialize/);
  assert.equal(await until(() => gone(proc)), true, "the process it started is still running");
});

test("waiting for a turn ends when Codex does", async (t) => {
  await withCodexAppServer(async (client) => {
    t.after(() => client.proc?.kill());
    await client.request("turn/start", {});
    const startedAt = Date.now();
    await assert.rejects(() => client.waitForNotification((note) => note.method === "turn/completed", { timeoutMs: 4_000 }), /codex app-server exited with 3/);
    assert.ok(Date.now() - startedAt < 3_000);
  }, server(ANSWERS));
});

test("the shared Codex is stopped too when Relay cannot reach it", async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "relay-shared-codex-"));
  const pidFile = path.join(cwd, "pid");
  // `node app-server --listen …` runs this file: a server that never listens.
  // It leaves the folder, which Windows would otherwise not let go of.
  fs.writeFileSync(path.join(cwd, "app-server"), `require("node:fs").writeFileSync("pid", String(process.pid)); process.chdir(require("node:os").homedir()); setInterval(() => {}, 1000);`);
  const running = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  await assert.rejects(() => sharedCodexAppServer({ command: process.execPath, cwd }));
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  t.after(() => {
    if (running(pid)) process.kill(pid);
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  assert.equal(await until(() => !running(pid)), true, "the shared process is still running");
});
