// `relay land <build> --message <text>` (or --message-file <file>, for one of several lines): put exactly what one passing build was
// made from on the branch the shared folder has checked out.
//
// Two sessions can each do everything right and still collide: on 2027-01-01 a
// session's tests passed while another landed, and it had to start again. So
// the branch moves only from the commit this was checked against, in one step,
// while git's own lock on the folder is held.
//
// No file in the shared folder is written. What lands is already there, since
// it was copied from there, and edits made since stay as uncommitted work.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { commitChanges, copyGit, copyIndex, git, splitZ } from "./build-copy.js";
import { coveredBy } from "./build-files.js";
import { AT_WORK_MS, folderSessions, sessionIn } from "./build-sessions.js";

const LOCK_WAIT_MS = 30_000;
const LISTED = 15;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const comparable = (name) => (process.platform === "linux" ? name : name.toLowerCase());
const listed = (names) => `${names.slice(0, LISTED).join(", ")}${names.length > LISTED ? ` and ${names.length - LISTED} more` : ""}`;
/** A session as a person can find it: its host and the start of its id. */
export const sessionName = ({ provider, session }) => `${provider} session ${session.slice(0, 8)}`;

export class CannotLand extends Error {}
const refuse = (message) => { throw new CannotLand(message); };

/** Who said its work in a build is ready. One file for each, so two can say so at once. */
export async function readySessions(recordDir) {
  const names = await fs.readdir(path.join(recordDir, "ready")).catch(() => []);
  return new Set(await Promise.all(names.map((name) => fs.readFile(path.join(recordDir, "ready", name), "utf8").then((text) => text.trim(), () => ""))));
}

export async function markReady(recordDir, session) {
  const folder = path.join(recordDir, "ready");
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(folder, createHash("sha256").update(session).digest("hex").slice(0, 16)), session);
}

/** What in `paths` keeps a build from landing: work nobody has called ready, and work nobody is known to have done. */
export function unsettled({ paths, owners, ready, self, allowed = [], working = new Set() }) {
  const waiting = new Map();
  const quiet = new Map();
  const unclaimed = [];
  const add = (map, owner, name) => map.set(owner, [...(map.get(owner) || []), name]);
  for (const name of paths) {
    const own = owners.filter((owner) => owner.files?.some((file) => coveredBy(comparable(name), [comparable(file)])));
    const allow = coveredBy(comparable(name), allowed.map(comparable));
    for (const owner of own) {
      if (owner.session === self || ready.has(owner.session)) continue;
      // Only a session that is no longer there to answer can be spoken for.
      if (working.has(owner.session)) add(waiting, owner, name);
      else if (!allow) add(quiet, owner, name);
    }
    if (!own.length && !allow) unclaimed.push(name);
  }
  return { waiting, quiet, unclaimed };
}

async function unfinishedGitWork(worktree) {
  for (const [name, what] of [["MERGE_HEAD", "a merge"], ["rebase-merge", "a rebase"], ["rebase-apply", "a rebase"], ["CHERRY_PICK_HEAD", "a cherry-pick"], ["REVERT_HEAD", "a revert"]]) {
    if (existsSync(path.resolve(worktree, (await git(["rev-parse", "--git-path", name], { cwd: worktree })).trim()))) return what;
  }
  return (await git(["ls-files", "--unmerged"], { cwd: worktree })).trim() ? "a conflict" : "";
}

/** The project checks or changes commits with hooks, which have to see this one too. */
async function hasCommitHooks(worktree) {
  const hooks = path.resolve(worktree, (await git(["rev-parse", "--git-path", "hooks"], { cwd: worktree })).trim());
  return ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"].some((name) => existsSync(path.join(hooks, name)));
}

async function commitWithHooks({ root, commit, parent, message }) {
  const { run } = await copyGit(root);
  await run(["reset", "--quiet", "--hard", commit]);
  await run(["reset", "--quiet", "--soft", parent]);
  try {
    await run(["commit", "--quiet", "--file=-"], { input: message });
  } catch (error) {
    refuse(`the project's commit hook said no:\n${String(error.output || error.message).trim()}`);
  }
  const made = (await run(["rev-parse", "HEAD"])).trim();
  if ((await run(["rev-parse", "HEAD^{tree}"])).trim() !== (await run(["rev-parse", `${commit}^{tree}`])).trim()) {
    refuse("the project's commit hook changed files, so this is no longer what the build proved. Make the same changes in the shared folder and build again.");
  }
  return made;
}

async function takeLock(file) {
  const from = Date.now();
  for (;;) {
    try { return await fs.open(file, "wx"); } catch (error) {
      if (!["EEXIST", "EPERM", "EBUSY"].includes(error.code)) throw error;
      if (Date.now() - from > LOCK_WAIT_MS) refuse(`git is busy in the shared folder (${file} exists). Try again when it is done.`);
    }
    await sleep(200);
  }
}

/** Move the branch, and the folder's index with it, or neither. */
async function moveBranch({ worktree, branch, from, to, changes, scratch }) {
  const index = path.resolve(worktree, (await git(["rev-parse", "--git-path", "index"], { cwd: worktree })).trim());
  const lockPath = `${index}.lock`;
  // Held as git itself holds it, so no session's commit can come in between and undo this one.
  const lock = await takeLock(lockPath);
  let moved = false;
  try {
    const next = path.join(scratch, "index");
    await copyIndex(index, next);
    const env = { GIT_INDEX_FILE: next };
    const staged = new Map(splitZ(await git(["ls-files", "--stage", "-z"], { cwd: worktree, env })).map((row) => {
      const tab = row.indexOf("\t");
      return [row.slice(tab + 1), row.split(" ", 2)[1]];
    }));
    const empty = (await git(["hash-object", "-t", "blob", "--stdin"], { cwd: worktree })).trim();
    const rows = changes.filter((change) => {
      const now = staged.get(change.path) || "";
      // Something else staged there is somebody's work, and stays staged. A file
      // marked with git add -N reads as empty.
      return now === change.oldBlob || (!change.oldBlob && now === empty);
    }).map((change) => (change.blob ? `${change.mode} ${change.blob}\t${change.path}\0` : `0 ${"0".repeat(to.length)}\t${change.path}\0`));
    if (rows.length) await git(["update-index", "-z", "--index-info"], { cwd: worktree, env, input: rows.join("") });
    await lock.writeFile(await fs.readFile(next));
    await fs.rm(next, { force: true });
    // Worded as git words a commit: that is how Relay tells whose uncommitted work a file still is.
    await git(["update-ref", "-m", "commit: relay land", branch, to, from], { cwd: worktree }).catch(() => refuse("another session moved the branch just now. Build again with its work in it."));
    moved = true;
  } finally {
    await lock.close();
    if (!moved) await fs.rm(lockPath, { force: true });
  }
  // A virus scanner can hold either file for a moment.
  for (let attempt = 1; ; attempt += 1) {
    try { await fs.rename(lockPath, index); return; } catch (error) {
      if (attempt === 50) throw new Error(`the work is on the branch, but git's index could not be updated (${error.message}). Rename ${lockPath} to ${index}.`);
    }
    await sleep(100);
  }
}

/**
 * Land one build. `hold` runs what it is given while no build works in the
 * project's build folder. Returns { commit, branch, files }.
 */
export async function landBuild({ build, recordDir, message, allowed = [], env = process.env, hold }) {
  const copy = build?.copy;
  if (!build) refuse("there is no build with that name. The name is in the build's output.");
  if (!copy) refuse("that build ran in the shared folder itself, where files can change under it, so Relay cannot say exactly what it proved. Build again with --copy.");
  if (build.landed) refuse(`that build is on the branch already, as ${build.landed.commit.slice(0, 10)}.`);
  if (build.exitCode !== 0) refuse(`that build failed with exit code ${build.exitCode}.`);
  if (copy.changed.length) refuse(`the build itself changed files of the project, so what passed is not what would land: ${listed(copy.changed)}. Copy those from ${copy.root} into the shared folder and build again.`);
  const { worktree } = copy;
  if (!copy.branch) refuse("the shared folder was on no branch when the build started.");
  const branchNow = (await git(["symbolic-ref", "--quiet", "HEAD"], { cwd: worktree }).catch(() => "")).trim();
  if (branchNow !== copy.branch) refuse(`the shared folder was on ${copy.branch.replace("refs/heads/", "")} when the build started and is now on ${branchNow.replace("refs/heads/", "") || "no branch"}.`);
  const busy = await unfinishedGitWork(worktree);
  if (busy) refuse(`${busy} is unfinished in the shared folder.`);

  const head = (await git(["rev-parse", "HEAD"], { cwd: worktree })).trim();
  if (head !== copy.base) {
    // Another session's commit is no obstacle when the build already had what is in it.
    const ahead = await git(["merge-base", "--is-ancestor", copy.base, head], { cwd: worktree }).then(() => true, () => false);
    const built = new Map((await commitChanges(head, copy.commit, worktree)).map((change) => [change.path, change]));
    const lacking = (await commitChanges(copy.base, head, worktree)).map((change) => change.path).filter((name) => built.has(name));
    if (!ahead || lacking.length) refuse(`${copy.branch.replace("refs/heads/", "")} has moved since this build started${lacking.length ? `, and the build does not have: ${listed(lacking)}` : ""}. Build again with that in it.`);
  }
  const changes = await commitChanges(head, copy.commit, worktree);
  if (!changes.length) refuse("everything in this build is committed already.");

  const sessions = await folderSessions(worktree, { env });
  const working = new Set(sessions.filter((row) => row.working).map((row) => row.id));
  const { waiting, quiet, unclaimed } = unsettled({ paths: changes.map((change) => change.path), owners: build.owners || [], ready: await readySessions(recordDir), self: sessionIn(env), allowed, working });
  const problems = [
    ...[...waiting].map(([owner, names]) => `${sessionName(owner)} has not said its work is ready: ${listed(names)}. Ask it with a Relay note to test this build and run "ready ${build.id}", or build again with --without for those files.`),
    ...[...quiet].map(([owner, names]) => `${sessionName(owner)} has been quiet for more than ${AT_WORK_MS / 60_000} minutes and never said its work is ready: ${listed(names)}. Look at those changes, then add --with <path> to land them or build again with --without <path>.`),
    ...(unclaimed.length ? [`Relay saw no session make these changes: ${listed(unclaimed)}. They may be the person's own. Look at them, then add --with <path> to land them or build again with --without <path>.`] : []),
  ];
  if (problems.length) refuse(problems.join("\n"));

  const text = `${message.trim()}\n`;
  let commit;
  if (await hasCommitHooks(worktree)) {
    commit = await hold(() => commitWithHooks({ root: copy.root, commit: copy.commit, parent: head, message: text }));
  } else {
    const signed = (await git(["config", "--type=bool", "commit.gpgsign"], { cwd: worktree }).catch(() => "")).trim() === "true";
    commit = (await git(["commit-tree", ...(signed ? ["-S"] : []), `${copy.commit}^{tree}`, "-p", head, "-F", "-"], { cwd: worktree, input: text })).trim();
  }
  await moveBranch({ worktree, branch: copy.branch, from: head, to: commit, changes, scratch: recordDir });
  return { commit, branch: copy.branch.replace("refs/heads/", ""), files: changes.map((change) => change.path) };
}

export function parseLandArgs(argv) {
  const options = { id: "", message: "", allowed: [] };
  for (let at = 0; at < argv.length; at += 1) {
    const word = argv[at];
    if (["--message", "-m", "--message-file", "--with"].includes(word)) {
      const value = argv[at += 1];
      if (!value) throw new Error(`${word} needs something after it`);
      if (word === "--with") options.allowed.push(value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, ""));
      else options.message += `${options.message ? "\n\n" : ""}${word === "--message-file" ? readFileSync(value, "utf8") : value}`;
    } else if (word.startsWith("-") || options.id) throw new Error(`Unknown option ${word}`);
    else options.id = word;
  }
  if (!/^[0-9a-f]{12}$/.test(options.id) || !options.message.trim()) throw new Error("Usage: relay land <build> (--message <commit message> | --message-file <file>) [--with <path>]...");
  return options;
}
