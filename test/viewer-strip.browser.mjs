// The photo viewer's strip in a chat with many photos: every photo can be
// reached, the open one is in sight, and only photos near it are fetched.
// Real viewer page, isolated in-memory bridge.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.RELAY_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless:true, ...(process.env.RELAY_CHROMIUM_EXECUTABLE ? { executablePath:process.env.RELAY_CHROMIUM_EXECUTABLE } : {}) });
const errors = [];
try {
  const page = await browser.newPage({ viewport:{ width:760, height:560 }, reducedMotion:"reduce" });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.asked = [];
    const picture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="teal"/></svg>')}`;
    window.closes = 0;
    const bridge = { close:() => { window.closes += 1; }, onContent:(cb) => { window.show = cb; }, item:async (_relay, id) => {
      window.asked.push(id);
      return id === "photo-3" ? { ok:false, error:"This photo could not be downloaded." } : { ok:true, kind:"image", fileUrl:picture };
    } };
    window.relayViewer = new Proxy(bridge, { get:(target, key) => target[key] || (() => {}) });
  });
  await page.goto(new URL("../overlay/viewer.html", import.meta.url).href);
  const open = (count, index) => page.evaluate(([count, index]) => {
    window.asked = [];
    window.show({ kind:"image", theme:"dark", index, items:Array.from({ length:count }, (_, i) => ({ relayId:`relay-${count}-${i}`, attachmentId:`photo-${i}`, name:`Photo ${i}.jpg`, image:true })) });
  }, [count, index]);
  const tile = (i) => page.locator("#vStrip button").nth(i);
  const inSight = (i) => tile(i).evaluate((el) => { const box = el.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth; });

  await open(300, 1);
  await page.waitForTimeout(300);
  assert.equal(await inSight(1), true, "the open photo is lit in sight");
  assert.equal(await inSight(0), true, "the first photo is not cut off the left edge");
  const asked = await page.evaluate(() => window.asked.length);
  assert.ok(asked < 30, `opening one photo fetched ${asked} of 300`);

  await page.evaluate(() => { document.getElementById("vStrip").scrollLeft = 1e6; });
  await page.waitForFunction(() => window.asked.includes("photo-299"));
  assert.equal(await inSight(299), true, "and so is the last one, fetched on the way");

  // The keyboard walks the strip without losing its place to a redraw.
  await tile(299).focus();
  await page.keyboard.press("Enter");
  assert.equal(await tile(299).evaluate((el) => el === document.activeElement && el.getAttribute("aria-current") === "true"), true);

  // A photo that will not open leaves the way to the others.
  await open(6, 3);
  await page.getByText("This photo could not be downloaded.").waitFor();
  assert.equal(await tile(4).isVisible(), true, "the strip stays");
  const [first, last] = [await tile(0).boundingBox(), await tile(5).boundingBox()];
  assert.ok(Math.abs(first.x - (760 - last.x - last.width)) <= 1, "a short strip is still centred");
  await tile(4).click();
  await page.waitForFunction(() => !document.getElementById("vStage").hidden);

  await open(1, 0);
  await page.waitForFunction(() => !document.getElementById("vStage").hidden);
  assert.equal(await page.locator("#vStrip").isVisible(), false, "one photo has no strip");
  // Escape leaves the open menu first, and only then the window.
  await page.locator("#vMore").focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Open in default app", "the menu has the keyboard");
  await page.keyboard.press("Escape");
  assert.deepEqual(await page.evaluate(() => [window.closes, document.activeElement.id]), [0, "vMore"]);
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => window.closes), 1);
  assert.deepEqual(errors, []);
  console.log("viewer strip: ok");
} finally {
  await browser.close();
}
