import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fold, parse, search } from "../web/places/places.ts";
import { station } from "../web/shared/geo.ts";

const places = parse(readFileSync("data/places.txt", "utf8"));
const first = (query: string) => search(places, query)[0];

test("every place has a name and a valid six-character grid", () => {
  assert.ok(places.length > 42000);
  for (const { names, grid, size } of places) {
    assert.ok(names[0]);
    assert.ok(grid.length === 6 && station(grid), grid);
    assert.ok(size >= 0 && size <= 9);
  }
});
test("place names match without accents and in English or the local language", () => {
  assert.equal(fold("Ķekava"), "kekava");
  assert.equal(fold("Łódź"), "lodz");
  assert.deepEqual(first("kekava"), { label: "Ķekava, Latvia", grid: "KO26CT" });
  assert.equal(first("lodz").grid, "JO91RS");
  assert.equal(first("Cologne").grid, first("köln").grid);
  assert.equal(first("wien").label, "Wien (Vienna), Austria");
  assert.equal(first("nukualofa").grid, "AG28JU");
});
test("the largest exact match comes first and the rest stay on the list", () => {
  const names = search(places, "london").map(({ label }) => label);
  assert.equal(names[0], "London, England, United Kingdom");
  assert.ok(names.includes("London, Ontario, Canada"));
  assert.equal(first("lond").label, names[0]);
});
test("text after a comma narrows by country or region", () => {
  assert.equal(first("springfield, il").grid, "EM59ET");
  assert.equal(first("springfield, illinois, us").grid, "EM59ET");
  assert.ok(search(places, "paris, us").every(({ label }) => label.endsWith("United States")));
  assert.deepEqual(search(places, "riga, japan"), []);
  assert.equal(first("riga,").grid, "KO26BW");
});
test("unknown, empty and very short names find nothing", () => {
  for (const query of ["", ",", "r", "...", "nowhere", "kiev"])
    assert.deepEqual(search(places, query), [], query);
});
