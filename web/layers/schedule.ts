import { at } from "../shared/at.ts";
import { nearest } from "../shared/bands.ts";

// The NCDXF/IARU International Beacon Project, in the order of transmission.
// Order and places from https://en.wikipedia.org/wiki/International_Beacon_Project, December 2026.
// YV5B is listed there as FJ69CC. FK60ND is a reported correction, closer to Caracas.
const order: readonly (readonly [call: string, grid: string])[] = [
  ["4U1UN", "FN30AS"],
  ["VE8AT", "CP38GH"],
  ["W6WX", "CM97BD"],
  ["KH6RS", "BL10TS"],
  ["ZL6B", "RE78TW"],
  ["VK6RBP", "OF87AV"],
  ["JA2IGY", "PM84JK"],
  ["RR9O", "NO14KX"],
  ["VR2B", "OL72BG"],
  ["4S7B", "MJ96WV"],
  ["ZS6DN", "KG44DC"],
  ["5Z4B", "KI88KS"],
  ["4X6TU", "KM72JB"],
  ["OH2B", "KP20EH"],
  ["CS3B", "IM12OR"],
  ["LU4AA", "GF05TJ"],
  ["OA4B", "FH17MW"],
  ["YV5B", "FK60ND"],
];
export const beacons = order.map(([call, grid]) => ({ call, grid }));

const frequencies = new Map([
  [20, 14.1],
  [17, 18.11],
  [15, 21.15],
  [12, 24.93],
  [10, 28.2],
]);

// The beacon whose turn it is on the tuned band. Each has ten seconds and then moves up a band.
// Some are silent for months, so this says nothing about a real signal.
export function scheduled(time: number, tuned: number) {
  const [band] = nearest(tuned);
  const mhz = frequencies.get(band);
  if (!mhz) return;
  const step = [...frequencies.keys()].indexOf(band);
  const turn = (((Math.floor(time / 10000) - step) % 18) + 18) % 18;
  return { ...at(beacons, turn), mhz };
}
