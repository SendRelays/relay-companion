// Generated from packages/shared/src/chat-presentation.ts. Do not edit directly.
"use strict";
var RelayChatPresentation = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // ../shared/src/chat-presentation.ts
  var chat_presentation_exports = {};
  __export(chat_presentation_exports, {
    chatMessageAuthorPresentation: () => chatMessageAuthorPresentation,
    idleChatLiveFollowState: () => idleChatLiveFollowState,
    isActiveOwnedAgentMessage: () => isActiveOwnedAgentMessage,
    isOwnedAgentMessage: () => isOwnedAgentMessage,
    messageAgentLine: () => messageAgentLine,
    messagePlainText: () => messagePlainText,
    ownedAgentProvider: () => ownedAgentProvider,
    reduceChatLiveFollow: () => reduceChatLiveFollow,
    shouldPinChatLiveFollow: () => shouldPinChatLiveFollow
  });

  // ../shared/src/message-preview.ts
  var FENCE = /^(`{3,}|~{3,})/;
  var RULE_OR_UNDERLINE = /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|={3,}\s*)$/;
  var TABLE_DIVIDER = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
  var LETTER = "[^\\s!-/:-@[-`{-~\\u2000-\\u206F\\u3000-\\u303F]";
  var UNDERSCORES = new RegExp(`(?<!${LETTER}|_)(__|_)(?=[^\\s_])(.+?)(?<=[^\\s_])\\1(?!${LETTER}|_)`, "g");
  var STARS = new RegExp(`(?<!${LETTER}|\\*)\\*(?=[^\\s*])(.+?)(?<=[^\\s*])\\*(?!${LETTER}|\\*)`, "g");
  var LINK = /!?\[([^\][]*)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/g;
  var HELD = /\uE000(\d+)\uE001/g;
  function lineWithoutBlockMarks(line) {
    if (RULE_OR_UNDERLINE.test(line) || TABLE_DIVIDER.test(line)) return "";
    const words = line.replace(/^(?:\s*>)+\s*/, "");
    if (/^#{1,6}\s/.test(words)) return words.replace(/^#+\s+/, "").replace(/\s#+$/, "");
    return words.replace(/^[-*+](?:\s+|$)(?:\[[ xX]\]\s+)?/, "");
  }
  function withoutInlineMarks(line) {
    const held = [];
    const hold = (text) => `\uE000${String(held.push(text) - 1)}\uE001`;
    return line.replace(/[\uE000\uE001]/g, "").replace(/(`+)(?!`)(.+?)(?<!`)\1(?!`)/g, (_, _ticks, code) => hold(code.trim())).replace(LINK, "$1").replace(LINK, "$1").replace(/<(https?:\/\/[^\s<>]+)>/g, (_, url) => hold(url)).replace(/https?:\/\/[^\s<>\uE000]*[^\s<>\uE000*_~.,;:!?'")\]]/g, hold).replace(/\\([*_`#~>[\]])/g, (_, mark) => hold(mark)).replace(/(\*\*|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2").replace(UNDERSCORES, "$2").replace(STARS, "$1").replace(HELD, (_, index) => held[Number(index)] ?? "");
  }
  var CODE_LINES = 20;
  function readLines(markdown, enough) {
    const prose = [];
    const code = [];
    let fence = "";
    let read = 0;
    for (const raw of markdown.split("\n")) {
      if (read >= enough) break;
      const line = raw.slice(0, enough).trim();
      const mark = FENCE.exec(line)?.[1] ?? "";
      if (fence) {
        if (mark.startsWith(fence)) fence = "";
        else if (code.length < CODE_LINES) code.push(line);
      } else if (mark) {
        fence = mark;
      } else {
        const words = lineWithoutBlockMarks(line);
        prose.push(words);
        read += words.length;
      }
    }
    return { prose: prose.join(" "), code: code.join(" ") };
  }
  var oneSpaced = (text) => text.replace(/\s+/g, " ").trim();
  function messagePlainText(markdown, max = 200) {
    const { prose, code } = readLines(markdown.replace(/\r\n?/g, "\n"), max * 4 + 1e3);
    return oneSpaced(withoutInlineMarks(prose)) || oneSpaced(code);
  }

  // ../shared/src/chat-presentation.ts
  function normalizedDirection(direction) {
    return direction === "out" || direction === "outbound" ? "outbound" : "inbound";
  }
  function normalizedName(value) {
    return String(value || "").trim();
  }
  function providerFromSurface(surfaceValue) {
    const surface = normalizedName(surfaceValue).toLowerCase();
    if (surface === "codex") return "codex";
    if (surface === "claude" || surface === "claude_code") return "claude";
    return void 0;
  }
  function isOwnedAgentMessage(message) {
    return message.ownedAgent === true || message.source?.host === "relay-agent-run";
  }
  function ownedAgentProvider(message) {
    return isOwnedAgentMessage(message) ? providerFromSurface(message.source?.surface) : void 0;
  }
  function chatMessageAuthorPresentation(message) {
    const direction = normalizedDirection(message.direction);
    const outbound = direction === "outbound";
    const ownedAgent = isOwnedAgentMessage(message);
    const provider = ownedAgentProvider(message);
    const senderName = normalizedName(message.sender?.name);
    const senderIdentity = normalizedName(message.sender?.relayUserId) ? `user:${normalizedName(message.sender?.relayUserId)}` : `name:${senderName.toLowerCase() || "unknown"}`;
    if (ownedAgent) {
      const agentIdentity = provider || normalizedName(message.source?.surface).toLowerCase() || "unknown";
      const providerLabel = provider === "codex" ? "Codex" : provider === "claude" ? "Claude" : "Agent";
      return {
        key: outbound ? `owned-agent:${agentIdentity}` : `agent:${senderIdentity}:${agentIdentity}`,
        label: outbound ? `My ${providerLabel}` : senderName || providerLabel,
        outbound,
        ownedAgent: true,
        ...provider ? { provider } : {}
      };
    }
    const agents = [message.source?.agent, message.source?.toAgent].map((agent) => normalizedName(agent?.id));
    return {
      key: `${direction}:${senderIdentity}${agents.some(Boolean) ? `:${agents.join(">")}` : ""}`,
      label: senderName,
      outbound,
      ownedAgent: false
    };
  }
  function messageAgentLine(message) {
    if (isOwnedAgentMessage(message)) return "";
    const writer = normalizedName(message.source?.agent?.name);
    const reader = normalizedName(message.source?.toAgent?.name);
    if (writer && reader) return `Written by ${writer}, for ${reader}`;
    if (writer) return `Written by ${writer}`;
    return reader ? `For ${reader}` : "";
  }
  function isActiveOwnedAgentMessage(message) {
    return isOwnedAgentMessage(message) && !message.deletedAt && !normalizedName(message.forAgent) && !normalizedName(message.agent);
  }
  function idleChatLiveFollowState() {
    return { roomKey: null, following: false };
  }
  function reduceChatLiveFollow(state, event) {
    const roomKey = normalizedName(event.type === "reset" ? "" : event.roomKey);
    if (event.type === "agent-sent") return { roomKey, following: Boolean(roomKey) };
    if (event.type === "reset") return idleChatLiveFollowState();
    if (event.type === "room-left") {
      return !event.roomKey || state.roomKey === roomKey ? idleChatLiveFollowState() : state;
    }
    if (state.roomKey !== roomKey) return state;
    if (event.type === "user-scrolled" || event.type === "agent-finished") {
      return idleChatLiveFollowState();
    }
    return state;
  }
  function shouldPinChatLiveFollow(state, roomKey) {
    return state.following && state.roomKey === normalizedName(roomKey);
  }
  return __toCommonJS(chat_presentation_exports);
})();
