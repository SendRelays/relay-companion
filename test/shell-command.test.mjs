// Reading a command's text: whether git changes files in it, and which files it
// names. The pattern this replaced missed wrapped commands and took twice as
// long with each option of a git command: one with 34 options would have
// stopped the background service at every start (2026-12-15).
import test from "node:test";
import assert from "node:assert/strict";
import { isByProduct, namesFile, readCommand } from "../src/shell-command.js";

test("git is seen changing files behind any wrapper, and nowhere else", () => {
  const moves = [
    "git pull", "cd /r && git -C /r -c x=y pull --rebase", "timeout 60 git pull", "env A=1 git pull", "if git pull; then x; fi", "sudo git checkout main",
    "git.exe pull", "ls | xargs git checkout", "bash -c 'git pull'", "x=$(git stash pop)", "echo `git pull`", "git reset --hard", "git restore a.js",
    "git checkout -b new origin/main", "gh pr checkout 5", "git \\\n pull", "wsl -e git pull", "cat <<'E'\nhello\nE\ngit pull",
  ];
  const stays = [
    "echo git pull", "echo 'git pull'", "git commit -am 'x; git reset'", "git stash list", "git restore --staged f", "git checkout -b new", "git reset",
    "cat <<'E'\ngit pull\nE", "# git pull", "git log --grep pull", "grep -rn 'git pull' .", "git commit -m \"$(cat <<'EOF'\nfix\n\ngit pull is x\nEOF\n)\"",
  ];
  assert.deepEqual(moves.filter((command) => !readCommand(command).moved), []);
  assert.deepEqual(stays.filter((command) => readCommand(command).moved), []);
  const powershell = { "& \"C:\\Program Files\\Git\\git.exe\" pull": true, "if ($?) { git pull }": true, "$m = git stash": true, "git commit -m @'\nx; git reset --hard\n'@": false, "Write-Output 'git pull'": false };
  for (const [command, moved] of Object.entries(powershell)) assert.equal(readCommand(command, { powershell: true }).moved, moved, command);
});

test("the files a command names are read, but not those only its git part names", () => {
  const names = (command) => readCommand(command).names;
  assert.deepEqual(names("sed -i 's/x/y/' ./a.js 'src/B.js'; git stash list"), ["a.js", "b.js"]);
  assert.deepEqual(names("git checkout main -- old.js && sed -i x new.js"), ["new.js"]);
  assert.ok(namesFile(names("python - <<E\nopen('src/foo.py','w')\nE"), "C:\\r\\src\\Foo.py"));
  assert.ok(!namesFile(names("sed -i x a.js"), "/r/data.js"));
  assert.ok(isByProduct("/r/out/Shot.PNG") && isByProduct("build.log") && !isByProduct("/r/a.js"));
});

test("no command takes long to read", () => {
  const size = 200_000;
  const hostile = [`git${" -c a=b".repeat(size / 8)} x`, `git ${Array.from({ length: 34 }, (_, index) => `--opt${index}`).join(" ")} log`, "\n".repeat(size), "'\"".repeat(size / 2), "<<A\n".repeat(size / 4), "bash -c \"".repeat(size / 9), "$(".repeat(size / 2), `${")".repeat(size)}x`];
  for (const command of hostile) {
    const started = performance.now();
    readCommand(command);
    assert.ok(performance.now() - started < 2000, command.slice(0, 30));
  }
});
