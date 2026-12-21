import type { EsSnapshot } from "./feeds";
import type { Viewport } from "./viewport";
export type Point = { lat: number; lon: number };
export type Job = Point & {
  id: number;
  time: number;
  mhz: number;
  aurora: boolean;
  es: boolean;
  view?: Viewport;
  pick?: number[];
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
  f2?: number;
  stations: boolean;
  kp?: number;
  source?: string;
  drap?: number;
  warning?: boolean;
  forecast?: number;
  es?: EsSnapshot;
  esMuf?: number;
  esMaxHop: number;
  mhz: number;
};
