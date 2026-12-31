import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

const server = process.env.MAP_URL
  ? null
  : await preview({ preview: { host: "127.0.0.1", port: 4173, strictPort: true } });
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
// Playwright cannot intercept what a service worker requests. tests/offline.mjs covers it.
const newPage = browser.newPage.bind(browser);
const errors = [];
browser.newPage = async (options) => {
  const tab = await newPage({ serviceWorkers: "block", ...options });
  tab.on("pageerror", (error) => errors.push(error.message));
  return tab;
};
// Until the map is finished.
const shown = (tab) =>
  tab.waitForFunction(() =>
    document.querySelector("#status").textContent.match(/^(CCIR|No recent)/),
  );
const url = process.env.MAP_URL ?? "http://127.0.0.1:4173";
after(async () => {
  await browser.close();
  server?.httpServer.close();
});
// Nobody has answered the location question yet.
const unanswered = async (options = {}) => {
  const visitor = await browser.newPage({ viewport: { width: 390, height: 844 }, ...options });
  await visitor.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (success, failure) => {
      window.resolveLocation = () => success({ coords: { latitude: 51.5, longitude: -0.1 } });
      window.denyLocation = failure;
    };
  });
  await visitor.clock.install();
  await visitor.goto(url);
  await visitor.waitForFunction(() => window.resolveLocation);
  return visitor;
};
const picture = (visitor) => visitor.evaluate(() => document.querySelector("#logo").toDataURL());
describe("map", { concurrency: 4 }, () => {
  test("unanswered location", async () => {
    const waiting = await unanswered();
    await waiting.waitForFunction(
      () => getComputedStyle(document.querySelector("#still")).visibility === "hidden",
    );
    const before = await picture(waiting);
    await waiting.waitForTimeout(200);
    assert.notEqual(await picture(waiting), before);
    assert.ok(await waiting.isVisible("#logo"));
    assert.ok(!(await waiting.isVisible("#map")));
    // The browser's own timeout may never start, so ours shows the demo map after 15 seconds.
    await waiting.clock.fastForward(12000);
    assert.equal(await waiting.innerText("#locator"), "Locating…");
    await waiting.clock.fastForward(4000);
    assert.equal(await waiting.innerText("#locator"), "Riga (demo)");
    await shown(waiting);
    assert.ok(await waiting.isVisible("#map"));
    assert.ok(!(await waiting.isVisible("#demo")));
    await waiting.waitForFunction(
      () => getComputedStyle(document.querySelector("#wait")).visibility === "hidden",
    );
    const stopped = await picture(waiting);
    await waiting.waitForTimeout(100);
    assert.equal(await picture(waiting), stopped);
    // A late answer still moves the map to the station.
    await waiting.evaluate(() => window.resolveLocation());
    assert.equal(await waiting.innerText("#locator"), "IO91WM");
    await waiting.close();
  });
  test("demo without motion", async () => {
    const impatient = await unanswered({ reducedMotion: "reduce" });
    assert.ok(await impatient.isVisible("#still"));
    const blank = await picture(impatient);
    await impatient.waitForTimeout(100);
    assert.equal(await picture(impatient), blank);
    await impatient.click("#demo");
    assert.equal(await impatient.innerText("#locator"), "Riga (demo)");
    await shown(impatient);
    await impatient.close();
  });
  test("early destination", async () => {
    // A destination typed or cleared in the meantime counts, whatever the answer is.
    for (const [answer, last] of [
      ["denyLocation", "JO62"],
      ["resolveLocation", ""],
    ]) {
      const early = await unanswered();
      await early.click("#target");
      await early.fill("#to", "JO62");
      await early.press("#to", "Enter");
      // On a phone the field closes after an entry.
      await early.waitForFunction(() => document.querySelector("#to").offsetWidth === 0);
      await early.click("#target");
      await early.fill("#to", last);
      assert.ok(await early.isDisabled("#share"));
      await early.evaluate((answer) => {
        document.activeElement.blur();
        window[answer]();
      }, answer);
      await shown(early);
      assert.equal(await early.inputValue("#to"), last);
      assert.equal(await early.isVisible("#path"), Boolean(last));
      assert.ok(await early.isEnabled("#share"));
      await early.close();
    }
  });
  test("asks for the location before the first map", async () => {
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await mobile.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = (success, failure) => {
        window.resolveLocation = (latitude = 51.5) =>
          success({ coords: { latitude, longitude: -0.1 } });
        window.denyLocation = failure;
      };
      window.jobs = [];
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (job, ...args) {
        if (job.mhz) window.jobs.push(job.lat);
        return send.call(this, job, ...args);
      };
    });
    await mobile.goto(url);
    await mobile.click("#b15");
    await mobile.waitForTimeout(300);
    assert.deepEqual(await mobile.evaluate(() => window.jobs), []);
    await mobile.evaluate(() => window.resolveLocation());
    await shown(mobile);
    assert.deepEqual(await mobile.evaluate(() => window.jobs), [51.5]);
    assert.equal(await mobile.inputValue("#frequency"), "21.074");
    const grid = await mobile.innerText("#locator");
    assert.equal(await mobile.evaluate(() => localStorage.lastGpsGrid), grid);
    await mobile.reload();
    await shown(mobile);
    assert.equal(await mobile.innerText("#locator"), grid);
    await mobile.evaluate(() => window.resolveLocation(51.501));
    await mobile.waitForTimeout(300);
    assert.equal(await mobile.innerText("#locator"), grid);
    assert.equal(await mobile.evaluate(() => window.jobs.length), 1);
    await mobile.reload();
    await mobile.evaluate(() => window.denyLocation());
    assert.equal(await mobile.innerText("#locator"), grid);
    await mobile.reload();
    await mobile.waitForFunction(() => window.jobs.length > 0);
    await mobile.evaluate(() => window.resolveLocation(52.5));
    await mobile.waitForFunction(() => window.jobs.includes(52.5));
    assert.notEqual(await mobile.innerText("#locator"), grid);
    await mobile.evaluate(() => localStorage.removeItem("lastGpsGrid"));
    await mobile.reload();
    await mobile.evaluate(() => window.denyLocation());
    await mobile.waitForFunction(() => window.jobs.length > 0);
    assert.equal(await mobile.innerText("#locator"), "Riga (demo)");
    // The longest label stays on one line and leaves the other buttons their room.
    const usual = mobile.viewportSize();
    for (const width of [320, 360, 390, 412, 500]) {
      await mobile.setViewportSize({ width, height: 800 });
      const sizes = await mobile.evaluate(() =>
        ["#station", "#target", "#share"].map((id) => {
          const { width, height } = document.querySelector(id).getBoundingClientRect();
          return [width, height];
        }),
      );
      for (const [w, h] of sizes) assert.ok(w >= 34 && h <= 40, `${width}: ${sizes}`);
      // The name of the page is there in full or not at all.
      const name = await mobile.evaluate(() => {
        const link = document.querySelector("h1 a");
        const range = document.createRange();
        range.selectNode(link.lastChild);
        const [text, box] = [range, link].map((part) => part.getBoundingClientRect());
        if (text.top >= box.bottom) return "hidden";
        return text.right <= box.right + 1 && text.bottom <= box.bottom + 2 ? "shown" : "cut";
      });
      // Between these the fonts of the device decide.
      if (width === 320 || width === 500) assert.equal(name, width < 500 ? "hidden" : "shown");
      assert.notEqual(name, "cut", `${width}`);
      assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await mobile.setViewportSize(usual);
    // A click asks for the map at once. Dragging a slider waits until it rests.
    const sentBy = await mobile.evaluate(async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const count = async (change) => {
        await wait(200);
        window.jobs.length = 0;
        change();
        await wait(30);
        const soon = window.jobs.length;
        await wait(200);
        return [soon, window.jobs.length];
      };
      const drag = (id) => () => {
        const slider = document.querySelector(id);
        for (let i = 0; i < 5; i++) {
          slider.stepUp();
          slider.dispatchEvent(new Event("input"));
        }
      };
      return {
        band: await count(() => document.querySelector("#b20").click()),
        time: await count(drag("#offset")),
        now: await count(() => document.querySelector("#now").click()),
        dial: await count(drag("#dial")),
      };
    });
    assert.deepEqual(sentBy, { band: [1, 1], time: [0, 1], now: [1, 1], dial: [0, 1] });
    await mobile.close();
  });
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
  test("typed destination", async () => {
    // A typed destination does the same as a click on the map, and follows one.
    const typed = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await typed.goto(`${url}#grid=KO26&band=40m`);
    await shown(typed);
    const wide = () => typed.evaluate(() => document.querySelector("#to").offsetWidth);
    const fits = () => typed.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    // Only an icon until it is pressed.
    assert.equal(await wide(), 0);
    await typed.setViewportSize({ width: 320, height: 640 });
    await typed.click("#target");
    await typed.waitForFunction(() => document.querySelector("#to").offsetWidth > 100);
    assert.ok(await fits());
    await typed.setViewportSize({ width: 390, height: 844 });
    await typed.keyboard.press("Escape");
    const enter = async (place) => {
      await typed.click("#target");
      await typed.fill("#to", place);
      await typed.waitForFunction(() => document.querySelector("#to").offsetWidth > 100);
      assert.ok(await fits());
      await typed.press("#to", "Enter");
    };
    for (let i = 0; i < 8; i++) await typed.click("#plus");
    await enter("fn31");
    await typed.waitForSelector("#path:visible");
    assert.match(await typed.innerText("#path"), /^FN31\w\w, 6[5-9]\d\d km, 30\d°/);
    assert.equal(await typed.inputValue("#to"), "FN31");
    await typed.waitForFunction(() => document.querySelector("#to").offsetWidth === 0);
    assert.ok(await typed.isVisible("#forecast"));
    // The map zooms out to show it and scrolls into view.
    assert.equal(await typed.getAttribute("#map", "data-resolution"), "global");
    const top = () =>
      typed.evaluate(() => document.querySelector("#plot").getBoundingClientRect().top);
    assert.ok((await top()) >= -1);
    await typed.click("#share");
    assert.match(await typed.inputValue("#permalink"), /to=FN31&/);
    await typed.keyboard.press("Escape");
    // A mistake keeps the path and says what to enter.
    await enter("nowhere");
    assert.equal(await typed.evaluate(() => document.querySelector("#to").checkValidity()), false);
    assert.equal(
      await typed.evaluate(
        () => getComputedStyle(document.querySelector("#target")).borderTopColor,
      ),
      "rgb(255, 143, 122)",
    );
    assert.match(await typed.innerText("#path"), /^FN31/);
    await enter("-33.9, 151.2");
    await typed.waitForFunction(() => /^QF56/.test(document.querySelector("#path").textContent));
    // The chart still marks the tuned band and hour for the next point.
    assert.equal(await typed.locator('#matrix [aria-current="true"]').count(), 1);
    await typed.click("#target");
    await typed.fill("#to", "");
    assert.ok(await typed.isHidden("#path"));
    await typed.fill("#to", "typo");
    const middle = await typed.locator("#map").boundingBox();
    await typed.click("#map", { position: { x: middle.width / 2 + 40, y: middle.height / 2 } });
    await typed.waitForSelector("#path:visible");
    const there = (await typed.innerText("#path")).slice(0, 6);
    assert.equal(await typed.inputValue("#to"), there);
    assert.ok(await typed.evaluate(() => document.querySelector("#to").checkValidity()));
    await typed.click("#dismiss");
    assert.equal(await typed.inputValue("#to"), "");
    await typed.close();
  });
  test("place search", async () => {
    // Places are downloaded once, when a field first gets the focus, and always chosen from a list.
    const finder = await browser.newPage({ viewport: { width: 390, height: 844 } });
    let downloads = 0;
    let broken = true;
    await finder.route(/places-.*\.txt$/, (route) => {
      downloads++;
      return broken ? route.abort() : route.continue();
    });
    await finder.goto(`${url}#grid=KO26&band=40m`);
    await shown(finder);
    assert.equal(downloads, 0);
    const offers = (id, words) =>
      finder.waitForFunction(
        ([id, words]) => document.querySelector(id).textContent.includes(words),
        [id, words],
      );
    await finder.click("#target");
    await finder.fill("#to", "sigul");
    await offers("#toPlaces", "Place search unavailable");
    await finder.fill("#to", "");
    await finder.keyboard.press("Escape");
    await finder.evaluate(() => document.activeElement.blur());
    broken = false;
    await finder.click("#target");
    await finder.fill("#to", "springfield, us");
    await offers("#toPlaces", "Springfield, Illinois, United States EM59ET");
    assert.equal(
      await finder.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    // The first press only shows which place the second one takes.
    await finder.press("#to", "Enter");
    assert.equal(await finder.inputValue("#to"), "springfield, us");
    assert.equal(await finder.locator('#toPlaces [aria-selected="true"]').count(), 1);
    await finder.fill("#to", "sigul");
    await finder.click("#toPlaces li");
    await finder.waitForSelector("#path:visible");
    assert.match(await finder.innerText("#path"), /^KO27KD/);
    assert.equal(await finder.inputValue("#to"), "KO27KD");
    assert.ok(await finder.isHidden("#toPlaces"));
    assert.notEqual(await finder.evaluate(() => document.activeElement.id), "to");
    await finder.click("#station");
    await finder.fill("#coords", "wien, austria");
    await offers("#coordsPlaces", "Wien (Vienna), Austria JN88EF");
    // Escape closes the list and then the dialog.
    await finder.press("#coords", "Escape");
    assert.ok(await finder.isHidden("#coordsPlaces"));
    assert.ok(await finder.isVisible("#settings"));
    await finder.fill("#coords", "wien, austria");
    await finder.press("#coords", "ArrowDown");
    await finder.press("#coords", "Enter");
    assert.equal(await finder.inputValue("#coords"), "JN88EF");
    assert.match(await finder.innerText("#locationHint"), /Vienna/);
    await finder.click("#settings .primary");
    assert.equal(await finder.innerText("#locator"), "JN88EF");
    assert.equal(downloads, 2);
    await finder.close();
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
  test("sporadic E", async () => {
    const esPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    let down = true;
    await esPage.route("**/api/ion/*", (route) => {
      if (down) return route.fulfill({ status: 503 });
      const time = Number(route.request().url().split("/").at(-1));
      return route.fulfill({
        headers: { "X-Collected": String(time) },
        json: {
          time,
          cells: [
            { lat: 0, lon: 10, muf: 22 },
            { lat: 8, lon: 0, muf: 16 },
          ],
        },
      });
    });
    // The live site has real WSPR reports, which would add a line to the path.
    await esPage.route("**/api/heard/*", (route) => route.fulfill({ status: 503 }));
    await esPage.goto(`${url}#grid=JJ00&to=JJ90&band=40m`);
    await shown(esPage);
    // Switching the layer on asks again for what could not be downloaded.
    down = false;
    await esPage.check("#es");
    await esPage.waitForFunction(() =>
      document.querySelector("#path").textContent.includes("Es MUF"),
    );
    assert.match(await esPage.innerText("#path"), /possible/);
    const mapBox = await esPage.locator("#map").boundingBox();
    const tap = async (x, y) => {
      await esPage.click("#map", {
        position: { x: mapBox.width / 2 + x, y: mapBox.height / 2 + y },
      });
      await shown(esPage);
      const path = await esPage.innerText("#path");
      // The field and the shared link name this point, not the one before.
      assert.ok(path.includes(await esPage.inputValue("#to")), path);
      return path;
    };
    // Beyond one hop or outside midpoint coverage, only the F2 readout and the chance remain.
    for (const x of [60, -12]) {
      const path = await tap(x, 0);
      assert.match(path, /F2 MUF/);
      assert.equal(path.split("\n").length, 4);
    }
    // From JJ00 the 0° N, 10° E reflection point is about 8 px east at this scale.
    assert.match(await tap(8, 0), /Es MUF ≈ 22 MHz/);
    await esPage.click("#esPath");
    await esPage.waitForSelector("#path:visible");
    assert.match(await esPage.innerText("#path"), /Es MUF ≈ 1[45] MHz/);
    await esPage.click("#b10");
    await esPage.waitForSelector("#path:visible");
    assert.match(await esPage.innerText("#path"), /below dial/);
    await esPage.locator("#offset").press("End");
    await esPage.waitForFunction(
      () => document.querySelector("#esStatus").textContent === "No forecast",
    );
    assert.equal(await esPage.isVisible("#esPath"), false);
    assert.equal(
      await esPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await esPage.close();
  });
  test("scrubbing reuses the series", async () => {
    // Scrubbing reuses the two series, however long ago the server collected them.
    const scrub = await browser.newPage();
    const fetched = [];
    const collected = String(Date.now() - 12 * 3600000);
    const kp = Array.from({ length: 24 }, (_, i) => ({
      time_tag: new Date((Math.floor(Date.now() / 10800000) - 12 + i) * 10800000)
        .toISOString()
        .slice(0, 19),
      kp: 2,
      observed: "observed",
    }));
    const solar = [-1, 0, 1].map((i) => {
      const now = new Date();
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i));
      return { "time-tag": month.toISOString().slice(0, 7), "predicted_f10.7": 135 };
    });
    // The flux measured five hours ago does not belong to the hours before it.
    const ago = (hours) => Date.now() - hours * 3600000;
    const tomorrow = (Math.floor(Date.now() / 86400000) + 1) * 86400000;
    const flux = {
      measured: [
        [ago(29), 305],
        [ago(5), 310],
      ],
      near: { issued: ago(3), rows: [[tomorrow, 315]] },
    };
    for (const [name, json] of Object.entries({ kp, solar, flux }))
      await scrub.route(`**/api/${name}`, async (route) => {
        fetched.push(name);
        // The slider moves on before the panel has its data.
        if (name === "flux") await new Promise((resolve) => setTimeout(resolve, 1500));
        return route.fulfill({ headers: { "X-Collected": collected }, json });
      });
    await scrub.goto(`${url}#grid=KO26&band=40m`);
    await shown(scrub);
    for (const minutes of ["-600", "-300", "240", "900"]) {
      await scrub.locator("#offset").fill(minutes);
      await shown(scrub);
      assert.equal(await scrub.innerText("#kp"), "2.00");
    }
    const panel = (text) =>
      scrub.waitForFunction((text) => document.querySelector("#flux").textContent === text, text);
    await panel(new Date(Date.now() + 900 * 60000).getTime() >= tomorrow ? "315" : "310");
    assert.match(await scrub.innerText("#outlook"), /Geomagnetic activity is expected to be quiet/);
    assert.ok(await scrub.locator("#kpBars").isHidden());
    await scrub.click("#space summary");
    assert.ok(await scrub.locator("#kpBars").isVisible());
    await scrub.locator("#offset").fill("-600");
    await panel("305");
    // The map keeps its own flux, whatever the panel shows.
    assert.notEqual(await scrub.innerText("#modelFlux"), "305");
    assert.equal(await scrub.innerText("#kpNext"), "Not shown for past times");
    assert.equal(await scrub.locator(".bars .ahead b").count(), 0);
    await scrub.locator("#offset").fill("1440");
    await panel("315");
    assert.deepEqual(fetched.sort(), ["flux", "kp", "solar"]);
    await scrub.close();
  });
  test("bands and pinching", async () => {
    // Tuning anywhere highlights the closest band.
    const touch = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await touch.goto(`${url}#grid=KO26&band=40m`);
    const pressed = () =>
      touch.$$eval('#bands [aria-pressed="true"]', (all) => all.map((band) => band.id).join());
    assert.equal(await pressed(), "b40");
    for (const [mhz, band] of [
      [7.2, "b40"],
      [14.3, "b20"],
      [29.6, "b10"],
      [1.9, "b160"],
      [9.5, "b30"],
    ]) {
      await touch.fill("#frequency", String(mhz));
      await touch.press("#frequency", "Enter");
      assert.equal(await pressed(), band);
      await touch.fill("#dial", "18.15");
      assert.equal(await pressed(), "b17");
    }
    // Pinching zooms the map around the fingers and never counts as a tap.
    await shown(touch);
    // Chrome drops touches for about half a second after these steps, and the map is ready sooner.
    await touch.waitForTimeout(800);
    const area = await touch.locator("#map").boundingBox();
    const cdp = await touch.context().newCDPSession(touch);
    const pinch = async (from, to) => {
      const at = (gap) =>
        [-gap, gap].map((x, id) => ({
          x: area.x + area.width / 2 + x,
          y: area.y + area.height / 2,
          id,
        }));
      const send = (type, touchPoints) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
      await send("touchStart", at(from));
      for (let i = 1; i <= 8; i++) await send("touchMove", at(from + ((to - from) * i) / 8));
      await send("touchEnd", []);
      await touch.waitForTimeout(150);
      await shown(touch);
      return touch.getAttribute("#map", "data-resolution");
    };
    assert.equal(await pinch(30, 120), "detail");
    // The zoom survives a reload. A link to a destination shows the whole path but leaves it saved.
    const reopened = async (hash) => {
      await touch.goto("about:blank");
      await touch.goto(url + hash);
      await shown(touch);
      return touch.getAttribute("#map", "data-resolution");
    };
    assert.equal(await reopened("#grid=KO26&band=40m"), "detail");
    assert.equal(await reopened("#grid=KO26&to=FN31&band=40m"), "global");
    assert.equal(await reopened("#grid=KO26&band=40m"), "detail");
    assert.equal(await pinch(140, 20), "global");
    assert.ok(await touch.locator("#forecast").isHidden());
    await touch.close();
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
  test("live reports", async () => {
    // Live reports: only for the station's field and the tuned band, and only at Now.
    const live = await browser.newPage();
    // New reports are due every ten minutes, which must not happen halfway.
    await live.clock.setFixedTime(new Date());
    let asked = 0;
    await live.route("**/api/heard/*", (route) => {
      asked++;
      return route.fulfill({
        contentType: "text/csv",
        body: '7,"JO","KO",12\n7,"KO","PM",3\n7,"FN","JO",40\n14,"FN","KO",31\n',
      });
    });
    await live.goto(`${url}#grid=KO26&band=40m`);
    await shown(live);
    const image = () => live.evaluate(() => document.querySelector("#map").toDataURL());
    const plain = await image();
    assert.equal(asked, 0);
    await live.check("#heard");
    await live.waitForFunction(() =>
      document.querySelector("#heardStatus").textContent.startsWith("2 fields"),
    );
    assert.equal(await live.getAttribute("#heardStatus", "title"), "JO 10–29, PM 3–9");
    assert.notEqual(await image(), plain);
    await live.click("#b20");
    assert.match(await live.innerText("#heardStatus"), /^1 field, /);
    await live.click("#b10");
    assert.match(await live.innerText("#heardStatus"), /^Too few reports, /);
    await live.locator("#offset").press("ArrowRight");
    assert.equal(await live.innerText("#heardStatus"), "Only at Now");
    await live.click("#now");
    assert.match(await live.innerText("#heardStatus"), /^Too few reports, /);
    assert.equal(asked, 1);
    await live.close();
  });
  test("invalid link", async () => {
    const wrong = await browser.newPage();
    await wrong.goto(`${url}#grid=KO26&freq=99`);
    assert.ok(await wrong.isVisible("#invalid"));
    await wrong.close();
  });
  test("reports on the path", async () => {
    // A selected path compares the estimate with the same reports, even with the layer off.
    const proof = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await proof.route("**/api/heard/*", (route) =>
      route.fulfill({
        contentType: "text/csv",
        body: '7,"JO","KO",12\n14,"JO","KO",31\n14,"FN","KO",31\n',
      }),
    );
    await proof.goto(`${url}#grid=KO26&to=JO62&band=40m`);
    const says = (line) =>
      proof.waitForFunction(
        (line) => document.querySelector("#path").textContent.includes(line),
        line,
        { timeout: 10000 },
      );
    await says("WSPR now KO–JO: 10–29 pairs");
    const dots = () =>
      proof.evaluate(() =>
        [...document.querySelectorAll("#matrix .proof")].map((c) => [
          c.dataset.band,
          c.dataset.hour,
        ]),
      );
    await proof.waitForSelector("#matrix .proof");
    assert.deepEqual(await dots(), [
      ["40", "0"],
      ["20", "0"],
    ]);
    await proof.waitForFunction(() =>
      document.querySelector("#matrix .proof")?.title.includes("WSPR now 10–29 pairs"),
    );
    assert.match(await proof.innerText("#sample"), /Dot: WSPR now/);
    await proof.click("#b10");
    await says("WSPR now KO–JO: too few reports");
    // The reports say nothing about another hour, but the chart still has its Now column.
    await proof.locator("#offset").press("ArrowRight");
    await proof.waitForFunction(
      () => !document.querySelector("#path").textContent.includes("WSPR"),
    );
    assert.equal((await dots()).length, 2);
    // Contacts within one field are not collected.
    await proof.click("#target");
    await proof.fill("#to", "KO33");
    await proof.press("#to", "Enter");
    await proof.waitForFunction(() => /^KO33/.test(document.querySelector("#path").textContent));
    assert.deepEqual(await dots(), []);
    await proof.close();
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
  test("chart keeps the focus", async () => {
    // The refresh every five minutes rebuilds the chart under the focused cell.
    const keys = await browser.newPage();
    await keys.clock.install();
    await keys.goto(`${url}#grid=KO26&to=JO62&band=40m`);
    const complete = () =>
      keys.waitForFunction(
        () => document.querySelectorAll("#matrix button:enabled").length === 490,
        null,
        { polling: 100 },
      );
    await keys.clock.runFor(3000);
    await complete();
    const focused = '#matrix [data-band="20"][data-hour="6"]';
    await keys.focus(focused);
    await keys.evaluate((id) => {
      document.querySelector(id).id = "before";
    }, focused);
    await keys.clock.runFor(301000);
    await complete();
    assert.equal(await keys.locator("#before").count(), 0);
    assert.ok(await keys.evaluate((id) => document.activeElement?.matches(id), focused));
    // Arrow keys move between hours and bands.
    await keys.press(focused, "ArrowRight");
    await keys.keyboard.press("ArrowDown");
    const next = '[data-band="17"][data-hour="7"]';
    assert.ok(await keys.evaluate((id) => document.activeElement?.matches(id), next));
    await keys.close();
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
  test("layers on a zoomed map", async () => {
    // Every part of a zoomed map follows a layer switch, also those outside the view.
    const layer = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    await layer.addInitScript(() => localStorage.setItem("map.zoom", "4"));
    await layer.goto(`${url}#grid=KO26&band=40m`);
    await shown(layer);
    await layer.waitForSelector('#map[data-resolution="detail"]');
    for (const id of ["night", "support"]) await layer.uncheck(`#${id}`);
    const vivid = await layer.evaluate(() => {
      const map = document.querySelector("#map");
      const { left, top, width, height } = map.getBoundingClientRect();
      const send = (type, dx) =>
        map.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 1,
            isPrimary: true,
            bubbles: true,
            buttons: 1,
            clientX: left + width / 2 + dx,
            clientY: top + height / 2,
          }),
        );
      map.setPointerCapture = () => {};
      const count = () => {
        const { data } = map.getContext("2d").getImageData(0, 0, map.width, map.height);
        let n = 0;
        for (let i = 0; i < data.length; i += 4)
          if (
            Math.max(data[i], data[i + 1], data[i + 2]) -
              Math.min(data[i], data[i + 1], data[i + 2]) >
            50
          )
            n++;
        return n;
      };
      const before = count();
      send("pointerdown", 0);
      send("pointermove", 200);
      send("pointermove", 400);
      return [before, count()];
    });
    assert.ok(vivid[1] <= vivid[0] + 200, `${vivid}`);
    await layer.close();
  });
  test("canvases emptied in the background", async () => {
    // Phones may take the graphics memory of a hidden page and return it only half a second after
    // the page is shown again. A picture of the map stands in until then.
    const back = await browser.newPage();
    await back.addInitScript(() => {
      localStorage.setItem("map.zoom", "4");
      const { getContext } = HTMLCanvasElement.prototype;
      window.canvases = new Set();
      HTMLCanvasElement.prototype.getContext = function (...args) {
        if (!this.isConnected || this.id === "map") window.canvases.add(this);
        return getContext.apply(this, args);
      };
      window.show = (visible) => {
        Object.defineProperty(document, "hidden", { value: !visible, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      };
      window.lose = () => {
        window.dead = [...window.canvases];
        for (const canvas of window.dead) {
          canvas.getContext("2d").reset();
          canvas.getContext("2d").isContextLost = () => true;
          canvas.getContext("2d").putImageData = () => {};
        }
      };
      // What is on the screen.
      window.seen = () => {
        const [item] = [...document.querySelectorAll("#map, #plot > img")].filter((item) =>
          item.checkVisibility({ visibilityProperty: true }),
        );
        if (item.id) return `map ${item.toDataURL()}`;
        const copy = document.createElement("canvas");
        copy.width = item.naturalWidth;
        copy.height = item.naturalHeight;
        copy.getContext("2d").drawImage(item, 0, 0);
        return `picture ${copy.toDataURL()}`;
      };
    });
    await back.goto(`${url}#grid=KO26&band=40m`);
    await shown(back);
    await back.waitForSelector('#map[data-resolution="detail"]');
    const seen = async () => (await back.evaluate(() => window.seen())).split(" ");
    const [, before] = await seen();
    assert.ok(before.length > 10000);
    const away = async () => {
      await back.evaluate(() => window.show(false));
      await back.waitForSelector("#plot > img", { state: "visible" });
    };
    const same = async (kind, when) => {
      const [item, picture] = await seen();
      assert.equal(item, kind, when);
      assert.ok(picture === before, `The ${kind} differs ${when}`);
    };
    await away();
    await same("picture", "in the background");
    await back.evaluate(() => {
      window.lose();
      window.show(true);
      // Leaving again too early must not replace the picture with the empty map.
      window.show(false);
      window.show(true);
    });
    await same("picture", "until the graphics memory is back");
    const restore = () =>
      back.evaluate(() => {
        // Only the map itself hears of it at once.
        const map = document.querySelector("#map");
        map.getContext("2d").isContextLost = () => false;
        map.dispatchEvent(new Event("contextrestored"));
      });
    await restore();
    await same("map", "after the loss");
    // A page that was frozen learns of the loss only after it is shown.
    await away();
    await back.evaluate(() => {
      window.show(true);
      window.lose();
      document.querySelector("#map").dispatchEvent(new Event("contextlost"));
    });
    await same("picture", "after a late loss");
    await restore();
    await same("map", "after a late loss");
    await back.close();
  });
  test("coastlines after a failed download", async () => {
    // One failed download is not final.
    const coast = await browser.newPage({ viewport: { width: 390, height: 844 } });
    let asked = 0;
    await coast.route("**/map_outlines.bin", (route) =>
      asked++ ? route.continue() : route.abort(),
    );
    await coast.goto(`${url}#grid=KO26&band=40m`);
    await shown(coast);
    await coast.click("#station");
    await coast.fill("#coords", "JO62");
    await coast.click("#settings .primary");
    await shown(coast);
    assert.equal(asked, 2);
    assert.deepEqual(errors, []);
    await coast.close();
  });
  test("weather nobody waited for", async () => {
    // A failed answer is not kept for the next visit to that time.
    const back = await browser.newPage({ viewport: { width: 390, height: 844 } });
    let asked = 0;
    let broken = true;
    await back.route("**/api/solar", async (route) => {
      asked++;
      if (broken) {
        await new Promise((r) => setTimeout(r, 300));
        return route.fulfill({ status: 503 });
      }
      const now = new Date();
      return route.fulfill({
        json: [{ "time-tag": now.toISOString().slice(0, 7), "predicted_f10.7": 135 }],
      });
    });
    await back.goto(`${url}#grid=KO26&band=40m&time=2026-12-20T12:00:00Z`);
    await shown(back);
    const move = (m) =>
      back.evaluate((m) => {
        const o = document.querySelector("#offset");
        o.value = m;
        o.dispatchEvent(new Event("input"));
      }, m);
    await move("-60");
    await back.waitForTimeout(150);
    await move("0");
    await shown(back);
    await back.waitForTimeout(400);
    broken = false;
    asked = 0;
    await move("-60");
    await back.waitForTimeout(200);
    await shown(back);
    assert.ok(asked > 0, "asks again");
    await back.close();
  });
  test("Es path button by keyboard", async () => {
    // The next press shows the next path.
    const es = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await es.route("**/api/ion/*", (route) => {
      const time = Number(route.request().url().split("/").at(-1));
      return route.fulfill({
        headers: { "X-Collected": String(time) },
        json: {
          time,
          cells: [
            { lat: 0, lon: 10, muf: 22 },
            { lat: 8, lon: 0, muf: 16 },
          ],
        },
      });
    });
    await es.goto(`${url}#grid=JJ00&to=JJ90&band=40m`);
    await shown(es);
    await es.check("#es");
    await es.waitForSelector("#esPath:visible");
    await es.focus("#esPath");
    const seen = [];
    for (let i = 0; i < 2; i++) {
      await es.keyboard.press("Enter");
      await shown(es);
      seen.push(await es.inputValue("#to"));
    }
    assert.equal(await es.evaluate(() => document.activeElement.id), "esPath");
    assert.notEqual(seen[0], seen[1]);
    await es.close();
  });
  test("late location", async () => {
    // What is typed counts, also when the location arrives later.
    const slow = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await slow.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = (success) => {
        window.resolveLocation = () => success({ coords: { latitude: 51.5, longitude: -0.1 } });
      };
    });
    await slow.goto(`${url}#grid=KO26&band=40m`);
    await shown(slow);
    await slow.click("#station");
    await slow.click("#locate");
    assert.equal(await slow.innerText("#locationHint"), "Locating…");
    await slow.fill("#coords", "JO62");
    await slow.evaluate(() => window.resolveLocation());
    assert.equal(await slow.inputValue("#coords"), "JO62");
    assert.notEqual(await slow.innerText("#locationHint"), "Locating…");
    await slow.close();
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
  test("remembered station", async () => {
    // A station is only stored while the box is ticked, and starts with the whole map.
    const visitor = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await visitor.goto(`${url}#grid=KO26&band=40m`);
    await shown(visitor);
    const zoom = () => visitor.getAttribute("#map", "data-resolution");
    await visitor.click("#plus");
    await visitor.click("#plus");
    await visitor.waitForSelector('#map[data-resolution="detail"]');
    await shown(visitor);
    const set = async (keep) => {
      await visitor.click("#station");
      await visitor.fill("#coords", "FN31PR");
      await visitor.setChecked("#remember", keep);
      await visitor.click("#settings .primary");
      return visitor.evaluate(() => localStorage.station);
    };
    assert.equal(await set(true), "FN31PR");
    await shown(visitor);
    assert.equal(await zoom(), "global");
    assert.equal(await set(false), undefined);
    await visitor.close();
  });
  test("beacons", async () => {
    // The beacon whose turn it is changes every ten seconds, without a new calculation.
    const turns = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    await turns.clock.install({ time: new Date("2026-12-26T12:02:15Z") });
    await turns.goto(`${url}#grid=KO26&band=20m`);
    await shown(turns);
    const globe = () => turns.evaluate(() => document.querySelector("#map").toDataURL());
    const bare = await globe();
    await turns.check("#beacons");
    const turn = () => turns.innerText("#beaconStatus");
    assert.match(await turn(), /^OH2B, 14\.100/);
    const first = await globe();
    assert.notEqual(first, bare);
    await turns.clock.runFor(10000);
    assert.match(await turn(), /^CS3B, 14\.100/);
    assert.notEqual(await globe(), first);
    // A click near a beacon selects exactly that place. CS3B lies 3835 km west and 1536 km south.
    const globeBox = await turns.locator("#map").boundingBox();
    const scale = (Math.min(globeBox.width, globeBox.height) / 2 - 36) / 20016;
    await turns.click("#map", {
      position: {
        x: globeBox.width / 2 - 3835 * scale + 6,
        y: globeBox.height / 2 + 1536 * scale + 5,
      },
    });
    await turns.waitForSelector("#path:visible");
    assert.match(await turns.innerText("#path"), /^IM12OR/);
    await turns.click("#b40");
    assert.equal(await turn(), "20–10 m only");
    await turns.click("#b20");
    await turns.locator("#offset").press("ArrowRight");
    assert.equal(await turn(), "Only at Now");
    await turns.close();
  });
  test("year", async () => {
    // The year on the selected path, for the tuned band.
    const planner = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await planner.clock.setFixedTime(new Date("2026-12-26T12:02:15Z"));
    // NOAA's forecast of the solar cycle, falling by one a month.
    await planner.route("**/api/solar", (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          Array.from({ length: 15 }, (_, i) => ({
            "time-tag": new Date(Date.UTC(2026, 10 + i)).toISOString().slice(0, 7),
            "predicted_f10.7": 122 - i,
          })),
        ),
      }),
    );
    await planner.goto(`${url}#grid=KO26&to=FN30&band=20m`);
    await planner.click("#yearly");
    const filled = (count) =>
      planner.waitForFunction(
        (count) => document.querySelectorAll("#matrix button:enabled").length === count,
        count,
        { timeout: 30000 },
      );
    await filled(288);
    assert.match(await planner.innerText("#chartTitle"), /20m/i);
    assert.match(
      await planner.innerText("#sample"),
      /^Middle of each month, SFI 110–121, NOAA forecast/,
    );
    assert.match(
      await planner.locator('#matrix [data-month="6"][data-hour="20"]').getAttribute("title"),
      /SFI 115$/,
    );
    const months = await planner.evaluate(() =>
      [...document.querySelectorAll("#matrix .row")].map((label) => label.textContent),
    );
    assert.deepEqual(months.slice(0, 3), ["UTC", "Dec", "Jan"]);
    assert.equal(months.length, 13);
    const support = (month, hour) =>
      planner.evaluate(
        ([month, hour]) =>
          Number(
            /Support ([\d.]+)/.exec(
              document.querySelector(`#matrix [data-month="${month}"][data-hour="${hour}"]`).title,
            )[1],
          ),
        [month, hour],
      );
    // 20 m over the North Atlantic closes on December nights and stays open on June evenings.
    assert.ok((await support(12, 2)) < 0.1);
    assert.ok((await support(6, 20)) > (await support(12, 20)) + 0.2);
    const tints = () =>
      planner.evaluate(() =>
        [...document.querySelectorAll("#matrix button")].map((c) => c.style.background).join(),
      );
    const twenty = await tints();
    await planner.click("#b40");
    assert.match(await planner.innerText("#chartTitle"), /40m/i);
    assert.equal(await planner.locator("#matrix button:enabled").count(), 288);
    assert.notEqual(await tints(), twenty);
    // It fits a phone without scrolling sideways.
    assert.ok(
      await planner.evaluate(() => {
        const { scrollWidth, clientWidth } = document.querySelector("#scroll");
        return scrollWidth <= clientWidth;
      }),
    );
    await planner.click("#daily");
    await filled(490);
    await planner.close();
  });
  test("chart unfolds", async () => {
    // Opening the chart makes the map shorter. It keeps its scale and the point in the middle.
    const tall = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    await tall.goto(`${url}#grid=KO26&band=40m`);
    await shown(tall);
    const plot = () => tall.locator("#map").boundingBox();
    const radius = () => tall.getAttribute("#map", "data-radius");
    const clickAt = async (x, y) => {
      const { width, height } = await plot();
      await tall.click("#map", { position: { x: width * x, y: height * y } });
      await tall.waitForSelector("#path:visible");
      return tall.innerText("#path");
    };
    const place = (path) => path.split(" ")[0].slice(0, 4);
    // The chart unfolds and folds. The map follows without changing its scale.
    const still = () => tall.waitForFunction(() => document.getAnimations().length === 0);
    const watch = (act) =>
      tall.evaluate(async (act) => {
        const chart = document.querySelector("#forecast");
        const canvas = document.querySelector("#map");
        const box = canvas.getBoundingClientRect();
        const at = {
          bubbles: true,
          pointerId: 1,
          clientX: box.left + box.width / 2,
          clientY: box.top + 200,
        };
        if (act === "open") {
          canvas.setPointerCapture = () => {};
          canvas.dispatchEvent(new PointerEvent("pointerdown", at));
          canvas.dispatchEvent(new PointerEvent("pointerup", at));
          delete canvas.setPointerCapture;
        } else document.querySelector("#dismiss").click();
        const heights = [];
        const scales = new Set();
        const until = performance.now() + 600;
        while (performance.now() < until) {
          await new Promise(requestAnimationFrame);
          heights.push(chart.offsetHeight);
          scales.add(canvas.dataset.radius);
        }
        return { heights, scales: [...scales] };
      }, act);
    const opened = await watch("open");
    // At least one height between open and closed. Slow machines draw only a few frames.
    assert.ok(new Set(opened.heights).size > 2);
    assert.deepEqual(
      opened.heights,
      opened.heights.toSorted((a, b) => a - b),
    );
    assert.equal(opened.scales.length, 1);
    const closed = await watch("close");
    assert.ok(new Set(closed.heights).size > 2);
    assert.equal(closed.heights.at(-1), 0);
    assert.deepEqual(closed.scales, opened.scales);
    assert.ok(await tall.locator("#forecast").isHidden());
    for (const zoomed of [false, true]) {
      if (zoomed) {
        await tall.click("#plus");
        await tall.waitForSelector('#map[data-resolution="detail"]');
        const { x, y, width, height } = await plot();
        await tall.mouse.move(x + width / 2, y + height / 2);
        await tall.mouse.down();
        await tall.mouse.move(x + width / 2 + 90, y + height / 2 - 120, { steps: 4 });
        await tall.mouse.up();
      }
      const before = { radius: await radius(), height: (await plot()).height };
      const middle = place(await clickAt(0.5, 0.5));
      await still();
      assert.ok((await plot()).height < before.height - 100);
      assert.equal(await radius(), before.radius);
      assert.equal(place(await clickAt(0.5, 0.5)), middle);
      await tall.click("#dismiss");
      await still();
      assert.equal(await radius(), before.radius);
    }
    // Pointing at a cell shows a long description, which must not make the chart taller.
    await clickAt(0.5, 0.5);
    await still();
    const settledHeight = (await plot()).height;
    await tall.waitForFunction(() => document.querySelector("#matrix button:enabled"));
    await tall.hover("#matrix button:enabled");
    assert.match(await tall.innerText("#sample"), /Support/);
    assert.equal((await plot()).height, settledHeight);
    await tall.click("#dismiss");
    await still();
    // A destination that would end up below the shorter map is moved into view.
    await tall.click("#home");
    // A click during the glide home would stop it halfway.
    await tall.waitForFunction(() => {
      const map = document.querySelector("#map");
      const whole = Math.min(map.clientWidth, map.clientHeight) / 2 - 36;
      return map.dataset.resolution === "global" && Math.abs(map.dataset.radius - whole) < 0.1;
    });
    const low = place(await clickAt(0.5, 0.93));
    await still();
    const { width, height } = await plot();
    let found = false;
    for (let up = 8; up < 60 && !found; up += 4) {
      await tall.click("#map", { position: { x: width / 2, y: height - up } });
      await tall.waitForSelector("#path:visible");
      found = place(await tall.innerText("#path")) === low;
    }
    assert.ok(found);
    await tall.close();
  });
  test("own station", async () => {
    // The map opens with the chance of being heard for a common station. The visitor's own details
    // stay in the browser. One switch turns the map and the chart.
    const mine = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await mine.goto(`${url}#grid=KO26&to=JO62&freq=7.074&time=2026-01-02T12:00:00Z`);
    await mine.waitForSelector("#path:visible");
    const readout = () => mine.innerText("#path");
    const pressed2 = () => mine.innerText('#modes [aria-pressed="true"]');
    const settledMap = async () => {
      await shown(mine);
      await mine.waitForFunction(
        () => document.querySelectorAll("#matrix button:enabled").length === 490,
      );
    };
    const look = () =>
      mine.evaluate(() => [
        document.querySelector("#map").toDataURL(),
        [...document.querySelectorAll("#matrix button")].map((c) => c.style.background).join(),
      ]);
    await settledMap();
    assert.equal(await pressed2(), "Being heard");
    assert.equal(await mine.innerText("#chanceStatus"), "Assumed 100 W, FT8");
    assert.match(await readout(), /FT8 at 100 W: heard /);
    const assumed = await look();
    await mine.click("#bySupport");
    await mine.waitForSelector("#path:visible");
    await settledMap();
    assert.equal(await pressed2(), "Path support");
    assert.equal(await mine.innerText("#low"), "Closed");
    assert.equal(await mine.innerText("#high"), "Open");
    const bySupport = await look();
    assert.ok(assumed.every((picture, i) => picture !== bySupport[i]));
    assert.ok(await mine.locator("#watts").isHidden());
    await mine.click("#gear summary");
    await mine.fill("#watts", "");
    await mine.click("#gear summary");
    // Without a power the switch leads to the field and waits for it.
    await mine.click("#byChance");
    assert.equal(await pressed2(), "Path support");
    assert.equal(await mine.evaluate(() => document.activeElement.id), "watts");
    await mine.fill("#watts", "1.5");
    await mine.waitForSelector("#path:visible");
    await settledMap();
    assert.equal(await pressed2(), "Being heard");
    assert.equal(await mine.innerText("#high"), "55%+");
    assert.match(await mine.innerText("#chartTitle"), /being heard/i);
    const byChance = await look();
    assert.ok(byChance.every((picture, i) => picture !== bySupport[i]));
    const cell2 = mine.locator('#matrix button[data-band="40"][data-hour="0"]');
    const share = async () => Number((await readout()).match(/heard about (\d+)%/)[1]);
    assert.match(await readout(), /FT8 at 1.5 W: heard about \d+%/);
    assert.ok((await cell2.getAttribute("title")).includes(`Heard about ${await share()}%`));
    const plainWire = await share();
    assert.ok(await mine.locator("#antennaHeight").isHidden());
    await mine.selectOption("#antenna", "wire");
    await mine.fill("#antennaHeight", "3");
    await mine.fill("#wireLength", "20");
    await mine.waitForSelector("#path:visible");
    await settledMap();
    assert.match(await mine.innerText("#chanceStatus"), /^1.5 W, FT8, -\d+ dB$/);
    assert.ok((await share()) < plainWire);
    // The chart follows at once, without a new calculation.
    assert.ok((await cell2.getAttribute("title")).includes(`Heard about ${await share()}%`));
    assert.ok(!mine.url().includes("1.5"));
    assert.ok(await mine.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await mine.reload();
    await mine.waitForSelector("#path:visible");
    await settledMap();
    assert.equal(await pressed2(), "Being heard");
    assert.ok((await share()) < plainWire);
    // The gain belongs to a path that has an estimate.
    const gain = (there) =>
      mine.waitForFunction(
        (there) => / dB$/.test(document.querySelector("#chanceStatus").textContent) === there,
        there,
        { timeout: 10000 },
      );
    await mine.click("#dismiss");
    await gain(false);
    for (const [place, there] of [
      ["JO62", true],
      ["KO16", false],
      ["JO62", true],
    ]) {
      await mine.click("#target");
      await mine.fill("#to", place);
      await mine.press("#to", "Enter");
      await mine.waitForFunction(
        (place) => document.querySelector("#path").textContent.startsWith(place),
        place,
      );
      await gain(there);
    }
    if (process.env.SHOT) await mine.screenshot({ path: process.env.SHOT, fullPage: true });
    await mine.click("#bySupport");
    await mine.waitForSelector("#path:visible");
    await settledMap();
    assert.deepEqual(await look(), bySupport);
    await mine.close();
  });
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
});
test("missing model", async () => {
  assert.deepEqual(errors, []);
  const torn = await browser.newPage();
  await torn.route("**/*.wasm", (route) => route.abort());
  await torn.goto(`${url}#grid=KO26&to=JO62&band=40m`);
  await torn.waitForFunction(
    () =>
      document.querySelector("#status").textContent === "Model failed to load" &&
      document.querySelector("#sample").textContent.includes("Reload the page"),
  );
  await torn.close();
  // The only errors this test expects.
  assert.deepEqual([...new Set(errors.splice(0))], ["Failed to fetch"]);
});
