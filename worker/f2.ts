// Inputs that adjust the monthly F2 climatology towards current conditions.
export type Flux = [seconds: number, sfi: number][];

// KC2G fits an effective solar flux to ionosonde data every 15 minutes. Keep one value per hour.
export function fluxHistory(data: { "24h": { time: number; sfi: number }[] }): Flux {
  const rows = data["24h"];
  if (
    !rows?.length ||
    !rows.every(({ time, sfi }) => Number.isFinite(time) && sfi >= 40 && sfi <= 400)
  )
    throw Error("Invalid essn");
  return rows
    .filter((_, i) => (rows.length - 1 - i) % 4 === 0)
    .map(({ time, sfi }) => [time, Math.round(sfi * 10) / 10]);
}

export type F2 = { time: number; fo: number[]; cover: number[] };

const cells = 72 * 72;

function corner(bytes: Uint8Array, end: number, lon: number, lat: number) {
  const text = new TextDecoder().decode(bytes.subarray(Math.max(0, end - 600), end));
  const point = text.slice(text.lastIndexOf('"coordinates":')).match(/-?[\d.]+/g);
  return Number(point?.[0]) === lon && Number(point?.[1]) === lat;
}

// NOAA GloTEC: 72 x 72 cells, 5 degrees of longitude by 2.5 of latitude from 177.5 W, 88.75 S.
// Resample to the 5-degree model nodes. foF2 is in units of 10 kHz, coverage runs from 0 to 20.
//
// The file is 2.5 MB and the invocation has 10 ms of CPU time, usually on a cold start where
// JavaScript runs unoptimised. So search natively for one rare letter per value, and skip half
// of each cell because all cells have nearly the same length. Measure cold before changing this.
export function glotec(bytes: Uint8Array, time: number): F2 {
  const plasma = new Float64Array(cells);
  const quality = new Uint8Array(cells);
  const skip = Math.floor((bytes.length / cells) * 0.5);
  let i = 0;
  for (let n = 0; n < cells; ) {
    i = bytes.indexOf(78, i); // N of NmF2
    if (i < 0) throw Error("Invalid glotec");
    if (bytes[i + 1] !== 109) {
      i++;
      continue;
    }
    i += 6;
    if (bytes[i] === 32) i++;
    // The metadata block describes each variable with an object under the same name.
    if (bytes[i] === 123) continue;
    let density = 0;
    let digit = bytes[i];
    while (digit >= 48 && digit <= 57) {
      density = density * 10 + digit - 48;
      digit = bytes[++i];
    }
    const start = i;
    i = bytes.indexOf(113, i) + 14; // q of quality_flag
    if (bytes[i] === 32) i++;
    const flag = bytes[i] - 48;
    // An exponent or a missing value leaves the density out of range.
    if (!(density > 1e9 && density < 1e14 && flag >= 0 && flag <= 5 && i - start < 100))
      throw Error("Invalid glotec");
    if (
      (n === 0 && !corner(bytes, i, -177.5, -88.75)) ||
      (n === cells - 1 && !corner(bytes, i, 177.5, 88.75))
    )
      throw Error("Invalid glotec");
    plasma[n] = 8.98e-6 * Math.sqrt(density);
    quality[n++] = flag;
    i += skip;
  }
  const fo: number[] = [];
  const cover: number[] = [];
  for (let row = 0; row < 37; row++) {
    // Each node sits between four cells. The poles have only one row beside them.
    const south = Math.max(0, 2 * row - 1) * 72;
    const north = Math.min(71, 2 * row) * 72;
    for (let col = 0; col < 72; col++) {
      const west = (col + 71) % 72;
      const a = south + west;
      const b = south + col;
      const c = north + west;
      const d = north + col;
      fo.push(Math.round((plasma[a] + plasma[b] + plasma[c] + plasma[d]) * 25));
      cover.push(quality[a] + quality[b] + quality[c] + quality[d]);
    }
  }
  return { time, fo, cover };
}
