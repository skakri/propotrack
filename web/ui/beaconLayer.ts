import { beacons, scheduled } from "../beacons.ts";
import { input, text } from "../shared/dom.ts";
import { project, station } from "../shared/geo.ts";
import type { Point } from "../shared/types.ts";
import type { State } from "../state.ts";

export type Mark = { call: string; place: number[]; active: boolean };
// Keeps the layer up to date. Their turns change every ten seconds.
export function beaconLayer(current: () => State, draw: (marks: Mark[]) => void) {
  let turn = "";
  function update() {
    const { live, waiting, mhz, home } = current();
    const on = input("beacons").checked && !waiting;
    const active = on && live ? scheduled(Date.now(), mhz) : undefined;
    const next = [on, live, mhz, active?.call, home.lat, home.lon].join();
    if (next === turn) return;
    turn = next;
    text(
      "beaconStatus",
      !on
        ? ""
        : !live
          ? "Only at Now"
          : active
            ? `${active.call}, ${active.mhz.toFixed(3)}`
            : "20–10 m only",
    );
    const mark = ({ call, grid }: (typeof beacons)[number]) => ({
      call,
      place: project(home, station(grid) as Point),
      active: call === active?.call,
    });
    draw(on ? beacons.map(mark) : []);
  }
  setInterval(() => {
    if (!document.hidden) update();
  }, 1000);
  return update;
}
