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

// Scan for one numeric property. JSON.parse on the 2.5 MB file costs over twice the CPU time.
function column(text: string, name: string) {
  // Omit the leading quote. Searching for a rare first letter is much faster.
  const key = `${name}":`;
  const values: number[] = [];
  for (let i = text.indexOf(key); i >= 0; i = text.indexOf(key, i)) {
    i += key.length;
    const value = text.slice(i, i + 24).trimStart();
    // The metadata block describes each variable with an object under the same name.
    if (!value.startsWith("{")) values.push(Number.parseFloat(value));
  }
  return values;
}

// NOAA GloTEC: 72 x 72 cells, 5 degrees of longitude by 2.5 of latitude from 177.5 W, 88.75 S.
// Resample to the 5-degree model nodes. foF2 is in units of 10 kHz, coverage runs from 0 to 20.
export function glotec(text: string, time: number): F2 {
  const density = column(text, "NmF2");
  const quality = column(text, "quality_flag");
  if (
    density.length !== 72 * 72 ||
    quality.length !== density.length ||
    !density.every((n) => n > 1e9 && n < 1e14) ||
    !quality.every((q) => q >= 0 && q <= 5) ||
    !/"coordinates":\s*\[\s*-177\.5,\s*-88\.75\s*\]/.test(text.slice(0, 2000))
  )
    throw Error("Invalid glotec");
  const plasma = density.map((n) => 8.98e-6 * Math.sqrt(n));
  const fo: number[] = [];
  const cover: number[] = [];
  for (let row = 0; row < 37; row++)
    for (let col = 0; col < 72; col++) {
      // Each node sits between four cells. The poles have only one row beside them.
      const south = Math.max(0, 2 * row - 1) * 72;
      const north = Math.min(71, 2 * row) * 72;
      const west = (col + 71) % 72;
      const cells = [south + west, south + col, north + west, north + col];
      fo.push(Math.round(cells.reduce((sum, i) => sum + plasma[i], 0) * 25));
      cover.push(cells.reduce((sum, i) => sum + quality[i], 0));
    }
  return { time, fo, cover };
}
