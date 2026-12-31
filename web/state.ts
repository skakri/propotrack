import { locator, project, station } from "./shared/geo.ts";
import { minute } from "./shared/time.ts";
import type { Offset, Point } from "./shared/types.ts";

// What the visitor chose: where the station is, where it transmits to, on what and when.
export type State = Readonly<{
  home: Point;
  grid: string;
  // The browser is still looking for the station.
  waiting: boolean;
  // The selected place in map kilometres, and its name once it is known.
  pick: Offset | undefined;
  to: string | undefined;
  mhz: number;
  // The middle of the slider, and how far it is moved.
  now: number;
  minutes: number;
  time: number;
  // A link fixed the time.
  pinned: boolean;
  // The map shows the present.
  live: boolean;
}>;

const usual = 7.074;

// The only owner of this state. It knows nothing of the page, so every change goes through here and
// main.ts tells the others about it.
export function createState(home: Point, clock = Date.now) {
  let state: State = {
    home,
    grid: locator(home),
    waiting: false,
    pick: undefined,
    to: undefined,
    mhz: usual,
    now: clock(),
    minutes: 0,
    time: clock(),
    pinned: false,
    live: true,
  };
  // Where `to` is exactly, unless it came as a grid. Links and the page only ever show the grid.
  let there: { to: string; point: Point } | undefined;
  function change(next: Partial<State>) {
    const { now, minutes, pinned } = { ...state, ...next };
    const live = !pinned && minutes === 0;
    state = { ...state, ...next, time: now + minutes * minute, live };
  }
  return {
    get current() {
      return state;
    },
    tune(mhz: number) {
      const inside = Math.max(1.8, Math.min(30, mhz || usual));
      change({ mhz: Number(inside.toFixed(3)) });
    },
    // Until settle() the page has no station.
    wait(to?: string) {
      change({ waiting: true, pick: undefined, to });
    },
    // The label is a grid or a name.
    settle(home: Point, label: string, to?: string) {
      const target = there && there.to === to ? there.point : station(to ?? "");
      change({
        waiting: false,
        home,
        grid: label.length === 4 ? label : locator(home),
        pick: target && project(home, target),
        to,
      });
    },
    choose(pick?: Offset, to?: string) {
      there = undefined;
      change({ pick, to });
    },
    name(to?: string, point?: Point) {
      there = to && point ? { to, point } : undefined;
      change({ to });
    },
    shift(minutes: number) {
      change({ minutes });
    },
    // Without a time the page returns to now.
    pin(time?: number) {
      change({ now: time ?? clock(), minutes: 0, pinned: time !== undefined });
    },
    // The clock moved on.
    tick() {
      change({ now: clock() });
    },
  };
}
