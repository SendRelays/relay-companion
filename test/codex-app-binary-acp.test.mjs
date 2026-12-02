import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpClient, acpLaunchSpecs } from "../src/acp-client.js";
import { acpProviderBinary, codexAppAcpBinary, codexBinaryVersion, compareVersions, pinnedCodexVersion } from "../src/acp-provider-binary.js";

test("the Codex app's own Codex is used for ACP runs only when it is at least the pinned version", () => {
  const app = "/Applications/ChatGPT.app/Contents/Resources/codex";
  const at = (version) => codexAppAcpBinary({ env: {}, appBinary: app, pinnedVersion: "0.153.4", version: () => version });
  assert.equal(at("0.173.0"), app, "a newer app Codex (checked: 0.173.0 against codex-acp 1.11.0)");
  assert.equal(at("0.153.4"), app);
  assert.equal(at("0.150.0"), "", "an older app Codex may lack what the adapter needs");
  assert.equal(at(""), "", "a binary that will not say its version is not used");
  assert.equal(codexAppAcpBinary({ env: {}, appBinary: "", version: () => "9.9.9" }), "", "no app, no change");
  assert.equal(codexAppAcpBinary({ env: { RELAY_CODEX_ACP_APP_BINARY: "0" }, appBinary: app, pinnedVersion: "0.1.0", version: () => "9.9.9" }), "");
  assert.match(pinnedCodexVersion(), /^\d+\.\d+\.\d+/);
  assert.ok(compareVersions("0.173.0", "0.153.4") > 0);
  assert.ok(compareVersions("1.0.0", "0.999.9") > 0);
  assert.ok(Number.isNaN(compareVersions("", "0.1.0")));
});

test("a Codex binary's version is read once per binary and modification time", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-codex-version-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binary = path.join(dir, "codex");
  fs.writeFileSync(binary, "");
  let runs = 0;
  const run = (file, args) => { runs += 1; assert.deepEqual(args, ["--version"]); return { status: 0, stdout: "codex-cli 0.173.0\n" }; };
  assert.equal(codexBinaryVersion(binary, { run }), "0.173.0");
  assert.equal(codexBinaryVersion(binary, { run }), "0.173.0");
  assert.equal(runs, 1);
  assert.equal(codexBinaryVersion(path.join(dir, "missing"), { run }), "");
  const failing = path.join(dir, "broken");
  fs.writeFileSync(failing, "");
  assert.equal(codexBinaryVersion(failing, { run: () => ({ status: 1, stdout: "" }) }), "");
});

test("Codex launches try the app's Codex first and the pinned one after; Claude has only its pinned launch", () => {
  const app = "/apps/codex";
  const [first, second, third] = acpLaunchSpecs("codex", { env: {}, appBinary: () => app });
  assert.equal(first.env.CODEX_PATH, app);
  assert.equal(second.env.CODEX_PATH, acpProviderBinary("codex"));
  assert.equal(third, undefined);
  assert.deepEqual(acpLaunchSpecs("codex", { env: {}, appBinary: () => "" }).map((spec) => spec.env.CODEX_PATH), [acpProviderBinary("codex")]);
  assert.equal(acpLaunchSpecs("claude", { env: {}, appBinary: () => app }).length, 1);
});

// A provider that answers initialize and session/new, and optionally ends
// its process when a prompt arrives.
function agent({ exitOn = "" } = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.exitCode = null;
  child.kill = () => { if (child.exitCode == null) { child.exitCode = 0; queueMicrotask(() => child.emit("close", 0)); } };
  const reply = (id, result) => child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
  child.stdin = new Writable({ write(chunk, _encoding, done) {
    const message = JSON.parse(chunk.toString());
    queueMicrotask(() => {
      if (message.method === exitOn) { child.exitCode = 1; child.emit("close", 1); return; }
      if (message.method === "initialize") reply(message.id, { protocolVersion: 1, agentCapabilities: { loadSession: true } });
      else if (message.method === "session/new") reply(message.id, { sessionId: `thread-${Math.random()}` });
      else if (message.method === "session/prompt") reply(message.id, { stopReason: "end_turn" });
    });
    done();
  } });
  return child;
}
const launches = [{ command: "app-codex", args: [], env: {} }, { command: "pinned-codex", args: [], env: {} }];

test("a Codex app binary that does not open the session falls back to the pinned one, before any prompt", async () => {
  for (const exitOn of ["initialize", "session/new"]) {
    const spawned = [];
    const children = { "app-codex": agent({ exitOn }), "pinned-codex": agent() };
    const client = new AcpClient({ provider: "codex", launches, timeoutMs: 1000, spawnProcess: (command) => { spawned.push(command); return children[command]; } });
    const session = await client.session({});
    assert.match(session.sessionId, /^thread-/);
    assert.deepEqual(spawned, ["app-codex", "pinned-codex"], `${exitOn}: the pinned Codex opened the session`);
    assert.match(client.launchFallback.reason, /exited/);
    assert.equal((await client.prompt(session.sessionId, "hi")).stopReason, "end_turn", "the fallback connection works, and the old child never closes it");
    await client.stop();
  }
});

test("once a prompt is sent there is no second launch: nothing the person asked for runs twice", async () => {
  const spawned = [];
  const children = { "app-codex": agent({ exitOn: "session/prompt" }), "pinned-codex": agent() };
  const client = new AcpClient({ provider: "codex", launches, timeoutMs: 1000, spawnProcess: (command) => { spawned.push(command); return children[command]; } });
  const session = await client.session({});
  await assert.rejects(client.prompt(session.sessionId, "hi"), /exited/);
  assert.deepEqual(spawned, ["app-codex"]);
});

test("an explicit launch is used alone", async () => {
  const spawned = [];
  const client = new AcpClient({ provider: "codex", launch: launches[0], timeoutMs: 1000, spawnProcess: (command) => { spawned.push(command); return agent({ exitOn: "initialize" }); } });
  await assert.rejects(client.session({}), /exited/);
  assert.deepEqual(spawned, ["app-codex"]);
});
