import path from "node:path";
import { createHash } from "node:crypto";
import { configDir } from "./config.js";
import { acpMcpServers } from "./acp-client.js";
import { startAcpRun, acpPermissionMode } from "./acp-session.js";
import { relayMcpLaunchSpec } from "./runtime.js";
import { relayClaudePermissionMode } from "./claude-session-runtime.js";
import relaySettings from "./relay-settings.cjs";
import { claudeConversationState, stopClaudeConversation } from "./native-task-launch.js";

// A Task run in the background on this computer: one the person started from
// their phone (task-run-remote.js), one they ran here with Execute in Claude
// (task-run-here.js), or an Auto-execute one (auto-execute.js). The desktop
// apps cannot be relied on to start a Task nobody types into, so the run comes
// here and the runner hands the conversation to the app when it ends. Execute
// here in Codex still uses Codex's app, which takes a Task reliably.

// The permission the person chose for Tasks in Your AIs, as ACP modes.
export const CODEX_ACP_PERMISSION = {
  full: { fullAccess: true },
  guardian: {},
  ask: { approvalPolicy: "on-request", approvalsReviewer: "user" },
};
export function taskClaudePermission(env = process.env) {
  const overridden = env.RELAY_CLAUDE_PERMISSION_MODE || env.RELAY_SESSION_PLACEMENT === "cloud" || env.RELAY_SESSION_FULL_ACCESS === "1";
  return overridden ? relayClaudePermissionMode(env) : relaySettings.taskPermission("claude");
}
export function taskRunAcpMode(provider) {
  if (provider === "claude") return acpPermissionMode("claude", { permissionMode: taskClaudePermission() });
  return acpPermissionMode("codex", CODEX_ACP_PERMISSION[relaySettings.taskPermission("codex")] || {});
}

/**
 * Start the Task in a background run in the chosen app and folder. The Task
 * is reserved for that run on the server, refusing if anything else started
 * it, before the prompt is sent; a refusal sends nothing. Without reserve,
 * the caller has taken the Task back from the conversation it was reserved
 * for on this computer. Resolves once the
 * prompt is on its way. However the run ends, the runner (startAcpRun) hands
 * a Claude conversation to Claude's app and announces a Codex thread to
 * Codex's app.
 */
export async function startHeadlessTaskRun({ client, taskId, operationId, provider, cwd, packet, prompt, allowed, log = () => {},
  reserve = true, sessionId, start = startAcpRun,
  // Auto-execute: the permission's own mode, and its own handlers for prompts and updates.
  mode, onPermission, onUpdate, requireUnstarted = true }) {
  const title = String(packet?.title || "Relay Task").slice(0, 200);
  // A conversation that has been moved to Claude's app may be open there. Two
  // writers would break it: an idle one gives way, a working one keeps it.
  if (sessionId && provider === "claude") {
    const held = { provider, nativeId: sessionId };
    const state = claudeConversationState(held);
    if (state && (state.status === "busy" || !await stopClaudeConversation(held))) {
      throw new Error("This conversation is working in Claude Code right now, so Relay left it there. Carry on with it in Claude Code.");
    }
  }
  let reserved = null;
  const worker = await start({
    // With a sessionId the run continues that conversation (taken over from
    // the app) instead of starting a new one.
    provider, cwd, title, prompt, ...(sessionId ? { sessionId } : {}),
    logPath: path.join(configDir(), "acp-operations", `${createHash("sha256").update(String(operationId)).digest("hex")}.jsonl`),
    mode: mode || taskRunAcpMode(provider),
    ...(onPermission ? { onPermission } : {}),
    ...(onUpdate ? { onUpdate } : {}),
    mcpServers: acpMcpServers({ relay: relayMcpLaunchSpec() }),
    onSession: async (nativeId) => {
      if (!allowed()) throw new Error("Device execution was turned off on this computer. Nothing was sent.");
      // Taken back from this computer's own Claude conversation: the Task is
      // already reserved for it, and the server keeps one owner per Task.
      if (!reserve) return;
      try {
        reserved = await client.taskExecute(taskId, { sourceProvider: provider, sourceNativeId: nativeId, idempotencyKey: `remote-background:${nativeId}`, requireUnstarted });
      } catch (error) {
        if (error?.status === 409) throw new Error("This Task was started somewhere else, so it was not run again.");
        throw error;
      }
      if (reserved?.taskRunOwner?.nativeSessionId !== nativeId || reserved?.taskRunOwner?.provider !== provider) {
        throw new Error("This Task already belongs to another conversation, so it was not run again.");
      }
    },
  });
  const nativeId = worker.sessionId;
  worker.done.catch((error) => log(`background Task run ${taskId} ended: ${error?.message || error}`));
  // done settles when the run ends: the caller follows it (task-run-background.js).
  // reserved: the server's record of the start, when this call made it.
  return { nativeId, done: worker.done, worker, reserved };
}
