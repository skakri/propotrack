import { bands } from "../shared/bands.ts";
import { station } from "../shared/geo.ts";

export type MapLink = Partial<{
  grid: string | undefined;
  to: string | undefined;
  mhz: number | undefined;
  time: number | undefined;
}>;

function grid(value: string | null) {
  const code = value?.trim().toUpperCase();
  return code && /^[A-Z0-9]+$/.test(code) && station(code) ? code : undefined;
}

// Interpret zone-less timestamps as UTC, regardless of the viewer's time zone.
function timestamp(value: string) {
  const match =
    /^(\d{4}-\d\d-\d\d)(?:T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)?)?$/i.exec(
      value,
    );
  if (!match?.[1]) return;
  const day = Date.parse(match[1]);
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== match[1]) return;
  const ms = Date.parse(match[2] && !match[3] ? `${value}Z` : value);
  return Number.isFinite(ms) ? ms : undefined;
}

export function parseLink(url: URL) {
  const params = new URLSearchParams(url.search);
  for (const [key, value] of new URLSearchParams(url.hash.slice(1))) params.set(key, value);
  const state: MapLink = {};
  const invalid: string[] = [];
  for (const key of ["grid", "to"] as const) {
    if (!params.has(key)) continue;
    const code = grid(params.get(key));
    if (code) state[key] = code;
    else invalid.push(key);
  }
  const freq = params.get("freq") ?? params.get("mhz");
  if (freq !== null) {
    if (/^\d+(?:\.\d{1,3})?$/.test(freq) && Number(freq) >= 1.8 && Number(freq) <= 30)
      state.mhz = Number(freq);
    else invalid.push("freq");
  }
  if (!state.mhz && params.has("band")) {
    const band = params.get("band")?.replace(/m$/i, "");
    const preset = bands.find(([meters]) => String(meters) === band);
    if (preset) state.mhz = preset[1];
    else invalid.push("band");
  }
  const date = params.get("date");
  const clock = params.get("time");
  // A literal + in a URL parameter is decoded as a space.
  const time =
    (date !== null && clock !== null ? `${date}T${clock}` : (date ?? clock))?.replace(
      / (\d\d:\d\d)$/,
      "+$1",
    ) ?? null;
  if (time !== null && time !== "now") {
    const ms = timestamp(time);
    if (ms === undefined) invalid.push("time");
    else state.time = ms;
  }
  return { state, invalid };
}

export function mapLink(base: string, state: MapLink) {
  const url = new URL(base);
  url.search = "";
  const fields = new URLSearchParams();
  if (state.grid) fields.set("grid", state.grid);
  if (state.to) fields.set("to", state.to);
  if (state.mhz !== undefined) {
    const preset = bands.find(([, mhz]) => mhz === state.mhz);
    if (preset) fields.set("band", `${preset[0]}m`);
    else fields.set("freq", state.mhz.toFixed(3));
  }
  if (state.time !== undefined)
    fields.set("time", new Date(state.time).toISOString().replace(/\.000Z$/, "Z"));
  url.hash = fields.toString().replaceAll("%3A", ":");
  return url.href;
}
