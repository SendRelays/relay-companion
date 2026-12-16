import assert from "node:assert/strict";
import test from "node:test";
import { runNode } from "./helpers/run-node.mjs";

// More than any pipe holds, so the write is still going when the command ends.
const BIG = 4 * 1024 * 1024;

test("a command that exits without reading its input still gives its exit code and message", async () => {
  const result = await runNode(["-e", "process.stderr.write('refused'); process.exitCode = 3; process.stdin.destroy();"], { input: "x".repeat(BIG) });
  assert.equal(result.code, 3);
  assert.equal(result.stderr, "refused");
});

test("a command's input arrives whole and its output is read to the end", async () => {
  const result = await runNode(["-e", "process.stdin.pipe(process.stdout)"], { input: "é".repeat(BIG / 2) });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout === "é".repeat(BIG / 2), `${result.stdout.length} characters came back`);
});
