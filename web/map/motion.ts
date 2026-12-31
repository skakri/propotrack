import type { Offset } from "../shared/types.ts";
import type { MapView } from "./view.ts";

// Changes of the view that take several frames. `refine` asks for a sharp map, `settled` when no
// further movement follows.
export function motion(
  canvas: HTMLCanvasElement,
  view: MapView,
  draw: () => void,
  refine: (settled: boolean) => void,
) {
  let gliding = 0;
  let goal = 1;
  // Set while the chart opens or closes.
  let follow: (() => void) | undefined;

  function stop() {
    cancelAnimationFrame(gliding);
    gliding = 0;
  }
  return {
    stop,
    // Whether the canvas is changing its height. Catches up with it, or the scale would drift.
    follow() {
      follow?.();
      return Boolean(follow);
    },
    // The zoom a glide by this factor would end at. Repeated clicks add up.
    next: (factor: number) => view.limit((gliding ? goal : view.zoom) * factor),
    // Only the last frame asks for a sharp patch.
    glide(target: number) {
      stop();
      goal = target;
      const start = view.zoom;
      let begun: number | undefined;
      const frame = (now: number) => {
        begun ??= now;
        const t = Math.min(1, (now - begun) / 250);
        const next = t === 1 ? goal : start * (goal / start) ** (1 - (1 - t) ** 3);
        if (goal === 1 && view.zoom > 1) {
          // Drift back to the centre instead of jumping there at the end.
          const left = (next - 1) / (view.zoom - 1);
          view.moveTo(view.dx * left, view.dy * left);
        }
        view.zoomTo(next);
        draw();
        gliding = t < 1 ? requestAnimationFrame(frame) : 0;
        if (!gliding) refine(true);
      };
      gliding = requestAnimationFrame(frame);
    },
    // Runs a change that makes the map taller or shorter, such as opening the chart. The scale
    // stays, and so does the point in the middle, on every frame if the change is animated.
    hold(change: () => Animation | undefined, destination: () => Offset | undefined) {
      const before = view.fit();
      let height = canvas.clientHeight;
      const animation = change();
      const step = () => {
        if (canvas.clientHeight === height) return;
        height = canvas.clientHeight;
        stop();
        view.keep(before, destination());
        draw();
      };
      step();
      follow = animation && step;
      animation?.finished
        .catch(() => {})
        .then(() => {
          if (follow !== step) return;
          follow = undefined;
          step();
          refine(true);
        });
    },
  };
}
