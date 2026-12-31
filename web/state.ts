import type { Station } from "./engine/chance.ts";
import type { Frame } from "./engine/messages.ts";
import type { Point } from "./shared/types.ts";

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
