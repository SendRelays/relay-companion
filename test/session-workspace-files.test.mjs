import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { childRepos, originFromConfig, originRepoKey, readCheckoutFiles, sessionCheckout } from "../src/session-workspace.js";

function checkout(dir, { origin = "", branch = "main" } = {}) {
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
  fs.writeFileSync(
    path.join(dir, ".git", "config"),
    `[core]\n\tbare = false\n[remote "upstream"]\n\turl = git@github.com:someone/fork.git\n${origin ? `[remote "origin"]\n\turl = ${origin}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n` : ""}[branch "main"]\n\tremote = origin\n`,
  );
}

test("origin is read from the origin section only", () => {
  assert.equal(originFromConfig('[remote "upstream"]\n url = a\n[remote "origin"]\n url = https://github.com/o/r.git\n'), "https://github.com/o/r.git");
  assert.equal(originFromConfig('[remote "upstream"]\n url = a\n'), "");
});

test("a checkout is read from its files when git cannot answer, from any folder inside it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-ws-"));
  const repo = path.join(root, "SquenchStudios");
  checkout(repo, { origin: "https://github.com/SquenchStudios/studio.git", branch: "feature/x" });
  fs.mkdirSync(path.join(repo, "src", "deep"), { recursive: true });
  for (const cwd of [repo, path.join(repo, "src", "deep")]) {
    assert.deepEqual(await readCheckoutFiles(cwd), {
      repo: "github.com/squenchstudios/studio",
      folder: "SquenchStudios",
      branch: "feature/x",
      worktree: repo,
    });
  }
});

test("a linked worktree finds the main repository's config", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-ws-"));
  const main = path.join(root, "main");
  checkout(main, { origin: "git@github.com:o/r.git" });
  const linkedGitDir = path.join(main, ".git", "worktrees", "wt");
  fs.mkdirSync(linkedGitDir, { recursive: true });
  fs.writeFileSync(path.join(linkedGitDir, "HEAD"), "ref: refs/heads/topic\n");
  fs.writeFileSync(path.join(linkedGitDir, "commondir"), "../..\n");
  const wt = path.join(root, "wt");
  fs.mkdirSync(wt);
  fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${linkedGitDir}\n`);
  const read = await readCheckoutFiles(wt);
  assert.equal(read.repo, "github.com/o/r");
  assert.equal(read.branch, "topic");
  assert.equal(read.worktree, wt);
});

test("a project folder holding several checkouts reports each one's repository", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-ws-"));
  checkout(path.join(root, "b-app"), { origin: "https://github.com/o/app.git" });
  checkout(path.join(root, "a-api"), { origin: "https://github.com/o/api.git" });
  checkout(path.join(root, "no-remote"));
  fs.mkdirSync(path.join(root, "notes"));
  assert.deepEqual(await childRepos(root), ["github.com/o/api", "github.com/o/app"]);
  assert.equal(await readCheckoutFiles(path.join(root, "notes")), null);
});

// Boards named "\\users\\shane\\documents\\..." came from clones like these (2026-12-18).
test("a checkout cloned from a local folder belongs to the repository that folder came from", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-ws-"));
  const escaped = (dir) => dir.replace(/\\/g, "\\\\"); // as git writes a Windows path
  const source = path.join(root, "app");
  checkout(source, { origin: "git@github.com:o/app.git" });
  const clone = path.join(root, "clone");
  checkout(clone, { origin: escaped(source) });
  checkout(path.join(root, "again"), { origin: clone.replace(/\\/g, "/") });
  for (const dir of ["clone", "again"]) assert.equal((await readCheckoutFiles(path.join(root, dir))).repo, "github.com/o/app", dir);
  assert.equal(await originRepoKey(pathToFileURL(source).href, root), "github.com/o/app");
  assert.equal(await originRepoKey("../app", clone), "github.com/o/app");

  // A source with no remote, one that is gone, and two that point at each other name no repository.
  checkout(path.join(root, "bare-start"));
  checkout(path.join(root, "loop"), { origin: escaped(path.join(root, "loop")) });
  for (const origin of ["bare-start", "gone", "loop"]) assert.equal(await originRepoKey(path.join(root, origin), root), "", origin);
  for (const origin of ["C:\\Users\\me\\app", "C:/Users/me/app"]) assert.equal(await originRepoKey(origin, root), "", origin);
});

test("git's own clone of a local folder reads the same way", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-ws-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q", "app");
  git("-C", "app", "remote", "add", "origin", "https://github.com/o/app.git");
  git("clone", "-q", path.join(root, "app"), "clone");
  assert.equal((await sessionCheckout(path.join(root, "clone"))).repo, "github.com/o/app");
  assert.equal((await readCheckoutFiles(path.join(root, "clone"))).repo, "github.com/o/app");
});
