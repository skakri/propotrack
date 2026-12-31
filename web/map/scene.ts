import type { Frame } from "../engine/messages.ts";
import { project, rim } from "../shared/geo.ts";
import type { Offset, Point } from "../shared/types.ts";
import type { Link } from "../weather/heard.ts";
import type { Spot } from "./view.ts";

// A sporadic E cloud, with the rim at 1. The endpoint of the hop is in map kilometres.
type Marker = { x: number; y: number; muf: number; active: boolean; endpoint: Offset | undefined };
export type Beacon = { call: string; place: Offset; active: boolean };

// Everything drawn over the colours.
export type Scene = {
  home: Point | undefined;
  paths: Path2D[];
  rings: boolean;
  // Within these kilometres the colours mean nothing.
  unknown: number;
  heard: Link[];
  markers: Marker[];
  beacons: Beacon[];
  // In map kilometres.
  selected: Offset | undefined;
};

export function clouds(home: Point, frame: Frame): Marker[] {
  return (frame.es?.cells ?? []).map((cell) => {
    const [x, y] = project(home, cell);
    // The map is azimuthal equidistant. Continue along this bearing for the second half.
    const hop = 2 * Math.hypot(x, y);
    const endpoint = hop > 0 && hop <= frame.esMaxHop ? ([2 * x, 2 * y] as const) : undefined;
    return { x: x / rim, y: -y / rim, muf: cell.muf, active: cell.muf >= frame.mhz, endpoint };
  });
}
export const reachable = ({ markers }: Scene) => markers.filter((marker) => marker.endpoint);

// The size of a cloud in pixels.
export const cloudSize = (radius: number, least: number) => Math.max(least, (200 * radius) / rim);

// What a tap at a place selects: a beacon, the far end of a hop, or the place itself.
export function target(scene: Scene, { x, y }: Spot, radius: number) {
  let selected: Offset | undefined = Math.hypot(x, y) <= 1 ? [x * rim, y * rim] : undefined;
  let nearest = cloudSize(radius, 5);
  for (const marker of reachable(scene)) {
    const distance = radius * Math.hypot(x - marker.x, y + marker.y);
    if (distance < nearest) {
      nearest = distance;
      selected = marker.endpoint;
    }
  }
  let reach = 12;
  for (const { place } of scene.beacons) {
    const distance = radius * Math.hypot(x - place[0] / rim, y - place[1] / rim);
    if (distance < reach) {
      reach = distance;
      selected = place;
    }
  }
  return selected;
}
