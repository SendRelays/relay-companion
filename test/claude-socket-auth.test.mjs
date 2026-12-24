// Claude's inbox pipe drops a message that comes without its key, and records
// one it takes as a "peer" row marked meta. This stands in for that pipe.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeSocketToken, noteAlreadyThere, refreshClaudeDesktopSessionForDelivery } from "../src/session-controller.js";
import { deliverToLiveClaudeSession } from "../src/session-delivery.js";

const TOKEN = "0123456789abcdef0123456789abcdef";

// In a process of its own, as Claude is: Windows cannot say whether a pipe
// exists while the process that would answer is the one asking.
const SERVER = `
const [socketPath, transcriptPath, token, busy] = process.argv.slice(1);
require("node:net").createServer({ allowHalfOpen: true }, (socket) => {
  let text = "";
  socket.on("error", () => {});
  socket.on("data", (chunk) => { text += chunk; });
  socket.on("end", () => {
    socket.end();
    if (!text) return;
    const rows = text.trim().split("\\n").map((line) => JSON.parse(line));
    if (rows[0].type !== "auth" || rows[0].token !== token) return;
    const { from, uuid, message } = rows[1];
    const content = "Another Claude session sent a message:\\n" + message.content + "\\n\\nThis came from another Claude session.";
    require("node:fs").appendFileSync(transcriptPath, JSON.stringify(busy === "busy"
      ? { type: "queue-operation", operation: "enqueue", content }
      : { type: "user", isMeta: true, uuid, origin: { kind: "peer", from }, message: { role: "user", content } }) + "\\n");
  });
}).listen(socketPath, () => process.stdout.write("ready"));
`;

async function claude(t, { busy = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-claude-pipe-"));
  const registry = path.join(dir, "sessions");
  fs.mkdirSync(registry);
  const transcriptPath = path.join(dir, "session.jsonl");
  fs.writeFileSync(transcriptPath, "");
  const socketPath = process.platform === "win32" ? `\\\\.\\pipe\\LOCAL\\relay-test-${process.pid}-${path.basename(dir)}` : path.join(dir, "in.sock");
  const server = spawn(process.execPath, ["-e", SERVER, socketPath, transcriptPath, TOKEN, busy ? "busy" : "idle"], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  await once(server.stdout, "data");
  fs.writeFileSync(path.join(registry, `${server.pid}.json`), JSON.stringify({ sessionId: "s1", pid: server.pid, messagingSocketPath: socketPath }));
  fs.writeFileSync(path.join(registry, `${server.pid}.abc.key`), JSON.stringify({ peerToken: TOKEN }));
  const before = process.env.RELAY_CLAUDE_SESSION_REGISTRY_DIR;
  process.env.RELAY_CLAUDE_SESSION_REGISTRY_DIR = registry;
  t.after(() => {
    server.kill();
    if (before === undefined) delete process.env.RELAY_CLAUDE_SESSION_REGISTRY_DIR; else process.env.RELAY_CLAUDE_SESSION_REGISTRY_DIR = before;
  });
  return { socketPath, registry, target: { provider: "claude", nativeId: "s1", cwd: dir, nativeRef: { transcriptPath, messagingSocketPath: socketPath, pid: server.pid } } };
}
test("a note tried again is found when the first try landed late, across read pieces", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "relay-note-")), "session.jsonl");
  const message = 'Answer it with relay_board action "respond", noteId "snote_abc-123": agree.';
  // Straddles the 1 MB edge of the first piece.
  fs.writeFileSync(file, `${"x".repeat(1024 * 1024 - 5)}snote_abc-123${"y".repeat(100)}`);
  assert.equal(noteAlreadyThere(file, message), true);
  assert.equal(noteAlreadyThere(file, message.replace("abc", "abd")), false);
  assert.equal(noteAlreadyThere(`${file}.none`, message), false);
  assert.equal(noteAlreadyThere(file, "no id here"), false);
});

const running = { processState: () => ({ alive: true }) };

for (const busy of [false, true]) {
  test(`a message reaches a Claude session that is ${busy ? "busy" : "idle"}`, async (t) => {
    const { target } = await claude(t, { busy });
    const result = await deliverToLiveClaudeSession(target, "Relay note: \"done\"\nsecond line", running);
    assert.equal(result.adapter, "claude_inbox_socket");
  });
}

test("the key is found only for the process that owns the pipe", async (t) => {
  const { socketPath, registry } = await claude(t);
  assert.equal(claudeSocketToken(socketPath, registry), TOKEN);
  assert.equal(claudeSocketToken(`${socketPath}-other`, registry), "");
});

test("where a session cannot be reopened, it is never stopped", async (t) => {
  await claude(t);
  let killed = 0;
  t.mock.method(process, "kill", (_pid, signal) => { if (signal) killed += 1; return true; });
  await assert.rejects(refreshClaudeDesktopSessionForDelivery("s1", { platform: "win32" }), /macOS only/);
  assert.equal(killed, 0);
});
