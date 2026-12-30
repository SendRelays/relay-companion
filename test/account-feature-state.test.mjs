import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import stateModule from "../src/account-feature-state.cjs";
import policy from "../src/product-features.cjs";

const { createAccountFeatureState, createProfileRetry, profileCheckAnswered } = stateModule;
const { productFeatures } = policy;
const snapshot = (id, token, cachedRole = false) => ({
  env: { RELAY_ENV: "dev" },
  apiUrl: "https://dev-api.example.test",
  config: { apiUrl: "https://dev-api.example.test", deviceToken: token, user: { id, accountKind: "human", isDeveloper: cachedRole } },
});
const user = (id, role) => ({ id, accountKind: "human", isDeveloper: role });

test("saved roles cannot make Execute visible before this account is verified", () => {
  const state = createAccountFeatureState();
  const david = snapshot("david", "dev_david", true);
  assert.equal(productFeatures({ ...david, user: null }).taskExecution, false);
  assert.equal(state.current(david).taskExecution, false);
  assert.equal(state.apply(david, user("david", true), david).applied, true);
  assert.equal(state.current(david).taskExecution, true);
});

test("account switches clear the previous role and discard late profile responses", () => {
  const state = createAccountFeatureState();
  const david = snapshot("david", "dev_david", true);
  const ordinary = snapshot("ordinary", "dev_ordinary", true); // deliberately stale pairing role
  state.apply(david, user("david", true), david);
  assert.equal(state.current(david).taskExecution, true);
  assert.equal(state.current(ordinary).taskExecution, false);
  assert.equal(state.apply(david, user("david", true), ordinary).applied, false);
  assert.equal(state.current(ordinary).taskExecution, false);
  state.apply(ordinary, user("ordinary", false), ordinary);
  assert.equal(state.current(ordinary).taskExecution, false);
  assert.equal(state.current(david).taskExecution, false);
  state.apply(david, user("david", true), david);
  assert.equal(state.current(david).taskExecution, true);
});

test("token rotation and mismatched server identity cannot reuse a role", () => {
  const state = createAccountFeatureState();
  const old = snapshot("david", "dev_old");
  const rotated = snapshot("david", "dev_new", true);
  state.apply(old, user("david", true), old);
  assert.equal(state.current(rotated).taskExecution, false);
  assert.equal(state.apply(rotated, user("other", true), rotated).applied, false);
  assert.equal(state.current(rotated).taskExecution, false);
  state.apply(rotated, user("david", true), rotated);
  assert.equal(state.current(rotated).taskExecution, true);
  state.clear({ ...rotated, config: { ...rotated.config, deviceToken: "" } });
  assert.equal(state.current({ ...rotated, config: { ...rotated.config, deviceToken: "" } }).taskExecution, false);
});

test("only Relay's own refusal counts as an answer to a profile check", () => {
  for (const status of [401, 403, 404]) assert.equal(profileCheckAnswered({ status }), true, String(status));
  for (const error of [new TypeError("fetch failed"), { name: "TimeoutError" }, { status: 408 }, { status: 429 }, { status: 502 }, { status: 403, code: "non_json_response" }]) {
    assert.equal(profileCheckAnswered(error), false, JSON.stringify(error));
  }
});

test("a developer action is refused as such only after the server has answered", () => {
  const state = createAccountFeatureState();
  const david = snapshot("david", "dev_david", true);
  assert.match(state.refusal(david, "Developers only.").error, /can't reach the server/);
  state.apply(david, user("david", false), david);
  assert.equal(state.refusal(david, "Developers only.").error, "Developers only.");
  const other = snapshot("other", "dev_other");
  assert.match(state.refusal(other, "Developers only.").error, /can't reach the server/);
  state.clear(other, { answered: true });
  assert.equal(state.refusal(other, "Developers only.").error, "Developers only.");
  assert.match(state.refusal(snapshot("other", ""), "Developers only.").error, /Reconnect/);
});

test("unanswered profile checks retry with a growing wait, one at a time, until answered", () => {
  const waits = [];
  let fire = null;
  let checks = 0;
  const retry = createProfileRetry({
    check: () => { checks += 1; },
    setTimer: (fn, ms) => { waits.push(ms); fire = fn; return {}; },
    clearTimer: () => { fire = null; },
  });
  retry.unanswered();
  retry.unanswered(); // the five-minute refresh failing too must not add a second
  assert.deepEqual(waits, [5_000]);
  fire();
  retry.unanswered();
  fire();
  retry.unanswered();
  assert.deepEqual(waits, [5_000, 15_000, 30_000]);
  assert.equal(checks, 2);
  retry.answered();
  assert.equal(fire, null);
  retry.unanswered();
  assert.equal(waits.at(-1), 5_000);
});

test("the pill keeps a verified role through a network drop and gives it up on a real refusal", async () => {
  const source = fs.readFileSync(new URL("../overlay/main.cjs", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const start = source.indexOf("function isRemoteCredentialRejection(error)");
  const end = source.indexOf("\nfunction deviceToken()", start);
  assert.ok(start > 0 && end > start);
  const david = snapshot("david", "dev_david", true);
  const state = createAccountFeatureState();
  const scheduled = [];
  let answer;
  const refresh = new Function(
    "accountFeatureState", "accountFeatureKey", "profileCheckAnswered", "createProfileRetry",
    "featureAccountSnapshot", "relayClient", "pushInbox", "process", "console",
    `let remoteCredentialRejected = false;\n${source.slice(start, end)}\nreturn refreshAccountProductFeatures;`,
  )(
    state, stateModule.accountFeatureKey, profileCheckAnswered,
    (options) => createProfileRetry({ ...options, setTimer: (_fn, ms) => { scheduled.push(ms); return {}; }, clearTimer: () => {} }),
    () => david, async () => ({ me: async () => answer() }), async () => {}, { env: {} }, { error: () => {} },
  );
  const offline = () => { throw new TypeError("fetch failed"); };

  answer = offline;
  await refresh();
  assert.equal(state.current(david).taskExecution, false, "a saved role is still no proof");
  assert.deepEqual(scheduled, [5_000]);

  answer = () => ({ user: user("david", true) });
  await refresh();
  assert.equal(state.current(david).taskExecution, true);

  answer = offline;
  await refresh();
  assert.equal(state.current(david).taskExecution, true);
  assert.deepEqual(scheduled, [5_000, 5_000]);

  answer = () => { throw Object.assign(new Error("invalid_token"), { status: 401, body: { error: "invalid_token" } }); };
  await refresh();
  assert.equal(state.current(david).taskExecution, false);
});
