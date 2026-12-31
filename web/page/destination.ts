import { suggest } from "../places/suggest.ts";
import { el, input } from "../shared/dom.ts";
import { locator, station } from "../shared/geo.ts";
import type { Point } from "../shared/types.ts";
import type { State } from "../state.ts";

// The field for a destination. Returns what shows where the path goes.
export function destination(on: {
  choose: (point: Point, label: string) => void;
  clear: () => void;
}) {
  const to = input("to");
  to.oninput = () => {
    to.setCustomValidity("");
    if (!to.value) on.clear();
  };
  // Enter or leaving the field.
  to.onchange = () => {
    const code = to.value.trim().toUpperCase();
    if (!code) return;
    const point = station(code);
    if (!point) {
      to.setCustomValidity(
        "Choose a place from the list, or enter a grid such as JO62 or latitude and longitude.",
      );
      // The message takes the focus, which would undo leaving the field.
      if (document.activeElement === to) to.reportValidity();
      return;
    }
    const label = code.includes(",") ? locator(point) : code;
    to.value = label;
    on.choose(point, label);
    to.blur();
  };
  suggest(to, el("toPlaces"), ({ grid }) => {
    to.value = grid;
    to.setCustomValidity("");
    to.dispatchEvent(new Event("change"));
  });
  return (state: State) => {
    // Does not replace what is being typed.
    if (document.activeElement === to) return;
    to.value = state.to ?? "";
    to.setCustomValidity("");
  };
}
