import assert from "node:assert/strict";
import { test } from "node:test";
import { browser, shown, url } from "./setup.mjs";

export function layersTests() {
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
  test("old reports are not proof", async () => {
    const old = await browser.newPage({ viewport: { width: 390, height: 844 } });
    let down = false;
    await old.route("**/api/heard/*", (route) =>
      down
        ? route.fulfill({ status: 502 })
        : route.fulfill({ contentType: "text/csv", body: '7,"JO","KO",12\n' }),
    );
    await old.clock.install();
    await old.goto(`${url}#grid=KO26&to=JO62&band=40m`);
    const says = (there) =>
      old.waitForFunction(
        (there) => {
          const path = document.querySelector("#path").textContent;
          return path.includes("Support") && path.includes("WSPR now") === there;
        },
        there,
        { timeout: 15000, polling: 100 },
      );
    await old.clock.runFor(1000);
    await says(true);
    down = true;
    await old.clock.fastForward(35 * 60000);
    await old.clock.runFor(1000);
    await says(false);
    assert.equal(await old.locator("#matrix .proof").count(), 0);
    // The layer names the time of its reports, so it may keep them.
    await old.evaluate(() => document.querySelector("#heard").click());
    assert.match(await old.innerText("#heardStatus"), /^1 field, \d\d:\d\d–/);
    await old.close();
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
  test("reports do not wait for the map", async () => {
    const early = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    await early.addInitScript(() => localStorage.setItem("map.layer.aurora", "false"));
    await early.route("**/api/heard/*", (route) =>
      route.fulfill({ contentType: "text/csv", body: '7,"JO","KO",12\n' }),
    );
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    await early.route("**/api/aurora/*", async (route) => {
      await held;
      await route.fulfill({ status: 503 });
    });
    await early.goto(`${url}#grid=KO26&to=JO62&band=40m`);
    const cell = '#matrix button[data-band="40"][data-hour="0"]';
    await early.waitForSelector(`${cell}.proof`);
    await early.check("#aurora");
    const choose = async (grid) => {
      await early.click("#target");
      await early.fill("#to", grid);
      await early.press("#to", "Enter");
      await early.waitForSelector(`${cell}:enabled`);
      assert.equal(await early.isVisible("#path"), false);
      return early.getAttribute(cell, "title");
    };
    // No contacts within one field, and those of the path before say nothing about this one.
    assert.doesNotMatch(await choose("KO33"), /WSPR/);
    assert.match(await choose("JO50"), /WSPR now 10–29 pairs/);
    release();
    await shown(early);
    assert.match(await early.innerText("#path"), /WSPR now KO–JO: 10–29 pairs/);
    await early.close();
  });
  test("late reports reach a picture that is already open", async () => {
    const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    await page.route("**/api/heard/*", async (route) => {
      await held;
      await route.fulfill({ contentType: "text/csv", body: '7,"JO","KO",12\n' });
    });
    await page.goto(`${url}#grid=KO26&to=JO62&band=40m`);
    await shown(page);
    await page.click("#share");
    await page.click("#asImage");
    await page.waitForSelector("#saveImage:enabled");
    const picture = () =>
      page.evaluate(async () => {
        const blob = await (await fetch(document.querySelector("#card").src)).blob();
        const bytes = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
        return new Uint8Array(bytes).join();
      });
    const before = await picture();
    const pictures = await page.evaluateHandle(() => {
      const seen = [];
      new MutationObserver(() => seen.push(1)).observe(document.querySelector("#card"), {
        attributeFilter: ["src"],
      });
      return seen;
    });
    release();
    await page.waitForFunction(() => /WSPR/.test(document.querySelector("#path").textContent));
    await page.waitForSelector("#saveImage:enabled");
    assert.notEqual(await picture(), before);
    assert.equal(await pictures.evaluate((seen) => seen.length), 1);
    await page.close();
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
}
