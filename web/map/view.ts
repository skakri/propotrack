import { rim } from "../shared/geo.ts";
import type { Offset } from "../shared/types.ts";
import { viewport } from "../shared/viewport.ts";

// A spot on the canvas in CSS pixels from its centre, with y increasing downwards.
export type Spot = { x: number; y: number };
export type MapView = ReturnType<typeof createView>;
// Room around the globe for the compass.
const margin = 36;
// Destinations stay this far from the edge.
const inset = 24;

// Which part of the map the canvas shows. Changes take effect with scale(), before drawing.
export function createView(size: () => { width: number; height: number }, saved: number) {
  let zoom = 1;
  let dx = 0;
  let dy = 0;
  let radius = 1;
  // How much shorter the open chart makes the map. The saved zoom is for the full height.
  let squeeze = 1;
  // Keeping the scale of a map that got shorter can push the zoom beyond ten.
  const limit = (value: number) => Math.max(1, Math.min(Math.max(10, zoom), value));
  zoom = limit(saved);
  // The radius of the whole map.
  const fit = () => {
    const { width, height } = size();
    return Math.max(1, Math.min(width, height) / 2 - margin);
  };
  const clamp = (offset: number) => Math.max(-radius, Math.min(radius, offset));

  return {
    get zoom() {
      return zoom;
    },
    get dx() {
      return dx;
    },
    get dy() {
      return dy;
    },
    get radius() {
      return radius;
    },
    limit,
    fit,
    full: (value: number) => Math.max(1, value / squeeze),
    visible() {
      const { width, height } = size();
      return viewport(width, height, dx, dy, radius);
    },
    // Fits the radius to the zoom and the canvas. The offset grows along with it.
    scale() {
      const next = fit() * zoom;
      dx *= next / radius;
      dy *= next / radius;
      radius = next;
    },
    // The place at a spot, with the rim at 1 and north up.
    at: ({ x, y }: Spot): Spot => ({ x: (x - dx) / radius, y: -(y - dy) / radius }),
    // The spot of a place in map kilometres.
    spot: ([x, y]: Offset): Spot => ({
      x: (x / rim) * radius + dx,
      y: (-y / rim) * radius + dy,
    }),
    // Zooms while moving the place under `from` to `to`.
    zoomTo(next: number, from: Spot = { x: 0, y: 0 }, to = from) {
      const factor = next / zoom;
      zoom = next;
      const shift = (offset: number, a: number, b: number) =>
        zoom === 1 ? 0 : clamp(offset - a + b / factor);
      dx = shift(dx, from.x, to.x);
      dy = shift(dy, from.y, to.y);
    },
    moveTo(x: number, y: number) {
      dx = clamp(x);
      dy = clamp(y);
    },
    // Puts the station back in the middle.
    center(next: number) {
      zoom = next;
      dx = dy = 0;
      radius = fit() * zoom;
    },
    // Keeps the scale after the canvas got taller or shorter. `before` is the earlier fit().
    keep(before: number, destination?: Offset) {
      squeeze = Math.max(1, before / fit());
      zoom = Math.max(1, radius / fit());
      if (zoom < 1.001) {
        zoom = 1;
        dx = dy = 0;
      } else if (destination) {
        // Move just enough to show a destination that would end up outside.
        const edge = size().height / 2 - inset;
        const y = dy - (destination[1] / rim) * radius;
        dy += Math.max(-edge, Math.min(edge, y)) - y;
      }
    },
  };
}
