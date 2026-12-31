import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const { create } = createRequire(import.meta.url)("../overlay/drafts.cjs");
const memory = () => {
  const held = new Map();
  return { held, getItem:(key) => held.get(key) ?? null, setItem:(key, value) => { held.set(key, value); }, removeItem:(key) => { held.delete(key); } };
};
// A window that starts: the same store, new memory.
const start = (storage, account, options) => {
  const drafts = create(storage, options);
  const rooms = drafts.map("rooms");
  drafts.own(account);
  return { drafts, rooms };
};

test("half-written words come back when the window starts again, and sent ones do not", () => {
  const storage = memory();
  const first = start(storage, "me");
  first.rooms.set("maya", "see you at");
  first.rooms.set("tom", "sent already");
  first.rooms.delete("tom");
  assert.deepEqual([...start(storage, "me").rooms], [["maya", "see you at"]]);
  first.rooms.set("maya", "  ");
  assert.equal(storage.held.size, 0, "nothing half-written leaves nothing behind");
});

test("words typed before the account was known win over older ones", () => {
  const storage = memory();
  start(storage, "me").rooms.set("maya", "old");
  const drafts = create(storage);
  const rooms = drafts.map("rooms");
  rooms.set("maya", "new");
  drafts.own("me");
  assert.deepEqual([...rooms], [["maya", "new"]]);
});

test("another account never sees them, and a moment without an account loses nothing", () => {
  const storage = memory();
  const { drafts, rooms } = start(storage, "me");
  rooms.set("maya", "private");
  drafts.own("");
  rooms.clear(); // what the window does when the account goes
  drafts.own("me");
  assert.deepEqual([...rooms], [["maya", "private"]]);
  drafts.own("");
  drafts.own("someone-else");
  assert.equal(rooms.size, 0);
  assert.equal(storage.held.size, 0);
});

test("an edit in progress keeps the draft it set aside, not the edited words", () => {
  const storage = memory();
  const stash = new Map([["maya", "a draft"]]);
  start(storage, "me", { kept:(kind, key, text) => stash.has(key) ? stash.get(key) : text }).rooms.set("maya", "an old message, being edited");
  assert.deepEqual([...start(storage, "me").rooms], [["maya", "a draft"]]);
});

test("a store that is full or damaged never stops the typing", () => {
  const storage = { ...memory(), getItem:() => "{not json", setItem:() => { throw new Error("full"); } };
  const { rooms } = start(storage, "me");
  rooms.set("maya", "still here");
  assert.equal(rooms.get("maya"), "still here");
});
