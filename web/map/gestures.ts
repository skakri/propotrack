import type { Spot } from "./view.ts";

// Turns fingers, mouse and wheel into what they mean for the map. Spots are relative to its centre.
export function gestures(
  canvas: HTMLCanvasElement,
  on: {
    // Starts a drag. The returned function gets the distance from the start.
    grab: () => (x: number, y: number) => void;
    zoom: (factor: number, from?: Spot, to?: Spot) => void;
    tap: (spot: Spot) => void;
  },
) {
  let drag: { x: number; y: number; move: ReturnType<typeof on.grab> } | undefined;
  const pointers = new Map<number, Spot>();
  const position = (e: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    return {
      x: e.clientX - box.left - box.width / 2,
      y: e.clientY - box.top - box.height / 2,
    };
  };
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, position(e));
    // A second finger turns the gesture into a pinch, which must not end as a tap.
    drag = pointers.size === 1 ? { x: e.clientX, y: e.clientY, move: on.grab() } : undefined;
  };
  canvas.onpointermove = (e) => {
    const before = pointers.get(e.pointerId);
    const now = position(e);
    // Also while dragging, since a second finger measures from here.
    if (before) pointers.set(e.pointerId, now);
    if (before && pointers.size === 2) {
      for (const [id, other] of pointers) {
        if (id === e.pointerId) continue;
        const gap = (p: Spot) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
        const middle = (p: Spot) => ({ x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 });
        on.zoom(gap(now) / gap(before), middle(before), middle(now));
      }
      return;
    }
    drag?.move(e.clientX - drag.x, e.clientY - drag.y);
  };
  canvas.onpointercancel = (e) => {
    pointers.delete(e.pointerId);
    drag = undefined;
  };
  canvas.onpointerup = (e) => {
    pointers.delete(e.pointerId);
    if (drag && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5)
      on.tap({ x: e.offsetX - canvas.clientWidth / 2, y: e.offsetY - canvas.clientHeight / 2 });
    drag = undefined;
  };
  canvas.onwheel = (e) => {
    e.preventDefault();
    if (e.deltaY) on.zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2);
  };
}
