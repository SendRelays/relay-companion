(function (root) {
  "use strict";
  // Custom instructions and bios in the desktop app (docs/CUSTOM_INSTRUCTIONS.md):
  // what is loaded, the open editor, and the clicks. custom-instructions-view.cjs
  // draws it; inbox.html puts it on the pages and passes `host`:
  //
  //   on()                        this app and account can reach custom instructions
  //   auto()                      the account has Auto-execute
  //   call(method, ...args)       one of the instruction calls → { ok, result | error }
  //   autoCall(method, ...args)   one of Auto-execute's
  //   thisDeviceId(), usualPermission(), pickFolder(), saveName(name)
  //   repaint()                   draw the page on screen again
  //   layer                       the element the editor opens in, over the page
  //   openBoard(id), openUsage(boardId), backToSettings(), changed()
  const View = root.RelayCustomInstructionsView;
  const Auto = root.RelayAutoExecuteView;
  const CLOUD = root.RelayCloudWords;
  const FRESH_MS = 20_000;
  const TARGETS = ["edit", "runs", "pause", "pause-all", "board", "auto", "from", "risk", "hours", "per-day", "app", "mode", "chat", "next", "save", "close", "back", "accept", "new", "turn-on", "edit-waiting", "back-settings", "save-profile", "skip", "open-list", "where", "place"]
    .map((name) => `[data-cu-${name}]`).join(",");

  function create(host) {
    const { W } = View;
    const cu = {
      overview: null, at: 0, loading: null, error: "", listError: "",
      about: new Map(), // userId → { data, at, loading, error }
      edit: null, allow: false, html: "",
      busy: new Set(), errors: {}, menu: false,
      profile: null, // { name, bio, was, seenBy, at, loading, saving, error }
      skipping: new Set(), skipErrors: new Map(),
    };
    const failed = (result, words) => result?.error || words;

    // --- Loading --------------------------------------------------------------------
    function load({ force = false } = {}) {
      if (!host.on()) return Promise.resolve(null);
      if (cu.loading && !force) return cu.loading;
      if (!force && cu.at && Date.now() - cu.at < FRESH_MS) return Promise.resolve(cu.overview);
      const asked = (async () => {
        const result = await host.call("instructionSets");
        if (cu.loading !== asked) return cu.overview; // a newer read is on its way
        const before = JSON.stringify([cu.overview, cu.error]);
        if (result.ok && Array.isArray(result.result?.sets)) { cu.overview = result.result; cu.error = ""; }
        else cu.error = failed(result, "Couldn’t load your custom instructions.");
        cu.at = Date.now();
        cu.loading = null;
        if (JSON.stringify([cu.overview, cu.error]) !== before) host.repaint();
        return cu.overview;
      })();
      cu.loading = asked;
      return asked;
    }
    function loadAbout(userId, { force = false } = {}) {
      const entry = cu.about.get(userId) || { data: null, at: 0, loading: null, error: "" };
      cu.about.set(userId, entry);
      if (!host.on() || (entry.loading && !force) || (!force && entry.at && Date.now() - entry.at < FRESH_MS)) return entry;
      const asked = (async () => {
        const result = await host.call("aboutPerson", userId);
        if (entry.loading !== asked) return;
        const before = JSON.stringify([entry.data, entry.error]);
        if (result.ok && result.result?.person) { entry.data = result.result; entry.error = ""; }
        else entry.error = failed(result, "Couldn’t load this page.");
        entry.at = Date.now();
        entry.loading = null;
        if (JSON.stringify([entry.data, entry.error]) !== before) host.repaint();
      })();
      entry.loading = asked;
      return entry;
    }
    /** Something of the person's was saved: every copy is read again. */
    async function refresh() {
      for (const [userId, entry] of cu.about) if (entry.data) void loadAbout(userId, { force: true });
      host.changed?.();
      await load({ force: true });
    }

    // --- On a page ------------------------------------------------------------------
    const allPaused = () => cu.overview?.autoExecute?.paused === true;
    const setCtx = (key) => ({ busy: cu.busy.has(key), error: cu.errors[key] || "", allPaused: allPaused() });
    /** A board's own custom instructions, for its card. */
    function boardSetHtml(board, { wide = true, inheritedHtml = "" } = {}) {
      if (!host.on()) return "";
      void load();
      const subject = { kind: "board", boardId: board.boardId, name: board.name };
      const set = { ...View.setFor(cu.overview, subject), subject };
      return View.setHtml(set, { ...setCtx(View.keyOf(subject)), wide, inheritedHtml, auto: host.auto(), loading: !cu.overview && !cu.error, failed: cu.overview ? "" : cu.error });
    }
    function privateFor(boardId) { return View.setFor(cu.overview, { kind: "board", boardId }).private || ""; }
    function aboutHtml(userId, name) {
      const entry = loadAbout(userId);
      return View.aboutHtml(name, entry.data, { ...setCtx(`person:${userId}`), failed: entry.error });
    }
    function aboutBoards(userId) { return View.onBoardsWords(cu.about.get(userId)?.data?.boards); }
    /** One line under All boards on the small card, in place of the permission list. */
    function allLineHtml() {
      if (!host.auto()) return "";
      void load();
      const auto = cu.overview?.autoExecute;
      return auto && (auto.people || auto.boards || auto.paused) ? View.allBarHtml(auto, { compact: true, busy: cu.busy.has("pause-all"), error: cu.errors["pause-all"] }) : "";
    }
    function listPageHtml() {
      void load();
      return View.listPageHtml(cu.overview, { menu: cu.menu, busy: cu.busy, error: cu.listError || cu.errors["pause-all"] || (cu.overview ? "" : cu.error) });
    }

    // --- Your profile ---------------------------------------------------------------
    function profilePageHtml() {
      const mine = cu.profile;
      if (!mine) { void loadProfile(); return View.profilePageHtml(null); }
      return View.profilePageHtml(mine.was ? mine : null, mine);
    }
    async function loadProfile() {
      const mine = { name: "", bio: "", was: null, seenBy: null, saving: false, error: "" };
      cu.profile = mine;
      const result = await host.call("ownProfile");
      if (cu.profile !== mine) return;
      if (result.ok && result.result) {
        const { name = "", bio = "", seenBy = null } = result.result;
        Object.assign(mine, { name, bio, seenBy, was: { name, bio } });
      } else mine.error = failed(result, "Couldn’t load your profile.");
      host.repaint();
    }
    async function saveProfile() {
      const mine = cu.profile;
      if (!mine?.was || mine.saving) return;
      const name = mine.name.trim(), bio = mine.bio.trim();
      if (!name) { mine.error = "Add your name."; host.repaint(); return; }
      mine.saving = true; mine.error = ""; host.repaint();
      if (name !== mine.was.name) {
        const result = await host.saveName(name);
        if (!result?.ok) { mine.saving = false; mine.error = failed(result, "Couldn’t save your name."); host.repaint(); return; }
        mine.was.name = name;
      }
      if (bio !== mine.was.bio) {
        const result = await host.call("saveBio", bio);
        if (!result.ok) { mine.saving = false; mine.error = failed(result, "Couldn’t save your bio."); host.repaint(); return; }
        mine.was.bio = bio;
      }
      closeProfile();
      host.backToSettings();
    }
    function closeProfile() { cu.profile = null; }

    // --- The editor -------------------------------------------------------------------
    const viewCtx = () => ({ auto: host.auto(), thisDeviceId: host.thisDeviceId(), cloud: host.cloud?.() || cu.edit?.form?.cloud || null });
    function paint() {
      const { layer } = host;
      const { edit } = cu;
      const html = !edit ? "" : `<div class="cu-scrim" data-cu-scrim="1"><section class="cu-dialog${cu.allow ? " allow" : ""}" role="dialog" aria-modal="true" aria-labelledby="cuTitle" tabindex="-1">${cu.allow ? View.allowHtml(edit, viewCtx()) : View.editorHtml(edit, viewCtx())}</section></div>`;
      if (html === cu.html) return;
      // The same control keeps the focus, and the page its place.
      const active = layer.contains(document.activeElement) ? document.activeElement : null;
      const held = active && [...active.attributes].filter((attr) => /^(data-cu-|id$)/.test(attr.name)).map((attr) => `[${attr.name}="${CSS.escape(attr.value)}"]`).join("");
      const caret = active && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
      const top = layer.querySelector(".cu-scrim")?.scrollTop || 0;
      const same = Boolean(cu.html) && cu.shown === (cu.allow ? "allow" : "edit");
      cu.html = html;
      cu.shown = cu.allow ? "allow" : "edit";
      layer.innerHTML = html;
      layer.hidden = !html;
      layer.parentElement?.classList.toggle("cu-layer-open", Boolean(html));
      if (!edit) return;
      hydrate(layer);
      if (same) layer.querySelector(".cu-scrim").scrollTop = top;
      layer.querySelector(".cu-where-list")?.scrollIntoView({ block: "nearest" });
      const again = same && held ? layer.querySelector(held) : null;
      if (again && !again.disabled) {
        again.focus({ preventScroll: true });
        if (caret) try { again.setSelectionRange(caret[0], caret[1]); } catch {}
      } else layer.querySelector(".cu-dialog").focus({ preventScroll: true });
    }
    /** Puts the words back in the fields of what was just drawn. */
    function hydrate(scope) {
      for (const field of scope.querySelectorAll("[data-cu-field]")) {
        const name = field.getAttribute("data-cu-field");
        const from = name === "name" || name === "bio" ? cu.profile : cu.edit;
        const value = String(from?.[name] ?? "");
        if (field.value !== value) field.value = value;
      }
    }
    const words = (edit) => JSON.stringify([edit.private, edit.execution, edit.on, edit.from, edit.risk, edit.hoursOn, edit.hours, edit.perDay, edit.deviceId, edit.folders, edit.provider, edit.mode, edit.chat, edit.chatAbout]);
    const touched = () => Boolean(cu.edit && !cu.edit.loading && words(cu.edit) !== cu.edit.was);

    /** `key` as in data-cu-edit. `taskId`: opened from that Task's card. `waiting`: the one an agent wrote, to edit. */
    async function open(key, { name = "", taskId = "", turningOn = false, waiting = "", risk = "medium" } = {}) {
      const subject = View.subjectFromKey(key);
      if (!subject || !host.on()) return;
      const known = () => name || View.nameIn(cu.overview, subject) || cu.about.get(subject.userId)?.data?.person?.name || "";
      const edit = { subject: { ...subject, name: known() }, loading: true, error: "", saving: false, private: "", execution: "", on: false, addedFolders: [], folders: [], taskId };
      cu.edit = edit; cu.allow = false; cu.menu = false; cu.html = ""; cu.shown = "";
      paint();
      const overview = await load({ force: true });
      if (cu.edit !== edit) return;
      // Never open on empty fields when what is saved couldn't be read: saving them would erase it.
      if (!overview || cu.error) { edit.error = cu.error || "Couldn’t load your custom instructions."; paint(); return; }
      edit.subject.name = known() || "Someone";
      const set = View.setFor(overview, subject);
      Object.assign(edit, { loading: false, private: set.private || "", execution: set.execution || "" });
      const wrote = (overview.waiting || []).find((entry) => entry.id === waiting);
      if (wrote) { edit[wrote.part] = [edit[wrote.part], wrote.text].filter(Boolean).join("\n"); edit.takes = [wrote.id]; }
      const board = (overview.boards || []).find((entry) => entry.boardId === subject.boardId);
      const person = (overview.people || []).find((entry) => entry.userId === subject.userId);
      edit.members = board?.members || [];
      edit.startsOn = person?.startsOn || [];
      const permission = set.autoExecute || null;
      edit.had = Boolean(permission);
      edit.wasOn = Boolean(host.auto() && permission && !permission.pausedAt);
      edit.on = edit.wasOn;
      const limits = View.limitsOf(permission);
      Object.assign(edit, {
        from: permission ? (limits.from === "anyone" ? "anyone" : permission.principals.filter((entry) => entry.kind === "person").map((entry) => entry.userId)) : edit.members.length === 1 ? [edit.members[0].userId] : [],
        risk: permission ? limits.risk : risk,
        hoursOn: Boolean(limits.hours), hours: limits.hours ? { ...limits.hours } : { from: "08:00", to: "18:00" },
        perDay: permission ? limits.perDay : W.PER_DAY_DEFAULT,
        deviceId: permission?.deviceId || "", deviceName: permission?.deviceName || "", folders: (permission?.folders || []).map((folder) => folder.path),
        savedFolders: permission?.folders || [], provider: permission?.provider || "claude", mode: permission?.permissionMode || "",
        chat: permission?.chat?.enabled === true, chatAbout: permission?.chat?.about || "", hadChat: Boolean(permission?.chat),
      });
      edit.was = words(edit);
      paint();
      if (turningOn && !edit.on) turnAuto(true);
      if (!host.auto() || subject.kind === "everyone") return;
      const result = await host.autoCall("autoExecuteForm", taskId ? { relayId: taskId } : subject.kind === "board" ? { boardId: subject.boardId } : {});
      if (cu.edit !== edit) return;
      if (!result.ok || !result.result) edit.formError = failed(result, "Couldn’t load your computers.");
      else {
        edit.form = result.result;
        if (!permission) {
          const draft = Auto.newDraft(edit.form, { boardId: subject.boardId || "", thisDeviceId: host.thisDeviceId(), usualPermission: host.usualPermission() });
          Object.assign(edit, { deviceId: draft.deviceId, folders: edit.folders.length ? edit.folders : draft.folders.slice(0, 1), provider: draft.provider, mode: draft.mode });
          const sender = edit.form.sender?.userId;
          if (subject.kind === "board" && Array.isArray(edit.from) && !edit.from.length && edit.members.some((member) => member.userId === sender)) edit.from = [sender];
          if (!edit.on) edit.was = words(edit);
        }
      }
      paint();
    }
    function close() { cu.edit = null; cu.allow = false; paint(); host.closed?.(); }
    function turnAuto(on) { if (cu.edit) { cu.edit.on = on; cu.edit.error = ""; paint(); } }

    function payloadOf(edit) {
      const { name: _name, ...subject } = edit.subject;
      const input = { subject, private: edit.private.trim(), execution: edit.execution.trim(), ...(edit.takes ? { takes: edit.takes } : {}) };
      if (!host.auto() || subject.kind === "everyone") return input;
      if (!edit.on) return edit.wasOn ? { ...input, autoExecute: null } : input;
      const known = [...(View.computerOf(edit)?.folders || []), ...edit.savedFolders];
      return {
        ...input, paused: false,
        autoExecute: {
          ...(subject.kind === "board" && Array.isArray(edit.from) ? { from: edit.from } : {}),
          risk: edit.risk, hours: edit.hoursOn ? edit.hours : null, perDay: edit.perDay || null, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
          deviceId: edit.deviceId, folders: edit.folders.map((path) => { const repo = edit.deviceId === CLOUD.CLOUD_DEVICE_ID ? CLOUD.cloudRepo(path) : known.find((folder) => folder.path === path)?.repo; return { path, ...(repo ? { repo } : {}) }; }),
          provider: edit.provider, permissionMode: edit.mode,
          ...(edit.chat || edit.hadChat ? { chat: { enabled: edit.chat, about: edit.chatAbout.trim().slice(0, 80) } } : {}),
          ...(edit.taskId ? { originRelayId: edit.taskId } : {}),
        },
      };
    }
    async function save() {
      const { edit } = cu;
      if (!edit || edit.loading || edit.saving) return;
      edit.saving = true; edit.error = ""; paint();
      const result = await host.call("saveInstructionSet", payloadOf(edit));
      edit.saving = false;
      if (result.ok) void refresh();
      if (cu.edit !== edit) return;
      if (!result.ok) { edit.error = failed(result, "Couldn’t save them."); paint(); return; }
      close();
    }

    // --- Pausing, and what an agent wrote ------------------------------------------------
    async function act(key, call, words, at = "errors") {
      if (cu.busy.has(key)) return null;
      cu.busy.add(key); delete cu.errors[key]; cu.listError = ""; host.repaint();
      const result = await call();
      cu.busy.delete(key);
      if (!result.ok) { if (at === "list") cu.listError = failed(result, words); else cu.errors[key] = failed(result, words); }
      host.repaint();
      await refresh();
      return result;
    }
    function pause(key, paused) {
      const { name: _name, ...subject } = View.subjectFromKey(key) || {};
      return act(key, () => host.call("saveInstructionSet", { subject, paused }), "That didn’t reach Relay. Try again.");
    }
    async function skip(taskId, skipped) {
      if (cu.skipping.has(taskId)) return;
      cu.skipping.add(taskId); cu.skipErrors.delete(taskId); host.repaint();
      const result = await host.call("skipTaskInstructions", taskId, { skipped });
      cu.skipping.delete(taskId);
      if (result.ok && Array.isArray(result.result?.instructions)) host.taskRead(taskId, result.result);
      else cu.skipErrors.set(taskId, failed(result, "That didn’t reach Relay. Try again."));
      host.repaint();
    }

    // --- Clicks and typing ----------------------------------------------------------------
    function onClick(event) {
      const target = event.target?.closest?.(TARGETS);
      if (!target) {
        if (cu.menu && !event.target?.closest?.(".cu-new")) { cu.menu = false; host.repaint(); }
        // The dimmed page closes the editor, unless that would lose words.
        if (event.target?.hasAttribute?.("data-cu-scrim") && !touched() && !cu.edit?.saving) close();
        return;
      }
      if (!host.on()) return;
      event.stopPropagation();
      event.preventDefault();
      if (target.disabled) return;
      const attr = (name) => target.getAttribute(`data-cu-${name}`);
      const { edit } = cu;
      if (attr("edit") !== null) { cu.menu = false; void open(attr("edit"), { taskId: attr("from-task") || "", turningOn: attr("turning-on") !== null, name: attr("name") || "" }); return; }
      if (attr("runs") !== null) { host.openUsage(View.subjectFromKey(attr("runs"))?.boardId || ""); return; }
      if (attr("pause") !== null) { void pause(attr("pause"), attr("on") === "yes"); return; }
      if (attr("pause-all") !== null) { void act("pause-all", () => host.autoCall("autoExecutePauseAll", attr("pause-all") === "on"), "That didn’t reach Relay. Try again."); return; }
      if (attr("board") !== null) { host.openBoard(attr("board")); return; }
      if (attr("open-list") !== null) { host.openList(); return; }
      if (attr("new") !== null) { cu.menu = !cu.menu; host.repaint(); return; }
      if (attr("turn-on") !== null) { const id = attr("turn-on"); void act(id, () => host.call("turnOnInstructions", id), "Couldn’t turn them on.", "list"); return; }
      if (attr("edit-waiting") !== null) {
        const wrote = (cu.overview?.waiting || []).find((entry) => entry.id === attr("edit-waiting"));
        if (wrote) void open(View.keyOf(wrote.subject), { name: wrote.subject.name || "", waiting: wrote.id });
        return;
      }
      if (attr("skip") !== null) { void skip(attr("skip"), attr("skipped") === "yes"); return; }
      if (attr("back-settings") !== null) { cu.menu = false; cu.listError = ""; closeProfile(); host.backToSettings(); return; }
      if (attr("save-profile") !== null) { void saveProfile(); return; }
      if (!edit || edit.saving) return;
      if (attr("close") !== null) { close(); return; }
      if (edit.loading) return;
      if (attr("save") !== null) { void save(); return; }
      if (attr("auto") !== null) { turnAuto(!edit.on); return; }
      if (attr("next") !== null) {
        edit.error = !edit.form ? edit.formError || "Your computers are still loading." : View.editProblem(edit);
        cu.allow = !edit.error;
        paint();
        return;
      }
      if (attr("back") !== null) { cu.allow = false; edit.error = ""; paint(); return; }
      if (attr("accept") !== null) { void save(); return; }
      edit.error = "";
      if (attr("place") !== null) { void choosePlace(attr("place")); return; }
      const whereOpen = edit.whereOpen;
      edit.whereOpen = attr("where") !== null && !whereOpen;
      if (attr("from") !== null) {
        const id = attr("from");
        const chosen = Array.isArray(edit.from) ? edit.from : [];
        edit.from = id === "anyone" ? (edit.from === "anyone" ? [] : "anyone") : chosen.includes(id) ? chosen.filter((entry) => entry !== id) : [...chosen, id];
      } else if (attr("risk") !== null) edit.risk = attr("risk");
      else if (attr("hours") !== null) edit.hoursOn = attr("hours") === "between";
      else if (attr("per-day") !== null) edit.perDay = Math.min(W.PER_DAY_MAX, Math.max(1, (edit.perDay || W.PER_DAY_DEFAULT) + Number(attr("per-day"))));
      else if (attr("app") !== null) {
        const provider = attr("app") === "codex" ? "codex" : "claude";
        if (provider !== edit.provider) {
          const usual = View.computerOf(edit)?.taskPermissions?.[provider] || host.usualPermission()[provider];
          edit.provider = provider;
          edit.mode = Auto.MODES[provider].some((mode) => mode.id === usual) ? usual : Auto.MODES[provider][0].id;
        }
      } else if (attr("mode") !== null) edit.mode = attr("mode");
      else if (attr("chat") !== null) {
        edit.chat = attr("chat") === "on";
        if (edit.chat && !edit.chatAbout.trim()) edit.chatAbout = Auto.suggestedAbout(edit.form, { folders: edit.folders, boardId: edit.subject.boardId || "", principals: [] });
      }
      paint();
    }
    function onInput(event) {
      const field = event.target;
      const name = field?.getAttribute?.("data-cu-field");
      if (!name) return;
      if (name === "name" || name === "bio") {
        if (!cu.profile) return;
        cu.profile[name] = field.value;
        const seen = document.getElementById("cuSeen");
        if (seen) seen.innerHTML = View.seenHtml(cu.profile, cu.profile.seenBy);
      } else if (cu.edit) cu.edit[name] = field.value;
    }
    /** A row of Where: a computer's folder, a Cloud repository, or what else it does. */
    async function choosePlace(value) {
      const { edit } = cu;
      edit.whereOpen = false;
      if (value === "cloud") { paint(); host.setUpCloud?.(); return; }
      if (value === "browse") {
        const picked = await host.pickFolder();
        if (cu.edit !== edit) return;
        if (picked?.ok && picked.path) {
          edit.addedFolders = [...new Set([...edit.addedFolders, picked.path])];
          usePlace(host.thisDeviceId(), [picked.path]);
        }
      } else {
        const [deviceId, ...folders] = JSON.parse(value);
        usePlace(deviceId, folders);
      }
      paint();
    }
    function usePlace(deviceId, folders) {
      const { edit } = cu;
      if (deviceId === CLOUD.CLOUD_DEVICE_ID) Object.assign(edit, { provider: "claude", mode: "auto", chat: false });
      else if (deviceId !== edit.deviceId) {
        const computer = (edit.form?.computers || []).find((entry) => entry.deviceId === deviceId);
        const apps = computer?.apps || [];
        const wasCloud = edit.deviceId === CLOUD.CLOUD_DEVICE_ID;
        if (apps.length && !apps.includes(edit.provider)) { edit.provider = apps[0]; edit.mode = Auto.MODES[apps[0]][0].id; }
        else if (wasCloud) { const usual = computer?.taskPermissions?.[edit.provider] || host.usualPermission()[edit.provider]; if (Auto.MODES[edit.provider].some((mode) => mode.id === usual)) edit.mode = usual; }
      }
      Object.assign(edit, { deviceId, folders, error: "" });
    }
    /** Cloud was set up from here: the editor goes on with it chosen. */
    function chooseCloud(repo) {
      if (!cu.edit || !repo) return;
      const own = (cu.edit.form?.boards || []).find((board) => board.boardId === cu.edit.subject.boardId)?.repos || [];
      const name = (value) => String(value).toLowerCase().replace(/^.*github\.com\//, "");
      const best = (host.cloud?.()?.repositories || []).find((entry) => own.some((mine) => name(mine) === entry.toLowerCase())) || repo;
      usePlace(CLOUD.CLOUD_DEVICE_ID, [CLOUD.cloudFolder(best)]);
      paint();
    }
    async function onChange(event) {
      const field = event.target;
      const { edit } = cu;
      if (!edit || !field?.getAttribute) return;
      const time = field.getAttribute("data-cu-time");
      if (time) { event.stopPropagation(); edit.hours = { ...edit.hours, [time]: field.value }; edit.error = ""; return; }
    }
    function onKeydown(event) {
      if (!cu.edit) {
        if (event.key === "Escape" && cu.menu) { event.preventDefault(); event.stopPropagation(); cu.menu = false; host.repaint(); }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation();
        if (cu.edit.saving) return;
        if (cu.edit.whereOpen) { cu.edit.whereOpen = false; paint(); return; }
        if (cu.allow) { cu.allow = false; paint(); } else if (!touched()) close();
        return;
      }
      if (event.key !== "Tab") return;
      const stops = [...host.layer.querySelectorAll("button:not(:disabled), textarea, input, select")];
      if (!stops.length) return;
      const at = stops.indexOf(document.activeElement);
      if (event.shiftKey ? at <= 0 : at < 0 || at === stops.length - 1) { event.preventDefault(); stops[event.shiftKey ? stops.length - 1 : 0].focus(); }
    }
    document.addEventListener("click", onClick, true);
    document.addEventListener("input", onInput, true);
    document.addEventListener("change", onChange, true);
    document.addEventListener("keydown", onKeydown, true);

    return {
      load, refresh, open, close, hydrate, chooseCloud, closeProfile,
      boardSetHtml, privateFor, aboutHtml, aboutBoards, allLineHtml, listPageHtml, profilePageHtml,
      isOpen: () => Boolean(cu.edit),
      followsHtml: (taskId, data, running = false) => View.taskFollowsHtml(taskId, data?.follows, { running, skipped: data?.skipped === true, busy: cu.skipping.has(taskId), error: cu.skipErrors.get(taskId) || "" }),
    };
  }
  root.RelayCustomInstructions = { create };
})(globalThis);
