import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";

const server = await preview({ preview: { host: "127.0.0.1", port: 4193, strictPort: true } });
const browser = await chromium.launch({
  headless: !process.env.HEADED,
  channel: process.env.CHROME_CHANNEL || undefined,
  args: process.env.GPU_FLAGS?.split(" ") ?? [],
});
const cases = {
  missing:
    'Object.defineProperty(navigator,"gpu",{value:undefined});AbortSignal.any=undefined;globalThis.OffscreenCanvas=undefined',
  rejected:
    'Object.defineProperty(navigator,"gpu",{value:{requestAdapter:()=>Promise.reject(Error("denied"))}});globalThis.OffscreenCanvas=undefined',
};
if (process.env.WEBGL)
  cases.delayed =
    'Object.defineProperty(navigator,"gpu",{value:{requestAdapter:()=>new Promise(resolve=>setTimeout(()=>resolve(null),2000))}})';
if (process.env.TEST_GPU)
  cases.hardware = `
const request=GPUAdapter.prototype.requestDevice
GPUAdapter.prototype.requestDevice=async function(...args){
 const device=await request.apply(this,args)
 globalThis.testDevice=device
 return device
}`;
try {
  for (const [name, setup] of Object.entries(cases)) {
    const page = await browser.newPage({ serviceWorkers: "block" });
    // 15 m closes at night, so these checks need the same daytime hour on every run.
    const now = new Date().setUTCHours(10, 0, 0, 0);
    await page.clock.setFixedTime(now);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "warning") console.log(msg.text());
    });
    await page.route("**/render-*.js", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: `Date.now=()=>${now};${setup};\n${await response.text()}`,
      });
    });
    await page.route("**/api/solar", async (route) => {
      // The graphics chip is ready before a slow answer and restarts the first map.
      if (name === "hardware") await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.fulfill({
        json: [{ "time-tag": new Date().toISOString().slice(0, 7), "predicted_f10.7": 135 }],
      });
    });
    let asked = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/api/solar")) asked++;
    });
    await page.addInitScript(() => {
      if (!localStorage.getItem("map.mode")) localStorage.setItem("map.mode", "support");
    });
    await page.goto("http://127.0.0.1:4193/#grid=KO26&band=40m");
    const ready = () =>
      page.waitForFunction(() =>
        document.querySelector("#status").textContent.match(/^(CCIR|No recent)/),
      );
    const renderer = () => page.textContent("#renderer");
    await ready();
    const worker = page.workers().find((w) => w.url().includes("render-"));
    assert.ok(worker);
    assert.equal(await page.textContent("#modelFlux"), "135");
    console.log(name, await renderer());
    if (name === "delayed") {
      await page.waitForFunction(() =>
        document.querySelector("#renderer").textContent.startsWith("WebGL 2"),
      );
      console.log("Upgrade", await renderer());
      // A chip that fails only at the larger drawing of a zoomed map gets one more chance.
      await worker.evaluate(() => {
        globalThis.losses = 0;
        const read = WebGL2RenderingContext.prototype.readPixels;
        WebGL2RenderingContext.prototype.readPixels = function (...args) {
          read.apply(this, args);
          if (Math.max(args[2], args[3]) <= 640) return;
          globalThis.losses++;
          this.getExtension("WEBGL_lose_context").loseContext();
        };
      });
      await page.click("#plus");
      const losses = () => worker.evaluate(() => globalThis.losses);
      while ((await losses()) < 2) await page.waitForTimeout(50);
      // Longer than the late WebGPU answer, so another restart would show.
      await page.waitForTimeout(3000);
      await ready();
      assert.match(await renderer(), /^Wasm/);
      assert.equal(await losses(), 2);
      await page.close();
      continue;
    }
    if (name === "hardware") {
      assert.equal(asked, 1);
      await page.click("#b30");
      await ready();
      assert.match(await renderer(), /^WebGPU, 640 × 640/);
      await page.click("#plus");
      await page.waitForSelector('#map[data-resolution="detail"]');
      await ready();
      assert.match(await renderer(), /^WebGPU, .*840/);
      // Going back to a view that was already drawn must not draw it again.
      await page.evaluate(() => {
        const watts = document.querySelector("#watts");
        watts.value = "20";
        watts.dispatchEvent(new Event("input"));
      });
      await worker.evaluate(() => {
        globalThis.draws = 0;
        const submit = GPUQueue.prototype.submit;
        GPUQueue.prototype.submit = function (...args) {
          globalThis.draws++;
          return submit.apply(this, args);
        };
      });
      const draws = async (mode) => {
        await worker.evaluate(() => {
          globalThis.draws = 0;
        });
        await page.click(`#${mode}`);
        await ready();
        return worker.evaluate(() => globalThis.draws);
      };
      assert.equal(await draws("byChance"), 2);
      assert.equal(await draws("bySupport"), 0);
      assert.equal(await draws("byChance"), 0);
      await draws("bySupport");
      // A phone may take the graphics chip away from a hidden page. The next map starts it again.
      await worker.evaluate(() => {
        globalThis.testDevice.destroy();
        globalThis.testDevice = undefined;
      });
      await page.click("#b40");
      while (!(await worker.evaluate(() => Boolean(globalThis.testDevice))))
        await page.waitForTimeout(50);
      await ready();
      await page.waitForFunction(
        () => document.querySelector("#renderer").textContent.startsWith("WebGPU"),
        null,
        { timeout: 10000 },
      );
      await ready();
      assert.equal(await page.textContent("#acceleration"), "");
      // Without a graphics chip to start, Wasm takes over.
      await worker.evaluate(() => {
        GPU.prototype.requestAdapter = async () => null;
        globalThis.OffscreenCanvas = undefined;
        globalThis.testDevice.destroy();
      });
      await page.click("#home");
      await ready();
      // What the graphics chip drew cannot be coloured by the chance any more.
      const brightest = () =>
        page.evaluate(() => {
          const map = document.querySelector("#map");
          const middle = [map.width / 2 - 40, map.height / 2 - 40, 80, 80];
          const { data } = map.getContext("2d").getImageData(...middle);
          let green = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i + 1] - data[i] > 60) green++;
          return green;
        });
      await page.evaluate(() => {
        for (const [id, value] of Object.entries({ txMode: "SSB", watts: "0.001" })) {
          const field = document.querySelector(`#${id}`);
          field.value = value;
          field.dispatchEvent(new Event("input"));
        }
      });
      await page.click("#b30");
      await ready();
      assert.ok((await brightest()) > 100);
      await page.click("#byChance");
      await ready();
      assert.ok((await brightest()) < 100);
      await page.click("#bySupport");
      await ready();
    }
    await page.click("#b15");
    await ready();
    assert.equal(await renderer(), "Wasm, 320 × 320");
    await page.click("#plus");
    await page.waitForSelector('#map[data-resolution="detail"]');
    await ready();
    assert.match(await renderer(), /^Wasm, .*420/);
    // Every pan uses the whole map, so it stays while the parts come and go.
    await worker.evaluate(() => {
      globalThis.sizes = [];
      const post = globalThis.postMessage.bind(globalThis);
      globalThis.postMessage = (frame, options) => {
        if (frame.pixels) sizes.push(frame.size);
        post(frame, options);
      };
    });
    const area = await page.locator("#map").boundingBox();
    const [x, y] = [area.x + area.width / 2, area.y + area.height / 2];
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 10 * i);
      await page.mouse.up();
      await page.waitForTimeout(150);
      await ready();
    }
    const sizes = await worker.evaluate(() => globalThis.sizes);
    assert.ok(sizes.length >= 12 && !sizes.includes(80), `${sizes}`);
    // The rough preview is coloured by the chance of being heard too. For 1 mW of SSB that is
    // nearly nothing, while path support is strong.
    await page.click("#home");
    await page.waitForSelector('#map[data-resolution="global"]');
    await ready();
    await worker.evaluate(() => {
      globalThis.drawn = [];
      const post = globalThis.postMessage.bind(globalThis);
      globalThis.postMessage = (frame, options) => {
        if (frame.pixels)
          drawn.push({
            size: frame.size,
            most: frame.pixels.reduce(
              (most, value, i) => (i % 4 ? most : Math.max(most, value)),
              0,
            ),
          });
        post(frame, options);
      };
    });
    const later = async (minutes) => {
      await worker.evaluate(() => drawn.splice(0));
      await page.evaluate((minutes) => {
        const slider = document.querySelector("#offset");
        slider.value = String(minutes);
        slider.dispatchEvent(new Event("input"));
      }, minutes);
      await ready();
      return worker.evaluate(() => drawn);
    };
    const support = await later(60);
    assert.deepEqual(
      support.map(({ size }) => size),
      [80, 320],
    );
    assert.ok(
      support.every(({ most }) => most > 200),
      JSON.stringify(support),
    );
    // Sporadic E only adds circles, so the finished map stays.
    await worker.evaluate(() => drawn.splice(0));
    await page.evaluate(() => document.querySelector("#es").click());
    await ready();
    assert.deepEqual(await worker.evaluate(() => drawn.map(({ size }) => size)), [320]);
    await page.evaluate(() => {
      document.querySelector("#byChance").click();
      for (const [id, value] of [
        ["txMode", "SSB"],
        ["watts", "0.001"],
      ]) {
        const field = document.querySelector(`#${id}`);
        field.value = value;
        field.dispatchEvent(new Event("input"));
      }
    });
    await ready();
    const heard = await later(120);
    assert.deepEqual(
      heard.map(({ size }) => size),
      [80, 320],
    );
    assert.ok(
      heard.every(({ most }) => most < 60),
      JSON.stringify(heard),
    );
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
  server.httpServer.close();
}
