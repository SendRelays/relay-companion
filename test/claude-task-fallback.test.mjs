import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { prepareClaudeDraft, findClaudeDraftSession } from "../src/claude-task-fallback.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-claude-draft-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
test("draft carries workspace and a bounded handshake, creates no transcript, binds only exact user input", (t) => {
  const root = fixture(t), cwd = path.join(root, "space & unicode é");
  fs.mkdirSync(cwd);
  let persisted;
  const draft = prepareClaudeDraft({ cwd, title: "Test\n" + "x".repeat(20000), persist: (s) => { persisted = s; } });
  assert.equal(persisted, draft);
  const url = new URL(draft.url);
  assert.equal(url.searchParams.get("folder"), cwd);
  assert.equal(url.searchParams.get("q"), draft.draftPrompt);
  assert.ok(draft.url.length < 2000);
  assert.equal(fs.readdirSync(cwd).length, 0);
  assert.equal(findClaudeDraftSession(draft, { home: root }), null);
  const dir = path.join(root, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const id = randomUUID(), file = path.join(dir, `${id}.jsonl`);
  const row = { type: "user", sessionId: id, cwd, message: { content: draft.draftPrompt } };
  for (const patch of [{ type: "assistant" }, { isSidechain: true }, { sessionId: "wrong" }, { message: { content: [{ type: "tool_result", content: draft.draftPrompt }] } }]) {
    fs.writeFileSync(file, JSON.stringify({ ...row, ...patch }) + "\n");
    assert.equal(findClaudeDraftSession(draft, { home: root }), null);
  }
  fs.writeFileSync(file, JSON.stringify(row) + "\n");
  assert.equal(findClaudeDraftSession(draft, { home: root }).nativeId, id);
  const other = randomUUID();
  fs.writeFileSync(path.join(dir, `${other}.jsonl`), JSON.stringify({ ...row, sessionId: other }) + "\n");
  assert.throws(() => findClaudeDraftSession(draft, { home: root }), /more than one/);
});
test("a draft Claude opened without the chosen folder is still found, and says where it opened", (t) => {
  const root = fixture(t), cwd = path.join(root, "relay"), elsewhere = path.join(root, "home");
  fs.mkdirSync(cwd);
  const draft = prepareClaudeDraft({ cwd, title: "T", persist: () => {} });
  const dir = path.join(root, "projects", elsewhere.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const id = randomUUID();
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ type: "user", sessionId: id, cwd: elsewhere, message: { content: draft.draftPrompt } }) + "\n");
  const bound = findClaudeDraftSession(draft, { home: root });
  assert.equal(bound.nativeId, id);
  assert.equal(bound.cwd, cwd, "the chosen folder is kept for the Task");
  assert.equal(bound.openedCwd, elsewhere);
  const old = new Date(Date.parse(draft.draftCreatedAt) - 60000);
  fs.utimesSync(dir, old, old);
  assert.equal(findClaudeDraftSession(draft, { home: root }), null, "folders untouched since the draft are not read");
});
