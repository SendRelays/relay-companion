// What a shell command's text says about the files that change while it runs:
// whether git put earlier or other people's work in the folder, and which
// files the command names.
//
// Read in one pass over the text, never with a pattern that can backtrack: a
// pattern for this took 4 s on one git command with 26 options and doubled
// with each further one, and the background service would have met the same
// command again after every restart (2026-12-15).

const MAX_TEXT = 200_000;
const MAX_NAMES = 300;
const MAX_DEPTH = 3;
const SEPARATORS = new Set(["\n", ";", "&", "|", "(", ")", "{", "}"]);
// Words that run the command after them.
const WRAPPERS = new Set(["if", "then", "do", "else", "elif", "while", "until", "!", "time", "exec", "command", "nohup", "sudo", "env", "nice", "stdbuf", "xargs", "timeout", "winpty"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "pwsh", "powershell", "cmd", "eval", "wsl", "iex", "invoke-expression"]);
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"]);
const GIT_MOVES = new Set(["pull", "checkout", "switch", "merge", "rebase", "reset", "restore", "stash", "cherry-pick", "revert", "clone", "am", "worktree", "bisect", "submodule", "read-tree", "checkout-index", "lfs"]);

const program = (word) => word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1).toLowerCase().replace(/\.(?:exe|cmd)$/, "");

function gitMoves(args) {
  let index = 0;
  while (index < args.length && args[index].startsWith("-")) index += GIT_OPTIONS_WITH_VALUE.has(args[index]) ? 2 : 1;
  const verb = args[index];
  const rest = args.slice(index + 1);
  if (!GIT_MOVES.has(verb)) return false;
  // These forms leave the files as they are.
  if (verb === "reset") return rest.some((arg) => arg === "--hard" || arg === "--merge" || arg === "--keep");
  if (verb === "restore") return !rest.some((arg) => arg === "--staged" || arg === "-S") || rest.some((arg) => arg === "--worktree" || arg === "-W");
  if (verb === "stash") return !["list", "show", "drop", "clear", "create", "store"].includes(rest[0]);
  if (verb === "worktree") return rest[0] === "add";
  if ((verb === "checkout" || verb === "switch") && ["-b", "-B", "-c", "-C"].includes(rest[0])) return rest.length > 2;
  return true;
}

/** Whether these words are a command that has git change files. */
function movesFiles(words, powershell, depth) {
  // PowerShell's `$out = git pull`.
  let index = powershell && words[0].text.startsWith("$") && words[1]?.text === "=" ? 2 : 0;
  let wrapped = false;
  for (; index < words.length; index += 1) {
    const { text, quoted } = words[index];
    if (!quoted && /^\w+=/.test(text)) continue;
    if (!quoted && WRAPPERS.has(text)) { wrapped = true; continue; }
    // A wrapper's own options: `timeout -k 5 60`, `xargs -n 1`.
    if (wrapped && (text.startsWith("-") || /^\d[\d.]*[smhd]?$/.test(text))) continue;
    break;
  }
  if (index >= words.length) return false;
  const name = program(words[index].text);
  const args = words.slice(index + 1);
  if (name === "git") return gitMoves(args.map((word) => word.text));
  if (name === "gh") return (args[0]?.text === "pr" && args[1]?.text === "checkout") || (args[0]?.text === "repo" && ["sync", "clone"].includes(args[1]?.text));
  if (SHELLS.has(name) && depth < MAX_DEPTH) {
    const inner = name === "pwsh" || name === "powershell" || (powershell && name !== "bash" && name !== "sh");
    if (args.some((word) => word.quoted && gitSpans(word.text, inner, depth + 1).length > 0)) return true;
    // `wsl -e git pull`, `cmd /c git pull`.
    const first = args.findIndex((word) => !/^[-/]/.test(word.text));
    return first >= 0 && movesFiles(args.slice(first), inner, depth + 1);
  }
  return false;
}

/** Where in the text the commands are that have git change files. */
function gitSpans(text, powershell, depth) {
  const spans = [];
  const heredocs = [];
  const length = text.length;
  let words = [];
  let start = 0;
  let at = 0;
  const endCommand = () => {
    if (words.length && movesFiles(words, powershell, depth)) spans.push([start, at]);
    words = [];
    start = at + 1;
  };
  /** The index after the quoted text that opens at `open`. */
  const afterQuote = (open) => {
    const quote = text[open];
    const escape = quote === "'" ? "" : powershell ? "`" : "\\";
    for (let index = open + 1; index < length; index += 1) {
      if (text[index] === escape) index += 1;
      else if (text[index] === quote) return index + 1;
    }
    return length;
  };
  while (at < length) {
    const char = text[at];
    if (char === "\n" && heredocs.length) {
      endCommand();
      let line = at + 1;
      while (heredocs.length && line < length) {
        const next = text.indexOf("\n", line);
        const end = next < 0 ? length : next;
        // A longer line than any delimiter is not one: it need not be cut out.
        if (end - line < 200 && text.slice(line, end).trim() === heredocs[0]) heredocs.shift();
        line = end + 1;
      }
      heredocs.length = 0;
      at = Math.min(line, length);
      start = at;
      continue;
    }
    if (SEPARATORS.has(char) || (char === "`" && !powershell)) { endCommand(); at += 1; continue; }
    if (char === " " || char === "\t" || char === "\r") { at += 1; continue; }
    if (char === "#") {
      const next = text.indexOf("\n", at);
      at = next < 0 ? length : next;
      continue;
    }
    if (!powershell && char === "<" && text[at + 1] === "<") {
      if (text[at + 2] === "<") { at += 3; continue; }
      const delimiter = /^<<-?[ \t]*(["']?)([A-Za-z_][\w.-]{0,99})\1/.exec(text.slice(at, at + 160));
      if (delimiter) heredocs.push(delimiter[2]);
      at += delimiter ? delimiter[0].length : 2;
      continue;
    }
    // One word, with any quoted parts in it.
    const parts = [];
    let quoted = false;
    let from = at;
    while (at < length) {
      const next = text[at];
      if (next === "'" || next === '"') {
        const hereString = powershell && at === from + 1 && text[from] === "@" && /^\r?\n/.test(text.slice(at + 1, at + 3));
        let end;
        if (hereString) {
          const close = text.indexOf(`\n${next}@`, at);
          end = close < 0 ? length : close + 3;
        } else end = afterQuote(at);
        parts.push(text.slice(from, at), text.slice(at + 1, Math.max(at + 1, end - 1)));
        quoted = true;
        at = end;
        from = at;
      } else if ((next === "\\" && !powershell && (text[at + 1] === "\n" || text[at + 1] === "'" || text[at + 1] === '"')) || (next === "`" && powershell)) {
        parts.push(text.slice(from, at));
        at = Math.min(at + 2, length);
        from = at;
      } else if (SEPARATORS.has(next) || next === " " || next === "\t" || next === "\r" || next === "`" || (next === "<" && text[at + 1] === "<" && !powershell)) break;
      else at += 1;
    }
    parts.push(text.slice(from, at));
    const word = parts.join("");
    if (word) words.push({ text: word, quoted });
  }
  endCommand();
  return spans;
}

/**
 * { moved, names }: `moved` when git changes files in it, `names` the file
 * names (lower case, without folders) in the rest of it, scripts included.
 */
export function readCommand(command, { powershell = false } = {}) {
  const text = String(command || "").slice(0, MAX_TEXT);
  const spans = gitSpans(text, powershell, 0);
  const names = new Set();
  let from = 0;
  for (const [start, end] of [...spans, [text.length, text.length]]) {
    for (const part of text.slice(from, start).split(/[\s"'`<>|;,:*?\\/={}$&!#]+/)) {
      if (names.size >= MAX_NAMES) break;
      if (part.length > 200) continue;
      const name = part.replace(/^[([]*\(|^\(+/, "").replace(/[).]+$/, "").toLowerCase();
      if (name.lastIndexOf(".") > 0) names.add(name);
    }
    from = end;
  }
  return { moved: spans.length > 0, names: [...names] };
}

/** Whether a command's names hold this file. */
export const namesFile = (names, file) => names.includes(file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1).toLowerCase());

const BY_PRODUCTS = new Set([
  "log", "out", "err", "tmp", "pid", "pyc",
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "tga", "tif", "tiff", "exr", "hdr", "ico",
  "wav", "ogg", "mp3", "flac", "m4a", "mp4", "mov", "webm", "mkv", "avi",
  "fbx", "glb", "blend", "blend1", "npy", "npz", "bin", "pkl",
]);
/** Logs, images and other media: a build or a script writes them by the hundred, and they are nobody's edit to look out for. */
export const isByProduct = (file) => BY_PRODUCTS.has(file.slice(file.lastIndexOf(".") + 1).toLowerCase());
