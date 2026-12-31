import assert from "node:assert/strict";
import { test } from "node:test";
import { browser, shown, url } from "./setup.mjs";

export function pageTests() {
  test("installs as an app", async () => {
    // Chrome must find nothing that stops the site from being installed as an app.
    const app = await browser.newPage();
    await app.goto(url);
    const devtools = await app.context().newCDPSession(app);
    const manifest = await devtools.send("Page.getAppManifest");
    assert.ok(manifest.data, "no web app manifest");
    assert.deepEqual(manifest.errors, []);
    for (const { src, sizes } of JSON.parse(manifest.data).icons) {
      const size = await app.evaluate(async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        return `${image.naturalWidth}x${image.naturalHeight}`;
      }, src);
      assert.equal(size, sizes);
    }
    // Search results and shared links need a description and a picture that loads.
    const about = (name) =>
      app.getAttribute(`meta[name="${name}"], meta[property="${name}"]`, "content");
    assert.ok((await about("description")).length <= 160);
    const card = new URL(await about("og:image"));
    assert.equal(card.origin, "https://propo.yl3ask.radio");
    const preview = await app.request.get(new URL(card.pathname, url).href);
    assert.equal(preview.headers()["content-type"], "image/png");
    const { installabilityErrors } = await devtools.send("Page.getInstallabilityErrors");
    // Playwright's pages are always incognito, where Chrome never installs.
    assert.deepEqual(
      installabilityErrors.map((e) => e.errorId).filter((e) => e !== "in-incognito"),
      [],
    );
    await app.close();
  });
  test("header logo", async () => {
    // Pointing at the header logo plays one loop, then the still picture returns.
    const header = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await header.goto(`${url}/#grid=KO26`);
    const mark = (visibility) =>
      header.waitForFunction(
        (v) => getComputedStyle(document.querySelector("h1 img")).visibility === v,
        visibility,
        { timeout: 5000 },
      );
    await header.hover("h1 a");
    await mark("hidden");
    await mark("visible");
    await header.waitForTimeout(200);
    assert.ok(await header.isVisible("h1 img"));
    assert.match(
      await header.evaluate(() => document.querySelector("h1 img").currentSrc),
      /logo\.svg$/,
    );
    // Phones show the simple logo, which has no loop.
    await header.setViewportSize({ width: 390, height: 844 });
    await header.waitForFunction(() =>
      document.querySelector("h1 img").currentSrc.endsWith("/logo-small.svg"),
    );
    await header.mouse.move(200, 600);
    await header.hover("h1 a");
    await header.waitForTimeout(200);
    assert.ok(await header.isVisible("h1 img"));
    await header.click("h1 a");
    await header.waitForURL((address) => address.pathname === "/" && !address.hash);
    await header.close();
  });
  test("blocked site data", async () => {
    // The map also starts in a browser that blocks site data.
    const strict = await browser.newPage();
    await strict.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("denied", "SecurityError");
        },
      });
    });
    await strict.goto(`${url}#grid=KO26&band=40m`);
    await shown(strict);
    await strict.close();
  });
  test("hidden tab", async () => {
    // A hidden tab stops refreshing and catches up when it is shown again.
    const hidden = await browser.newPage();
    await hidden.clock.install();
    await hidden.goto(`${url}#grid=KO26&band=40m`);
    const moment = await hidden.innerText("#moment");
    const show = (visible) =>
      hidden.evaluate((visible) => {
        Object.defineProperty(document, "hidden", { value: !visible, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      }, visible);
    await show(false);
    await hidden.clock.runFor(11 * 60000);
    assert.equal(await hidden.innerText("#moment"), moment);
    await show(true);
    assert.notEqual(await hidden.innerText("#moment"), moment);
    await hidden.close();
  });
  test("a year with five digits gives no link", async () => {
    const page = await browser.newPage();
    await page.goto(`${url}#grid=KO26&band=40m&time=2026-01-02T03:04:00Z`);
    await shown(page);
    await page.click("#share");
    assert.match(await page.inputValue("#permalink"), /time=2026/);
    await page.evaluate(() => {
      const picker = document.querySelector("#linkTime");
      picker.value = "12026-01-02T03:04:00";
      picker.dispatchEvent(new Event("input"));
    });
    assert.equal(await page.inputValue("#permalink"), "");
    assert.ok(await page.isDisabled("#copy"));
    await page.close();
  });
  test("windows are named by their title", async () => {
    const page = await browser.newPage();
    await page.goto(`${url}#grid=KO26&band=40m`);
    await shown(page);
    for (const [opener, name] of [
      ["#share", "Share map"],
      ["#station", "Station location"],
      ["#about", "Reading the map"],
    ]) {
      await page.click(opener);
      const window = page.getByRole("dialog", { name, exact: true });
      await window.waitFor();
      await window.getByRole("heading", { name, exact: true }).waitFor();
      await window.getByRole("button", { name: "Close", exact: true }).click();
    }
    await page.close();
  });
  test("invalid link", async () => {
    const wrong = await browser.newPage();
    await wrong.goto(`${url}#grid=KO26&freq=99`);
    assert.ok(await wrong.isVisible("#notice"));
    await wrong.close();
  });
  test("old release", async () => {
    // A release removes the old files. An open page without an offline copy says what helps.
    const stale = await browser.newPage();
    await stale.route(/predict-.*\.js$/, (route) => route.fulfill({ status: 404 }));
    await stale.goto(`${url}#grid=KO26&to=JO62&band=40m`);
    await stale.waitForFunction(() =>
      document.querySelector("#sample").textContent.includes("Reload the page"),
    );
    await stale.close();
  });
  test("missing worker file", async () => {
    // A release has removed it.
    const gone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await gone.route(/render-.*\.js$/, (route) => route.fulfill({ status: 404 }));
    await gone.goto(`${url}#grid=KO26&band=40m`);
    await gone.waitForFunction(() =>
      /failed to load|Reload/.test(document.querySelector("#status").textContent),
    );
    await gone.click("#b20");
    await gone.waitForTimeout(100);
    assert.match(await gone.innerText("#status"), /Reload the page/);
    await gone.close();
  });
  test("phone on its side", async () => {
    // A phone on its side keeps the map in view, with everything else beside it.
    for (const viewport of [
      { width: 667, height: 375 },
      { width: 800, height: 360 },
      { width: 915, height: 412 },
    ]) {
      const side = await browser.newPage({ viewport });
      await side.goto(`${url}#grid=KO26&band=40m`);
      await shown(side);
      const box = (id) => side.locator(id).boundingBox();
      const map = await box("#map");
      assert.ok(map.height > viewport.height - 60 && map.width > 320, JSON.stringify(map));
      assert.ok(map.y + map.height <= viewport.height + 1);
      for (const id of ["#offset", "#frequency"]) {
        const { x, y } = await box(id);
        assert.ok(x > map.width && y < viewport.height, `${id} ${x} ${y}`);
      }
      await side.click("#map", { position: { x: map.width / 2 + 20, y: map.height / 2 + 20 } });
      await side.waitForSelector("#path:visible");
      assert.ok((await box("#matrix")).y < viewport.height);
      assert.deepEqual(await box("#map"), map);
      // Only the right side scrolls. A scrolling page would hide the address bar and resize the map.
      await side.mouse.move(viewport.width - 60, viewport.height - 60);
      await side.mouse.wheel(0, 9999);
      await side.waitForFunction(() => document.body.scrollTop > 300);
      assert.equal(await side.evaluate(() => scrollY), 0);
      assert.deepEqual(await box("#map"), map);
      assert.ok(await side.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await side.close();
    }
  });
  test("keyboard on a phone on its side", async () => {
    // Tabbing backwards does not hide a control under the fixed header.
    const side = await browser.newPage({ viewport: { width: 800, height: 360 } });
    await side.goto(`${url}#grid=KO26&band=40m`);
    await shown(side);
    await side.focus("#about");
    for (let i = 0; i < 12; i++) {
      await side.keyboard.press("Shift+Tab");
      const [id, top] = await side.evaluate(() => {
        const a = document.activeElement;
        return [a.id, a.closest("header, #plot") ? 99 : a.getBoundingClientRect().top];
      });
      assert.ok(top >= 48, `${id} at ${top}`);
    }
    await side.close();
  });
}
