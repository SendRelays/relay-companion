(function installFileCard(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.RelayFileCard = api;
})(typeof globalThis !== "undefined" ? globalThis : window, function fileCardFactory() {
  "use strict";

  // One file a Relay carries, as a card the reader cannot miss: what the
  // file is, its size, and one button, above the letter. While it downloads
  // the card says how far it has got, how fast, and what happens when the
  // connection drops (Shane's approved canvas, option A and states 1–4,
  // 2026-12-14). The same card is on the website and the phone app; the
  // words mirror packages/shared/src/file-download.ts, and
  // apps/web/test/file-card-parity.test.ts holds the two together.

  const KINDS = {
    apk: "Android app", aab: "Android app bundle", ipa: "iPhone app",
    dmg: "Mac installer", pkg: "Mac installer", exe: "Windows app", msi: "Windows installer",
    appimage: "Linux app", deb: "Linux package",
    zip: "Zip archive", gz: "Compressed file", tgz: "Compressed file", "7z": "7-Zip archive", rar: "RAR archive",
    pdf: "PDF", doc: "Word document", docx: "Word document", xls: "Spreadsheet", xlsx: "Spreadsheet", csv: "Spreadsheet",
    ppt: "Presentation", pptx: "Presentation", key: "Keynote presentation",
    txt: "Text file", md: "Text file", json: "JSON file", html: "Web page",
    mp4: "Video", mov: "Video", webm: "Video", mp3: "Audio", m4a: "Audio", wav: "Audio",
    png: "Picture", jpg: "Picture", jpeg: "Picture", gif: "Picture", webp: "Picture", heic: "Picture", svg: "Picture",
  };
  const INSTALLS = ["apk", "ipa", "dmg", "pkg", "exe", "msi", "appimage", "deb"];
  const UNITS = ["B", "KB", "MB", "GB"];

  function extensionOf(name) {
    const text = String(name || "");
    const dot = text.lastIndexOf(".");
    return dot > 0 && dot < text.length - 1 ? text.slice(dot + 1).toLowerCase() : "";
  }
  function fileKindLabel(name) {
    const ext = extensionOf(name);
    if (!ext) return "File";
    return KINDS[ext] || (ext.length <= 5 ? `${ext.toUpperCase()} file` : "File");
  }
  function isInstallableFile(name) { return INSTALLS.includes(extensionOf(name)); }
  function unitFor(bytes) {
    let unit = 0, value = bytes;
    while (value >= 1024 && unit < UNITS.length - 1) { value /= 1024; unit += 1; }
    return unit;
  }
  function inUnit(bytes, unit) {
    const value = bytes / 1024 ** unit;
    return value >= 10 || unit === 0 ? value.toFixed(0) : value.toFixed(1);
  }
  function formatFileBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const unit = unitFor(bytes);
    return `${inUnit(bytes, unit)} ${UNITS[unit]}`;
  }
  function formatBytesOf(received, total) {
    if (!(total > 0)) return formatFileBytes(received);
    const unit = unitFor(total);
    return `${inUnit(Math.min(received, total), unit)} of ${inUnit(total, unit)} ${UNITS[unit]}`;
  }
  function formatSecondsLeft(seconds) {
    if (seconds < 60) return `about ${Math.max(1, Math.round(seconds))} s left`;
    const minutes = Math.round(seconds / 60);
    return minutes < 60 ? `about ${minutes} min left` : `about ${Math.round(minutes / 60)} h left`;
  }
  function formatTook(seconds) {
    return seconds < 60 ? `took ${Math.max(1, Math.round(seconds))} s` : `took ${Math.round(seconds / 60)} min`;
  }

  function idle(total) {
    return { phase: "idle", received: 0, total: Math.max(0, Number(total) || 0), bytesPerSecond: null, secondsLeft: null, attempt: 1, maxAttempts: 5, retryInSeconds: null, tookSeconds: null };
  }

  /** The card's words for one file in one state. Same contract as fileCardCopy in @relay/shared. */
  function fileCardCopy(file, progress, surface) {
    const total = progress.total > 0 ? progress.total : file.bytes;
    const subline = `${fileKindLabel(file.name)} · ${formatFileBytes(total)}`;
    const percent = total > 0 ? Math.min(100, Math.floor((progress.received / total) * 100)) : 0;
    const held = formatFileBytes(progress.received);
    const base = { subline, meta: null, percent: null, tone: "accent", status: null, hint: null };
    switch (progress.phase) {
      case "idle":
        return { ...base, button: file.opens ? { label: "Open", action: "open", primary: true } : { label: "Download", action: "download", primary: true } };
      case "removed":
        return { ...base, status: { title: "This file was removed", detail: "The sender took it off this Relay, or it expired." }, tone: "danger", button: null };
      case "downloading": {
        const right = progress.bytesPerSecond && progress.bytesPerSecond > 0
          ? [`${formatFileBytes(progress.bytesPerSecond)}/s`, progress.secondsLeft !== null ? formatSecondsLeft(progress.secondsLeft) : null].filter(Boolean).join(" · ")
          : "starting";
        return {
          ...base,
          meta: { left: `${formatBytesOf(progress.received, total)} · ${percent}%`, right },
          percent,
          button: { label: "Cancel", action: "cancel", primary: false },
          hint: surface === "app"
            ? "Keep Relay open until it finishes. If the connection drops, it carries on by itself."
            : surface === "phone"
            ? "Keep this page open until it finishes. If the connection drops, it carries on by itself."
            : "If the connection drops, it carries on by itself.",
        };
      }
      case "retrying": {
        const wait = progress.retryInSeconds || 0;
        return {
          ...base,
          meta: { left: `${formatBytesOf(progress.received, total)} · ${percent}%`, right: "paused" },
          percent,
          tone: "warn",
          status: {
            title: wait > 0 ? `Connection dropped. Trying again in ${wait} s` : "Connection dropped. Trying again",
            detail: progress.received > 0
              ? `Attempt ${progress.attempt} of ${progress.maxAttempts}. It carries on from ${held}, not from the start.`
              : `Attempt ${progress.attempt} of ${progress.maxAttempts}.`,
          },
          button: { label: "Try now", action: "retry-now", primary: false },
          hint: "Nothing for you to do: it keeps trying for about 2 minutes.",
        };
      }
      case "failed":
        return {
          ...base,
          meta: { left: `${formatBytesOf(progress.received, total)} kept`, right: "stopped" },
          percent,
          tone: "danger",
          status: {
            title: "Couldn’t finish downloading",
            detail: progress.received > 0
              ? `There was no connection for 2 minutes. Resuming carries on from ${held}.`
              : "There was no connection for 2 minutes.",
          },
          button: { label: progress.received > 0 ? "Resume download" : "Try again", action: "resume", primary: true },
          hint: total > 20 * 1024 * 1024 ? "Moving to Wi-Fi usually helps with a file this size." : null,
        };
      case "done": {
        const installs = isInstallableFile(file.name);
        return {
          ...base,
          meta: { left: formatBytesOf(total, total), right: progress.tookSeconds !== null ? formatTook(progress.tookSeconds) : "" },
          percent: 100,
          tone: "ok",
          status: {
            title: surface === "computer" ? "Downloaded" : "Downloaded to your phone",
            detail: surface === "app"
              ? installs ? "It’s in Downloads. Tap it there to install the app." : "It’s saved in Relay."
              : surface === "phone"
              ? installs ? "It’s in Downloads. Open it to install the app." : "It’s in Downloads."
              : installs ? "It’s in your Downloads folder. Open it to install the app." : "It’s in your Downloads folder.",
          },
          button: { label: surface === "app" && installs ? "Open Downloads" : "Open the file", action: "open-file", primary: true },
          hint: surface === "phone" ? "Not opening? Pull down your notifications, or open Files › Downloads." : null,
        };
      }
      default:
        return { ...base, button: null };
    }
  }

  const ICON_FILE = '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 11v6"/><path d="M9.5 14.5 12 17l2.5-2.5"/></svg>';
  const ICON_DOWNLOAD = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>';
  const STATUS_ICONS = {
    warn: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/>',
    danger: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/><path d="M12 16.5v.01"/>',
    ok: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16 10"/>',
  };

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  /** One card's markup. `key` names the card for the buttons and for in-place updates. */
  function cardHtml({ key, relayId, attachmentId, name, bytes, opens }, progress, surface) {
    const copy = fileCardCopy({ name, bytes, opens }, progress || idle(bytes), surface);
    const e = escapeHtml;
    const bar = copy.percent !== null
      ? `<div class="fc-bar" role="progressbar" aria-label="Downloading ${e(name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${copy.percent}"><div class="fc-bar-fill" style="width:${copy.percent}%"></div></div>`
      : "";
    const meta = copy.meta ? `<div class="fc-meta"><span class="fc-meta-left">${e(copy.meta.left)}</span><span class="fc-meta-right">${e(copy.meta.right)}</span></div>` : "";
    const status = copy.status
      ? `<div class="fc-status" aria-live="polite">${STATUS_ICONS[copy.tone] ? `<svg class="fc-status-icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${STATUS_ICONS[copy.tone]}</svg>` : ""}<div class="fc-status-text"><span class="fc-status-title">${e(copy.status.title)}</span><span class="fc-status-detail">${e(copy.status.detail)}</span></div></div>`
      : "";
    const progressBlock = bar || status ? `<div class="fc-progress"${status ? "" : ' data-tight="1"'}>${bar}${meta}${status}</div>` : "";
    const button = copy.button
      ? `<button type="button" class="fc-button" data-primary="${copy.button.primary ? "1" : "0"}" data-file-card-action="${e(copy.button.action)}" data-file-card="${e(key)}" data-relay-id="${e(relayId)}" data-attachment-id="${e(attachmentId)}"${copy.button.action === "download" || copy.button.action === "open" ? ` aria-label="${e(copy.button.label)} ${e(name)}"` : ""}>${copy.button.action === "download" ? ICON_DOWNLOAD : ""}${e(copy.button.label)}</button>`
      : "";
    return `<div class="fc-wrap" data-file-card-wrap="${e(key)}"><div class="fc-card" data-phase="${e((progress || {}).phase || "idle")}" data-tone="${e(copy.tone)}">
      <div class="fc-head"><div class="fc-icon">${ICON_FILE}</div><div class="fc-id"><div class="fc-name" dir="auto" title="${e(name)}">${e(name)}</div><div class="fc-sub">${e(copy.subline)}</div></div></div>
      ${progressBlock}${button}</div>${copy.hint ? `<div class="fc-hint">${e(copy.hint)}</div>` : ""}</div>`;
  }

  return { fileCardCopy, fileKindLabel, isInstallableFile, formatFileBytes, formatBytesOf, idle, cardHtml };
});
