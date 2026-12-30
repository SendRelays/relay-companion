"use strict";

const { productFeatures } = require("./product-features.cjs");

function accountFeatureKey({ config = {}, env = {}, apiUrl = "" } = {}) {
  const userId = String(config.user?.id || "").trim();
  const token = String(env.RELAY_DEVICE_TOKEN || config.deviceToken || "").trim();
  const endpoint = String(apiUrl || env.RELAY_API_URL || config.apiUrl || "").trim();
  return userId && token && endpoint ? JSON.stringify([endpoint, userId, token]) : "";
}

/** How long to wait between profile checks the server did not answer. */
const PROFILE_RETRY_DELAYS_MS = Object.freeze([5_000, 15_000, 30_000, 60_000, 120_000, 300_000]);

/**
 * Whether a failed profile check was still Relay's own answer (a refusal). A
 * timeout, a dropped connection, a server error, a busy server or a proxy's
 * page says nothing about the account.
 */
function profileCheckAnswered(error) {
  const status = Number(error?.status) || 0;
  return status >= 400 && status < 500 && status !== 408 && status !== 429 && error?.code !== "non_json_response";
}

/** One pending retry at a time; the wait grows until a check is answered. */
function createProfileRetry({ check, delaysMs = PROFILE_RETRY_DELAYS_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let attempt = 0;
  let timer = null;
  return {
    unanswered() {
      if (timer) return;
      timer = setTimer(() => {
        timer = null;
        check();
      }, delaysMs[Math.min(attempt, delaysMs.length - 1)]);
      attempt += 1;
      timer?.unref?.();
    },
    answered() {
      if (timer) clearTimer(timer);
      timer = null;
      attempt = 0;
    },
  };
}

/** A server-verified role belongs to one account and one device credential. */
function createAccountFeatureState() {
  let key = null;
  // Whether the server has said anything about this account's role yet.
  let heard = false;
  let features = productFeatures({ user: null });

  function current(snapshot) {
    const nextKey = accountFeatureKey(snapshot);
    if (nextKey !== key) {
      key = nextKey;
      heard = false;
      features = productFeatures({ ...snapshot, user: null });
    }
    return features;
  }

  function apply(requestSnapshot, serverUser, currentSnapshot) {
    const priorKey = key;
    const priorFeatures = features;
    current(currentSnapshot);
    const requestKey = accountFeatureKey(requestSnapshot);
    if (!requestKey || requestKey !== key || !serverUser?.id || serverUser.id !== requestSnapshot.config.user?.id) {
      return { applied: false, changed: priorKey !== key };
    }
    heard = true;
    features = productFeatures({ ...currentSnapshot, user: serverUser });
    return { applied: true, changed: priorKey !== key || JSON.stringify(features) !== JSON.stringify(priorFeatures) };
  }

  // Only for an answer from the server or a sign-out: a check nobody answered
  // leaves the verified role as it is.
  function clear(snapshot, { answered = false } = {}) {
    const priorKey = key;
    const priorFeatures = features;
    key = accountFeatureKey(snapshot);
    heard = Boolean(key) && answered;
    features = productFeatures({ ...snapshot, user: null });
    return priorKey !== key || JSON.stringify(features) !== JSON.stringify(priorFeatures);
  }

  /** Why a developer-account action is refused. `message` only once the server has answered. */
  function refusal(snapshot, message) {
    current(snapshot);
    if (!key) return { ok: false, error: "Reconnect your Relay account first." };
    if (!heard) return { ok: false, error: "Relay can't reach the server right now. Try again in a moment.", code: "account_role_unverified" };
    return { ok: false, error: message, code: "developer_account_required" };
  }

  return { current, apply, clear, refusal };
}

module.exports = { PROFILE_RETRY_DELAYS_MS, accountFeatureKey, createAccountFeatureState, createProfileRetry, profileCheckAnswered };
