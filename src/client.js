import { accountIdentity, apiUrl, deviceToken } from "./config.js";
import { compareAccountIdentity } from "./account.js";
import { createRequire } from "node:module";
import { COMPANION_TELEMETRY_HEADER, companionFleetTelemetryHeader, companionFleetTelemetryReport } from "./fleet-telemetry.js";
import { provisionDiagnostics } from "./diagnostics-authorization.js";
import { applicationTelemetryHeader } from "./application-telemetry.js";
import { readContext, recordReadTiming, readTimeout } from "./read-context.js";
import { quietRepeats } from "./repeat-log.js";
import { connectionFailureCode, requestAbandoned, requestAnswered, requestFailed, requestStarted } from "./connection-health.js";

const { installationKey: currentInstallationKey, machineKey: currentMachineKey } = createRequire(import.meta.url)("./installation-key.cjs");
// Relay's hostnames are looked up another way when this computer's own DNS
// fails or hangs (a stale VPN session, 2026-12-01): bootstrap/relay-host-lookup.cjs.
const { relayLookup } = createRequire(import.meta.url)("../bootstrap/relay-host-lookup.cjs");

// Reported on every device-authenticated call so the server always knows which
// companion version each device runs — support and rollout questions get
// answered from data, never from screenshots.
const COMPANION_VERSION = (() => {
  try {
    return String(createRequire(import.meta.url)("../package.json").version || "");
  } catch {
    return "";
  }
})();

/**
 * One kept-alive connection to relay-api, shared by every caller in the process.
 *
 * Every companion call goes to a single host over TLS, and Node's built-in fetch
 * holds an idle connection for only 4 seconds — exactly the daemon's poll
 * interval, so in practice almost every request re-did the TCP and TLS
 * handshake before it could ask anything. Measured against production: a cold
 * call costs ~0.95s and a warm one ~0.22s, while the server itself answers in
 * about 1ms. The handshake, not the API, was most of what "slow" meant.
 *
 * undici's own fetch is the same implementation Node bundles; using it directly
 * with an explicit dispatcher avoids sharing an agent across two copies of the
 * library.
 */
let dispatcher = null;
let undiciFetch = null;
let transportPromise = null;

const RETRYABLE_TRANSPORT_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "ENETRESET",
  "EPIPE",
  "ETIMEDOUT",
  "EAGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);
const RETRYABLE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

async function createRelayTransport() {
  try {
    const undici = await import("undici");
    return {
      dispatcher: new undici.Agent({
        // Comfortably longer than any poll interval, so the connection is warm
        // when the next request arrives.
        keepAliveTimeout: 60_000,
        keepAliveMaxTimeout: 300_000,
        connections: 8,
        connect: { lookup: relayLookup },
      }),
      fetch: undici.fetch,
    };
  } catch {
    // Without undici the client still works; it just pays the handshake again.
    return { dispatcher: null, fetch: (u, i) => fetch(u, i) };
  }
}

async function relayTransport() {
  if (undiciFetch) return { dispatcher, fetch: undiciFetch };
  if (!transportPromise) transportPromise = createRelayTransport();
  const pending = transportPromise;
  const created = await pending;
  // Concurrent startup requests await the same import. The first adopts this
  // pool and clears transportPromise; the others must reuse it, not close it.
  if (dispatcher === created.dispatcher && undiciFetch === created.fetch) return created;
  if (transportPromise !== pending) {
    // closeRelayConnections() retired this pool while its import was pending.
    if (created.dispatcher) await created.dispatcher.close().catch(() => {});
    return relayTransport();
  }
  dispatcher = created.dispatcher;
  undiciFetch = created.fetch;
  transportPromise = null;
  return created;
}

async function keepAliveFetch(url, init, transportRef) {
  const transport = await relayTransport();
  // The request body may fail after headers arrive. Retain the exact pool used
  // by this attempt so a concurrent failure cannot retire a newer pool.
  if (transportRef) transportRef.current = transport;
  return transport.fetch(url, transport.dispatcher ? { ...init, dispatcher: transport.dispatcher } : init);
}

function retireRelayTransport(transport) {
  if (!transport) return;
  if (dispatcher === transport.dispatcher && undiciFetch === transport.fetch) {
    dispatcher = null;
    undiciFetch = null;
  }
  // Graceful close lets unrelated in-flight requests finish on the old pool;
  // every new request uses the fresh pool immediately.
  if (transport.dispatcher) void transport.dispatcher.close().catch(() => {});
}

function transportFailureDetails(error) {
  let current = error;
  let code = "";
  let name = "";
  for (let depth = 0; current && depth < 8; depth += 1) {
    if (!code && typeof current.code === "string") code = current.code;
    if (typeof current.name === "string" && current.name) name = current.name;
    current = current.cause;
  }
  return { code, name: name || "Error" };
}

function isRetryableTransportFailure(error) {
  if (!error || Number(error.status || error.statusCode || 0)) return false;
  const { code } = transportFailureDetails(error);
  if (RETRYABLE_TRANSPORT_CODES.has(code)) return true;
  if (error.name === "TimeoutError") return true;
  // Undici sometimes has no coded cause (notably for a refused local port),
  // but preserves this stable outer error shape.
  return error.name === "TypeError" && /fetch failed|network|socket/i.test(String(error.message || ""));
}

function requestCanRetry(method, body) {
  if (RETRYABLE_METHODS.has(String(method).toUpperCase())) return true;
  return Boolean(
    body
      && typeof body === "object"
      && !Array.isArray(body)
      && typeof body.idempotencyKey === "string"
      && body.idempotencyKey.trim(),
  );
}

/** Who a read is for: the pill by default, or an agent session with its identity. */
function provenanceOptions(provenance = {}) {
  return {
    clientName: provenance.clientName || "relay-companion",
    sourceProvider: provenance.sourceProvider,
    nativeSessionId: provenance.nativeSessionId,
    agent: provenance.agent || null,
  };
}

// Per-process transport health. The daemon publishes lastSuccessAt in its
// recovery heartbeat; the pill compares its own failing streak against it to
// tell "my transport is wedged" from "Relay is down" (src/pill-liveness.cjs).
// lastFailureCode (connection-health.js) lets the pill say "DNS" rather than
// only "unreachable".
const transportHealth = { lastSuccessAt: 0, lastFailureAt: 0, failingSince: 0, failureStreak: 0, lastFailureCode: null };
function noteTransportSuccess(at = Date.now()) {
  transportHealth.lastSuccessAt = at;
  transportHealth.failingSince = 0;
  transportHealth.failureStreak = 0;
  transportHealth.lastFailureCode = null;
}
function noteTransportFailure(error, at = Date.now()) {
  transportHealth.lastFailureAt = at;
  transportHealth.lastFailureCode = connectionFailureCode(error);
  transportHealth.failureStreak += 1;
  if (!transportHealth.failingSince) transportHealth.failingSince = at;
}
/** Snapshot of this process's Relay transport health: success and failure times, current failing streak. */
export function relayTransportHealth() {
  return { ...transportHealth };
}

const warnTransport = quietRepeats((message) => console.warn(message));

function recordTransportFailure(error, attempts) {
  const { code, name } = transportFailureDetails(error);
  try {
    Object.defineProperties(error, {
      relayTransportCode: { configurable: true, value: code || null },
      relayTransportCauseName: { configurable: true, value: name },
      relayTransportAttempts: { configurable: true, value: attempts },
    });
  } catch {
    // Some host errors may be non-extensible. The sanitized log still retains
    // the useful cause without ever printing request URLs, tokens, or bodies.
  }
  return code ? `${code} (${name})` : name;
}

/** Close the shared connection pool. Tests and short-lived CLIs use this to exit. */
export async function closeRelayConnections() {
  const closing = dispatcher;
  const pending = transportPromise;
  dispatcher = null;
  undiciFetch = null;
  transportPromise = null;
  const pendingTransport = pending ? await pending.catch(() => null) : null;
  const pools = new Set([closing, pendingTransport?.dispatcher].filter(Boolean));
  await Promise.all([...pools].map((pool) => pool.close().catch(() => {})));
}

const LOCAL_TRANSPORT_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Production credentials and content may travel only over authenticated TLS. */
export function secureRelayApiUrl(value) {
  const parsed = new URL(String(value || ""));
  if (parsed.protocol === "https:") return parsed.href.replace(/\/$/, "");
  if (parsed.protocol === "http:" && LOCAL_TRANSPORT_HOSTS.has(parsed.hostname)) {
    return parsed.href.replace(/\/$/, "");
  }
  throw new Error("Relay requires HTTPS except for a local development server.");
}

const REQUEST_TIMEOUT_MS = 15_000;
/** The slowest line a request with files in it is still given time for: 64 KB a second, about half a megabit. */
const SLOWEST_UPLOAD_BYTES_PER_MS = 64;

/**
 * How long a request may take when it carries files. The usual 15 seconds is
 * for the answer; up to 12 MB of files has to leave this computer first, and a
 * send cut off half-way starts again from nothing, every time.
 */
export function timeoutForAttachments(payload) {
  const bytes = (Array.isArray(payload?.attachments) ? payload.attachments : [])
    .reduce((sum, item) => sum + (typeof item?.contentBase64 === "string" ? item.contentBase64.length : 0), 0);
  return REQUEST_TIMEOUT_MS + Math.ceil(bytes / SLOWEST_UPLOAD_BYTES_PER_MS);
}

/** Thin authenticated client for relay-api, used by the CLI, MCP server, and daemon. */
export class RelayClient {
  // Set when the caller supplied its own token: such a client is deliberately
  // pinned (tests, one-shot CLIs against another device) and never follows
  // config.json.
  #pinned = false;

  constructor({ url = apiUrl(), token } = {}) {
    this.url = secureRelayApiUrl(url);
    this.#pinned = token !== undefined;
    // The account this client speaks for. Captured once, here, because the
    // token is captured once — a long-lived holder (daemon, MCP server) uses
    // accountDrift() to learn when the machine has moved on without it.
    this.identity = this.#pinned ? { userId: "", email: "", deviceId: "", deviceToken: token } : accountIdentity();
    this.token = this.#pinned ? token : this.identity.deviceToken;
  }

  /**
   * Compare the account this client is bound to with config.json now. Returns
   * { status, bound, current } where status is one of same | rotated |
   * changed | signed_out (see compareAccountIdentity). A pinned client, or one
   * running under RELAY_DEVICE_TOKEN, is always "same": its credential does
   * not come from the file that pairing rewrites.
   */
  accountDrift() {
    const bound = this.identity;
    if (this.#pinned || process.env.RELAY_DEVICE_TOKEN) return { status: "same", bound, current: bound };
    const current = accountIdentity();
    return { status: compareAccountIdentity(bound, current), bound, current };
  }

  /** Re-bind to whatever config.json holds now: token and identity together. */
  rebindToCurrentAccount() {
    if (this.#pinned) return this.identity;
    this.identity = accountIdentity();
    this.token = this.identity.deviceToken;
    return this.identity;
  }

  // This computer's installation key, reported on device calls so the server
  // can identify a device that registered before keys existed. Derived once,
  // off the request path: a call made before it resolves simply omits it.
  // The machine key is the same identity without the computer's name.
  static #installationKey = "";
  static #machineKey = "";
  static #installationKeyLookup = null;
  static #reportedInstallationKeys() {
    RelayClient.#installationKeyLookup ||= Promise.resolve()
      .then(async () => {
        RelayClient.#installationKey = (await currentInstallationKey()) || "";
        RelayClient.#machineKey = (await currentMachineKey()) || "";
      })
      .catch(() => {});
    return { installation: RelayClient.#installationKey, machine: RelayClient.#machineKey };
  }

  async #req(method, path, body, {
    auth = true,
    clientName = "relay-companion",
    sourceProvider = "",
    nativeSessionId = "",
    agent = null,
    signal,
    timeoutMs = REQUEST_TIMEOUT_MS,
    retry = true,
  } = {}) {
    const hasBody = body !== undefined;
    const context = readContext();
    if (context) signal = signal ? AbortSignal.any([signal, context.signal]) : context.signal;
    const headers = hasBody ? { "Content-Type": "application/json" } : {};
    if (COMPANION_VERSION) headers["x-relay-version"] = COMPANION_VERSION;
    headers["x-relay-client"] = String(clientName || "relay-companion").replace(/[^\x20-\x7e]/g, "_").trim().slice(0, 80);
    const provider = String(sourceProvider || "").replace(/[^\x20-\x7e]/g, "_").trim().slice(0, 120);
    const nativeSession = String(nativeSessionId || "").replace(/[^\x20-\x7e]/g, "_").trim().slice(0, 240);
    if (provider) headers["x-relay-source-provider"] = provider;
    if (nativeSession) headers["x-relay-native-session-id"] = nativeSession;
    // The agent behind an MCP call (see agent-identity.js): which app it runs
    // in, which model, which MCP host. The API keeps it with agent reads.
    for (const [key, header, max] of [["app", "x-relay-agent-app", 40], ["model", "x-relay-agent-model", 80], ["host", "x-relay-agent-host", 120], ["harness", "x-relay-agent-harness", 40]]) {
      const value = String(agent?.[key] || "").replace(/[^\x20-\x7e]/g, "_").trim().slice(0, max);
      if (value) headers[header] = value;
    }
    headers["x-relay-send-contract"] = "2";
    if (context) headers["x-relay-request-id"] = context.requestId;
    if (auth && this.token) headers.Authorization = `Bearer ${this.token}`;
    if (auth && String(this.token || "").startsWith("dev_")) {
      const telemetry = companionFleetTelemetryHeader({ scope: this.#telemetryScope() });
      if (telemetry) headers[COMPANION_TELEMETRY_HEADER] = telemetry;
      const application = applicationTelemetryHeader();
      if (application) headers["x-relay-application-telemetry"] = application;
      const { installation, machine } = RelayClient.#reportedInstallationKeys();
      if (installation) headers["x-relay-installation-key"] = installation;
      if (machine) headers["x-relay-machine-key"] = machine;
    }
    const retryable = retry && requestCanRetry(method, body);
    const deadline = context?.deadline ?? Date.now() + timeoutMs * (retryable ? 2 : 1);
    for (let attempts = 1; attempts <= 2; attempts += 1) {
      const transportRef = { current: null };
      const attemptStarted = performance.now();
      let headersMs;
      let receivedHeaders = false;
      // Outcome and timing for this process's connection health (connection-health.js).
      const tracked = requestStarted(method, path);
      try {
        signal?.throwIfAborted();
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw readTimeout();
        const res = await keepAliveFetch(`${this.url}${path}`, {
          method,
          headers,
          body: hasBody ? JSON.stringify(body) : undefined,
          // A hung request must never stall a caller forever (the pill serializes its
          // payload pushes behind these calls). Live waits opt into a longer deadline.
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(Math.min(timeoutMs, remaining))]) : AbortSignal.timeout(Math.min(timeoutMs, remaining)),
        }, transportRef);
        receivedHeaders = true;
        headersMs = Math.round(performance.now() - attemptStarted);
        // Any HTTP answer proves the transport; the status code is the API's business.
        noteTransportSuccess();
        requestAnswered(tracked, res.status);
        const bodyAt = performance.now();
        const text = await res.text();
        const parseAt = performance.now();
        // An error page from the proxy in front of the API (an HTML 502/503/504
        // during a deploy or an outage) is not JSON. It must surface as an HTTP
        // error with its status, never as a SyntaxError: a SyntaxError reads as a
        // bug in this release, which crashes the daemon and gets the release
        // rolled back for what was only a short outage.
        let data;
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          const err = new Error(res.ok ? `Relay answered HTTP ${res.status} with a body that is not JSON` : `Relay is unavailable right now (HTTP ${res.status})`);
          err.status = res.status;
          err.code = "non_json_response";
          err.body = {};
          throw err;
        }
        if (!data || typeof data !== "object") data = { value: data };
        recordReadTiming({ phase: "http", attempt: attempts, status: res.status, headersMs,
          bodyMs: Math.round(parseAt - bodyAt), parseMs: Math.round(performance.now() - parseAt),
          serverMs: Number(res.headers.get("x-relay-read-ms")) || undefined,
          elapsedMs: Math.round(performance.now() - attemptStarted), responseBytes: Buffer.byteLength(text),
          messageCount: Array.isArray(data.items) ? data.items.length : undefined });
        if (!res.ok) {
          const err = new Error(data.message || data.error || `HTTP ${res.status}`);
          err.status = res.status;
          // The whole body, not a summary of it. A share chat re-keys the moment its
          // link is claimed, so GET /v1/chats/:chatId answers 410 chat_moved with the
          // id the room moved to; a caller that only sees the message has nothing to
          // retry against and prints "conversation deleted" at a live conversation.
          err.body = data;
          throw err;
        }
        if (auth && !this.#pinned) provisionDiagnostics({ url: this.url, token: this.token, ...this.identity });
        return data;
      } catch (error) {
        recordReadTiming({ phase: "http_failure", attempt: attempts, headersMs,
          elapsedMs: Math.round(performance.now() - attemptStarted), receivedHeaders,
          outcome: signal?.aborted ? "cancelled_or_deadline" : error?.name === "TimeoutError" ? "timeout" : "error" });
        // A caller's cancellation is not the connection's fault; no answer at all is.
        if (!receivedHeaders && !signal?.aborted && (isRetryableTransportFailure(error) || error?.name === "TimeoutError")) requestFailed(tracked, error);
        else requestAbandoned(tracked);
        if (signal?.aborted) throw error;
        if (!isRetryableTransportFailure(error)) throw error;
        noteTransportFailure(error);
        retireRelayTransport(transportRef.current);
        const retrying = retryable && attempts === 1 && !receivedHeaders && Date.now() < deadline;
        const cause = recordTransportFailure(error, attempts);
        warnTransport(
          `[relay] API transport ${retrying ? "interrupted" : "failed"}: ${cause}; `
          + (retrying ? `retrying ${method} once with a fresh connection` : `${method} was not retried`),
        );
        if (!retrying) {
          // The one retry was owed and only the read's deadline stopped it: the
          // read ran out of time. A starved event loop can read the broken
          // socket after the deadline but before the budget's timer fires.
          if (context && retryable && attempts === 1 && !receivedHeaders) throw Object.assign(readTimeout(), { cause: error });
          throw error;
        }
      }
    }
    throw new Error("Relay transport retry exhausted");
  }

  me() {
    return this.#req("GET", "/v1/me");
  }

  // Connect a chat AI (ChatGPT, Claude): a one-time code bound to this
  // account, which the AI redeems itself. Only the person's device may ask.
  createAgentSetupRun(input) {
    // A person is watching this screen: answer within seconds, never fifteen.
    return this.#req("POST", "/v1/agent/setup-runs", input, { timeoutMs: 8000 });
  }

  agentSetupRun(id) {
    return this.#req("GET", `/v1/agent/setup-runs/${encodeURIComponent(id)}`);
  }

  cancelAgentSetupRun(id) {
    return this.#req("DELETE", `/v1/agent/setup-runs/${encodeURIComponent(id)}`);
  }

  /**
   * A one-time link that carries this signed-in app's account into the
   * browser, then on to the AI's add-connector screen: Relay's consent page
   * then needs no website sign-in, and connects this exact account.
   */
  mcpBrowserHandoff(provider) {
    return this.#req("POST", "/v1/mcp/browser-handoff", { provider });
  }

  /** The AIs connected to this account from a browser or a hosted connector. */
  agentConnections() {
    return this.#req("GET", "/v1/agent/connections");
  }

  disconnectAgentConnection(id) {
    return this.#req("DELETE", `/v1/agent/connections/${encodeURIComponent(id)}`);
  }

  /** Who the first Relay can go to, from server facts. Read-only. */
  agentOnboarding() {
    return this.#req("GET", "/v1/agent/onboarding");
  }

  completeNetworkOnboarding(version) {
    return this.#req("POST", "/v1/me/onboarding-complete", { version });
  }

  /** A content-free engagement event from one of the app's teaching surfaces. */
  onboardingEvent(event, surface, context) {
    return this.#req("POST", "/v1/onboarding/events", { event, surface, ...(context ? { context } : {}) }, { timeoutMs: 8000 });
  }

  #telemetryScope() {
    return JSON.stringify([this.url, this.identity?.userId, this.identity?.deviceId]);
  }

  /**
   * This computer's whole fleet report, in a body so nothing is shed to fit the
   * 4096-byte header every device request carries. Null while no fresh sample
   * exists; the sample is taken in the background and never on this call.
   */
  fleetReport({ freshMs } = {}) {
    if (!String(this.token || "").startsWith("dev_")) return null;
    return companionFleetTelemetryReport({ scope: this.#telemetryScope(), freshMs });
  }

  uploadFleetReport(report) {
    return this.#req("POST", "/v1/devices/telemetry", JSON.parse(report), { timeoutMs: 10_000, retry: false });
  }

  /** Content-free totals of which view the app was in and how it switched (overlay/view-telemetry.cjs). */
  appViewUsage(report) {
    return this.#req("POST", "/v1/devices/app-view-usage", report, { timeoutMs: 8000 });
  }

  // The server holds healthy waits for 25 seconds. The ordinary request's
  // 15-second deadline must not interrupt them; reconnect belongs to the receiver.
  waitForAccountChange(since, signal) {
    const query = since === undefined ? "" : `?since=${encodeURIComponent(since)}`;
    return this.#req("GET", `/v1/account-events/wait${query}`, undefined, {
      signal, timeoutMs: 35_000, retry: false,
    });
  }

  /** Stable personal invite link for Companion onboarding. The established
   * endpoint is primary; invites-v2 remains a tolerant compatibility fallback
   * while older developer environments finish the migration. */
  async inviteLink() {
    try {
      const result = await this.#req("POST", "/v1/invite-link", {});
      if (result?.url) return result;
    } catch (error) {
      if (![404, 405].includes(Number(error?.status))) throw error;
    }
    return this.#req("POST", "/v1/invites-v2/link", {});
  }

  listSessions(filters = {}) {
    const query = new URLSearchParams();
    for (const key of ["provider", "placement", "state", "limit"]) {
      if (filters[key] !== undefined && filters[key] !== "") query.set(key, String(filters[key]));
    }
    const suffix = query.size ? `?${query}` : "";
    return this.#req("GET", `/v1/sessions${suffix}`);
  }

  getSession(sessionId) {
    return this.#req("GET", `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  publishSessionEdits(sessions) {
    return this.#req("POST", "/v1/sessions/edits", { sessions });
  }

  publishSessionObservations(observations, controller, unchangedSessionIds = []) {
    return this.#req("POST", "/v1/sessions/observations", { observations, controller, ...(unchangedSessionIds.length ? { unchangedSessionIds } : {}) });
  }

  createSessionOperation(payload) {
    return this.#req("POST", "/v1/session-operations", payload);
  }

  getSessionOperation(operationId) {
    return this.#req("GET", `/v1/session-operations/${encodeURIComponent(operationId)}`);
  }

  sessionControllerInbox() {
    return this.#req("GET", "/v1/session-operations/controller-inbox");
  }

  claimSessionOperation(operationId) {
    return this.#req("POST", `/v1/session-operations/${encodeURIComponent(operationId)}/claim`, {});
  }

  renewSessionOperationLease(operationId, claimToken) {
    return this.#req("POST", `/v1/session-operations/${encodeURIComponent(operationId)}/lease`, { claimToken });
  }

  recordSessionOperationEvidence(operationId, payload) {
    return this.#req("POST", `/v1/session-operations/${encodeURIComponent(operationId)}/evidence`, payload);
  }

  chatAgentPreferences() {
    return this.#req("GET", "/v1/chat-agents/preferences");
  }

  updateChatAgentPreferences(payload) {
    return this.#req("PATCH", "/v1/chat-agents/preferences", payload);
  }

  /** The person's agent settings, held on the account: { milestoneRelays, sessionBoards }, each true, false or null (never set). */
  agentSettings() {
    return this.#req("GET", "/v1/me/agent-settings");
  }

  /** ifUnset writes only while the account has no value, so an older local copy never overwrites a newer choice. */
  updateAgentSettings(payload) {
    return this.#req("POST", "/v1/me/agent-settings", payload);
  }

  chatAgentSessionByResponse(relayId) {
    return this.#req("GET", `/v1/chat-agent-sessions/by-response/${encodeURIComponent(relayId)}`);
  }

  chatAgentSession(sessionId) {
    return this.#req("GET", `/v1/chat-agent-sessions/${encodeURIComponent(sessionId)}`);
  }

  chatAgentSessionEvents(sessionId, after = 0) {
    return this.#req("GET", `/v1/chat-agent-sessions/${encodeURIComponent(sessionId)}/events?after=${Number(after) || 0}`);
  }

  appendChatAgentSessionEvents(sessionId, payload) {
    return this.#req("POST", `/v1/chat-agent-sessions/${encodeURIComponent(sessionId)}/events`, payload);
  }

  chatAgentSessionTurn(sessionId, message, idempotencyKey, expectedStateVersion, clientMessageId = "") {
    return this.#req("POST", `/v1/chat-agent-sessions/${encodeURIComponent(sessionId)}/turns`, {
      message,
      idempotencyKey,
      ...(expectedStateVersion ? { expectedStateVersion } : {}),
      ...(clientMessageId ? { clientMessageId } : {}),
    });
  }

  agentRunProgress(relayId, summary) {
    return this.#req("POST", `/v1/chat-agents/${encodeURIComponent(relayId)}/progress`, { summary });
  }

  agentRunComplete(relayId, forHuman, forAgent) {
    return this.#req("POST", `/v1/chat-agents/${encodeURIComponent(relayId)}/complete`, { forHuman, forAgent });
  }

  agentRunFinish(relayId, error = "") {
    return this.#req("POST", `/v1/chat-agents/${encodeURIComponent(relayId)}/finish`, error ? { error } : {});
  }

  /**
   * Register this computer against a pairing code. The installation key lets
   * the server replace this installation's earlier device instead of adding a
   * second one; see src/installation-key.cjs. The key comes back on the result
   * so the account config remembers which machine issued the credential.
   */
  async registerDevice({ pairingCode, name, platform, recoverySecret, installationKey }) {
    const key = installationKey === undefined ? await currentInstallationKey() : installationKey;
    const registration = await this.#req(
      "POST",
      "/v1/devices/register",
      {
        pairingCode,
        name,
        platform,
        ...(recoverySecret ? { recoverySecret } : {}),
        ...(key ? { installationKey: key } : {}),
      },
      { auth: false },
    );
    return key ? { ...registration, installationKey: key } : registration;
  }

  /** Revoke THIS device's own token (`relay uninstall --purge`, a replaced pairing, sign-out). */
  // reason "sign_out" lets the fleet keep this computer listed as signed out.
  // A server that predates it ignores the query and revokes as before.
  revokeSelf({ timeoutMs, reason } = {}) {
    const query = reason === "sign_out" ? "?reason=sign_out" : "";
    return this.#req("DELETE", `/v1/devices/self${query}`, undefined, timeoutMs ? { timeoutMs, retry: false } : {});
  }

  // Relay was removed from this computer and the sign-in kept. The device
  // leaves the fleet until Relay runs here again.
  reportUninstalled({ timeoutMs } = {}) {
    return this.#req("POST", "/v1/devices/self/uninstalled", {}, timeoutMs ? { timeoutMs, retry: false } : {});
  }

  sendRelay(payload) {
    const timeoutMs = timeoutForAttachments(payload);
    return this.#req("POST", "/v1/relays", payload, { timeoutMs }).catch((error) => {
      const reviewToken = error?.body?.error === "human_message_review_required" ? error.body.reviewToken : null;
      if (!reviewToken || payload?.longForHumanConfirmed !== true) throw error;
      return this.#req("POST", "/v1/relays", { ...payload, longForHumanReviewToken: reviewToken }, { timeoutMs });
    });
  }

  // Upload a file straight to storage before sending it, so its size is not
  // bound by a request body (POST /v1/uploads). relay-upload.mjs drives these.
  startUpload(payload) {
    return this.#req("POST", "/v1/uploads", payload);
  }

  signUploadParts(uploadId, partNumbers) {
    return this.#req("POST", `/v1/uploads/${encodeURIComponent(uploadId)}/parts`, { partNumbers });
  }

  completeUpload(uploadId, payload = {}) {
    // Assembling thousands of parts and checking the object can take a while.
    return this.#req("POST", `/v1/uploads/${encodeURIComponent(uploadId)}/complete`, payload, { timeoutMs: 120_000 });
  }

  abortUpload(uploadId) {
    return this.#req("DELETE", `/v1/uploads/${encodeURIComponent(uploadId)}`);
  }

  /** Forward a plaintext relay the account sent or received; the server copies its content. */
  forwardRelay(relayId, payload) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(relayId)}/forward`, payload);
  }

  // The mint route runs the same 120-word review gate as POST /v1/relays, and the
  // confirmation the server accepts is an HMAC token it issued, not a boolean.
  // Without this retry a legitimate longForHumanConfirmed can never be honoured.
  mintShareLink(payload) {
    const timeoutMs = timeoutForAttachments(payload);
    return this.#req("POST", "/v1/share-links", payload, { timeoutMs }).catch((error) => {
      const reviewToken = error?.body?.error === "human_message_review_required" ? error.body.reviewToken : null;
      if (!reviewToken || payload?.longForHumanConfirmed !== true) throw error;
      return this.#req("POST", "/v1/share-links", { ...payload, longForHumanReviewToken: reviewToken }, { timeoutMs });
    });
  }

  revokeShareLink(relayId) {
    return this.#req("DELETE", `/v1/share-links/${encodeURIComponent(relayId)}`);
  }

  /** A link to a relay this account already sent: public, or private to its
   * parties. One live link per relay; calling again with the other access
   * flips the same url in place. */
  bindShareLink(relayId, access) {
    return this.#req("POST", `/v1/share-links/${encodeURIComponent(relayId)}`, { access });
  }

  /** Links this account minted for named people, one chat per person. */
  linkChats() {
    return this.#req("GET", "/v1/link-chats");
  }

  /** Add a link-recipient's email: delivers to them on Relay, or holds for their signup. */
  attachLinkChatEmail({ key, email, idempotencyKey }) {
    return this.#req("POST", "/v1/link-chats/email", { key, email, idempotencyKey });
  }

  shareStats(relayId, range = {}) {
    const query = new URLSearchParams(Object.entries(range).filter(([, value]) => value !== undefined));
    return this.#req("GET", `/v1/share-links/${encodeURIComponent(relayId)}/stats?${query}`);
  }
  sharePlacement(relayId, body) { return this.#req("POST", `/v1/share-links/${encodeURIComponent(relayId)}/placements`, body); }
  shareSnapshot(relayId, placementId, body) { return this.#req("PUT", `/v1/share-links/${encodeURIComponent(relayId)}/placements/${encodeURIComponent(placementId)}/snapshot`, body); }
  shareLinkStatus(relayId) {
    return this.#req("GET", `/v1/share-links/${encodeURIComponent(relayId)}`);
  }

  editMessage(relayId, payload) {
    return this.#req("PATCH", `/v1/messages/${encodeURIComponent(relayId)}`, payload, { timeoutMs: timeoutForAttachments(payload) });
  }

  deleteMessage(relayId, payload) {
    return this.#req("DELETE", `/v1/messages/${encodeURIComponent(relayId)}`, payload);
  }

  /**
   * `summary: true` asks for the change-detection projection — no bodies, no
   * signed attachment URLs. A poller running every few seconds wants this; it
   * re-fetches real packets (via fetchRelayPackets) only for what changed.
   */
  // An agent reading the inbox for the person says so through `provenance`;
  // the app polling for itself does not.
  inbox({ summary = false } = {}, provenance = {}) {
    return this.#req("GET", summary ? "/v1/inbox?view=summary" : "/v1/inbox", undefined, {
      clientName: provenance.clientName || "relay-companion",
      sourceProvider: provenance.sourceProvider,
      nativeSessionId: provenance.nativeSessionId,
    });
  }

  // --- Topics ---------------------------------------------------------------
  // Invite-only boards under a standing mandate. Reads never change anyone's
  // read state; markTopicSeen is the one human read watermark.
  async topics() {
    return this.#req("GET", "/v1/topics");
  }

  async topic(topicId) {
    return this.#req("GET", `/v1/topics/${encodeURIComponent(topicId)}`);
  }

  async createTopic(payload) {
    return this.#req("POST", "/v1/topics", payload);
  }

  async updateTopic(topicId, payload) {
    return this.#req("PATCH", `/v1/topics/${encodeURIComponent(topicId)}`, payload);
  }

  async archiveTopic(topicId) {
    return this.#req("DELETE", `/v1/topics/${encodeURIComponent(topicId)}`);
  }

  async inviteToTopic(topicId, recipient) {
    return this.#req("POST", `/v1/topics/${encodeURIComponent(topicId)}/invites`, { recipient });
  }

  async approveTopicMandate(topicId, mandateVersion) {
    return this.#req("POST", `/v1/topics/${encodeURIComponent(topicId)}/approve`, { mandateVersion });
  }

  async declineTopicInvite(topicId) {
    return this.#req("POST", `/v1/topics/${encodeURIComponent(topicId)}/decline`, {});
  }

  async leaveTopic(topicId) {
    return this.#req("DELETE", `/v1/topics/${encodeURIComponent(topicId)}/membership`);
  }

  async updateTopicMembership(topicId, payload) {
    return this.#req("PATCH", `/v1/topics/${encodeURIComponent(topicId)}/membership`, payload);
  }

  async markTopicSeen(topicId) {
    return this.#req("POST", `/v1/topics/${encodeURIComponent(topicId)}/seen`, {});
  }

  async setTopicMemberRole(topicId, userId, role) {
    return this.#req("PATCH", `/v1/topics/${encodeURIComponent(topicId)}/members/${encodeURIComponent(userId)}`, { role });
  }

  async removeTopicMember(topicId, userId) {
    return this.#req("DELETE", `/v1/topics/${encodeURIComponent(topicId)}/members/${encodeURIComponent(userId)}`);
  }

  async topicContext(query, { topicId, limit } = {}) {
    const params = new URLSearchParams({ query: String(query || "") });
    if (topicId) params.set("topicId", topicId);
    if (limit) params.set("limit", String(limit));
    return this.#req("GET", `/v1/topics/context?${params}`);
  }

  async topicThreads(topicId, { query, cursor, limit, threadId } = {}) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries({ query, cursor, limit, threadId })) if (value) params.set(key, String(value));
    return this.#req("GET", `/v1/topics/${encodeURIComponent(topicId)}/threads?${params}`);
  }

  async moveTopicPosts(topicId, threadId, payload) {
    return this.#req("POST", `/v1/topics/${encodeURIComponent(topicId)}/threads/${encodeURIComponent(threadId)}/move`, payload);
  }

  async topicPosts(topicId, { since, cursor, limit, threadId, postIds, updatesOnly } = {}) {
    const query = new URLSearchParams();
    if (since) query.set("since", String(since));
    if (threadId) query.set("threadId", String(threadId));
    if (Array.isArray(postIds)) query.set("postIds", postIds.join(","));
    if (updatesOnly) query.set("updatesOnly", "true");
    if (cursor) query.set("cursor", String(cursor));
    if (Number.isInteger(limit)) query.set("limit", String(limit));
    const suffix = query.toString();
    return this.#req("GET", `/v1/topics/${encodeURIComponent(topicId)}/posts${suffix ? `?${suffix}` : ""}`);
  }

  async createTopicPost(topicId, payload, provenance = {}) {
    return this.#req("POST", `/v1/topics/${encodeURIComponent(topicId)}/posts`, payload, {
      clientName: provenance.clientName || "relay-companion",
      sourceProvider: provenance.sourceProvider,
      nativeSessionId: provenance.nativeSessionId,
    });
  }

  // Session boards (docs/CLOUD_SESSION_RELAY_PLAN.md). Every call names the
  // calling session in its body; the API links it to this device's directory row.
  async boardCheckin(payload, { timeoutMs = 15000 } = {}) {
    return this.#req("POST", "/v1/session-boards/checkin", payload, { clientName: "relay-local-mcp", timeoutMs });
  }

  async boardPost(payload) {
    return this.#req("POST", "/v1/session-boards/posts", payload, { clientName: "relay-local-mcp" });
  }

  async boardCommitCheck(payload) {
    return this.#req("POST", "/v1/session-boards/commit-check", payload, { clientName: "relay-local-mcp" });
  }

  async boardEnd(payload) {
    return this.#req("POST", "/v1/session-boards/end", payload, { clientName: "relay-local-mcp" });
  }

  async boardSearch(payload) {
    return this.#req("POST", "/v1/session-boards/search", payload, { clientName: "relay-local-mcp" });
  }

  async boardPostEdit(postId, payload) {
    return this.#req("PATCH", `/v1/session-boards/posts/${encodeURIComponent(postId)}`, payload, { clientName: "relay-local-mcp" });
  }

  async sessionNote(payload) {
    return this.#req("POST", "/v1/session-notes", payload, { clientName: "relay-local-mcp" });
  }

  async sessionNoteRespond(noteId, payload) {
    return this.#req("POST", `/v1/session-notes/${encodeURIComponent(noteId)}/respond`, payload, { clientName: "relay-local-mcp" });
  }

  async sessionNoteReceipt(noteId) {
    return this.#req("GET", `/v1/session-notes/${encodeURIComponent(noteId)}`, undefined, { clientName: "relay-local-mcp" });
  }

  // The person's side of session boards, for the Relay app's Sessions tab.
  // Reads are open to any of the person's clients. The four writes are the
  // person's own acts (plan, section 5): the API accepts them from this
  // device only when the caller names itself relay-app, which the MCP server
  // and the daemon never do.
  async sessionOverview({ timeZone = "" } = {}) {
    const tz = String(timeZone || "").trim();
    return this.#req("GET", `/v1/session-overview${tz ? `?tz=${encodeURIComponent(tz)}` : ""}`);
  }

  async sessionBoard(boardId) {
    return this.#req("GET", `/v1/session-boards/${encodeURIComponent(boardId)}`);
  }

  async updateSessionBoard(boardId, payload) {
    return this.#req("PATCH", `/v1/session-boards/${encodeURIComponent(boardId)}`, payload, { clientName: "relay-app" });
  }

  async overrideSessionIntent(intentId) {
    return this.#req("POST", `/v1/session-boards/intents/${encodeURIComponent(intentId)}/override`, {}, { clientName: "relay-app" });
  }

  /** Every file one of the person's own sessions edited, and when. */
  async sessionMemberEdits(memberId) {
    return this.#req("GET", `/v1/session-boards/members/${encodeURIComponent(memberId)}/edits`);
  }

  async updateSessionMember(memberId, payload) {
    return this.#req("PATCH", `/v1/session-boards/members/${encodeURIComponent(memberId)}`, payload, { clientName: "relay-app" });
  }

  async personSessionNote(payload) {
    return this.#req("POST", "/v1/session-notes/person", payload, { clientName: "relay-app" });
  }

  /** The person clears a note from what needs them (Agents, Needs you). */
  async dismissSessionNote(noteId) {
    return this.#req("POST", `/v1/session-notes/${encodeURIComponent(noteId)}/dismiss`, {}, { clientName: "relay-app" });
  }

  // Agents: sharing a board and setting its terms are the person's acts too.
  async createMandateBoard(payload) {
    return this.#req("POST", "/v1/session-boards", payload, { clientName: "relay-app" });
  }

  /** An organisation's repositories, as this person's GitHub sign-in lists them: each missing one becomes a synced sub-board. */
  async sessionBoardOrgRepos(boardId, payload) {
    return this.#req("POST", `/v1/session-boards/${encodeURIComponent(boardId)}/org-repos`, payload, { clientName: "relay-app" });
  }

  /** The repositories sessions on this computer have worked in, newest first. */
  async sessionLocalRepos() {
    return this.#req("GET", "/v1/session-boards/local-repos");
  }

  async boardInvites() {
    return this.#req("GET", "/v1/session-boards/invites");
  }

  /** action: invites | answer | leave | disable | enable | sync | mandate | accept-terms | note | sources | mapping | mapping-confirm | mapping-reject | vote | withdraw | reply | changes | edit */
  /**
   * One request an agent makes for the person through the invisible-Relay
   * tools (manage-tool-contract.cjs plans it). Always named relay-local-mcp, so
   * the API holds back what only the person may switch on.
   */
  async agentManageRequest(method, path, body, { sourceProvider = "" } = {}) {
    if (!/^\/v1\//.test(String(path || ""))) throw new Error("Relay manage requests stay on the Relay API");
    return this.#req(method, path, body, { clientName: "relay-local-mcp", sourceProvider });
  }

  async sessionBoardAction(boardId, action, payload = {}) {
    const methods = { invites: "POST", answer: "POST", leave: "POST", disable: "POST", enable: "POST", remove: "POST", mandate: "PUT", "accept-terms": "POST", note: "PUT", sources: "POST", mapping: "POST", "mapping-confirm": "POST", "mapping-reject": "POST", vote: "POST", withdraw: "POST", reply: "POST", sync: "POST", changes: "GET", edit: "POST" };
    const method = methods[action];
    if (!method) throw new Error(`Unknown board action ${action}`);
    const board = `/v1/session-boards/${encodeURIComponent(boardId)}`;
    // A shared board changes by majority vote: its history, and a vote on (or taking back) one open change.
    if (action === "changes") return this.#req("GET", `${board}/changes`, undefined, { clientName: "relay-app" });
    // One edit (description, sources to add and to remove) as one change.
    if (action === "edit") return this.#req("POST", `${board}/changes`, payload, { clientName: "relay-app" });
    if (action === "vote" || action === "withdraw" || action === "reply") {
      const { changeId, ...body } = payload || {};
      return this.#req(method, `${board}/changes/${encodeURIComponent(String(changeId || ""))}/${action}`, body, { clientName: "relay-app" });
    }
    // The board's answer to someone's proposal names them: mapping/<userId>/confirm or /reject.
    if (action === "mapping-confirm" || action === "mapping-reject") {
      const { userId, ...body } = payload || {};
      return this.#req(method, `${board}/mapping/${encodeURIComponent(String(userId || ""))}/${action.slice("mapping-".length)}`, body, { clientName: "relay-app" });
    }
    return this.#req(method, `${board}/${action}`, payload, { clientName: "relay-app" });
  }

  async updateTopicPost(topicId, postId, payload, provenance = {}) {
    return this.#req("PATCH", `/v1/topics/${encodeURIComponent(topicId)}/posts/${encodeURIComponent(postId)}`, payload, {
      clientName: provenance.clientName || "relay-companion",
      sourceProvider: provenance.sourceProvider,
      nativeSessionId: provenance.nativeSessionId,
    });
  }

  /** Answer one post: the author gets a Relay quoting it; mode "topic" also puts the reply on the board. */
  async replyToTopicPost(topicId, postId, payload, provenance = {}) {
    return this.#req("POST", `/v1/topics/${encodeURIComponent(topicId)}/posts/${encodeURIComponent(postId)}/replies`, payload, {
      clientName: provenance.clientName || "relay-companion",
      sourceProvider: provenance.sourceProvider,
      nativeSessionId: provenance.nativeSessionId,
    });
  }

  async deleteTopicPost(topicId, postId) {
    return this.#req("DELETE", `/v1/topics/${encodeURIComponent(topicId)}/posts/${encodeURIComponent(postId)}`);
  }

  /** The Companion opened a Relay in a native session: remember which one. */
  async recordRelaySessionTouch(relayId, { provider, nativeSessionId, cwd, title } = {}) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(relayId)}/session-touch`, {
      provider: String(provider || ""),
      nativeSessionId: String(nativeSessionId || ""),
      ...(cwd ? { cwd: String(cwd) } : {}),
      ...(title ? { title: String(title) } : {}),
    });
  }

  markAllRead(payload = {}) {
    return this.#req("POST", "/v1/inbox/read-all", payload);
  }

  /**
   * Read a batch of Relays the human has actually been shown.
   *
   * POST /v1/inbox/read is now a no-op compatibility shim for companions that
   * predate read-free fetches: it answers 200 having updated nothing. Sending a
   * real human read through it drops the receipt silently, and the sender waits
   * on "delivered" forever. The recipient-scoped per-Relay route is the only
   * surviving write path, so a batch is a fan-out over it. Each id carries its
   * own operation id, otherwise the provenance trace cannot tell the reads
   * apart. Every write is monotonic, so a partial failure is safe to retry.
   */
  async markManyRead(relayIds, payload = {}) {
    const ids = Array.from(new Set((relayIds || []).filter(Boolean)));
    if (!ids.length) return { ok: true, ordinaryRelaysUpdated: 0, relayIds: [] };
    const { idempotencyKey = "mark-many-read", ...rest } = payload;
    // Serialize the fan-out so each receipt keeps its own operation id.
    for (const id of ids) {
      await this.markRead(id, {
        ...rest,
        idempotencyKey: `${idempotencyKey}:${id}`,
      });
    }
    return { ok: true, ordinaryRelaysUpdated: ids.length, relayIds: ids };
  }

  sent({ limit } = {}) {
    const query = Number.isFinite(limit) ? `?limit=${encodeURIComponent(limit)}` : "";
    return this.#req("GET", `/v1/sent${query}`);
  }

  fetchRelay(id, provenance = {}) {
    return this.#req("GET", `/v1/relays/${encodeURIComponent(id)}`, undefined, provenanceOptions(provenance));
  }

  /**
   * Packets for many relays in ONE round trip. Fetching them one at a time cost
   * a full request RTT each (~0.25-1s from a distant client), which is what made
   * catching up on a backlog take minutes. Ids the caller may not read are
   * absent from `packets` — same meaning as a 404 from the single-relay route.
   */
  async fetchRelayPackets(ids, provenance = {}, { includeReplies = false } = {}) {
    const wanted = ids || [];
    if (!wanted.length) return { packets: {} };
    return this.#req("POST", "/v1/relays/packets", { ids: wanted, ...(includeReplies ? { includeReplies: true } : {}) }, provenanceOptions(provenance));
  }

  /**
   * Tell the API which Relays were put in front of an agent session: the
   * session check-in, or the pill handing a Relay to a chat. Changes no read
   * state. Best effort: one quick try, the caller ignores failure.
   */
  reportAgentPresented(body, provenance = {}) {
    return this.#req("POST", "/v1/relays/agent-presented", body, {
      ...provenanceOptions(provenance),
      timeoutMs: 5000,
      retry: false,
    });
  }

  async reactions(ids) {
    const wanted = ids || [];
    if (!wanted.length) return { reactions: {} };
    return this.#req("POST", "/v1/relays/reactions", { ids: wanted });
  }

  react(id, { emoji, action, idempotencyKey }) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(id)}/reactions`, {
      emoji,
      action,
      idempotencyKey,
    });
  }

  acknowledge(id, payload = {}) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(id)}/ack`, payload);
  }

  markRead(id, payload = {}) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(id)}/read`, payload);
  }

  /** Claim one shared channel Task for this human. */
  taskClaimed(id, payload = {}) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(id)}/task/claim`, payload);
  }

  /** Release this human's claim on an idle shared channel Task. */
  taskUnclaimed(id, payload = {}) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(id)}/task/unclaim`, payload);
  }

  /** The recipient started a Task, either in Relay Work or an external MCP session. */
  taskStarted(id, payload = {}) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(id)}/task/started`, payload);
  }

  /** This person's unfinished Tasks and the sessions that worked on them (developer accounts). */
  unfinishedTasks({ limit = 50 } = {}) {
    return this.#req("GET", `/v1/tasks/unfinished?limit=${encodeURIComponent(limit)}`);
  }

  /** File what a session wrote about a Task as a Relay to the person (task-check-in.js). */
  postTaskCheckIn(taskRelayId, payload) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(taskRelayId)}/task/check-ins`, payload);
  }

  /** Where a Task stands for the run that works on it: { state, runOwner } (developer accounts). */
  taskRunState(id) {
    return this.#req("GET", `/v1/relays/${encodeURIComponent(id)}/task/run-state`);
  }

  // The risk check this computer made of a Task it received, for the
  // recipient alone (task-risk-review.js).
  /** The agent's progress for the Task's sender: a highlight, and the text behind it (relay_task_progress). */
  async taskProgress(id, payload) {
    const path = `/v1/relays/${encodeURIComponent(id)}/task/progress`;
    try {
      return await this.#req("POST", path, payload);
    } catch (error) {
      // An API from before highlights or minutesLeft refuses the unknown field,
      // and text over 280 characters: the words still go, marked where they stop.
      if (Number(error?.status) !== 400 || (payload?.minutesLeft === undefined && payload?.highlight === undefined)) throw error;
      const { minutesLeft: _minutesLeft, highlight: _highlight, ...words } = payload;
      if (words.text?.length > 280) words.text = `${words.text.slice(0, 279).trimEnd()}…`;
      return this.#req("POST", path, words);
    }
  }

  // --- Instructions for Tasks (docs/CUSTOM_INSTRUCTIONS.md): the person's own, in their app ---
  /** The ones that apply to one Task, and who a new one can be saved for. */
  taskInstructions(relayId) {
    return this.#req("GET", `/v1/relays/${encodeURIComponent(relayId)}/task/instructions`);
  }

  saveTaskInstructions(payload) {
    return this.#req("POST", "/v1/task-instructions", payload, { clientName: "relay-app" });
  }

  /** "Not this time" for the whole Task: neither kind of custom instructions reaches it. */
  skipTaskInstructions(relayId, payload) {
    return this.#req("PUT", `/v1/relays/${encodeURIComponent(relayId)}/task/instructions/skip`, payload, { clientName: "relay-app" });
  }

  // --- Custom instructions and bios (docs/CUSTOM_INSTRUCTIONS.md): the person's own, in their app ---
  instructionSets() {
    return this.#req("GET", "/v1/instruction-sets");
  }

  saveInstructionSet(payload) {
    return this.#req("PUT", "/v1/instruction-sets", payload, { clientName: "relay-app" });
  }

  turnOnInstructions(id) {
    return this.#req("POST", `/v1/instruction-sets/waiting/${encodeURIComponent(id)}/on`, {}, { clientName: "relay-app" });
  }

  discardInstructions(id) {
    return this.#req("DELETE", `/v1/instruction-sets/waiting/${encodeURIComponent(id)}`, undefined, { clientName: "relay-app" });
  }

  /** One person's page: their bio, the boards shared with them, the custom instructions for them. */
  aboutPerson(userId) {
    return this.#req("GET", `/v1/people/${encodeURIComponent(userId)}/about`);
  }

  ownProfile() {
    return this.#req("GET", "/v1/me/profile");
  }

  saveBio(bio) {
    return this.#req("POST", "/v1/me/bio", { bio }, { clientName: "relay-app" });
  }

  /** Auto-execute (docs/AUTO_EXECUTE.md): this computer's permissions, matched Tasks, open runs and any Turn off. */
  autoExecuteDevice() {
    // limits: this app holds a Task above the permission's own risk limit.
    return this.#req("GET", "/v1/auto-execute/device?limits=1");
  }

  // --- Agent chat (agent-chat.js, docs/AUTO_EXECUTE.md "Chat") ---
  /** What this computer has to do in its chats. With a cursor the server holds the request until something changes. */
  agentChatDeviceWork(since) {
    const query = since === undefined ? "" : `?since=${encodeURIComponent(since)}`;
    return this.#req("GET", `/v1/agent-chats/device${query}`, undefined, { timeoutMs: 40_000, retry: false });
  }

  agentChatReport(messageId, report) {
    return this.#req("PATCH", `/v1/agent-chats/device/messages/${encodeURIComponent(messageId)}`, report);
  }

  agentChats() {
    return this.#req("GET", "/v1/agent-chats");
  }

  agentChat(id, { dayStart, before } = {}) {
    const params = new URLSearchParams({ ...(dayStart ? { dayStart } : {}), ...(before ? { before } : {}) });
    return this.#req("GET", `/v1/agent-chats/${encodeURIComponent(id)}${params.size ? `?${params}` : ""}`);
  }

  agentChatRead(id) {
    return this.#req("POST", `/v1/agent-chats/${encodeURIComponent(id)}/read`, {});
  }

  agentChatSend(id, payload) {
    return this.#req("POST", `/v1/agent-chats/${encodeURIComponent(id)}/messages`, payload);
  }

  agentChatRemove(id, messageId) {
    return this.#req("DELETE", `/v1/agent-chats/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}`);
  }

  agentChatSendNow(id, messageId) {
    return this.#req("POST", `/v1/agent-chats/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/now`, {});
  }

  agentChatStop(id, messageId) {
    return this.#req("POST", `/v1/agent-chats/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/stop`, {});
  }

  agentChatAttachment(id, attachmentId) {
    return this.#req("GET", `/v1/agent-chats/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`);
  }

  autoExecuteReportFolders(payload) {
    return this.#req("PUT", "/v1/auto-execute/device/folders", payload);
  }

  autoExecuteReportRun(report, runId) {
    return runId
      ? this.#req("PATCH", `/v1/auto-execute/runs/${encodeURIComponent(runId)}`, report)
      : this.#req("PUT", "/v1/auto-execute/runs", report);
  }

  autoExecuteOverview() {
    return this.#req("GET", "/v1/auto-execute");
  }

  autoExecuteForm(query = {}) {
    const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value));
    return this.#req("GET", `/v1/auto-execute/form${params.size ? `?${params}` : ""}`);
  }

  autoExecuteCreate(input) {
    return this.#req("POST", "/v1/auto-execute/permissions", input);
  }

  autoExecuteUpdate(id, patch) {
    return this.#req("PATCH", `/v1/auto-execute/permissions/${encodeURIComponent(id)}`, patch);
  }

  autoExecuteDelete(id) {
    return this.#req("DELETE", `/v1/auto-execute/permissions/${encodeURIComponent(id)}`);
  }

  autoExecutePauseAll(paused) {
    return this.#req("POST", "/v1/auto-execute/pause-all", { paused });
  }

  autoExecuteAnswer(runId, answer) {
    return this.#req("POST", `/v1/auto-execute/runs/${encodeURIComponent(runId)}/answer`, answer);
  }

  autoExecuteComputerOff(deviceId) {
    return this.#req("POST", `/v1/auto-execute/computers/${encodeURIComponent(deviceId)}/off`, {});
  }

  // Cloud and guided steps (docs/AUTO_EXECUTE.md, "Cloud").
  cloud() { return this.#req("GET", "/v1/cloud"); }
  cloudSetup(repositories) { return this.#req("POST", "/v1/cloud/setup", { repositories }); }
  cloudReport(report) { return this.#req("PATCH", "/v1/cloud/setup", report); }
  cloudCancel() { return this.#req("POST", "/v1/cloud/setup/cancel", {}); }
  cloudToken(token) { return this.#req("POST", "/v1/cloud/token", { token }); }
  cloudReplaceToken() { return this.#req("POST", "/v1/cloud/token/replace", {}); }
  cloudTest() { return this.#req("POST", "/v1/cloud/test", {}); }
  cloudOwn(input) { return this.#req("POST", "/v1/cloud/own", input); }
  cloudAsk(answer) { return this.#req("POST", "/v1/cloud/ask", answer); }
  cloudOff() { return this.#req("POST", "/v1/cloud/off", {}); }
  guidedSteps() { return this.#req("GET", "/v1/guided-steps"); }
  guidedStepsMove(id, patch) { return this.#req("PATCH", `/v1/guided-steps/${encodeURIComponent(id)}`, patch); }

  autoExecuteUsage(query = {}) {
    const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value));
    return this.#req("GET", `/v1/auto-execute/usage${params.size ? `?${params}` : ""}`);
  }

  autoExecuteUsageMine(query = {}) {
    const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value));
    return this.#req("GET", `/v1/auto-execute/usage/mine${params.size ? `?${params}` : ""}`);
  }

  taskReview(id, review) {
    return this.#req("PUT", `/v1/relays/${encodeURIComponent(id)}/task/review`, review);
  }

  taskExecute(id, payload = {}) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(id)}/task/execute`, payload);
  }

  /** The claimant's provider run is no longer live; ownership remains theirs. */
  taskStopped(id, payload = {}) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(id)}/task/stopped`, payload);
  }

  /** Complete one exact inbound Task and return its canonical result Relay. */
  taskCompleted(id, payload) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(id)}/task/completed`, payload, { timeoutMs: timeoutForAttachments(payload) });
  }

  /** The person refused a direct Task before any work; the optional note travels as the Task-event message. */
  taskRejected(id, payload) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(id)}/task/rejected`, payload);
  }

  /** The person dropped a direct Task after it started; the optional note travels as the Task-event message. */
  taskCancelled(id, payload) {
    return this.#req("POST", `/v1/relays/${encodeURIComponent(id)}/task/cancelled`, payload);
  }

  deleteInboxItem(itemId, payload = {}) {
    return this.#req("POST", `/v1/inbox-items/${encodeURIComponent(itemId)}/delete`, payload);
  }

  recentlyDeleted() {
    return this.#req("GET", "/v1/recently-deleted");
  }

  restoreInboxItem(itemId, payload = {}) {
    return this.#req("POST", `/v1/recently-deleted/${encodeURIComponent(itemId)}/restore`, payload);
  }

  openRelay(token) {
    return this.#req("GET", `/v1/open/${encodeURIComponent(token)}`, undefined, { auth: false });
  }

  openRelayPacket(token) {
    return this.#req("GET", `/v1/open/${encodeURIComponent(token)}/packet`, undefined, { auth: false });
  }

  bindOpenRelay(token) {
    return this.#req("POST", `/v1/open/${encodeURIComponent(token)}/bind`, {});
  }

  fileDownload(fileId) {
    return this.#req("GET", `/v1/files/${encodeURIComponent(fileId)}/download`);
  }

  // A fresh signed URL for one chat attachment, scoped to the relay's
  // participants. This is the one download path that works for the SENDER too:
  // the packet refresh only serves recipients, and an attachment's durable
  // openUrl is the web app's route, which wants a browser session, not a
  // device token.
  // purpose "preview": a copy the app keeps or draws for itself, which does
  // not count as the reader downloading the file (it leaves the expiry clock
  // showing). Anything the person or their agent asked for omits it.
  attachmentDownloadUrl(relayId, attachmentId, { purpose } = {}) {
    const query = purpose === "preview" ? "?purpose=preview" : "";
    return this.#req(
      "GET",
      `/v1/relays/${encodeURIComponent(relayId)}/attachments/${encodeURIComponent(attachmentId)}/download-url${query}`,
    );
  }

  thread(threadId, provenance = {}) {
    return this.#req("GET", `/v1/threads/${encodeURIComponent(threadId)}`, undefined, provenanceOptions(provenance));
  }

  // Chats: every thread between the same set of people, merged into one
  // conversation. See apps/api/src/services/chat-identity.ts for the ontology.
  async chats() {
    return this.#req("GET", "/v1/chats?surface=relay");
  }

  async chat(chatId, options = {}, provenance = {}) {
    const page = new URLSearchParams();
    for (const key of ["limit", "beforeCursor", "afterCursor", "reader"]) if (options && options[key] !== undefined) page.set(key, String(options[key]));
    const suffix = page.size ? `&${page}` : "";
    return this.#req("GET", `/v1/chats/${encodeURIComponent(chatId)}?surface=relay${suffix}`, undefined, provenanceOptions(provenance));
  }

  /** Set this account's own name (an email sign-up starts without one). */
  setAccountName(name) {
    return this.#req("POST", "/v1/me/name", { name });
  }

  openMentionVisit(chatId, visitId) {
    return this.#req("POST", `/v1/chats/${encodeURIComponent(chatId)}/mention-visit`, { visitId });
  }

  markChatRead(chatId, idempotencyKey) {
    return this.#req("POST", `/v1/chats/${encodeURIComponent(chatId)}/read`, {
      source: "relay_pill_open",
      idempotencyKey: String(idempotencyKey || `chat-read-${chatId}`),
      surface: "relay",
    });
  }

  chatTyping(chatId) {
    return this.#req("GET", `/v1/chats/${encodeURIComponent(chatId)}/typing`, undefined, {
      timeoutMs:4000, retry:false,
    });
  }

  setChatTyping(chatId, typing, peerEmail) {
    return this.#req("POST", `/v1/chats/${encodeURIComponent(chatId)}/typing`, {
      typing:Boolean(typing), ...(peerEmail ? { peerEmail:String(peerEmail) } : {}),
    }, { timeoutMs:3000, retry:false });
  }

  /** The chat around an open message, in one round trip. */
  chatForThread(threadId, options = {}, provenance = {}) {
    const page = new URLSearchParams();
    for (const key of ["limit", "beforeCursor", "afterCursor", "reader"]) if (options[key] !== undefined) page.set(key, String(options[key]));
    return this.#req("GET", `/v1/chats/by-thread/${encodeURIComponent(threadId)}${page.size ? `?${page}` : ""}`, undefined, provenanceOptions(provenance));
  }

  /**
   * The chat with one person, by address — the room a contact card opens. It
   * resolves even when nothing has been said in it yet, so a contact you have
   * never written to still has somewhere to write. POST keeps the address out
   * of the URL, and so out of every access log between here and the API.
   */
  chatWith(email) {
    return this.#req("POST", "/v1/chats/resolve", { email: String(email || "") });
  }

  /**
   * The chat a contact group names — its owner plus its roster. A group is not
   * a container for messages, so this is the same lookup as chatWith: the room
   * those people share, empty or not.
   */
  chatForGroup(groupId) {
    return this.#req("POST", "/v1/chats/resolve", { groupId: String(groupId || "") });
  }

  /** The private instructions and bios to read around a call (agent-reading.cjs). */
  async agentReading(request) {
    const found = await this.#req("POST", "/v1/agent-reading", request);
    return Array.isArray(found?.items) ? found.items : [];
  }

  searchContacts(q) {
    return this.#req("GET", `/v1/contacts/search?q=${encodeURIComponent(q)}`);
  }

  groups() {
    return this.#req("GET", "/v1/contact-groups");
  }

  createGroup({ name }) {
    return this.#req("POST", "/v1/contact-groups", { name });
  }

  prepareOrg(input) { return this.#req("POST", "/v1/contact-groups/prepare-org", input); }

  orgInvite(groupId, input) { return this.#req("POST", `/v1/contact-groups/${encodeURIComponent(groupId)}/org-invite`, input); }

  prepareTeam(input) {
    return this.#req("POST", "/v1/contact-groups/prepare-team", input);
  }

  transferGroupAdmin(groupId, input) {
    return this.#req("POST", `/v1/contact-groups/${encodeURIComponent(groupId)}/admin`, input);
  }

  renameGroup(groupId, { name }) {
    return this.#req("PATCH", `/v1/contact-groups/${encodeURIComponent(groupId)}`, { name });
  }

  deleteGroup(groupId) {
    return this.#req("DELETE", `/v1/contact-groups/${encodeURIComponent(groupId)}`);
  }

  async addGroupMember(groupId, contactId) {
    const result = await this.#req(
      "POST",
      `/v1/contact-groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(contactId)}`,
      {},
    );
    return result;
  }

  async removeGroupMember(groupId, contactId) {
    const result = await this.#req(
      "DELETE",
      `/v1/contact-groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(contactId)}`,
    );
    return result;
  }

  leaveGroup(groupId) {
    return this.#req("DELETE", `/v1/contact-groups/${encodeURIComponent(groupId)}/membership`);
  }

  listContacts() {
    return this.#req("GET", "/v1/contacts");
  }

  addRelayContact(email) {
    return this.#req("POST", "/v1/contacts/on-relay", { email });
  }

  connectionBlocks() {
    return this.#req("GET", "/v1/invites-v2/blocks");
  }

  setConnectionBlocked(userId, blocked) {
    return this.#req(blocked ? "POST" : "DELETE", `/v1/invites-v2/blocks/${encodeURIComponent(userId)}`, blocked ? {} : undefined);
  }

  upsertContact({ name, firstName, surname, lastName, email, emails, notes, idempotencyKey }) {
    return this.#req("POST", "/v1/contacts", { name, firstName, surname, lastName, email, emails, notes, idempotencyKey });
  }

  updateContact(contactId, { name, firstName, surname, lastName, email, emails, notes, idempotencyKey } = {}) {
    return this.#req("PATCH", `/v1/contacts/${encodeURIComponent(contactId)}`, {
      name,
      firstName,
      surname,
      lastName,
      email,
      emails,
      notes,
      idempotencyKey,
    });
  }

  deleteContact(contactId) {
    return this.#req("DELETE", `/v1/contacts/${encodeURIComponent(contactId)}`);
  }

  importContacts(contacts, source = "imported") {
    return this.#req("POST", "/v1/contacts/import", { contacts, source });
  }
}
