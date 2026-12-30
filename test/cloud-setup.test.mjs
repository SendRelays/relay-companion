// Cloud's setup agent (src/cloud-setup.js): what is reported comes from
// Claude's own answers, in the shapes RemoteTrigger gives them.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { cloudTaskBody, followSetup, readAnswer, refusedRepository, runCloudSetup, setupPrompt } from "../src/cloud-setup.js";

const repositories = ["dana/plantpal", "sa/chess"];
const relay = { connector_uuid: "u1", name: "Relay", url: "https://sendrelays.com/mcp" };
const task = (extra = {}) => ({ id: "trig_016gnt2tCBF1nUj2UXzYA8aN", cron_expression: "", mcp_connections: [relay], job_config: { ccr: { session_context: { sources: repositories.map((repo) => ({ git_repository: { url: `https://github.com/${repo}` } })) } } }, ...extra });
const answer = (value, status = 200) => `HTTP ${status}\n${JSON.stringify(value)}`;
const refused = answer({ error: { type: "permission_error", sub_reason: "repo_access_denied", message: "You don't have access to a repository this scheduled task uses." } }, 403);
const environments = "Available environments:\n- id: env_1, kind: anthropic_cloud, name: \"Default\"";
function follow() {
  const reports = [];
  const it = followSetup({ repositories, report: (report) => reports.push(report) });
  return { it, reports, last: () => reports.at(-1), states: () => Object.assign({}, ...reports.map((report) => Object.fromEntries(Object.entries(report.checks || {}).map(([key, value]) => [key, value.state])))) };
}

test("an answer is read whether or not a line about it follows", () => {
  assert.equal(readAnswer(answer({ trigger: task() })).id, task().id);
  assert.deepEqual(readAnswer(`${answer(task())}\n\nScheduled task: https://claude.ai/code/routines/${task().id}`).repositories, repositories);
  assert.equal(readAnswer(refused).refused, "repo_access_denied");
  assert.equal(readAnswer("anything else"), null);
});

test("each check follows what Claude answered, and the task is reported once it is right", () => {
  const { it, reports, states } = follow();
  it.tools(["RemoteTrigger"]); it.text(environments);
  assert.deepEqual(states(), { plan: "done", github: "doing" });
  it.answer(answer({ trigger: task({ mcp_connections: [relay, { name: "Gmail", url: "https://gmail.example/mcp" }] }) }));
  assert.deepEqual(states(), { plan: "done", github: "done", relay: "done", create: "doing" });
  it.answer(answer({ trigger: task() }));
  it.end();
  assert.deepEqual(reports.at(-1), { triggerId: task().id });
});

test("another connector left on it, or a schedule, is never reported as done", () => {
  for (const extra of [{ mcp_connections: [relay, { name: "Gmail", url: "https://gmail.example/mcp" }] }, { cron_expression: "0 * * * *" }]) {
    const { it, last } = follow();
    it.text(environments); it.answer(answer({ trigger: task(extra) })); it.end();
    assert.equal(last().checks.create.state, "failed");
  }
});

test("the part Claude refused is the one that failed, and nothing is said after it", () => {
  const github = follow();
  github.it.text(environments); github.it.answer(refused); github.it.end();
  assert.equal(github.last().checks.github.state, "failed");
  const connector = follow();
  connector.it.text(environments); connector.it.answer(answer({ trigger: task({ mcp_connections: [] }) })); connector.it.end();
  assert.equal(connector.last().checks.relay.state, "failed");
  const plan = follow();
  plan.it.tools([]); plan.it.end();
  assert.equal(plan.last().checks.plan.state, "failed");
  const signedOut = follow();
  signedOut.it.end("Invalid API key · Please run /login");
  assert.match(signedOut.last().checks.plan.note, /isn’t signed in/);
});

// Claude's own words, 2026-12-30: it names one repository at a time.
const refuses = (repo) => answer({ error: { type: "permission_error", sub_reason: "repo_access_denied", message: `You don't have access to a repository this scheduled task uses, or Claude doesn't: ${repo}. Fix access at https://claude.ai/customize/connectors/integration-github?check_repo=${encodeURIComponent(repo)}&open_in_browser=1 or correct the name, then try again.` } }, 403);
const reaching = (...repos) => answer({ trigger: task({ job_config: { ccr: { session_context: { sources: repos.map((repo) => ({ git_repository: { url: `https://github.com/${repo}` } })) } } } }) });

test("a repository Claude can't reach is left out, and the rest is set up", () => {
  const { it, reports, states } = follow();
  it.text(environments); it.answer(refuses("Dana/PlantPal"));
  assert.equal(states().github, "doing", "one refusal does not end it");
  it.answer(reaching("sa/chess")); it.end();
  assert.deepEqual(reports.at(-1), { triggerId: task().id });
  assert.deepEqual(it.reached, ["sa/chess"]);
  assert.deepEqual(it.leftOut, [{ repo: "dana/plantpal", url: "https://claude.ai/customize/connectors/integration-github?check_repo=Dana%2FPlantPal&open_in_browser=1" }]);
});

test("one dropped without a refusal is not taken for a setup, and one refused then given up on is named", () => {
  const dropped = follow();
  dropped.it.text(environments); dropped.it.answer(reaching("sa/chess")); dropped.it.end();
  assert.equal(dropped.last().checks.create.state, "failed");
  const gaveUp = follow();
  gaveUp.it.text(environments); gaveUp.it.answer(refuses("dana/plantpal")); gaveUp.it.end();
  assert.match(gaveUp.last().checks.github.note, /dana\/plantpal/);
  const none = follow();
  none.it.text(environments); none.it.answer(refuses("dana/plantpal")); none.it.answer(refuses("sa/chess"));
  assert.equal(none.last().checks.github.state, "failed");
  assert.equal(refusedRepository("no access: sa/chess-two.", repositories), null, "a longer name is another repository");
});

test("an answer about another scheduled task is not taken for this one", () => {
  const { it, last } = follow();
  it.text(environments);
  it.answer(answer({ trigger: task({ job_config: { ccr: { session_context: { sources: [{ git_repository: { url: "https://github.com/sa/other" } }] } } } }) }));
  it.end();
  assert.equal(last().checks.create.state, "failed");
});

test("the agent gets only the three tools and none of the person's settings", async () => {
  let spawned;
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  let asked = "";
  child.stdin.on("data", (chunk) => { asked += chunk; });
  const reports = [];
  const run = runCloudSetup({ repositories, relayUrl: relay.url, report: (report) => reports.push(report), binary: "claude", spawnImpl: (...args) => { spawned = args; return child; } });
  const line = (value) => child.stdout.write(`${JSON.stringify(value)}\n`);
  line({ type: "system", subtype: "init", tools: ["Skill", "RemoteTrigger"] });
  line({ type: "user", message: { content: [{ type: "tool_result", content: [{ type: "text", text: answer({ trigger: task() }) }] }] } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  child.emit("close", 0);
  assert.equal(await run.done, task().id);
  assert.deepEqual(reports.at(-1), { triggerId: task().id });
  const [, args] = spawned;
  assert.equal(args[args.indexOf("--allowedTools") + 1], "Skill,ToolSearch,RemoteTrigger");
  assert.equal(args[args.indexOf("--setting-sources") + 1], "");
  assert.ok(args.includes("--strict-mcp-config"));
  assert.match(asked, /dana\/plantpal, sa\/chess/);
});

test("an existing task is updated, and a new one has no schedule", () => {
  assert.match(setupPrompt({ repositories, triggerId: "trig_x", relayUrl: relay.url }), /action update with trigger_id trig_x/);
  const body = cloudTaskBody(repositories);
  assert.equal("cron_expression" in body || "run_once_at" in body, false);
  assert.equal(body.name, "Relay Tasks");
});
