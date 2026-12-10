import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const View = require("../overlay/session-boards-view.cjs");

const now = Date.parse("2026-12-10T12:00:00Z");
const board = {
  boardId: "sbrd_sq",
  name: "Squench Studios",
  people: [{ name: "Shane Acton", you: true, state: "active", relayUserId: "u1" }, { name: "Sven Wellmann", state: "active", relayUserId: "u2" }],
};
const change = (over) => ({
  changeId: "chg_1",
  status: "open",
  yes: 1,
  people: 2,
  needed: 2,
  proposedAt: "2026-12-10T11:50:00Z",
  description: { from: "", to: "Game work." },
  ...over,
});
const ctx = { now, pending: new Set(), errors: {} };

test("your own proposal offers Comment and Withdraw it, never Agree or Disagree", () => {
  const html = View.proposalHtml(board, change({ yours: true, proposedBy: "Shane Acton", yourVote: "yes", votes: [{ name: "Shane Acton", you: true, vote: "yes" }] }), ctx);
  assert.match(html, /data-sx-proposal-mode="reply"[^>]*>Comment</);
  assert.match(html, /data-sx-withdraw="chg_1"/);
  assert.doesNotMatch(html, />Disagree</);
  assert.doesNotMatch(html, /data-sx-vote-yes/);
});

test("someone else's proposal offers Agree, Disagree and Comment", () => {
  const html = View.proposalHtml(board, change({ proposedBy: "Sven Wellmann", votes: [{ name: "Sven Wellmann", vote: "yes" }] }), ctx);
  assert.match(html, /data-sx-vote-yes="chg_1"/);
  assert.match(html, /data-sx-proposal-mode="no"/);
  assert.match(html, />Comment</);
  assert.doesNotMatch(html, /data-sx-withdraw/);
  assert.doesNotMatch(html, /Reply to/);
});

test("comments show under the votes with who and when", () => {
  const html = View.proposalHtml(board, change({ proposedBy: "Sven Wellmann", votes: [], replies: [{ name: "Sven Wellmann", text: "Mobile moved out.", at: "2026-12-10T11:55:00Z" }] }), ctx);
  assert.ok(html.indexOf("ag-votes") < html.indexOf("Mobile moved out."), "the comment comes after the votes");
  assert.match(html, /Sven<\/span>/);
  assert.match(html, /5m/);
});

test("a removed source shows struck through with a red minus beside the added ones", () => {
  const html = View.changeDiffHtml({ addSources: [{ key: "repo:github.com/o/web", kind: "repo", name: "o/web" }], removeSources: [{ key: "repo:github.com/o/old", kind: "repo", name: "o/old" }] });
  assert.match(html, /ag-green">\+<\/span>.*o\/web/);
  assert.match(html, /ag-red">−<\/span><span class="ag-chip" style="text-decoration:line-through;opacity:.7">.*o\/old/);
});

// Shane, 2026-12-10: the proposer sees the change is pending; every card shows
// the change itself, with the sources that stay; a board's own repository is
// never named after the board.
test("your own proposal says it is waiting for the others' approval", () => {
  const html = View.proposalHtml({ ...board, key: "repo:github.com/squenchstudios/studio", kind: "repo" },
    change({ yours: true, proposedBy: "Shane Acton", yourVote: "yes", votes: [{ name: "Shane Acton", you: true, vote: "yes" }] }), ctx);
  assert.match(html, /Your change to Squench Studios is waiting for Sven/);
  assert.match(html, /Pending approval/);
  assert.match(html, /Nothing has changed yet\./);
});

test("someone else's proposal asks for your vote", () => {
  const html = View.proposalHtml(board, change({ proposedBy: "Sven Wellmann", votes: [{ name: "Sven Wellmann", vote: "yes" }] }), ctx);
  assert.match(html, /Sven proposes a change to Squench Studios/);
  assert.match(html, /Needs your vote/);
});

test("the change shows in full: sources that stay, + added, − removed, and the description − old + new", () => {
  const html = View.changeDiffHtml(
    { addSources: [{ key: "org:github.com/squenchstudios", kind: "org", name: "squenchstudios" }], removeSources: [{ key: "repo:github.com/o/old", kind: "repo", name: "o/old" }], description: { from: "Old words.", to: "New words." } },
    [{ key: "repo:github.com/squenchstudios/studio", kind: "repo", name: "Squench Studios" }, { key: "repo:github.com/o/old", kind: "repo", name: "o/old" }],
  );
  assert.match(html, /title="Stays on the board"><span class="ag-diff-mark"><\/span>.*squenchstudios\/studio/);
  assert.doesNotMatch(html, /Squench Studios/, "the repository is named from its key, not the board");
  assert.match(html, /title="Added to the board"><span class="ag-green">\+<\/span>/);
  assert.equal((html.match(/o\/old/g) || []).length, 1, "a removed source shows once, struck through");
  assert.match(html, /ag-red">−<\/span><s class="ag-red ag-struck">Old words\.<\/s>/);
  assert.match(html, /ag-green">\+<\/span><span class="ag-green">New words\.<\/span>/);
});
