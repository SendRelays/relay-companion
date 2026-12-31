import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { asksForHelp } from "../src/cli-help.js";

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "relay.js");

// Only `env` is started for real: were this ever to break again, a test that
// ran `uninstall --help` would take Relay off the computer running it.
test("asking how a command works does not run it", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "relay-cli-help-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const config = path.join(home, "config.json");
  const before = JSON.stringify({ apiUrl: "https://dev.example.test", devApiUrl: "https://dev.example.test", updateChannel: "dev" });
  fs.writeFileSync(config, before);
  for (const flag of ["--help", "-h"]) {
    const result = spawnSync(process.execPath, [bin, "env", "prod", flag], { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, RELAY_CONFIG: config } });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Relay companion\n\nUsage:/);
    assert.equal(fs.readFileSync(config, "utf8"), before, `env prod ${flag} changed the settings`);
  }
});

test("every command that changes the computer can be asked about", () => {
  for (const command of ["uninstall", "setup", "install", "update", "pair", "repair-installation"]) {
    assert.equal(asksForHelp(command, ["--help"]), true, command);
    assert.equal(asksForHelp(command, ["--purge", "-h"]), true, command);
    assert.equal(asksForHelp(command, ["--purge"]), false, command);
  }
  // A build's own command line, and a helper with its own usage.
  assert.equal(asksForHelp("build", ["--", "vite", "--help"]), false);
  assert.equal(asksForHelp("protocol", ["--help"]), false);
});

test("a mistyped command fails and says so", () => {
  const result = spawnSync(process.execPath, [bin, "uninstal", "--purge"], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no command called "uninstal", so nothing was done/);
  assert.equal(result.stdout, "");
});
