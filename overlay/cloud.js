(function (root) {
  "use strict";
  // Steps in the pill (docs/AUTO_EXECUTE.md, "Cloud"): Cloud's setup, and the
  // steps an agent shows the person while it helps them. cloud-view.cjs draws;
  // this keeps the state, follows the server and acts on data-cl-*. The token
  // goes from the paste straight to Relay: it is never drawn, kept or logged.
  const View = root.RelayCloudView;
  const W = root.RelayCloudWords;
  const POLL_MS = 3000;
  const NEW_STEPS_MS = 10 * 60_000;
  const repoName = (value) => { const name = String(value || "").replace(/^.*github\.com[/:]/i, "").replace(/\.git$/i, ""); return /^[\w.-]+\/[\w.-]+$/.test(name) ? name : ""; };

  /**
   * `host`: { on(), call(method, ...args), openUrl(url), layer, fold, changed(shown),
   * noteChanged(), present(), form(), usedRepos(), used(), whose(repo), repaint() }.
   */
  function create(host) {
    const st = { cloud: null, running: false, steps: null, showing: "", start: false, picks: null, bad: "", badLength: 0, error: "", busy: false, readyNew: false, opened: "", quietSince: 0, html: "", note: "", asked: 0, off: new Set() };
    let timer = null, wait = null;

    async function refresh() {
      const asked = ++st.asked;
      const [cloud, steps] = await Promise.all([host.on() ? host.call("cloud") : null, host.call("guidedSteps")]);
      if (asked !== st.asked) return; // something newer was asked, or the person acted
      if (cloud?.ok && cloud.result) takeCloud(cloud); else if (!host.on()) st.cloud = null;
      if (steps?.ok) takeSteps(steps.result?.guidedSteps || null);
      paint();
    }
    function takeCloud(answer) {
      const was = st.cloud, now = answer.result;
      st.running = answer.running === true;
      if (was?.state === "testing" && now.state === "ready" && now.test?.reason !== "update") st.readyNew = true;
      if (now.state !== "ready") st.readyNew = false;
      if (was?.step !== now.step) st.bad = "";
      const creating = now.state === "setup" && now.step === "creating";
      if (!creating || st.running) st.quietSince = 0; else st.quietSince ||= Date.now();
      const changed = JSON.stringify(was) !== JSON.stringify(now);
      st.cloud = now;
      if (changed) host.repaint();
    }
    function takeSteps(now) {
      const open = now?.state === "open" && !st.off.has(now.id) ? now : null;
      const fresh = open && open.id !== st.steps?.id;
      st.steps = open;
      if (!open && st.showing === "steps") { st.showing = ""; return; }
      // Never over the person's own setup, and never old steps on their own.
      if (fresh && st.showing !== "cloud" && Date.now() - Date.parse(open.updatedAt) < NEW_STEPS_MS) { st.showing = "steps"; host.present(); }
    }

    const stalled = () => Boolean(st.quietSince) && Date.now() - st.quietSince > 8000;
    function ctx() {
      return { cloud: st.cloud, start: st.start, steps: st.steps, repos: st.picks || [], bad: st.bad, error: st.error, busy: st.busy, used: host.used(), stalled: stalled(), opened: st.opened === `${st.steps?.id}:${st.steps?.step}` };
    }
    function paint() {
      const { layer, fold } = host;
      const html = st.showing === "steps" && st.steps ? View.stepsHtml(ctx()) : st.showing === "cloud" ? View.cloudHtml(ctx()) : "";
      if (html !== st.html) {
        const heading = layer.querySelector(".cl-title")?.textContent || "";
        const act = layer.contains(document.activeElement) ? document.activeElement.getAttribute("data-cl-act") || document.activeElement.getAttribute("data-cl-repo") : null;
        const scroll = layer.querySelector(".cl-body")?.scrollTop || 0;
        const was = Boolean(st.html);
        st.html = html;
        layer.innerHTML = html;
        layer.hidden = !html;
        layer.parentElement?.classList.toggle("cl-layer-open", Boolean(html));
        const field = layer.querySelector("[data-cl-token]");
        if (field && st.bad) field.value = "•".repeat(Math.min(24, st.badLength)); // what was pasted is not kept
        if (html) {
          const same = heading === layer.querySelector(".cl-title")?.textContent;
          if (same) layer.querySelector(".cl-body").scrollTop = scroll;
          const again = same && act && [...layer.querySelectorAll("[data-cl-act],[data-cl-repo]")].find((item) => (item.getAttribute("data-cl-act") || item.getAttribute("data-cl-repo")) === act && !item.disabled);
          (again || field || layer.querySelector(".cl-title"))?.focus({ preventScroll: true });
        }
        if (was !== Boolean(html)) host.changed(Boolean(html));
      }
      const note = View.foldNote({ cloud: host.on() ? st.cloud : null, steps: st.steps, seenReady: !st.readyNew });
      const said = JSON.stringify(note);
      if (said !== st.note) {
        st.note = said;
        fold.innerHTML = note ? View.foldHtml(note) : "";
        fold.dataset.tone = note?.tone || "";
        host.noteChanged(Boolean(note), note?.tone || "");
      }
      schedule();
    }
    function schedule() {
      clearTimeout(timer);
      const moving = host.on() && (st.cloud?.state === "testing" || (st.cloud?.state === "setup" && st.cloud.step === "creating"));
      if (moving) timer = setTimeout(refresh, POLL_MS);
    }

    async function send(method, ...args) {
      if (st.busy) return false;
      st.asked += 1; st.busy = true; st.error = ""; paint();
      const answer = await host.call(method, ...args);
      st.busy = false; st.asked += 1;
      if (answer?.ok && answer.result?.state) takeCloud(answer);
      else if (!answer?.ok) st.error = answer?.error || "That didn’t reach Relay. Try again.";
      if (!answer?.ok && answer?.code === "cloud_changed") { st.error = ""; void refresh(); }
      host.repaint(); paint();
      return answer?.ok === true;
    }
    function show(what) {
      st.showing = what; st.error = ""; st.start = false;
      host.present(); paint();
    }
    async function start() {
      st.start = true; st.showing = "cloud"; st.error = ""; st.picks = st.picks || [];
      host.present(); paint();
      const [form, used] = [await host.form(), host.usedRepos().map(repoName)];
      const chosen = new Set((st.cloud?.repositories?.length ? st.cloud.repositories : used).map((repo) => repo.toLowerCase()));
      const found = new Map();
      const named = [...(st.cloud?.repositories || []), ...used, ...(form?.computers || []).flatMap((computer) => (computer.folders || []).map((folder) => repoName(folder.repo))), ...(form?.boards || []).flatMap((board) => (board.repos || []).map(repoName))];
      for (const name of named) if (name && !found.has(name.toLowerCase())) found.set(name.toLowerCase(), { name, on: chosen.has(name.toLowerCase()) });
      if (!st.start) return;
      st.picks = [...found.values()].sort((a, b) => Number(b.on) - Number(a.on));
      paint();
    }
    function close() { st.showing = ""; st.start = false; st.error = ""; st.readyNew = false; paint(); }
    function openTask() { if (st.cloud?.taskUrl) host.openUrl(st.cloud.taskUrl); }

    async function paste(text) {
      const token = String(text || "").trim();
      if (!token || st.busy) return;
      if (!W.looksLikeCloudToken(token)) {
        st.badLength = Math.max(3, token.length);
        st.bad = "That didn’t paste properly. Copy the token in Claude again, then paste it here."; st.html = ""; paint();
        return;
      }
      st.bad = "";
      await send("cloudToken", token);
    }
    async function moveHand(by) {
      const at = W.CLOUD_HAND_STEPS.indexOf(st.cloud.step);
      const next = W.CLOUD_HAND_STEPS[at + by];
      if (!next) return;
      const moved = await send("cloudReport", { step: next });
      if (moved && by > 0 && next === "edit") openTask(); // step 2 says it is open
    }
    async function moveSteps(patch) {
      const { steps } = st;
      if (st.busy) return;
      st.asked += 1; st.busy = true; st.error = "";
      const answer = await host.call("guidedStepsMove", steps.id, patch);
      st.busy = false;
      if (!answer?.ok) st.error = answer?.error || "That didn’t reach Relay. Try again.";
      else {
        if (patch.state) st.off.add(steps.id);
        takeSteps(answer.result?.guidedSteps || null);
      }
      paint();
    }
    async function act(name) {
      if (st.showing === "steps" && st.steps && ["next", "back", "stop", "page"].includes(name)) {
        const { step, steps } = st.steps;
        if (name === "page") { st.opened = `${st.steps.id}:${step}`; host.openUrl(steps[step - 1].url); paint(); return; }
        await moveSteps(name === "stop" ? { state: "stopped" } : name === "back" ? { step: step - 1 } : step === steps.length ? { state: "done" } : { step: step + 1 });
        return;
      }
      switch (name) {
        case "start": await start(); break;
        case "show": show("cloud"); break;
        case "close": close(); break;
        case "setup": {
          const repositories = (st.picks || []).filter((repo) => repo.on).map((repo) => repo.name);
          if (repositories.length && await send("cloudSetup", repositories)) { st.start = false; paint(); }
          break;
        }
        case "again": await send("cloudSetup", st.cloud.repositories); break;
        case "cancel": if (await send("cloudCancel")) close(); break;
        case "allow": host.openUrl(W.CLOUD_ALLOW_URL); break;
        case "task": openTask(); break;
        case "session": if (st.cloud?.test?.sessionUrl) host.openUrl(st.cloud.test.sessionUrl); break;
        case "next": await moveHand(1); break;
        case "back": await moveHand(-1); break;
        case "test": if (await send("cloudTest")) show("cloud"); break;
        case "replace": if (await send("cloudReplaceToken")) { show("cloud"); openTask(); } break;
        case "off": await send("cloudOff"); break;
        case "whose": { const repo = st.cloud?.repositories?.[0] || ""; close(); host.whose(repo); break; }
        case "page-back": host.pageBack(); break;
      }
    }

    document.addEventListener("click", (event) => {
      const target = event.target?.closest?.("[data-cl-act],[data-cl-open]");
      if (!target) return;
      event.preventDefault(); event.stopPropagation();
      if (target.disabled) return;
      if (target.hasAttribute("data-cl-open")) show(target.getAttribute("data-cl-open"));
      else void act(target.getAttribute("data-cl-act"));
    }, true);
    // The folded pill is dragged and tapped by its whole face: its button is not part of that.
    for (const kind of ["mousedown", "mouseup", "pointerdown"]) host.fold.addEventListener(kind, (event) => { if (event.target.closest("button")) event.stopPropagation(); });
    document.addEventListener("change", (event) => {
      const repo = event.target?.getAttribute?.("data-cl-repo");
      if (!repo) return;
      event.stopPropagation();
      const pick = (st.picks || []).find((entry) => entry.name === repo);
      if (pick) pick.on = event.target.checked;
      paint();
    }, true);
    document.addEventListener("paste", (event) => {
      if (!event.target?.hasAttribute?.("data-cl-token")) return;
      event.preventDefault(); event.stopPropagation();
      void paste(event.clipboardData?.getData("text"));
    }, true);
    document.addEventListener("input", (event) => {
      if (!event.target?.hasAttribute?.("data-cl-token")) return;
      event.stopPropagation();
      if (W.looksLikeCloudToken(event.target.value)) { const token = event.target.value; event.target.value = ""; void paste(token); }
    }, true);
    document.addEventListener("keydown", (event) => {
      if (!st.showing || !event.target?.hasAttribute?.("data-cl-token") || event.key !== "Enter") return;
      event.preventDefault();
      if (!/^•*$/.test(event.target.value)) void paste(event.target.value);
    }, true);

    return {
      refresh() { clearTimeout(wait); wait = setTimeout(refresh, 150); },
      refreshNow: refresh, start, show, act,
      cloud: () => (host.on() ? st.cloud : null),
      ready: () => ["ready", "testing", "needs_you"].includes(st.cloud?.state),
      state: () => ({ busy: st.busy, error: st.showing ? "" : st.error }),
      shown: () => Boolean(st.showing),
      noted: () => st.note !== "" && st.note !== "null",
    };
  }
  root.RelayCloud = { create, repoName };
})(globalThis);
