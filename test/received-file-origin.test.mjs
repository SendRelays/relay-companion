// A file someone sent is marked as from the internet before Windows is asked
// to open it or it lands in Downloads, so Windows gives its own warning before
// a program or script in a Relay runs. The person's own files are not marked.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const downloads = require("../overlay/attachment-downloads.cjs");
const main = fs.readFileSync(new URL("../overlay/main.cjs", import.meta.url), "utf8");
const between = (from, to) => main.slice(main.indexOf(from), main.indexOf(to, main.indexOf(from)));

function harness(t, { received }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-origin-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, "store.bat");
  fs.writeFileSync(target, "@echo off\r\n");
  const events = [];
  const fake = { ...downloads, markFromInternet: (file) => events.push(`mark ${path.basename(file)}`) };
  let finish;
  const context = vm.createContext({
    process: { env: {} }, console, fs, path, Set, Map, Promise, Buffer, URL,
    require: (id) => id === "./attachment-downloads.cjs" ? fake
      : id === "./file-download.cjs" ? { startFileDownload: (options) => { finish = options.onUpdate; return { snapshot: () => ({ phase: "downloading" }) }; } }
      : require(id),
    resolveRelayAttachment: async () => ({ ok: true, target, attachment: { name: "setup.bat" }, ...(received ? { received: true } : {}) }),
    relayDownloadsRoot: () => path.join(root, "Downloads"),
    safeAttachmentId: String, randomUUID: () => "0123456789",
    shell: { openPath: async (file) => { events.push(`open ${path.basename(file)}`); return ""; }, showItemInFolder: (file) => events.push(`show ${path.basename(file)}`) },
    win: null,
  });
  vm.runInContext(between("async function openRelayAttachment(", "function lockedHtmlPreviewDocument("), context);
  vm.runInContext(between("async function revealRelayAttachment(", "async function copyRelayAttachmentImage("), context);
  vm.runInContext(between("function copyWithProgress(", "function reportAttachmentDownload("), context);
  return { context, events, finish: (snapshot) => finish(snapshot) };
}

test("a received file is marked before it is opened, shown or saved", async (t) => {
  const { context, events, finish } = harness(t, { received: true });
  await context.openRelayAttachment("relay_1", "att_1");
  await context.revealRelayAttachment("relay_1", "att_1");
  await context.downloadRelayAttachments([{ relayId: "relay_1", attachmentId: "att_1" }]);
  await context.relayFileDownloadAction("start", "relay_1", "att_1", { name: "setup.bat", bytes: 11 });
  finish({ phase: "downloading" });
  finish({ phase: "done", path: "saved.bat" });
  assert.deepEqual(events, ["mark store.bat", "open store.bat", "mark store.bat", "show store.bat", "mark setup.bat", "show setup.bat", "mark saved.bat"]);
});

test("a file of your own is not", async (t) => {
  const { context, events } = harness(t, { received: false });
  await context.openRelayAttachment("outbox:1", "file-0");
  await context.downloadRelayAttachments([{ relayId: "outbox:1", attachmentId: "file-0" }]);
  assert.deepEqual(events, ["open store.bat", "show setup.bat"]);
});

test("the mark is the one Windows reads, and leaves the file as it was", { skip: process.platform !== "win32" && "Windows only" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-origin-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "setup.bat");
  fs.writeFileSync(file, "@echo off\r\n");
  downloads.markFromInternet(file);
  assert.match(fs.readFileSync(`${file}:Zone.Identifier`, "utf8"), /^\[ZoneTransfer\]\r\nZoneId=3/);
  assert.equal(fs.readFileSync(file, "utf8"), "@echo off\r\n");
  assert.deepEqual(fs.readdirSync(dir), ["setup.bat"]);
});

test("elsewhere nothing is written beside the file", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-origin-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  downloads.markFromInternet(path.join(dir, "setup.sh"), "linux");
  assert.deepEqual(fs.readdirSync(dir), []);
});
