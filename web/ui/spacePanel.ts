import type { Frame } from "../types.ts";
import { minute } from "../weather/feeds.ts";
import {
  aIndex,
  condition,
  date,
  type Flux,
  fluxAt,
  halfHours,
  isPast,
  type KpRow,
  kpAt,
  measured,
  peak,
  scale,
  stamp,
  storms,
  summary,
} from "../weather/space.ts";
import { space } from "../weather/weather.ts";
import { el, input, text, utc } from "./dom.ts";

const hour = 60 * minute;
const day = 24 * hour;
type Space = { kp?: KpRow[]; flux?: Flux };
type Bar = { from: number; value?: number; ahead?: boolean; storm?: boolean; title: string };

const span = (ms: number) => {
  const hours = Math.round(ms / hour);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d ${hours % 24} h`;
};

function draw(id: string, name: string, bars: Bar[], top: number, step: number, time: number) {
  const box = el(id);
  const known = bars.filter(({ value }) => value !== undefined);
  box.hidden = !known.length;
  if (!known.length) return;
  const columns = bars.map(({ from, value, ahead, storm, title }) => {
    const column = document.createElement("i");
    column.title = title;
    column.classList.toggle("ahead", Boolean(ahead));
    column.classList.toggle("storm", Boolean(storm));
    column.classList.toggle("selected", from <= time && time < from + step);
    if (value !== undefined) {
      const bar = document.createElement("b");
      bar.style.height = `${Math.max(2, (value / top) * 100)}%`;
      column.append(bar);
    }
    return column;
  });
  box.replaceChildren(...columns);
  const last = known.filter(({ ahead }) => !ahead).at(-1);
  box.setAttribute(
    "aria-label",
    `${name} from ${date(bars[0].from)} to ${date(bars[bars.length - 1].from)}. Last measured: ${last?.title ?? "none"}.`,
  );
  const labels = [bars[0].from, bars[bars.length - 1].from].map((at) => {
    const label = document.createElement("span");
    label.textContent = date(at);
    return label;
  });
  el(`${id}Dates`).replaceChildren(...labels);
}

function kpBars(rows: KpRow[], known: number, past: boolean): Bar[] {
  const step = 3 * hour;
  const done = new Map(measured(rows, known).map((row) => [row.from, row]));
  const expected = past
    ? []
    : rows.filter(({ observed, to, from }) => observed !== "Hp30" && to - from === step);
  const ahead = new Map(expected.map((row) => [row.from, row]));
  const end = Math.max(Math.ceil(known / step) * step, ...expected.map(({ to }) => to));
  const bars: Bar[] = [];
  for (let from = Math.floor((known - 72 * hour) / step) * step; from < end; from += step) {
    const row = done.get(from) ?? ahead.get(from);
    const mean = !row && from + step <= known ? halfHours(rows, from) : undefined;
    if (mean !== undefined) {
      const title = `${stamp(from)}: Hp30 ${mean.toFixed(2)} on average, no Kp yet`;
      bars.push({ from, value: mean, title });
      continue;
    }
    const forecast = !done.has(from);
    const g = row && scale(row.kp);
    const value = row
      ? `Kp ${row.kp.toFixed(2)}${g ? ` (G${g})` : ""}${forecast ? " forecast" : ""}`
      : "no data";
    bars.push({
      from,
      value: row?.kp,
      ahead: forecast,
      storm: Boolean(g),
      title: `${stamp(from)}: ${value}`,
    });
  }
  return bars;
}

function fluxBars(flux: Flux, known: number, past: boolean): Bar[] {
  const start = (time: number) => Math.floor(time / day) * day;
  const done = new Map(
    flux.measured.filter(({ time }) => time <= known).map((row) => [start(row.time), row.flux]),
  );
  const ahead = new Map(past ? [] : flux.forecast.map((row) => [row.time, row.flux]));
  const bars: Bar[] = [];
  for (
    let from = start(known) - 20 * day;
    from <= start(known) + (past ? 0 : 7) * day;
    from += day
  ) {
    const forecast = !done.has(from);
    const value = done.get(from) ?? ahead.get(from);
    const words = value === undefined ? "no data" : `${value}${forecast ? " forecast" : ""}`;
    bars.push({ from, value, ahead: forecast, title: `${date(from)}: ${words}` });
  }
  return bars;
}

function showSpace({ kp = [], flux }: Space, time: number, absorption?: string) {
  const now = Date.now();
  const past = isPast(time, now);
  // Nothing measured after the selected time may pass for knowledge of it.
  const known = Math.min(time, now);
  const sfi = fluxAt(flux, time, now);
  text("flux", sfi ? String(Math.round(sfi.flux)) : "—");
  text(
    "fluxSource",
    sfi ? `${sfi.measured ? "Measured" : "Forecast"}\n${date(sfi.time)}` : "Unavailable",
  );
  text("outlook", summary({ time, now, kp, flux, absorption }).join(" "));

  const noon = flux?.measured.filter((row) => row.time <= known).at(-1);
  text("f107", noon ? `${Math.round(noon.flux)} on ${date(noon.time)}` : "No data");
  const live = kpAt(kp, time);
  text(
    "hp30",
    live?.observed === "Hp30"
      ? `${live.kp.toFixed(2)} at ${stamp(live.from).slice(-9)}`
      : time > now
        ? "No forecast"
        : past
          ? "Only shown live"
          : "No data",
  );
  const rows = measured(kp, known);
  const last = rows.at(-1);
  const hours = (row: KpRow) =>
    [row.from, row.to].map((at) => new Date(at).toISOString().slice(11, 13)).join("–");
  text(
    "kpLast",
    last ? `${last.kp.toFixed(2)} on ${date(last.from)}, ${hours(last)} UTC` : "No data",
  );
  text("aIndex", String(aIndex(kp, known) ?? "No data"));
  for (const hours of [24, 72])
    text(`peak${hours}`, peak(kp, known, hours)?.toFixed(2) ?? "Not enough data");
  const storm = storms(kp, known).at(-1);
  text(
    "storm",
    storm
      ? `G${storm.level} for ${span(storm.to - storm.from)}, until ${stamp(storm.to)}, ${span(time - storm.to)} before`
      : rows.length
        ? `None measured since ${date(rows[0].from)}`
        : "No data",
  );
  const coming = past
    ? []
    : kp.filter((r) => r.observed !== "observed" && r.observed !== "Hp30" && r.to > now);
  const worst = coming.sort((a, b) => b.kp - a.kp || a.from - b.from)[0];
  text(
    "kpNext",
    worst
      ? `Up to ${worst.kp.toFixed(2)} (${condition(worst)}), ${stamp(worst.from)}`
      : past
        ? "Not shown for past times"
        : "No data",
  );
  const issued = past ? undefined : flux?.forecast.at(0)?.issued;
  text("fluxIssued", issued ? `Flux forecast issued ${stamp(issued)}. ` : "");
  draw("kpBars", "Planetary Kp", kpBars(kp, known, past), 9, 3 * hour, time);
  const days = flux ? fluxBars(flux, known, past) : [];
  draw("fluxBars", "Solar flux", days, Math.max(150, ...days.map((b) => b.value ?? 0)), day, time);
}

const kpSources: Record<string, string> = {
  observed: "Measured",
  estimated: "Estimated",
  predicted: "Forecast",
  warning: "Storm warning",
};
let stored: Promise<Space> = Promise.resolve({});
let loaded = 0;
window.addEventListener("online", () => {
  loaded = 0;
});
let newest: Frame;
// What the frame says about the weather, then the measurements and forecasts behind it.
export async function showWeather(data: Frame, time: number) {
  text("modelFlux", (data.flux ?? 120).toFixed(0));
  // Nobody forecasts the effective flux, so the hours ahead keep its last value.
  const effective = time > Date.now() ? "Held" : "Effective";
  text("modelFluxSource", data.effective ? effective : data.flux ? "Forecast" : "Assumed");
  text("kp", data.kp?.toFixed(2) ?? "—");
  const { kp, source = "" } = data;
  const word = kp === undefined ? "" : condition({ kp, observed: source });
  text("kpSource", word ? `${word}\n${kpSources[source] ?? source}` : "Unavailable");
  el("kp").dataset.condition = /storm|High/.test(word) ? "storm" : word;
  const { drap, absorption } = data;
  const flares = !absorption
    ? "Quiet"
    : absorption.endsWith("late")
      ? "Late"
      : absorption.endsWith("normal")
        ? "Elevated"
        : "Raised";
  text("drap", drap ? flares : "—");
  text("drapSource", drap ? (absorption ?? `${utc(drap)} UTC`) : "Unavailable");
  text(
    "oval",
    input("aurora").checked ? (data.forecast ? `${utc(data.forecast)} UTC` : "Unavailable") : "",
  );
  text(
    "esStatus",
    !input("es").checked
      ? ""
      : time > Date.now()
        ? "No forecast"
        : !data.es
          ? "Unavailable"
          : data.es.cells.length
            ? `${data.es.cells.length} regions, ${utc(data.es.time)} UTC`
            : "No fresh reports",
  );
  newest = data;
  // The frame has just stored the same Kp series, so only the flux is downloaded.
  if (Date.now() - loaded > 4 * minute) {
    loaded = Date.now();
    const before = stored;
    stored = space(new AbortController().signal).then(async ({ kp, flux }) => {
      const old = await before;
      return { kp: kp ?? old.kp, flux: flux ?? old.flux };
    });
  }
  const conditions = await stored;
  if (newest === data) showSpace(conditions, time, data.absorption);
}
