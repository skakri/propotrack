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
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "warning") console.log(msg.text());
    });
    await page.route("**/render-*.js", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: `${setup};\n${await response.text()}` });
    });
    await page.route("**/api/solar", (route) =>
      route.fulfill({
        json: [{ "time-tag": new Date().toISOString().slice(0, 7), "predicted_f10.7": 135 }],
      }),
    );
    await page.goto("http://127.0.0.1:4193/#grid=KO26&band=40m");
    const ready = () =>
      page.waitForFunction(() => document.querySelector("#status").textContent.startsWith("CCIR"));
    const renderer = () => page.textContent("#renderer");
    await ready();
    const worker = page.workers().find((w) => w.url().includes("render-"));
    assert.ok(worker);
    assert.equal(await page.textContent("#flux"), "135");
    console.log(name, await renderer());
    if (name === "delayed") {
      await page.waitForFunction(() =>
        document.querySelector("#renderer").textContent.startsWith("WebGL 2"),
      );
      console.log("Upgrade", await renderer());
      await page.close();
      continue;
    }
    if (name === "hardware") {
      await page.click("#b30");
      await ready();
      assert.match(await renderer(), /^WebGPU · 640 × 640/);
      await page.click("#plus");
      await page.waitForSelector('#map[data-resolution="detail"]');
      await ready();
      assert.match(await renderer(), /^WebGPU · .*840/);
      await worker.evaluate(() => globalThis.testDevice.destroy());
      await page.click("#home");
      await ready();
    }
    await page.click("#b15");
    await ready();
    assert.equal(await renderer(), "Wasm · 320 × 320");
    await page.click("#plus");
    await page.waitForSelector('#map[data-resolution="detail"]');
    await ready();
    assert.match(await renderer(), /^Wasm · .*420/);
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
  server.httpServer.close();
}
