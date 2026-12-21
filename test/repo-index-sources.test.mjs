// Where the checkout index finds folders: Claude Code's project registry, with
// how recently Claude Code worked in each, on every platform including Windows,
// where the registry keys are C:\ paths (Shane, 2026-10-13: the folder list
// under "Which folder?" was empty on Windows because only "/" keys were read).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildRepoIndex, buildRepoIndexAsync, findCheckouts, findCheckoutsAsync, findProjectFolderAsync } from "../src/repo-index.js";

function git(args, cwd) {
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "ignore" });
}

test("Claude Code's folders are indexed with their native paths, newest first, from its own history", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-repo-index-"));
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CLAUDE_PROJECTS_DIR: process.env.CLAUDE_PROJECTS_DIR, CODEX_STATE_DB: process.env.CODEX_STATE_DB, RELAY_HOME: process.env.RELAY_HOME };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const home = path.join(root, "home");
  const projects = path.join(home, ".claude", "projects");
  fs.mkdirSync(projects, { recursive: true });
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CLAUDE_PROJECTS_DIR: projects, CODEX_STATE_DB: path.join(root, "no-codex.sqlite"), RELAY_HOME: path.join(root, "relay") });

  const repo = (name) => {
    const dir = path.join(root, "src", name);
    fs.mkdirSync(dir, { recursive: true });
    git(["init", "-q", "-b", "main"], dir);
    git(["commit", "-q", "--allow-empty", "-m", "first"], dir);
    return dir;
  };
  const older = repo("older"), newer = repo("newer");
  const scratch = path.join(root, "scratch");
  fs.mkdirSync(scratch);
  // Claude Code's transcripts: one folder per project, the path with every
  // character but a letter or digit turned into "-".
  const history = (dir, sessions, at) => {
    const folder = path.join(projects, dir.replace(/[^a-zA-Z0-9]/g, "-"));
    fs.mkdirSync(folder);
    for (let i = 0; i < sessions; i += 1) fs.writeFileSync(path.join(folder, `${i}.jsonl`), "{}\n");
    fs.utimesSync(folder, at, at);
  };
  history(older, 3, new Date("2026-10-01T10:00:00Z"));
  history(newer, 1, new Date("2026-10-12T10:00:00Z"));
  // The same folder written with the other slash on Windows, a scratch folder
  // that is not a checkout, and a key from another kind of machine.
  const otherSlash = process.platform === "win32" ? older.replace(/\\/g, "/") : older;
  const foreign = process.platform === "win32" ? "/Users/someone/src/relay" : "C:\\Users\\someone\\src\\relay";
  fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ projects: { [older]: {}, [otherSlash]: {}, [newer]: {}, [scratch]: {}, [foreign]: {} } }));

  // A loaded test machine can need more than the usual two seconds to start git.
  const gitTimeoutMs = 60_000;
  const index = buildRepoIndex({ useCache: false, gitTimeoutMs });
  const dirs = index.map((c) => c.dir);
  assert.deepEqual([...dirs].sort(), [newer, older].sort(), "both checkouts, once each; the scratch folder and the foreign key are left out");
  const byDir = Object.fromEntries(index.map((c) => [c.dir, c]));
  assert.equal(byDir[older].source, "claude");
  assert.equal(byDir[older].branch, "main");
  assert.ok(byDir[newer].lastUsedAt > byDir[older].lastUsedAt, "recency comes from Claude Code's own history");
  assert.ok(byDir[older].uses >= 3, "one use per conversation there");
  assert.deepEqual(await buildRepoIndexAsync({ useCache: false, gitTimeoutMs }), index, "the daemon's index is the same one");
  assert.deepEqual(await findCheckoutsAsync({ nameClaim: "older" }, { index }), findCheckouts({ nameClaim: "older" }, { index }));
});

test("a project folder is found by name, a tool's own copy only when there is no other", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-folder-"));
  const keys = ["HOME", "USERPROFILE", "TMPDIR", "TMP", "TEMP", "CLAUDE_PROJECTS_DIR", "CODEX_STATE_DB"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const projects = path.join(root, ".claude", "projects"), temp = path.join(root, "temp");
  for (const dir of [projects, temp]) fs.mkdirSync(dir, { recursive: true });
  Object.assign(process.env, { HOME: root, USERPROFILE: root, TMPDIR: temp, TMP: temp, TEMP: temp, CLAUDE_PROJECTS_DIR: projects, CODEX_STATE_DB: path.join(root, "none.sqlite") });
  const worked = (at, ...parts) => {
    const dir = path.join(root, ...parts);
    fs.mkdirSync(dir, { recursive: true });
    const history = path.join(projects, dir.replace(/[^a-zA-Z0-9]/g, "-"));
    fs.mkdirSync(history);
    fs.utimesSync(history, new Date(at), new Date(at));
    return dir;
  };
  const old = worked("2026-10-01", "old", "Slow-Post"), current = worked("2026-10-05", "games", "Slow-Post");
  const dirs = [old, current, worked("2026-10-09", ".codex", "worktrees", "slow-post"), worked("2026-10-10", "temp", "slow-post"), worked("2026-10-02", "games", "kite", "src")];
  const only = worked("2026-10-03", ".codex", "worktrees", "only-here");
  fs.writeFileSync(path.join(root, ".claude.json"), JSON.stringify({ projects: Object.fromEntries([...dirs, only, path.join(root, "gone")].map((dir) => [dir, {}])) }));

  assert.equal(await findProjectFolderAsync("slow-post"), current, "the one worked in last, whatever its capitals, never the worktree or temp copy");
  assert.equal(await findProjectFolderAsync("kite"), path.join(root, "games", "kite"), "a session in a subfolder leads to the project above it");
  assert.equal(await findProjectFolderAsync("only-here"), only);
  // A session another program started is in no registry, only in its transcript;
  // the newest such folder is often a job's, deleted once the job is done.
  for (const [at, job, name] of [["2026-10-03", "a", "my_game"], ["2026-10-04", "b", "my_game"], ["2026-10-06", "c", "my_game"], ["2026-10-12", "d", "slow-post"]]) {
    const dir = worked(at, "jobs", job, name);
    const history = path.join(projects, dir.replace(/[^a-zA-Z0-9]/g, "-"));
    fs.writeFileSync(path.join(history, "1.jsonl"), `{"type":"queue-operation"}\n${JSON.stringify({ type: "user", cwd: dir })}\n`);
    fs.utimesSync(history, new Date(at), new Date(at));
    if (job === "c") fs.rmSync(dir, { recursive: true });
  }
  assert.equal(await findProjectFolderAsync("my_game"), path.join(root, "jobs", "b", "my_game"), "the newest one still there");
  assert.equal(await findProjectFolderAsync("slow-post"), current, "a job's copy never stands in for the folder the person opened");
  const checkout = path.join(root, "Documents", "my_game");
  fs.mkdirSync(path.join(checkout, ".git"), { recursive: true });
  assert.equal(await findProjectFolderAsync("my_game"), checkout, "a checkout on disk comes before a job's copy");
  assert.equal(await findProjectFolderAsync("gone"), "", "a deleted folder is not found");
  assert.equal(await findProjectFolderAsync(""), "");
});
