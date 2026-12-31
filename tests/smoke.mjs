// Opens the built map in a browser. The tests of each feature are in tests/browser.
import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import { describe, test } from "node:test";
import { forecastTests } from "./browser/forecast.mjs";
import { layersTests } from "./browser/layers.mjs";
import { mapTests } from "./browser/map.mjs";
import { pageTests } from "./browser/page.mjs";
import { browser, errors, shown, url } from "./browser/setup.mjs";
import { stationTests } from "./browser/station.mjs";
import { visitTests } from "./browser/visit.mjs";

describe("map", { concurrency: Math.max(4, availableParallelism() / 4) }, () => {
  // The longest one first.
  visitTests();
  stationTests();
  pageTests();
  mapTests();
  layersTests();
  forecastTests();
});
test("missing model", async () => {
  assert.deepEqual(errors, []);
  const torn = await browser.newPage();
  let down = true;
  await torn.route("**/*.wasm", (route) => (down ? route.abort() : route.continue()));
  await torn.goto(`${url}#grid=KO26&to=JO62&band=40m`);
  await torn.waitForFunction(
    () =>
      document.querySelector("#status").textContent ===
        "Model failed to load. Try again or reload the page." &&
      document.querySelector("#sample").textContent.includes("Reload the page"),
  );
  // The graphics chip was not to blame.
  assert.doesNotMatch(await torn.textContent("#acceleration"), /failed/);
  // The next map tries again, and so does the return of the connection.
  await torn.click("#b20");
  await torn.waitForFunction(() =>
    document.querySelector("#status").textContent.startsWith("Model failed"),
  );
  down = false;
  await torn.evaluate(() => window.dispatchEvent(new Event("online")));
  await shown(torn);
  await torn.close();
  // The only errors this test expects.
  assert.deepEqual([...new Set(errors.splice(0))], ["Failed to fetch"]);
});
