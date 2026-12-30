export const minute = 60000;
export function solar(text: string, time: number) {
  return solarSeries(text)(time);
}
export function solarSeries(text: string) {
  const rows: { "time-tag": string; "predicted_f10.7": number }[] = JSON.parse(text);
  if (!Array.isArray(rows)) throw Error("Invalid solar series");
  return (time: number) => {
    const month = new Date(time).toISOString().slice(0, 7);
    const flux = rows.find((row) => row["time-tag"] === month)?.["predicted_f10.7"];
    if (flux && Number.isFinite(flux) && flux >= 60 && flux <= 400) return flux;
  };
}

export function planetary(text: string, time: number) {
  return kpSeries(text)(time);
}
export function kpSeries(text: string) {
  const rows: { time_tag: string; kp: number; observed: string; minutes?: number }[] =
    JSON.parse(text);
  if (!Array.isArray(rows)) throw Error("Invalid Kp series");
  return (time: number) =>
    rows.find((row) => {
      const age = time - Date.parse(row.time_tag.replace(/Z?$/, "Z"));
      return (
        age >= 0 &&
        age < (row.minutes ?? 180) * minute &&
        Number.isFinite(row.kp) &&
        row.kp >= 0 &&
        row.kp <= 9
      );
    });
}

export function absorption(text: string, time: number) {
  const stamp = /Valid At :\s*([\d-]+) (\d\d:\d\d)/.exec(text);
  if (!stamp) return;
  const valid = Date.parse(`${stamp[1]}T${stamp[2]}Z`);
  if (!(time >= valid && time - valid < 60 * minute)) return;
  const grid = new Float32Array(8100);
  let row = 0;
  for (const line of text.split("\n")) {
    const [lat, cells] = line.split("|");
    if (!cells) continue;
    const values = cells.trim().split(/\s+/).map(Number);
    if (
      Number(lat) !== 89 - row * 2 ||
      values.length !== 90 ||
      values.some((v) => !Number.isFinite(v) || v < 0)
    )
      return;
    grid.set(values, row++ * 90);
  }
  if (row === 90) return { grid, valid, status: status(text) };
}
// NOAA's own scale: flares from M1, proton events from 10 pfu. Short data delays are routine.
function status(text: string) {
  const flare = /X-RAY Message :\s*(Moderate|Strong|Severe|Extreme)/i.test(text);
  const proton = /Proton Message :\s*(Minor|Moderate|Strong|Severe|Extreme)/i.test(text);
  // From X1, where NOAA's scale expects wide blackouts on the daylight side (R3).
  const strong = /X-RAY Message :\s*(Severe|Extreme)/i.test(text);
  if (flare && proton) return strong ? "Strong flare + proton" : "Flare + proton";
  if (strong) return "Strong flare";
  if (flare) return "Flare absorption";
  if (proton) return "Proton absorption";
  const late = /NO NEW X-RAY FLUX FOR (\d+) (\w+)/i.exec(text);
  if (late && (Number(late[1]) > 15 || !/^MIN/i.test(late[2]))) return "X-ray data late";
  // From C2 or twice the usual level. The map counts it, but it is no event.
  if (/X-RAY Message :\s*Elevated/i.test(text)) return "X-rays above normal";
}

// Sine of the sun's elevation. The same sun as in geo.rs.
function sunlight(time: number) {
  const rad = Math.PI / 180;
  const n = time / 86400000 - 10957.5;
  const g = (357.528 + 0.9856003 * n) * rad;
  const l = (280.46 + 0.9856474 * n + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const tilt = 23.439 * rad;
  const decl = Math.asin(Math.sin(tilt) * Math.sin(l));
  const east = Math.atan2(Math.cos(tilt) * Math.sin(l), Math.cos(l)) / rad;
  const noon = east - 280.46061837 - 360.98564736629 * n;
  return (lat: number, lon: number) =>
    Math.sin(lat * rad) * Math.sin(decl) +
    Math.cos(lat * rad) * Math.cos(decl) * Math.cos((lon - noon) * rad);
}

// A proton event blacks out the polar caps for days, long after a flare has faded. NOAA's recovery
// time, 24.235 log10(flux / 15) hours, means a tenth of the flux after each 24.235 hours. Absorption
// follows its square root. NOAA's formulas give more of it in daylight, blended from 10° below the
// horizon to 10° above. The share at night depends on the energies of the protons, so a quarter is
// an assumption. https://www.spaceweather.gov/content/global-d-region-absorption-prediction-documentation
const night = 0.25;
type Drap = NonNullable<ReturnType<typeof absorption>>;
export function held({ grid, valid, status }: Drap, time: number): Drap | undefined {
  const hours = (time - valid) / (60 * minute);
  if (!/proton/i.test(status ?? "") || hours > 72) return;
  const [then, later] = [sunlight(valid), sunlight(time)];
  const share = (sine: number) => {
    const elevation = (Math.asin(Math.max(-1, Math.min(1, sine))) * 180) / Math.PI;
    return night + (1 - night) * Math.max(0, Math.min(1, (elevation + 10) / 20));
  };
  const fade = 10 ** (-hours / 48.47);
  // Protons do not reach low latitudes, so the maximum there belongs to X-rays.
  const xray = grid.subarray(30 * 90, 60 * 90).reduce((a, b) => Math.max(a, b), 0);
  return {
    // The grid holds the frequency that loses 1 dB. Losses add up in its power of 1.5.
    grid: grid.map((mhz, i) => {
      const lat = 89 - 2 * Math.floor(i / 90);
      const lon = 4 * (i % 90) - 178;
      if (Math.abs(lat) < 40) return 0;
      const sine = then(lat, lon);
      const loss = mhz ** 1.5 - xray ** 1.5 * Math.max(0, sine) ** 1.125;
      return (Math.max(0, loss) * fade * (share(later(lat, lon)) / share(sine))) ** (2 / 3);
    }),
    valid,
    status: "Proton absorption, held",
  };
}

export function oval(text: string, time: number) {
  const data = JSON.parse(text);
  const observed = Date.parse(data["Observation Time"]);
  const valid = Date.parse(data["Forecast Time"]);
  if (!(observed <= time && time <= valid + 15 * minute && time <= observed + 90 * minute)) return;
  const grid = new Uint8Array(360 * 181);
  if (data.coordinates.length !== grid.length) return;
  for (const [lon, lat, value] of data.coordinates) {
    if (lon < 0 || lon >= 360 || lat < -90 || lat > 90 || !Number.isFinite(value)) return;
    // NOAA has false aurora on both edges of the southern half: the equator and the pole.
    if (Math.abs(lat) > 10) grid[lon * 181 + lat + 90] = Math.min(100, Math.max(0, value));
  }
  // The row at 89° south is sound, so it stands in for the pole.
  for (let i = 0; i < grid.length; i += 181) grid[i] = grid[i + 1];
  return { grid, valid };
}

export type EsSnapshot = {
  time: number;
  cells: { lat: number; lon: number; muf: number }[];
};

function sporadic(snapshot: EsSnapshot, time: number): EsSnapshot | undefined {
  const { cells } = snapshot;
  if (time - snapshot.time > 20 * minute || !Array.isArray(cells)) return;
  if (
    !cells.every(
      ({ lat, lon, muf }) =>
        Number.isFinite(lat) &&
        Math.abs(lat) <= 90 &&
        Number.isFinite(lon) &&
        Math.abs(lon) <= 180 &&
        Number.isFinite(muf) &&
        muf > 0 &&
        muf <= 162,
    )
  )
    return;
  return { time: snapshot.time, cells };
}

export type Flux = [seconds: number, sfi: number][];

export type F2 = { time: number; fo: Float32Array; cover: Float32Array };

function peak(f2?: { time: number; fo: number[]; cover: number[] }): F2 | undefined {
  const complete = (values: unknown, max: number) =>
    Array.isArray(values) &&
    values.length === 37 * 72 &&
    values.every((v) => Number.isFinite(v) && v >= 0 && v <= max);
  if (!f2 || !Number.isFinite(f2.time) || !complete(f2.fo, 9000) || !complete(f2.cover, 20)) return;
  return {
    time: f2.time,
    fo: Float32Array.from(f2.fo, (v) => v / 100),
    cover: Float32Array.from(f2.cover, (v) => v / 20),
  };
}

// Flatten to latitude, longitude, foF2 and M(3000)F2 for Rust. Zero marks an unknown M.
function f2Regions(rows?: { lat: number; lon: number; fo: number; m?: number }[]) {
  if (!Array.isArray(rows)) return;
  const valid = rows.every(
    ({ lat, lon, fo, m = 3 }) =>
      Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && fo > 0 && fo <= 25 && m >= 1.5 && m <= 4.5,
  );
  if (valid)
    return Float64Array.from(rows.flatMap(({ lat, lon, fo, m }) => [lat, lon, fo, m ?? 0]));
}

export type Ionosphere = NonNullable<ReturnType<typeof ionosphere>>;

// The collector omits any field whose source failed.
export function ionosphere(text: string, time: number) {
  const snapshot = JSON.parse(text);
  const age = time - snapshot.time;
  if (!(age >= 0 && age <= 40 * minute)) return;
  const flux: Flux | undefined =
    Array.isArray(snapshot.flux) &&
    snapshot.flux.every(
      ([at, sfi]: Flux[number]) => Number.isFinite(at) && Number.isFinite(sfi) && sfi >= 40,
    )
      ? snapshot.flux
      : undefined;
  return {
    time: snapshot.time as number,
    flux,
    f2: peak(snapshot.f2),
    regions: f2Regions(snapshot.regions),
    es: sporadic(snapshot, time),
  };
}

// Effective flux is a 24-hour fit. Hold the last value for three days, beyond the forecast range.
export function effectiveFlux(flux: Flux | undefined, time: number) {
  const row = flux?.filter(([at]) => at * 1000 <= time).at(-1);
  if (row && time - row[0] * 1000 <= 72 * 60 * minute) return row[1];
}

// What shapes the F2 layer on the map. After 12 hours the measured corrections have faded to
// about a tenth (see fade() in model.ts) and no longer deserve a mention.
type Basis = { flux?: number; effective: boolean; f2?: number; observed?: number };
export function basis({ flux, effective, f2, observed }: Basis, time: number) {
  const recent = (stamp?: number) => stamp !== undefined && time - stamp <= 12 * 60 * minute;
  const measured = [
    recent(f2) ? `GloTEC ${new Date(f2 ?? 0).toISOString().slice(11, 16)} UTC` : "",
    recent(observed) ? "GIRO" : "",
  ].filter(Boolean);
  if (!measured.length)
    measured.push(effective ? "KC2G flux" : flux ? "NOAA flux" : "Assumed flux");
  return ["CCIR", ...measured].join(", ");
}

// Says so when the map runs on saved data. A new snapshot normally arrives every ten minutes.
export function saved(collected: number | undefined, now: number, online: boolean) {
  const age = now - (collected ?? Number.NEGATIVE_INFINITY);
  if (online && age <= 40 * minute) return;
  // By then the effective flux has expired and only the monthly values are left.
  if (!collected || age > 72 * 60 * minute)
    return `${online ? "No recent data" : "Offline"}, typical conditions`;
  const stamp = new Date(collected);
  const day = stamp.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const date = age > 20 * 60 * minute ? `${day} ` : "";
  return `${online ? "Old data" : "Offline, data"} ${date}${stamp.toISOString().slice(11, 16)} UTC`;
}
