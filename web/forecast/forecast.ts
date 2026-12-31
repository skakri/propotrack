import type { Station } from "../engine/chance.ts";
import type { Prediction, Query } from "../engine/messages.ts";
import { at } from "../shared/at.ts";
import { bands, hours } from "../shared/bands.ts";
import { el, text } from "../shared/dom.ts";
import { hour as hourLong, utc } from "../shared/time.ts";
import type { State } from "../state.ts";
import { hourCell, monthCell, monthName } from "./cells.ts";
import { folding } from "./fold.ts";
import { type Column, createMatrix, type Row } from "./matrix.ts";

// Real contacts on the path now, by band. They mark the Now column.
type Proof = (mhz: number) => string | undefined;
const say = (words: string) => text("sample", words);

// The chart of the selected path: two days on every band, or a year on the tuned one.
export function forecast(on: {
  choose: (mhz: number, hour: number) => void;
  close: () => void;
  refresh: () => void;
}) {
  const panel = el("forecast");
  const fold = folding(panel);
  let yearly = false;
  // The year does not change while it is shown, unlike the two days.
  let drawn: string | undefined;
  let worker: Worker | undefined;
  let results: Prediction[] = [];
  let start = 0;
  let selectedHour = 0;
  let tuned = at(bands, 0);
  // Set while the chart shows the chance of being heard.
  let station: Station | undefined;
  let proof: Proof | undefined;

  const matrix = createMatrix({
    select(mhz, hour) {
      if (!yearly) on.choose(mhz, hour);
    },
    preview: say,
  });
  const reveal = () => {
    if (!panel.hidden && !yearly) matrix.reveal(selectedHour);
  };
  new ResizeObserver(reveal).observe(panel);
  el("dismiss").onclick = on.close;
  const spans = [
    { button: el("daily"), year: false },
    { button: el("yearly"), year: true },
  ];
  for (const { button, year } of spans)
    button.onclick = () => {
      if (yearly === year) return;
      yearly = year;
      for (const span of spans) span.button.ariaPressed = String(span.year === yearly);
      on.refresh();
    };

  function paint({ month, hour, scores, paths, kp, flux, drap }: Prediction) {
    const cell = (i: number) => {
      const [band, mhz] = at(bands, i);
      return { band, mhz, score: at(scores, i), path: at(paths, i), station };
    };
    if (month) {
      matrix.fill(month, hour, monthCell(cell(bands.indexOf(tuned)), month, hour, flux));
      return;
    }
    bands.forEach(([, mhz], i) => {
      const pairs = hour === 0 ? proof?.(mhz) : undefined;
      const look = hourCell(cell(i), start + hour * hourLong, { kp, flux, drap, pairs });
      matrix.fill(mhz, hour, look, Boolean(pairs));
    });
  }
  function recolour() {
    const what = station ? "Being heard" : "Path support";
    text("chartTitle", yearly ? `${what}, ${tuned[0]}m` : what);
    results.forEach(paint);
    // The description of a cell no longer holds.
    if (complete()) hint();
  }
  // Enough of it to sum up.
  const complete = () =>
    yearly ? results.length === matrix.size : results.some(({ hour }) => hour === 0);
  function hint() {
    if (!yearly) {
      say(`Select a cell to tune the map${matrix.proven() ? ". Dot: WSPR now" : ""}`);
      return;
    }
    const fluxes = results.flatMap(({ flux }) => flux ?? []);
    const range = [Math.min(...fluxes), Math.max(...fluxes)].map(Math.round).join("–");
    const sfi = fluxes.length ? `${range}, NOAA forecast` : "120 assumed";
    say(`Middle of each month, SFI ${sfi}, Kp ${results[0]?.kp}`);
  }

  function twoDays({ now, pinned }: State) {
    const rows = bands.map(([band, mhz]): Row => ({ key: mhz, id: band, name: `${band}m` }));
    const columns = hours.map((hour): Column => {
      const time = now + hour * hourLong;
      const label = hour === 0 && !pinned ? "Now" : hour % 6 === 0 ? utc(time) : "";
      return { hour, label, title: new Date(time).toUTCString() };
    });
    const entry = rows.find(({ id }) => id === 40);
    matrix.build({ kind: "band", rows, columns, current: 0, entry });
  }
  function twelveMonths(today: Date) {
    const rows = Array.from({ length: 12 }, (_, i): Row => {
      const month = ((today.getUTCMonth() + i) % 12) + 1;
      return { key: month, id: month, name: monthName(month) };
    });
    const columns = Array.from({ length: 24 }, (_, hour): Column => {
      return { hour, label: hour % 3 === 0 ? String(hour).padStart(2, "0") : "" };
    });
    const current = today.getUTCHours();
    matrix.build({ kind: "month", rows, columns, current, entry: rows[0] });
  }

  function calculate(query: Query) {
    const task = new Worker(new URL("../engine/predict.ts", import.meta.url), { type: "module" });
    worker = task;
    task.postMessage(query);
    task.onerror = () => {
      // Most likely a release has replaced the file since the page was opened.
      say("The chart could not load. Reload the page.");
      drawn = undefined;
    };
    task.onmessage = ({ data }: MessageEvent<Prediction>) => {
      if (task !== worker) return;
      results.push(data);
      paint(data);
      if (yearly ? complete() : data.hour === 0) hint();
      // Without NOAA's forecast the next refresh tries again.
      if (yearly && data.flux === undefined) drawn = undefined;
    };
  }

  return {
    // Outlines the tuned band and hour.
    mark(mhz: number, hour: number) {
      const band = bands.find(([, frequency]) => frequency === mhz) ?? tuned;
      const moved = band !== tuned;
      tuned = band;
      if (yearly) {
        if (moved) recolour();
        return;
      }
      if (selectedHour !== Math.round(hour)) {
        selectedHour = Math.round(hour);
        reveal();
      }
      matrix.mark(mhz, hour);
    },
    // Calculates the chart, or closes it without a path. Returns the animation, if there is one.
    show(state: State, unfold = false) {
      const { home, pick, now } = state;
      const today = new Date();
      const wanted = yearly && pick ? JSON.stringify([home, pick, today.getUTCHours()]) : undefined;
      if (wanted && wanted === drawn) return undefined;
      drawn = wanted;
      worker?.terminate();
      worker = undefined;
      if (!pick) return fold(false, unfold);
      matrix.clear();
      results = [];
      start = now;
      recolour();
      say("Calculating…");
      if (yearly) twelveMonths(today);
      else twoDays(state);
      const motion = fold(true, unfold);
      reveal();
      calculate({ home, pick, now, yearly, today: today.getTime() });
      return motion;
    },
    by(next?: Station) {
      station = next;
      recolour();
    },
    confirm(next?: Proof) {
      const all = (pairs?: Proof) => bands.map(([, mhz]) => pairs?.(mhz)).join();
      if (all(proof) === all(next)) return;
      proof = next;
      if (yearly) return;
      const present = results.find(({ hour }) => hour === 0);
      if (!present) return;
      paint(present);
      hint();
    },
  };
}
