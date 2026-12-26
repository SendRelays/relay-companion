import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const html = fs.readFileSync(new URL("../overlay/inbox.html", import.meta.url), "utf8");
const bundle = fs.readFileSync(new URL("../overlay/chat-presentation.js", import.meta.url), "utf8");

test("the Companion loads the shared chat behaviour before its renderer", () => {
  const sharedAt = html.indexOf('<script src="./chat-presentation.js"></script>');
  const rendererAt = html.indexOf("<script>", sharedAt);
  assert.ok(sharedAt >= 0 && rendererAt > sharedAt);

  const context = {};
  vm.runInNewContext(bundle, context);
  const optimistic = context.RelayChatPresentation.chatMessageAuthorPresentation({
    direction:"out",
    sender:{ name:"Codex" },
    source:{ host:"relay-agent-run", surface:"codex" },
    ownedAgent:true,
  });
  const canonical = context.RelayChatPresentation.chatMessageAuthorPresentation({
    direction:"out",
    sender:{ name:"Shane's Codex" },
    source:{ host:"relay-agent-run", surface:"codex" },
    ownedAgent:true,
  });
  assert.equal(optimistic.key, canonical.key);
  assert.equal(optimistic.label, canonical.label);
});

test("a message an agent wrote names the agent beside its sender, and starts its own run", () => {
  const context = {};
  vm.runInNewContext(bundle, context);
  const { messageAgentLine, chatMessageAuthorPresentation } = context.RelayChatPresentation;
  const agent = { id:"agt_1", name:"Shane’s Grok Bot" };
  const toAgent = { id:"agt_2", name:"Shane’s Instinct" };
  assert.equal(messageAgentLine({ source:{ host:"relay-mcp", agent } }), "Written by Shane’s Grok Bot");
  assert.equal(messageAgentLine({ source:{ host:"relay-mcp", agent, toAgent } }), "Written by Shane’s Grok Bot, for Shane’s Instinct");
  assert.equal(messageAgentLine({ source:{ host:"relay-preview" } }), "");
  assert.equal(messageAgentLine({ source:null }), "");
  const key = (source) => chatMessageAuthorPresentation({ direction:"in", sender:{ name:"Shane" }, source }).key;
  assert.equal(key({ host:"relay-preview" }), key(null));
  assert.notEqual(key({ host:"relay-mcp", agent }), key(null));
  assert.match(html, /viaHtml\(\) \|\| "" : ""\}\$\{agentLineHtml\(m\)\}/);
  assert.match(html, /<div class="rd-by">\$\{esc\(agentLine\)\}<\/div>/);
});
