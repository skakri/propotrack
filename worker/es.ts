// Publish regional single-hop MUF bands only. Never serve upstream station records.
type Reading = {
  source: string;
  time: string;
  cs: number;
  foes: number;
  station: { latitude: string; longitude: string };
};

export function regions(records: Reading[], time: number) {
  if (!Array.isArray(records) || !records.length) throw Error("Invalid KC2G response");
  const bins = new Map<string, { lat: number; lon: number; sum: number; count: number }>();
  for (const row of records) {
    if (row?.source !== "giro" || !row.station || !row.time) continue;
    const age = time - Date.parse(String(row.time).replace(/Z?$/, "Z"));
    const latitude = Number(row.station.latitude);
    const longitude = Number(row.station.longitude);
    if (
      !(
        age >= 0 &&
        age <= 20 * 60000 &&
        Number.isFinite(row.foes) &&
        row.foes > 0 &&
        row.foes <= 30 &&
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
    const bin = bins.get(key) ?? { lat, lon, sum: 0, count: 0 };
    bin.sum += row.foes;
    bin.count++;
    bins.set(key, bin);
  }
  // Spherical secant factor for a 2000 km path at 110 km (see src/es.rs).
  return Array.from(bins.values(), ({ lat, lon, sum, count }) => ({
    lat,
    lon,
    muf: 2 * Math.round(((sum / count) * 5.3822) / 2),
  })).filter((region) => region.muf > 0);
}
