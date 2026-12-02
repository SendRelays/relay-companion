// Resolve the same native binary the pinned ACP adapter uses. Sign-in remains
// provider-owned, without requiring a separately installed command on PATH.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import installedApps from "./installed-apps.cjs";
const require = createRequire(import.meta.url);
export function acpProviderBinary(provider) {
  if (provider === "claude" || provider === "claude_code") {
    const adapter = createRequire(require.resolve("@agentclientprotocol/claude-agent-acp/dist/index.js"));
    const sdk = createRequire(adapter.resolve("@anthropic-ai/claude-agent-sdk"));
    const musl = process.platform === "linux" && !process.report?.getReport()?.header?.glibcVersionRuntime;
    return sdk.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}${musl ? "-musl" : ""}/claude${process.platform === "win32" ? ".exe" : ""}`);
  }
  if (provider !== "codex") throw new Error(`Unsupported ACP provider: ${provider}`);
  const adapter = createRequire(require.resolve("@agentclientprotocol/codex-acp/dist/index.js"));
  const codex = createRequire(adapter.resolve("@openai/codex/package.json"));
  const root = path.dirname(codex.resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`));
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const os = { linux: "unknown-linux-musl", darwin: "apple-darwin", win32: "pc-windows-msvc" }[process.platform];
  const binary = path.join(root, "vendor", `${arch}-${os}`, "bin", process.platform === "win32" ? "codex.exe" : "codex");
  if (!fs.existsSync(binary)) throw new Error("The bundled Codex ACP binary is missing");
  return binary;
}

/** The version of the Codex the pinned codex-acp ships (0.153.4 with codex-acp 1.11.0). */
export function pinnedCodexVersion() {
  const adapter = createRequire(require.resolve("@agentclientprotocol/codex-acp/dist/index.js"));
  return String(adapter("@openai/codex/package.json").version || "");
}

function versionParts(value) {
  const match = String(value || "").match(/(\d+)\.(\d+)\.(\d+)/);
  return match ? match.slice(1, 4).map(Number) : null;
}
export function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  if (!left || !right) return NaN;
  for (let i = 0; i < 3; i += 1) if (left[i] !== right[i]) return left[i] - right[i];
  return 0;
}

const versions = new Map();
/** `<binary> --version`, once per binary and modification time; "" when it will not say. */
export function codexBinaryVersion(binary, { run = spawnSync } = {}) {
  let key = binary;
  try { key = `${binary}\n${fs.statSync(binary).mtimeMs}`; } catch { return ""; }
  if (versions.has(key)) return versions.get(key);
  let version = "";
  try {
    const result = run(binary, ["--version"], { encoding: "utf8", timeout: 5000, windowsHide: true });
    if (result?.status === 0) version = versionParts(result.stdout)?.join(".") || "";
  } catch { /* not runnable here */ }
  versions.set(key, version);
  return version;
}

/**
 * The Codex app's own codex binary, for ACP runs, when it is installed and
 * at least as new as the pinned one; otherwise "". Running Codex runs with
 * the app's Codex keeps their rollouts and thread metadata on the version
 * the app reads (a mismatch made threads render empty in September 2026).
 * codex-acp 1.11.0 was checked against Codex 0.173.0 (initialize,
 * session/new, session/prompt starting a turn and writing its rollout);
 * an older app Codex is never used, since the adapter may need what it
 * lacks. AcpClient falls back to the pinned binary when this one does not
 * open the session. RELAY_CODEX_ACP_APP_BINARY=0 turns this off.
 */
export function codexAppAcpBinary({
  env = process.env,
  appBinary = installedApps.codexAppBinary({ env }),
  pinnedVersion = pinnedCodexVersion,
  version = codexBinaryVersion,
} = {}) {
  if (env.RELAY_CODEX_ACP_APP_BINARY === "0" || !appBinary) return "";
  const pinned = typeof pinnedVersion === "function" ? pinnedVersion() : pinnedVersion;
  const found = version(appBinary);
  return compareVersions(found, pinned) >= 0 ? appBinary : "";
}
