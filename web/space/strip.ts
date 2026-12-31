import { el } from "../shared/dom.ts";
import { date } from "../shared/time.ts";
import type { Bar } from "./bars.ts";

// Draws a small bar chart. `top` is the value of a full bar, `step` the time that each one covers.
export function draw(
  id: string,
  name: string,
  bars: Bar[],
  top: number,
  step: number,
  time: number,
) {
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
