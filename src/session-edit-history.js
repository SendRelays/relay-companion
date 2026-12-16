// Sends each session's edited files, and when, to the person's own board pages
// (session-edits.js reads them). Sent only when they change, a few sessions at
// a time, and remembered on disk so a restart does not send them all again.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import atomicJson from "./atomic-json.cjs";
import { apiUrl, configDir, readConfig } from "./config.js";
import { editHistory, editReadBudget, transcriptEdits } from "./session-edits.js";
import { sessionCheckout } from "./session-workspace.js";

const LIVE_STATES = new Set(["active", "needs_input", "idle"]);
// A session that stopped is still looked up on its board for a while.
const STOPPED_FOR_MS = 30 * 86_400_000;
const STOPPED_PER_PASS = 10;
const SESSIONS_PER_REQUEST = 5;
const REQUESTS_PER_PASS = 4;
const REMEMBERED_SESSIONS = 2000;
const UNSUPPORTED_RETRY_MS = 30 * 60_000;
const IDENTITY_CACHE_MS = 30 * 60_000;

/** The transcript a directory row was read from. */
export function rowTranscript(row) {
  if (row.provider === "claude") return row.nativeRef?.transcriptPath || "";
  if (row.provider === "codex") return row.nativeRef?.sessionPath || "";
  return "";
}

const rowKey = (row) => `${row.provider}:${row.placement}:${row.placementId}:${row.nativeId}`;
const sentFile = () => path.join(configDir(), "session-edits-sent.json");

/** What was sent belongs to one account on one Relay: another starts afresh. */
function currentScope() {
  let config = {};
  try { config = readConfig() || {}; } catch {}
  return createHash("sha256").update(`${apiUrl()}|${config.deviceId || ""}`).digest("hex").slice(0, 24);
}

export function createEditHistoryLedger({ scope = currentScope, file = sentFile } = {}) {
  let loadedFor = null;
  let sent = new Map();
  return {
    unsupportedUntil: 0,
    open() {
      const now = scope();
      if (loadedFor === now) return sent;
      loadedFor = now;
      sent = new Map();
      try {
        const saved = JSON.parse(fs.readFileSync(file(), "utf8"));
        if (saved?.version === 1 && saved.scope === now) sent = new Map(Object.entries(saved.sent || {}));
      } catch {}
      return sent;
    },
    save() {
      while (sent.size > REMEMBERED_SESSIONS) sent.delete(sent.keys().next().value);
      try { atomicJson.atomicWriteFileSync(file(), JSON.stringify({ version: 1, scope: loadedFor, sent: Object.fromEntries(sent) })); } catch {}
    },
  };
}
const defaultLedger = createEditHistoryLedger();
const identity = (folder) => sessionCheckout(folder, { ttlMs: IDENTITY_CACHE_MS });

/**
 * One pass: running sessions first, then a few that stopped since they were
 * last looked at. `observations` are the rows the heartbeat just published.
 */
export async function publishEditHistories({
  client, observations, ledger = defaultLedger, budget = editReadBudget(), checkout = identity, now = Date.now,
}) {
  if (now() < ledger.unsupportedUntil) return { sent: 0 };
  const sent = ledger.open();
  const readable = observations.filter((row) => row?.cwd && row.nativeId && rowTranscript(row));
  const live = readable.filter((row) => LIVE_STATES.has(row.state));
  const stopped = readable
    .filter((row) => !LIVE_STATES.has(row.state) && now() - Date.parse(row.lastActiveAt) < STOPPED_FOR_MS && sent.get(rowKey(row))?.at !== row.lastActiveAt)
    .sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt))
    .slice(0, STOPPED_PER_PASS);
  const ready = [];
  let learned = false;
  for (const row of [...live, ...stopped]) {
    if (ready.length >= SESSIONS_PER_REQUEST * REQUESTS_PER_PASS) break;
    const edits = await transcriptEdits(row.provider, rowTranscript(row), { budget });
    const key = rowKey(row);
    const known = sent.get(key);
    const done = (hash) => { sent.delete(key); sent.set(key, { hash, at: row.lastActiveAt }); learned = true; };
    if (!edits) { if (!LIVE_STATES.has(row.state)) done(known?.hash || ""); continue; }
    // A long transcript still being read through is sent once it is whole.
    if (!edits.complete) continue;
    let history = { files: [], fileCount: 0 };
    if (edits.files.size || edits.possible.size) {
      let root = row.worktree;
      if (!root) { try { root = (await checkout(row.cwd))?.worktree; } catch {} }
      history = editHistory(edits.files, { root: root || row.cwd, cwd: row.cwd, possible: edits.possible });
    }
    const hash = createHash("sha1").update(JSON.stringify(history)).digest("hex").slice(0, 16);
    if (known?.hash === hash || (!history.files.length && !known?.hash)) {
      if (!LIVE_STATES.has(row.state)) done(known?.hash || "");
      continue;
    }
    ready.push({ body: { provider: row.provider, placement: row.placement, placementId: row.placementId, nativeId: row.nativeId, ...history }, done: () => done(hash) });
  }
  let count = 0;
  try {
    for (let index = 0; index < ready.length; index += SESSIONS_PER_REQUEST) {
      const batch = ready.slice(index, index + SESSIONS_PER_REQUEST);
      await client.publishSessionEdits(batch.map((item) => item.body));
      for (const item of batch) item.done();
      count += batch.length;
    }
  } catch (error) {
    // A Relay server older than this app has no such route: ask again later, quietly.
    if (error?.status !== 404) throw error;
    ledger.unsupportedUntil = now() + UNSUPPORTED_RETRY_MS;
  } finally {
    if (learned) ledger.save();
  }
  return { sent: count };
}
