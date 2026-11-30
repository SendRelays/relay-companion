// A session's claim on its board is the files it changed itself that are
// still uncommitted. These pin reading those edits from Claude Code and Codex
// transcripts, matching them against the checkout's git status (an untracked
// folder covers the files written in it), reading a growing transcript only
// from where the last read stopped, and the heartbeat re-checking a stopped
// session against the checkout without reading its transcript afresh.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  claudeEditedPaths,
  codexEditedPaths,
  ownUncommittedEdits,
  resetSessionEditsCache,
  sessionOwnEdits,
  transcriptEditedPaths,
} from "../src/session-edits.js";
import { withCheckouts } from "../src/session-controller.js";

const worktree = path.resolve(os.tmpdir(), "relay-edits-repo");

function claudeLine(name, input) {
  return JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
}

test("Claude Code's edit tools are read; reads, searches and shell commands are not", () => {
  const paths = new Set();
  claudeEditedPaths(claudeLine("Edit", { file_path: path.join(worktree, "src", "a.js") }), paths);
  claudeEditedPaths(claudeLine("Write", { file_path: path.join(worktree, "new", "b.js") }), paths);
  claudeEditedPaths(claudeLine("NotebookEdit", { notebook_path: path.join(worktree, "n.ipynb") }), paths);
  claudeEditedPaths(claudeLine("Read", { file_path: path.join(worktree, "src", "read-only.js") }), paths);
  claudeEditedPaths(claudeLine("Bash", { command: "sed -i s/a/b/ src/c.js" }), paths);
  claudeEditedPaths(JSON.stringify({ type: "user", message: { content: "please Edit file_path src/d.js" } }), paths);
  assert.deepEqual([...paths].sort(), [path.join(worktree, "n.ipynb"), path.join(worktree, "new", "b.js"), path.join(worktree, "src", "a.js")].sort());
});

test("Codex apply_patch headers are read from the model's calls, not from text that quotes a patch", () => {
  const patch = "*** Begin Patch\n*** Update File: src/a.rs\n@@\n-x\n+y\n*** Add File: src/new.rs\n+fn main() {}\n*** Update File: src/old.rs\n*** Move to: src/moved.rs\n*** End Patch";
  const paths = new Set();
  codexEditedPaths(JSON.stringify({ type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", input: patch } }), paths);
  codexEditedPaths(JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["apply_patch", "*** Begin Patch\n*** Delete File: src/gone.rs\n*** End Patch"] }) } }), paths);
  codexEditedPaths(JSON.stringify({ type: "response_item", payload: { type: "message", content: [{ type: "output_text", text: "*** Update File: src/quoted.rs" }] } }), paths);
  assert.deepEqual([...paths].sort(), ["src/a.rs", "src/gone.rs", "src/moved.rs", "src/new.rs", "src/old.rs"]);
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
  assert.deepEqual([...(await transcriptEditedPaths("claude", file))], ["C:/r/a.js"]);
  fs.writeFileSync(file, `${claudeLine("Edit", { file_path: "C:/r/a.js" })}\n${claudeLine("Edit", { file_path: "C:/r/b.js" })}\n`);
  assert.deepEqual([...(await transcriptEditedPaths("claude", file))].sort(), ["C:/r/a.js", "C:/r/b.js"]);
  assert.equal(await transcriptEditedPaths("claude", path.join(dir, "missing.jsonl")), null, "unreadable is not none");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the heartbeat sends a live session's own edits and re-checks a stopped one only from what was read while it ran", async () => {
  resetSessionEditsCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-edits-"));
  const live = path.join(dir, "live.jsonl");
  const stopped = path.join(dir, "stopped.jsonl");
  const neverRead = path.join(dir, "never.jsonl");
  fs.writeFileSync(live, `${claudeLine("Edit", { file_path: path.join(worktree, "src", "a.js") })}\n`);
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
  ], { checkout });
  assert.deepEqual(rows[0].editedFiles, ["src/a.js"]);
  assert.deepEqual(rows[1].editedFiles, ["src/b.js"]);
  assert.equal(rows[1].dirtyFiles, undefined, "a stopped session carries no checkout reading");
  assert.equal("editedFiles" in rows[2], false, "a transcript never read while it ran is not read for a stopped session");
  assert.equal("dirtySet" in rows[0], false, "the full dirty set never leaves the computer");
  fs.rmSync(dir, { recursive: true, force: true });
});
