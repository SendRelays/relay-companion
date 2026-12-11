"use strict";

// EVERY REPOSITORY OF AN ORGANISATION BOARD (Shane, 2026-12-11). Relay has no
// GitHub access of its own, so an organisation board only knew the
// repositories someone had worked in: Squench Studios showed six of its eight
// games. The person's own computer can ask: when they follow a GitHub
// organisation board, this asks the GitHub CLI (`gh`, signed in as them) for
// the organisation's repositories and hands the names to the API, which gives
// each missing one a sub-board that syncs with everyone on the board. Without
// `gh`, or signed out, nothing happens and the board stays as it was.

const fs = require("node:fs");
const path = require("node:path");

const OK_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000;

/** Where `gh` is: on PATH, else where its installers put it (an app started from the Dock has a short PATH). */
function findGh({ env = process.env, platform = process.platform } = {}) {
  const exts = platform === "win32" ? String(env.PATHEXT || ".EXE;.CMD").split(";").filter(Boolean) : [""];
  const dirs = String(env.PATH || env.Path || "").split(platform === "win32" ? ";" : ":").map((dir) => dir.trim().replace(/^"|"$/g, "")).filter(Boolean);
  if (platform === "win32") dirs.push(path.join(env.ProgramFiles || "C:\\Program Files", "GitHub CLI"), path.join(env.LOCALAPPDATA || "", "Programs", "GitHub CLI"));
  else dirs.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/home/linuxbrew/.linuxbrew/bin", path.join(env.HOME || "", ".local", "bin"));
  for (const dir of dirs) {
    for (const ext of exts.length ? ["", ...exts] : [""]) {
      const candidate = path.join(dir, `gh${ext.toLowerCase()}`);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {}
    }
  }
  return null;
}

/** The GitHub owners of the organisation boards in an overview, with each board. */
function githubOrgsOf(overview) {
  const out = [];
  for (const board of Array.isArray(overview?.boards) ? overview.boards : []) {
    if (board?.inactive) continue;
    for (const source of Array.isArray(board?.sources) ? board.sources : []) {
      const match = /^org:github\.com\/([a-z0-9][a-z0-9-]*)$/i.exec(String(source?.key || ""));
      if (match) out.push({ boardId: String(board.boardId), org: `github.com/${match[1].toLowerCase()}`, owner: match[1] });
    }
  }
  return out;
}

/**
 * After each overview: for every organisation board not asked about lately,
 * list its repositories with `gh` and send them. One at a time, never twice
 * at once, at most every six hours a board (an hour after a failure).
 */
function createOrgRepoSync({ execFile, send, now = () => Date.now(), findCommand = findGh, log = () => {} }) {
  const last = new Map();
  let running = false;

  function listRepos(gh, owner) {
    return new Promise((resolve, reject) => {
      execFile(gh, ["repo", "list", owner, "--limit", "1000", "--no-archived", "--json", "name"], { timeout: 30_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
        if (error) return reject(error);
        try {
          const rows = JSON.parse(String(stdout || "[]"));
          resolve(Array.isArray(rows) ? rows.map((row) => String(row?.name || "")).filter(Boolean) : []);
        } catch (parseError) {
          reject(parseError);
        }
      });
    });
  }

  async function afterOverview(overview) {
    if (running) return;
    const due = githubOrgsOf(overview).filter((item) => now() >= (last.get(`${item.boardId} ${item.org}`) ?? 0));
    if (!due.length) return;
    const gh = findCommand();
    if (!gh) {
      for (const item of due) last.set(`${item.boardId} ${item.org}`, now() + OK_MS);
      return;
    }
    running = true;
    try {
      for (const item of due) {
        const key = `${item.boardId} ${item.org}`;
        try {
          const repos = await listRepos(gh, item.owner);
          if (repos.length) await send(item.boardId, { org: item.org, repos });
          last.set(key, now() + OK_MS);
        } catch (error) {
          last.set(key, now() + RETRY_MS);
          log(`org repos ${item.org}: ${error && error.message ? error.message : error}`);
        }
      }
    } finally {
      running = false;
    }
  }

  return { afterOverview };
}

module.exports = { createOrgRepoSync, githubOrgsOf, findGh };
