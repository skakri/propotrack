// Opens the built map without a connection, with old data and across a new release.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname } from "node:path";
import { chromium } from "playwright";

const hour = 3600000;
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
const month = (i) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i)).toISOString().slice(0, 7);
};
const api = {
  kp: () =>
    Array.from({ length: 48 }, (_, i) => ({
      time_tag: new Date((Math.floor(Date.now() / 10800000) - 24 + i) * 10800000)
        .toISOString()
        .slice(0, 19),
      kp: 2,
      observed: "predicted",
    })),
  solar: () => [-1, 0, 1].map((i) => ({ "time-tag": month(i), "predicted_f10.7": 135 })),
  ion: (slot) => ({
    time: Number(slot),
    flux: Array.from({ length: 168 }, (_, i) => [slot / 1000 - (167 - i) * 3600, 82]),
    regions: [{ lat: 55, lon: 20, fo: 5, m: 3 }],
    cells: [],
  }),
  flux: () => ({ measured: [[Date.now() - 3 * hour, 111]] }),
};
let failing = false;
// What the server does to a request for the page itself.
let page = (body) => body;
let release = (body) => body;
let down = false;
const server = createServer(async (request, response) => {
  if (down) return request.destroy();
  const { pathname } = new URL(request.url, "http://localhost");
  const [, name, slot] = /^\/api\/(\w+)\/?(\d*)$/.exec(pathname) ?? [];
  if (name) {
    if (!api[name] || failing) return response.writeHead(404).end();
    return response
      .writeHead(200, { "X-Collected": slot || String(Date.now()) })
      .end(JSON.stringify(api[name](slot)));
  }
  try {
    let body = readFileSync(`dist${pathname === "/" ? "/index.html" : pathname}`);
    if (pathname === "/sw.js") body = release(String(body));
    if (pathname === "/") body = await page(String(body));
    const type = types[extname(pathname) || ".html"] ?? "application/octet-stream";
    response.writeHead(body ? 200 : 503, { "Content-Type": type }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(4174, "127.0.0.1", resolve));
const url = "http://127.0.0.1:4174/";
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
try {
  const context = await browser.newContext();
  const tab = await context.newPage();
  const errors = [];
  tab.on("pageerror", (error) => errors.push(error.message));
  const status = (start) =>
    tab.waitForFunction(
      (start) => document.querySelector("#status").textContent.startsWith(start),
      start,
      { timeout: 15000 },
    );
  const read = (id) => tab.textContent(`#${id}`);
  const connect = async (online) => {
    down = !online;
    await context.setOffline(!online);
  };
  // Chrome forgets the emulated state in navigator.onLine when a service worker answers a
  // navigation. Switch it again, with the server still down.
  const open = async (go) => {
    await go();
    await context.setOffline(false);
    await context.setOffline(true);
  };
  // Make everything the browser saved look older.
  const age = (ms) =>
    tab.evaluate(
      (ms) =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open("keyval-store");
          open.onsuccess = () => {
            const edit = open.result.transaction("keyval", "readwrite");
            const store = edit.objectStore("keyval");
            store.openCursor().onsuccess = ({ target: { result: cursor } }) => {
              if (!cursor) return;
              if (/^ion\d/.test(cursor.key)) cursor.delete();
              if (cursor.key === "ionosphere") {
                const { time, flux, ...rest } = cursor.value;
                const older = flux.map(([at, sfi]) => [at - ms / 1000, sfi]);
                cursor.update({ ...rest, time: time - ms, flux: older });
              }
              cursor.continue();
            };
            edit.oncomplete = () => {
              open.result.close();
              resolve();
            };
            edit.onerror = reject;
          };
        }),
      ms,
    );

  await tab.goto(`${url}#grid=KO26&band=40m`);
  await status("CCIR");
  await tab.evaluate(() => navigator.serviceWorker.ready);

  // A place never opened before works too, because the model runs here.
  await connect(false);
  await open(() => tab.goto(`${url}?grid=QF56&band=20m`));
  await status("Offline, data ");
  assert.equal(await read("locator"), "QF56");
  assert.equal(await read("mode"), "Saved data");
  assert.deepEqual([await read("modelFlux"), await read("kp")], ["82", "2.00"]);
  // The label follows the connection without a reload.
  await connect(true);
  await status("CCIR");
  assert.equal(await read("mode"), "Current");
  await connect(false);
  await status("Offline, data ");

  // Two hours later the measured flux still beats the monthly prediction.
  await age(2 * hour);
  await open(() => tab.reload());
  await status("Offline, data ");
  assert.deepEqual([await read("modelFlux"), await read("modelFluxSource")], ["82", "Effective"]);
  await age(80 * hour);
  await open(() => tab.reload());
  await status("Offline, typical conditions");
  assert.deepEqual([await read("modelFlux"), await read("modelFluxSource")], ["135", "Forecast"]);

  // A new release shows at once and then replaces the saved copy.
  await connect(true);
  page = (body) => body.replace(/<title>/, "<title>Next ");
  release = (body) => body.replace(/version = "/, 'version = "next-');
  await tab.reload();
  assert.match(await tab.title(), /^Next /);
  // waitForFunction would not wait for a promise.
  const copies = () => tab.evaluate(() => caches.keys());
  for (let i = 0; i < 50 && !/^next-\w+$/.test(String(await copies())); i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.match(String(await copies()), /^next-\w+$/);
  await connect(false);
  await tab.reload();
  assert.match(await tab.title(), /^Next /);

  // A broken or very slow server falls back to the saved copy.
  await connect(true);
  page = () => "";
  await tab.reload();
  assert.match(await tab.title(), /^Next /);
  page = (body) => new Promise((resolve) => setTimeout(resolve, 7000, body));
  const start = Date.now();
  await tab.reload({ waitUntil: "commit" });
  assert.ok(Date.now() - start < 6000);
  await status("CCIR");
  assert.deepEqual(errors, []);

  // After an outage everything that is missing is asked for at once, also for a fixed time.
  failing = true;
  const time = new Date(Math.floor(Date.now() / hour) * hour - hour).toISOString();
  for (const link of ["&to=FN31PR", `&to=FN31PR&time=${time}`]) {
    const outage = await browser.newContext({ serviceWorkers: "block" });
    const page = await outage.newPage();
    await page.goto(`${url}#grid=KO26&band=40m${link}`);
    const shows = (id, value) =>
      page.waitForFunction(
        ([id, value]) => document.getElementById(id).textContent === value,
        [id, value],
        { timeout: 15000 },
      );
    await shows("modelFluxSource", "Assumed");
    await outage.setOffline(true);
    failing = false;
    await outage.setOffline(false);
    await shows("modelFluxSource", "Effective");
    await shows("kp", "2.00");
    if (!link.includes("time")) await shows("flux", "111");
    // The chart uses what the map uses.
    await page.waitForFunction(
      () => / flux used 82,/.test(document.querySelector('[data-band="40"][data-hour="0"]').title),
      null,
      { timeout: 15000 },
    );
    await outage.close();
    failing = true;
  }
  const planner = await browser.newContext({ serviceWorkers: "block" });
  const year = await planner.newPage();
  await year.goto(`${url}#grid=KO26&to=FN31PR&band=40m&time=${time}`);
  await year.click("#yearly");
  const says = (words) =>
    year.waitForFunction(
      (words) => document.querySelector("#sample").textContent.includes(words),
      words,
      { timeout: 15000 },
    );
  await says("SFI 120 assumed");
  await planner.setOffline(true);
  failing = false;
  await planner.setOffline(false);
  await says("SFI 135–135, NOAA forecast");
  console.log("offline ok");
} finally {
  await browser.close();
  server.close();
  server.closeAllConnections();
}
