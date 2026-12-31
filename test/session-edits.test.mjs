// A session's claim on its board is the files it changed itself that are
// still uncommitted. These pin reading those edits from Claude Code and Codex
// transcripts, matching them against the checkout's git status (an untracked
// folder covers the files written in it), reading a growing transcript only
// from where the last read stopped, and the heartbeat re-checking a stopped
// session against the checkout without reading its transcript afresh. A file
// that only changed while a command ran is kept apart, as possibly the
// session's: the person or another session may have saved it (2026-12-16).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createScanCache,
  editHistory,
  ownUncommittedEdits,
  resetSessionEditsCache,
  sessionOwnEdits,
  settleCommandEdits,
  transcriptEdits,
} from "../src/session-edits.js";
import { parseCommitTimes } from "../src/session-workspace.js";
import { createEditHistoryLedger, publishEditHistories } from "../src/session-edit-history.js";
import { withCheckouts } from "../src/session-controller.js";
import { summarizePorcelainZ } from "../src/session-workspace.js";

// Saved places go to a folder of their own, never the person's ~/.relay.
process.env.RELAY_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-config-"));
test.after(() => fs.rmSync(process.env.RELAY_CONFIG_DIR, { recursive: true, force: true }));

const worktree = path.resolve(os.tmpdir(), "relay-edits-repo");

function claudeLine(name, input, { id, at } = {}) {
  return JSON.stringify({ type: "assistant", ...(at ? { timestamp: at } : {}), message: { content: [{ type: "tool_use", ...(id ? { id } : {}), name, input }] } });
}
const resultLine = (id, isError) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, ...(isError ? { is_error: true } : {}), content: "x" }] } });

/** What is read from a transcript of these lines: the files surely edited, or the possible ones. */
async function read(provider, lines, kind = "files") {
  resetSessionEditsCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const file = path.join(dir, "session.jsonl");
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  try { return (await transcriptEdits(provider, file))[kind]; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("Claude Code's edit tools are read; reads, searches and a command without a result are not", async () => {
  const files = await read("claude", [
    claudeLine("Edit", { file_path: path.join(worktree, "src", "a.js") }),
    claudeLine("Write", { file_path: path.join(worktree, "new", "b.js") }),
    claudeLine("NotebookEdit", { notebook_path: path.join(worktree, "n.ipynb") }),
    claudeLine("Read", { file_path: path.join(worktree, "src", "read-only.js") }),
    claudeLine("Bash", { command: "sed -i s/a/b/ src/c.js" }),
    JSON.stringify({ type: "user", message: { content: "please Edit file_path src/d.js" } }),
  ]);
  assert.deepEqual([...files.keys()].sort(), [path.join(worktree, "n.ipynb"), path.join(worktree, "new", "b.js"), path.join(worktree, "src", "a.js")].sort());
});

test("an edit that failed or was refused is taken back, and leaves the earlier ones", async () => {
  const at = (minute) => `2026-12-15T10:0${minute}:00.000Z`;
  const files = await read("claude", [
    claudeLine("Edit", { file_path: "/r/a.js" }, { id: "t1", at: at(1) }), resultLine("t1", false),
    claudeLine("Edit", { file_path: "/r/a.js" }, { id: "t2", at: at(2) }), resultLine("t2", true),
    claudeLine("Write", { file_path: "/r/refused.js" }, { id: "t3", at: at(3) }), resultLine("t3", true),
  ]);
  assert.deepEqual([...files], [["/r/a.js", { first: Date.parse(at(1)), last: Date.parse(at(1)), edits: 1 }]]);
});

test("Codex apply_patch headers are read from the model's calls, not from text that quotes a patch", async () => {
  const patch = "*** Begin Patch\n*** Update File: src/a.rs\n@@\n-x\n+y\n*** Add File: src/new.rs\n+fn main() {}\n*** Update File: src/old.rs\n*** Move to: src/moved.rs\n*** End Patch";
  const files = await read("codex", [
    JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", input: patch } }),
    JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["apply_patch", "*** Begin Patch\n*** Delete File: src/gone.rs\n*** End Patch"] }) } }),
    JSON.stringify({ type: "response_item", payload: { type: "message", content: [{ type: "output_text", text: "*** Update File: src/quoted.rs" }] } }),
  ]);
  assert.deepEqual([...files.keys()].sort(), ["src/a.rs", "src/gone.rs", "src/moved.rs", "src/new.rs", "src/old.rs"]);
});

const clock = (second) => new Date(Date.parse("2026-12-15T10:00:00.000Z") + second * 1000).toISOString();
const commandLine = (id, second, command, tool = "Bash") => claudeLine(tool, { command }, { id, at: clock(second) });
/** A command's result, with the files Claude Code saw change while it ran. */
function commandResult(id, second, changedFiles, { error, record = {}, extra = {} } = {}) {
  return JSON.stringify({
    type: "user", timestamp: clock(second),
    message: { content: [{ type: "tool_result", tool_use_id: id, ...(error ? { is_error: true } : {}), content: "x" }] },
    toolUseResult: error ? "Error: Exit code 1" : { stdout: "", stderr: "", ...(changedFiles ? { bashEditDiff: { files: [], moreFiles: 0, changedFiles, ...record } } : {}), ...extra },
  });
}

test("a command surely changed the recorded files it names, and possibly the others; files git moved and media are left out", async () => {
  const lines = [
    commandLine("c1", 1, "python fix.py a.js"), commandResult("c1", 5, ["/r/a.js", "/r/b.js", "/r/shot.png", "/r/run.log"]),
    commandLine("c2", 6, "cd /r && timeout 60 git -C /r -c x=y pull --rebase"), commandResult("c2", 8, ["/r/pulled.js"]),
    commandLine("c3", 9, "git add a.js && git commit -m 'merge; git reset'; sed -i s/a/b/ a.js"), commandResult("c3", 11, ["/r/a.js"]),
    commandLine("c4", 12, "ls"), commandResult("c4", 13),
    // Saved while a long test that names it ran: the person may well have done that.
    commandLine("c5", 20, "node --test long.test.js"), commandResult("c5", 100, ["/r/long.test.js"]),
    commandLine("c6", 110, "git checkout -b new && sed -i s/a/b/ own.js"), commandResult("c6", 112, ["/r/own.js"]),
    commandLine("c7", 120, "git pull && sed -i s/a/b/ mixed.js"), commandResult("c7", 122, ["/r/mixed.js", "/r/pulled-too.js"]),
  ];
  const at = (second) => Date.parse(clock(second));
  assert.deepEqual([...await read("claude", lines)], [["/r/a.js", { first: at(5), last: at(11), edits: 2 }], ["/r/own.js", { first: at(112), last: at(112), edits: 1 }]]);
  assert.deepEqual([...(await read("claude", lines, "possible")).keys()], ["/r/b.js", "/r/long.test.js", "/r/mixed.js"]);
});

test("a row that repeats a whole request is not read as more edits", async () => {
  // Claude Code writes each request again after its calls finished, without a time.
  const again = (line) => JSON.stringify({ ...JSON.parse(line), type: "api-request-blob", timestamp: undefined });
  const edit = claudeLine("Edit", { file_path: "/r/a.js" }, { id: "t1", at: clock(1) });
  const command = commandLine("c1", 2, "python fix.py b.js");
  const files = await read("claude", [edit, resultLine("t1", false), command, commandResult("c1", 3, ["/r/b.js"]), again(edit), again(command)]);
  assert.deepEqual([...files].map(([name, file]) => [name, file.edits, file.first > 0]), [["/r/a.js", 1, true], ["/r/b.js", 1, true]]);
});

test("a newer Codex's own record of its edits is read, and the patches inside its scripts are not", async () => {
  const at = (second) => Date.parse(clock(second));
  const item = (second, body) => JSON.stringify({ timestamp: clock(second), type: "event_msg", payload: { type: "item_completed", completed_at_ms: at(second), item: body } });
  const call = (second, id, input) => JSON.stringify({ timestamp: clock(second), type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: id, input } });
  const output = (second, id, text = "ok") => JSON.stringify({ timestamp: clock(second), type: "response_item", payload: { type: "custom_tool_call_output", call_id: id, output: text } });
  const files = await read("codex", [
    call(1, "x1", 'let write=(f,s)=>tools.apply_patch("*** Begin Patch\\n*** Add File: work/"+f+"\\n"+s)'),
    item(2, { type: "FileChange", id: "e1", status: "completed", changes: { "/r/work/a.py": { type: "add", content: "x" } } }),
    output(3, "x1", "*** Add File: quoted.py"),
    call(4, "x2", "await tools.apply_patch(`*** Begin Patch\n*** Update File: work/a.py\n@@\n*** End Patch`)"),
    item(5, { type: "FileChange", id: "e2", status: "completed", changes: { "/r/work/a.py": { type: "update", unified_diff: "", move_path: "/r/work/b.py" } } }),
    item(6, { type: "FileChange", id: "e3", status: "failed", changes: { "/r/work/never.py": { type: "add", content: "x" } } }),
    output(7, "x2"),
  ]);
  assert.deepEqual([...files], [["/r/work/a.py", { first: at(2), last: at(5), edits: 2 }], ["/r/work/b.py", { first: at(5), last: at(5), edits: 1 }]]);
});

/** Running sessions with these transcripts, settled together and then read. */
async function settled(sessions, { worktree: root = worktree, dirty = [], dirtyCheckedAt = clock(600) } = {}) {
  resetSessionEditsCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const workspace = { worktree: root, dirtySet: new Set(dirty), dirtyCheckedAt };
  const rows = Object.entries(sessions).map(([name, [provider, lines]]) => {
    const transcriptPath = path.join(dir, `${name}.jsonl`);
    fs.writeFileSync(transcriptPath, `${lines.join("\n")}\n`);
    return { name, provider, transcriptPath, cwd: root, workspace };
  });
  const inRoot = (files, ...mark) => [...files].map(([file, edit]) => [path.relative(root, path.resolve(root, file)).split(path.sep).join("/"), edit.edits, ...mark]).sort();
  const result = async () => Object.fromEntries(await Promise.all(rows.map(async (row) => {
    const { files, possible } = await transcriptEdits(row.provider, row.transcriptPath);
    return [row.name, [...inRoot(files), ...inRoot(possible, "possibly")]];
  })));
  try {
    await settleCommandEdits(rows);
    const first = await result();
    await settleCommandEdits(rows);
    assert.deepEqual(await result(), first, "settling again changes nothing");
    resetSessionEditsCache();
    assert.deepEqual(await result(), first, "another process reads the same outcome");
    return first;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("a file another session changed while a command ran is not that command's", async () => {
  const file = (name) => path.join(worktree, name);
  assert.deepEqual(await settled({
    // Its `ls` and its build saw the other sessions' changes; its script names its own.
    watcher: ["claude", [
      commandLine("w1", 10, "ls"), commandResult("w1", 20, [file("tool.js")]),
      commandLine("w2", 30, "npm run build"), commandResult("w2", 60, [file("script.js"), file("built.js")]),
      commandLine("w3", 70, "sed -i s/a/b/ mine.js"), commandResult("w3", 80, [file("mine.js")]),
      commandLine("w4", 90, "npm run generate"), commandResult("w4", 95, [file("alone.js")]),
    ]],
    editor: ["claude", [claudeLine("Edit", { file_path: file("tool.js") }, { id: "e1", at: clock(15) }), commandLine("e2", 40, "sed -i s/a/b/ script.js"), commandResult("e2", 41, [file("script.js")])]],
    shell: ["claude", [commandLine("s1", 75, "Get-ChildItem", "PowerShell"), commandResult("s1", 78)]],
  }), {
    watcher: [["mine.js", 1], ["alone.js", 1, "possibly"], ["built.js", 1, "possibly"]],
    editor: [["script.js", 1], ["tool.js", 1]],
    shell: [],
  });
});

test("a correction lasts, however many come after it", async () => {
  // Only the last 500 were kept once, and every wrong credit before those came back.
  resetSessionEditsCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const [watcher, editor] = ["watcher", "editor"].map((name) => path.join(dir, `${name}.jsonl`));
  const workspace = { worktree, dirtySet: new Set(), dirtyCheckedAt: clock(600) };
  const rows = [watcher, editor].map((transcriptPath) => ({ provider: "claude", transcriptPath, cwd: worktree, workspace }));
  for (let round = 0; round < 8; round += 1) {
    const names = Array.from({ length: 100 }, (_, index) => path.join(worktree, `r${round}`, `f${index}.js`));
    fs.appendFileSync(watcher, `${commandLine(`w${round}`, round * 40, "ls")}\n${commandResult(`w${round}`, round * 40 + 10, names)}\n`);
    fs.appendFileSync(editor, `${names.map((file, index) => claudeLine("Edit", { file_path: file }, { id: `e${round}-${index}`, at: clock(round * 40 + 5) })).join("\n")}\n`);
    await settleCommandEdits(rows);
    const edits = await transcriptEdits("claude", watcher);
    assert.deepEqual([edits.files.size, edits.possible.size], [0, 0], `round ${round}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("what a session's helper agents edit with an edit tool is the session's", async () => {
  resetSessionEditsCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const transcriptPath = path.join(dir, "session.jsonl");
  const helper = (name, lines) => {
    const file = path.join(dir, "session", "subagents", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${lines.join("\n")}\n`);
  };
  const edit = (name, id, second) => claudeLine("Edit", { file_path: path.join(worktree, ...name.split("/")) }, { id, at: clock(second) });
  fs.writeFileSync(transcriptPath, `${edit("both.js", "m1", 1)}\n${commandLine("m2", 10, "npm test")}\n${commandResult("m2", 20, [path.join(worktree, "helped.js")])}\n`);
  helper("agent-a1.jsonl", [edit("both.js", "h1", 5), edit("helped.js", "h2", 12), commandLine("h3", 13, "sed -i s/a/b/ guess.js"), commandResult("h3", 14, [path.join(worktree, "guess.js")])]);
  helper("workflows/wf_1/agent-b2.jsonl", [edit("deep.js", "h4", 6), edit(".claude/worktrees/agent-b2/elsewhere.js", "h5", 7)]);
  helper("workflows/wf_1/journal.jsonl", [edit("journal.js", "h6", 8)]);
  const dirtySet = new Set(["both.js", "helped.js", "deep.js", "guess.js", "journal.js", ".claude/"]);
  const workspace = { worktree, dirtySet, dirtyCheckedAt: clock(600) };
  await settleCommandEdits([{ provider: "claude", transcriptPath, cwd: worktree, workspace }]);
  assert.deepEqual(await sessionOwnEdits({ provider: "claude", transcriptPath, workspace, cwd: worktree }), { editedFiles: ["both.js", "deep.js", "helped.js"], possibleFiles: [] });
  assert.equal((await transcriptEdits("claude", transcriptPath)).files.get(path.join(worktree, "both.js")).edits, 2);
  assert.deepEqual((await sessionOwnEdits({ provider: "claude", transcriptPath, workspace, cwd: worktree, cachedOnly: true })).editedFiles, ["both.js", "deep.js", "helped.js"], "a stopped session keeps them");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a file committed since a session's last edit is no longer its claim when someone changes it again", async () => {
  resetSessionEditsCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const transcriptPath = path.join(dir, "session.jsonl");
  const edit = (name, id, second) => claudeLine("Edit", { file_path: path.join(worktree, name) }, { id, at: clock(second) });
  fs.writeFileSync(transcriptPath, `${edit("Done.js", "c1", 1)}\n${edit("again.js", "c2", 2)}\n${edit("again.js", "c3", 90)}\n${edit("open.js", "c4", 3)}\n`);
  const at = String(Math.floor(Date.parse(clock(30)) / 1000));
  const committedAt = parseCommitTimes(`\u0001HEAD@{${at}}\0\nDone.js\0again.js\0\u0001HEAD@{${Number(at) - 500}}\0\nDone.js\0`);
  assert.equal(committedAt.get("done.js"), Number(at) * 1000, "the newest commit counts");
  const workspace = { worktree, dirtySet: new Set(["Done.js", "again.js", "open.js"]), committedAt };
  assert.deepEqual((await sessionOwnEdits({ provider: "claude", transcriptPath, workspace, cwd: worktree })).editedFiles, ["again.js", "open.js"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a command without a record surely changed the files it names, and possibly those last changed while it ran", async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-git-"));
  const git = (...args) => {
    const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args], { cwd: repo, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  const base = Date.now() - 600_000;
  const at = (second) => new Date(base + second * 1000).toISOString();
  const put = (name, second) => {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), name);
    fs.utimesSync(path.join(repo, name), new Date(base), new Date(base + second * 1000));
  };
  const shift = (line) => JSON.stringify({ ...JSON.parse(line), timestamp: new Date(base + Date.parse(JSON.parse(line).timestamp) - Date.parse(clock(0))).toISOString() });
  const codexCommand = (from, to, command) => JSON.stringify({ timestamp: at(to), type: "event_msg", payload: { type: "item_completed", item: { type: "CommandExecution", command: ["pwsh", "-Command", command], status: "completed", duration: { secs: to - from, nanos: 0 } } } });
  try {
    git("init", "-q");
    put("committed.py", 12);
    git("add", "."); git("commit", "-qm", "one");
    put("new-dir/deep/c.py", 13); put("codex.py", 14);
    put("both.py", 32); put("pulled.py", 42); put("long.py", 60); put("nobody.py", 300); put("failed.py", 402); put("typed.py", 412);
    put("named.py", 72); put("shot.png", 73);
    const dirty = summarizePorcelainZ(git("status", "--porcelain=v1", "-z")).all;
    assert.ok(dirty.has("new-dir/") && !dirty.has("committed.py"));
    assert.deepEqual(await settled({
      codex: ["codex", [codexCommand(10, 20, "python edit.py"), codexCommand(30, 35, "python x.py"), codexCommand(40, 45, "git pull; python y.py"), codexCommand(50, 200, "npm test"), codexCommand(70, 75, "python edit.py named.py")]],
      claude: ["claude", [
        shift(commandLine("p1", 31, "python x.py", "PowerShell")), shift(commandResult("p1", 34)),
        shift(commandLine("b1", 400, "python edit.py && exit 1")), shift(commandResult("b1", 405, null, { error: true })),
        shift(claudeLine("Edit", { file_path: path.join(repo, "typed.py") }, { id: "t", at: clock(411) })),
        shift(commandLine("b2", 411, "npm test", "PowerShell")), shift(commandResult("b2", 420)),
      ]],
    }, { worktree: repo, dirty, dirtyCheckedAt: new Date().toISOString() }), {
      codex: [["named.py", 1], ["both.py", 1, "possibly"], ["codex.py", 1, "possibly"], ["committed.py", 1, "possibly"], ["new-dir/deep/c.py", 1, "possibly"]],
      claude: [["typed.py", 1], ["both.py", 1, "possibly"], ["failed.py", 1, "possibly"]],
    });
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test("only edits that are still uncommitted count, and an untracked folder covers the files written in it", () => {
  const edited = new Set([
    path.join(worktree, "src", "a.js"),
    path.join(worktree, "src", "committed.js"),
    path.join(worktree, "new-dir", "deep", "b.js"),
    path.join(os.tmpdir(), "elsewhere", "c.js"),
    "src/relative.rs",
  ]);
  const dirty = new Set(["src/a.js", "new-dir/", "src/relative.rs", "src/someone-else.js"]);
  assert.deepEqual(ownUncommittedEdits(edited, { worktree, cwd: worktree, dirty }), ["new-dir/deep/b.js", "src/a.js", "src/relative.rs"]);
});

test("a growing transcript is read from where the last read stopped; a line still being written waits", async () => {
  resetSessionEditsCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const file = path.join(dir, "session.jsonl");
  fs.writeFileSync(file, `${claudeLine("Edit", { file_path: "C:/r/a.js" })}\n${claudeLine("Edit", { file_path: "C:/r/b.js" }).slice(0, 30)}`);
  assert.deepEqual([...(await transcriptEdits("claude", file)).files.keys()], ["C:/r/a.js"]);
  fs.writeFileSync(file, `${claudeLine("Edit", { file_path: "C:/r/a.js" })}\n${claudeLine("Edit", { file_path: "C:/r/b.js" })}\n`);
  assert.deepEqual([...(await transcriptEdits("claude", file)).files.keys()].sort(), ["C:/r/a.js", "C:/r/b.js"]);
  assert.equal(await transcriptEdits("claude", path.join(dir, "missing.jsonl")), null, "unreadable is not none");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the heartbeat sends a live session's own edits and re-checks a stopped one only from what was read while it ran", async () => {
  resetSessionEditsCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const live = path.join(dir, "live.jsonl");
  const stopped = path.join(dir, "stopped.jsonl");
  const neverRead = path.join(dir, "never.jsonl");
  fs.writeFileSync(live, `${claudeLine("Edit", { file_path: path.join(worktree, "src", "a.js") })}\n${commandLine("c1", 1, "npm test")}\n${commandResult("c1", 5, ["a.js", "b.js"].map((name) => path.join(worktree, "src", name)))}\n`);
  fs.writeFileSync(stopped, `${claudeLine("Edit", { file_path: path.join(worktree, "src", "b.js") })}\n`);
  fs.writeFileSync(neverRead, `${claudeLine("Edit", { file_path: path.join(worktree, "src", "c.js") })}\n`);
  const dirtySet = new Set(["src/a.js", "src/b.js", "src/c.js"]);
  const checkout = async () => ({ repo: "github.com/o/r", worktree, dirtyFiles: [...dirtySet], dirtyCount: 3, dirtyCheckedAt: new Date().toISOString(), dirtySet });
  // The stopped session ran earlier, while Companion was watching.
  await sessionOwnEdits({ provider: "claude", transcriptPath: stopped, workspace: { worktree, dirtySet }, cwd: worktree });
  const rows = await withCheckouts([
    { provider: "claude", cwd: worktree, state: "active", nativeRef: { transcriptPath: live } },
    { provider: "claude", cwd: worktree, state: "offline", nativeRef: { transcriptPath: stopped } },
    { provider: "claude", cwd: worktree, state: "offline", nativeRef: { transcriptPath: neverRead } },
  ], { checkout, isGone: async () => false });
  assert.deepEqual(rows[0].editedFiles, ["src/a.js"]);
  assert.deepEqual(rows[0].possibleFiles, ["src/b.js"], "what it may have changed is sent apart, without what it surely changed");
  assert.deepEqual(rows[1].editedFiles, ["src/b.js"]);
  assert.equal(rows[1].dirtyFiles, undefined, "a stopped session carries no checkout reading");
  assert.equal("editedFiles" in rows[2], false, "a transcript never read while it ran is not read for a stopped session");
  assert.equal("dirtySet" in rows[0], false, "the full dirty set never leaves the computer");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a restart carries on from the saved place; a rewritten transcript is read from the start", async () => {
  resetSessionEditsCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const file = path.join(dir, "session.jsonl");
  const filler = JSON.stringify({ type: "user", message: { content: "x".repeat(300 * 1024) } });
  const first = claudeLine("Edit", { file_path: "/r/a.js" });
  fs.writeFileSync(file, `${first}\n${filler}\n`);
  await transcriptEdits("claude", file);
  resetSessionEditsCache();
  // Same length, so the saved place still fits: had the start been read again, it would say b.js.
  fs.writeFileSync(file, `${first.replace("a.js", "b.js")}\n${filler}\n${claudeLine("Edit", { file_path: "/r/c.js" })}\n`);
  assert.deepEqual([...(await transcriptEdits("claude", file)).files.keys()].sort(), ["/r/a.js", "/r/c.js"]);
  fs.writeFileSync(file, `${claudeLine("Edit", { file_path: "/r/new.js" })}\n${filler.replaceAll("x", "y")}\n${filler}\n`);
  assert.deepEqual([...(await transcriptEdits("claude", file)).files.keys()], ["/r/new.js"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("when the time allowed runs out the rest waits for the next pass, and nothing is claimed meanwhile", async () => {
  resetSessionEditsCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const file = path.join(dir, "session.jsonl");
  const filler = JSON.stringify({ type: "user", message: { content: "x".repeat(700 * 1024) } });
  fs.writeFileSync(file, `${claudeLine("Edit", { file_path: path.join(worktree, "src", "a.js") })}\n${filler}\n${filler}\n${filler}\n${filler}\n${claudeLine("Edit", { file_path: path.join(worktree, "src", "b.js") })}\n`);
  // Spent after the first piece of each pass.
  const onePiece = () => { let asked = 0; return { spent: () => (asked += 1) > 1 }; };
  const own = () => sessionOwnEdits({ provider: "claude", transcriptPath: file, workspace: { worktree, dirtySet: new Set(["src/a.js", "src/b.js"]) }, cwd: worktree, budget: onePiece() });
  assert.equal(await own(), undefined);
  let passes = 1;
  let edits;
  while (!(edits = await own()) && passes < 10) passes += 1;
  assert.deepEqual(edits, { editedFiles: ["src/a.js", "src/b.js"], possibleFiles: [] });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("large transcripts are read within the background service's 128 MB heap", () => {
  // The service died within a minute of every start on a computer with a
  // ~104 MB transcript (2026-12-15). Codex patches also held on to their whole
  // text for as long as their paths were kept.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const filler = JSON.stringify({ type: "user", message: { content: "é".repeat(256 * 1024) } });
  const claude = path.join(dir, "claude.jsonl");
  const out = fs.openSync(claude, "w");
  for (let index = 0; index < 300; index += 1) fs.writeSync(out, `${filler}\n`);
  fs.writeSync(out, `${claudeLine("Edit", { file_path: "/r/a.js" })}\n`);
  fs.closeSync(out);
  const codex = path.join(dir, "codex.jsonl");
  const patches = fs.openSync(codex, "w");
  for (let index = 0; index < 1800; index += 1) {
    fs.writeSync(patches, `${JSON.stringify({ payload: { type: "custom_tool_call", input: `*** Begin Patch\n*** Update File: src/f${index}.rs\n+${"z".repeat(80 * 1024)}` } })}\n`);
  }
  fs.closeSync(patches);
  const module = new URL("../src/session-edits.js", import.meta.url).href;
  const script = `const m = await import(${JSON.stringify(module)}); const sizes = await Promise.all([["claude", ${JSON.stringify(claude)}], ["codex", ${JSON.stringify(codex)}]].map(async ([p, f]) => (await m.transcriptEdits(p, f)).files.size)); console.log(JSON.stringify(sizes));`;
  const run = spawnSync(process.execPath, ["--max-old-space-size=128", "--input-type=module", "-e", script], { encoding: "utf8", cwd: path.dirname(fileURLToPath(import.meta.url)), env: process.env });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(run.status, 0, run.stderr.slice(-600));
  assert.deepEqual(JSON.parse(run.stdout), [1, 1800]);
});

test("a history is the checkout's files, newest first, with one row for each file, and the possible ones after them", () => {
  const at = Date.parse("2026-12-15T10:00:00.000Z");
  const history = editHistory(new Map([
    [path.join(worktree, "src", "a.js"), { first: at, last: at + 1000, edits: 2 }],
    ["src/a.js", { first: at - 1000, last: at, edits: 1 }],
    [path.join(worktree, "b.js"), { first: at, last: at + 5000, edits: 1 }],
    [path.join(os.tmpdir(), "elsewhere", "c.js"), { first: at, last: at, edits: 1 }],
  ]), { root: worktree, cwd: worktree, possible: new Map([["src/a.js", { first: at, last: at + 9000, edits: 4 }], ["maybe.js", { first: at, last: at + 9000, edits: 1 }]]) });
  assert.deepEqual(history, { fileCount: 2, possibleCount: 1, files: [
    { path: "b.js", edits: 1, firstAt: "2026-12-15T10:00:00.000Z", lastAt: "2026-12-15T10:00:05.000Z" },
    { path: "src/a.js", edits: 3, firstAt: "2026-12-15T09:59:59.000Z", lastAt: "2026-12-15T10:00:01.000Z" },
    { path: "maybe.js", edits: 1, firstAt: "2026-12-15T10:00:00.000Z", lastAt: "2026-12-15T10:00:09.000Z", possible: true },
  ] });
});

test("a history is sent when it changes, for running and recently stopped sessions, and once across restarts", async () => {
  resetSessionEditsCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const row = (id, state, extra = {}) => {
    const transcriptPath = path.join(dir, `${id}.jsonl`);
    if (!fs.existsSync(transcriptPath)) fs.writeFileSync(transcriptPath, `${claudeLine("Edit", { file_path: path.join(worktree, `${id}.js`) }, { at: "2026-12-15T10:00:00.000Z" })}\n`);
    return { provider: "claude", placement: "local", placementId: "p", nativeId: id, cwd: worktree, state, lastActiveAt: "2026-12-15T10:00:00.000Z", nativeRef: { transcriptPath }, ...extra };
  };
  const observations = [row("live", "active"), row("stopped", "offline"), row("old", "offline", { lastActiveAt: "2026-10-01T10:00:00.000Z" })];
  const sent = [];
  const client = { publishSessionEdits: async (sessions) => { sent.push(...sessions); } };
  const file = () => path.join(dir, "sent.json");
  const now = () => Date.parse("2026-12-15T11:00:00.000Z");
  const pass = (ledger, with_ = client) => publishEditHistories({ client: with_, observations, ledger, checkout: async () => ({ worktree }), now });
  const ledger = createEditHistoryLedger({ scope: () => "me", file });
  await pass(ledger);
  assert.deepEqual(sent.map((item) => [item.nativeId, item.files[0].path]), [["live", "live.js"], ["stopped", "stopped.js"]]);
  await pass(ledger);
  await pass(createEditHistoryLedger({ scope: () => "me", file }));
  assert.equal(sent.length, 2, "nothing changed, so nothing is sent again");
  fs.appendFileSync(path.join(dir, "live.jsonl"), `${claudeLine("Edit", { file_path: path.join(worktree, "more.js") })}\n`);
  await pass(ledger);
  assert.deepEqual(sent.slice(2).map((item) => [item.nativeId, item.fileCount]), [["live", 2]]);
  await pass(createEditHistoryLedger({ scope: () => "someone else", file }));
  assert.equal(sent.length, 5, "another account is sent its own");
  // A Relay server that does not know the route is left alone for a while.
  let asked = 0;
  const older = createEditHistoryLedger({ scope: () => "older", file });
  const missing = { publishSessionEdits: async () => { asked += 1; throw Object.assign(new Error("not found"), { status: 404 }); } };
  await pass(older, missing);
  await pass(older, missing);
  assert.equal(asked, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

// Dropping the transcript used longest ago read all 620 again on every pass
// once they outgrew the 600 kept (2026-12-31).
test("more transcripts than are kept cost only about the ones that do not fit, and running sessions stay", () => {
  let clock = 0;
  const cache = createScanCache({ maxScans: 600, maxPaths: 5000, unusedAfterMs: 60_000, now: () => clock });
  const scan = (live = false, paths = 1) => ({ files: new Map(Array.from({ length: paths }, (_, index) => [String(index), {}])), recent: [], changes: [], live });
  const pass = (count, from = 0) => {
    let reads = 0;
    clock += 5000;
    for (let index = from; index < from + count; index += 1) {
      if (cache.get(`t${index}`)) continue;
      reads += 1;
      cache.set(`t${index}`, scan(index % 100 === 0));
    }
    return reads;
  };
  pass(620);
  for (let round = 0; round < 10; round += 1) {
    const reads = pass(620);
    assert.ok(reads >= 20 && reads <= 45, `${reads} read again`);
  }
  for (let index = 0; index < 620; index += 100) assert.ok(cache.get(`t${index}`), `running session ${index} is kept`);
  // Transcripts no pass asks for any more make room for the ones it does.
  clock += 60_000;
  pass(500, 1000);
  assert.equal(pass(500, 1000), 0);
  // The paths are bounded too, however few the transcripts.
  cache.clear();
  for (let index = 0; index < 10; index += 1) cache.set(`big${index}`, scan(false, 1000));
  assert.equal(Array.from({ length: 10 }, (_, index) => cache.get(`big${index}`)).filter(Boolean).length, 5);
});
