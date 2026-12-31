import type { Beacon } from "../map/map.ts";
import { input, text } from "../shared/dom.ts";
import { project, station } from "../shared/geo.ts";
import type { State } from "../state.ts";
import { beacons, scheduled } from "./schedule.ts";

// Keeps the layer up to date. Their turns change every ten seconds.
export function beaconLayer(current: () => State, draw: (beacons: Beacon[]) => void) {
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
    const marks = beacons.flatMap(({ call, grid }) => {
      const point = station(grid);
      return point ? [{ call, place: project(home, point), active: call === active?.call }] : [];
    });
    draw(on ? marks : []);
  }
  setInterval(() => {
    if (!document.hidden) update();
  }, 1000);
  return update;
}
