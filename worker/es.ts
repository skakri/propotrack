// Publish regional averages only. Never serve upstream station records.
type Reading = {
  source: string;
  time: string;
  cs: number;
  foes: number;
  fof2?: number | null;
  md?: string | null;
  station: { latitude: string; longitude: string };
};

// Group fresh, credible GIRO readings into two-degree bins.
function bins(records: Reading[], time: number) {
  if (!Array.isArray(records) || !records.length) throw Error("Invalid KC2G response");
  const result = new Map<string, { lat: number; lon: number; rows: Reading[] }>();
  for (const row of records) {
    if (row?.source !== "giro" || !row.station || !row.time) continue;
    const age = time - Date.parse(String(row.time).replace(/Z?$/, "Z"));
    const latitude = Number(row.station.latitude);
    const longitude = Number(row.station.longitude);
    if (
      !(
        age >= 0 &&
        age <= 20 * 60000 &&
        Number.isFinite(row.cs) &&
        (row.cs === -1 || row.cs > 0) &&
        Math.abs(latitude) <= 90 &&
        longitude >= -180 &&
        longitude <= 360
      )
    )
      continue;
    const lat = Math.round(latitude / 2) * 2;
    const lon = ((Math.round(longitude / 2) * 2 + 540) % 360) - 180;
    const key = `${lat}/${lon}`;
    const bin = result.get(key) ?? { lat, lon, rows: [] };
    bin.rows.push(row);
    result.set(key, bin);
  }
  return [...result.values()];
}

function mean(values: unknown[], min: number, max: number) {
  const valid = values.map(Number).filter((v) => v > min && v <= max);
  if (valid.length) return valid.reduce((sum, v) => sum + v, 0) / valid.length;
}

export function regions(records: Reading[], time: number) {
  return bins(records, time).flatMap(({ lat, lon, rows }) => {
    const foes = mean(
      rows.map((row) => row.foes),
      0,
      30,
    );
    // Spherical secant factor for a 2000 km path at 110 km (see src/es.rs).
    const muf = 2 * Math.round(((foes ?? 0) * 5.3822) / 2);
    return muf > 0 ? [{ lat, lon, muf }] : [];
  });
}

// Regional foF2 in MHz and, when reported, M(3000)F2.
export function layers(records: Reading[], time: number) {
  return bins(records, time).flatMap(({ lat, lon, rows }) => {
    // A reading without a plausible foF2 says nothing reliable about M either.
    const valid = rows.filter(({ fof2 }) => fof2 && fof2 > 0.5 && fof2 <= 25);
    const fo = mean(
      valid.map((row) => row.fof2),
      0.5,
      25,
    );
    const m = mean(
      valid.map((row) => row.md),
      1.5,
      4.5,
    );
    if (!fo) return [];
    return [{ lat, lon, fo: Math.round(fo * 10) / 10, ...(m && { m: Math.round(m * 20) / 20 }) }];
  });
}
