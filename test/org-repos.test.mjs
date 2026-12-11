// Every repository of a GitHub organisation board, from the person's own `gh`
// (overlay/org-repos.cjs, Shane 2026-12-11).
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { createOrgRepoSync, githubOrgsOf } = require("../overlay/org-repos.cjs");

const overview = { boards: [
  { boardId: "brd_sq", sources: [{ key: "org:github.com/SquenchStudios", kind: "org" }] },
  { boardId: "brd_gl", sources: [{ key: "org:gitlab.com/group", kind: "org" }] },
  { boardId: "brd_off", inactive: "off", sources: [{ key: "org:github.com/other", kind: "org" }] },
  { boardId: "brd_repo", sources: [{ key: "repo:github.com/squenchstudios/dustup", kind: "repo" }] },
] };

test("only live GitHub organisation boards are asked about", () => {
  assert.deepEqual(githubOrgsOf(overview), [{ boardId: "brd_sq", org: "github.com/squenchstudios", owner: "SquenchStudios" }]);
});

test("lists the organisation with gh, sends the names, then waits six hours; a failure retries after an hour", async () => {
  let clock = 0;
  const runs = [];
  const sent = [];
  let fail = false;
  const sync = createOrgRepoSync({
    now: () => clock,
    findCommand: () => "/usr/bin/gh",
    execFile: (file, args, options, done) => {
      runs.push([file, ...args]);
      if (fail) return done(new Error("gh: not logged in"));
      done(null, JSON.stringify([{ name: "DustUp" }, { name: "Rockfall" }]));
    },
    send: async (boardId, payload) => { sent.push([boardId, payload]); },
  });
  await sync.afterOverview(overview);
  assert.deepEqual(runs, [["/usr/bin/gh", "repo", "list", "SquenchStudios", "--limit", "1000", "--no-archived", "--json", "name"]]);
  assert.deepEqual(sent, [["brd_sq", { org: "github.com/squenchstudios", repos: ["DustUp", "Rockfall"] }]]);
  clock += 5 * 3600_000;
  await sync.afterOverview(overview);
  assert.equal(runs.length, 1, "not again within six hours");
  clock += 3600_000;
  fail = true;
  await sync.afterOverview(overview);
  assert.equal(runs.length, 2);
  assert.equal(sent.length, 1, "nothing sent when gh fails");
  clock += 30 * 60_000;
  await sync.afterOverview(overview);
  assert.equal(runs.length, 2, "a failure waits an hour");
  clock += 31 * 60_000;
  fail = false;
  await sync.afterOverview(overview);
  assert.equal(sent.length, 2);
});

test("without gh nothing runs", async () => {
  const sync = createOrgRepoSync({ findCommand: () => null, execFile: () => assert.fail("ran"), send: async () => assert.fail("sent") });
  await sync.afterOverview(overview);
});
