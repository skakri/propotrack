import type { Offset, Point } from "../shared/types.ts";
import type { Viewport } from "../shared/viewport.ts";
import type { EsSnapshot } from "../weather/feeds.ts";
import type { Path, Station } from "./chance.ts";

// What the page and the engine's workers send each other.
export type Job = Point & {
  id: number;
  time: number;
  // How often the connection came back. A new number downloads the weather again.
  reconnects: number;
  mhz: number;
  aurora: boolean;
  es: boolean;
  view: Viewport | undefined;
  pick: Offset | undefined;
  // Colour the map by this station's chance of being heard.
  shade: Station | undefined;
};

export type Frame = {
  id: number;
  backend: "Wasm" | "WebGPU" | "WebGL 2";
  pixels: Uint8Array;
  size: number;
  view: Viewport | undefined;
  pending: boolean;
  info: Float64Array | undefined;
  flux: number | undefined;
  effective: boolean;
  // When the server collected the newest ionosphere data.
  collected: number | undefined;
  f2: number | undefined;
  observed: number | undefined;
  kp: number | undefined;
  source: string | undefined;
  drap: number | undefined;
  absorption: string | undefined;
  forecast: number | undefined;
  es: EsSnapshot | undefined;
  esMuf: number | undefined;
  esMaxHop: number;
  mhz: number;
};
// Asks for the chart of a path: two days around `now`, or the year from `today`.
export type Query = {
  home: Point;
  pick: Offset;
  now: number;
  yearly: boolean;
  today: number;
};
export type Prediction = {
  // Set in the chart of the year, from 1 for January.
  month?: number;
  hour: number;
  scores: number[];
  paths: Path[];
  kp: number | undefined;
  flux: number | undefined;
  drap: number | undefined;
};
