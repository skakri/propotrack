import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 4192, strictPort: true } });
await server.listen();
const browser = await chromium.launch({
  headless: !process.env.HEADED,
  channel: process.env.CHROME_CHANNEL || undefined,
  args: process.env.GPU_FLAGS?.split(" ") ?? [],
});
try {
  const page = await browser.newPage();
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().includes("404"))
      console.error(msg.text().slice(0, 1600));
  });
  await page.goto("http://127.0.0.1:4192/sources.txt");
  const results = await page.evaluate(async (webgl) => {
    const { default: init, Engine } = await import("/pkg/propotrack.js");
    const { GpuRaster } = await import("/web/gpu.ts");
    await init();
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter && !webgl) throw Error("No WebGPU adapter for parity tests");
    const start = performance.now();
    const gpu = webgl
      ? (await import("/web/webgl.ts")).GlRaster.create()
      : await GpuRaster.create(adapter);
    if (!gpu) throw Error("No hardware WebGL 2 adapter");
    const compile = performance.now() - start;
    const rows = [];
    for (const [size, mhz, month, lat, lon, kp] of [
      [80, 7.074, 12, 56.95, 24.1, 2],
      [320, 7.074, 12, 56.95, 24.1, 2],
      [420, 7.074, 12, 56.95, 24.1, 2],
      [640, 7.074, 12, 56.95, 24.1, 2],
      [840, 7.074, 12, 56.95, 24.1, 2],
      [125, 3.573, 1, -32, 145, 8],
      [128, 21.074, 6, 74, -160, 6],
      [129, 14.074, 9, 0, 0, 4],
      [97, 28.074, 3, -80, -170, 7],
    ]) {
      const width = size,
        height = size === 125 ? 89 : size;
      const view =
        size === 420 || size === 840
          ? { left: -0.3, top: -0.4, width: 0.8, height: 0.8 }
          : size === 125
            ? { left: -0.87, top: -0.4, width: 1.55, height: 0.9 }
            : undefined;
      const window = view
        ? new Float64Array([view.left, view.top, view.width, view.height, height])
        : new Float64Array();
      const drap =
        kp > 4 ? Float32Array.from({ length: 8100 }, (_, i) => (i % 90) / 10) : new Float32Array();
      const oval =
        kp > 4 ? Uint8Array.from({ length: 360 * 181 }, (_, i) => i % 100) : new Uint8Array();
      const time = Date.UTC(2026, month - 1, 20, 8);
      const engine = new Engine(lat, lon, month, time, 120, kp, drap);
      // A strong regional correction gives the GPU a sharper F2 grid to interpolate.
      const none = new Float32Array();
      const region = new Float64Array([lat, lon, 9, 3.4]);
      if (kp > 4) engine.assimilate(1, time, none, none, time, region);
      const t0 = performance.now();
      const reference = engine.rows(mhz, width, 0, height, oval, window);
      const wasm = Math.round(performance.now() - t0);
      const times = [];
      let result;
      for (let n = 0; n < 4; n++) {
        const start = performance.now();
        result = await gpu.render({ engine, mhz, drap, oval, width, height, view });
        times.push(+(performance.now() - start).toFixed(2));
      }
      const errors = [0, 0, 0, 0],
        max = [0, 0, 0, 0];
      let bad = 0;
      for (let i = 0; i < reference.length; i++) {
        const delta = Math.abs(result[i] - reference[i]);
        errors[i % 4] += delta;
        max[i % 4] = Math.max(max[i % 4], delta);
        if (i % 4 === 0 && delta > 4) bad++;
      }
      rows.push({
        width,
        height,
        mhz,
        wasm,
        gpu: times.slice(1).sort((a, b) => a - b)[1],
        first: times[0],
        mean: errors.map((v) => +(v / width / height).toFixed(4)),
        max,
        bad,
      });
      engine.free();
    }
    gpu.close();
    return {
      adapter: webgl ? "WebGL 2" : [adapter.info.vendor, adapter.info.architecture],
      compile,
      rows,
    };
  }, Boolean(process.env.WEBGL));
  console.log(JSON.stringify(results));
  for (const row of results.rows) {
    assert.equal(row.max[3], 0);
    assert.ok(row.mean[1] < 0.5 && row.mean[2] < 0.5);
    assert.ok(row.mean[0] < 0.5 && row.bad < row.width * row.height * 0.005);
  }
} finally {
  await browser.close();
  await server.close();
}
