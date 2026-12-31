import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fetchAttachments } from "../src/fetch-attachments.js";
import { materializeAttachmentFiles } from "../src/materializer.js";

const require = createRequire(import.meta.url);
const { cutFileName } = require("../src/file-name.cjs");
const { sanitizeDownloadFileName } = require("../overlay/attachment-downloads.cjs");

// Image makers name a file after the whole prompt.
const NAME = `Lighthouse 2026-03-01 - ${"A watercolour of a lighthouse at dusk with a small red boat. ".repeat(4)}.png`;

test("a file with a very long name is saved with its extension, wherever Relay saves it", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "relay-long-names-"));
  const previous = process.env.RELAY_HOME;
  process.env.RELAY_HOME = home;
  const server = http.createServer((_request, response) => response.end("bytes")).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => {
    server.close();
    if (previous === undefined) delete process.env.RELAY_HOME; else process.env.RELAY_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}/file`;

  const fetched = await fetchAttachments({ fileDownload: async () => ({ file: { filename: NAME, sizeBytes: 5 }, downloadUrl: url }) }, ["file_1"], { root: home });
  assert.equal(path.extname(fetched.files[0].localPath), ".png", "the file an agent asked for");

  const row = await materializeAttachmentFiles({ id: "relay_1", attachments: [{ id: "att_1", name: NAME, bytes: 5 }], attachmentUrls: { att_1: url } }, { mintUrl: null, refreshUrls: null });
  assert.equal(path.extname(row.attachments[0].localPath), ".png", "the copy the app keeps");

  assert.equal(path.extname(sanitizeDownloadFileName(NAME)), ".png", "the copy saved to Downloads");
});

test("a name is cut in front of its extension", () => {
  assert.equal(cutFileName("report.pdf", 20), "report.pdf");
  assert.equal(cutFileName(`${"r".repeat(40)}.pdf`, 20), `${"r".repeat(16)}.pdf`);
  assert.equal(cutFileName("n".repeat(40), 20), "n".repeat(20));
  assert.equal(cutFileName(`fifteen letters. and more.txt`, 20), "fifteen letters.txt");
  assert.equal(cutFileName(`${"a".repeat(15)}😀${"b".repeat(9)}.txt`, 20), `${"a".repeat(15)}.txt`);
});
