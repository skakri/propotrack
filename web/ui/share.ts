import type { Station } from "../engine/chance.ts";
import type { Frame } from "../engine/messages.ts";
import { mapLink } from "../links.ts";
import type { PropagationMap } from "../map/map.ts";
import { el, input, text } from "../shared/dom.ts";
import { flowing } from "../shared/logo.ts";
import { utc } from "../shared/time.ts";
import type { State } from "../state.ts";
import { saved } from "../weather/feeds.ts";
import { card } from "./card.ts";

const describe = ({ grid, to, mhz }: State) =>
  `${grid}${to ? ` → ${to}` : ""}, ${mhz.toFixed(3)} MHz`;

// What the picture shows besides the state of the page.
type Shown = State & { frame?: Frame; settled: boolean; station?: Station };

// The window that shares the map as a link or a picture. The function it returns draws the picture
// again, for when the map has changed.
export function share(current: () => Shown, snapshot: PropagationMap["snapshot"]) {
  const sharing = el<HTMLDialogElement>("sharing");
  const liveLink = input("liveLink");
  const permalink = input("permalink");
  el("share").onclick = () => {
    const state = current();
    const { grid, to, mhz } = state;
    const picker = input("linkTime");
    picker.value = new Date(state.time).toISOString().slice(0, 19);
    text("summary", describe(state));
    liveLink.checked = state.live;
    function preview() {
      text("copy", "Copy link");
      el("fixedTime").hidden = liveLink.checked;
      const invalid = !liveLink.checked && !picker.validity.valid;
      el<HTMLButtonElement>("copy").disabled = invalid;
      if (invalid) {
        permalink.value = "";
        return;
      }
      // datetime-local carries no time zone. The fields represent UTC here.
      const time = liveLink.checked ? undefined : Date.parse(`${picker.value}Z`);
      permalink.value = mapLink(location.href, { grid, to, mhz, time });
    }
    liveLink.onchange = preview;
    picker.oninput = preview;
    preview();
    sharing.showModal();
    void drawCard();
  };
  // The picture follows the map, which may still be drawing or refresh while the window is open.
  const drawing = flowing(
    el("easel").querySelector("canvas") as HTMLCanvasElement,
    el("easel").querySelector("img") as HTMLImageElement,
  );
  const copy = el<HTMLButtonElement>("copyImage");
  const save = el<HTMLButtonElement>("saveImage");
  let shared: { blob: Blob; name: string } | undefined;
  async function drawCard() {
    if (!sharing.open || el("imagePart").hidden) return;
    shared = undefined;
    const image = el<HTMLImageElement>("card");
    image.hidden = true;
    drawing.play();
    text("copyImage", "Drawing…");
    copy.disabled = save.disabled = true;
    const state = current();
    const { grid, mhz, time, frame, station } = state;
    if (!frame || !state.settled) return;
    const old = saved(frame.collected, Date.now(), navigator.onLine);
    const moment = new Date(time);
    const day = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" } as const;
    const made = time > Date.now() ? "Forecast" : undefined;
    const path = el("path");
    const blob = await card({
      ...snapshot(1200),
      title: describe(state),
      lines: [
        [`${moment.toLocaleDateString("en-GB", day)} ${utc(time)} UTC`, made, old]
          .filter(Boolean)
          .join(", "),
        ...(path.hidden ? [] : (path.textContent ?? "").split("\n").slice(1)),
      ],
      labels: [
        station ? `Being heard, ${station.watts} W ${station.mode}` : "Path support",
        el("low").textContent ?? "",
        el("high").textContent ?? "",
      ],
    }).catch(() => undefined);
    // A newer map draws its own picture.
    if (frame !== current().frame) return;
    if (!blob) {
      drawing.pause();
      text("copyImage", "Drawing failed. Try again");
      copy.disabled = false;
      return;
    }
    const stamp = moment.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13);
    shared = { blob, name: `propotrack-${grid}-${Math.round(mhz * 1000)}kHz-${stamp}Z.png` };
    URL.revokeObjectURL(image.src);
    image.src = URL.createObjectURL(blob);
    await image.decode().catch(() => {});
    if (frame !== current().frame) return;
    image.hidden = false;
    drawing.pause();
    text("copyImage", "Copy image");
    copy.disabled = save.disabled = false;
  }
  for (const choice of ["Link", "Image"])
    el(`as${choice}`).onclick = () => {
      for (const other of ["Link", "Image"]) {
        el(`as${other}`).setAttribute("aria-pressed", String(other === choice));
        el(`${other.toLowerCase()}Part`).hidden = other !== choice;
      }
      void drawCard();
    };
  sharing.onclose = () => drawing.pause();
  copy.onclick = async () => {
    if (!shared) return drawCard();
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": shared.blob })]);
      text("copyImage", "Copied");
    } catch {
      text("copyImage", "Copying is blocked. Save the image instead");
    }
  };
  save.onclick = () => {
    if (!shared) return;
    const link = document.createElement("a");
    link.href = el<HTMLImageElement>("card").src;
    link.download = shared.name;
    link.click();
  };
  permalink.onclick = () => permalink.select();
  el("copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(permalink.value);
      text("copy", "Copied");
    } catch {
      permalink.select();
      text("copy", "Select and copy the link above");
    }
  };
  return drawCard;
}
