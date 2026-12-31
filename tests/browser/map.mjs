import assert from "node:assert/strict";
import { test } from "node:test";
import { browser, errors, shown, url } from "./setup.mjs";

export function mapTests() {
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
  test("too close to estimate", async () => {
    // Within 200 km there is no chance of being heard, so the map does not pretend to know it.
    // The South Pacific has no coastlines to disturb the count.
    const sea = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    await sea.goto(`${url}#grid=CE75&band=40m`);
    await shown(sea);
    await sea.uncheck("#rings");
    for (let i = 0; i < 12; i++) await sea.click("#plus");
    await sea.waitForTimeout(500);
    await shown(sea);
    // Jumps in brightness along a line from `from` to `to` kilometres north of the station.
    const jumps = (from, to) =>
      sea.evaluate(
        ([from, to]) => {
          const map = document.querySelector("#map");
          const km = Number(map.dataset.radius) / 20015;
          const { width, height } = map;
          const top = Math.round(height / 2 - to * km);
          const tall = Math.round((to - from) * km);
          const { data } = map.getContext("2d").getImageData(width / 2, top, 1, tall);
          let count = 0;
          for (let i = 4; i < data.length; i += 4)
            if (Math.abs(data[i + 1] - data[i - 3]) > 8) count++;
          return count;
        },
        [from, to],
      );
    assert.ok((await jumps(50, 190)) >= 6);
    assert.equal(await jumps(210, 300), 0);
    await sea.click("#bySupport");
    await shown(sea);
    assert.equal(await jumps(50, 190), 0);
    await sea.click("#byChance");
    await shown(sea);
    await sea.uncheck("#support");
    assert.equal(await jumps(50, 190), 0);
    await sea.close();
  });
  test("a second finger takes over from a drag", async () => {
    const touch = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await touch.addInitScript(() => localStorage.setItem("map.zoom", "4"));
    await touch.goto(`${url}#grid=KO26&band=40m`);
    await shown(touch);
    const [before, after] = await touch.evaluate(() => {
      const map = document.querySelector("#map");
      map.setPointerCapture = () => {};
      const send = (type, pointerId, x) =>
        map.dispatchEvent(new PointerEvent(type, { pointerId, clientX: x, clientY: 300 }));
      const size = () => Number(map.dataset.radius);
      send("pointerdown", 1, 100);
      send("pointermove", 1, 200);
      send("pointerdown", 2, 300);
      const before = size();
      send("pointermove", 1, 201);
      return [before, size()];
    });
    // The gap shrinks from 100 to 99 pixels.
    assert.ok(Math.abs(after / before - 0.99) < 0.001, `${after / before}`);
    await touch.close();
  });
  test("controls leave the station and each other free", async () => {
    // With the longest path: sporadic E and WSPR reports.
    const check = async (width, height) => {
      const tight = await browser.newPage({ viewport: { width, height } });
      await tight.route("**/api/ion/*", (route) => {
        const time = Number(route.request().url().split("/").at(-1));
        return route.fulfill({
          headers: { "X-Collected": String(time) },
          json: { time, cells: [{ lat: 0, lon: 10, muf: 22 }] },
        });
      });
      await tight.route("**/api/heard/*", (route) =>
        route.fulfill({ contentType: "text/csv", body: '7,"JJ","KJ",12\n' }),
      );
      await tight.addInitScript(() => localStorage.setItem("map.layer.es", "true"));
      await tight.goto(`${url}#grid=JJ00&to=KJ00&band=40m`);
      await tight.waitForSelector("#esPath:visible");
      await tight.waitForFunction(() => /WSPR/.test(document.querySelector("#path").textContent));
      const overlaps = () =>
        tight.evaluate(() => {
          const box = (id) => document.querySelector(id).getBoundingClientRect();
          const plot = box("#plot");
          const [x, y] = [plot.x + plot.width / 2, plot.y + plot.height / 2];
          const parts = { station: { left: x - 9, right: x + 9, top: y - 9, bottom: y + 9 } };
          for (const id of [".zoom", "#esPath", "#modes", ".legend", "#path", "#status"])
            parts[id] = box(id);
          const all = Object.entries(parts);
          const outside = ({ left, right, top, bottom }) =>
            left < plot.left || right > plot.right || top < plot.top || bottom > plot.bottom;
          return all.flatMap(([id, a], i) => [
            ...(outside(a) ? [`${id} is cut off`] : []),
            ...all
              .slice(i + 1)
              .filter(
                ([, b]) =>
                  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom,
              )
              .map(([other]) => `${other} covers ${id}`),
          ]);
        });
      // The chart may still be opening.
      await tight.waitForTimeout(500);
      assert.deepEqual(await overlaps(), [], `${width} × ${height}`);
      await tight.close();
    };
    const sizes = [
      [320, 568],
      [390, 844],
      [600, 320],
      [768, 1024],
      [801, 520],
      [844, 390],
      [1024, 600],
      [1366, 768],
    ];
    await Promise.all(sizes.map(([width, height]) => check(width, height)));
  });
  test("tuning does not redraw a map without marks", async () => {
    const page = await browser.newPage();
    await page.goto(`${url}#grid=KO26&band=40m`);
    await shown(page);
    const redraws = (id) =>
      page.evaluate((id) => {
        const map = document.querySelector("#map");
        const { get, set } = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "width");
        let count = 0;
        Object.defineProperty(map, "width", {
          configurable: true,
          get,
          set(value) {
            count++;
            set.call(this, value);
          },
        });
        const dial = document.querySelector(id);
        for (let i = 0; i < 20; i++) {
          dial.value = 7 + i / 10;
          dial.dispatchEvent(new Event("input"));
        }
        delete map.width;
        return count;
      }, id);
    assert.equal(await redraws("#dial"), 0);
    // The beacons have their own frequencies.
    await page.check("#beacons");
    assert.ok((await redraws("#dial")) > 0);
    await page.uncheck("#beacons");
    assert.equal(await redraws("#dial"), 0);
    await page.close();
  });
  test("status beside the scale", async () => {
    const narrow = await browser.newPage();
    for (const [width, height] of [
      [320, 568],
      [600, 320],
      [801, 520],
      [1300, 900],
    ]) {
      await narrow.setViewportSize({ width, height });
      await narrow.goto(`${url}#grid=KO26&band=40m`);
      await shown(narrow);
      for (const mode of ["#bySupport", "#byChance"]) {
        await narrow.click(mode);
        await shown(narrow);
        const clear = await narrow.evaluate(() => {
          const status = document.querySelector("#status");
          // The longest usual one.
          status.textContent = "No recent data, typical conditions";
          const box = (part) => part.getBoundingClientRect();
          return box(status).left - box(document.querySelector(".legend")).right;
        });
        assert.ok(clear >= 4, `${width} × ${height}, ${mode}: ${clear}`);
      }
    }
    await narrow.close();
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
}
