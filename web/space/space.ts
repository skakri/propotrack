import type { Frame } from "../engine/messages.ts";
import { at } from "../shared/at.ts";
import { el, input, text } from "../shared/dom.ts";
import { date, day, hour, isPast, minute, stamp, utc } from "../shared/time.ts";
import { type KpRow, kpAt } from "../weather/kp.ts";
import type { Flux } from "../weather/outlook.ts";
import { space } from "../weather/weather.ts";
import { fluxBars, kpBars } from "./bars.ts";
import { fluxAt } from "./flux.ts";
import { aIndex, condition, isForecast, measured, peak, storms } from "./storms.ts";
import { draw } from "./strip.ts";
import { summary } from "./summary.ts";

type Space = { kp?: KpRow[] | undefined; flux?: Flux | undefined };
const span = (ms: number) => {
  const hours = Math.round(ms / hour);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d ${hours % 24} h`;
};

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
    [row.from, row.to].map((time) => new Date(time).toISOString().slice(11, 13)).join("–");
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
        ? `None measured since ${date(at(rows, 0).from)}`
        : "No data",
  );
  const coming = past ? [] : kp.filter((row) => isForecast(row) && row.to > now);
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
// What the map was calculated with.
function showUsed(data: Frame, time: number) {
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
}

// The conditions behind a frame, then the measurements and forecasts around it.
export async function showWeather(data: Frame, time: number) {
  showUsed(data, time);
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
