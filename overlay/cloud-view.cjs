(function (root, factory) {
  const node = typeof module === "object" && module.exports;
  const base = node ? require("./auto-execute-view.cjs") : root.RelayAutoExecuteView;
  const words = node ? require("./cloud-words.cjs") : root.RelayCloudWords;
  const api = factory(base, words);
  if (node) module.exports = api;
  root.RelayCloudView = api;
})(globalThis, function (base, W) {
  "use strict";
  // Steps in the pill: Cloud's setup, and the ones an agent shows the person
  // (docs/AUTO_EXECUTE.md, "Cloud"). The approved canvas "Relay Cloud: setup and
  // Auto-execute" (2026-12-26) is the spec; its frame numbers are below.
  // Pure: cloud.js keeps the state and acts on the data-cl-* attributes.
  const { esc } = base;
  const list = (value) => (Array.isArray(value) ? value : []);
  const svg = (body, size = 13, width = 1.5) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const I = {
    cloud: '<path d="M4.6 12.5h6.9a2.7 2.7 0 00.4-5.4 4 4 0 00-7.7-.6 3 3 0 00.4 6z"/>', bolt: '<path d="M9 1.8L3.6 9h4l-1 5.2L12.4 7h-4z"/>',
    check: '<path d="M3.2 8.4l3 3 6.6-6.8"/>', cross: '<path d="M4 4l8 8M12 4l-8 8"/>', warn: '<path d="M8 2.2L14.3 13H1.7z"/><path d="M8 6.4v3.2M8 11.4v.1"/>',
    out: '<path d="M6 3.5h6.5V10M12.5 3.5l-8 8"/>', down: '<path d="M4.5 6.5L8 10l3.5-3.5"/>',
    lock: '<rect x="3.2" y="7" width="9.6" height="6.4" rx="1.4"/><path d="M5.4 7V5.2a2.6 2.6 0 015.2 0V7"/>',
    copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.4"/><path d="M10.5 5.5V3.9c0-.8-.6-1.4-1.4-1.4H3.9c-.8 0-1.4.6-1.4 1.4v5.2c0 .8.6 1.4 1.4 1.4h1.6"/>',
    person: '<path d="M8 8a2.6 2.6 0 100-5.2A2.6 2.6 0 008 8zM3 13.6c.5-2.4 2.5-3.6 5-3.6s4.5 1.2 5 3.6"/>',
    pencil: '<path d="M3 13l.6-2.8 7-7 2.2 2.2-7 7z"/>',
  };
  // `screen` names a screen whose heading changes while it stays the same one, so it keeps focus and scroll.
  const title = (text, screen = "") => `<h1 class="cl-title" id="clTitle" tabindex="-1"${screen ? ` data-cl-screen="${screen}"` : ""}>${esc(text)}</h1>`;
  const say = (text) => `<p class="cl-say">${esc(text)}</p>`;
  const btn = (kind, label, act, { icon = "", disabled = false } = {}) => `<button type="button" class="cl-btn ${kind}" data-cl-act="${act}"${disabled ? " disabled" : ""}>${esc(label)}${icon ? svg(I[icon], 12) : ""}</button>`;
  const link = (label, act) => `<button type="button" class="cl-link" data-cl-act="${act}">${esc(label)}</button>`;
  const middle = (...links) => `<div class="cl-links">${links.join("")}</div>`;
  const two = (a, b) => `<div class="cl-two">${a}${b}</div>`;
  const page = (inner, foot, error = "") => `<div class="cl-page"><div class="cl-body">${inner}</div><div class="cl-foot">${error ? `<p class="cl-error" role="alert">${esc(error)}</p>` : ""}${foot}</div></div>`;
  const row = (mark, text) => `<div class="cl-row ${mark}"><span class="cl-mark">${mark === "ok" ? svg(I.check, 13, 1.8) : mark === "bad" ? svg(I.cross, 13, 1.7) : "<i></i>"}</span><span>${esc(text)}</span></div>`;
  const rows = (inner) => `<div class="cl-list">${inner}</div>`;
  const note = (icon, html) => `<div class="cl-note"><span>${svg(I[icon])}</span><span>${html}</span></div>`;
  const bar = (name, step, count) => `<div class="cl-steps"><div role="img" aria-label="Step ${step} of ${count}">${Array.from({ length: count }, (_, i) => `<i class="${i + 1 < step ? "done" : i + 1 === step ? "on" : ""}"></i>`).join("")}</div><span>${esc(`${name} · Step ${step} of ${count}`)}</span></div>`;
  // Pieces of Claude's own page: dark in both themes, what to press ringed.
  const tray = (label, inner) => `<div class="cl-tray" role="img" aria-label="${esc(label)}">${inner}</div>`;
  const always = (name) => `<div class="cl-always"><span>${name}</span><b class="cl-ring">${svg(I.check, 12)}Always allow${svg(I.down, 11)}</b></div>`;
  const allowTray = (label = "Set both groups to Always allow") => tray(label, always("Read-only tools") + always("Write/delete tools"));
  const warning = (html) => `<div class="cl-warn"><span>${svg(I.warn)}</span><span>${html}</span></div>`;

  // --- 1a, 1b: what it does, and Claude Code's part ------------------------------------
  function startHtml({ repos, cloud, error, busy }) {
    const known = cloud && cloud.state !== "off";
    const picked = list(repos).filter((repo) => repo.on).length;
    const every = picked === list(repos).length;
    // Part of the list ticked is drawn as a dash: cloud.js sets it, HTML can't.
    const all = list(repos).length > 1 ? `<label class="cl-all"><input type="checkbox" data-cl-all="all"${every ? " checked" : picked ? " data-cl-some" : ""}><span>Select all</span></label>` : "";
    const pick = `<div class="cl-repos">${known ? "" : "<h2>Which repositories can it change?</h2>"}${all}${list(repos).map((repo) => `<label><input type="checkbox" data-cl-repo="${esc(repo.name)}"${repo.on ? " checked" : ""}><span>${esc(repo.name)}</span></label>`).join("") || `<p class="cl-say">Relay finds them in the folders and boards you use. Open a folder that is on GitHub in Claude Code first.</p>`}</div>`;
    const none = !picked;
    if (known) return page(title("Which repositories can it change?") + pick, btn("blue", "Save", "setup", { disabled: busy || none }) + middle(link("Not now", "close")), error);
    return page(`${title("Run Tasks while your computer is off")}<div class="cl-facts">${note("cloud", "Claude runs them in your own Claude account, on your plan’s usage.")}${note("bolt", `Your Claude Code adds a scheduled task there, called <strong>${W.CLOUD_TASK_NAME}</strong>. It has no schedule: only a Task starts it.`)}${note("lock", `Relay keeps a token that can only start ${W.CLOUD_TASK_NAME}.`)}</div>${pick}`,
      btn("blue", "Set up Cloud", "setup", { disabled: busy || none }) + middle(link("Not now", "close")), error);
  }
  /** What Claude can't reach, each with the page that gives it access. */
  const blockedRows = (leftOut) => leftOut.map(({ repo }, i) => `<div class="cl-blocked"><span>${esc(repo)}</span>${link("Give access", `access-${i}`)}</div>`).join("");
  const leftOutHtml = (leftOut) => (leftOut?.length ? warning(`<strong>Set up without ${leftOut.length === 1 ? "this repository" : `these ${leftOut.length} repositories`}.</strong> Claude can’t reach ${leftOut.length === 1 ? "it" : "them"} on GitHub.${blockedRows(leftOut)}Once Claude has access, add ${leftOut.length === 1 ? "it" : "them"} in Settings, under Cloud.`) : "");
  function creatingHtml({ cloud, error, stalled, leftOut = [] }) {
    const { checks } = cloud;
    const failed = W.CLOUD_CHECKS.find((check) => checks[check]?.state === "failed");
    const at = W.CLOUD_CHECKS.find((check) => checks[check]?.state !== "done");
    const why = failed ? checks[failed].note || "Claude Code couldn’t do this part." : stalled ? "Nothing has come back from Claude Code for a while. It may have been closed." : "";
    const count = cloud.repositories.length, hasTask = Boolean(cloud.taskUrl);
    const reached = cloud.repositories.filter((repo) => !leftOut.some((entry) => entry.repo === repo)).length;
    const drawn = W.CLOUD_CHECKS.map((check) => {
      const done = checks[check]?.state === "done", live = check === at && !failed;
      const words = check === "github" && check === failed ? `Claude can’t reach ${count === 1 ? "the repository" : `${leftOut.length ? `${leftOut.length} of ${count}` : "all"} repositories`}`
        : W.cloudCheckWords(check, done ? "done" : live && !why ? "doing" : "todo", count, { hasTask, reached });
      return row(done ? "ok" : check === failed ? "bad" : live ? "live" : "wait", words);
    }).join("");
    if (failed === "github" && leftOut.length) {
      const rest = cloud.repositories.length - leftOut.length;
      return page(title(rest ? "Some repositories are out of reach" : `Claude can’t reach your ${count === 1 ? "repository" : "repositories"}`) + rows(drawn) + `<div class="cl-list">${blockedRows(leftOut)}</div>` + say(`${leftOut.length === 1 ? "It" : "They"} may be private to someone else, renamed or deleted, or Claude’s GitHub app isn’t installed there.`),
        (rest ? btn("blue", `Go on with the other ${rest === 1 ? "one" : rest}`, "without") + btn("line", "Try again", "again") : btn("blue", "Try again", "again")) + middle(link("Cancel setup", "cancel")), error);
    }
    const now = at || "create"; // all done, and the next screen not here yet
    return page(title(why ? "Claude Code couldn’t finish" : W.cloudCheckTitle(now, count, hasTask), why ? "" : "creating") + (why ? "" : say(`${now === "create" ? "Almost done." : "Claude Code does this part."} ${cloud.tokenAddedAt ? "A small test follows." : "Five short steps in your browser come next."}`)) + rows(drawn) + (why ? `<p class="cl-error" role="alert">${esc(why)}</p>` : ""),
      (why ? btn("blue", "Try again", "again") : '<p class="cl-hint">This moves on by itself when it’s done.</p>') + btn("line", "Cancel setup", "cancel"), error);
  }

  // --- 1c–1h: the five steps by hand ------------------------------------------------------
  const HAND = {
    tools: (leftOut) => [title("Let Claude use Relay without asking") + leftOutHtml(leftOut) + say("In the cloud nobody is there to press Allow, so a Task would stop. Set both of these:")
      + allowTray("On Relay’s Permissions page in Claude, set Read-only tools and Write/delete tools to Always allow") + say("In Claude, open Relay, then Permissions."),
      btn("blue", "Open it in Claude", "allow", { icon: "out" }) + btn("line", "Both are set", "next")],
    edit: () => [title("Open the menu and choose Edit") + say("Relay Tasks is open in your browser. The menu is beside its name.")
      + tray("The menu beside Relay Tasks, with Edit highlighted", `<div class="cl-top"><span><strong>Relay Tasks</strong><b class="cl-dots cl-ring">⋯</b></span><s>Run now</s></div><div class="cl-menu edit"><b class="cl-ring">${svg(I.pencil, 12)}Edit</b><i style="width:70px"></i></div>`)
      + warning("<strong>Don’t press Run now.</strong> It starts a run with no Task."), null],
    api: () => [title("Beside Trigger, press + and choose API")
      + tray("The Trigger row, with the plus button and API highlighted", `<div class="cl-top"><strong>Trigger</strong><b class="cl-plus cl-ring">+</b></div><div class="cl-menu api"><i style="width:84px"></i><b class="cl-ring">API</b></div>`)
      + say("This lets Relay start it when a Task arrives."), null],
    token: () => [title("Press Generate token, then copy it")
      + tray("The Generate token button, then the copy button beside the new token", `<strong>Token</strong><b class="cl-generate cl-ring">Generate token</b><hr><strong>Token generated</strong><div class="cl-made"><span>••••••••••••••</span><b class="cl-ring">${svg(I.copy, 14)}</b></div>`)
      + say("Claude shows it once. You don’t need to press Save changes."), null],
  };
  function handHtml({ cloud, bad, error, busy, leftOut }) {
    const step = cloud.step, at = W.CLOUD_HAND_STEPS.indexOf(step) + 1;
    const head = bar("Cloud setup", at, W.CLOUD_HAND_STEPS.length);
    if (step === "paste") {
      const field = `<div class="cl-field"><label for="clToken">Token from Claude</label><input id="clToken" type="password" autocomplete="off" spellcheck="false" placeholder="Paste it here" data-cl-token="1"${bad ? ' aria-invalid="true" aria-describedby="clBad"' : ""}${busy ? " disabled" : ""}>${bad ? `<span class="cl-error" role="alert" id="clBad">${esc(bad)}</span>` : ""}</div>`;
      return page(head + title("Paste the token") + say("A small test starts as soon as you paste.") + field + `<div class="cl-soft">${note("lock", "Paste it only here, never in a chat. Relay encrypts it and never shows it to an agent.")}</div>`,
        bad ? btn("line", "Back to the copy step", "back") + middle(link("Token gone? Generate a new one", "back")) : btn("line", "Back", "back"), error);
    }
    const [inner, foot] = HAND[step](leftOut);
    return page(head + inner, foot || two(btn("line", "Back", "back"), btn("blue", step === "token" ? "I’ve copied it" : "Next", "next")) + middle(link("Open the page again", "task")), error);
  }

  // --- 1i–1k: the test --------------------------------------------------------------------
  function testRows(test) {
    if (!test) return "";
    const failed = test.state === "failed";
    const steps = [["accepted", "Claude accepted the token"], ["session", "A cloud session started"], ["opened", "It opened the Task"], ["finished", "The result comes back"]];
    const missed = steps.findIndex(([key]) => !test[key]);
    if (failed) return steps.slice(0, missed + 1).map(([key, text], i) => (i < missed ? row("ok", text) : row("bad", { accepted: "Claude didn’t start it", session: "No cloud session started", opened: "It didn’t open the Task in 3 minutes", finished: "The result didn’t come back" }[key]))).join("");
    return steps.map(([, text], i) => row(i < missed ? "ok" : i === missed ? "live" : "wait", i === 2 && i >= missed ? "Waiting for it to open the Task" : text)).join("");
  }
  const testingHtml = ({ cloud, error }) => page(title("Testing it with a small Task") + say("It counts the files in one repository and changes nothing. This usually takes about a minute.") + rows(testRows(cloud.test)),
    cloud.test?.sessionUrl ? btn("line", "See it in Claude", "session", { icon: "out" }) : "", error);
  const OWN = "Tasks you send yourself";
  const ownLimit = (own) => `${own.perDay ? `, up to ${own.perDay} a day` : ""}`;
  const riskWait = (risk) => (risk === "any" ? "" : risk === "low" ? " Riskier ones wait for you." : " High-risk ones wait for you.");
  const ownSwitch = (on, disabled) => `<button type="button" role="switch" class="ae-switch cl-switch" aria-checked="${on ? "true" : "false"}" aria-label="${OWN}" data-cl-act="own"${disabled ? " disabled" : ""}><span class="ae-switch-knob"></span></button>`;
  /** A long list never pushes the switch that is now on out of sight: Cloud's page names them all. */
  const reached = (repos) => rows((repos.length > 4 ? repos.slice(0, 3) : repos).map((repo) => row("ok", repo)).join("") + (repos.length > 4 ? row("ok", `${repos.length - 3} more`) : ""));
  /** `own`: absent where this Relay's server has no such switch yet. */
  function readyHtml({ cloud, own, used, error, busy, leftOut }) {
    const { seconds } = cloud.test || {};
    if (own) return page(`<span class="cl-done">${svg(I.check, 18, 1.8)}</span>${title("Cloud is ready")}${say(seconds ? `The test Task finished in ${seconds} ${seconds === 1 ? "second" : "seconds"}, with nothing to approve.` : "The test Task finished, with nothing to approve.")}${reached(cloud.repositories)}`
      + `<div class="cl-choice"><span class="cl-copy"><strong>${OWN}</strong><span>${own.on ? `These start here by themselves${ownLimit(own)}. That includes Tasks your own AIs and apps send as you.${riskWait(own.risk)}` : "These wait for you to start them. That includes Tasks your own AIs and apps send as you."}</span></span>${ownSwitch(own.on, busy)}</div>`
      + `<div class="cl-soft">${note("person", "Tasks from other people still need your yes, one person at a time.")}</div>${leftOutHtml(leftOut)}`,
      btn("blue", "Done", "close") + btn("line", "Choose other people’s Tasks", "whose"), error);
    return page(`<span class="cl-done">${svg(I.check, 18, 1.8)}</span>${title("Cloud is ready")}${say(seconds ? `The test Task finished in ${seconds} ${seconds === 1 ? "second" : "seconds"}, with nothing to approve.` : "The test Task finished, with nothing to approve.")}${reached(cloud.repositories)}${leftOutHtml(leftOut)}${used ? "" : say("No Task starts by itself yet. Choose whose Tasks may run in the cloud.")}`,
      used ? btn("blue", "Done", "close") : btn("blue", "Choose whose Tasks", "whose") + btn("line", "Done", "close"), error);
  }
  function needsHtml({ cloud, error, busy }) {
    const again = (label = "Test again") => btn("blue", label, "test", { disabled: busy });
    const see = cloud.test?.sessionUrl ? btn("line", "See it in Claude", "session", { icon: "out" }) : "";
    if (cloud.problem === "approval") return page(title("Claude is still asking about Relay") + say("The session started but didn’t open the Task. The usual cause is one of these still set to Needs approval.") + rows(testRows(cloud.test)) + allowTray(),
      btn("line", "Open it in Claude", "allow", { icon: "out" }) + again("Both are set. Test again"), error);
    if (cloud.problem === "token") return page(title("Claude didn’t accept the token") + say(`It was changed or removed in Claude, or it belongs to another scheduled task. Make a new one for ${W.CLOUD_TASK_NAME}.`) + rows(testRows(cloud.test)), btn("blue", "Generate a new one", "replace", { disabled: busy }) + again().replace("blue", "line"), error);
    if (cloud.problem === "limit") return page(title("Your Claude plan is at its limit") + say("Claude won’t start another cloud session now. Test again once your limit resets.") + rows(testRows(cloud.test)), again(), error);
    return page(title("The test didn’t finish") + say("Open it in Claude to see what happened, then test again.") + rows(testRows(cloud.test)), see + again(), error);
  }
  function cloudHtml(ctx) {
    const { cloud } = ctx;
    if (ctx.start || !cloud || cloud.state === "off") return startHtml(ctx);
    if (cloud.state === "setup") return cloud.step === "creating" ? creatingHtml(ctx) : handHtml(ctx);
    return cloud.state === "testing" ? testingHtml(ctx) : cloud.state === "ready" ? readyHtml(ctx) : needsHtml(ctx);
  }

  // --- What Relay asks when a Task can't start -------------------------------------------
  // The approved canvas "Relay Tasks that start by themselves" (2026-12-30), rows 3 and 4.
  const taskBox = (task, sub) => `<div class="cl-list"><span class="cl-copy"><strong>${esc(task.title)}</strong>${sub ? `<span>${esc(sub)}</span>` : ""}</span></div>`;
  const hint = (text) => `<p class="cl-hint">${esc(text)}</p>`;
  const firstOf = (name) => String(name || "").trim().split(/\s+/)[0] || "They";
  function appAskHtml({ ask, busy, error }) {
    const { name, task, reason } = ask;
    const face = `<span class="cl-face">${svg(I.cloud, 19)}</span>`;
    const once = hint("Relay asks once for each app.");
    if (reason === "not_set_up") return page(face + title(`${name} has work for the cloud`) + say("It sent you a Task that can run with your computer off. Cloud isn’t set up yet, so the Task is waiting.") + taskBox(task, task.repository)
      + `<div class="cl-facts">${note("cloud", "Tasks run in your own Claude account, on your plan’s usage.")}${note("bolt", "Once Cloud is set up, Tasks you send yourself start by themselves, up to 20 a day. High-risk ones wait for you.")}</div>`,
      btn("blue", "Set up Cloud", "ask-setup", { disabled: busy }) + middle(link("Not now", "ask-later")) + once, error);
    const off = reason === "off";
    return page(face + title(`${name}’s Task is waiting`) + say(`${off ? "You turned off starting your own Tasks by themselves. Turn it on again" : "Tasks you send yourself don’t start by themselves yet. Turn it on"} and this one starts now.`) + taskBox(task, task.repository)
      + `<div class="cl-facts">${note("bolt", `It covers every Task you send yourself, not only ${esc(name)}’s, up to 20 a day. High-risk ones wait for you.`)}</div>`,
      btn("blue", off ? "Turn it back on" : "Turn it on", "ask-yes", { disabled: busy }) + btn("line", "Keep it off", "ask-no", { disabled: busy }) + once, error);
  }
  const RISK_SAYS = { low: "Risk check: looks safe", medium: "Risk check: medium risk", high: "Risk check: high risk" };
  const limitSays = (ask) => `${ask.risk === "low" ? "Low risk only" : "Low and medium risk"}, up to ${ask.perDay} a day`;
  function personAskHtml({ ask, busy, error, faceHtml }) {
    const { task, where } = ask, first = firstOf(ask.name);
    const line = (name, text, label) => `<div class="cl-line"><span>${name}</span><span>${esc(text)}</span>${link(label, "ask-change")}</div>`;
    const starts = task.risk === "low" ? "If you say yes, this Task starts too. Riskier ones always wait for you."
      : task.risk ? "This Task waits for you either way: it’s above the limit."
      : "If you say yes, this Task starts too once its risk is checked. Riskier ones always wait for you.";
    return page(faceHtml + title(`${first} sent you a ${ask.first ? "first " : ""}Task`) + taskBox(task, RISK_SAYS[task.risk] || "Risk check: not finished yet")
      + `<h2>${esc(`Should ${first}’s Tasks start by themselves?`)}</h2><div class="cl-facts">${line("Where", where ? `${where.name}, in ${where.folder}` : "Not chosen yet", where ? "Change" : "Choose")}${line("Limit", limitSays(ask), "Change")}</div>`
      + `<div class="cl-soft">${note("bolt", starts)}</div>`,
      `<div class="cl-even">${btn("line", "No, I’ll start them", "ask-no", { disabled: busy })}${btn("line", "Yes, start them", where ? "ask-yes" : "ask-change", { disabled: busy })}</div>` + middle(link("Read the Task first", "ask-read")) + hint("Relay asks once for each person."), error);
  }
  function askedHtml({ asked: ask, error }) {
    const first = firstOf(ask.name);
    const now = ask.task.risk === "low" ? row("live", "This Task is starting now") : row("wait", ask.task.risk ? "This Task waits for you to start it" : "This Task starts once its risk is checked");
    return page(`<span class="cl-done">${svg(I.check, 18, 1.8)}</span>${title(`${first}’s Tasks now start by themselves`)}${rows(row("ok", limitSays(ask)) + row("ok", `${ask.where.deviceId === W.CLOUD_DEVICE_ID ? "In Cloud" : `On ${ask.where.name}`}, in ${ask.where.folder}`) + now)}${say(`${first} sees that the Task started, and never sees your settings.`)}`,
      btn("blue", "Done", "close") + middle(link("Change or turn off", "asked-change")), error);
  }
  const askHtml = (ctx) => (ctx.ask.kind === "app" ? appAskHtml(ctx) : personAskHtml(ctx));

  // --- 1m: steps an agent wrote -------------------------------------------------------------
  function stepsHtml({ steps: guide, opened, error }) {
    const step = guide.steps[guide.step - 1], last = guide.step === guide.steps.length;
    return page(bar(guide.title, guide.step, guide.steps.length) + title(step.title) + (step.text ? say(step.text) : "") + (step.warning ? warning(esc(step.warning)) : "")
      + `<div class="cl-soft">${note("lock", esc(`These steps were written by your ${guide.madeBy || "agent"}. They can never ask you to paste a password or a token into Relay.`))}</div>`,
      (guide.step > 1 ? two(btn("line", "Back", "back"), btn("blue", last ? "Done" : "Next", "next")) : btn("blue", last ? "Done" : "Next", "next"))
      + middle(step.url ? link(opened ? "Open the page again" : "Open the page", "page") : "", link("Stop", "stop")), error);
  }

  /** 1l: what the folded pill says, or null. */
  function foldNote({ cloud, steps, seenReady }) {
    if (steps) return { tone: "blue", name: `Step ${steps.step} of ${steps.steps.length}`, text: steps.steps[steps.step - 1].title, act: "Show", of: "steps" };
    if (!cloud) return null;
    const at = W.CLOUD_HAND_STEPS.indexOf(cloud.step) + 1;
    if (cloud.state === "setup" && at) return { tone: "blue", name: `Step ${at} of ${W.CLOUD_HAND_STEPS.length}`, text: W.CLOUD_STEP_SHORT[cloud.step], act: "Show", of: "cloud" };
    if (cloud.state === "setup") return W.CLOUD_CHECKS.some((check) => cloud.checks[check]?.state === "failed") ? { tone: "amber", name: "Cloud needs you", text: "", act: "Fix", of: "cloud" } : { tone: "blue", name: "Setting up Cloud", text: "", of: "cloud" };
    if (cloud.state === "testing" && cloud.test?.reason !== "update") return { tone: "blue", name: "Testing Cloud", text: "about a minute", of: "cloud" };
    if (cloud.state === "ready" && !seenReady) return { tone: "green", name: "Cloud is ready", text: "", act: "Open", of: "cloud" };
    if (cloud.state === "needs_you") return { tone: "amber", name: "Cloud needs you", text: cloud.waiting ? `${cloud.waiting} ${cloud.waiting === 1 ? "Task" : "Tasks"} waiting` : "", act: "Fix", of: "cloud" };
    return null;
  }
  const foldHtml = (it) => `<span class="cl-fold-words"><strong>${esc(it.name)}</strong>${it.text ? ` <span>${esc(it.text)}</span>` : ""}</span>${it.act ? `<button type="button" data-cl-open="${it.of}">${it.act}</button>` : ""}`;

  // --- 2f: Cloud's own page --------------------------------------------------------------------
  const STATE = { ready: ["green", "Working"], testing: ["blue", "Testing"], setup: ["blue", "Being set up"], needs_you: ["amber", "Stopped"], off: ["", "Off"] };
  const whenWords = (at, now) => { const date = new Date(at); return base.sameDay(date, now) ? `today at ${base.clockAmPm(at)}` : `${base.dayMonth(at)} at ${base.clockAmPm(at)}`; };
  function stateSub(cloud, now) {
    const { test } = cloud;
    if (cloud.state === "needs_you") return `${{ approval: "Claude is asking about Relay’s tools again", token: "Claude no longer takes its token", limit: "Your Claude plan is at its limit" }[cloud.problem] || "The last test didn’t finish"}${cloud.waiting ? `. ${cloud.waiting} ${cloud.waiting === 1 ? "Task waits" : "Tasks wait"}` : ""}`;
    if (cloud.state === "testing") return "A small Task that changes nothing";
    if (cloud.state === "setup") return "Pick up where you left off";
    return test?.finishedAt ? `Tested ${whenWords(test.finishedAt, now)}${test.reason === "update" ? ", after a Relay update" : ""}` : "";
  }
  /** `ctx`: { whose, error, busy, now, confirm }. */
  function pageHtml(cloud, ctx = {}) {
    const now = ctx.now || new Date();
    const small = (label, act, icon = "") => `<button type="button" class="ae-btn line" data-cl-act="${act}"${ctx.busy ? " disabled" : ""}>${label}${icon ? svg(I[icon], 11) : ""}</button>`;
    const set = (name, sub, end) => `<div class="cl-set"><span class="cl-set-copy"><span class="cl-set-name">${name}</span><span class="cl-set-sub">${esc(sub)}</span></span>${end}</div>`;
    const head = `<div class="ae-head"><button type="button" class="ae-back" aria-label="Back" data-cl-act="page-back">${base.ICON.back()}</button><span class="ae-head-copy"><span class="ae-head-title">Cloud</span><span class="ae-head-sub">Tasks that run in your Claude account</span></span></div>`;
    if (!cloud) return `<div class="ae-page cl-own" data-stop="1">${head}<p class="ae-quiet">${esc(ctx.error || "Loading…")}</p></div>`;
    const [tone, word] = STATE[cloud.state];
    const state = `<span class="cl-state ${tone}"><i></i>${word}</span>`;
    const error = ctx.error ? `<p class="ae-error pad">${esc(ctx.error)}</p>` : "";
    if (cloud.state === "off") return `<div class="ae-page cl-own" data-stop="1">${head}${set(state, "Tasks run only on your computers", small("Set up", "start"))}${error}</div>`;
    const { own } = cloud;
    const added = cloud.tokenAddedAt ? `Added ${base.dayMonth(cloud.tokenAddedAt)}. It can only start ${W.CLOUD_TASK_NAME}` : "None yet";
    return `<div class="ae-page cl-own" data-stop="1">${head}`
      + set(state, stateSub(cloud, now), cloud.state === "ready" ? small("Test", "test") : small(cloud.state === "needs_you" ? "Fix" : "Show", "show"))
      + set(OWN, own?.on ? `Start by themselves${ownLimit(own)}.${riskWait(own.risk)}`.replace(/\.$/, "") : "Wait for you to start them", ownSwitch(own?.on, ctx.busy || !cloud.repositories.length))
      + set("Other people’s Tasks", ctx.whose || "Nobody’s yet", small(ctx.whose ? "Edit" : "Choose", "whose"))
      + set("Repositories", cloud.repositories.join(", "), small("Change", "start"))
      + set("Token", added, cloud.taskUrl ? small("Replace", "replace") : "")
      + (cloud.taskUrl ? set(W.CLOUD_TASK_NAME, "The scheduled task in your Claude account", small("Open", "task", "out")) : "")
      + `<div class="cl-off"><button type="button" class="ae-btn danger" data-cl-act="off"${ctx.busy ? " disabled" : ""}>Turn off Cloud</button><span>Relay deletes its token, and no Task can start there. To remove ${W.CLOUD_TASK_NAME} too, delete it in Claude.</span></div>${error}</div>`;
  }
  /** 2g: the notice Relay files when Cloud stops. */
  function noticeHtml(notice, { title: heading, at, errorHtml = "", busy = false } = {}) {
    const kicker = `<span class="ae-notice-kicker">${svg(I.cloud, 12)}Cloud · ${base.clockAmPm(at)}</span>`;
    const again = `<button type="button" class="ae-btn line cl-tall" data-cl-act="test"${busy ? " disabled" : ""}>Test again</button>`;
    const blue = (label, act, icon = "") => `<button type="button" class="ae-btn primary cl-tall" data-cl-act="${act}">${label}${icon ? svg(I[icon], 11) : ""}</button>`;
    const [text, middleHtml, actions] = {
      approval: ["Relay updated some of its tools, so Claude went back to asking about them. Relay’s test Task got stuck on that.", allowTray(), blue("Open it in Claude", "allow", "out") + again],
      token: [`Claude no longer takes the token that starts ${W.CLOUD_TASK_NAME}.`, "", blue("Generate a new one", "replace") + again],
      limit: ["Claude won’t start another cloud session now. Test again once your limit resets.", "", again],
    }[notice.problem] || ["Relay’s test Task didn’t finish.", "", blue("See what happened", "show") + again];
    return `<div class="ae-notice cl-notice" data-stop="1">${kicker}<span class="ae-notice-title">${esc(heading || "Cloud has stopped")}</span><span class="ae-notice-text">${text}</span>${middleHtml}<div class="ae-actions">${actions}</div>${errorHtml}<span class="ae-note">New Tasks wait until the test passes. None is lost.</span></div>`;
  }
  return { W, svg, I, cloudHtml, askHtml, askedHtml, stepsHtml, foldNote, foldHtml, pageHtml, noticeHtml, stateSub, STATE };
});
