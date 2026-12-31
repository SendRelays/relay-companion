import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { startFileDownload, MAX_ATTEMPTS } = require("../overlay/file-download.cjs");
const { fileCardCopy } = require("../overlay/file-card.cjs");

const FILE = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));

// `seen` is the download's updates. The bytes go to a real disk, which a busy
// build machine can keep waiting (2026-12-19, 2026-12-31), so settling lasts
// until the download has stopped, failed or is waiting for its next attempt.
function fakeClock(seen) {
  let now = 0;
  let timers = [];
  let next = 1;
  const settle = async () => {
    const turn = () => new Promise((resolve) => setTimeout(resolve, 3));
    for (let i = 0; i < 8; i++) await turn();
    const giveUpAt = Date.now() + 20_000;
    while (seen.at(-1)?.phase === "downloading" && Date.now() < giveUpAt) await turn();
  };
  return {
    now: () => now,
    setTimeout: (fn, ms) => { const id = next++; timers.push({ at: now + ms, fn, id }); return id; },
    clearTimeout: (id) => { timers = timers.filter((t) => t.id !== id); },
    settle,
    advance: async (ms) => {
      const until = now + ms;
      for (;;) {
        await settle();
        timers.sort((a, b) => a.at - b.at);
        const due = timers[0];
        if (!due || due.at > until) break;
        timers.shift();
        now = due.at;
        due.fn();
      }
      now = until;
      await settle();
    },
  };
}

/** A storage link that honours Range; `plan` says which attempts drop, refuse or have expired. */
function server(plan) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const attempt = requests.length + 1;
    const range = init?.headers?.Range ?? null;
    requests.push({ url, range });
    if (plan.refuse?.includes(attempt)) throw new TypeError("network");
    if (plan.expired?.includes(url)) return { ok: false, status: 403, headers: new Headers(), body: null };
    const start = range ? Number(/bytes=(\d+)-/.exec(range)[1]) : 0;
    const part = FILE.subarray(start);
    const cut = plan.dropAfter?.[attempt];
    const sent = cut === undefined ? part : part.subarray(0, cut);
    let at = 0;
    const body = {
      getReader: () => ({
        read: async () => {
          if (at < sent.length) { const value = sent.subarray(at, at + 100); at += 100; return { done: false, value }; }
          if (cut === undefined) return { done: true, value: undefined };
          throw new TypeError("connection reset");
        },
      }),
    };
    const headers = new Headers({ "content-length": String(part.length) });
    if (range) headers.set("content-range", `bytes ${start}-${FILE.length - 1}/${FILE.length}`);
    return { ok: true, status: range ? 206 : 200, headers, body };
  };
  return { fetchImpl, requests };
}

function folder() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "relay-file-download-"));
}

test("a dropped connection resumes into the part file, and the whole file lands under its own name", async () => {
  const dir = folder();
  const seen = [];
  const clock = fakeClock(seen);
  const { fetchImpl, requests } = server({ dropAfter: { 1: 400 } });
  startFileDownload({
    getUrl: async () => "https://storage/one",
    partPath: path.join(dir, "Relay.apk.part"),
    finalPath: () => path.join(dir, "Relay.apk"),
    expectedBytes: 1000,
    onUpdate: (s) => seen.push(s),
    fetchImpl,
    clock,
  });
  await clock.settle();
  const retrying = seen.at(-1);
  assert.equal(retrying.phase, "retrying");
  assert.equal(retrying.received, 400);
  assert.equal(fileCardCopy({ name: "Relay.apk", bytes: 1000 }, retrying, "computer").status.title, "Connection dropped. Trying again in 3 s");
  await clock.advance(3000);
  const done = seen.at(-1);
  assert.equal(done.phase, "done");
  assert.deepEqual(requests.map((r) => r.range), [null, "bytes=400-"]);
  assert.deepEqual(fs.readFileSync(path.join(dir, "Relay.apk")), FILE);
  assert.equal(fs.existsSync(path.join(dir, "Relay.apk.part")), false);
  assert.equal(done.path, path.join(dir, "Relay.apk"));
});

test("an expired link is minted again and the download carries on", async () => {
  const dir = folder();
  const seen = [];
  const clock = fakeClock(seen);
  const { fetchImpl, requests } = server({ dropAfter: { 1: 300 }, expired: ["https://storage/old"] });
  const links = ["https://storage/old", "https://storage/old", "https://storage/new"];
  const fresh = [];
  startFileDownload({
    getUrl: async (isFresh) => { fresh.push(isFresh); return links.shift(); },
    partPath: path.join(dir, "a.zip.part"),
    finalPath: () => path.join(dir, "a.zip"),
    expectedBytes: 1000,
    onUpdate: (s) => seen.push(s),
    // The first link works until it drops; after that it has expired.
    fetchImpl: async (url, init) => (requests.length === 0 ? server({ dropAfter: { 1: 300 } }).fetchImpl(url, init).then((r) => { requests.push({ url, range: null }); return r; }) : fetchImpl(url, init)),
    clock,
  });
  await clock.advance(60_000);
  assert.equal(seen.at(-1).phase, "done");
  assert.deepEqual(fs.readFileSync(path.join(dir, "a.zip")), FILE);
  assert.ok(fresh.includes(true), "a fresh link was asked for after the 403");
});

test("five failed attempts in a row stop it; resume carries on from the bytes on disk", async () => {
  const dir = folder();
  const seen = [];
  const clock = fakeClock(seen);
  const { fetchImpl, requests } = server({ dropAfter: { 1: 300 }, refuse: [2, 3, 4, 5] });
  const control = startFileDownload({
    getUrl: async () => "https://storage/one",
    partPath: path.join(dir, "b.bin.part"),
    finalPath: () => path.join(dir, "b.bin"),
    expectedBytes: 1000,
    onUpdate: (s) => seen.push(s),
    fetchImpl,
    clock,
  });
  await clock.advance(200_000);
  assert.equal(seen.at(-1).phase, "failed");
  assert.equal(requests.length, MAX_ATTEMPTS);
  assert.equal(fs.statSync(path.join(dir, "b.bin.part")).size, 300);
  control.resume();
  await clock.settle();
  assert.equal(seen.at(-1).phase, "done");
  assert.equal(requests.at(-1).range, "bytes=300-");
  assert.deepEqual(fs.readFileSync(path.join(dir, "b.bin")), FILE);
});

// Unheard, the write stream's error is an uncaught exception, which closes the
// whole desktop app; and the wait for "drain" would never end.
test("a folder that cannot be written fails the download, not the app", async () => {
  const dir = folder();
  const seen = [];
  const clock = fakeClock(seen);
  const partPath = path.join(dir, "c.bin.part");
  fs.mkdirSync(partPath); // opening it for writing fails, as a full or blocked disk does
  const uncaught = [];
  const hear = (error) => uncaught.push(error);
  process.on("uncaughtException", hear);
  startFileDownload({
    getUrl: async () => "https://storage/one",
    partPath,
    finalPath: () => path.join(dir, "c.bin"),
    expectedBytes: 1000,
    onUpdate: (s) => seen.push(s),
    fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers({ "content-length": "1000" }), body: new Response(FILE).body }),
    clock,
  });
  await clock.settle();
  process.off("uncaughtException", hear);
  assert.deepEqual(uncaught, []);
  assert.equal(seen.at(-1).phase, "failed");
});
