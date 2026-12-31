export type Place = {
  names: string[];
  keys: string[];
  grid: string;
  // Each step doubles the population, from 0 for up to 20,000 to 9 for 5 million and more.
  size: number;
  region: string;
  country: string;
  // What the text after a comma may start with.
  areas: string[];
};
export type Hit = { label: string; grid: string };

// Letters that Unicode does not split into a base letter and an accent.
const plain: Record<string, string> = {
  ł: "l",
  ø: "o",
  đ: "d",
  ð: "d",
  ħ: "h",
  ı: "i",
  ə: "e",
  ß: "ss",
  æ: "ae",
  œ: "oe",
  þ: "th",
};
export const fold = (name: string) =>
  name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}'’‘ʻʼ`]/gu, "")
    .replace(/[łøđðħıəßæœþ]/g, (letter) => plain[letter] ?? letter)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

// Written by tools/places.mjs: a line with a tab starts a region, the others are places in it.
export function parse(data: string): Place[] {
  const countries = new Intl.DisplayNames("en", { type: "region" });
  const places: Place[] = [];
  let area = { region: "", country: "", areas: [] as string[] };
  for (const line of data.split("\n")) {
    if (!line) continue;
    const [code = "", region] = line.split("\t");
    if (region !== undefined) {
      const country = countries.of(code) ?? code;
      area = { region, country, areas: [code, country, region].map(fold) };
      continue;
    }
    const names = line.slice(7).split("|");
    places.push({
      ...area,
      names,
      keys: names.map(fold),
      grid: line.slice(0, 6),
      size: Number(line[6]),
    });
  }
  return places;
}

export function search(places: Place[], query: string, limit = 8): Hit[] {
  const [name = "", ...rest] = query.split(",").map(fold);
  const areas = rest.filter(Boolean);
  if (name.length < 2) return [];
  const found: { place: Place; at: number; exact: boolean }[] = [];
  for (const place of places) {
    let at = place.keys.indexOf(name);
    const exact = at >= 0;
    if (!exact) at = place.keys.findIndex((key) => key.startsWith(name));
    if (at < 0) continue;
    if (!areas.every((area) => place.areas.some((key) => key.startsWith(area)))) continue;
    found.push({ place, at, exact });
  }
  found.sort((a, b) => Number(b.exact) - Number(a.exact) || b.place.size - a.place.size);
  return found.slice(0, limit).map(({ place: { names, region, country, grid }, at }) => {
    const [main = "", ...others] = names;
    const shown = at ? `${others[at - 1]} (${main})` : main;
    const parts = [shown, region, country];
    if (!region || [main, country].map(fold).includes(fold(region))) parts.splice(1, 1);
    return { label: parts.join(", "), grid };
  });
}
