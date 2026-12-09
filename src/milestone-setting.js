import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const relayRules = require("../bootstrap/relay-rules.cjs");

/**
 * The milestone_relays switch lives on the account since 2026-12-09, so the
 * hosted connector and every computer obey one value. This computer's
 * settings file is a cache of it.
 *
 * - The account has a value: it wins, and the local cache and Claude Code's
 *   rules file follow it.
 * - The account has none yet (an API or account from before the move): this
 *   computer's value stands and is uploaded once with ifUnset, so a computer
 *   that was offline when the person changed it elsewhere never overwrites
 *   that change.
 * - The profile was not heard: the local value stands; nothing is uploaded.
 *
 * Returns whether milestone Relays are on for this session.
 */
export function reconcileMilestoneRelays({ agentSettings, heard, client, options = {}, applyRules } = {}) {
  const local = relayRules.milestoneRelaysEnabled(options);
  const server = agentSettings?.milestoneRelays;
  if (typeof server === "boolean") {
    if (server !== local) {
      try {
        relayRules.setMilestoneRelays(server, options);
        (applyRules || defaultApplyRules)(options);
      } catch {
        // The account's value still governs this session; the cache catches up next time.
      }
    }
    return server;
  }
  if (heard && agentSettings && typeof client?.updateAgentSettings === "function") {
    Promise.resolve()
      .then(() => client.updateAgentSettings({ milestoneRelays: local, ifUnset: true }))
      .catch(() => {});
  }
  return local;
}

function defaultApplyRules(options) {
  require("../bootstrap/relay-skill.cjs").applyMilestonePreference(options);
}
