import type { Station } from "../engine/chance.ts";
import type { Frame } from "../engine/messages.ts";
import type { State } from "../state.ts";

// What the map shows while it is shared.
export type Shown = State & {
  frame: Frame | undefined;
  // Whether the frame is the finished map of this state.
  settled: boolean;
  // Colours the map, unless it shows path support.
  station: Station | undefined;
};
export const describe = ({ grid, to, mhz }: State) =>
  `${grid}${to ? ` → ${to}` : ""}, ${mhz.toFixed(3)} MHz`;
