import { el } from "../shared/dom.ts";

// `key` finds the cells of a row, `id` names it in the page.
export type Row = { key: number; id: number; name: string };
export type Column = { hour: number; label: string; title?: string };
type Layout = {
  kind: "band" | "month";
  rows: Row[];
  columns: Column[];
  // The highlighted column, and the row where the Tab key enters.
  current: number;
  entry: Row | undefined;
};
const steps: Partial<Record<string, readonly [row: number, hour: number]>> = {
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
};

// The table of buttons: rows of bands or months, columns of hours. Only one cell is a tab stop.
export function createMatrix(on: {
  select: (key: number, hour: number) => void;
  preview: (title: string) => void;
}) {
  const box = el("matrix");
  const scroller = el("scroll");
  const cells = new Map<string, HTMLButtonElement>();
  let active: HTMLButtonElement | undefined;
  let entrance: HTMLButtonElement | undefined;
  // The cell that had the focus before the table was built again.
  let held: string | undefined;

  const focused = () => [...cells].find(([, cell]) => cell === document.activeElement)?.[0];
  function tabStop(cell: HTMLButtonElement) {
    if (entrance) entrance.tabIndex = -1;
    entrance = cell;
    cell.tabIndex = 0;
  }
  function label(title: string, row = false) {
    const span = document.createElement("span");
    span.textContent = title;
    span.classList.toggle("row", row);
    box.append(span);
    return span;
  }
  function move(event: KeyboardEvent, rows: Row[], row: number, hour: number) {
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    const target = cells.get(`${rows[row + step[0]]?.key}/${hour + step[1]}`);
    if (!target || target.disabled) return;
    tabStop(target);
    target.focus();
  }

  return {
    get size() {
      return cells.size;
    },
    clear() {
      held = focused();
      active = undefined;
      entrance = undefined;
      cells.clear();
      box.replaceChildren();
    },
    build({ kind, rows, columns, current, entry }: Layout) {
      box.classList.toggle("year", kind === "month");
      label("UTC", true);
      for (const { hour, label: words, title } of columns) {
        const tick = label(words);
        if (title) tick.title = title;
        if (hour === current) tick.classList.add("current");
      }
      for (const [index, row] of rows.entries()) {
        label(row.name, true);
        for (const { hour } of columns) {
          const cell = document.createElement("button");
          cell.type = "button";
          cell.disabled = true;
          cell.tabIndex = -1;
          if (hour === current && row === entry) tabStop(cell);
          cell.dataset.hour = String(hour);
          cell.dataset[kind] = String(row.id);
          cell.ariaLabel = `${row.name}, ${hour} h`;
          if (hour === current) cell.className = "current";
          cell.onkeydown = (event) => move(event, rows, index, hour);
          cell.onclick = () => {
            on.select(row.key, hour);
            on.preview(cell.title);
          };
          cell.onfocus = cell.onpointerenter = () => on.preview(cell.title);
          box.append(cell);
          cells.set(`${row.key}/${hour}`, cell);
        }
      }
    },
    fill(key: number, hour: number, look: { shade: string; title: string }, proof = false) {
      const id = `${key}/${hour}`;
      const cell = cells.get(id);
      if (!cell) return;
      cell.classList.toggle("proof", proof);
      cell.style.background = look.shade;
      cell.title = look.title;
      cell.ariaLabel = look.title;
      cell.disabled = false;
      if (id !== held) return;
      held = undefined;
      if (document.activeElement !== document.body) return;
      tabStop(cell);
      cell.focus({ preventScroll: true });
    },
    // Outlines the cell that the map shows.
    mark(key: number, hour: number) {
      active?.removeAttribute("aria-current");
      active = cells.get(`${key}/${hour}`);
      active?.setAttribute("aria-current", "true");
      if (active) tabStop(active);
    },
    // Scrolls an hour into the middle, or the cell with the focus.
    reveal(hour: number) {
      const own = held ?? focused();
      const target = box.querySelector<HTMLElement>(`[data-hour="${own?.split("/")[1] ?? hour}"]`);
      if (target)
        scroller.scrollLeft =
          target.offsetLeft - (scroller.clientWidth + 42 - target.offsetWidth) / 2;
    },
    proven: () => box.querySelector(".proof") !== null,
  };
}
