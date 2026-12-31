import { nearest } from "../shared/bands.ts";
import { minute } from "../shared/time.ts";
import type { Point } from "../shared/types.ts";

// Live WSPR contacts between Maidenhead fields, collected by worker/heard.ts. The answer covers
// the whole world, so the station's field is matched here and never leaves the browser.
export type Link = { field: string; count: number };

// A slot covers the 20 minutes before it. Reports need a few minutes to arrive.
export const heardSlot = (time: number) => Math.floor((time / minute - 6) / 10) * 10 * minute;

// Reads an answer once and returns what finds the links of a station on the tuned band.
export function contacts(csv: string) {
  const found = new Map<string, Link[]>();
  const add = (key: string, field: string, count: number) =>
    found.set(key, [...(found.get(key) ?? []), { field, count }]);
  for (const [, band, from = "", to = "", count] of csv.matchAll(/^(\d+),"(..)","(..)",(\d+)$/gm)) {
    add(`${band}/${from}`, to, Number(count));
    if (from !== to) add(`${band}/${to}`, from, Number(count));
  }
  return (mhz: number, grid: string) =>
    found.get(`${Math.floor(nearest(mhz)[1])}/${grid.slice(0, 2)}`) ?? [];
}

export const amount = (count: number) => (count < 10 ? "3–9" : count < 30 ? "10–29" : "30+");

// Corners alone would cut across the curved sides on the azimuthal map.
export function outline(field: string): Point[] {
  const lon = (field.charCodeAt(0) - 65) * 20 - 180;
  const lat = (field.charCodeAt(1) - 65) * 10 - 90;
  const side = [0, 0.2, 0.4, 0.6, 0.8];
  return [
    ...side.map((t) => ({ lat, lon: lon + 20 * t })),
    ...side.map((t) => ({ lat: lat + 10 * t, lon: lon + 20 })),
    ...side.map((t) => ({ lat: lat + 10, lon: lon + 20 - 20 * t })),
    ...side.map((t) => ({ lat: lat + 10 - 10 * t, lon })),
    { lat, lon },
  ];
}
