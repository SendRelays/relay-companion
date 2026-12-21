import assert from "node:assert/strict";
import test from "node:test";
import { aboveLimit } from "../src/auto-execute.js";
import { readTaskInstructions, savedInstructionsBlock, savedTaskInstructions } from "../src/task-instructions.js";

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

test("private instructions come before the ones for its Tasks, and skipping the Task leaves out both", async () => {
  const andrew = { kind: "person", userId: "usr_1", name: "Andrew McInnes" };
  const answer = { privately: [{ subject: { kind: "everyone", name: "everyone" }, text: "Plain words." }, { subject: andrew, text: "Say what to click." }], instructions: [{ id: "tin_1", subject: andrew, text: "Use a branch.", leftOut: false }] };
  const read = await readTaskInstructions({ taskInstructions: async () => answer }, "relay_1");
  assert.match(savedInstructionsBlock(read.told), /everything you read or write in Relay[\s\S]*Plain words[\s\S]*everything with Andrew[\s\S]*Say what to click[\s\S]*Tasks from Andrew[\s\S]*Use a branch/);
  const skipped = await readTaskInstructions({ taskInstructions: async () => ({ privately: [], instructions: [{ ...answer.instructions[0], leftOut: true }], skipped: true }) }, "relay_1");
  assert.deepEqual(skipped, { told: [], leftOut: ["Use a branch."], skipped: true });
});

test("a Task above the permission's risk limit waits, and an older server's switch means what it did", () => {
  assert.deepEqual(["low", "medium", "high"].map((level) => aboveLimit(level, { risk: "low" })), [false, true, true]);
  assert.deepEqual(["low", "medium", "high"].map((level) => aboveLimit(level, { holdHighRisk: true })), [false, false, true]);
  assert.deepEqual(["medium", "high"].map((level) => aboveLimit(level, { risk: "any", holdHighRisk: false })), [false, false]);
});
