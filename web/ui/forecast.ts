import { bands, hours, type Prediction } from "../bands";
import { chance, describe, type Station, scale } from "../chance";
import type { Point } from "../types";
import { minute } from "../weather/feeds";

const date = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
function color(value: number) {
  if (value <= 0) return "#292f31";
  const t = Math.max(0, Math.min(1, (value - 0.28) / 0.58));
  return `rgb(${240 - 200 * t} ${157 + 47 * t} ${45 + 99 * t} / ${Math.sqrt(value)})`;
}

// "Under 5%" looks as closed as it is.
const chanceShade = (p = 0) => (p < 0.05 ? 0 : scale(p));

const monthName = (month: number) =>
  new Date(Date.UTC(2000, month - 1)).toLocaleDateString("en-US", {
    month: "short",
    timeZone: "UTC",
  });

export function forecast(
  choose: (mhz: number, hour: number) => void,
  close: () => void,
  refresh: () => void,
) {
  const panel = document.querySelector<HTMLElement>("#forecast");
  const matrix = document.querySelector<HTMLElement>("#matrix");
  const sample = document.querySelector<HTMLElement>("#sample");
  const dismiss = document.querySelector<HTMLButtonElement>("#dismiss");
  const title = document.querySelector<HTMLElement>("#chartTitle");
  if (!title || !panel || !matrix || !sample || !dismiss) throw Error("Missing forecast controls");
  dismiss.onclick = close;
  const daily = document.querySelector<HTMLButtonElement>("#daily");
  const year = document.querySelector<HTMLButtonElement>("#yearly");
  if (!daily || !year) throw Error("Missing forecast controls");
  let yearly = false;
  // The year does not change while it is shown, unlike the two days.
  let drawn: string | undefined;
  const span = (next: boolean) => {
    if (yearly === next) return;
    yearly = next;
    daily.ariaPressed = String(!yearly);
    year.ariaPressed = String(yearly);
    refresh();
  };
  daily.onclick = () => span(false);
  year.onclick = () => span(true);
  let worker: Worker | undefined;
  let active: HTMLButtonElement | undefined;
  const scroller = matrix.parentElement;
  let focusCell: HTMLButtonElement | undefined;
  let selectedHour = 0;
  const reveal = () => {
    if (!scroller || panel.hidden || yearly) return;
    const target = matrix.querySelector<HTMLButtonElement>(`[data-hour="${selectedHour}"]`);
    if (target)
      scroller.scrollLeft =
        target.offsetLeft - (scroller.clientWidth + 42 - target.offsetWidth) / 2;
  };
  new ResizeObserver(reveal).observe(panel);
  function tabStop(cell: HTMLButtonElement) {
    if (focusCell) focusCell.tabIndex = -1;
    focusCell = cell;
    cell.tabIndex = 0;
  }
  const cells = new Map<string, HTMLButtonElement>();
  let tuned = bands[0][1];
  function mark(mhz: number, hour: number) {
    const moved = tuned !== mhz;
    tuned = mhz;
    if (yearly) {
      if (moved) recolour();
      return;
    }
    const key = `${mhz}/${hour}`;
    if (selectedHour !== Math.round(hour)) {
      selectedHour = Math.round(hour);
      reveal();
    }
    active?.removeAttribute("aria-current");
    active = cells.get(key);
    active?.setAttribute("aria-current", "true");
    if (active) tabStop(active);
  }
  let results: Prediction[] = [];
  let start = 0;
  // Set while the chart shows the chance of being heard.
  let station: Station | undefined;
  // Real contacts on this path now, by band. They mark the Now column.
  let proof: ((mhz: number) => string | undefined) | undefined;
  function describePath(mhz: number, score: number, path: Prediction["paths"][number]) {
    const p = station && chance(station, mhz, path);
    const heard = p === undefined ? "Too close to estimate" : `Heard ${describe(p)}`;
    return {
      shade: color(station ? chanceShade(p) : score),
      words: `${station ? `${heard}, ` : ""}Support ${score.toFixed(2)}`,
    };
  }
  function paint(prediction: Prediction) {
    const { month, hour, scores, paths, kp, flux, drap } = prediction;
    if (month) {
      const cell = cells.get(`${month}/${hour}`);
      const i = bands.findIndex(([, mhz]) => mhz === tuned);
      if (!cell) return;
      const { shade, words } = describePath(tuned, scores[i], paths[i]);
      cell.style.background = shade;
      cell.title = `${bands[i][0]}m, ${monthName(month)} ${String(hour).padStart(2, "0")}:00 UTC: ${words}, SFI ${flux?.toFixed(0) ?? "120 assumed"}`;
      cell.ariaLabel = cell.title;
      cell.disabled = false;
      return;
    }
    const stamp = date.format(start + hour * 60 * minute);
    const details = `Kp ${kp ?? "unavailable"}, flux used ${flux ?? "120 assumed"}, ${drap ? "D-RAP" : "No D-RAP"}`;
    bands.forEach(([band, mhz], i) => {
      const cell = cells.get(`${mhz}/${hour}`);
      if (!cell) return;
      const { shade, words } = describePath(mhz, scores[i], paths[i]);
      const pairs = hour === 0 ? proof?.(mhz) : undefined;
      cell.classList.toggle("proof", Boolean(pairs));
      cell.style.background = shade;
      cell.title = `${band}m, ${stamp} UTC: ${words}, ${pairs ? `WSPR now ${pairs}, ` : ""}${details}`;
      cell.ariaLabel = cell.title;
      cell.disabled = false;
    });
  }
  const by = (next?: Station) => {
    station = next;
    recolour();
  };
  const recolour = () => {
    const band = bands.find(([, mhz]) => mhz === tuned)?.[0];
    title.textContent = `${station ? "Being heard" : "Path support"}${yearly ? `, ${band}m` : ""}`;
    results.forEach(paint);
  };
  const hint = () => {
    if (yearly) {
      const fluxes = results.flatMap(({ flux }) => flux ?? []);
      const [low, high] = [Math.min(...fluxes), Math.max(...fluxes)].map(Math.round);
      sample.textContent = `Middle of each month, SFI ${fluxes.length ? `${low}–${high}, NOAA forecast` : "120 assumed"}, Kp ${results[0].kp}`;
      return;
    }
    sample.textContent = `Select a cell to tune the map${matrix.querySelector(".proof") ? ". Dot: WSPR now" : ""}`;
  };
  const confirm = (next?: typeof proof) => {
    const all = (pairs?: typeof proof) => bands.map(([, mhz]) => pairs?.(mhz)).join();
    if (all(proof) === all(next)) return;
    proof = next;
    if (yearly) return;
    const present = results.find(({ hour }) => hour === 0);
    if (!present) return;
    paint(present);
    hint();
  };
  // Unfold or fold the chart. Its first columns are calculated in the meantime.
  let folding: { motion: Animation; open: boolean } | undefined;
  const fold = (open: boolean, animated: boolean) => {
    if ((folding ? folding.open : !panel.hidden) === open) return folding?.motion;
    const height = panel.offsetHeight;
    folding?.motion.cancel();
    folding = undefined;
    panel.hidden = !open;
    if (!animated || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    panel.hidden = false;
    const flat = { height: "0", paddingBlock: "0", overflow: "hidden" };
    const tall = (height: number) => ({ height: `${height}px`, overflow: "hidden" });
    const motion = panel.animate(
      [height ? tall(height) : flat, open ? tall(panel.offsetHeight) : flat],
      { duration: 160, easing: "ease-out" },
    );
    folding = { motion, open };
    // The promise settles before the next frame is drawn, so the full chart never flashes.
    motion.finished.then(
      () => {
        folding = undefined;
        panel.hidden = !open;
      },
      () => {},
    );
    return motion;
  };
  const show = (
    home: Point,
    pick: number[] | undefined,
    now: number,
    pinned: boolean,
    unfold = false,
  ) => {
    const today = new Date();
    const wanted = yearly && pick ? JSON.stringify([home, pick, today.getUTCHours()]) : undefined;
    if (wanted && wanted === drawn) return;
    drawn = wanted;
    worker?.terminate();
    worker = undefined;
    active = undefined;
    focusCell = undefined;
    if (!pick) return fold(false, unfold);
    // A refresh gives the focus back once the new cell is there.
    let held = [...cells].find(([, cell]) => cell === document.activeElement)?.[0];
    cells.clear();
    results = [];
    start = now;
    matrix.replaceChildren();
    matrix.classList.toggle("year", yearly);
    recolour();
    sample.textContent = "Calculating…";
    const label = (title: string, row = false) => {
      const span = document.createElement("span");
      span.textContent = title;
      span.classList.toggle("row", row);
      matrix.append(span);
      return span;
    };
    const thisMonth = today.getUTCMonth();
    const columns = yearly ? hours.slice(24, 48) : hours;
    const rows = yearly
      ? columns.slice(0, 12).map((i) => ((thisMonth + i) % 12) + 1)
      : bands.map(([, mhz]) => mhz);
    const current = yearly ? today.getUTCHours() : 0;
    label("UTC", true);
    for (const hour of columns) {
      const time = new Date(now + hour * 60 * minute);
      const stamp = time.toISOString().slice(11, 16);
      const tick = yearly
        ? label(hour % 3 === 0 ? String(hour).padStart(2, "0") : "")
        : label(hour === 0 && !pinned ? "Now" : hour % 6 === 0 ? stamp : "");
      if (!yearly) tick.title = time.toUTCString();
      if (hour === current) tick.classList.add("current");
    }
    for (const [row, key] of rows.entries()) {
      const name = yearly ? monthName(key) : `${bands[row][0]}m`;
      label(name, true);
      for (const hour of columns) {
        const cell = document.createElement("button");
        cell.type = "button";
        cell.disabled = true;
        cell.tabIndex = -1;
        if (hour === current && (yearly ? row === 0 : bands[row][0] === 40)) tabStop(cell);
        cell.onkeydown = (e) => {
          const move: Record<string, number[]> = {
            ArrowLeft: [0, -1],
            ArrowRight: [0, 1],
            ArrowUp: [-1, 0],
            ArrowDown: [1, 0],
          };
          const delta = move[e.key];
          if (!delta) return;
          e.preventDefault();
          const target = cells.get(`${rows[row + delta[0]]}/${hour + delta[1]}`);
          if (target && !target.disabled) {
            tabStop(target);
            target.focus();
          }
        };
        cell.dataset.hour = String(hour);
        cell.dataset[yearly ? "month" : "band"] = String(yearly ? key : bands[row][0]);
        cell.ariaLabel = `${name}, ${hour} h`;
        if (hour === current) cell.className = "current";
        cell.onclick = () => {
          if (!yearly) choose(key, hour);
          sample.textContent = cell.title;
        };
        cell.onfocus = cell.onpointerenter = () => {
          sample.textContent = cell.title;
        };
        matrix.append(cell);
        cells.set(`${key}/${hour}`, cell);
      }
    }
    const motion = fold(true, unfold);
    reveal();
    const task = new Worker(new URL("../engine/predict.ts", import.meta.url), { type: "module" });
    worker = task;
    task.postMessage({ home, pick, now, yearly, today: today.getTime() });
    task.onerror = () => {
      // Most likely a release has replaced the file since the page was opened.
      sample.textContent = "The chart could not load. Reload the page.";
      drawn = undefined;
    };
    task.onmessage = ({ data }: MessageEvent<Prediction>) => {
      if (task !== worker) return;
      results.push(data);
      paint(data);
      const cell = cells.get(held ?? "");
      if (cell && !cell.disabled) {
        held = undefined;
        if (document.activeElement === document.body) {
          tabStop(cell);
          cell.focus({ preventScroll: true });
        }
      }
      if (yearly ? results.length === cells.size : data.hour === 0) hint();
    };
    return motion;
  };
  return { mark, show, by, confirm };
}
