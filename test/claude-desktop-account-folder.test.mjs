import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import installedApps from "../src/installed-apps.cjs";
import { claudeDesktopSessionsDir, claudeDesktopConfigPath } from "../src/host-paths.js";
import {
  adoptClaudeSessionIntoDesktop,
  claudeDesktopSessionGroup,
  claudeSignedInAccount,
} from "../src/claude-session-writer.js";

// A pretend Windows disk: the files and folders that exist, what each folder
// lists, and when each was last written.
function disk(paths, times = {}) {
  const set = new Set(paths);
  return {
    exists: (file) => set.has(file) || [...set].some((entry) => entry.startsWith(`${file}\\`)),
    readdir: (dir) => {
      const prefix = `${dir}\\`;
      const names = new Set();
      for (const file of set) if (file.startsWith(prefix)) names.add(file.slice(prefix.length).split("\\")[0]);
      return [...names];
    },
    mtime: (file) => times[file] || 0,
  };
}

const LOCAL = String.raw`C:\Users\me\AppData\Local`;
const ROAMING = String.raw`C:\Users\me\AppData\Roaming`;
const ENV = { LOCALAPPDATA: LOCAL, APPDATA: ROAMING };
const DATA = String.raw`C:\Users\me\AppData\Local\Claude-Data\claude_pzs8sxrjxfjjc`;
// Shane's PC, 2026-12-02: the Store app's real data under Claude-Data, and
// %APPDATA%\Claude holding nothing but the marker it leaves behind.
const SHANE = [
  String.raw`C:\Users\me\AppData\Roaming\Claude\.user-data-left.claude_pzs8sxrjxfjjc`,
  `${DATA}\\claude_desktop_config.json`,
  `${DATA}\\claude-code-sessions\\acct\\org\\local_1.json`,
  `${DATA}\\claude-code\\2.1.300\\abc\\claude.exe`,
];
const win = (files, times) => ({ platform: "win32", env: ENV, homedir: String.raw`C:\Users\me`, ...disk(files, times) });

test("Windows: the Store app's Claude-Data folder is found, whatever its package hash", () => {
  const options = win(SHANE);
  assert.equal(installedApps.claudeDesktopDirs(options)[0], DATA, "Claude-Data first, ahead of the marker-only roaming folder");
  assert.equal(installedApps.claudeDesktopSessionsRoot(options), `${DATA}\\claude-code-sessions`);
  assert.equal(claudeDesktopSessionsDir(options), `${DATA}\\claude-code-sessions`);
  assert.equal(claudeDesktopConfigPath(options), `${DATA}\\claude_desktop_config.json`);
  assert.equal(installedApps.claudeAppCodeDir(options), `${DATA}\\claude-code`);
  assert.equal(installedApps.claudeAppPath(options), DATA);
});

test("the data folder whose sessions were written most recently comes first", () => {
  const roamingSessions = String.raw`C:\Users\me\AppData\Roaming\Claude\claude-code-sessions`;
  const files = [...SHANE, `${roamingSessions}\\old\\org\\local_0.json`];
  // The roaming folder's root was touched later, but a new session lands in
  // an organization folder, and Claude-Data's is the newest of all.
  const times = {
    [roamingSessions]: 2000,
    [`${roamingSessions}\\old`]: 1000,
    [`${roamingSessions}\\old\\org`]: 1000,
    [`${DATA}\\claude-code-sessions`]: 500,
    [`${DATA}\\claude-code-sessions\\acct`]: 500,
    [`${DATA}\\claude-code-sessions\\acct\\org`]: 3000,
  };
  assert.equal(installedApps.claudeDesktopSessionsRoot(win(files, times)), `${DATA}\\claude-code-sessions`);
  times[roamingSessions] = 4000;
  assert.equal(installedApps.claudeDesktopSessionsRoot(win(files, times)), roamingSessions);
});

test("the sessions folder keeps its overrides, and falls back when no app folder has one", () => {
  const options = win(SHANE);
  assert.equal(claudeDesktopSessionsDir({ ...options, env: { ...ENV, CLAUDE_DESKTOP_SESSIONS_DIR: String.raw`D:\s` } }), String.raw`D:\s`);
  assert.equal(claudeDesktopSessionsDir({ ...options, env: { ...ENV, CLAUDE_USER_DATA_DIR: String.raw`D:\u` } }), String.raw`D:\u\claude-code-sessions`);
  assert.equal(claudeDesktopSessionsDir(win([])), String.raw`C:\Users\me\AppData\Roaming\Claude\claude-code-sessions`);
  const mac = { platform: "darwin", env: {}, homedir: "/Users/me", exists: () => false, readdir: () => [] };
  assert.equal(claudeDesktopSessionsDir(mac), "/Users/me/Library/Application Support/Claude/claude-code-sessions");
});

function sessionsTree(groups) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-desktop-accounts-"));
  for (const group of groups) fs.mkdirSync(path.join(root, ...group.split("/")), { recursive: true });
  return root;
}

test("the signed-in Claude Code account's folder is chosen, not the first one", (t) => {
  const root = sessionsTree(["aaa/org1", "bbb/org2", "bbb/org3"]);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const account = { accountUuid: "bbb", organizationUuid: "org3" };
  assert.deepEqual(claudeDesktopSessionGroup({ root, account }), { groupDir: path.join(root, "bbb", "org3"), source: "signed-in-account" });
});

test("without the signed-in account's folder, only a single folder is used; several are never guessed between", (t) => {
  const one = sessionsTree(["aaa/org1"]);
  const several = sessionsTree(["aaa/org1", "bbb/org2"]);
  const none = sessionsTree([]);
  t.after(() => [one, several, none].forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
  const elsewhere = { accountUuid: "zzz", organizationUuid: "org9" };

  assert.equal(claudeDesktopSessionGroup({ root: one, account: elsewhere }).groupDir, path.join(one, "aaa", "org1"));
  assert.equal(claudeDesktopSessionGroup({ root: one, account: null }).groupDir, path.join(one, "aaa", "org1"), "an API-key user with one Desktop account");

  const other = claudeDesktopSessionGroup({ root: several, account: elsewhere });
  assert.equal(other.groupDir, null);
  assert.equal(other.reason, "claude-desktop-not-signed-in-to-this-account");
  const unsigned = claudeDesktopSessionGroup({ root: several, account: null });
  assert.equal(unsigned.groupDir, null);
  assert.equal(unsigned.reason, "claude-code-not-signed-in-and-several-desktop-accounts");
  for (const result of [other, unsigned]) assert.doesNotMatch(JSON.stringify(result), /aaa|bbb|zzz|org\d/, "no account ids in a reason");

  assert.equal(claudeDesktopSessionGroup({ root: none, account: elsewhere }).reason, "claude-desktop-has-no-account-folder");
  assert.equal(claudeDesktopSessionGroup({ root: path.join(none, "missing"), account: null }).reason, "claude-desktop-sessions-folder-not-found");
});

test("the signed-in account comes from .claude.json's oauthAccount, in CLAUDE_CONFIG_DIR when set", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "relay-claude-account-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
  write(path.join(home, ".claude.json"), { oauthAccount: { accountUuid: "a-1", organizationUuid: "o-1", emailAddress: "x@example.com" } });
  assert.deepEqual(claudeSignedInAccount({ env: {}, homedir: home }), { accountUuid: "a-1", organizationUuid: "o-1" });

  const configDir = path.join(home, "alt");
  fs.mkdirSync(configDir);
  write(path.join(configDir, ".claude.json"), { oauthAccount: { accountUuid: "a-2", organizationUuid: "o-2" } });
  assert.deepEqual(claudeSignedInAccount({ env: { CLAUDE_CONFIG_DIR: configDir }, homedir: home }), { accountUuid: "a-2", organizationUuid: "o-2" });

  write(path.join(configDir, ".claude.json"), { primaryApiKey: "sk" });
  assert.equal(claudeSignedInAccount({ env: { CLAUDE_CONFIG_DIR: configDir }, homedir: home }), null, "an API-key user has no account folder");
  write(path.join(configDir, ".claude.json"), { oauthAccount: { accountUuid: "..", organizationUuid: "o" } });
  assert.equal(claudeSignedInAccount({ env: { CLAUDE_CONFIG_DIR: configDir }, homedir: home }), null, "never a path out of the sessions folder");
});

const SYSTEM_ROW = { type: "system", cwd: "/work/project", sessionId: "s" };

async function withDesktop(groups, oauthAccount, fn) {
  const root = sessionsTree(groups);
  const config = path.join(root, "claude.json");
  fs.writeFileSync(config, JSON.stringify(oauthAccount ? { oauthAccount } : {}));
  const previous = { dir: process.env.CLAUDE_DESKTOP_SESSIONS_DIR, config: process.env.CLAUDE_CODE_CONFIG };
  process.env.CLAUDE_DESKTOP_SESSIONS_DIR = root;
  process.env.CLAUDE_CODE_CONFIG = config;
  try {
    const transcript = path.join(root, "t.jsonl");
    fs.writeFileSync(transcript, `${JSON.stringify(SYSTEM_ROW)}\n`);
    return await fn(root, transcript);
  } finally {
    for (const [key, name] of [["dir", "CLAUDE_DESKTOP_SESSIONS_DIR"], ["config", "CLAUDE_CODE_CONFIG"]]) {
      if (previous[key] === undefined) delete process.env[name];
      else process.env[name] = previous[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("a finished run lands in the signed-in account's folder when Desktop has several", async () => {
  await withDesktop(["aaa/org1", "bbb/org2"], { accountUuid: "bbb", organizationUuid: "org2" }, async (root, transcript) => {
    const sessionId = "5b8d0a52-6a3d-4e42-9d0e-1c6f3c7f0b11";
    const adopted = await adoptClaudeSessionIntoDesktop({ sessionId, title: "Run", sessionPath: transcript, importIntoDesktop: false });
    assert.equal(adopted.materialized, true);
    assert.equal(adopted.metadataPath, path.join(root, "bbb", "org2", `local_${sessionId}.json`));
    assert.ok(fs.existsSync(adopted.metadataPath));
    assert.equal(fs.existsSync(path.join(root, "aaa", "org1", `local_${sessionId}.json`)), false);
  });
});

test("materialized is never reported without a written file", async () => {
  await withDesktop(["aaa/org1", "bbb/org2"], null, async (root, transcript) => {
    const sessionId = "6c9e1b63-7b4e-4f53-8e1f-2d7f4d8f1c22";
    const adopted = await adoptClaudeSessionIntoDesktop({ sessionId, title: "Run", sessionPath: transcript, importIntoDesktop: false });
    assert.equal(adopted.materialized, false);
    assert.equal(adopted.skipped, true);
    assert.equal(adopted.metadataPath, null);
    assert.equal(adopted.reason, "claude-code-not-signed-in-and-several-desktop-accounts");
    const written = fs.readdirSync(root, { recursive: true }).filter((name) => String(name).endsWith(".json") && String(name).includes("local_"));
    assert.deepEqual(written, []);
  });
});
