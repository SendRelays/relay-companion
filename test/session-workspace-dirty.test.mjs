// A board row's uncommitted files are its checkout's, read at a moment in
// time and trimmed to a list. These pin the count that survives the trim, the
// heartbeat attaching a fresh reading to live sessions only, and the pill's
// wording ("19 uncommitted in the checkout · checked 7m ago", "50 of 212").
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { folderGone, summarizePorcelainZ, parsePorcelainZ } from "../src/session-workspace.js";
import { withCheckouts as attachCheckouts } from "../src/session-controller.js";

const require = createRequire(import.meta.url);
// The folders here are made up; only the tests about deleted ones say so.
const withCheckouts = (rows, options) => attachCheckouts(rows, { isGone: async () => false, ...options });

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

test("deleted folders end their sessions' claims and leave the places to real checkouts, most recent first", async () => {
  const reads = [];
  const at = (minutes) => new Date(Date.parse("2026-12-31T00:00:00Z") - minutes * 60_000).toISOString();
  const deleted = Array.from({ length: 60 }, (_, index) => ({ provider: "codex", cwd: `C:/work/deleted-${index}`, state: "idle", lastActiveAt: at(index) }));
  const old = Array.from({ length: 45 }, (_, index) => ({ provider: "codex", cwd: `C:/src/old-${index}`, state: "idle", lastActiveAt: at(1000 + index) }));
  const stopped = { provider: "codex", cwd: "C:/work/deleted-0", state: "offline", lastActiveAt: at(5) };
  const recent = { provider: "claude", cwd: "C:/src/app", state: "idle", lastActiveAt: at(100) };
  const rows = await withCheckouts([...deleted, ...old, stopped, recent], {
    isGone: async (folder) => folder.startsWith("C:/work/"),
    checkout: async (folder) => {
      reads.push(folder);
      return { repo: "github.com/o/app", worktree: folder, dirtyFiles: ["a.js"], dirtyCount: 1, dirtyCheckedAt: at(0) };
    },
    identify: async (folder) => (folder === "C:/work/deleted-0" ? { repo: "github.com/o/app" } : {}),
    ownEdits: async () => ({ editedFiles: ["a.js"], possibleFiles: [] }),
    settleEdits: async () => {},
  });
  assert.equal(reads.length, 40);
  assert.equal(reads[0], "C:/src/app", "the most recently active folder is read first, though its app is listed last");
  assert.equal(reads.some((folder) => folder.startsWith("C:/work/")), false);
  assert.deepEqual(rows.at(-1).editedFiles, ["a.js"]);
  for (const row of [...rows.slice(0, 60), rows.at(-2)]) assert.deepEqual([row.editedFiles, row.possibleFiles], [[], []], row.cwd);
  assert.equal("editedFiles" in rows[104], false, "a folder past the limit is unknown, not empty");
});

test("a folder on a drive that is away keeps its session's claim and takes no place", async () => {
  const reads = [];
  const away = Array.from({ length: 45 }, (_, index) => ({ cwd: `E:/work/${index}`, state: "idle", lastActiveAt: "2026-12-31T00:00:00Z" }));
  const rows = await withCheckouts([...away, { cwd: "C:/src/app", state: "idle", lastActiveAt: "2026-12-30T00:00:00Z" }], {
    isGone: async (folder) => (folder.startsWith("E:") ? undefined : false),
    checkout: async (folder) => { reads.push(folder); return { worktree: folder, dirtyFiles: [], dirtyCount: 0, dirtyCheckedAt: "2026-12-31T00:00:00Z" }; },
    identify: async () => ({}),
    ownEdits: async () => ({ editedFiles: [], possibleFiles: [] }),
    settleEdits: async () => {},
  });
  assert.deepEqual(reads, ["C:/src/app"]);
  assert.equal(rows.slice(0, 45).some((row) => "editedFiles" in row), false, "unknown, not empty");
});

test("only a folder that is not there counts as deleted", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-gone-"));
  assert.equal(await folderGone(dir), false);
  fs.rmSync(dir, { recursive: true });
  assert.equal(await folderGone(dir), false, "one answer is kept for a minute");
  assert.equal(await folderGone(dir, { now: Date.now() + 61_000 }), true);
});

test("a folder on a drive that is not connected, or named for another system, is not called deleted", async () => {
  if (process.platform === "win32") {
    const letter = [..."QRUVWXYZ"].find((name) => !fs.existsSync(`${name}:\\`));
    assert.equal(await folderGone(`${letter}:\\src\\app`), undefined);
    assert.equal(await folderGone("/home/relay-nobody/app"), undefined, "a WSL folder, as Windows sees it");
  } else {
    assert.equal(await folderGone("/Volumes/relay-not-connected/app"), undefined);
    assert.equal(await folderGone("C:\\src\\app"), undefined);
  }
});

test("a failed git status sends no dirty fields rather than an empty list", async () => {
  const [row] = await withCheckouts([{ cwd: "C:/src/r", state: "idle" }], {
    checkout: async () => ({ repo: "github.com/o/r", worktree: "C:/src/r" }),
  });
  assert.equal(row.worktree, "C:/src/r");
  assert.equal("dirtyFiles" in row, false);
});

test("the pill shows the checkout's uncommitted files, and the reading keeps its checkout and age", () => {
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
  // The board's session page says it the way the design does; the helper keeps the checkout's wording and the reading's age.
  const page = view.sessionPageHtml(session, { boardId: "b", name: "Game", people: [] }, null, { now });
  assert.match(page, /<p class="ag-mono-meta">You · 212 files changed, not committed<\/p>/);
  assert.match(page, /Files it changed/);
  assert.deepEqual(view.dirtySummary(session, now), { label: "212 uncommitted in the shared checkout", checked: "checked 7h ago", shownOfTotal: "50 of 212", stale: true });
  assert.deepEqual(view.dirtySummary({ ...session, sharesCheckout: false, dirtyFiles: ["a.rs"], dirtyCount: 1, dirtyCheckedAt: "2026-11-30T21:59:00.000Z" }, now),
    { label: "1 uncommitted in the checkout", checked: "checked 1m ago", shownOfTotal: "1", stale: false });
});
