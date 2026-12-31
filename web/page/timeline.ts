import { el, input, text } from "../shared/dom.ts";
import { utc } from "../shared/time.ts";
import type { State } from "../state.ts";

// The time slider with its labels. Returns what shows a moment on it.
export function timeline(on: { shift: (minutes: number) => void; now: () => void }) {
  const offset = input("offset");
  offset.oninput = () => on.shift(offset.valueAsNumber);
  el("now").onclick = on.now;
  return ({ time, minutes, pinned }: State) => {
    offset.value = String(minutes);
    text("anchor", pinned ? "Pinned" : "Now");
    offset.setAttribute("aria-label", pinned ? "Minutes from linked time" : "Minutes from now");
    const moment = new Date(time);
    offset.setAttribute("aria-valuetext", moment.toUTCString());
    text(
      "mode",
      pinned ? "Pinned" : minutes < 0 ? "History" : minutes > 0 ? "Forecast" : "Current",
    );
    const date = moment.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
      year: pinned ? "numeric" : undefined,
    });
    text("moment", `${date}, ${utc(time)} UTC`);
  };
}
