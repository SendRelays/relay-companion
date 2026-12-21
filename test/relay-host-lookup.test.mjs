import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { connectionFailureCode } from "../src/connection-health.js";

const require = createRequire(import.meta.url);
const lookupModule = require("../bootstrap/relay-host-lookup.cjs");
const diagnostics = require("../bootstrap/diagnostics.cjs");
const liveness = require("../src/pill-liveness.cjs");
const { createRelayLookup, isRelayHost, dnsDoctorLines } = lookupModule;

const HOST = "api.sendrelays.com";
// Only a lookup that hangs gets a short limit. One that answers keeps the
// app's own, or a pause on a busy build machine reads as a DNS timeout.
const HANG_LIMIT_MS = 40;
const hang = () => {};
const answers = (address) => (hostname, options, callback) => setImmediate(() => callback(null, [{ address, family: 4 }]));
const fails = (code) => (hostname, options, callback) => setImmediate(() => callback(Object.assign(new Error(`getaddrinfo ${code} ${hostname}`), { code })));
const dohAnswers = (address) => async () => [{ address, family: 4 }];
const dohFails = async () => { throw Object.assign(new Error("no route"), { code: "ENETUNREACH" }); };

function savedFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "relay-dns-")), ".relay", "network", "addresses.json");
}

function make(overrides = {}) {
  const logs = [];
  const events = [];
  const instance = createRelayLookup({
    savedFile: savedFile(), log: (line) => logs.push(line), record: (event) => events.push(event),
    ...(overrides.systemLookup === hang ? { systemTimeoutMs: HANG_LIMIT_MS } : {}), ...overrides,
  });
  const lookup = (hostname, options = {}) => new Promise((resolve, reject) => {
    instance.lookup(hostname, options, (error, address, family) => (error ? reject(error) : resolve(options.all ? address : { address, family })));
  });
  return { instance, lookup, logs, events };
}

test("only Relay's own hostnames are ever looked up another way", () => {
  assert.equal(isRelayHost("api.sendrelays.com"), true);
  assert.equal(isRelayHost("SendRelays.com."), true);
  assert.equal(isRelayHost("dev-api.sendrelays.com"), true);
  assert.equal(isRelayHost("sendrelays.com.evil.example"), false);
  assert.equal(isRelayHost("registry.npmjs.org"), false);
});

test("a working system lookup is used as is, and its answer is saved", async () => {
  const file = savedFile();
  let asked = 0;
  const { lookup, instance } = make({ systemLookup: answers("203.0.113.7"), savedFile: file, doh: async () => { asked += 1; return []; } });
  assert.deepEqual(await lookup(HOST), { address: "203.0.113.7", family: 4 });
  assert.deepEqual(await lookup(HOST, { all: true }), [{ address: "203.0.113.7", family: 4 }]);
  assert.equal(asked, 0, "backup DNS is never asked while the computer's own works");
  assert.equal(instance.status(), null);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).hosts[HOST].addresses[0].address, "203.0.113.7");
});

test("another host fails exactly as the system says, with no backup", async () => {
  let asked = 0;
  const { lookup } = make({ systemLookup: fails("ENOTFOUND"), doh: async () => { asked += 1; return [{ address: "1.2.3.4", family: 4 }]; } });
  await assert.rejects(lookup("example.com"), { code: "ENOTFOUND" });
  assert.equal(asked, 0);
});

test("Jonty, 2026-12-01: a hung system lookup is answered by DNS over HTTPS", async () => {
  const { lookup, instance, logs, events } = make({ systemLookup: hang, doh: dohAnswers("198.51.100.4") });
  assert.deepEqual(await lookup(HOST), { address: "198.51.100.4", family: 4 });
  const status = instance.status();
  assert.equal(status.systemFailureCode, "dns-timeout");
  assert.equal(status.fallbackSource, "cloudflare");
  assert.ok(status.systemFailingSince && status.lastFallbackAt);
  assert.match(logs.join("\n"), /could not look up api\.sendrelays\.com \(timed out after 40 ms\).*VPN/);
  assert.deepEqual(events.map((e) => `${e.stage}:${e.outcome}:${e.code}`), ["dns:failed:dns-timeout"], "the episode is recorded once");
});

test("while degraded, a new connection does not wait for the system lookup to time out again", async () => {
  const { lookup } = make({ systemLookup: hang, doh: dohAnswers("198.51.100.4"), systemTimeoutMs: 400 });
  let started = Date.now();
  await lookup(HOST);
  assert.ok(Date.now() - started >= 380, "the first lookup waits for the system");
  started = Date.now();
  await lookup(HOST);
  assert.ok(Date.now() - started < 200, "the next one takes the backup at once");
});

test("when backup DNS is blocked too, the address that last worked is used", async () => {
  const file = savedFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema: 1, hosts: { [HOST]: { addresses: [{ address: "192.0.2.9", family: 4 }], at: Date.now() - 86_400_000 } } }));
  const { lookup, instance } = make({ systemLookup: fails("ENOTFOUND"), doh: dohFails, savedFile: file });
  assert.deepEqual(await lookup(HOST), { address: "192.0.2.9", family: 4 });
  assert.equal(instance.status().fallbackSource, "saved");
  assert.equal(instance.status().systemFailureCode, "dns-failed");
});

test("a saved address older than a month is not trusted", async () => {
  const file = savedFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema: 1, hosts: { [HOST]: { addresses: [{ address: "192.0.2.9", family: 4 }], at: Date.now() - 31 * 86_400_000 } } }));
  const { lookup } = make({ systemLookup: fails("ENOTFOUND"), doh: dohFails, savedFile: file });
  await assert.rejects(lookup(HOST), { code: "ENOTFOUND" });
});

test("when everything fails, the error still reads as DNS everywhere it is classified", async () => {
  const { lookup, instance } = make({ systemLookup: hang, doh: dohFails });
  const error = await lookup(HOST).then(() => null, (e) => e);
  assert.equal(error.code, "EAI_AGAIN", "every existing retry and outbox rule treats it as the network");
  const fetchFailed = Object.assign(new TypeError("fetch failed"), { cause: error });
  assert.equal(connectionFailureCode(fetchFailed), "dns-timeout");
  assert.equal(diagnostics.errorCode(fetchFailed), "dns-timeout");
  assert.ok(instance.status().fallbackFailedAt);
  assert.equal(instance.status().fallbackSource, null);
});

test("the computer's DNS coming back ends the episode, and says how long it lasted", async () => {
  let broken = true;
  const systemLookup = (hostname, options, callback) => (broken ? fails("EAI_AGAIN")(hostname, options, callback) : answers("203.0.113.7")(hostname, options, callback));
  const { lookup, instance, events } = make({ systemLookup, doh: dohAnswers("198.51.100.4") });
  await lookup(HOST);
  broken = false;
  // Degraded: both are asked; the system's answer ends it whichever wins.
  await lookup(HOST);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(instance.status(), null);
  assert.deepEqual(events.map((e) => `${e.stage}:${e.outcome}`), ["dns:failed", "dns:succeeded"]);
  assert.equal(typeof events[1].elapsedMs, "number");
});

test("undici connects through the fallback when the system lookup hangs", async () => {
  const { Agent, fetch } = await import("undici");
  const server = http.createServer((request, response) => response.end(JSON.stringify({ host: request.headers.host })));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const { instance } = make({ systemLookup: hang, doh: dohAnswers("127.0.0.1") });
  const agent = new Agent({ connect: { lookup: instance.lookup } });
  try {
    const response = await fetch(`http://${HOST}:${port}/ready`, { dispatcher: agent });
    assert.deepEqual(await response.json(), { host: `${HOST}:${port}` }, "the request still names Relay's host");
  } finally {
    await agent.close();
    server.close();
  }
});

test("the diagnostics recorder names a DNS failure hidden behind 'fetch failed'", () => {
  const enotfound = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND api.sendrelays.com"), { code: "ENOTFOUND" }) });
  assert.equal(diagnostics.errorCode(enotfound), "dns-failed");
  const connectTimeout = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" }) });
  assert.equal(diagnostics.errorCode(connectTimeout), "timeout");
  assert.equal(diagnostics.errorCode(new TypeError("fetch failed")), "connection-failed", "no cause: as before");
  assert.equal(diagnostics.errorCode("dns-timeout"), "dns-timeout");
});

test("a connection outage of 15 minutes asks for the service logs; a shorter one does not", () => {
  const outage = (elapsedMs) => ({ outcome: "failed", component: "daemon", stage: "connection", code: "dns-timeout", elapsedMs });
  assert.equal(diagnostics.seriousFailure(outage(60_000)), false);
  assert.equal(diagnostics.seriousFailure(outage(15 * 60_000)), true);
  assert.equal(diagnostics.seriousFailure({ outcome: "failed", component: "daemon", stage: "dns", code: "dns-timeout" }), false);
});

test("the pill names DNS when that is why Relay is unreachable", () => {
  const now = 10_000_000;
  const transport = (code) => ({ failingSince: now - 600_000, lastSuccessAt: 0, lastFailureCode: code });
  assert.equal(liveness.pillConnectivityDecision({ transport: transport("dns-timeout"), now }).reason, "dns");
  assert.equal(liveness.pillConnectivityDecision({ transport: transport("dns-failed"), now }).reason, "dns");
  assert.equal(liveness.pillConnectivityDecision({ transport: transport("timeout"), now }).reason, "unreachable");
  assert.equal(liveness.pillConnectivityDecision({ transport: transport("dns-timeout"), now, osOnline: false }).state, "offline");
});

test("relay doctor says when the computer cannot look Relay up, and whether the backup can", () => {
  const healthy = dnsDoctorLines({ hostname: HOST, system: { ok: true, ms: 12 }, backups: [{ source: "cloudflare", ok: true, ms: 20 }], saved: null });
  assert.equal(healthy[0], `  DNS for ${HOST}: ok (12 ms)`);
  assert.ok(!healthy.some((line) => /CANNOT/.test(line)));
  const covered = dnsDoctorLines({ hostname: HOST, system: { ok: false, ms: 4000, code: "timed-out" },
    backups: [{ source: "cloudflare", ok: true, ms: 20 }, { source: "google", ok: false, ms: 4000, code: "ETIMEDOUT" }], saved: { ageMs: 7_200_000, count: 4 } });
  assert.match(covered.join("\n"), /timed-out after 4000 ms[\s\S]*cloudflare ok \(20 ms\); google ETIMEDOUT[\s\S]*from 2 h ago[\s\S]*Relay reaches it through the backup.*VPN/);
  const down = dnsDoctorLines({ hostname: HOST, system: { ok: false, ms: 5, code: "ENOTFOUND" }, backups: [{ source: "cloudflare", ok: false, ms: 5, code: "ENETUNREACH" }], saved: null });
  assert.match(down.at(-1), /backup failed too/);
});
