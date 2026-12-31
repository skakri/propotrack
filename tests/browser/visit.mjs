import assert from "node:assert/strict";
import { test } from "node:test";
import { browser, shown, url } from "./setup.mjs";

export function visitTests() {
  test("one long visit", async () => {
    const page = await browser.newPage({
      permissions: ["geolocation"],
      geolocation: { latitude: 56.95, longitude: 24.1 },
    });
    await page.goto(url);
    await page.waitForFunction(() =>
      document.querySelector("#locator").textContent.startsWith("KO26"),
    );
    await shown(page);
    console.log(await page.locator(".metrics").innerText());
    const layers = (tab) =>
      tab
        .locator("aside input[type=checkbox]")
        .evaluateAll((controls) =>
          Object.fromEntries(controls.map((control) => [control.id, control.checked])),
        );
    const defaults = {
      support: true,
      night: true,
      aurora: true,
      es: false,
      heard: false,
      beacons: false,
      rings: true,
    };
    const changed = {
      support: false,
      night: false,
      aurora: false,
      es: true,
      heard: false,
      beacons: false,
      rings: false,
    };
    assert.deepEqual(await layers(page), defaults);
    await page.click("#b15");
    await shown(page);
    assert.equal(await page.inputValue("#frequency"), "21.074");
    await page.click("#map", { position: { x: 350, y: 260 } });
    await page.waitForSelector("#path:visible");
    assert.match(await page.innerText("#path"), /MUF/);
    await page.waitForFunction(
      () => document.querySelectorAll("#matrix button:enabled").length === 490,
    );
    const cell = page.locator('#matrix button[data-band="40"][data-hour="6"]');
    await cell.click();
    await shown(page);
    assert.equal(await page.inputValue("#frequency"), "7.074");
    assert.equal(await page.inputValue("#offset"), "360");
    assert.equal(await cell.getAttribute("aria-current"), "true");
    const score = (await cell.getAttribute("title")).match(/Support [0-9.]+/)[0];
    assert.ok((await page.innerText("#path")).includes(score));
    // The zoom buttons glide, unless the visitor prefers less motion.
    const frames = (id) =>
      page.evaluate(async (id) => {
        const canvas = document.querySelector("#map");
        const seen = new Set();
        document.querySelector(id).click();
        const until = performance.now() + 500;
        while (performance.now() < until) {
          seen.add(canvas.toDataURL());
          await new Promise(requestAnimationFrame);
        }
        return seen.size;
      }, id);
    const resolution = (value) => page.waitForSelector(`#map[data-resolution="${value}"]`);
    assert.ok((await frames("#plus")) > 4);
    const savedZoom = () => page.evaluate(() => Number(localStorage.getItem("map.zoom")));
    const size = async () => Number(await page.getAttribute("#map", "data-radius"));
    // Saved for the full height, although the chart is open.
    assert.ok(Math.abs((await savedZoom()) - 1.5) < 0.01);
    await resolution("detail");
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.ok((await frames("#home")) < 4);
    await resolution("global");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    // Quick clicks add up.
    const small = await size();
    await page.click("#plus");
    await page.click("#plus");
    await page.waitForTimeout(500);
    assert.ok(Math.abs((await size()) / small - 2.25) < 0.01);
    await resolution("detail");
    await shown(page);
    const box = await page.locator("#map").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    // Scrolling sideways does not zoom.
    assert.ok(
      await page.evaluate(() => {
        const map = document.querySelector("#map");
        const before = map.dataset.radius;
        map.dispatchEvent(new WheelEvent("wheel", { deltaX: 50, cancelable: true }));
        return map.dataset.radius === before;
      }),
    );
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 - 40, { steps: 5 });
    await page.mouse.up();
    await shown(page);
    assert.equal(await page.getAttribute("#map", "data-resolution"), "detail");
    await page.click("#home");
    await resolution("global");
    await shown(page);
    await page.locator("#offset").press("End");
    await shown(page);
    assert.equal(await page.textContent("#mode"), "Forecast");
    assert.notEqual(await page.textContent("#modelFluxSource"), "Effective");
    assert.equal(await page.innerText("#drap"), "—");
    await page.locator("#offset").press("Home");
    await shown(page);
    assert.equal(await page.textContent("#mode"), "History");
    await page.click("#now");
    for (const id of ["night", "support", "rings"]) await page.uncheck(`#${id}`);
    console.log("OVATION", await page.innerText("#oval"));
    await page.uncheck("#aurora");
    await page.check("#es");
    await shown(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => {
      const cell = document.querySelector('[data-hour="0"]').getBoundingClientRect();
      return cell.left > 42 && cell.right < innerWidth;
    });
    const mobileCell = page.locator('#matrix button[data-band="30"][data-hour="3"]');
    const bounds = await mobileCell.boundingBox();
    assert.ok(bounds.width <= 14 && bounds.height <= 16);
    await mobileCell.click();
    await shown(page);
    assert.equal(await page.inputValue("#frequency"), "10.136");
    assert.equal(await page.inputValue("#offset"), "180");
    await page.click("#dismiss");
    assert.equal(await page.isVisible("#path"), false);
    await page.click("#station");
    await page.fill("#coords", "FN31PR");
    await page.check("#remember");
    await page.click("#settings .primary");
    await shown(page);
    await page.reload();
    await shown(page);
    assert.deepEqual(await layers(page), changed);
    assert.equal(await page.innerText("#oval"), "");
    assert.equal(await page.innerText("#locator"), "FN31PR");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const site = page.url();
    const saved = await page.evaluate(() => [localStorage.station, localStorage.frequency]);
    const pathLink = "#grid=KO26&to=FN31PR&freq=7.123&time=2026-01-02T03:04:00Z";
    await page.goto(site + pathLink);
    await page.waitForFunction(() => document.querySelector("#mode").textContent === "Pinned");
    await shown(page);
    assert.equal(await page.innerText("#locator"), "KO26");
    assert.equal(await page.inputValue("#frequency"), "7.123");
    assert.match(await page.innerText("#moment"), /2 Jan 2026.*03:04 UTC/);
    assert.match(await page.innerText("#path"), /FN31PR/);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await page.click("#share");
    assert.equal(await page.inputValue("#permalink"), site + pathLink);
    await page.fill("#linkTime", "2026-03-04T05:06:07");
    assert.match(await page.inputValue("#permalink"), /time=2026-03-04T05:06:07Z$/);
    await page.check("#liveLink");
    assert.equal(await page.inputValue("#permalink"), `${site}#grid=KO26&to=FN31PR&freq=7.123`);
    // The same map as a picture, ready to paste.
    // Never show an empty or outdated picture while the new one is drawn.
    const early = await page.evaluate(() => {
      document.querySelector("#asImage").click();
      return ["#card", "#easel canvas"].map((part) =>
        document.querySelector(part).checkVisibility(),
      );
    });
    assert.deepEqual(early, [false, true]);
    assert.equal(await page.isVisible("#permalink"), false);
    await page.waitForFunction(() => {
      const card = document.querySelector("#card");
      return card.checkVisibility() && card.naturalWidth >= 1200;
    });
    assert.equal(await page.isVisible("#easel canvas"), false);
    await page
      .context()
      .grantPermissions(["geolocation", "clipboard-read", "clipboard-write"], { origin: url });
    await page.click("#copyImage");
    await page.waitForFunction(() => document.querySelector("#copyImage").textContent === "Copied");
    const pasted = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      return createImageBitmap(await item.getType("image/png")).then(({ width }) => width);
    });
    assert.ok(pasted >= 1200);
    const download = page.waitForEvent("download");
    await page.click("#saveImage");
    assert.equal(
      (await download).suggestedFilename(),
      "propotrack-KO26-7123kHz-20260102-0304Z.png",
    );
    // A picture that fails can be tried again.
    await page.route("**/logo.svg", (route) => route.abort());
    await page.click("#asImage");
    const copyLabel = (words) =>
      page.waitForFunction(
        (words) => {
          const button = document.querySelector("#copyImage");
          return button.textContent === words && !button.disabled;
        },
        words,
        { timeout: 5000 },
      );
    await copyLabel("Drawing failed. Try again");
    assert.ok(await page.isDisabled("#saveImage"));
    await page.unroute("**/logo.svg");
    await page.click("#copyImage");
    await copyLabel("Copy image");
    assert.ok((await page.isVisible("#card")) && (await page.isEnabled("#saveImage")));
    await page.click("#asLink");
    assert.ok(await page.isVisible("#permalink"));
    await page.keyboard.press("Escape");
    await page.click("#now");
    await shown(page);
    // The test server has no data.
    assert.match(await page.textContent("#mode"), /^(Current|Typical)$/);
    await page.goto(`${site}?grid=IO91wm&band=30m`);
    await shown(page);
    assert.equal(await page.innerText("#locator"), "IO91WM");
    assert.equal(await page.inputValue("#frequency"), "10.136");
    assert.deepEqual(
      await page.evaluate(() => [localStorage.station, localStorage.frequency]),
      saved,
    );
    assert.deepEqual(await layers(page), changed);
    for (const [id, checked] of Object.entries(defaults)) {
      await page.setChecked(`#${id}`, checked);
    }
    await page.goto(site);
    await shown(page);
    assert.equal(await page.innerText("#locator"), "FN31PR");
    assert.deepEqual(await layers(page), defaults);
    assert.notEqual(await page.innerText("#oval"), "");
  });
}
