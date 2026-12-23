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
async function fileServer(t, { perAttempt = body.length, ranges = true, content = body } = {}) {
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.headers.range || "all");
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
