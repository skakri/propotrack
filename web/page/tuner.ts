import { bands, nearest } from "../shared/bands.ts";
import { el, input } from "../shared/dom.ts";

// The band buttons, the dial and the frequency field. Returns what shows a frequency on them.
export function tuner(tune: (mhz: number, moving: boolean) => void) {
  const frequency = input("frequency");
  const dial = input("dial");
  const buttons = bands.map(([band, mhz]) => {
    const button = document.createElement("button");
    button.id = `b${band}`;
    button.textContent = `${band}m`;
    button.onclick = () => tune(mhz, false);
    return { band, button };
  });
  el("bands").append(...buttons.map(({ button }) => button));
  frequency.onchange = () => tune(frequency.valueAsNumber, false);
  dial.oninput = () => tune(dial.valueAsNumber, true);
  return (mhz: number) => {
    frequency.value = mhz.toFixed(3);
    dial.value = String(mhz);
    const [closest] = nearest(mhz);
    for (const { band, button } of buttons) button.ariaPressed = String(band === closest);
  };
}
