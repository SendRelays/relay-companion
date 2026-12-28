// Background copies of large files: an attempt is time-boxed, and the next one
// carries on from the bytes already on disk.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { materializeAttachmentFiles } from "../src/materializer.js";
import { processInboxAttachments, queueInboxAttachments, readInboxJson } from "../src/inbox-work.js";

const body = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7 + (i >> 8)) % 251));
const sha256 = createHash("sha256").update(body).digest("hex");

/** Sends `perAttempt` bytes of what is asked for, then hangs like a slow line. */
async function fileServer(t, { perAttempt = body.length, ranges = true, content = body, respond } = {}) {
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.headers.range || "all");
    if (respond) return respond(res, asked.length);
    const from = ranges ? Number(/bytes=(\d+)-/.exec(req.headers.range || "")?.[1] || 0) : 0;
    const rest = content.subarray(from);
    res.writeHead(from ? 206 : 200, {
      "content-length": rest.length,
      ...(from ? { "content-range": `bytes ${from}-${content.length - 1}/${content.length}` } : {}),
    });
    if (rest.length <= perAttempt) res.end(rest);
    else res.write(rest.subarray(0, perAttempt));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "relay-att-resume-"));
  const previous = process.env.RELAY_HOME;
  process.env.RELAY_HOME = home;
  t.after(() => {
    server.closeAllConnections();
    server.close();
    if (previous === undefined) delete process.env.RELAY_HOME; else process.env.RELAY_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  return { asked, home, url: `http://127.0.0.1:${server.address().port}/file` };
}
const rowFor = (url, extra = {}) => ({ id: "relay_big", attachments: [{ id: "a", name: "film.mp4", bytes: body.length, sha256, ...extra }], attachmentUrls: { a: url } });
const offline = { mintUrl: async () => "", refreshUrls: async () => null };

test("a file that needs more than one attempt arrives whole", async (t) => {
  const files = await fileServer(t, { perAttempt: 130_000 });
  const attempt = () => materializeAttachmentFiles(rowFor(files.url), { ...offline, resume: true, timeoutMs: 400 });
  const first = await attempt();
  assert.equal(first.attachments[0].localPath, undefined);
  assert.equal(first.receivedBytes, 130_000);
  await attempt();
  const last = await attempt();
  assert.deepEqual(files.asked, ["all", "bytes=130000-", "bytes=260000-"]);
  assert.ok(fs.readFileSync(last.attachments[0].localPath).equals(body));
  assert.deepEqual(fs.readdirSync(path.dirname(last.attachments[0].localPath)).filter((f) => /\.(part|tmp)$/.test(f)), []);
});

test("a server without ranges starts again and is not counted as progress", async (t) => {
  const files = await fileServer(t, { perAttempt: 130_000, ranges: false });
  const attempt = () => materializeAttachmentFiles(rowFor(files.url), { ...offline, resume: true, timeoutMs: 300 });
  assert.equal((await attempt()).receivedBytes, 130_000);
  assert.equal((await attempt()).receivedBytes, 0);
});

test("bytes that are not the file that was sent are never used", async (t) => {
  const files = await fileServer(t, { content: Buffer.from(body).fill(1, 10, 20) });
  const lines = [];
  const row = await materializeAttachmentFiles(rowFor(files.url), { ...offline, resume: true, log: (m) => lines.push(m) });
  assert.equal(row.attachments[0].localPath, undefined);
  assert.match(lines[0], /does not match what was sent/);
  assert.equal(row.receivedBytes, 0, "discarded bytes must not bypass the retry delay");
  assert.deepEqual(fs.readdirSync(path.join(files.home, "attachments", "relay_big")), []);
});

test("a click checks the contents even when the length is right", async (t) => {
  const files = await fileServer(t, { content: Buffer.alloc(body.length) });
  const row = await materializeAttachmentFiles(rowFor(files.url), offline);
  assert.equal(row.attachments[0].localPath, undefined);
  assert.deepEqual(fs.readdirSync(path.join(files.home, "attachments", "relay_big")), []);
});

test("a clean but short response stays partial and resumes even without a checksum", async (t) => {
  const files = await fileServer(t, { respond(res, n) {
    if (n === 1) return res.end(body.subarray(0, 1000));
    if (n === 2) {
      res.writeHead(206, { "content-range": `bytes 1000-1999/${body.length}` });
      return res.end(body.subarray(1000, 2000));
    }
    res.writeHead(206, { "content-range": `bytes 2000-${body.length - 1}/${body.length}` });
    res.end(body.subarray(2000));
  } });
  const attempt = () => materializeAttachmentFiles(rowFor(files.url, { sha256: null }), { ...offline, resume: true });
  const first = await attempt();
  assert.equal(first.attachments[0].localPath, undefined);
  assert.equal(first.receivedBytes, 1000);
  const second = await attempt();
  assert.equal(second.attachments[0].localPath, undefined);
  assert.equal(second.receivedBytes, 1000);
  const last = await attempt();
  assert.deepEqual(files.asked, ["all", "bytes=1000-", "bytes=2000-"]);
  assert.deepEqual(fs.readFileSync(last.attachments[0].localPath), body);
});

test("a range for a different total cannot complete a file, even without a checksum", async (t) => {
  const files = await fileServer(t, { respond(res, n) {
    if (n === 1) return res.end(body.subarray(0, 1000));
    res.writeHead(206, { "content-range": `bytes 1000-${body.length - 1}/${body.length + 1}` });
    res.end(Buffer.alloc(body.length - 1000));
  } });
  const attempt = () => materializeAttachmentFiles(rowFor(files.url, { sha256: null }), { ...offline, resume: true });
  await attempt();
  const row = await attempt();
  assert.deepEqual(files.asked, ["all", "bytes=1000-"]);
  assert.equal(row.attachments[0].localPath, undefined);
  assert.equal(row.receivedBytes, 0);
});

test("a failed replacement never returns a stale path or a wrong-sized file", async (t) => {
  const files = await fileServer(t, { content: Buffer.alloc(body.length + 1), perAttempt: Infinity });
  const localPath = path.join(files.home, "old.mp4");
  fs.writeFileSync(localPath, "old");
  const row = await materializeAttachmentFiles(rowFor(files.url, { localPath, sha256: null }), offline);
  assert.equal(row.attachments[0].localPath, undefined);
  assert.equal(fs.readFileSync(localPath, "utf8"), "old");
});

test("a streamed overrun leaves no partial copy to resume", async (t) => {
  const files = await fileServer(t, { respond(res, n) {
    if (n === 1) {
      res.write(body);
      res.end("extra");
    } else res.end(body);
  } });
  const attempt = () => materializeAttachmentFiles(rowFor(files.url, { sha256: null }), { ...offline, resume: true });
  const first = await attempt();
  assert.equal(first.attachments[0].localPath, undefined);
  assert.equal(first.receivedBytes, 0);
  assert.deepEqual(fs.readdirSync(path.join(files.home, "attachments", "relay_big")), []);
  const last = await attempt();
  assert.deepEqual(files.asked, ["all", "all"]);
  assert.deepEqual(fs.readFileSync(last.attachments[0].localPath), body);
});

test("an empty file is fetched and checked, and cannot be replaced with nonempty bytes", async (t) => {
  const files = await fileServer(t, { respond(res, n) { res.end(n === 1 ? "unexpected" : ""); } });
  const row = rowFor(files.url, { bytes: 0, sha256: createHash("sha256").digest("hex") });
  const first = await materializeAttachmentFiles(row, offline);
  assert.equal(first.attachments[0].localPath, undefined);
  const second = await materializeAttachmentFiles(row, offline);
  assert.equal(fs.statSync(second.attachments[0].localPath).size, 0);
  assert.deepEqual(files.asked, ["all", "all"]);
});

test("a fresh link can rescue a corrupt click before the file is opened", async (t) => {
  const files = await fileServer(t, { respond(res, n) { res.end(n === 1 ? Buffer.alloc(body.length) : body); } });
  const row = await materializeAttachmentFiles(rowFor(files.url), {
    ...offline, refreshUrls: async () => ({ a: files.url + "/fresh" }),
  });
  assert.deepEqual(files.asked, ["all", "all"]);
  assert.deepEqual(fs.readFileSync(row.attachments[0].localPath), body);
});

test("a checksum failure after a refresh discards all progress and backs off", async (t) => {
  const files = await fileServer(t, { respond(res, n) {
    if (n === 1) return res.end(body.subarray(0, 1000));
    res.writeHead(206, { "content-range": `bytes 1000-${body.length - 1}/${body.length}` });
    res.end(Buffer.alloc(body.length - 1000));
  } });
  const row = rowFor(files.url);
  const statePath = path.join(files.home, "state.json"), file = path.join(files.home, "work.json");
  fs.writeFileSync(statePath, JSON.stringify({ packets: { [row.id]: row } }));
  queueInboxAttachments({ item: { relayId: row.id }, packet: row }, { scope: "me", file });
  await processInboxAttachments({ scope: "me", file, statePath, now: () => 1000,
    materialize: r => materializeAttachmentFiles(r, {
      ...offline, resume: true, refreshUrls: async () => ({ a: files.url + "/fresh" }),
    }) });
  assert.deepEqual(files.asked, ["all", "bytes=1000-"]);
  assert.deepEqual(fs.readdirSync(path.join(files.home, "attachments", "relay_big")), []);
  assert.equal(readInboxJson(file).jobs[row.id].attempts, 1);
});

test("a resumed file without a recorded length uses the server's total and checks the digest", async (t) => {
  const files = await fileServer(t, { perAttempt: 180_000 });
  const attempt = () => materializeAttachmentFiles(rowFor(files.url, { bytes: undefined }), { ...offline, resume: true, timeoutMs: 400 });
  assert.equal((await attempt()).receivedBytes, 180_000);
  const last = await attempt();
  assert.deepEqual(files.asked, ["all", "bytes=180000-"]);
  assert.equal(last.receivedBytes, body.length - 180_000);
  assert.deepEqual(fs.readFileSync(last.attachments[0].localPath), body);
});

test("a click keeps its own short attempt and leaves nothing behind", async (t) => {
  const files = await fileServer(t, { perAttempt: 1000 });
  const row = await materializeAttachmentFiles(rowFor(files.url), { ...offline, timeoutMs: 200 });
  assert.equal(row.attachments[0].localPath, undefined);
  assert.deepEqual(fs.readdirSync(path.join(files.home, "attachments", "relay_big")), []);
});

test("a file over the copy limit is never asked for, and its job is finished", async (t) => {
  const files = await fileServer(t);
  const row = rowFor(files.url, { bytes: 225_990_936 });
  const statePath = path.join(files.home, "state.json"), file = path.join(files.home, "work.json");
  fs.writeFileSync(statePath, JSON.stringify({ packets: { [row.id]: row } }));
  queueInboxAttachments({ item: { relayId: row.id }, packet: row }, { scope: "me", file });
  await processInboxAttachments({ scope: "me", file, statePath, materialize: (r) => materializeAttachmentFiles(r, { ...offline, resume: true }) });
  assert.deepEqual(files.asked, []);
  assert.deepEqual(readInboxJson(file).jobs, {});
});

test("a large file on its way is tried again soon, uncounted", async (t) => {
  const files = await fileServer(t);
  const row = rowFor(files.url);
  const statePath = path.join(files.home, "state.json"), file = path.join(files.home, "work.json");
  fs.writeFileSync(statePath, JSON.stringify({ packets: { [row.id]: row } }));
  queueInboxAttachments({ item: { relayId: row.id }, packet: row }, { scope: "me", file });
  await processInboxAttachments({ scope: "me", file, statePath, now: () => 1000, materialize: async (r) => ({ ...r, receivedBytes: 5 }) });
  assert.deepEqual(readInboxJson(file).jobs[row.id], { attempts: 0, nextAttemptAt: 6000 });
});
