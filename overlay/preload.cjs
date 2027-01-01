const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("relay", {
  // Sandboxed harness overlays share the user's screen and speakers. The
  // renderer needs to know it is one so it can stay silent.
  isTestOverlay: process.env.RELAY_OVERLAY_TEST === "1" || process.env.RELAY_OVERLAY_PERF === "1",
  // streams from main -> renderer
  onInbox: (cb) => ipcRenderer.on("inbox", (_e, payload) => cb(payload)),
  onNewRelay: (cb) => ipcRenderer.on("newRelay", (_e, relay, opts) => cb(relay, opts || {})),
  // The person is at the machine again: a banner waiting for them may start its dwell.
  onAttentionPresent: (cb) => ipcRenderer.on("relay:attentionPresent", (_e, ids) => cb(Array.isArray(ids) ? ids : [])),
  onOpenDone: (cb) => ipcRenderer.on("openDone", (_e, id) => cb(id)),
  onChooseSession: (cb) => ipcRenderer.on("chooseSession", (_e, id, selection) => cb(id, selection || {})),
  // The open failed (CLI error / helper wouldn't spawn). The row stays unread, so
  // say why inline instead of letting the spinner just stop.
  onOpenError: (cb) => ipcRenderer.on("openError", (_e, id, message) => cb(id, message || "")),
  onOpenFull: (cb) => ipcRenderer.on("openFull", (_event, nonce, mode) => cb(nonce, mode)),
  onExpandApp: (cb) => ipcRenderer.on("relay:expandApp", () => cb()),
  onSurfaceInset: (cb) => ipcRenderer.on("relay:surfaceInset", (_event, inset) => cb(inset || {})),
  reopenPresented: (nonce) => ipcRenderer.send("relay:reopenPresented", nonce), // status-area icon clicked
  onOpenRelay: (cb) => ipcRenderer.on("relay:openReader", (_e, input) => cb(input || {})),
  onShown: (cb) => ipcRenderer.on("shown", () => cb()),

  // pull the full payload on demand
  refresh: () => ipcRenderer.invoke("relay:get"),

  // What the person does with the Five ways card; content-free.
  teachingEvent: (name, way) => ipcRenderer.send("relay:teachingEvent", String(name || ""), String(way || "")),
  // The card that offers session boards, and the switch in You (boards-intro.cjs).
  boardsIntroReady: () => ipcRenderer.invoke("relay:boardsIntroReady"),
  boardsIntroEvent: (name) => ipcRenderer.send("relay:boardsIntroEvent", String(name || "")),
  boardsWelcomed: (opened) => ipcRenderer.invoke("relay:boardsWelcomed", opened === true),
  setSessionBoards: (on, from) => ipcRenderer.invoke("relay:setSessionBoards", on === true, String(from || "")),
  // Which view the card is in (pill, banner, card, wide, hidden) and why it changed.
  viewState: (view, cause) => ipcRenderer.send("relay:viewState", String(view || ""), String(cause || "")),
  // The unread count for the app icon, with the taskbar overlay drawn for Windows.
  appBadge: (count, overlay) => ipcRenderer.send("relay:appBadge", Number(count) || 0, String(overlay || "")),

  // Relay rows
  open: (id, host) => ipcRenderer.send("relay:open", id, host),
  openSent: (id, host) => ipcRenderer.send("relay:openSent", id, host),
  sessionPicker: (id, provider, source, surface) => ipcRenderer.invoke("relay:sessionPicker", id, provider, source, surface),
  deliverToSession: (id, selection) => ipcRenderer.invoke("relay:deliverToSession", id, selection),
  continueSession: (id, source) => ipcRenderer.invoke("relay:continueSession", id, source),
  // Sent rows get the same open-actions menu as received relays.
  openSentFresh: (id, host) => ipcRenderer.send("relay:openSentFresh", id, host),
  // expand-card actions: inject into the live Claude session / force a fresh one
  preview: (id) => ipcRenderer.send("relay:preview", id),
  openInCurrent: (id, host) => ipcRenderer.send("relay:openInCurrent", id, host),
  openFresh: (id, host, note) => ipcRenderer.send("relay:openFresh", id, host, note),
  // The pill tray's Start task: the full start flow with the default runtime.
  taskClaim: (id, expectedVersion) => ipcRenderer.invoke("relay:taskClaim", String(id || ""), expectedVersion),
  taskExecute: (id, choice) => ipcRenderer.invoke("relay:taskExecute", String(id || ""), choice && typeof choice === "object"
    ? { provider: String(choice.provider || ""), cwd: String(choice.cwd || ""), browse: choice.browse === true,
      ...(typeof choice.instructions === "string" ? { instructions: choice.instructions.slice(0, 4000) } : {}) } : undefined),
  taskRunPlan: (id) => ipcRenderer.invoke("relay:taskRunPlan", String(id || "")),
  // A Task waiting for Codex to finish opening: stop waiting, leave it unsent.
  taskExecuteStopWaiting: (id) => ipcRenderer.invoke("relay:taskExecuteStopWaiting", String(id || "")),
  executionEnable: () => ipcRenderer.invoke("relay:executionEnable"),
  // Auto-execute (docs/AUTO_EXECUTE.md): the account's permissions, runs and
  // usage; Run Tasks on this computer; a run's own session; usage on the web.
  autoExecute: (method, ...args) => ipcRenderer.invoke("relay:autoExecute", String(method || ""), ...args.slice(0, 2)),
  // Cloud's setup and the steps an agent shows the person (docs/AUTO_EXECUTE.md, "Cloud").
  cloud: (method, ...args) => ipcRenderer.invoke("relay:cloud", String(method || ""), ...args.slice(0, 2)),
  guideShow: () => ipcRenderer.send("relay:guideShow"),
  onGuide: (cb) => ipcRenderer.on("guide", () => cb()),
  // Agent chat (docs/AUTO_EXECUTE.md, "Chat"): the chats people you cover have with your agent.
  agentChat: (method, ...args) => ipcRenderer.invoke("relay:agentChat", String(method || ""), ...args.slice(0, 2)),
  // Instructions for Tasks (docs/TASK_INSTRUCTIONS.md): the person's own, for every account.
  taskInstructions: (method, ...args) => ipcRenderer.invoke("relay:taskInstructions", String(method || ""), ...args.slice(0, 2)),
  runTasksSet: (on) => ipcRenderer.invoke("relay:runTasksSet", on === true),
  autoExecuteOpenSession: (run) => ipcRenderer.invoke("relay:autoExecuteOpenSession", {
    provider: run && run.provider === "codex" ? "codex" : "claude",
    nativeSessionId: String((run && run.nativeSessionId) || "").slice(0, 240),
  }),
  autoExecutePickFolder: () => ipcRenderer.invoke("relay:autoExecutePickFolder"),
  autoExecuteOpenWeb: (target) => ipcRenderer.invoke("relay:autoExecuteOpenWeb", {
    boardId: String((target && target.boardId) || "").slice(0, 200),
    period: String((target && target.period) || "").slice(0, 10),
  }),
  taskUnclaim: (id, expectedVersion) => ipcRenderer.invoke("relay:taskUnclaim", String(id || ""), expectedVersion),
  taskStop: (id) => ipcRenderer.invoke("relay:taskStop", String(id || "")),
  // A person's close, from the card or the expanded Task; the note is optional.
  taskReject: (id, note) => ipcRenderer.invoke("relay:taskReject", String(id || ""), String(note || "")),
  taskCancel: (id, note) => ipcRenderer.invoke("relay:taskCancel", String(id || ""), String(note || "")),
  taskDone: (id, note) => ipcRenderer.invoke("relay:taskDone", String(id || ""), String(note || "")),
  // Sessions: the person's own AI sessions on their boards. Reads poll while
  // the tab is open; the four writes are the person's own acts.
  sessionsOverview: (timeZone) => ipcRenderer.invoke("relay:sessionsOverview", String(timeZone || "")),
  sessionsBoard: (boardId) => ipcRenderer.invoke("relay:sessionsBoard", String(boardId || "")),
  sessionsMemberEdits: (memberId) => ipcRenderer.invoke("relay:sessionsMemberEdits", String(memberId || "")),
  sessionsBoardUpdate: (boardId, input = {}) => ipcRenderer.invoke("relay:sessionsBoardUpdate", String(boardId || ""), input || {}),
  sessionsIntentOverride: (intentId) => ipcRenderer.invoke("relay:sessionsIntentOverride", String(intentId || "")),
  sessionsMemberUpdate: (memberId, input = {}) => ipcRenderer.invoke("relay:sessionsMemberUpdate", String(memberId || ""), input || {}),
  sessionsPersonNote: (input = {}) => ipcRenderer.invoke("relay:sessionsPersonNote", input || {}),
  // A session's own conversation, in Claude or Codex on this computer.
  sessionsOpenNative: (session = {}) => ipcRenderer.invoke("relay:sessionsOpenNative", {
    provider: session?.provider === "codex" ? "codex" : "claude",
    sessionId: String(session?.sessionId || "").slice(0, 240),
  }),
  sessionsNoteDismiss: (noteId) => ipcRenderer.invoke("relay:sessionsNoteDismiss", String(noteId || "")),
  // Shared boards: a new board defined by a mandate, invitations, and the
  // person's acts on a board (invites, answer, leave, mandate, accept-terms,
  // note, sources).
  sessionsBoardCreate: (input = {}) => ipcRenderer.invoke("relay:sessionsBoardCreate", input || {}),
  sessionsBoardInvites: () => ipcRenderer.invoke("relay:sessionsBoardInvites"),
  sessionsLocalRepos: () => ipcRenderer.invoke("relay:sessionsLocalRepos"),
  sessionsOpenFolder: (name) => ipcRenderer.invoke("relay:sessionsOpenFolder", String(name || "")),
  sessionsBoardAction: (boardId, action, input = {}) => ipcRenderer.invoke("relay:sessionsBoardAction", String(boardId || ""), String(action || ""), input || {}),
  requestReviewSafety: (id) => ipcRenderer.invoke("relay:requestReviewSafety", String(id || "")),
  requestCompletionSend: (id) => ipcRenderer.invoke("relay:requestCompletionSend", String(id || "")),
  // The hand-off: Send/Start opens a real session in the desktop app and
  // puts the words in as its first turn. The answer is a receipt, never a feed.
  agentHandoff: (id, route) => ipcRenderer.invoke("relay:agentHandoff", String(id || ""), route || null),
  schedules: () => ipcRenderer.invoke("relay:schedules"),
  scheduleSave: (input) => ipcRenderer.invoke("relay:scheduleSave", input || {}),
  ack: (id) => ipcRenderer.send("relay:ack", id),
  ackMany: (ids) => ipcRenderer.invoke("relay:ackMany", Array.isArray(ids) ? ids : []),
  chatReadActivity: () => ipcRenderer.send("relay:chatReadActivity"),
  // A REAL send: {text, inReplyToRelayId?, replyKind?: "quote"|"thread", recipient?, files:[{path}|{name,contentBase64,contentType}]}
  // Answers as soon as the message is committed to this device's outbox, not
  // when the server has it — the composer never waits on the network.
  sendReply: (payload) => ipcRenderer.invoke("relay:sendReply", payload),
  // Deliberate acts on a message the server refused: send it again, or bin it.
  outboxRetry: (id) => ipcRenderer.invoke("relay:outboxRetry", id),
  outboxDiscard: (id) => ipcRenderer.invoke("relay:outboxDiscard", id),
  // `window.online` is the only connectivity signal either process actually
  // has; the renderer forwards it so a regained network flushes the queue at
  // once instead of waiting out the last failure's backoff.
  networkOnline: () => ipcRenderer.invoke("relay:networkOnline"),
  react: (id, emoji, action) => ipcRenderer.invoke("relay:react", { id, emoji, action }),
  editMessage: (id, forHuman, expectedUpdatedAt) => ipcRenderer.invoke("relay:messageEdit", {
    id: String(id || ""),
    forHuman: String(forHuman || ""),
    expectedUpdatedAt: String(expectedUpdatedAt || ""),
  }),
  deleteMessage: (id, expectedUpdatedAt) => ipcRenderer.invoke("relay:messageDelete", {
    id: String(id || ""),
    expectedUpdatedAt: String(expectedUpdatedAt || ""),
  }),
  // Electron>=32 removed File.path — the preload's webUtils is the only way
  // a renderer file picker/drop can yield a real path for the send pipeline.
  pathForFile: (file) => { try { return webUtils.getPathForFile(file) || ""; } catch { return ""; } },
  deleteRelay: (id) => ipcRenderer.invoke("relay:delete", id),
  markAllRead: () => ipcRenderer.invoke("relay:markAllRead"),
  openUrl: (url) => ipcRenderer.send("relay:openUrl", url),
  // A chat app's tile: main opens the app on this computer when it owns its
  // scheme, the web app otherwise. Returns { ok, via: "app" | "web" }.
  openChatApp: (app, prompt) => ipcRenderer.invoke("relay:openChatApp", String(app || ""), String(prompt || "")),
  // Conductor's tile: main checks the account's row and the OS again, picks
  // the repository from this machine's own checkouts, and opens the composer.
  openInConductor: (id, prompt) => ipcRenderer.invoke("relay:openInConductor", String(id || ""), String(prompt || "")),
  // Attachment chip click: main resolves the local copy (or downloads it) and
  // opens it; the renderer never sees paths or URLs. Returns { ok, error? }.
  openAttachment: (relayId, attachmentId) => ipcRenderer.invoke("relay:openAttachment", relayId, attachmentId),
  // Image plates use the same canonical attachment lookup, but receive only
  // bounded, signature-checked image bytes. Paths and signed URLs stay in main.
  previewAttachment: (relayId, attachmentId) => ipcRenderer.invoke(
    "relay:previewAttachment",
    String(relayId || ""),
    String(attachmentId || ""),
  ),
  // A click no longer hands the file to the OS: it opens a Relay viewer window.
  // The third argument is the room's own manifest (ids + display strings only)
  // so the viewer's filmstrip can be "every image in this chat"; main validates
  // every field and resolves the bytes itself.
  openAttachmentViewer: (relayId, attachmentId, context = {}) => ipcRenderer.invoke(
    "relay:openAttachmentViewer",
    String(relayId || ""),
    String(attachmentId || ""),
    {
      chatKey: String(context?.chatKey || ""),
      chatTitle: String(context?.chatTitle || ""),
      items: Array.isArray(context?.items) ? context.items : [],
    },
  ),
  // Save one item or a whole selection into ~/Downloads/Relay/<chat>/.
  downloadAttachments: (items, options = {}) => ipcRenderer.invoke(
    "relay:downloadAttachments",
    Array.isArray(items) ? items.map((item) => ({
      relayId: String(item?.relayId || ""),
      attachmentId: String(item?.attachmentId || ""),
    })) : [],
    { chatTitle: String(options?.chatTitle || "") },
  ),
  // The reader's file card: download one file into Downloads, with progress.
  fileDownload: (action, relayId, attachmentId, meta = {}) => ipcRenderer.invoke(
    "relay:fileDownload",
    String(action || ""),
    String(relayId || ""),
    String(attachmentId || ""),
    { name: String(meta?.name || ""), bytes: Number(meta?.bytes) || 0 },
  ),
  onFileDownload: (cb) => {
    const listener = (_event, payload) => cb(payload || {});
    ipcRenderer.on("relay:fileDownload", listener);
    return () => ipcRenderer.removeListener("relay:fileDownload", listener);
  },
  // Per-item progress for the bubble meta — never a modal.
  onAttachmentDownloadProgress: (cb) => {
    const listener = (_event, payload) => cb(payload || {});
    ipcRenderer.on("relay:attachmentDownload", listener);
    return () => ipcRenderer.removeListener("relay:attachmentDownload", listener);
  },
  revealAttachment: (relayId, attachmentId) => ipcRenderer.invoke(
    "relay:revealAttachment",
    String(relayId || ""),
    String(attachmentId || ""),
  ),
  copyAttachmentImage: (relayId, attachmentId) => ipcRenderer.invoke(
    "relay:copyAttachmentImage",
    String(relayId || ""),
    String(attachmentId || ""),
  ),
  refreshSent: () => ipcRenderer.invoke("relay:refreshSent"),
  // A link to a sent Relay, from its reader: get one (public or private), flip
  // it, or turn it off. The url comes back to the renderer, which owns the copy.
  bindShareLink: (relayId, access) => ipcRenderer.invoke("relay:bindShareLink", { relayId, access }),
  revokeShareLink: (relayId) => ipcRenderer.invoke("relay:revokeShareLink", { relayId }),
  // The url lands on the clipboard from main, like the invite link: the
  // renderer's clipboard needs a focused document and the pill often is not.
  copyShareLink: (url) => ipcRenderer.invoke("relay:copyShareLink", { url }),
  linkChatEmail: (input) => ipcRenderer.invoke("relay:linkChatEmail", input),

  // contacts
  capabilities: () => ipcRenderer.invoke("relay:capabilities"),
  contacts: () => ipcRenderer.invoke("relay:contacts"),
  contactsSearch: (q) => ipcRenderer.invoke("relay:contactsSearch", q),
  // Resolve a contact's canonical conversation for the pill's chat surface.
  openChatWith: (email, name) =>
    ipcRenderer.invoke("relay:openChatWith", { email: String(email || ""), name: String(name || "") }),
  canonicalChat: (chatId) => ipcRenderer.invoke("relay:canonicalChat", { chatId: String(chatId || "") }),
  typingContext: (input) => ipcRenderer.invoke("relay:typingContext", input),
  chatTyping: (chatId) => ipcRenderer.invoke("relay:chatTyping", String(chatId || "")),
  setChatTyping: (input) => ipcRenderer.invoke("relay:setChatTyping", input),
  mentionVisit: (chatId, visitId) => ipcRenderer.invoke("relay:mentionVisit", { chatId: String(chatId || ""), visitId: String(visitId || "") }),
  canonicalChatRead: (chatId) => ipcRenderer.invoke("relay:canonicalChatRead", { chatId: String(chatId || "") }),
  // contact groups (saved rosters; a group relays to every member as one thread)
  groups: () => ipcRenderer.invoke("relay:groups"),
  groupCreate: (name) => ipcRenderer.invoke("relay:groupCreate", name),
  groupRename: (id, name) => ipcRenderer.invoke("relay:groupRename", id, name),
  groupDelete: (id) => ipcRenderer.invoke("relay:groupDelete", id),
  groupAddMember: (id, contactId) => ipcRenderer.invoke("relay:groupAddMember", id, contactId),
  groupRemoveMember: (id, contactId) => ipcRenderer.invoke("relay:groupRemoveMember", id, contactId),
  groupLeave: (id) => ipcRenderer.invoke("relay:groupLeave", id),
  contactSave: (input) => ipcRenderer.invoke("relay:contactSave", input),
  contactDelete: (input) => ipcRenderer.invoke("relay:contactDelete", input),
  contactAdd: (input) => ipcRenderer.invoke("relay:contactAdd", input),
  blockRequest: (relayId) => ipcRenderer.invoke("relay:blockRequest", relayId),
  blockPerson: (input) => ipcRenderer.invoke("relay:blockPerson", input),
  connectionBlocks: () => ipcRenderer.invoke("relay:connectionBlocks"),
  unblockPerson: (userId) => ipcRenderer.invoke("relay:unblockPerson", userId),

  // settings / account (switch + sign-out relaunch the pill on success)
  accountInfo: () => ipcRenderer.invoke("relay:accountInfo"),
  setAccountName: (name) => ipcRenderer.invoke("relay:setAccountName", { name: String(name || "") }),
  credentialRetry: () => ipcRenderer.invoke("relay:credentialRetry"),
  chatAgentPreferences: () => ipcRenderer.invoke("relay:chatAgentPreferences"),
  saveChatAgentPreferences: (input) => ipcRenderer.invoke("relay:chatAgentPreferencesSave", input || {}),
  completeSetupTutorial: () => ipcRenderer.invoke("relay:completeSetupTutorial"),
  onboardingInviteLink: () => ipcRenderer.invoke("relay:onboardingInviteLink"),
  completeNetworkOnboarding: (userId) => ipcRenderer.invoke("relay:completeNetworkOnboarding", userId),
  copyOnboardingInviteLink: (userId) => ipcRenderer.invoke("relay:copyOnboardingInviteLink", userId),
  // Agent-installed first run. Main/core owns the installation authorization,
  // its client secret, activation token and PKCE verifier. The renderer sees
  // only status + verified account summary and can request the next human act.
  installationAuthState: () => ipcRenderer.invoke("relay:installationAuthState"),
  installationAuthResume: () => ipcRenderer.invoke("relay:installationAuthResume"),
  onInstallationAuthChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("relay:installationAuthChanged", listener);
    return () => ipcRenderer.removeListener("relay:installationAuthChanged", listener);
  },
  // Restart is an explicit human act. Main deletes only the one-time
  // installation-authorization namespace, and does so before minting again.
  installationAuthRestart: () => ipcRenderer.invoke("relay:installationAuthRestart"),
  copySetupPrompt: () => ipcRenderer.invoke("relay:copySetupPrompt"),
  onboardingChooseAgent: (userId, host, place) => ipcRenderer.invoke("relay:onboardingChooseAgent", String(userId || ""), String(host || ""), String(place || "")),
  onboardingResetAgent: (userId) => ipcRenderer.invoke("relay:onboardingResetAgent", String(userId || "")),
  onboardingPrepareAgent: (userId) => ipcRenderer.invoke("relay:onboardingPrepareAgent", String(userId || "")),
  onboardingPollAgent: (userId) => ipcRenderer.invoke("relay:onboardingPollAgent", String(userId || "")),
  onboardingCopyAgentRequest: (userId) => ipcRenderer.invoke("relay:onboardingCopyAgentRequest", String(userId || "")),
  onboardingOpenAgent: (userId) => ipcRenderer.invoke("relay:onboardingOpenAgent", String(userId || "")),
  // Your first Relay (2026-10-10): tap one of the AI's ideas; bring the AI forward.
  onboardingPickIdea: (userId, ideaId) => ipcRenderer.invoke("relay:onboardingPickIdea", String(userId || ""), String(ideaId || "")),
  onboardingFocusAgent: (userId) => ipcRenderer.invoke("relay:onboardingFocusAgent", String(userId || "")),
  onboardingConnectClaude: (userId) => ipcRenderer.invoke("relay:onboardingConnectClaude", String(userId || "")),
  onboardingClaudeAccount: (userId, kind) => ipcRenderer.invoke("relay:onboardingClaudeAccount", String(userId || ""), String(kind || "")),
  onboardingClaudeAdminAdded: (userId, added) => ipcRenderer.invoke("relay:onboardingClaudeAdminAdded", String(userId || ""), added === true),
  onboardingCopyClaudeAdminLink: (userId) => ipcRenderer.invoke("relay:onboardingCopyClaudeAdminLink", String(userId || "")),
  onboardingOpenClaudeAdminPage: (userId) => ipcRenderer.invoke("relay:onboardingOpenClaudeAdminPage", String(userId || "")),
  onboardingConnectChatGptApp: (userId) => ipcRenderer.invoke("relay:onboardingConnectChatGptApp", String(userId || "")),
  // SETUP (2026-10-07): every AI's connection, and the verbs to connect them.
  setupSnapshot: (userId, options = {}) => ipcRenderer.invoke("relay:setupSnapshot", String(userId || ""), { force: options?.force === true }),
  setupConnect: (userId, hostId) => ipcRenderer.invoke("relay:setupConnect", String(userId || ""), String(hostId || "")),
  setupDisconnect: (userId, id) => ipcRenderer.invoke("relay:setupDisconnect", String(userId || ""), String(id || "")),
  setupDismissNudge: (userId, hostId, state) => ipcRenderer.invoke("relay:setupDismissNudge", String(userId || ""), String(hostId || ""), String(state || "")),
  setupPrepareRun: (userId, surface, place) => ipcRenderer.invoke("relay:setupPrepareRun", String(userId || ""), String(surface || ""), String(place || "")),
  setupPollRun: (userId) => ipcRenderer.invoke("relay:setupPollRun", String(userId || "")),
  setupCopyRun: (userId) => ipcRenderer.invoke("relay:setupCopyRun", String(userId || "")),
  setupOpenRun: (userId) => ipcRenderer.invoke("relay:setupOpenRun", String(userId || "")),
  setupCancelRun: (userId) => ipcRenderer.invoke("relay:setupCancelRun", String(userId || "")),
  setupConnectClaude: (userId) => ipcRenderer.invoke("relay:setupConnectClaude", String(userId || "")),
  setupConnectChatGptApp: (userId) => ipcRenderer.invoke("relay:setupConnectChatGptApp", String(userId || "")),
  copyFirstLink: (userId) => ipcRenderer.invoke("relay:copyFirstLink", userId),
  installationAuthSignIn: (options = {}) => ipcRenderer.invoke("relay:installationAuthSignIn", { forceAccountSelection: options?.forceAccountSelection === true }),
  installationAuthGoogle: (options = {}) => ipcRenderer.invoke("relay:installationAuthGoogle", {
    forceAccountSelection: options?.forceAccountSelection === true,
  }),
  installationAuthEmailStart: (email) => ipcRenderer.invoke("relay:installationAuthEmailStart", { email: String(email || "") }),
  installationAuthEmailVerify: (code) => ipcRenderer.invoke("relay:installationAuthEmailVerify", { code: String(code || "") }),
  installationAuthApprove: () => ipcRenderer.invoke("relay:installationAuthApprove"),
  // Cancelling abandons the local capability immediately; the unapproved
  // server record carries no identity and expires on its own.
  installationAuthCancel: () => ipcRenderer.invoke("relay:installationAuthCancel"),
  pairWithCode: (input) => ipcRenderer.invoke("relay:pairWithCode", input),
  signOut: () => ipcRenderer.invoke("relay:signOut"),
  providerAuthStatus: () => ipcRenderer.invoke("relay:providerAuthStatus"),
  providerAuthConnect: (provider) => ipcRenderer.invoke("relay:providerAuthConnect", String(provider || "")),
  // Manual update backstop, when the auto-updater has not refreshed this machine.
  updateNow: () => ipcRenderer.invoke("relay:updateNow"),
  // Quiet mode (Settings). Durable per-device preferences, not snoozes: current
  // values ride back on accountInfo() so an open Settings tab paints the truth.
  setPillHidden: (v) => ipcRenderer.invoke("relay:setPillHidden", Boolean(v)),
  setSoundsMuted: (v) => ipcRenderer.invoke("relay:setSoundsMuted", Boolean(v)),
  // settings.json (src/relay-settings.cjs): one setting by id as the person,
  // the pill's own switches saved whole, and an older pill's stored choices
  // handed over once.
  setSetting: (id, value) => ipcRenderer.invoke("relay:setSetting", String(id || ""), value),
  savePillSettings: (patch) => ipcRenderer.invoke("relay:savePillSettings", patch || {}),
  adoptLegacySettings: (legacy) => ipcRenderer.invoke("relay:adoptLegacySettings", legacy || {}),
  // Allow / Not now on an agent's request for a setting that gives agents more freedom.
  answerSettingChange: (id, undo) => ipcRenderer.invoke("relay:answerSettingChange", String(id || ""), undo === true),
  answerSettingRequest: (id, allow) => ipcRenderer.invoke("relay:answerSettingRequest", String(id || ""), allow === true),


  // window plumbing
  engage: () => ipcRenderer.send("relay:engage"),
  // The native window tracks the visible card's dimensions. `prepare` reserves
  // growth before paint; `settled` commits shrink after the spring completes.
  cardSize: (w, h, motion = {}) => {
    const safeMotion = {
      phase: motion.phase === "settled" ? "settled" : "prepare",
      motionId: Number.isSafeInteger(motion.motionId) ? motion.motionId : 0,
      motionSessionId: typeof motion.motionSessionId === "string"
        ? motion.motionSessionId.slice(0, 64)
        : "",
    };
    // Final visual state waits for this acknowledgement. It resolves only
    // after main has synchronously committed the new AppKit bounds, preventing
    // a folded face from painting once in the previous expanded surface.
    if (safeMotion.phase === "settled") {
      return ipcRenderer.invoke("relay:cardSizeSettled", w, h, safeMotion);
    }
    ipcRenderer.send("relay:cardSize", w, h, safeMotion);
    return undefined;
  },
  // Grow before revealing a larger reader so content is never clipped.
  prepareCardSize: (w, h) => ipcRenderer.invoke("relay:prepareCardSize", w, h),
  setTheme: (t) => ipcRenderer.send("relay:theme", t), // preview window wears the same sheet
  setPos: (x, y) => ipcRenderer.send("relay:setPos", x, y),
  cardResizing: (on) => ipcRenderer.send("relay:cardResizing", Boolean(on)),
  soundBytes: (name) => ipcRenderer.invoke("relay:soundBytes", name),

  // The full app's −: minimise it to the Dock or taskbar. Resolves false when
  // the card is not the full app.
  minimizeApp: () => ipcRenderer.invoke("relay:minimizeApp"),
  // dismissal (the card's ✕ / the status-area mark / ghost notifications)
  dismiss: () => ipcRenderer.send("relay:dismiss"),
  // Alt+F4, the taskbar's Close window or Cmd+W: main asks for the ✕.
  onCloseRequested: (cb) => ipcRenderer.on("relay:closeRequested", () => cb()),
  undismiss: () => ipcRenderer.send("relay:undismiss"),
  notifDone: () => ipcRenderer.send("relay:notifDone"),
  // Legacy array form = bare id list; object form carries dwell/interaction
  // evidence for the attention queue's confirmed-seen protocol.
  notificationPresented: (ids) => ipcRenderer.send("relay:notificationPresented", { ids }),
  attentionDone: (payload) =>
    ipcRenderer.send(
      "relay:attentionDone",
      Array.isArray(payload) ? payload : payload && typeof payload === "object" ? payload : { ids: [] },
    ),
  // Fired as the renderer script's last statement: every listener above is
  // registered, so main may deliver arrivals without dropping them.
  rendererReady: () => ipcRenderer.send("relay:rendererReady"),
  // Self-diagnosis: the renderer reports its own hitches so a real freeze on a
  // real machine writes evidence instead of needing a live reproduction.
  reportStall: (info) => ipcRenderer.send("relay:stall", info || {}),
});
