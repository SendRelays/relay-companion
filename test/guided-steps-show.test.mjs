// Steps an agent shows bring back a pill the person put away, and it stays
// (2026-12-27: it came up and the next visibility check hid it 250 ms later).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const { overlayWanted } = createRequire(import.meta.url)("../overlay/visibility.cjs");
const main = readFileSync(new URL("../overlay/main.cjs", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const source = (name) => {
  const from = main.indexOf(`\nfunction ${name}(`);
  assert.ok(from >= 0, `${name} is in main.cjs`);
  return main.slice(from, main.indexOf("\n}\n", from) + 3);
};

function pill(flags) {
  const state = { visible: false, dismissed: false, pillHidden: false, explicitlyOpened: false, quittingRelay: false, ...flags };
  return new Function("state", "overlayWanted", `
    let { dismissed, pillHidden, explicitlyOpened, quittingRelay } = state;
    let ghostActive = false, hostRunning = true, trayForcedVisible = false, trayAvailable = true, attentionLatched = false;
    const win = { isDestroyed: () => false, isVisible: () => state.visible, hide: () => { state.visible = false; } };
    const showOverlayWindow = () => { state.visible = true; };
    const writeOverlayPrefs = () => {}, syncTray = () => {}, writePillStatus = () => {}, leaveAppSurfaceForHide = () => {}, applyThrottlingPolicy = () => {};
    ${source("setDismissed")}${source("maybeShow")}${source("showForGuide")}
    return { showForGuide, check: () => { maybeShow(); return state.visible; } };
  `)(state, overlayWanted);
}

test("steps bring back a pill that was put away, and it stays up", () => {
  const away = pill({ dismissed: true });
  assert.equal(away.check(), false);
  away.showForGuide();
  assert.equal(away.check(), true);
  assert.equal(away.check(), true);
});

test("steps leave Keep Relay hidden and a quit Relay alone", () => {
  for (const flags of [{ dismissed: true, pillHidden: true }, { dismissed: true, quittingRelay: true }]) {
    const hidden = pill(flags);
    hidden.showForGuide();
    assert.equal(hidden.check(), false);
  }
});
