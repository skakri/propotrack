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
  const rows: { time_tag: string; kp: number; observed: string }[] = JSON.parse(text);
  if (!Array.isArray(rows)) throw Error("Invalid Kp series");
  return (time: number) =>
    rows.find((row) => {
      const age = time - Date.parse(row.time_tag.replace(/Z?$/, "Z"));
      return (
        age >= 0 && age < 180 * minute && Number.isFinite(row.kp) && row.kp >= 0 && row.kp <= 9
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
  if (row === 90) return { grid, valid, warning: /Warning :[ \t]*\S/.test(text) };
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
    grid[lon * 181 + lat + 90] = Math.min(100, Math.max(0, value));
  }
  return { grid, valid };
}

export type EsSnapshot = {
  time: number;
  cells: { lat: number; lon: number; muf: number }[];
};

export function sporadic(text: string, time: number) {
  const snapshot: EsSnapshot = JSON.parse(text);
  const age = time - snapshot.time;
  if (
    !Number.isFinite(snapshot.time) ||
    age < 0 ||
    age > 20 * minute ||
    !Array.isArray(snapshot.cells)
  )
    return;
  if (
    !snapshot.cells.every(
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
  return snapshot;
}
