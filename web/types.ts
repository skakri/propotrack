import type { Path, Station } from "./chance";
import type { Viewport } from "./viewport";
import type { EsSnapshot } from "./weather/feeds";
export type Point = { lat: number; lon: number };
export type Job = Point & {
  id: number;
  time: number;
  // How often the connection came back. A new number downloads the weather again.
  reconnects: number;
  mhz: number;
  aurora: boolean;
  es: boolean;
  view?: Viewport;
  pick?: number[];
  // Colour the map by this station's chance of being heard.
  shade?: Station;
};

export type Frame = {
  id: number;
  backend: "Wasm" | "WebGPU" | "WebGL 2";
  pixels: Uint8Array;
  size: number;
  view?: Viewport;
  pending: boolean;
  info?: Float64Array;
  flux?: number;
  effective: boolean;
  // When the server collected the newest ionosphere data.
  collected?: number;
  f2?: number;
  observed?: number;
  kp?: number;
  source?: string;
  drap?: number;
  absorption?: string;
  forecast?: number;
  es?: EsSnapshot;
  esMuf?: number;
  esMaxHop: number;
  mhz: number;
};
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

// What the page shows. Only main.ts changes it.
export type View = {
  home: Point;
  grid: string;
  // The browser is still looking for the station.
  waiting: boolean;
  // The selected place in map kilometres, and its name once it is known.
  pick?: number[];
  to?: string;
  mhz: number;
  time: number;
  pinned: boolean;
  live: boolean;
  frame?: Frame;
  // Whether the frame is the finished map of this state.
  settled: boolean;
  // Colours the map, unless it shows path support.
  station?: Station;
};
