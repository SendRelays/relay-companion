import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { prepareAgentAttachments, prepareOrdinaryRelayAttachments } from "../src/attachments.js";
import { timeoutForAttachments } from "../src/client.js";

function withTempFile(name, bytes, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-att-"));
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes);
  return Promise.resolve(fn(file, dir)).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

test("legitimate work files attach (Keynote .key, .pem cert, credentials doc)", async () => {
  for (const name of ["quarterly-review.key", "server-cert.pem", "credentials.pdf", "notes.md"]) {
    await withTempFile(name, "hello", async (file) => {
      const out = await prepareOrdinaryRelayAttachments({ files: [file], idempotencyKey: "k" });
      assert.equal(out.length, 1, `${name} should attach`);
      assert.equal(out[0].name, name);
    });
  }
});

test("secret-looking files are skipped, not attached", async () => {
  for (const name of ["id_rsa", ".env", "credentials.json", ".netrc"]) {
    await withTempFile(name, "secret", async (file) => {
      const out = await prepareOrdinaryRelayAttachments({ files: [file], idempotencyKey: "k" });
      assert.equal(out.length, 0, `${name} should be refused`);
    });
  }
});

test("a secret file among legit ones skips only the secret (batch not failed)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-att-"));
  try {
    const good = path.join(dir, "deck.key");
    const bad = path.join(dir, "id_ed25519");
    fs.writeFileSync(good, "deck");
    fs.writeFileSync(bad, "key");
    const out = await prepareOrdinaryRelayAttachments({ files: [good, bad], idempotencyKey: "k" });
    assert.equal(out.length, 1);
    assert.equal(out[0].name, "deck.key");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a link to a place that holds keys is refused like the place itself", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-att-"));
  try {
    const keys = path.join(root, "person", ".aws");
    const notes = path.join(root, "notes");
    const project = path.join(root, "project");
    for (const dir of [keys, notes, project]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(keys, "config"), "key");
    fs.writeFileSync(path.join(notes, "plan.md"), "plan");
    // A folder link needs no special rights on Windows, where a file link does.
    fs.symlinkSync(keys, path.join(project, "docs"), "junction");
    fs.symlinkSync(notes, path.join(project, "notes"), "junction");
    const send = (file) => prepareAgentAttachments({ files: [path.join(project, file)], idempotencyKey: "k" });
    await assert.rejects(() => send("docs/config"), /Nothing was sent: Relay does not attach files that usually hold passwords or keys/);
    assert.equal((await send("notes/plan.md"))[0].name, "plan.md", "an ordinary link still attaches");
    await assert.rejects(() => send("gone.md"), /ENOENT/, "a missing file is still named as missing");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an oversize attachment is rejected by the cap", async () => {
  const prev = process.env.RELAY_ATTACHMENT_MAX_BYTES;
  process.env.RELAY_ATTACHMENT_MAX_BYTES = "8";
  try {
    await withTempFile("big.txt", "0123456789", async (file) => {
      await assert.rejects(
        () => prepareOrdinaryRelayAttachments({ files: [file], idempotencyKey: "k" }),
        /over the .* limit/i,
      );
    });
  } finally {
    if (prev === undefined) delete process.env.RELAY_ATTACHMENT_MAX_BYTES;
    else process.env.RELAY_ATTACHMENT_MAX_BYTES = prev;
  }
});

test("common video formats keep playable MIME types", async () => {
  for (const [name, contentType] of [
    ["clip.mp4", "video/mp4"],
    ["clip.mov", "video/quicktime"],
    ["clip.webm", "video/webm"],
  ]) {
    await withTempFile(name, "video bytes", async (file) => {
      const [attachment] = await prepareOrdinaryRelayAttachments({ files: [file], idempotencyKey: `video-${name}` });
      assert.equal(attachment.contentType, contentType);
    });
  }
});

test("the app's trusted outbox spool can send while arbitrary .relay paths stay blocked", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-att-"));
  const spool = path.join(dir, ".relay", "outbox-files");
  const file = path.join(spool, "0-photo.png");
  fs.mkdirSync(spool, { recursive: true });
  fs.writeFileSync(file, "image bytes");
  try {
    const refused = await prepareOrdinaryRelayAttachments({ files: [file], idempotencyKey: "blocked" });
    assert.equal(refused.length, 0);
    const prepared = await prepareOrdinaryRelayAttachments({
      files: [{ path: file, name: "photo.png" }],
      idempotencyKey: "trusted",
      trustedLocalRoot: spool,
    });
    assert.equal(prepared.length, 1);
    assert.equal(prepared[0].name, "photo.png");
    assert.equal(prepared[0].contentType, "image/png");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a path attachment that revises an earlier file carries the earlier fileId to the send", async () => {
  await withTempFile("plan.md", "v2", async (file) => {
    const out = await prepareOrdinaryRelayAttachments({
      attachments: [{ path: file, revises: " att_earlier " }],
      files: [file],
      idempotencyKey: "k",
    });
    assert.equal(out.length, 2);
    // Plain file paths come first, then attachment items.
    assert.equal(Object.hasOwn(out[0], "revises"), false, "a plain file path revises nothing");
    assert.equal(out[1].revises, "att_earlier", "the attachment item keeps its revises, trimmed");
  });
});

test("an agent's send stops and names a file that will not travel, instead of leaving it out", async () => {
  await withTempFile(".env.local", "secret", async (file, dir) => {
    const good = path.join(dir, "notes.md");
    fs.writeFileSync(good, "notes");
    await assert.rejects(() => prepareAgentAttachments({ files: [good, file], idempotencyKey: "k" }), (error) => {
      assert.match(error.message, /^Nothing was sent/);
      assert.ok(error.message.includes(file));
      assert.ok(!error.message.includes(good));
      return true;
    });
    // Nor can the call itself vouch for the folder.
    await assert.rejects(() => prepareAgentAttachments({ files: [file], trustedLocalRoot: dir, idempotencyKey: "k" }), /Nothing was sent/);
    await assert.rejects(() => prepareAgentAttachments({ attachments: [{ path: file }], idempotencyKey: "k" }), /Nothing was sent/);
  });
});

test("the example copy of a settings file is made to be shared", async () => {
  for (const name of [".env.example", ".env.sample", ".env.template", ".env.production.example"]) {
    await withTempFile(name, "KEY=", async (file) => {
      assert.equal((await prepareAgentAttachments({ files: [file], idempotencyKey: "k" }))[0]?.name, name);
    });
  }
  for (const name of [".env.production", ".env.production.local", ".env.example.local", ".env.prod2"]) {
    await withTempFile(name, "KEY=1", async (file) => {
      await assert.rejects(() => prepareAgentAttachments({ files: [file], idempotencyKey: "k" }), /Nothing was sent/, name);
    });
  }
});

test("files given as text are read as the list they are, and anything else is refused, never ignored", async () => {
  await withTempFile("notes.md", "notes", async (file) => {
    for (const files of [[file], JSON.stringify([file]), file]) {
      assert.deepEqual((await prepareAgentAttachments({ files, idempotencyKey: "k" })).map((item) => item.name), ["notes.md"]);
    }
    for (const files of ["[not a list", { path: file }, 7, [{ name: "no path" }], [""]]) {
      await assert.rejects(() => prepareAgentAttachments({ files, idempotencyKey: "k" }), /Nothing was sent/);
    }
    assert.deepEqual(await prepareAgentAttachments({ idempotencyKey: "k" }), []);
  });
});

test("a request with files in it gets the time a slow line needs", () => {
  assert.equal(timeoutForAttachments({ forHuman: "hi" }), 15_000);
  assert.equal(timeoutForAttachments({ attachments: [{ uploadId: "upl_1", bytes: 1e9 }] }), 15_000, "an uploaded file is not in the request");
  const twelveMegabytes = { attachments: [{ contentBase64: "a".repeat(16 * 1024 * 1024) }] };
  assert.ok(timeoutForAttachments(twelveMegabytes) > 4 * 60_000);
});
