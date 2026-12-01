import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import atomicJson from "./atomic-json.cjs";
import { taskLedgerPath } from "./config.js";
import { ensureMcpBrokerProvisioned, MCP_BRIDGE_MAX_OLD_SPACE_MB, packageRootForModule } from "./mcp-broker-state.js";
import { packagedNativeMcpBridgePath } from "./mcp-launcher.js";
import { createAcpHostAdapters } from "./acp-host-adapters.js";
import { acpHasActiveTurns } from "./acp-session.js";
const { atomicWriteJsonSync } = atomicJson;
const now = () => new Date().toISOString();
export const hasActiveTurns = acpHasActiveTurns;
export function createHostAdapters(options = {}) { return createAcpHostAdapters({ relayMcpLaunchSpec, openUiTarget, openExternal: defaultOpenExternal, ...options }); }
// An empty ledger stands in for a missing or corrupt file. One that exists
// but could not be read just now (locked on Windows) is remembered, and that
// stand-in is never written back: it would forget which Task messages were
// already processed.
const unreadableLedgers = new WeakSet();
export function readTaskLedger() {
  let text;
  try {
    text = fs.readFileSync(taskLedgerPath(), "utf8");
  } catch (error) {
    const empty = { sessions: {}, processedMessages: {}, updatedAt: now() };
    if (error && error.code !== "ENOENT") unreadableLedgers.add(empty);
    return empty;
  }
  try {
    return JSON.parse(text);
  } catch {
    return { sessions: {}, processedMessages: {}, updatedAt: now() };
  }
}

export function writeTaskLedger(ledger) {
  if (unreadableLedgers.has(ledger)) {
    console.warn(`[relay] ${taskLedgerPath()} could not be read; not overwriting it this time`);
    return;
  }
  atomicWriteJsonSync(taskLedgerPath(), { ...ledger, updatedAt: now() }, { mode: 0o600 });
}

function relayMcpBridgePath() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "mcp-bridge.js");
}

// Relay-owned provider sessions are launched from the Electron pill as well as
// from plain Node. process.execPath is therefore the Electron executable in the
// live app. Without ELECTRON_RUN_AS_NODE, handing that executable to Codex or
// Claude as an MCP command opens another GUI process instead of starting the
// stdio server; the provider then waits until its MCP startup timeout expires.
//
// These are per-session configs, so point them directly at this runtime's
// packaged native bridge. Source checkouts retain the small Node bridge as an
// explicit development and rollback path.
// The upgrade-surviving ~/.relay launcher belongs to persistent host
// registration and must not be rewritten by a development pill or private run.
export function relayMcpLaunchSpec({
  execPath = process.execPath,
  bridgePath = relayMcpBridgePath(),
  nativeBridgePath = packagedNativeMcpBridgePath(packageRootForModule(import.meta.url)),
  electron = Boolean(process.versions?.electron),
  env = process.env,
} = {}) {
  const childEnv = {};
  if (electron) childEnv.ELECTRON_RUN_AS_NODE = "1";
  for (const key of ["RELAY_API_URL", "RELAY_DEVICE_TOKEN", "RELAY_CONFIG_DIR"]) {
    if (env[key]) childEnv[key] = env[key];
  }
  const provisioning = ensureMcpBrokerProvisioned({
    env,
    packageRoot: packageRootForModule(import.meta.url),
    brokerNode: execPath,
  });
  if (fs.existsSync(nativeBridgePath)) {
    return {
      command: nativeBridgePath,
      args: ["--descriptor", provisioning.files.descriptor],
      env: childEnv,
    };
  }
  return {
    command: execPath,
    args: [`--max-old-space-size=${MCP_BRIDGE_MAX_OLD_SPACE_MB}`, bridgePath],
    env: childEnv,
  };
}

function hostUiTemplate(kind) {
  if (kind === "codex") return process.env.RELAY_CODEX_UI_URL_TEMPLATE || "";
  if (kind === "claude_code") return process.env.RELAY_CLAUDE_UI_URL_TEMPLATE || "";
  return "";
}

function fillTemplate(template, values) {
  let out = template;
  for (const [key, value] of Object.entries(values)) {
    out = out.replaceAll(`{${key}}`, encodeURIComponent(String(value ?? "")));
  }
  return out;
}

function openUiTarget(sessionRef) {
  const template = hostUiTemplate(sessionRef?.host);
  if (template) {
    return fillTemplate(template, {
      threadId: sessionRef?.threadId || sessionRef?.hostSessionId || "",
      sessionId: sessionRef?.hostSessionId || sessionRef?.sessionId || "",
      taskId: sessionRef?.taskId || "",
      relaySessionId: sessionRef?.relaySessionId || "",
    });
  }
  if (sessionRef?.mode === "acp" && sessionRef.hostSessionId) {
    const id = encodeURIComponent(sessionRef.hostSessionId);
    return sessionRef.host === "claude_code" ? `claude://resume?session=${id}` : `codex://threads/${id}`;
  }
  return sessionRef?.filePath || sessionRef?.promptPath || sessionRef?.logPath || null;
}

function defaultOpenExternal(target) {
  if (!target) return { ok: false, reason: "no_open_target" };
  const command = process.platform === "darwin"
    ? "open"
    : process.platform === "win32"
      ? "cmd"
      : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", target] : [target];
  const result = spawnSync(command, args, { stdio: "ignore" });
  return {
    ok: result.status === 0,
    target,
    command,
    status: result.status,
    error: result.error?.message ?? null,
  };
}

const defaultAdapters = createHostAdapters();

export function detectHosts() {
  return defaultAdapters.detectHosts();
}

export function selectHost(preferredHost) {
  return defaultAdapters.selectHost(preferredHost);
}

export function preflightAuth(host) {
  return defaultAdapters.preflightAuth(host);
}

export function relayToolPlan(hostKind, relaySessionId) {
  return defaultAdapters.relayToolPlan(hostKind, relaySessionId);
}

export function interruptTurn(input) {
  return defaultAdapters.interruptTurn(input);
}

export function streamEvents(input) {
  return defaultAdapters.streamEvents(input);
}

export function subscribeEvents(input, listener) {
  return defaultAdapters.subscribeEvents(input, listener);
}

export function openUi(input) {
  return defaultAdapters.openUi(input);
}
