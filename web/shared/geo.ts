import type { Offset, Point } from "./types.ts";
export const rim = Math.PI * 6371.393;
export const rad = Math.PI / 180;
export function station(input: string): Point | undefined {
  const value = input.trim().toUpperCase();
  if (/^[A-R]{2}\d{2}([A-X]{2})?$/.test(value)) {
    const letter = (i: number) => value.charCodeAt(i) - 65;
    const axis = (i: number) =>
      letter(i) * 10 +
      Number(value[i + 2]) -
      90 +
      (value.length === 6 ? (letter(i + 4) + 0.5) / 24 : 0.5);
    return { lat: axis(1), lon: 2 * axis(0) };
  }
  if (!/^[+-]?\d+(\.\d+)?\s*,\s*[+-]?\d+(\.\d+)?$/.test(value)) return;
  const [lat = Number.NaN, lon = Number.NaN] = value.split(",").map(Number);
  if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
}

export function locator(p: Point) {
  const axis = (x: number) => Math.min(179.999999, x + 90);
  const x = axis(p.lon / 2),
    y = axis(p.lat);
  const letter = (n: number) => String.fromCharCode(65 + Math.floor(n));
  return (
    letter(x / 10) +
    letter(y / 10) +
    Math.floor(x % 10) +
    Math.floor(y % 10) +
    letter((x % 1) * 24) +
    letter((y % 1) * 24)
  );
}

// Points closer together than `detail`, a fraction of the map radius, are dropped. The default
// halves the drawing time while panning and stays below four pixels at the highest zoom.
export function outlines(data: ArrayBuffer, home: Point, detail = 0.001) {
  const bytes = new DataView(data);
  let cursor = 6;
  function count() {
    const n = bytes.getInt32(cursor);
    cursor += 4;
    return n;
  }

  function angle() {
    const v = bytes.getInt16(cursor);
    cursor += 2;
    return (v * rad) / 100;
  }

  const s = Math.sin(home.lat * rad),
    c = Math.cos(home.lat * rad);
  return Array.from({ length: bytes.getUint8(5) }, () => {
    cursor++;
    const path = new Path2D();
    for (let n = count(); n > 0; n--) {
      let lastX = 2,
        lastY = 2;
      for (let i = count(); i > 0; i--) {
        const phi = angle(),
          lambda = angle() - home.lon * rad;
        const east = Math.cos(phi) * Math.sin(lambda);
        const north = c * Math.sin(phi) - s * Math.cos(phi) * Math.cos(lambda);
        const length = Math.hypot(north, east);
        const distance =
          Math.atan2(length, s * Math.sin(phi) + c * Math.cos(phi) * Math.cos(lambda)) / Math.PI;
        const x = (distance * east) / (length || 1),
          y = (-distance * north) / (length || 1);
        const step = Math.hypot(x - lastX, y - lastY);
        if (step < detail && i > 1) continue;
        if (step > 0.2) path.moveTo(x, y);
        else path.lineTo(x, y);
        lastX = x;
        lastY = y;
      }
    }
    return path;
  });
}

// Map-plane kilometres, east and north, for the destination grid centre.
export function project(home: Point, destination: Point): Offset {
  const phi = destination.lat * rad;
  const delta = (destination.lon - home.lon) * rad;
  const s = Math.sin(home.lat * rad),
    c = Math.cos(home.lat * rad);
  const east = Math.cos(phi) * Math.sin(delta);
  const north = c * Math.sin(phi) - s * Math.cos(phi) * Math.cos(delta);
  const length = Math.hypot(north, east);
  const distance =
    (Math.atan2(length, s * Math.sin(phi) + c * Math.cos(phi) * Math.cos(delta)) * rim) / Math.PI;
  return [(distance * east) / (length || 1), (distance * north) / (length || 1)];
}
