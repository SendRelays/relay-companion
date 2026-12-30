// Cloud's setup (docs/AUTO_EXECUTE.md, "Cloud"): the person pressed Set up
// Cloud, and their own Claude Code, started here with nobody to talk to,
// creates the scheduled task "Relay Tasks" in their Claude account. What is
// reported comes from Claude's own answers to its calls, never from what the
// agent says it did.
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { acpProviderBinary } from "./acp-provider-binary.js";
import { cleanEnv, scratchDir } from "./task-risk-review.js";
import words from "../overlay/cloud-words.cjs";

const MODEL = "claude-sonnet-5-6";
const TOOLS = ["Bash", "Read", "Write", "Edit", "Glob", "Grep"];
const LIMIT_MS = 10 * 60_000; // each repository Claude can’t reach takes another call

/** What Relay Tasks is told each time a Task starts it. The person can read and edit it in Claude. */
export const RELAY_TASKS_PROMPT = `You carry out Relay Tasks for me in the cloud. I set this up in the Relay app, and nobody is here to answer you while you work.

What starts you holds one Relay Task id ("Relay Task: relay_...") and sometimes the repository it is about. Use it only to find that id and that repository. With no id, stop and say so.

1. Call relay_guide and keep its guideReceipt.
2. Open that Task with relay_inbox_list relayIds. Go on only if it is a Task sent to me that has not been started or closed. Otherwise stop and say why.
3. Call relay_task_start for it. If it asks for this session, the provider is claude and nativeSessionId is the value of $CLAUDE_CODE_REMOTE_SESSION_ID.
4. Do what the Task asks, following the instructions Relay gives you with it. Push changes to a new branch, never to main.
5. If you cannot go on without an answer from me, call relay_task_progress with your question, then stop.
6. Call relay_task_complete once, with the result.

If a tool is missing, refused or waits for approval, say which one in your last message.`;

export function cloudTaskBody(repositories, uuid = randomUUID()) {
  return {
    name: words.CLOUD_TASK_NAME,
    enabled: true,
    job_config: { ccr: {
      environment_id: "ENVIRONMENT_ID",
      product_surface: "PRODUCT_SURFACE_CODE_REMOTE",
      session_context: { model: MODEL, sources: repositories.map((repo) => ({ git_repository: { url: `https://github.com/${repo}` } })), allowed_tools: TOOLS },
      events: [{ data: { uuid, session_id: "", type: "user", parent_tool_use_id: null, message: { role: "user", content: RELAY_TASKS_PROMPT } } }],
    } },
  };
}

export function setupPrompt({ repositories, triggerId = "", relayUrl }) {
  const body = JSON.stringify(cloudTaskBody(repositories), null, 1);
  const create = "RemoteTrigger action create, with the body below";
  return `The person pressed Set up Cloud in the Relay app on this computer. That lets their own Claude account run the Relay Tasks they allow while their computers are off. The app told them you would do this: ${triggerId ? "update" : "create"} one cloud scheduled task called ${words.CLOUD_TASK_NAME}, with no schedule, that reaches ${repositories.join(", ")} and has Relay as its only connector. It stays in their account until they delete it, and nothing starts it until they make a token for it themselves. Do that and nothing else: run no scheduled task, and change no other one.

1. Call the Skill tool with skill "schedule" and args "list the environments". Of the environments it lists, take one of kind anthropic_cloud: the one named Relay, or else Default, or else the first. If there is none, stop.
2. ${triggerId ? `Call RemoteTrigger action update with trigger_id ${triggerId} and the body below. Only if that task no longer exists, use ${create} instead.` : `Call ${create}.`} Put the environment's id in place of ENVIRONMENT_ID and change nothing else.
3. Look at mcp_connections in the answer. Find the one whose url is ${relayUrl}, or else another https address on sendrelays.com that ends in /mcp. If there is none, stop. If there are others beside it, call RemoteTrigger action update for the same task with the body {"mcp_connections": [{"connector_uuid": ..., "name": ..., "url": ...}]} holding only that one.

If Claude refuses a call because it can't reach a repository, and names it, take only that repository out of sources and make the same call again. It names one at a time, so do this as often as it takes, and stop if none is left. The app shows the person which were left out. If Claude refuses for any other reason, stop: don't look for another way. Nobody reads your messages, so keep them to a word.

${body}`;
}

const isRelay = (url) => { try { const at = new URL(url); return at.protocol === "https:" && /(^|\.)sendrelays\.com$/.test(at.hostname) && /\/mcp\/?$/.test(at.pathname); } catch { return false; } };
const lower = (list) => list.map((entry) => entry.toLowerCase()).sort();

/** The repository Claude's refusal names, and its page for giving Claude access. */
export function refusedRepository(message, repositories) {
  const named = (String(message).replace(/https?:\/\/\S+/g, " ").match(/[\w.-]+\/[\w.-]+/g) || []).map((name) => name.replace(/\.+$/, "").toLowerCase());
  const repo = repositories.find((entry) => named.includes(entry.toLowerCase()));
  if (!repo) return null;
  const [url = ""] = /https:\/\/claude\.ai\/customize\/connectors\/[^\s"<>]+/.exec(message) || [];
  return { repo, url };
}

/** The scheduled task in one of Claude's answers, or why it refused. */
export function readAnswer(text) {
  const [, status, json] = /^HTTP (\d+)\s+(\{[\s\S]*?\})(?:\n[^\n{}]*)*$/.exec(String(text || "").trim()) || [];
  if (!status) return null;
  let body;
  try { body = JSON.parse(json); } catch { return null; }
  if (Number(status) >= 400) return { status: Number(status), refused: String(body.error?.sub_reason || body.error?.type || ""), message: String(body.error?.message || "") };
  const task = body.trigger || body;
  if (!/^trig_[A-Za-z0-9]{8,80}$/.test(String(task?.id || ""))) return null;
  const context = task.job_config?.ccr?.session_context;
  return {
    status: Number(status), id: task.id, schedule: String(task.cron_expression || task.run_once_at || ""),
    repositories: (context?.sources || []).map((source) => String(source.git_repository?.url || source.url || "").replace(/^https:\/\/github\.com\//i, "").replace(/\.git$/, "")).filter(Boolean),
    connectors: (task.mcp_connections || []).map((entry) => String(entry.url || "")),
  };
}

const NOTES = {
  signIn: "Claude Code on this computer isn’t signed in. Open it, sign in, then try again.",
  plan: "Your Claude account can’t run scheduled tasks in the cloud. They need a paid Claude plan with Claude Code on the web.",
  github: "Claude can’t reach one of these repositories on GitHub. Connect it at claude.ai/code, then try again.",
  relay: "Relay isn’t connected in your Claude account yet. Connect it at claude.ai/customize/connectors, then try again.",
  create: "Claude Code didn’t finish setting it up. Try again.",
};

/**
 * Follows the agent's calls and says what they showed: `report({ checks?, triggerId? })`.
 * `leftOut` holds the repositories Claude can't reach, which it goes on without.
 */
export function followSetup({ repositories, report }) {
  const said = {};
  let task = null, over = false;
  const leftOut = [];
  const reached = () => repositories.filter((repo) => !leftOut.some((entry) => entry.repo === repo));
  const blocked = () => say("github", "failed", leftOut.length ? `Claude can’t reach ${leftOut.length === 1 ? leftOut[0].repo : `${leftOut.length} of these repositories`} on GitHub.` : NOTES.github);
  const say = (check, state, note) => {
    if (over || said[check] === state) return;
    said[check] = state;
    if (state === "failed") over = true;
    report({ checks: { [check]: { state, ...(note ? { note } : {}) } } });
  };
  say("plan", "doing");
  return {
    get over() { return over; },
    get leftOut() { return leftOut; },
    get reached() { return reached(); },
    get taskId() { return task?.id || ""; },
    tools(names) { if (!names.includes("RemoteTrigger")) say("plan", "failed", NOTES.plan); },
    text(value) {
      if (!/kind: anthropic_cloud/.test(value)) return;
      say("plan", "done");
      say("github", "doing");
    },
    answer(value) {
      const answer = readAnswer(value);
      if (!answer) return;
      if (answer.refused !== undefined) {
        if (answer.refused === "repo_access_denied") {
          const named = refusedRepository(answer.message, repositories);
          if (named && !leftOut.some((entry) => entry.repo === named.repo)) leftOut.push(named);
          if (!named || !reached().length) blocked();
        }
        else if (answer.status !== 404) say("create", "failed", answer.message.slice(0, 280) || NOTES.create);
        return;
      }
      if (JSON.stringify(lower(answer.repositories)) !== JSON.stringify(lower(reached()))) return;
      task = answer;
      say("plan", "done");
      say("github", "done");
      if (!answer.connectors.some(isRelay)) { say("relay", "failed", NOTES.relay); return; }
      say("relay", "done");
      say("create", "doing");
    },
    end(error = "") {
      if (over) return;
      if (task && !task.schedule && task.connectors.length === 1 && isRelay(task.connectors[0])) { over = true; report({ triggerId: task.id }); return; }
      if (leftOut.length && !task) { blocked(); return; }
      if (/log ?in|sign ?in|authenticat|api key/i.test(error)) say("plan", "failed", NOTES.signIn);
      else if (!said.plan || said.plan === "doing") say("plan", "failed", NOTES.plan);
      else say("create", "failed", NOTES.create);
    },
  };
}

/** Starts it; `stop()` ends it. `done` resolves with the task's id, or "". */
export function runCloudSetup({ repositories, triggerId = "", relayUrl, report, binary = acpProviderBinary("claude"), spawnImpl = spawn, limitMs = LIMIT_MS }) {
  const follow = followSetup({ repositories, report });
  const scratch = scratchDir();
  let child, stopped = false;
  const done = new Promise((resolve) => {
    let settled = false, error = "", rest = "";
    const finish = (why = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      scratch.done();
      if (!stopped) follow.end(why || error);
      resolve(follow.taskId);
    };
    const timer = setTimeout(() => { try { child?.kill(); } catch {} finish(); }, limitMs);
    const read = (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (stopped) return;
      if (message.type === "system" && message.subtype === "init") follow.tools(message.tools || []);
      if (message.type === "user") for (const part of [].concat(message.message?.content || [])) {
        if (part?.type === "text") follow.text(part.text);
        if (part?.type === "tool_result") follow.answer(typeof part.content === "string" ? part.content : (part.content || []).map((entry) => entry.text || "").join(""));
      }
      if (message.type === "result" && message.is_error) error = String(message.result || "");
      if (follow.over) try { child.kill(); } catch {}
    };
    try {
      // Its own tools only: none of the person's settings, hooks, plugins or MCP servers.
      child = spawnImpl(binary, ["-p", "--output-format", "stream-json", "--verbose", "--model", "sonnet", "--effort", "low",
        "--tools", "Skill,ToolSearch,RemoteTrigger", "--allowedTools", "Skill,ToolSearch,RemoteTrigger",
        "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config"], { cwd: scratch.dir, env: cleanEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (failure) { finish(failure.message); return; }
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { rest += chunk; const lines = rest.split("\n"); rest = lines.pop(); lines.forEach(read); });
    child.stderr.on("data", (chunk) => { error = (error + chunk).slice(-2000); });
    child.on("error", (failure) => finish(failure.message));
    child.on("close", () => finish());
    child.stdin.on("error", () => {});
    child.stdin.end(setupPrompt({ repositories, triggerId, relayUrl }));
  });
  return { done, follow, stop() { stopped = true; try { child?.kill(); } catch {} } };
}
