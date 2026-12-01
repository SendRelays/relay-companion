import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

const COMPANION_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCP_BRIDGE_ENTRYPOINT = path.join(COMPANION_ROOT, "src", "mcp-bridge.js");

test("the receiver ledger persists across reads", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-runtime-test-"));
  process.env.RELAY_CONFIG_DIR = dir;
  const runtime = await import("../src/runtime.js");

  const ledger = runtime.readTaskLedger();
  ledger.plainRelays = { relay_1: { state: "delivered", updatedAt: "2026-06-29T10:00:00.000Z", processedAt: "2026-06-29T10:00:01.000Z" } };
  runtime.writeTaskLedger(ledger);

  const reread = runtime.readTaskLedger();
  assert.equal(reread.plainRelays.relay_1.state, "delivered");
  assert.ok(reread.updatedAt);
  // The pre-Requests task runtime (agent inbox delivery, task briefings and
  // message ordering) was removed with the legacy task protocol.
  for (const name of ["ensureRuntimeSession", "freshMessages", "markMessagesProcessed", "orderTaskMessages", "renderAgentBriefing"]) {
    assert.equal(runtime[name], undefined, `${name} is removed`);
  }
});

test("Electron provider sessions run Relay MCP as Node without rewriting the persistent launcher", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-runtime-test-"));
  process.env.RELAY_CONFIG_DIR = dir;
  const runtime = await import("../src/runtime.js");
  const spec = runtime.relayMcpLaunchSpec({
    execPath: "/Applications/Relay.app/Contents/MacOS/Relay",
    bridgePath: "/Applications/Relay.app/Contents/Resources/app/src/mcp-bridge.js",
    electron: true,
    env: {
      RELAY_API_URL: "https://api.example.test",
      RELAY_DEVICE_TOKEN: "test-token",
    },
  });

  assert.deepEqual(spec, {
    command: "/Applications/Relay.app/Contents/MacOS/Relay",
    args: ["--max-old-space-size=32", "/Applications/Relay.app/Contents/Resources/app/src/mcp-bridge.js"],
    env: {
      ELECTRON_RUN_AS_NODE: "1",
      RELAY_API_URL: "https://api.example.test",
      RELAY_DEVICE_TOKEN: "test-token",
    },
  });
  assert.doesNotMatch(spec.args[0], /mcp-launcher\.cjs$/);
});
