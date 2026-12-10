"use strict";
// Quit Relay: the background service and the pill stay off until Relay is
// opened on purpose or the computer restarts (Shane, 2026-12-10).
//
// Field case, Sven 2026-12-04 (macOS): Quit wrote the "stopped on purpose"
// mark, closed the pill at once and left both launchd bootouts to a detached
// shell. launchd started the pill again 12 s later, so the pill's own bootout
// never took effect, and nothing recorded that the Quit had failed. Relay then
// ran for days while the mark said it was quit, which kept recovery away from
// a dead background service and stopped every diagnostics upload.
//
// So the pill now hides at once but stays alive until the work is done:
//   1. stop the background service, check it is really gone, retry until it is;
//   2. only then stop the pill's own service, which ends this process; and
//   3. leave with exit 0 whatever happens, which launchd's KeepAlive
//      {SuccessfulExit=false} and systemd's Restart=on-failure never restart.

const DAEMON = { darwin: "work.relay.companion", win32: "Relay Companion Daemon", linux: "work.relay.companion.service" };
const PILL = { darwin: "work.relay.companion.pill", win32: "Relay Companion Pill", linux: "work.relay.companion.pill.service" };

function serviceName(platform, which) {
  return (which === "pill" ? PILL : DAEMON)[platform] || null;
}

/** The command that stops one of Relay's two services. */
function stopServiceCommand({ platform = process.platform, uid = 501, which }) {
  const name = serviceName(platform, which);
  if (!name) return null;
  if (platform === "darwin") return ["/bin/launchctl", ["bootout", `gui/${uid}/${name}`]];
  if (platform === "win32") return ["schtasks.exe", ["/End", "/TN", name]];
  return ["systemctl", ["--user", "stop", name]];
}

// A scheduled task's /End can succeed while the node child it started lives on
// (the tasks launch through a short-lived wrapper; canonical-updater.js stops
// services the same way). Stop this user's Relay daemon processes by command
// line and print each pid stopped: a run that prints none found none left.
const WINDOWS_STOP_DAEMON = [
  "$relaySid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value;",
  "$p=Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {",
  "  $_.CommandLine -and ($_.CommandLine -match '[\\\\/]node_modules[\\\\/]relay-companion[\\\\/]') -and ($_.CommandLine -match '[\\\\/]relay\\.js.*\\bdaemon\\b')",
  "}; foreach($x in $p){ try { $relayOwner=Invoke-CimMethod -InputObject $x -MethodName GetOwnerSid -ErrorAction Stop; if($relayOwner.Sid -eq $relaySid){ Invoke-CimMethod -InputObject $x -MethodName Terminate -ErrorAction Stop | Out-Null; [string]$x.ProcessId } } catch {} }",
].join(" ");

const ok = (result) => Boolean(result) && !result.error && result.status === 0;
const printedPids = (text) => String(text || "").split(/\r?\n/).map((line) => line.trim()).filter((line) => /^\d+$/.test(line));

/**
 * Whether the background service is still there after a stop: still loaded in
 * launchd, still active in systemd, or (Windows) a daemon process survived.
 * Returns { gone, detail }; a query that cannot answer counts as not gone.
 */
async function backgroundServiceGone({ platform, uid, run }) {
  const name = serviceName(platform, "daemon");
  if (platform === "darwin") {
    const result = await run("/bin/launchctl", ["print", `gui/${uid}/${name}`]);
    if (result?.error) return { gone: false, detail: `launchctl print failed: ${result.error.message || result.error}` };
    // `print` answers 0 for a loaded job and 113 ("could not find service") once it is booted out.
    return result.status === 0 ? { gone: false, detail: "still loaded in launchd" } : { gone: true };
  }
  if (platform === "linux") {
    const result = await run("systemctl", ["--user", "is-active", "--quiet", name]);
    if (result?.error) return { gone: false, detail: `systemctl is-active failed: ${result.error.message || result.error}` };
    return result.status === 0 ? { gone: false, detail: "still active in systemd" } : { gone: true };
  }
  const result = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_STOP_DAEMON]);
  if (!ok(result)) return { gone: false, detail: `process query failed: ${String(result?.stderr || result?.error?.message || result?.status).slice(0, 300)}` };
  const stopped = printedPids(result.stdout);
  return stopped.length ? { gone: false, detail: `stopped leftover daemon process ${stopped.join(", ")}` } : { gone: true };
}

/**
 * Stop the background service and keep at it until it is gone. Never throws.
 * Resolves { ok, attempts, detail }.
 */
async function stopBackgroundService({
  platform = process.platform,
  uid = 501,
  run,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = 6,
  waitMs = 2000,
  log = () => {},
} = {}) {
  const command = stopServiceCommand({ platform, uid, which: "daemon" });
  if (!command) return { ok: false, attempts: 0, detail: `unsupported platform ${platform}` };
  let detail = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const stop = await run(command[0], command[1]);
      const check = await backgroundServiceGone({ platform, uid, run });
      if (check.gone) {
        log(`background service stopped (attempt ${attempt})`);
        return { ok: true, attempts: attempt };
      }
      detail = `${check.detail}; stop exit ${stop?.status ?? (stop?.error ? "error" : "unknown")}`;
    } catch (error) {
      detail = error?.message || String(error);
    }
    log(`background service not stopped yet (attempt ${attempt}/${attempts}): ${detail}`);
    if (attempt < attempts) await sleep(waitMs);
  }
  return { ok: false, attempts, detail };
}

module.exports = { DAEMON, PILL, serviceName, stopServiceCommand, backgroundServiceGone, stopBackgroundService, WINDOWS_STOP_DAEMON };
