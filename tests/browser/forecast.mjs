import assert from "node:assert/strict";
import { test } from "node:test";
import { browser, shown, url } from "./setup.mjs";

export function forecastTests() {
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
    // On a phone the focused cell stays in sight, although the map shows another hour.
    await keys.setViewportSize({ width: 390, height: 844 });
    const late = '#matrix [data-band="20"][data-hour="23"]';
    await keys.focus(late);
    await keys.clock.runFor(301000);
    await complete();
    await keys.clock.runFor(1000);
    const [cell, frame] = await keys.evaluate(
      (id) =>
        [document.activeElement, document.querySelector("#scroll")].map((part) => {
          const { left, right } = part.getBoundingClientRect();
          return { left, right, right_id: part.matches(id) };
        }),
      late,
    );
    assert.ok(cell.right_id);
    assert.ok(cell.left >= frame.left + 42 && cell.right <= frame.right, JSON.stringify(cell));
    await keys.close();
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
    const june = planner.locator('#matrix [data-month="6"][data-hour="2"]');
    await june.focus();
    const before = await planner.innerText("#sample");
    assert.equal(before, await june.getAttribute("title"));
    await planner.click("#b40");
    // The description belonged to the other band.
    assert.notEqual(await planner.innerText("#sample"), before);
    assert.match(await planner.innerText("#sample"), /^Middle of each month/);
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
}
