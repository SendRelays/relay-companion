import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  cachePublishedSessions,
  sessionDirectoryStatePath,
  discoverClaudeSessions,
  discoverClaudeSessionsAsync,
  discoverCodexSessions,
  discoverSessions,
  discoverSessionsAsync,
  readClaudeTranscriptActivity,
  recordAnonymousSession,
  resetSessionDirectoryCaches,
} from "../src/session-directory.js";
import { readRolloutActivity, readRolloutMeta } from "../src/codex-inject.js";

function fixture() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "relay-session-directory-"));
}

function codexLine(type, payload, timestamp = new Date().toISOString()) {
  return JSON.stringify({ timestamp, type, payload });
}

test("rollout and transcript reads are served from cache until the file changes", () => {
  resetSessionDirectoryCaches();
  const root = fixture();
  const id = "019fa000-0000-7000-8000-000000000041";
  const rollout = path.join(root, `rollout-2026-09-11T10-00-00-${id}.jsonl`);
  fs.writeFileSync(rollout, `${[
    codexLine("session_meta", { id, session_id: id, cwd: "/work/relay" }),
    codexLine("event_msg", { type: "task_started", turn_id: "turn-1" }),
  ].join("\n")}\n`);
  const firstMeta = readRolloutMeta(rollout);
  const firstActivity = readRolloutActivity(rollout);
  assert.equal(firstActivity.busy, true);
  // Unchanged size and mtime: the parsed result is the very same object.
  assert.equal(readRolloutMeta(rollout), firstMeta);
  assert.equal(readRolloutActivity(rollout), firstActivity);
  // An appended row changes the size, so the next read sees the new tail.
  fs.appendFileSync(rollout, `${codexLine("event_msg", { type: "task_complete", turn_id: "turn-1" })}\n`);
  const secondActivity = readRolloutActivity(rollout);
  assert.notEqual(secondActivity, firstActivity);
  assert.equal(secondActivity.busy, false);

  const transcript = path.join(root, "claude.jsonl");
  fs.writeFileSync(transcript, `${JSON.stringify({ type: "user", timestamp: "2026-09-11T10:00:00Z", message: { role: "user" } })}\n`);
  const firstTranscript = readClaudeTranscriptActivity(transcript);
  assert.equal(firstTranscript.state, "active");
  assert.equal(readClaudeTranscriptActivity(transcript), firstTranscript);
  fs.appendFileSync(transcript, `${JSON.stringify({ type: "assistant", timestamp: "2026-09-11T10:00:05Z", message: { role: "assistant", stop_reason: "end_turn" } })}\n`);
  assert.equal(readClaudeTranscriptActivity(transcript).state, "idle");
  fs.rmSync(root, { recursive: true, force: true });
});

test("the async sweep reports exactly what the synchronous directory reports", async () => {
  resetSessionDirectoryCaches();
  const root = fixture();
  const home = path.join(root, "codex");
  const day = path.join(home, "sessions", "2026", "09", "11");
  fs.mkdirSync(day, { recursive: true });
  const ids = Array.from({ length: 60 }, (_, i) => `019fa000-0000-7000-8000-0000000001${String(i).padStart(2, "0")}`);
  ids.forEach((id, i) => fs.writeFileSync(path.join(day, `rollout-2026-09-11T10-00-00-${id}.jsonl`), `${[
    codexLine("session_meta", { id, session_id: id, cwd: `/work/project-${i % 5}` }),
    codexLine("event_msg", { type: "task_started", turn_id: `turn-${i}` }),
    ...(i % 2 ? [codexLine("event_msg", { type: "task_complete", turn_id: `turn-${i}` })] : []),
  ].join("\n")}\n`));
  const nowMs = Date.parse("2026-09-11T10:01:00Z");
  const options = { provider: "codex", codex: { homeDir: home, nowMs }, terminalBindings: new Map() };
  const sync = discoverSessions(options);
  const async = await discoverSessionsAsync(options);
  assert.equal(sync.length, 60);
  assert.deepEqual(async, sync);
  fs.rmSync(root, { recursive: true, force: true });
});

test("the async Claude sweep reports the same rows, finds moved transcripts in one walk, and lets the loop run", async () => {
  const root = fixture();
  const configDir = path.join(root, "claude"), desktopDir = path.join(root, "desktop"), project = path.join(desktopDir, "a", "b");
  fs.mkdirSync(project, { recursive: true });
  const now = Date.now();
  const id = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  for (let i = 0; i < 60; i += 1) {
    const cwd = `/work/project-${i % 5}`;
    // Every third transcript is under a project folder that was since renamed; every tenth is gone.
    const folder = path.join(configDir, "projects", i % 3 ? cwd.replace(/[^a-zA-Z0-9]/g, "-") : `-renamed-${i % 4}`);
    fs.mkdirSync(folder, { recursive: true });
    if (i % 10) fs.writeFileSync(path.join(folder, `${id(i)}.jsonl`), `${JSON.stringify({ type: "user", message: { role: "user" }, timestamp: new Date(now - 1000).toISOString() })}\n`);
    fs.writeFileSync(path.join(project, `local_${id(i)}.json`), JSON.stringify({ cliSessionId: id(i), sessionId: `local_${id(i)}`, cwd, title: `Session ${i}`, lastActivityAt: now - i * 1000, isArchived: i === 7 }));
  }
  const options = { configDir, desktopDir, nowMs: now };
  resetSessionDirectoryCaches();
  const sync = discoverClaudeSessions(options);
  resetSessionDirectoryCaches();
  const readdir = fs.promises.readdir;
  let walks = 0, ticks = 0, rows;
  fs.promises.readdir = (dir, ...rest) => { if (dir === path.join(configDir, "projects")) walks += 1; return readdir(dir, ...rest); };
  const timer = setInterval(() => { ticks += 1; }, 1);
  try { rows = await discoverClaudeSessionsAsync(options); } finally { fs.promises.readdir = readdir; clearInterval(timer); }
  assert.equal(sync.length, 59);
  assert.equal(sync.filter((row) => row.nativeRef.transcriptPath).length, 53);
  assert.deepEqual(rows, sync);
  assert.equal(walks, 1);
  assert.ok(ticks > 0, "timers ran during the sweep");
  fs.rmSync(root, { recursive: true, force: true });
});

test("only the transcripts of the Claude sessions that are listed are looked for and read", async () => {
  resetSessionDirectoryCaches();
  const root = fixture();
  const configDir = path.join(root, "claude"), desktopDir = path.join(root, "desktop");
  const project = path.join(configDir, "projects", "-work-relay");
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(desktopDir, { recursive: true });
  const nowMs = Date.parse("2026-12-20T10:00:00Z");
  const name = (i) => `019fa000-0000-7000-8000-000000000${String(i).padStart(3, "0")}`;
  for (let i = 0; i < 270; i += 1) {
    fs.writeFileSync(path.join(desktopDir, `local_${i}.json`), JSON.stringify({ cliSessionId: name(i), sessionId: `local_${i}`, title: `S${i}`, cwd: "/work/relay", lastActivityAt: nowMs - i * 60_000 }));
    fs.writeFileSync(path.join(project, `${name(i)}.jsonl`), `${JSON.stringify({ type: "assistant", timestamp: "2026-12-19T10:00:00Z", message: { role: "assistant", stop_reason: "end_turn" } })}\n`);
  }
  const { open, access } = fs.promises;
  const touched = new Set();
  fs.promises.open = (file, ...rest) => { touched.add(path.basename(String(file))); return open.call(fs.promises, file, ...rest); };
  fs.promises.access = (file, ...rest) => { touched.add(path.basename(String(file))); return access.call(fs.promises, file, ...rest); };
  try {
    const rows = await discoverClaudeSessionsAsync({ configDir, desktopDir, nowMs });
    assert.deepEqual(rows.map((row) => row.nativeId), Array.from({ length: 250 }, (_, i) => name(i)), "the most recent, newest first");
    assert.ok(rows.every((row) => row.nativeRef.transcriptPath && row.lastMessageAt === "2026-12-19T10:00:00.000Z"));
    assert.equal([...touched].filter((file) => file.endsWith(".jsonl")).length, 250);
  } finally {
    Object.assign(fs.promises, { open, access });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an idle Claude session says when work it left running was started, until that work ends", () => {
  const root = fixture();
  const configDir = path.join(root, "claude");
  const cwd = "/work/phone";
  const folder = path.join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.join(configDir, "sessions"), { recursive: true });
  const nativeId = "00000000-0000-4000-8000-0000000000b9";
  const transcript = path.join(folder, `${nativeId}.jsonl`);
  const socket = path.join(root, "socket");
  fs.writeFileSync(socket, "");
  const at = (minute) => new Date(Date.UTC(2026, 11, 21, 15, minute)).toISOString();
  const register = (extra = {}) => fs.writeFileSync(path.join(configDir, "sessions", "1.json"), JSON.stringify({ pid: process.pid, sessionId: nativeId, cwd, startedAt: Date.parse(at(0)), messagingSocketPath: socket, ...extra }));
  const result = (minute, toolUseResult) => ({ type: "user", timestamp: at(minute), message: { role: "user", content: [{ type: "tool_result", content: "ok" }] }, toolUseResult });
  const endTurn = (minute) => ({ type: "assistant", timestamp: at(minute), message: { role: "assistant", stop_reason: "end_turn" } });
  const notify = (minute, body) => ({ type: "queue-operation", operation: "enqueue", timestamp: at(minute), content: `<task-notification>\n${body}\n</task-notification>` });
  const since = (rows, nowMinute = 30) => {
    fs.writeFileSync(transcript, rows.map((row) => JSON.stringify(row)).join("\n"));
    resetSessionDirectoryCaches();
    const [row] = discoverClaudeSessions({ configDir, desktopDir: path.join(root, "none"), nowMs: Date.parse(at(nowMinute)) });
    return row.backgroundSince;
  };
  register();
  const build = result(5, { stdout: "", backgroundTaskId: "bbuild" });
  assert.equal(since([build, endTurn(6)]), at(5));
  assert.equal(since([build]), undefined, "mid-turn it is simply working");
  assert.equal(since([build, endTurn(6), notify(20, "<task-id>bbuild</task-id>\n<status>completed</status>")]), undefined);
  assert.equal(since([build, result(7, { task_id: "bbuild", message: "Successfully stopped task: bbuild" }), endTurn(8)]), undefined);
  // A command's own output that quotes a notification ends nothing.
  const quoted = result(7, { stdout: "" });
  quoted.message.content = [{ type: "text", text: "<task-notification><task-id>bbuild</task-id><status>completed</status></task-notification>" }];
  assert.equal(since([build, quoted, endTurn(8)]), at(5));
  // Agents and workflows; a monitor's events are not its end, its timeout is.
  assert.equal(since([result(5, { status: "async_launched", agentId: "a1" }), endTurn(6)]), at(5));
  const monitor = result(9, { taskId: "bmon", timeoutMs: 600_000, persistent: false });
  const watched = [monitor, endTurn(10), notify(11, "<task-id>bmon</task-id>\n<event>line</event>"), endTurn(12)];
  assert.equal(since(watched, 15), at(9));
  assert.equal(since(watched, 25), undefined);
  // The work died with an earlier process, or with this one.
  register({ startedAt: Date.parse(at(10)) });
  assert.equal(since([build, endTurn(6)]), undefined);
  register({ messagingSocketPath: path.join(root, "gone") });
  assert.equal(since([build, endTurn(6)]), undefined);
  fs.rmSync(root, { recursive: true, force: true });
});

test("directory reports native Codex parent tasks as active/idle and excludes subagents", () => {
  const root = fixture();
  const home = path.join(root, "codex");
  const day = path.join(home, "sessions", "2026", "08", "11");
  fs.mkdirSync(day, { recursive: true });
  const activeId = "019fa000-0000-7000-8000-000000000011";
  const idleId = "019fa000-0000-7000-8000-000000000012";
  const childId = "019fa000-0000-7000-8000-000000000013";
  const write = (id, lines) => fs.writeFileSync(path.join(day, `rollout-2026-08-11T10-00-00-${id}.jsonl`), `${lines.join("\n")}\n`);
  write(activeId, [
    codexLine("session_meta", { id: activeId, session_id: activeId, cwd: "/work/relay" }),
    codexLine("event_msg", { type: "task_started", turn_id: "turn-active" }),
  ]);
  write(idleId, [
    codexLine("session_meta", { id: idleId, session_id: idleId, cwd: "/work/other" }),
    codexLine("event_msg", { type: "task_started", turn_id: "turn-done" }),
    codexLine("event_msg", { type: "task_complete", turn_id: "turn-done" }),
  ]);
  write(childId, [
    codexLine("session_meta", { id: childId, session_id: childId, cwd: "/work/relay", thread_source: "subagent" }),
  ]);
  fs.writeFileSync(path.join(home, "session_index.jsonl"), [
    JSON.stringify({ id: activeId, thread_name: "Active native task", updated_at: "2026-08-11T10:00:00Z" }),
    JSON.stringify({ id: idleId, thread_name: "Idle native task", updated_at: "2026-08-11T09:00:00Z" }),
  ].join("\n"));

  const sessions = discoverCodexSessions({ homeDir: home, nowMs: Date.parse("2026-08-11T10:01:00Z") });
  assert.equal(sessions.length, 2);
  assert.equal(sessions.find((row) => row.nativeId === activeId).state, "active");
  assert.equal(sessions.find((row) => row.nativeId === idleId).state, "idle");
  assert.ok(!sessions.some((row) => row.nativeId === childId));
  fs.rmSync(root, { recursive: true, force: true });
});

test("anonymous chat agent runs stay out of the visible Codex directory", () => {
  const root = fixture();
  const previousRelayHome = process.env.RELAY_HOME;
  process.env.RELAY_HOME = path.join(root, "relay-store");
  try {
    const home = path.join(root, "codex");
    const day = path.join(home, "sessions", "2026", "08", "23");
    fs.mkdirSync(day, { recursive:true });
    const visibleId = "019fa000-0000-7000-8000-000000000031";
    const anonymousId = "019fa000-0000-7000-8000-000000000032";
    for (const id of [visibleId, anonymousId]) {
      fs.writeFileSync(path.join(day, `rollout-2026-08-23T10-00-00-${id}.jsonl`), `${codexLine("session_meta", { id, session_id:id, cwd:"/work/relay" })}\n`);
    }
    recordAnonymousSession("codex", anonymousId);
    const sessions = discoverCodexSessions({ homeDir:home, nowMs:Date.parse("2026-08-23T10:01:00Z") });
    assert.ok(sessions.some((row) => row.nativeId === visibleId));
    assert.ok(!sessions.some((row) => row.nativeId === anonymousId));
  } finally {
    if (previousRelayHome === undefined) delete process.env.RELAY_HOME;
    else process.env.RELAY_HOME = previousRelayHome;
    fs.rmSync(root, { recursive:true, force:true });
  }
});

test("directory keeps a huge currently-growing Codex turn active after its start marker leaves the tail", () => {
  const root = fixture();
  const home = path.join(root, "codex");
  const day = path.join(home, "sessions", "2026", "08", "11");
  fs.mkdirSync(day, { recursive: true });
  const activeId = "019fa000-0000-7000-8000-000000000021";
  const staleId = "019fa000-0000-7000-8000-000000000022";
  const now = Date.parse("2026-08-11T10:00:00Z");
  const writeProgressOnly = (id, mtimeMs) => {
    const filePath = path.join(day, `rollout-2026-08-11T09-00-00-${id}.jsonl`);
    fs.writeFileSync(filePath, `${[
      codexLine("session_meta", { id, session_id: id, cwd: "/work/relay" }),
      codexLine("event_msg", { type: "agent_reasoning", text: "progress" }, new Date(mtimeMs).toISOString()),
    ].join("\n")}\n`);
    fs.utimesSync(filePath, mtimeMs / 1000, mtimeMs / 1000);
  };
  writeProgressOnly(activeId, now - 5_000);
  writeProgressOnly(staleId, now - 5 * 60_000);

  const sessions = discoverCodexSessions({ homeDir: home, nowMs: now });
  assert.equal(sessions.find((row) => row.nativeId === activeId).state, "active");
  assert.equal(sessions.find((row) => row.nativeId === staleId).state, "idle");
  fs.rmSync(root, { recursive: true, force: true });
});

test("an abandoned unfinished Codex marker does not outrank live picker tasks", () => {
  const root = fixture();
  const home = path.join(root, "codex");
  const day = path.join(home, "sessions", "2026", "08", "11");
  fs.mkdirSync(day, { recursive: true });
  const id = "019fa000-0000-7000-8000-000000000023";
  const now = Date.parse("2026-08-11T10:00:00Z");
  const filePath = path.join(day, `rollout-2026-08-11T01-00-00-${id}.jsonl`);
  fs.writeFileSync(filePath, `${[
    codexLine("session_meta", { id, session_id: id, cwd: "/work/relay" }, new Date(now - 9 * 60 * 60_000).toISOString()),
    codexLine("event_msg", { type: "task_started", turn_id: "abandoned" }, new Date(now - 9 * 60 * 60_000).toISOString()),
  ].join("\n")}\n`);
  fs.utimesSync(filePath, (now - 9 * 60 * 60_000) / 1000, (now - 9 * 60 * 60_000) / 1000);

  const session = discoverCodexSessions({ homeDir: home, nowMs: now }).find((row) => row.nativeId === id);
  assert.equal(session.state, "idle");
  fs.rmSync(root, { recursive: true, force: true });
});

test("an open Codex turn whose rollout went silent is idle, a recently writing one is active", () => {
  // A turn that died with its owner (a killed app-server) leaves task_started
  // with no close. It must not read as "working now" for six hours.
  const root = fixture();
  const home = path.join(root, "codex");
  const day = path.join(home, "sessions", "2026", "09", "02");
  fs.mkdirSync(day, { recursive: true });
  const now = Date.parse("2026-09-02T14:00:00Z");
  const make = (id, ageMs) => {
    const at = new Date(now - ageMs).toISOString();
    const filePath = path.join(day, `rollout-2026-09-02T12-00-00-${id}.jsonl`);
    fs.writeFileSync(filePath, `${[
      codexLine("session_meta", { id, session_id: id, cwd: "/work/relay" }, at),
      codexLine("event_msg", { type: "task_started", turn_id: `turn-${id.slice(-2)}` }, at),
    ].join("\n")}\n`);
    fs.utimesSync(filePath, (now - ageMs) / 1000, (now - ageMs) / 1000);
  };
  const dead = "019fa000-0000-7000-8000-000000000041";
  const live = "019fa000-0000-7000-8000-000000000042";
  make(dead, 45 * 60_000);
  make(live, 5 * 60_000);
  const rows = discoverCodexSessions({ homeDir: home, nowMs: now });
  assert.equal(rows.find((row) => row.nativeId === dead).state, "idle");
  assert.equal(rows.find((row) => row.nativeId === live).state, "active");
  fs.rmSync(root, { recursive: true, force: true });
});

test("directory distinguishes a live Claude chat from a cold but recoverable idle chat", () => {
  const root = fixture();
  const configDir = path.join(root, "claude");
  const desktopDir = path.join(root, "desktop");
  const cwd = "/work/relay";
  const idleId = "398a640d-6b6f-453b-9f07-d07324aaadb3";
  const activeId = "398a640d-6b6f-453b-9f07-d07324aaadb4";
  const projectDir = path.join(configDir, "projects", "-work-relay");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(desktopDir, { recursive: true });
  fs.mkdirSync(path.join(configDir, "sessions"), { recursive: true });
  fs.writeFileSync(path.join(projectDir, `${idleId}.jsonl`), "{}\n");
  fs.writeFileSync(path.join(projectDir, `${activeId}.jsonl`), "{}\n");
  const now = Date.parse("2026-08-11T10:00:00Z");
  for (const [nativeId, title] of [[idleId, "Cold idle"], [activeId, "Live active"]]) {
    fs.writeFileSync(path.join(desktopDir, `local_${nativeId}.json`), JSON.stringify({
      cliSessionId: nativeId,
      sessionId: `desktop-${nativeId}`,
      cwd,
      title,
      lastActivityAt: now - 1000,
    }));
  }
  const socketPath = path.join(root, "active.sock");
  fs.writeFileSync(socketPath, "");
  fs.writeFileSync(path.join(configDir, "sessions", "active.json"), JSON.stringify({
    pid: process.pid,
    sessionId: activeId,
    cwd,
    status: "running",
    messagingSocketPath: socketPath,
    updatedAt: now,
  }));

  const sessions = discoverClaudeSessions({ configDir, desktopDir, nowMs: now });
  const idle = sessions.find((row) => row.nativeId === idleId);
  const active = sessions.find((row) => row.nativeId === activeId);
  assert.equal(idle.state, "idle");
  assert.equal(idle.capabilities.send, true);
  assert.equal(idle.nativeRef.transcriptPath, path.join(projectDir, `${idleId}.jsonl`));
  assert.equal(active.state, "active");
  assert.equal(active.nativeRef.messagingSocketPath, socketPath);
  fs.rmSync(root, { recursive: true, force: true });
});

// A scheduled-task run on 2026-12-02 worked for an hour with no reachable
// messaging pipe and read as offline throughout, so Companion never read its
// repository and its board never found it. A moving transcript is the proof it
// runs; a pid is not, because a crashed session's registry file outlives it.
test("a registered Claude run without a reachable pipe is live while its transcript moves", () => {
  const root = fixture();
  const configDir = path.join(root, "claude");
  const desktopDir = path.join(root, "desktop");
  const cwd = "/work/game";
  const projectDir = path.join(configDir, "projects", "-work-game");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(path.join(configDir, "sessions"), { recursive: true });
  const now = Date.parse("2026-12-02T03:30:00Z");
  const line = (type, at, extra = {}) => JSON.stringify({ type, timestamp: new Date(at).toISOString(), message: { role: type, ...extra } });
  const runs = [
    ["0b3a0000-0000-4000-8000-000000000001", "Working run", [line("user", now - 120_000)]],
    ["0b3a0000-0000-4000-8000-000000000002", "Between turns", [line("user", now - 300_000), line("assistant", now - 240_000, { stop_reason: "end_turn" })]],
    ["0b3a0000-0000-4000-8000-000000000003", "Crashed in September", [line("user", now - 3 * 60 * 60_000)]],
  ];
  for (const [sessionId, name, rows] of runs) {
    fs.writeFileSync(path.join(projectDir, `${sessionId}.jsonl`), `${rows.join("\n")}\n`);
    // No messagingSocketPath: the registry cannot address it.
    fs.writeFileSync(path.join(configDir, "sessions", `${sessionId}.json`), JSON.stringify({ pid: process.pid, sessionId, cwd, name, startedAt: now - 60 * 60_000 }));
  }
  const sessions = discoverClaudeSessions({ configDir, desktopDir, nowMs: now });
  const state = (title) => sessions.find((row) => row.title === title).state;
  assert.equal(state("Working run"), "active");
  assert.equal(state("Between turns"), "idle");
  assert.equal(state("Crashed in September"), "offline", "a registry leftover whose transcript stopped stays offline, even when its pid was reused");
  assert.equal(sessions.find((row) => row.title === "Working run").capabilities.send, false, "it still cannot be messaged");
  fs.rmSync(root, { recursive: true, force: true });
});

// 2026-12-08: Claude Desktop's local_*.json files carry ~150 KB of MCP config
// and prompt snapshot each; with 807 of them on one laptop the sweep held every
// parsed file at once and crashed the daemon's 128 MB heap on every start. The
// sweep must fit in far less than that, so run it in a child capped at 48 MB.
test("the Claude sweep keeps only the metadata fields it uses, so hundreds of heavy Desktop files fit a small heap", async () => {
  const { spawnSync } = await import("node:child_process");
  const { pathToFileURL } = await import("node:url");
  const root = fixture();
  const configDir = path.join(root, "claude");
  const desktopDir = path.join(root, "desktop", "account", "org");
  fs.mkdirSync(path.join(configDir, "sessions"), { recursive: true });
  fs.mkdirSync(desktopDir, { recursive: true });
  const now = Date.now();
  const heavy = {
    remoteMcpServersConfig: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`server-${i}`, { url: `https://mcp.example/${i}`, headers: { note: "x".repeat(200) }, tools: ["a", "b", "c"] }])),
    promptAppendSnapshot: { text: "y".repeat(25_000) },
  };
  const count = 800;
  for (let i = 0; i < count; i += 1) {
    const nativeId = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    fs.writeFileSync(path.join(desktopDir, `local_${nativeId}.json`), JSON.stringify({
      cliSessionId: nativeId,
      sessionId: `local_${nativeId}`,
      cwd: "/work/relay",
      title: `Session ${i}`,
      lastActivityAt: now - i * 1000,
      ...heavy,
    }));
  }
  const script = `
    const { discoverClaudeSessionsAsync } = await import(${JSON.stringify(pathToFileURL(path.resolve("src/session-directory.js")).href)});
    const rows = await discoverClaudeSessionsAsync({ configDir: ${JSON.stringify(configDir)}, desktopDir: ${JSON.stringify(path.join(root, "desktop"))} });
    console.log(JSON.stringify({ rows: rows.length, first: rows[0].title, desktopSessionId: rows[0].nativeRef.desktopSessionId }));
  `;
  const result = spawnSync(process.execPath, ["--max-old-space-size=48", "--input-type=module", "-e", script], {
    env: { ...process.env, RELAY_HOME: path.join(root, "relay-home"), RELAY_CLAUDE_SESSION_REGISTRY_DIR: path.join(configDir, "sessions") },
    encoding: "utf8",
    timeout: 120_000,
  });
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(result.status, 0, `sweep failed under a 48 MB heap:\n${String(result.stderr).slice(-2000)}`);
  const summary = JSON.parse(result.stdout.trim().split("\n").pop());
  assert.equal(summary.rows, 250, "the directory still caps at 250 rows");
  assert.equal(summary.first, "Session 0", "the newest session still sorts first");
  assert.match(summary.desktopSessionId, /^local_/);
});

test("a Claude turn stopped by hand, or a command such as /model, does not leave the session working", () => {
  resetSessionDirectoryCaches();
  const root = fixture();
  const file = path.join(root, "t.jsonl");
  const rows = [];
  const state = (...more) => {
    rows.push(...more);
    fs.writeFileSync(file, `${rows.map((row) => JSON.stringify({ timestamp: "2026-12-20T10:00:00Z", ...row })).join("\n")}\n`);
    return readClaudeTranscriptActivity(file).state;
  };
  const user = (content) => ({ type: "user", message: { role: "user", content } });
  assert.equal(state(user("Do it")), "active");
  assert.equal(state(user([{ type: "text", text: "[Request interrupted by user]" }])), "idle");
  assert.equal(state(user("Go on, but differently")), "active");
  assert.equal(state(user([{ type: "text", text: "[Request interrupted by user for tool use]" }])), "idle");
  assert.equal(state(user("<local-command-stdout>Set model</local-command-stdout>")), "idle");
  assert.equal(state(user("[Request interrupted by user] is what it said. Why?")), "active");
  fs.rmSync(root, { recursive: true, force: true });
});

test("the list of published sessions is written again only when a session came, went or lost the file", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-session-cache-"));
  const previous = process.env.RELAY_HOME;
  process.env.RELAY_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.RELAY_HOME;
    else process.env.RELAY_HOME = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = sessionDirectoryStatePath();
  const read = () => JSON.parse(fs.readFileSync(file, "utf8")).sessions;
  const session = (nativeId, lastSeenAt) => ({ id: `relay-${nativeId}`, nativeId, lastSeenAt });
  cachePublishedSessions({ sessions: [session("a", 1)] });
  cachePublishedSessions({ sessions: [session("a", 2)] });
  assert.equal(read()[0].lastSeenAt, 1, "a new time alone writes nothing");
  cachePublishedSessions({ sessions: [session("a", 3), session("b", 3)] });
  assert.deepEqual(read().map(({ nativeId }) => nativeId), ["a", "b"]);
  fs.writeFileSync(file, JSON.stringify({ sessions: [session("c", 4)] }));
  cachePublishedSessions({ sessions: [session("a", 5), session("b", 5)] });
  assert.deepEqual(read().map(({ nativeId }) => nativeId), ["a", "b"], "another process's list is replaced");
});
