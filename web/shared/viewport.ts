// Normalized map coordinates, with the rim at ±1 and y increasing downwards.
export type Viewport = { left: number; top: number; width: number; height: number };

export function viewport(
  w: number,
  h: number,
  dx: number,
  dy: number,
  r: number,
): Viewport | undefined {
  if (r <= 0 || !w || !h) return;
  const left = Math.max(-1, (-w / 2 - dx) / r);
  const top = Math.max(-1, (-h / 2 - dy) / r);
  const width = Math.min(1, (w / 2 - dx) / r) - left;
  const height = Math.min(1, (h / 2 - dy) / r) - top;
  if (width >= 2 && height >= 2) return;
  return { left, top, width, height };
}

export const detailSize = 420;
export function dimensions(view: Viewport): readonly [width: number, height: number] {
  // Keep the sample budget bounded even at maximum zoom.
  const scale = detailSize / Math.max(view.width, view.height);
  return [Math.round(view.width * scale) || 1, Math.round(view.height * scale) || 1];
}

// Kilometres between range rings and between their labels, at least 32 and 45 pixels apart.
export function spacing(pixelsPerKm: number) {
  const fit = (pixels: number, base = 1) =>
    [250, 500, 1000, 2500].find((km) => km % base === 0 && km * pixelsPerKm >= pixels) ?? 5000;
  const step = fit(32);
  return { step, labels: fit(45, step) };
}
