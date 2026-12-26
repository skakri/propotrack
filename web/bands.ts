import type { Path } from "./chance.ts";

export const bands = [
  [160, 1.84],
  [80, 3.573],
  [60, 5.357],
  [40, 7.074],
  [30, 10.136],
  [20, 14.074],
  [17, 18.1],
  [15, 21.074],
  [12, 24.915],
  [10, 28.074],
];

// The closest band by ratio, so tuning always highlights one, also between bands.
export function nearest(mhz: number) {
  const distance = ([, f]: number[]) => Math.abs(Math.log(f / mhz));
  return bands.reduce((best, band) => (distance(band) < distance(best) ? band : best));
}

export const hours = Array.from({ length: 49 }, (_, i) => i - 24);
export type Prediction = {
  // Set in the chart of the year, from 1 for January.
  month?: number;
  hour: number;
  scores: number[];
  paths: Path[];
  kp?: number;
  flux?: number;
  drap?: number;
};
