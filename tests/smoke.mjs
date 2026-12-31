// Opens the built map in a browser. The tests of each feature are in tests/browser.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { forecastTests } from "./browser/forecast.mjs";
import { layersTests } from "./browser/layers.mjs";
import { mapTests } from "./browser/map.mjs";
import { pageTests } from "./browser/page.mjs";
import { browser, errors, url } from "./browser/setup.mjs";
import { stationTests } from "./browser/station.mjs";
import { visitTests } from "./browser/visit.mjs";

describe("map", { concurrency: 4 }, () => {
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
