import assert from "node:assert/strict";
import test from "node:test";
import { savedInstructionsBlock, savedTaskInstructions } from "../src/task-instructions.js";

const board = { id: "b", subject: { kind: "board", name: "plantpal" }, text: "Test link only.", leftOut: false };
const person = { id: "p", subject: { kind: "person", name: "Andrew Li" }, text: "Push when it works.", leftOut: false };

test("saved instructions go in board first, person last, without the ones left out", async () => {
  const client = (instructions) => ({ taskInstructions: async () => ({ instructions }) });
  const block = savedInstructionsBlock(await savedTaskInstructions(client([board, person]), "relay_1"));
  assert.ok(block.indexOf("anyone on plantpal") < block.indexOf("Test link only.") && block.indexOf("Test link only.") < block.indexOf("Tasks from Andrew."));
  assert.match(block, /or the instructions above, these win:\nPush when it works\.$/);
  assert.equal(savedInstructionsBlock(await savedTaskInstructions(client([board, { ...person, leftOut: true }]), "relay_1")).includes("Push"), false);
});

test("an older server has none; any other failure stops the Task instead of running without them", async () => {
  const failing = (status) => ({ taskInstructions: async () => { throw Object.assign(new Error("no"), { status }); } });
  assert.deepEqual(await savedTaskInstructions(failing(404), "relay_1"), []);
  await assert.rejects(savedTaskInstructions(failing(503), "relay_1"));
});
