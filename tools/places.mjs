// Builds data/places.txt from GeoNames. The first argument is a folder with these files, unpacked,
// from https://download.geonames.org/export/dump/: cities5000.txt, admin1CodesASCII.txt,
// countryInfo.txt and alternateNamesV2.txt.
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fold } from "../web/places/places.ts";
import { locator } from "../web/shared/geo.ts";

const folder = process.argv[2];
if (!folder) throw Error("Name the folder with the GeoNames files.");
const rows = (file) =>
  readFileSync(`${folder}/${file}`, "utf8")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => line.split("\t"));

const regions = new Map(rows("admin1CodesASCII.txt").map(([code, name]) => [code, name]));
const languages = new Map(
  rows("countryInfo.txt").map((row) => [
    row[0],
    row[15].split(",").map((tag) => tag.split("-")[0]),
  ]),
);
const sections = new Set(["PPLX", "PPLH", "PPLQ", "PPLW", "PPLCH"]);
const places = new Map();
for (const row of rows("cities5000.txt")) {
  const [id, name, , , lat, lon, , kind, country, , region] = row;
  const people = Number(row[14]);
  if (sections.has(kind) || (people < 10000 && kind !== "PPLC" && kind !== "PPLA")) continue;
  const size = Math.max(0, Math.min(9, Math.floor(Math.log2(people / 10000))));
  const grid = locator({ lat: Number(lat), lon: Number(lon) });
  places.set(id, { names: [name], grid, size, country, area: `${country}.${region}` });
}

// English names, and names in the languages of the country, in Latin letters.
const lines = createInterface({ input: createReadStream(`${folder}/alternateNamesV2.txt`) });
for await (const line of lines) {
  const [, id, language, name, , , colloquial, historic] = line.split("\t");
  const place = places.get(id);
  if (!place || colloquial === "1" || historic === "1") continue;
  if (language !== "en" && !languages.get(place.country)?.includes(language)) continue;
  if (!/^[\p{Script=Latin}\P{L}]+$/u.test(name) || /[|\t]/.test(name)) continue;
  const key = fold(name);
  if (key && !place.names.some((known) => fold(known) === key)) place.names.push(name);
}

const areas = Map.groupBy(places.values(), (place) => place.area);
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const output = [...areas]
  .sort(([a], [b]) => order(a, b))
  .flatMap(([area, list]) => [
    `${area.split(".")[0]}\t${regions.get(area) ?? ""}`,
    ...new Set(list.map((p) => p.grid + p.size + p.names.join("|")).sort(order)),
  ]);
writeFileSync("data/places.txt", `${output.join("\n")}\n`);
console.log(`${places.size} places in ${areas.size} regions`);
