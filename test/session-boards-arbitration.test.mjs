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

test("a joiner choosing what syncs sees their boards, the shared one's repositories, and who confirms", () => {
  const ctx = { mappingDrafts: new Map(), pending: new Set(), errors: {} };
  const html = View.invitesHtml([invite({
    status: "drafting",
    picks: [],
    candidates: [
      { boardId: "sbrd_mono", name: "mono", kind: "repo", sources: [api, web, folder], overlaps: true },
      { boardId: "sbrd_other", name: "Notes", kind: "mandate", mandate: "Reading notes", sources: [], overlaps: false },
    ],
  })], ctx);
  assert.match(html, /Choose what syncs/);
  assert.match(html, /data-sx-map-pick="sbrd_mono"[^>]*checked/, "the board sharing a repository starts picked");
  assert.doesNotMatch(html, /data-sx-map-pick="sbrd_other"[^>]*checked/);
  assert.match(html, /data-sx-map-source="repo:github.com\/o\/api"[^>]*checked/, "only the shared repository starts picked");
  assert.doesNotMatch(html, /data-sx-map-source="repo:github.com\/o\/web"[^>]*checked/);
  assert.match(html, /Shane will see exactly what you pick/);
  assert.match(html, /Propose to Shane/);
  assert.deepEqual([...ctx.mappingDrafts.get("sbrd_shared").picks.get("sbrd_mono")], [api.key]);
});

test("a proposal sent back shows why; a proposal waiting shows what was committed", () => {
  const sentBack = View.invitesHtml([invite({ status: "drafting", reason: "Only the API", answeredBy: "Shane", candidates: [] })], { mappingDrafts: new Map() });
  assert.match(sentBack, /Shane sent it back/);
  assert.match(sentBack, /Only the API/);
  const waiting = View.invitesHtml([invite({
    status: "proposed",
    picks: [{ boardId: "sbrd_mono", name: "mono", sources: [api], keeps: [web, folder] }],
    candidates: [],
  })], { mappingDrafts: new Map() });
  assert.match(waiting, /Waiting for Shane to confirm/);
  assert.match(waiting, /Stays private/);
  assert.match(waiting, /data-sx-map-change/);
});

test("the people on the board see exactly what the joiner syncs and what stays private, and answer it", () => {
  const board = {
    boardId: "sbrd_shared",
    arbitrations: [{ userId: "usr_mia", name: "Mia", status: "proposed", history: "merge", note: "Just the API", picks: [{ boardId: "sbrd_mono", name: "mono", sources: [api], keeps: [web, folder] }] }],
  };
  const html = View.arbitrationReviewHtml(board, { pending: new Set(), errors: {} });
  assert.match(html, /Mia wants to join and sync this/);
  assert.match(html, /<span class="sx-label">Syncs<\/span>.*o\/api/s);
  assert.match(html, /<span class="sx-label">Stays private<\/span>.*o\/web/s);
  assert.match(html, /Their note: Just the API/);
  assert.match(html, /data-sx-review-confirm="usr_mia"/);
  const rejecting = View.arbitrationReviewHtml(board, { rejecting: "usr_mia", pending: new Set(), errors: {} });
  assert.match(rejecting, /data-sx-review-reason="usr_mia"/);
  const choosing = View.arbitrationReviewHtml({ boardId: "b", arbitrations: [{ userId: "u", name: "Lee", status: "drafting" }] }, {});
  assert.match(choosing, /Lee accepted and is choosing what syncs/);
});
