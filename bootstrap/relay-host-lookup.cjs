"use strict";
// WHEN THIS COMPUTER CANNOT LOOK UP RELAY'S ADDRESS (2026-12-01).
//
// Jonty's Mac could not send for about an hour and a half while Relay was up:
// with NordVPN connected, the operating system's lookup of api.sendrelays.com
// timed out, so every request failed before it was made. Asking a DNS server
// directly answered, and connecting to that address worked in half a second.
// Quitting and reopening the VPN cleared it. Nothing on the computer or the
// server said "DNS": requests read "fetch failed" and the fleet record
// "connection-failed".
//
// So for Relay's own hostnames only, a lookup that fails or takes longer than
// a few seconds is answered another way: DNS over HTTPS (Cloudflare, then
// Google, both addressed by IP so they need no lookup themselves), and failing
// that the addresses that last worked, kept on disk. The connection still goes
// to the hostname: TLS checks Relay's certificate exactly as before, so a
// wrong answer cannot impersonate Relay; it can only fail to connect. Only
// Relay's hostnames are ever sent to those resolvers, and only when the
// computer's own lookup has failed.
//
// Built-ins only: this file is required by both the runtime (src/client.js)
// and bootstrap code that ships without dependencies.
const dns = require("node:dns");
const fs = require("node:fs");
const https = require("node:https");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const SYSTEM_TIMEOUT_MS = 4_000;
const FALLBACK_TIMEOUT_MS = 4_000;
// After the system lookup fails, both are asked at once for this long, so
// every new connection does not wait the full timeout first.
const DEGRADED_MS = 5 * 60_000;
// Saved addresses are a last resort. CloudFront serves every distribution from
// every edge address by SNI, so a month-old address still connects.
const SAVED_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
const SAVED_REFRESH_MS = 60 * 60_000;
const MAX_RESPONSE_BYTES = 64 * 1024;

const RESOLVERS = Object.freeze([
  { source: "cloudflare", url: "https://1.1.1.1/dns-query" },
  { source: "google", url: "https://8.8.8.8/resolve" },
]);

/** Relay's own hostnames: the only names this module ever looks up another way. */
function isRelayHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
  return host === "sendrelays.com" || host.endsWith(".sendrelays.com");
}

function savedAddressesFile(homeDir = os.homedir()) {
  return path.join(homeDir, ".relay", "network", "addresses.json");
}

/** A timed-out system lookup: EAI_AGAIN for every retry rule, marked so it is named as a timeout. */
function lookupTimeoutError(hostname, ms) {
  return Object.assign(new Error(`Looking up ${hostname} timed out after ${ms} ms`), {
    code: "EAI_AGAIN", syscall: "getaddrinfo", hostname, relayDnsTimeout: true,
  });
}

/** "dns-timeout" for a lookup that never answered, "dns-failed" for one that said no. */
function dnsFailureCode(error) {
  for (let current = error, depth = 0; current && depth < 8; depth += 1, current = current.cause) {
    if (current.relayDnsTimeout === true) return "dns-timeout";
  }
  return "dns-failed";
}

/** One DNS-over-HTTPS A query, addressed by IP so it needs no lookup of its own. */
function dohQuery(resolver, hostname, { timeoutMs = FALLBACK_TIMEOUT_MS, get = https.get } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error); else resolve(value);
    };
    let request;
    try {
      request = get(`${resolver.url}?name=${encodeURIComponent(hostname)}&type=A`, { headers: { accept: "application/dns-json" } }, (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          finish(Object.assign(new Error(`${resolver.source} answered HTTP ${response.statusCode}`), { code: "RELAY_DOH_HTTP" }));
          return;
        }
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
          if (body.length > MAX_RESPONSE_BYTES) response.destroy(new Error(`${resolver.source} answer too large`));
        });
        response.on("error", (error) => finish(error));
        response.on("end", () => {
          try {
            const answer = JSON.parse(body);
            const addresses = (Array.isArray(answer?.Answer) ? answer.Answer : [])
              .filter((item) => item && item.type === 1 && net.isIPv4(String(item.data || "")))
              .map((item) => ({ address: String(item.data), family: 4 }));
            if (answer?.Status !== 0 || !addresses.length) throw Object.assign(new Error(`${resolver.source} has no address for ${hostname}`), { code: "ENOTFOUND" });
            finish(null, addresses);
          } catch (error) {
            finish(error);
          }
        });
      });
    } catch (error) {
      finish(error);
      return;
    }
    request.on("error", (error) => finish(error));
    request.setTimeout(timeoutMs, () => request.destroy(Object.assign(new Error(`${resolver.source} did not answer within ${timeoutMs} ms`), { code: "ETIMEDOUT" })));
  });
}

/** The first promise to succeed; rejects with the first error only when all fail. */
function firstSuccess(promises) {
  return new Promise((resolve, reject) => {
    let pending = promises.length;
    const errors = [];
    if (!pending) reject(new Error("nothing to wait for"));
    promises.forEach((promise, index) => promise.then(resolve, (error) => {
      errors[index] = error;
      pending -= 1;
      if (!pending) reject(errors.find(Boolean));
    }));
  });
}

function readSaved(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" && value.hosts && typeof value.hosts === "object" ? value : { schema: 1, hosts: {} };
  } catch {
    return { schema: 1, hosts: {} };
  }
}

function cleanAddresses(list) {
  return (Array.isArray(list) ? list : [])
    .filter((item) => item && net.isIP(String(item.address || "")))
    .slice(0, 8)
    .map((item) => ({ address: String(item.address), family: net.isIP(String(item.address)) }));
}

/**
 * A `lookup` for net/tls/undici that falls back for Relay's hostnames. Every
 * dependency is injectable for tests; the module's default instance is
 * `relayLookup` below.
 */
function createRelayLookup({
  systemLookup = dns.lookup,
  resolvers = RESOLVERS,
  doh = dohQuery,
  savedFile = () => savedAddressesFile(),
  now = Date.now,
  log = (line) => console.warn(line),
  systemTimeoutMs = SYSTEM_TIMEOUT_MS,
  fallbackTimeoutMs = FALLBACK_TIMEOUT_MS,
  degradedMs = DEGRADED_MS,
  record = null,
} = {}) {
  // Where the start and end of a DNS failure are recorded (the daemon passes
  // diagnostics.record through setRecorder), so the fleet history holds the
  // episode even when the backup kept every request working.
  let recorder = record;
  const state = {
    systemFailingSince: 0, lastSystemFailureAt: 0, systemFailureCode: null, lastSystemSuccessAt: 0,
    fallbackSource: null, lastFallbackAt: 0, fallbackFailedAt: 0,
  };

  const fileOf = () => (typeof savedFile === "function" ? savedFile() : savedFile);

  function save(hostname, addresses) {
    try {
      const file = fileOf();
      const saved = readSaved(file);
      const previous = saved.hosts[hostname];
      const list = cleanAddresses(addresses);
      if (!list.length) return;
      const same = previous && JSON.stringify(cleanAddresses(previous.addresses)) === JSON.stringify(list);
      if (same && now() - Number(previous.at || 0) < SAVED_REFRESH_MS) return;
      saved.schema = 1;
      saved.hosts[hostname] = { addresses: list, at: now() };
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(saved), { mode: 0o600 });
      fs.renameSync(temp, file);
    } catch {
      // Saving is a convenience for the next outage; never a reason to fail.
    }
  }

  function savedFor(hostname) {
    const entry = readSaved(fileOf()).hosts[hostname];
    if (!entry || now() - Number(entry.at || 0) > SAVED_MAX_AGE_MS) return null;
    const list = cleanAddresses(entry.addresses);
    return list.length ? list : null;
  }

  function system(hostname, options) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(lookupTimeoutError(hostname, systemTimeoutMs));
      }, systemTimeoutMs);
      // Not unref'd: a caller is awaiting this answer, and this timer is what
      // guarantees it settles even when the system lookup never calls back.
      try {
        systemLookup(hostname, { ...options, all: true }, (error, addresses) => {
          clearTimeout(timer);
          // A late answer still counts: the computer's DNS works again.
          if (!error && Array.isArray(addresses) && addresses.length) systemAnswered(hostname, addresses);
          if (settled) return;
          settled = true;
          if (error) reject(error);
          else if (!Array.isArray(addresses) || !addresses.length) reject(Object.assign(new Error(`No address for ${hostname}`), { code: "ENOTFOUND", hostname }));
          else resolve(addresses);
        });
      } catch (error) {
        clearTimeout(timer);
        settled = true;
        reject(error);
      }
    });
  }

  function systemAnswered(hostname, addresses) {
    const recovered = state.systemFailingSince > 0;
    const recoveredFrom = state.systemFailingSince;
    state.lastSystemSuccessAt = now();
    state.systemFailingSince = 0;
    state.systemFailureCode = null;
    state.fallbackSource = null;
    state.fallbackFailedAt = 0;
    if (recovered) {
      log(`[relay] this computer can look up ${hostname} again`);
      try { recorder?.({ component: "daemon", stage: "dns", outcome: "succeeded", code: null, elapsedMs: state.lastSystemSuccessAt - recoveredFrom }); } catch {}
    }
    save(hostname, addresses);
  }

  function systemFailed(hostname, error) {
    const code = dnsFailureCode(error);
    const first = !state.systemFailingSince;
    state.lastSystemFailureAt = now();
    if (first) state.systemFailingSince = state.lastSystemFailureAt;
    state.systemFailureCode = code;
    if (first) {
      log(`[relay] this computer could not look up ${hostname} (${code === "dns-timeout" ? `timed out after ${systemTimeoutMs} ms` : String(error?.code || "failed")}); `
        + "asking Relay's backup DNS instead. A VPN or DNS filter is a common cause.");
      try { recorder?.({ component: "daemon", stage: "dns", outcome: "failed", code, error }); } catch {}
    }
  }

  async function fallback(hostname) {
    try {
      const addresses = await firstSuccess(resolvers.map((resolver) => doh(resolver, hostname, { timeoutMs: fallbackTimeoutMs })
        .then((list) => ({ list, source: resolver.source }))));
      useFallback(hostname, addresses.source);
      save(hostname, addresses.list);
      return addresses.list;
    } catch (dohError) {
      const saved = savedFor(hostname);
      if (saved) {
        useFallback(hostname, "saved");
        return saved;
      }
      if (!state.fallbackFailedAt) log(`[relay] backup DNS could not look up ${hostname} either (${String(dohError?.code || dohError?.message || "failed")}), and no saved address is recent enough`);
      state.fallbackFailedAt = now();
      throw dohError;
    }
  }

  function useFallback(hostname, source) {
    if (state.fallbackSource !== source) log(`[relay] reaching ${hostname} through ${source === "saved" ? "the address that last worked" : `${source} DNS over HTTPS`}`);
    state.fallbackSource = source;
    state.lastFallbackAt = now();
    state.fallbackFailedAt = 0;
  }

  async function resolveRelayHost(hostname, options) {
    const degraded = state.systemFailingSince > 0 && now() - state.lastSystemFailureAt < degradedMs;
    const systemAttempt = system(hostname, options);
    if (degraded) {
      // Ask both; the first answer wins. The system lookup leaving the
      // degraded state is handled by systemAnswered, whoever wins.
      systemAttempt.catch((error) => systemFailed(hostname, error));
      try {
        return await firstSuccess([systemAttempt, fallback(hostname)]);
      } catch {
        throw await systemAttempt.then(() => null, (error) => error);
      }
    }
    try {
      return await systemAttempt;
    } catch (systemError) {
      // A computer with no network at all fails both ways quickly; only a
      // lookup that failed is worth asking elsewhere.
      if (!/^(ENOTFOUND|EAI_AGAIN|EAI_FAIL|EAI_NODATA|EAI_NONAME|ESERVFAIL|ETIMEOUT|ECONNREFUSED)$/.test(String(systemError?.code || ""))) throw systemError;
      systemFailed(hostname, systemError);
      try {
        return await fallback(hostname);
      } catch {
        throw systemError;
      }
    }
  }

  function lookup(hostname, options, callback) {
    if (typeof options === "function") {
      callback = options;
      options = {};
    }
    const opts = typeof options === "number" ? { family: options } : { ...(options || {}) };
    if (!isRelayHost(hostname) || opts.family === 6) return systemLookup(hostname, opts, callback);
    resolveRelayHost(hostname, opts).then((addresses) => {
      const list = opts.family === 4 ? addresses.filter((item) => item.family === 4) : addresses;
      if (!list.length) throw Object.assign(new Error(`No IPv4 address for ${hostname}`), { code: "ENOTFOUND", hostname });
      if (opts.all) callback(null, list.map((item) => ({ address: item.address, family: item.family })));
      else callback(null, list[0].address, list[0].family);
    }).catch((error) => callback(error));
  }

  /** What telemetry and the pill need, or null while the computer's own lookups work. */
  function status() {
    if (!state.systemFailingSince && !state.fallbackSource) return null;
    const iso = (value) => (value > 0 ? new Date(value).toISOString() : null);
    return {
      systemFailingSince: iso(state.systemFailingSince),
      systemFailureCode: state.systemFailureCode,
      fallbackSource: state.fallbackFailedAt ? null : state.fallbackSource,
      lastFallbackAt: iso(state.lastFallbackAt),
      fallbackFailedAt: iso(state.fallbackFailedAt),
    };
  }

  return { lookup, status, resolve: resolveRelayHost, setRecorder: (fn) => { recorder = typeof fn === "function" ? fn : null; } };
}

const shared = createRelayLookup();

/**
 * What `relay doctor` shows: the computer's own lookup and the backup, each
 * timed, without changing what this process uses.
 */
async function checkRelayHostResolution(hostname, { systemLookup = dns.lookup, resolvers = RESOLVERS, doh = dohQuery,
  timeoutMs = SYSTEM_TIMEOUT_MS, savedFile = savedAddressesFile() } = {}) {
  const timed = async (run) => {
    const started = Date.now();
    try {
      const addresses = await run();
      return { ok: true, ms: Date.now() - started, count: addresses.length };
    } catch (error) {
      return { ok: false, ms: Date.now() - started, code: error?.relayDnsTimeout ? "timed-out" : String(error?.code || error?.message || "failed").slice(0, 60) };
    }
  };
  const system = await timed(() => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(lookupTimeoutError(hostname, timeoutMs)), timeoutMs);
    systemLookup(hostname, { all: true }, (error, addresses) => {
      clearTimeout(timer);
      if (error) reject(error); else resolve(addresses || []);
    });
  }));
  const backups = await Promise.all(resolvers.map(async (resolver) => ({ source: resolver.source, ...(await timed(() => doh(resolver, hostname, { timeoutMs }))) })));
  let saved = null;
  try {
    const entry = readSaved(savedFile).hosts[hostname];
    if (entry) saved = { ageMs: Math.max(0, Date.now() - Number(entry.at || 0)), count: cleanAddresses(entry.addresses).length };
  } catch {}
  return { hostname, system, backups, saved };
}

/** The DNS lines of `relay doctor` for a checkRelayHostResolution result. */
function dnsDoctorLines(check) {
  if (!check || check.skipped) return [];
  if (check.error) return [`  DNS check could not run: ${check.error}`];
  const describe = (result) => (result.ok ? `ok (${result.ms} ms)` : `${result.code} after ${result.ms} ms`);
  const backupOk = check.backups.some((backup) => backup.ok);
  const lines = [`  DNS for ${check.hostname}: ${describe(check.system)}`];
  lines.push(`    backup DNS: ${check.backups.map((backup) => `${backup.source} ${describe(backup)}`).join("; ")}`);
  if (check.saved) lines.push(`    saved address: from ${Math.round(check.saved.ageMs / 3_600_000)} h ago`);
  if (!check.system.ok) {
    lines.push(backupOk || check.saved
      ? "    THIS COMPUTER CANNOT LOOK UP RELAY: Relay reaches it through the backup. A VPN or DNS filter is a common cause; reconnecting the VPN often fixes it."
      : "    THIS COMPUTER CANNOT LOOK UP RELAY, and the backup failed too: check the network, VPN or DNS filter.");
  }
  return lines;
}

module.exports = {
  dnsDoctorLines,
  relayLookup: shared.lookup,
  relayLookupStatus: shared.status,
  setRelayLookupRecorder: shared.setRecorder,
  createRelayLookup,
  checkRelayHostResolution,
  isRelayHost,
  dnsFailureCode,
  dohQuery,
  savedAddressesFile,
  RESOLVERS,
  SYSTEM_TIMEOUT_MS,
};
