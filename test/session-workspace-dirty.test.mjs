// A board row's uncommitted files are its checkout's, read at a moment in
// time and trimmed to a list. These pin the count that survives the trim, the
// heartbeat attaching a fresh reading to live sessions only, and the pill's
// wording ("19 uncommitted in the checkout · checked 7m ago", "50 of 212").
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { summarizePorcelainZ, parsePorcelainZ } from "../src/session-workspace.js";
import { withCheckouts } from "../src/session-controller.js";

const require = createRequire(import.meta.url);

function porcelain(count) {
  const entries = [];
  for (let index = 0; index < count; index += 1) entries.push(` M src/file-${index}.rs`);
  return `${entries.join("\0")}\0`;
}

test("the total counts every path, past the trimmed list", () => {
  const reading = summarizePorcelainZ(porcelain(212));
  assert.equal(reading.files.length, 200);
  assert.equal(reading.count, 212);
  assert.equal(parsePorcelainZ(porcelain(212)).length, 200);
});

test("a rename counts once and skips its original path", () => {
  const reading = summarizePorcelainZ("R  new.js\0old.js\0?? added.txt\0");
  assert.deepEqual(reading.files, ["new.js", "added.txt"]);
  assert.equal(reading.count, 2);
});

test("the heartbeat attaches the first 50 paths, the total and the time to live sessions only", async () => {
  const checkedAt = "2026-11-30T20:00:00.000Z";
  const checkout = async () => ({
    repo: "github.com/o/r",
    branch: "main",
    worktree: "C:/src/r",
    dirtyFiles: Array.from({ length: 200 }, (_, index) => `f${index}`),
    dirtyCount: 212,
    dirtyCheckedAt: checkedAt,
  });
  const [live, gone] = await withCheckouts(
    [
      { cwd: "C:/src/r", state: "active" },
      { cwd: "C:/src/r", state: "offline" },
    ],
    { checkout },
  );
  assert.equal(live.dirtyFiles.length, 50);
  assert.equal(live.dirtyCount, 212);
  assert.equal(live.dirtyCheckedAt, checkedAt);
  assert.equal(gone.dirtyFiles, undefined);
});

// A session seen only while it looked stopped still needs its repository, or
// its board cannot be found (a scheduled-task run on 2026-12-02 landed on
// "not on a board" this way). Quiet folders are asked only which repository
// they are: no git status, no dirty files.
test("every session folder sends its repository; only live ones send the checkout reading", async () => {
  const fullReads = [];
  const identityReads = [];
  const rows = await withCheckouts(
    [
      { cwd: "C:/src/live", state: "active", lastActiveAt: "2026-12-02T10:00:00Z" },
      { cwd: "C:/src/live", state: "offline", lastActiveAt: "2026-12-02T09:00:00Z" },
      { cwd: "C:/src/game", state: "offline", lastActiveAt: "2026-12-02T03:51:00Z" },
      { cwd: "C:/scratch", state: "offline", lastActiveAt: "2026-12-01T03:51:00Z" },
    ],
    {
      checkout: async (folder) => {
        fullReads.push(folder);
        return { repo: "github.com/o/live", branch: "main", worktree: folder, dirtyFiles: ["a"], dirtyCount: 1, dirtyCheckedAt: "2026-12-02T10:00:00Z" };
      },
      identify: async (folder) => {
        identityReads.push(folder);
        return folder === "C:/src/game" ? { repo: "github.com/o/game", branch: "master", worktree: folder } : { folder: "scratch" };
      },
      ownEdits: async () => undefined,
    },
  );
  assert.deepEqual(fullReads, ["C:/src/live"]);
  assert.deepEqual(identityReads.sort(), ["C:/scratch", "C:/src/game"]);
  assert.equal(rows[0].repo, "github.com/o/live");
  assert.equal(rows[1].repo, "github.com/o/live", "a stopped session in a live checkout takes that checkout's repository");
  assert.equal(rows[1].dirtyFiles, undefined);
  assert.deepEqual(rows[2], { cwd: "C:/src/game", state: "offline", lastActiveAt: "2026-12-02T03:51:00Z", repo: "github.com/o/game" });
  assert.equal("repo" in rows[3], false, "a folder outside any repository sends none");
});

test("a failed git status sends no dirty fields rather than an empty list", async () => {
  const [row] = await withCheckouts([{ cwd: "C:/src/r", state: "idle" }], {
    checkout: async () => ({ repo: "github.com/o/r", worktree: "C:/src/r" }),
  });
  assert.equal(row.worktree, "C:/src/r");
  assert.equal("dirtyFiles" in row, false);
});

test("the pill says the files are the checkout's, how old the reading is, and how many were trimmed", () => {
  const view = require("../overlay/session-boards-view.cjs");
  const now = Date.parse("2026-11-30T22:00:00.000Z");
  const session = {
    memberId: "sbm_1",
    label: "Shop economy",
    provider: "claude",
    placement: "local",
    state: "idle",
    sharesCheckout: true,
    overviewLine: "",
    lastActivityAt: "2026-11-30T21:00:00.000Z",
    intents: [],
    dirtyFiles: Array.from({ length: 50 }, (_, index) => `f${index}`),
    dirtyCount: 212,
    dirtyCheckedAt: "2026-11-30T15:00:00.000Z",
  };
  const detail = (row) => view.sessionDetailHtml({ board: { name: "Game" }, sessions: [row], posts: [] }, row.memberId, { now });
  const html = detail(session);
  assert.match(html, /212 uncommitted in the shared checkout · checked 7h ago/);
  assert.match(html, /sx-stale-text/);
  assert.match(html, /Uncommitted in the shared checkout \(50 of 212\)/);
  assert.match(html, /\+162 more/);

  const fresh = detail({ ...session, sharesCheckout: false, dirtyFiles: ["a.rs"], dirtyCount: 1, dirtyCheckedAt: "2026-11-30T21:59:00.000Z" });
  assert.match(fresh, /1 uncommitted in the checkout · checked 1m ago/);
  assert.doesNotMatch(fresh, /sx-stale-text/);
  assert.match(fresh, /Uncommitted in the checkout \(1\)/);
});
