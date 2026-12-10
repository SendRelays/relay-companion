import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { hashFile, uploadLocalFile } from "../skill/relay/scripts/relay-upload.mjs";

/** A stand-in for storage: keeps each PUT body by path, fails the paths it is told to. */
async function fakeStorage({ failOnce = new Set(), refuse = new Set() } = {}) {
  const bodies = new Map();
  const puts = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const path = req.url;
      puts.push({ path, contentLength: req.headers["content-length"], signed: req.headers["x-signed"] });
      if (refuse.has(path)) { res.writeHead(403); return res.end("expired"); }
      if (failOnce.has(path)) { failOnce.delete(path); res.writeHead(500); return res.end("busy"); }
      bodies.set(path, Buffer.concat(chunks));
      res.writeHead(200, { etag: `"etag-${path.slice(1)}"` });
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, bodies, puts, close: () => new Promise((resolve) => server.close(resolve)) };
}

const soon = () => new Date(Date.now() + 15 * 60_000).toISOString();

test("a multipart upload signs the parts it was not given, retries a failed part and completes in order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "relay-upload-"));
  const storage = await fakeStorage({ failOnce: new Set(["/part-3"]) });
  try {
    const file = join(dir, "big.bin");
    const bytes = randomBytes(4500);
    writeFileSync(file, bytes);
    const partBytes = 1000;
    const signedPart = (partNumber) => ({
      url: `${storage.base}/part-${partNumber}`,
      method: "PUT",
      headers: { "x-signed": "yes" },
      expiresAt: soon(),
      partNumber,
      offset: (partNumber - 1) * partBytes,
      bytes: Math.min(partBytes, bytes.length - (partNumber - 1) * partBytes),
    });
    const calls = { signParts: [], complete: [], abort: 0 };
    const api = {
      start: async (body) => {
        assert.equal(body.bytes, 4500);
        assert.equal(body.sha256, await hashFile(file));
        // Only the first two parts come signed with the start.
        return { uploadId: "upl_1", strategy: "multipart", multipart: { partBytes, partCount: 5, parts: [signedPart(1), signedPart(2)] }, keptFor: "indefinitely" };
      },
      signParts: async (uploadId, partNumbers) => {
        calls.signParts.push(partNumbers);
        return { parts: partNumbers.map(signedPart) };
      },
      complete: async (uploadId, body) => { calls.complete.push(body); return { uploadId, bytes: 4500 }; },
      abort: async () => { calls.abort += 1; },
    };

    const uploadId = await uploadLocalFile(api, { filePath: file, name: "big.bin", contentType: "application/octet-stream", bytes: 4500, sha256: await hashFile(file) });

    assert.equal(uploadId, "upl_1");
    assert.equal(calls.abort, 0);
    assert.ok(calls.signParts.length >= 1, "unsigned parts are signed on demand");
    assert.deepEqual(calls.complete, [{ parts: [1, 2, 3, 4, 5].map((n) => ({ partNumber: n, etag: `"etag-part-${n}"` })) }]);
    const reassembled = Buffer.concat([1, 2, 3, 4, 5].map((n) => storage.bodies.get(`/part-${n}`)));
    assert.ok(reassembled.equals(bytes), "every byte lands in its part");
    assert.equal(storage.puts.filter((put) => put.path === "/part-3").length, 2, "the failed part is retried once");
    assert.ok(storage.puts.every((put) => put.signed === "yes"), "the signed headers are sent");
    assert.equal(storage.puts.find((put) => put.path === "/part-5").contentLength, "500", "the last part is the remainder");
  } finally {
    await storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a refused single upload is abandoned at once and the upload is aborted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "relay-upload-"));
  const storage = await fakeStorage({ refuse: new Set(["/single"]) });
  try {
    const file = join(dir, "doc.pdf");
    writeFileSync(file, Buffer.alloc(2048, 7));
    let aborted = 0;
    const api = {
      start: async () => ({ uploadId: "upl_2", strategy: "single", single: { url: `${storage.base}/single`, method: "PUT", headers: {}, expiresAt: soon() }, keptFor: "indefinitely" }),
      signParts: async () => assert.fail("a single upload signs no parts"),
      complete: async () => assert.fail("a refused upload is never completed"),
      abort: async (uploadId) => { assert.equal(uploadId, "upl_2"); aborted += 1; },
    };
    await assert.rejects(
      () => uploadLocalFile(api, { filePath: file, name: "doc.pdf", contentType: "application/pdf", bytes: 2048 }),
      (error) => {
        assert.equal(error.code, "attachment_upload_failed");
        assert.match(error.message, /Nothing was sent/);
        return true;
      },
    );
    assert.equal(aborted, 1);
    assert.equal(storage.puts.length, 1, "a 403 is not retried against the same URL");
  } finally {
    await storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
