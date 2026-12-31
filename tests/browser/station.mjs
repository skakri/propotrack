import assert from "node:assert/strict";
import { test } from "node:test";
import { browser, picture, shown, unanswered, url } from "./setup.mjs";

export function stationTests() {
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
  test("another tab keeps its own colours", async () => {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const first = await context.newPage();
    await first.addInitScript(() => {
      window.shades = [];
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (job, ...args) {
        if (job.mhz) window.shades.push(Boolean(job.shade));
        return send.call(this, job, ...args);
      };
    });
    await first.goto(`${url}#grid=KO26&to=JO62&band=40m`);
    await shown(first);
    const second = await context.newPage();
    await second.goto(`${url}#grid=KO26&to=JO62&band=40m`);
    await shown(second);
    await second.click("#bySupport");
    await shown(second);
    await first.click("#b20");
    await shown(first);
    assert.equal(await first.evaluate(() => window.shades.at(-1)), true);
    assert.equal(await first.innerText("#high"), "55%+");
    assert.equal(await first.textContent("#chartTitle"), "Being heard");
    assert.equal(await first.getAttribute("#byChance", "aria-pressed"), "true");
    // The next visit opens as the last choice.
    await first.reload();
    await shown(first);
    assert.equal(await first.evaluate(() => window.shades.at(-1)), false);
    assert.equal(await first.innerText("#high"), "Open");
    await context.close();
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
  test("closing the station window undoes what was not set", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = (success) => {
        window.resolveLocation = () => success({ coords: { latitude: 51.5, longitude: -0.1 } });
      };
    });
    await page.goto(`${url}#grid=KO26&band=40m`);
    await shown(page);
    await page.click("#station");
    const before = await page.inputValue("#coords");
    await page.click("#locate");
    await page.keyboard.press("Escape");
    // The answer comes after the visitor gave up on it.
    await page.evaluate(() => window.resolveLocation());
    assert.equal(await page.evaluate(() => localStorage.lastGpsGrid), undefined);
    await page.click("#station");
    assert.equal(await page.inputValue("#coords"), before);
    await page.fill("#coords", "JO62");
    await page.check("#remember");
    await page.keyboard.press("Escape");
    await page.click("#station");
    assert.equal(await page.inputValue("#coords"), before);
    assert.equal(await page.isChecked("#remember"), false);
    assert.equal(await page.innerText("#locationHint"), "Location stays in your browser.");
    // Set, it stays.
    await page.click("#locate");
    await page.evaluate(() => window.resolveLocation());
    await page.check("#remember");
    await page.click("#settings .primary");
    assert.equal(await page.innerText("#locator"), "IO91WM");
    await page.click("#station");
    assert.equal(await page.inputValue("#coords"), "51.50000, -0.10000");
    assert.ok(await page.isChecked("#remember"));
    await page.close();
  });
  test("a late location cannot slip into a shared picture", async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      serviceWorkers: "block",
    });
    await context.addInitScript(() => {
      if (!localStorage.lastGpsGrid) localStorage.lastGpsGrid = "KO26MM";
      navigator.geolocation.getCurrentPosition = (success) => {
        window.resolveLocation = (latitude, longitude) =>
          success({ coords: { latitude, longitude } });
      };
    });
    const moves = {
      station: () => window.resolveLocation(51.5, -0.1),
      link: () => {
        location.hash = "#grid=IO91WM&band=20m";
      },
    };
    for (const [name, move] of Object.entries(moves))
      for (const ready of [true, false]) {
        const label = `${name}, picture ${ready ? "ready" : "on its way"}`;
        const tab = await context.newPage();
        await tab.goto(url);
        await tab.evaluate(() => {
          localStorage.lastGpsGrid = "KO26MM";
        });
        await tab.reload();
        await shown(tab);
        assert.equal(await tab.innerText("#locator"), "KO26MM");
        await tab.click("#share");
        // The same station again changes nothing.
        await tab.evaluate(() => window.resolveLocation(56.52, 25.04));
        assert.ok(await tab.isVisible("#sharing"), label);
        const usable = () => tab.waitForSelector("#saveImage:enabled");
        // The picture contains the logo, so it waits for the file.
        let release = () => {};
        const logo = new Promise((resolve) => {
          release = resolve;
        });
        if (ready) release();
        await tab.route("**/logo.svg", (route) => logo.then(() => route.continue()));
        await tab.click("#asImage");
        if (ready) await usable();
        await tab.evaluate(move);
        release();
        await tab.waitForFunction(
          () => document.querySelector("#locator").textContent === "IO91WM",
        );
        await shown(tab);
        await tab.waitForTimeout(300);
        assert.ok(await tab.isHidden("#sharing"), label);
        assert.ok(await tab.isDisabled("#saveImage"), label);
        assert.equal(await tab.isVisible("#notice"), name === "station", label);
        // Opened again it shares the new station everywhere.
        await tab.click("#share");
        await usable();
        assert.match(await tab.innerText("#summary"), /^IO91WM/);
        const download = tab.waitForEvent("download");
        await tab.click("#saveImage");
        assert.match((await download).suggestedFilename(), /^propotrack-IO91WM-/);
        await tab.click("#asLink");
        await tab.close();
      }
    await context.close();
  });
  test("settings that cannot be saved still work", async () => {
    const full = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await full.addInitScript(() => {
      Storage.prototype.setItem = Storage.prototype.removeItem = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
      navigator.geolocation.getCurrentPosition = (success) => {
        window.resolveLocation = () => success({ coords: { latitude: 51.5, longitude: -0.1 } });
      };
      window.jobs = [];
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (job, ...args) {
        if (job.mhz) window.jobs.push(job);
        return send.call(this, job, ...args);
      };
    });
    await full.goto(url);
    await full.evaluate(() => window.resolveLocation());
    await shown(full);
    assert.equal(await full.innerText("#locator"), "IO91WM");
    const last = () => full.evaluate(() => window.jobs.at(-1));
    await full.click("#b15");
    await shown(full);
    assert.equal((await last()).mhz, 21.074);
    await full.check("#es");
    await shown(full);
    assert.equal((await last()).es, true);
    await full.click("#map", { position: { x: 120, y: 120 } });
    await full.waitForSelector("#path:visible");
    await full.click("#bySupport");
    await shown(full);
    assert.equal((await last()).shade, undefined);
    await full.close();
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
    // Unchanged, a grid of four letters stays one.
    await visitor.click("#station");
    await visitor.check("#remember");
    await visitor.click("#settings .primary");
    assert.equal(await visitor.evaluate(() => localStorage.station), "KO26");
    await visitor.goto("about:blank");
    await visitor.goto(url);
    await shown(visitor);
    await visitor.click("#share");
    assert.match(await visitor.inputValue("#permalink"), /#grid=KO26&/);
    await visitor.keyboard.press("Escape");
    assert.equal(await set(true), "FN31PR");
    await shown(visitor);
    assert.equal(await zoom(), "global");
    assert.equal(await set(false), undefined);
    await visitor.close();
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
  test("a destination on the edge of a grid square has one name", async () => {
    const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    await page.route("**/api/heard/*", (route) =>
      route.fulfill({ contentType: "text/csv", body: '7,"FN","KO",12\n' }),
    );
    await page.goto(`${url}#grid=KO26&band=40m`);
    await shown(page);
    await page.click("#target");
    await page.fill("#to", "40,-80");
    await page.press("#to", "Enter");
    await page.waitForFunction(() => /WSPR/.test(document.querySelector("#path").textContent));
    assert.equal(await page.inputValue("#to"), "FN00AA");
    const path = await page.innerText("#path");
    assert.match(path, /^FN00AA, /);
    assert.match(path, /WSPR now KO–FN: 10–29 pairs/);
    await page.click("#share");
    assert.match(await page.inputValue("#permalink"), /to=FN00AA&/);
    await page.close();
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
}
