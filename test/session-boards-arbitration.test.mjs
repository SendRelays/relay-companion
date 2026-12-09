import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const View = require("../overlay/session-boards-view.cjs");

const api = { key: "repo:github.com/o/api", kind: "repo", name: "o/api" };
const web = { key: "repo:github.com/o/web", kind: "repo", name: "o/web" };
const folder = { key: "folder:mono", kind: "folder", name: "mono" };

function invite(arbitration) {
  return {
    boardId: "sbrd_shared",
    name: "API",
    sources: [api],
    people: [{ name: "Shane", state: "active" }, { name: "You", you: true, state: "invited" }],
    invitedBy: "Shane",
    mergesWith: [],
    arbitration,
  };
}

const ticked = (html, attr) => new RegExp(`aria-checked="true"[^>]*${attr}`).test(html);

test("a joiner choosing what syncs sees their boards, the shared one's repositories, and who confirms", () => {
  const ctx = { chooseDrafts: new Map(), pending: new Set(), errors: {} };
  const choosing = invite({
    status: "drafting",
    picks: [],
    sharedSources: [api],
    candidates: [
      { boardId: "sbrd_mono", name: "mono", kind: "repo", sources: [api, web, folder], overlaps: true, posts: 12 },
      { boardId: "sbrd_other", name: "Notes", kind: "mandate", mandate: "Reading notes", sources: [], overlaps: false },
    ],
  });
  const html = View.chooseWhatSyncsHtml(choosing, ctx);
  assert.match(html, /Choose what syncs/);
  assert.ok(ticked(html, 'data-sx-choose-board="sbrd_mono" data-sx-choose-pick'), "the board sharing a repository starts picked");
  assert.ok(!ticked(html, 'data-sx-choose-board="sbrd_other" data-sx-choose-pick'));
  assert.ok(ticked(html, 'data-sx-choose-source="repo:github.com/o/api"'), "only the shared repository starts picked");
  assert.ok(!ticked(html, 'data-sx-choose-source="repo:github.com/o/web"'));
  assert.match(html, /Split: mono keeps its 12 posts, since Relay can’t tell which were about API\./);
  assert.match(html, /Shane will see/);
  assert.match(html, /Propose to Shane/);
  assert.match(html, /“Reading notes” Stays private\./);
  const plan = View.choosePlan(choosing, View.chooseDraftFor(choosing, ctx).draft);
  assert.deepEqual(plan.picks, [{ boardId: "sbrd_mono", sources: [api.key] }]);
  assert.equal(plan.history, "fresh", "a split board keeps its posts");
});

test("a proposal sent back shows why; a proposal waiting shows what was committed", () => {
  const sentBack = View.chooseWhatSyncsHtml(invite({ status: "drafting", reason: "Only the API", answeredBy: "Shane", candidates: [] }), { chooseDrafts: new Map() });
  assert.match(sentBack, /Shane sent it back/);
  assert.match(sentBack, /Only the API/);
  assert.match(sentBack, /Propose again/);
  const waiting = View.chooseWhatSyncsHtml(invite({
    status: "proposed",
    picks: [{ boardId: "sbrd_mono", name: "mono", sources: [api], keeps: [web, folder] }],
    candidates: [{ boardId: "sbrd_mono", name: "mono", kind: "repo", sources: [api, web, folder], overlaps: true }],
  }), { chooseDrafts: new Map() });
  assert.match(waiting, /Sent to Shane/);
  assert.match(waiting, /Nothing syncs until then\./);
  assert.match(waiting, /Stays private/);
  assert.match(waiting, /disabled/, "what was proposed is shown, not edited");
});

test("the people on the board see exactly what the joiner syncs and what stays private, and answer it", () => {
  const board = {
    boardId: "sbrd_shared",
    name: "API",
    arbitrations: [{ userId: "usr_mia", name: "Mia Lane", status: "proposed", history: "merge", note: "Just the API", notBrought: ["Ideas"],
      picks: [{ boardId: "sbrd_mono", name: "mono", sources: [api], keeps: [web, folder] }] }],
  };
  const html = View.reviewHtml(board, { pending: new Set(), errors: {} });
  assert.match(html, /Mia wants to join and sync this/);
  assert.match(html, /<span class="ag-review-what">Syncs<\/span>.*api/s);
  assert.match(html, /<span class="ag-review-what">Stays private<\/span>.*web/s);
  assert.match(html, /<span class="ag-review-what">Not brought<\/span><span class="ag-soft">Ideas<\/span>/);
  assert.match(html, /Mia’s note: “Just the API”/);
  assert.match(html, /data-sx-review-confirm="usr_mia"/);
  assert.match(html, /data-sx-review-back="usr_mia"/);
  const rejecting = View.reviewHtml(board, { review: { userId: "usr_mia", text: "" }, pending: new Set(), errors: {} });
  assert.match(rejecting, /data-sx-field="review\.text"/);
  assert.match(rejecting, /data-sx-review-send="usr_mia"[^>]*disabled/, "sending back needs a reason");
  assert.equal(View.reviewHtml({ boardId: "b", arbitrations: [{ userId: "u", name: "Lee", status: "drafting" }] }, {}), "", "nothing to answer while they choose");
});
