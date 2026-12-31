import { minute } from "./periods.ts";

// Inputs that adjust the monthly F2 climatology towards current conditions.
export type Flux = [seconds: number, sfi: number][];

// KC2G fits an effective sunspot number to ionosonde data every 15 minutes. Keep one value per hour.
// Convert it with the curve that ion.rs inverts. KC2G's own `sfi` uses a tenth of its square term.
export function fluxHistory(data: { "24h": { time: number; ssn: number }[] }, now: number): Flux {
  const rows = data["24h"];
  // Seconds in ascending order. Milliseconds would lie far ahead.
  const latest = (now + 15 * minute) / 1000;
  if (
    !rows?.length ||
    !rows.every(
      ({ time, ssn }, i) =>
        Number.isFinite(time) &&
        time > (rows[i - 1]?.time ?? -1) &&
        time <= latest &&
        Number.isFinite(ssn) &&
        ssn >= -30 &&
        ssn <= 350,
    )
  )
    throw Error("Invalid essn");
  return rows
    .filter((_, i) => (rows.length - 1 - i) % 4 === 0)
    .map(({ time, ssn }) => [
      time,
      Math.round((63.75 + 0.728 * ssn + 0.00089 * ssn * ssn) * 10) / 10,
    ]);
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
// JavaScript runs unoptimised. Receiving it whole costs more than parsing it, so reuse one small
// buffer. Search natively for one rare letter per value and skip the start of each 480-byte cell.
// Measure in workerd before changing this. Node timings are misleading.
export async function glotec(
  body: ReadableStream<Uint8Array>,
  time: number,
  chunk = 65536,
): Promise<F2> {
  const reader = body.getReader({ mode: "byob" });
  const plasma = new Float64Array(cells);
  const quality = new Uint8Array(cells);
  let buffer = new ArrayBuffer(chunk);
  // The buffer starts with `kept` bytes from the previous read. The search resumes at `i`.
  let kept = 0;
  let i = 0;
  let n = 0;
  let gaps = 0;
  while (n < cells) {
    const wanted = chunk - kept;
    const { value } = await reader.readAtLeast(wanted, new Uint8Array(buffer, kept, wanted));
    if (!value) throw Error("Invalid glotec");
    const last = value.length < wanted;
    buffer = value.buffer as ArrayBuffer;
    const bytes = new Uint8Array(buffer, 0, kept + value.length);
    while (n < cells) {
      const key = bytes.indexOf(78, i); // N of NmF2
      // Wait for more when the density and flag might be cut off.
      if (key < 0 || (!last && key + 130 > bytes.length)) {
        i = key < 0 ? Math.max(i, bytes.length) : key;
        break;
      }
      i = key + 1;
      if (bytes[i] !== 109) continue;
      i += 5;
      if (bytes[i] === 32) i++;
      let density = 0;
      let digit = bytes[i] ?? 0;
      while (digit >= 48 && digit <= 57) {
        density = density * 10 + digit - 48;
        digit = bytes[++i] ?? 0;
      }
      const start = i;
      // A few cells may hold -999 for no value, whatever their quality flag says.
      const gap =
        bytes[i] === 45 && bytes[i + 1] === 57 && bytes[i + 2] === 57 && bytes[i + 3] === 57;
      if (gap && ++gaps > cells / 20) throw Error("Invalid glotec");
      i = bytes.indexOf(113, i) + 14; // q of quality_flag
      if (bytes[i] === 32) i++;
      const flag = (bytes[i] ?? 0) - 48;
      // An exponent or a missing value leaves the density out of range.
      if (
        !(
          (gap || (density > 1e9 && density < 1e14)) &&
          flag >= 0 &&
          flag <= 5 &&
          i - start < 100
        ) ||
        (n === 0 && !corner(bytes, i, -177.5, -88.75)) ||
        (n === cells - 1 && !corner(bytes, i, 177.5, 88.75))
      )
        throw Error("Invalid glotec");
      plasma[n] = 8.98e-6 * Math.sqrt(density);
      quality[n++] = gap ? 0 : flag;
      i += 230;
    }
    if (n < cells && last) throw Error("Invalid glotec");
    // Keep enough before the next value for its coordinates.
    const from = Math.max(0, Math.min(i, bytes.length) - 700);
    bytes.copyWithin(0, from);
    kept = bytes.length - from;
    i -= from;
  }
  await reader.cancel();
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
      const pa = plasma[a] ?? 0;
      const pb = plasma[b] ?? 0;
      const pc = plasma[c] ?? 0;
      const pd = plasma[d] ?? 0;
      const sum = pa + pb + pc + pd;
      const known = +(pa > 0) + +(pb > 0) + +(pc > 0) + +(pd > 0);
      fo.push(known && Math.round((sum * 100) / known));
      cover.push((quality[a] ?? 0) + (quality[b] ?? 0) + (quality[c] ?? 0) + (quality[d] ?? 0));
    }
  }
  return { time, fo, cover };
}
