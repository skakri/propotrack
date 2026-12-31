import { button, el, input, text } from "../shared/dom.ts";
import type { State } from "../state.ts";
import { mapLink } from "./links.ts";

// The link to the map, either following the clock or fixed to a time.
export function linkPart() {
  const live = input("liveLink");
  const picker = input("linkTime");
  const permalink = input("permalink");
  const copy = button("copy");
  permalink.onclick = () => permalink.select();
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(permalink.value);
      text("copy", "Copied");
    } catch {
      permalink.select();
      text("copy", "Select and copy the link above");
    }
  };
  return {
    offer(state: State) {
      const { grid, to, mhz } = state;
      picker.value = new Date(state.time).toISOString().slice(0, 19);
      live.checked = state.live;
      function preview() {
        text("copy", "Copy link");
        el("fixedTime").hidden = live.checked;
        // datetime-local carries no time zone. The fields represent UTC here.
        const time = live.checked ? undefined : Date.parse(`${picker.value}Z`);
        // Browsers also take years with more than four digits.
        copy.disabled = !live.checked && !(picker.validity.valid && Number.isFinite(time));
        permalink.value = copy.disabled ? "" : mapLink(location.href, { grid, to, mhz, time });
      }
      live.onchange = preview;
      picker.oninput = preview;
      preview();
    },
  };
}
