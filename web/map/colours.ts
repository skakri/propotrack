import type { Frame } from "../engine/messages.ts";
import { tint } from "../engine/raster.ts";
import { context } from "../shared/canvas.ts";

function fill(target: HTMLCanvasElement, frame: Frame, support: boolean, night: boolean) {
  const { size, pixels } = frame;
  target.width = size;
  target.height = pixels.length / (size * 4);
  const bitmap = context(target);
  const image = bitmap.createImageData(size, target.height);
  tint(pixels, image.data, support, night);
  bitmap.putImageData(image, 0, 0);
}

// The coloured globe: the whole map, and on top a sharper drawing of the part in view.
export type Colours = ReturnType<typeof createColours>;
export function createColours() {
  let raster = document.createElement("canvas");
  let detail = document.createElement("canvas");
  let patch: Frame["view"];
  // The last frame, and the last one of the whole map.
  let last: Frame | undefined;
  let whole: Frame | undefined;
  return {
    paint(frame: Frame, support: boolean, night: boolean) {
      patch = frame.view;
      if (!patch) whole = frame;
      // The same frame again means that a layer was switched, which also changes the map around it.
      else if (frame === last && whole) fill(raster, whole, support, night);
      last = frame;
      fill(patch ? detail : raster, frame, support, night);
    },
    clear() {
      raster.width = 0;
      patch = undefined;
      whole = undefined;
    },
    // Replaces canvases that may have lost their memory. The next paint() fills them.
    renew() {
      raster = document.createElement("canvas");
      detail = document.createElement("canvas");
    },
    draw(ctx: CanvasRenderingContext2D, r: number) {
      if (raster.width) ctx.drawImage(raster, -r, -r, 2 * r, 2 * r);
      if (patch)
        ctx.drawImage(detail, r * patch.left, r * patch.top, r * patch.width, r * patch.height);
    },
  };
}
