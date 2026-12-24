// What relay_board action commit_check looks at when no paths are given.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { filesToCommit } from "../src/mcp.js";

test("a commit check reads what is staged, then what is uncommitted, and takes absolute paths", async () => {
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "relay-commit-check-")));
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "ignore", windowsHide: true });
  git("init");
  fs.writeFileSync(path.join(cwd, "a b.txt"), "1");
  fs.writeFileSync(path.join(cwd, "c.txt"), "1");
  const everything = await filesToCommit({ cwd });
  assert.equal(everything.checked, "all_uncommitted");
  assert.deepEqual(everything.paths.sort(), ["a b.txt", "c.txt"]);
  git("add", "a b.txt");
  assert.deepEqual(await filesToCommit({ cwd }), { checked: "staged", paths: ["a b.txt"] });
  const given = await filesToCommit({ cwd }, [path.join(cwd, "c.txt"), "src\\d.txt"]);
  assert.deepEqual(given, { checked: "paths", paths: ["c.txt", "src/d.txt"] });
});
