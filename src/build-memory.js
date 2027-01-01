// How much memory a build uses, so the next one waits only for that much.
//
// The most its processes held at one moment is what counts. On Windows that is
// memory they asked for, not what was in RAM: on a full computer much of a
// compiler is written out to disk, and would look small.

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";

// Listing every process takes Windows about a quarter of a second.
const LOOK_EVERY_MS = 2_000;
const SMALL_BUILD_MS = 5_000;

// These hand the work to a virtual machine or a service, whose memory is not
// in the build's own processes: such a build would look small and is not.
const ELSEWHERE = /^(?:wsl|docker|docker-compose|docker-buildx|podman|buildctl|nerdctl)(?:\.exe)?$/i;

/** Whether a command, or a script it runs, names one of those programs. */
export const namesElsewhere = (text) => /\b(?:wsl|docker|podman|buildctl|nerdctl)\b/i.test(text);

// Memory and swap file not yet promised to a program, in kilobytes.
const WINDOWS_LEFT = "(Get-CimInstance -Query 'SELECT FreeVirtualMemory FROM Win32_OperatingSystem').FreeVirtualMemory";

// One line for each process, its parent, its bytes and its name, then a line with
// a dot and the kilobytes the computer can still promise, swap file included.
// Written straight to the console, so it ends by itself when nobody reads it.
const WINDOWS_LOOK = "$ErrorActionPreference='Stop'; while ($true) { "
  + "foreach ($p in Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,PrivatePageCount,Name FROM Win32_Process') { [Console]::Out.WriteLine(\"$($p.ProcessId) $($p.ParentProcessId) $($p.PrivatePageCount) $($p.Name)\") }; "
  + `[Console]::Out.WriteLine(\". $(${WINDOWS_LEFT})\"); [Console]::Out.Flush(); Start-Sleep -Milliseconds ${LOOK_EVERY_MS} }`;
const LINUX_LOOK = `while ps -axo pid=,ppid=,rss=,comm= && awk '/^(MemAvailable|SwapFree):/ { left += $2 } END { print ".", left }' /proc/meminfo; do sleep ${LOOK_EVERY_MS / 1_000}; done`;

/** What the computer can still promise programs, swap file included. Null when it does not say. */
export async function memoryLeft({ platform = process.platform } = {}) {
  let left = 0;
  try {
    if (platform === "win32") {
      left = Number(await new Promise((resolve, reject) => {
        execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_LEFT], { windowsHide: true, timeout: 20_000 }, (error, out) => (error ? reject(error) : resolve(out)));
      }));
    } else if (platform === "linux") {
      for (const [, amount] of fs.readFileSync("/proc/meminfo", "utf8").matchAll(/^(?:MemAvailable|SwapFree):\s+(\d+)/gm)) left += Number(amount);
    }
  } catch {}
  return left > 0 ? left * 1024 : null;
}

/**
 * Adds up one build's processes, look after look. A process stays the build's
 * after the one that started it has ended.
 */
export function memoryTally(root) {
  let members = new Set([root]);
  let peak = 0;
  let using = 0;
  let elsewhere = false;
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
        if (ELSEWHERE.test(present.get(pid).name || "")) elsewhere = true;
        for (const child of children.get(pid) || []) open.push(child.pid);
      }
      // A list made just before the build started does not have it yet.
      if (found.size) members = found;
      using = total;
      peak = Math.max(peak, total);
    },
    peak: () => peak,
    using: () => using,
    elsewhere: () => elsewhere,
  };
}

/**
 * Watch the build whose first process is `pid`. `stop()` gives the most it
 * used, or null when this computer could not say. `onLook` gets what it holds
 * now, what the computer can still promise, and whether its work has gone to a
 * virtual machine or a service, every couple of seconds.
 */
export function watchMemory(pid, { platform = process.platform, now = Date.now, onLook = () => {} } = {}) {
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
      if (line.startsWith(".")) {
        tally.look(processes);
        processes = [];
        const left = Number(line.slice(1)) * 1024;
        onLook(tally.using(), left > 0 ? left : null, tally.elsewhere());
        continue;
      }
      const [, id, ppid, amount, name] = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s*(.*)$/) || [];
      if (id > 0) processes.push({ pid: Number(id), ppid: Number(ppid), bytes: amount * unit, name });
    }
  });
  return {
    stop() {
      watcher.kill();
      if (tally.elsewhere()) return null;
      // Over before it could be seen: small. Unseen for longer: not known.
      return tally.peak() || (now() - from < SMALL_BUILD_MS ? 0 : null);
    },
  };
}
