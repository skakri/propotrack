import { at } from "../shared/at.ts";
import { bands, nearest } from "../shared/bands.ts";
import { rim } from "../shared/geo.ts";

// Chance that a typical multiband WSPR receiver near the destination decodes the station at least
// once in ten minutes. Fitted to 590,000 heard and unheard pairs from 22 November to
// 21 December 2026 and checked on receivers left out of the fit. See "Chance of being heard" in docs/model.md.
export type Station = {
  watts?: number | undefined;
  mode?: Mode | undefined;
  type?: Antenna | undefined;
  height?: number | undefined;
  length?: number | undefined;
};
export type Path = {
  km: number;
  hops: number;
  loss: number;
  muf: number;
  flare?: number;
  storm?: number;
};

// The numbers of Engine.inspect() by name. `calm` is the path without flares, `flare` the loss that
// they add to it. Comparing the losses of the two paths instead could make a flare look helpful.
export function inspection(info: ArrayLike<number>) {
  const value = (i: number) => at(info, i);
  return {
    lat: value(0),
    lon: value(1),
    support: value(2),
    muf: value(3),
    loss: value(4),
    hops: value(5),
    calm: { muf: value(6), loss: value(7), hops: value(8) },
    storm: value(9),
    flare: value(10),
  };
}
export function toPath(km: number, info: ArrayLike<number>): Path {
  const { calm, storm, flare } = inspection(info);
  return { km, ...calm, flare, storm };
}
// Share of the colour scale, which ends where the check stops supporting higher estimates.
export const scale = (p: number) => Math.min(1, p / 0.6);

// The part of the chance that the strongest storm takes at high latitudes, as in path support. The
// fit saw no storm. In the one of December 2026 lower latitudes lost nothing.
const polar = 0.4;
// Spread of real stations around the estimate, in dB.
const spread = 19.57;
// Weakest signal each mode needs, as SNR in 2,500 Hz. Only WSPR was checked. SSB follows
// https://pa3fwm.nl/technotes/tn09b.html. Published CW figures run from -18 to -11.
const modes = { FT8: -21, FT4: -17.5, CW: -15, SSB: 10, WSPR: -29 };
export type Mode = keyof typeof modes;
export const isMode = (name: string): name is Mode => Object.hasOwn(modes, name);
const antennas = ["wire", "dipole", "vertical", "beam"] as const;
export type Antenna = (typeof antennas)[number];
export const isAntenna = (name: string): name is Antenna =>
  antennas.some((antenna) => antenna === name);

// SNR in dB at 0 dBm by band and distance, then its change with absorption (per 10 dB, linear and
// square) and with frequency over MUF (160 to 60 m, 40 and 30 m, 20 m and up).
const kilometres = [
  350, 750, 1250, 1750, 2250, 2750, 3500, 4500, 5750, 7250, 9000, 11000, 13500, 17000,
];
// biome-ignore format: one row per band
const distance = [
  [-52.3, -61.4, -64.9, -68.0, -81.7, -76.3, -91.9, -96.5, -101.2, -119.3, -103.7, -119.8, -87.5, -136.1],
  [-46.2, -53.0, -59.5, -64.7, -72.1, -68.5, -78.7, -81.2, -81.5, -105.3, -98.0, -92.8, -85.8, -85.5],
  [-48.9, -54.0, -58.4, -62.4, -73.1, -67.8, -76.0, -70.3, -68.0, -97.9, -92.3, -96.9, -80.1, -76.4],
  [-36.2, -45.3, -52.4, -57.0, -65.0, -66.1, -70.7, -73.2, -77.0, -91.8, -92.4, -83.8, -76.2, -81.0],
  [-51.2, -42.8, -53.9, -61.8, -67.6, -67.5, -76.8, -74.0, -77.8, -92.2, -88.4, -80.2, -76.0, -77.8],
  [-52.2, -53.7, -46.4, -57.8, -63.5, -66.1, -71.5, -75.7, -71.9, -90.1, -90.5, -81.3, -84.0, -76.6],
  [-49.6, -57.4, -54.3, -50.1, -62.6, -66.3, -69.8, -63.8, -67.8, -82.9, -86.0, -88.5, -80.9, -81.8],
  [-49.6, -55.9, -63.5, -53.4, -55.9, -65.8, -72.4, -62.2, -69.4, -81.0, -79.8, -84.0, -83.0, -85.7],
  [-55.6, -57.5, -59.1, -68.2, -56.3, -58.0, -79.9, -67.2, -74.2, -86.3, -88.5, -95.9, -83.7, -87.9],
  [-49.8, -60.9, -58.1, -69.0, -67.2, -55.5, -69.6, -76.2, -66.4, -83.7, -80.8, -84.8, -79.9, -83.4],
];
// biome-ignore format: one pair per band
const absorption: readonly (readonly [linear: number, square: number])[] = [
  [-10.76, 0.63], [-17.20, 1.75], [-12.34, 0.97], [-16.48, 1.49], [-10.45, 0.87],
  [-6.39, 0.55], [-1.08, -0.61], [1.47, -1.51], [8.68, -3.39], [7.00, -2.02],
];
const ratios = [0.2, 0.4, 0.58, 0.73, 0.85, 0.95, 1.05, 1.18, 1.38, 1.75, 2.5];
const reach = [
  [-7.4, -0.4, 1.7, 0.0, 0.7, -0.2, -3.5, -9.5, -25.8, -43.2, -7.3],
  [-5.3, 0.3, 2.0, 0.0, -1.9, -3.8, -8.5, -18.0, -29.3, -43.6, -52.0],
  [40.6, 0.2, 3.5, 0.0, -2.2, -1.9, -7.7, -19.3, -30.9, -37.7, -46.7],
];

// Straight lines between the points, flat beyond both ends.
function interpolate(xs: number[], ys: number[], x: number) {
  const i = xs.findIndex((limit) => x < limit);
  if (i <= 0) return at(ys, i ? ys.length - 1 : 0);
  const [from, to] = [at(xs, i - 1), at(xs, i)];
  const [low, high] = [at(ys, i - 1), at(ys, i)];
  return low + ((x - from) / (to - from)) * (high - low);
}

// Zelen and Severo's approximation, good to 1e-7.
function normal(z: number): number {
  if (z < 0) return 1 - normal(-z);
  const t = 1 / (1 + 0.2316419 * z);
  const sum =
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return 1 - (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) * sum;
}

// Gain in dBi of a quarter-wave vertical over average ground, by take-off angle in degrees.
const angles = [0, 3, 5, 10, 20, 30, 45, 60, 75, 90];
const vertical = [-20, -9.5, -6.2, -2.3, 0, 0.1, -1.3, -4.5, -10.4, -25];

// Rough gain in dB over a half-wave wire 10 m up, which stands in for the unknown average station.
// Textbook figures: WSPR reports do not say which antenna was used.
export function antenna(
  { type, height = 10, length }: Station,
  mhz: number,
  km: number,
  hops: number,
) {
  if (!type) return 0;
  const half = km / hops / 2 / 6371;
  const angle = Math.max(0.03, Math.atan2(Math.cos(half) - 6371 / 6671, Math.sin(half)));
  // Direct wave plus its reflection from average ground. Beyond the first peak the lobes depend
  // on details nobody knows, so the peak value stays.
  function wire(metres: number) {
    const sin = Math.sin(angle);
    const ground = Math.hypot(13, 90 / mhz);
    const root = Math.sqrt(ground - Math.cos(angle) ** 2);
    const reflected = (root - sin) / (root + sin);
    const phase = Math.min(Math.PI / 2, ((2 * Math.PI * mhz) / 299.8) * metres * sin);
    return 10 * Math.log10(1 + reflected ** 2 - 2 * reflected * Math.cos(2 * phase));
  }
  let gain = wire(height) - wire(10);
  if (type === "vertical") {
    const degrees = (angle * 180) / Math.PI;
    gain = interpolate(angles, vertical, degrees) - 2.15 - wire(10);
  }
  if (type === "beam") gain += 6;
  // A wire shorter than half a wave radiates less of its power.
  if (type === "wire" && length) gain += Math.min(0, 20 * Math.log10((length * mhz) / 149.9));
  return Math.max(-20, Math.min(12, gain));
}

// The data hold no paths below this, in km.
export const closest = 200;
const usable = ({ watts }: Station) => watts && watts > 0;
const row = (mhz: number) => bands.indexOf(nearest(mhz));

// The parts of the margin over the weakest usable signal, in dB.
const start = (station: Station, mhz: number, km: number, hops: number) =>
  10 * Math.log10((station.watts ?? 0) * 1000) +
  interpolate(kilometres, at(distance, row(mhz)), km) +
  antenna(station, mhz, km, hops) -
  modes[station.mode ?? "FT8"];
function over(mhz: number, ratio: number) {
  const band = row(mhz);
  return interpolate(ratios, at(reach, band < 3 ? 0 : band < 5 ? 1 : 2), ratio);
}

export function chance(
  station: Station,
  mhz: number,
  { km, hops, loss, muf, flare = 0, storm = 0 }: Path,
): number | undefined {
  if (!usable(station) || km < closest || hops < 1) return;
  const [linear, square] = at(absorption, row(mhz));
  const tens = Math.min(loss, 80) / 10;
  const margin =
    start(station, mhz, km, hops) +
    linear * tens +
    square * tens ** 2 +
    over(mhz, mhz / muf) -
    // The fit saw no flares, so their loss counts in full.
    flare;
  return normal(margin / spread) * (1 - polar * storm);
}

// The same model for the graphics chip, which finds the path itself (see heard() in
// propagation.wgsl). Everything is in units of the spread. The first row holds the part from
// frequency over MUF, up to limit.ratio. The others hold the start by distance, one row for each
// number of hops.
export const columns = 1024;
export const limit = { ratio: 2.6, km: rim };
export type ChanceTable = { table: Float32Array; loss: [number, number, number] };
export function chanceTable(station: Station, mhz: number): ChanceTable | undefined {
  if (!usable(station)) return;
  const table = Float32Array.from({ length: 9 * columns }, (_, i) => {
    const hops = Math.floor(i / columns);
    const x = (i % columns) / (columns - 1);
    const margin = hops
      ? start(station, mhz, Math.max(closest, x * limit.km), hops)
      : over(mhz, x * limit.ratio);
    return margin / spread;
  });
  const [linear, square] = at(absorption, row(mhz));
  return { table, loss: [linear / 10 / spread, square / 100 / spread, 1 / spread] };
}

// The same steps as heard() in propagation.wgsl, for maps drawn without a graphics chip. Replaces the
// support of every pixel, using the paths that Engine.rows() found on the way.
export function colour(
  pixels: Uint8Array,
  paths: Float32Array,
  { table, loss: [linear, square, flare] }: ChanceTable,
  mhz: number,
  width: number,
  view = { left: -1, top: -1, width: 2, height: 2 },
) {
  const height = pixels.length / 4 / width;
  function read(row: number, x: number) {
    const spot = Math.min(1, x) * (columns - 1);
    const i = Math.min(columns - 2, Math.floor(spot));
    const a = at(table, row * columns + i);
    return a + (at(table, row * columns + i + 1) - a) * (spot - i);
  }
  for (let i = 0; i < pixels.length; i += 4) {
    const path = (i / 4) * 5;
    const hops = at(paths, path + 2);
    // Outside the map.
    if (!hops) continue;
    const muf = at(paths, path);
    const loss = at(paths, path + 1);
    const added = at(paths, path + 3);
    const storm = at(paths, path + 4);
    const x = view.left + (((i / 4) % width) + 0.5) * (view.width / width);
    const y = view.top + (Math.floor(i / 4 / width) + 0.5) * (view.height / height);
    const far = Math.max(200.01 / limit.km, Math.min(0.999, Math.sqrt(x * x + y * y)));
    const fair = Math.min(loss, 80);
    const z =
      read(hops, far) +
      read(0, mhz / muf / limit.ratio) +
      linear * fair +
      square * fair * fair -
      flare * added;
    pixels[i] = Math.round(Math.sqrt(scale(normal(z) * (1 - polar * storm))) * 255);
  }
}

// Above 60% the check found the estimate too optimistic.
export function describe(p: number) {
  if (p < 0.05) return "under 5%";
  const percent = Math.round(p * 20) * 5;
  return percent > 55 ? "over 55%" : `about ${percent}%`;
}
