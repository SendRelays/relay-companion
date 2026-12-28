// How much memory a build uses, so the next one waits only for that much.
//
// The most its processes held at one moment is what counts. On Windows that is
// memory they asked for, not what was in RAM: on a full computer much of a
// compiler is written out to disk, and would look small.

import { spawn } from "node:child_process";

// Listing every process takes Windows about a quarter of a second.
const LOOK_EVERY_MS = 2_000;
const SMALL_BUILD_MS = 5_000;

// One line for each process, its parent and its bytes, then a line with a dot.
// Written straight to the console, so it ends by itself when nobody reads it.
const WINDOWS_LOOK = "$ErrorActionPreference='Stop'; while ($true) { "
  + "foreach ($p in Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,PrivatePageCount FROM Win32_Process') { [Console]::Out.WriteLine(\"$($p.ProcessId) $($p.ParentProcessId) $($p.PrivatePageCount)\") }; "
  + `[Console]::Out.WriteLine('.'); [Console]::Out.Flush(); Start-Sleep -Milliseconds ${LOOK_EVERY_MS} }`;
const LINUX_LOOK = `while ps -axo pid=,ppid=,rss= && echo .; do sleep ${LOOK_EVERY_MS / 1_000}; done`;

/**
 * Adds up one build's processes, look after look. A process stays the build's
 * after the one that started it has ended.
 */
export function memoryTally(root) {
  let members = new Set([root]);
  let peak = 0;
  return {
    look(processes) {
      const children = Map.groupBy(processes, (one) => one.ppid);
      const present = new Map(processes.map((one) => [one.pid, one]));
      const found = new Set();
      const open = [...members].filter((pid) => present.has(pid));
      let total = 0;
      while (open.length) {
        const pid = open.pop();
        if (found.has(pid)) continue;
        found.add(pid);
        total += present.get(pid).bytes;
        for (const child of children.get(pid) || []) open.push(child.pid);
      }
      // A list made just before the build started does not have it yet.
      if (found.size) members = found;
      peak = Math.max(peak, total);
    },
    peak: () => peak,
  };
}

/**
 * Watch the build whose first process is `pid`. `stop()` gives the most it
 * used, or null when this computer could not say.
 */
export function watchMemory(pid, { platform = process.platform, now = Date.now } = {}) {
  // macOS builds do not wait for memory, so there is nothing to know.
  if (platform !== "win32" && platform !== "linux") return { stop: () => null };
  const tally = memoryTally(pid);
  const from = now();
  const unit = platform === "win32" ? 1 : 1024;
  let text = "";
  let processes = [];
  const watcher = platform === "win32"
    ? spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_LOOK], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true })
    : spawn("/bin/sh", ["-c", LINUX_LOOK], { stdio: ["ignore", "pipe", "ignore"] });
  // Without it the build still runs; its memory is just not known.
  watcher.once("error", () => {});
  watcher.stdout.on("data", (chunk) => {
    const lines = (text + chunk).split(/\r?\n/);
    text = lines.pop();
    for (const line of lines) {
      if (line.trim() === ".") {
        tally.look(processes);
        processes = [];
        continue;
      }
      const [id, ppid, amount] = line.trim().split(/\s+/).map(Number);
      if (id > 0 && amount >= 0) processes.push({ pid: id, ppid, bytes: amount * unit });
    }
  });
  return {
    stop() {
      watcher.kill();
      // Over before it could be seen: small. Unseen for longer: not known.
      return tally.peak() || (now() - from < SMALL_BUILD_MS ? 0 : null);
    },
  };
}
