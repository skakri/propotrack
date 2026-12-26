import { bands, hours, type Prediction } from "./bands";
import { chance, describe, type Station, scale } from "./chance";
import { minute } from "./feeds";
import type { Point } from "./types";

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

export function forecast(choose: (mhz: number, hour: number) => void, close: () => void) {
  const panel = document.querySelector<HTMLElement>("#forecast");
  const matrix = document.querySelector<HTMLElement>("#matrix");
  const sample = document.querySelector<HTMLElement>("#sample");
  const dismiss = document.querySelector<HTMLButtonElement>("#dismiss");
  const title = document.querySelector<HTMLElement>("#chartTitle");
  if (!title || !panel || !matrix || !sample || !dismiss) throw Error("Missing forecast controls");
  dismiss.onclick = close;
  let worker: Worker | undefined;
  let active: HTMLButtonElement | undefined;
  const scroller = matrix.parentElement;
  let focusCell: HTMLButtonElement | undefined;
  let selectedHour = 0;
  const reveal = () => {
    if (!scroller || panel.hidden) return;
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
  function mark(mhz: number, hour: number) {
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
  function paint({ hour, scores, paths, kp, flux, drap }: Prediction) {
    const stamp = date.format(start + hour * 60 * minute);
    const details = `Kp ${kp ?? "unavailable"} · SFI ${flux ?? "120 assumed"} · ${drap ? "D-RAP" : "No D-RAP"}`;
    bands.forEach(([band, mhz], i) => {
      const cell = cells.get(`${mhz}/${hour}`);
      if (!cell) return;
      const support = `Support ${scores[i].toFixed(2)}`;
      const p = station && chance(station, mhz, paths[i]);
      const heard = p === undefined ? "Too close to estimate" : `Heard ${describe(p)}`;
      const pairs = hour === 0 ? proof?.(mhz) : undefined;
      cell.classList.toggle("proof", Boolean(pairs));
      cell.style.background = color(station ? chanceShade(p) : scores[i]);
      cell.title = `${band}m · ${stamp} UTC · ${station ? `${heard} · ` : ""}${support} · ${pairs ? `WSPR now ${pairs} · ` : ""}${details}`;
      cell.ariaLabel = cell.title;
      cell.disabled = false;
    });
  }
  const by = (next?: Station) => {
    station = next;
    title.textContent = `${station ? "Being heard" : "Path support"} · 48h`;
    results.forEach(paint);
  };
  const hint = () => {
    sample.textContent = `Select a cell to tune the map${matrix.querySelector(".proof") ? " · Dot: WSPR now" : ""}`;
  };
  const confirm = (next?: typeof proof) => {
    const all = (pairs?: typeof proof) => bands.map(([, mhz]) => pairs?.(mhz)).join();
    if (all(proof) === all(next)) return;
    proof = next;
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
    worker?.terminate();
    worker = undefined;
    active = undefined;
    focusCell = undefined;
    if (!pick) return fold(false, unfold);
    cells.clear();
    results = [];
    start = now;
    matrix.replaceChildren();
    sample.textContent = "Calculating…";
    const label = (title: string) => {
      const span = document.createElement("span");
      span.textContent = title;
      matrix.append(span);
      return span;
    };
    label("UTC");
    for (const hour of hours) {
      const time = new Date(now + hour * 60 * minute);
      const stamp = time.toISOString().slice(11, 16);
      const tick = label(hour === 0 && !pinned ? "Now" : hour % 6 === 0 ? stamp : "");
      tick.title = time.toUTCString();
      if (hour === 0) tick.className = "current";
    }
    for (const [row, [band, mhz]] of bands.entries()) {
      label(`${band}m`);
      for (const hour of hours) {
        const cell = document.createElement("button");
        cell.type = "button";
        cell.disabled = true;
        cell.tabIndex = -1;
        if (hour === 0 && band === 40) tabStop(cell);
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
          const target = cells.get(`${bands[row + delta[0]]?.[1]}/${hour + delta[1]}`);
          if (target && !target.disabled) {
            tabStop(target);
            target.focus();
          }
        };
        cell.dataset.hour = String(hour);
        cell.dataset.band = String(band);
        cell.ariaLabel = `${band}m, ${hour} h`;
        if (hour === 0) cell.className = "current";
        cell.onclick = () => {
          choose(mhz, hour);
          sample.textContent = cell.title;
        };
        cell.onfocus = cell.onpointerenter = () => {
          sample.textContent = cell.title;
        };
        matrix.append(cell);
        cells.set(`${mhz}/${hour}`, cell);
      }
    }
    const motion = fold(true, unfold);
    reveal();
    const task = new Worker(new URL("./predict.ts", import.meta.url), { type: "module" });
    worker = task;
    task.postMessage({ home, pick, now });
    task.onerror = () => {
      sample.textContent = "Forecast unavailable";
    };
    task.onmessage = ({ data }: MessageEvent<Prediction>) => {
      if (task !== worker) return;
      results.push(data);
      paint(data);
      if (data.hour === 0) hint();
    };
    return motion;
  };
  return { mark, show, by, confirm };
}
