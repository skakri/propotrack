import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import test from "node:test";

// The files that other folders may import. Everything else in these folders is private.
const entrances: Record<string, string[]> = {
  forecast: ["forecast"],
  layers: ["beacons", "reports"],
  map: ["map"],
  places: ["suggest"],
  share: ["links", "share"],
  space: ["space"],
  station: ["gear", "location"],
};
// What the page is built on. Each may use only the folders named.
const foundations: Record<string, string[]> = {
  shared: [],
  weather: ["shared"],
  engine: ["shared", "weather"],
};

const files = readdirSync("web", { recursive: true, encoding: "utf8" }).filter((file) =>
  file.endsWith(".ts"),
);
const folder = (file: string) => (file.includes("/") ? file.slice(0, file.indexOf("/")) : "");
const imports = files.flatMap((from) =>
  [...readFileSync(join("web", from), "utf8").matchAll(/(?:from|import) "(\.[^"?]+)/g)]
    .map(([, path = ""]) => normalize(join(dirname(from), path)))
    .filter((to) => !to.startsWith(".."))
    .map((to) => ({ from, to })),
);

test("every import names a file in full", () => {
  assert.ok(imports.length > 50);
  const broken = imports.filter(({ to }) => !existsSync(join("web", to)));
  assert.deepEqual(broken, []);
});

test("features are used only through their entrances", () => {
  const trespassing = imports.filter(({ from, to }) => {
    const open = entrances[folder(to)];
    return open && folder(from) !== folder(to) && !open.some((name) => to.endsWith(`/${name}.ts`));
  });
  assert.deepEqual(trespassing, []);
});

test("shared code, weather and engine do not depend on the page", () => {
  const upwards = imports.filter(({ from, to }) => {
    const allowed = foundations[folder(from)];
    return allowed && folder(from) !== folder(to) && !allowed.includes(folder(to));
  });
  assert.deepEqual(upwards, []);
});
