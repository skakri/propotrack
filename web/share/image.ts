import type { PropagationMap } from "../map/map.ts";
import { button, child, el, text } from "../shared/dom.ts";
import { flowing } from "../shared/logo.ts";
import { utc } from "../shared/time.ts";
import { saved } from "../weather/feeds.ts";
import { card } from "./card.ts";
import { describe, type Shown } from "./shown.ts";

function caption(state: Shown) {
  const { time, frame, station } = state;
  const day = new Date(time).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  const when = [
    `${day} ${utc(time)} UTC`,
    time > Date.now() ? "Forecast" : undefined,
    saved(frame?.collected, Date.now(), navigator.onLine),
  ];
  const path = el("path");
  return {
    title: describe(state),
    lines: [
      when.filter(Boolean).join(", "),
      ...(path.hidden ? [] : (path.textContent ?? "").split("\n").slice(1)),
    ],
    labels: {
      title: station ? `Being heard, ${station.watts} W ${station.mode}` : "Path support",
      low: el("low").textContent ?? "",
      high: el("high").textContent ?? "",
    },
  };
}
function fileName({ grid, mhz, time }: Shown) {
  const stamp = new Date(time).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13);
  return `propotrack-${grid}-${Math.round(mhz * 1000)}kHz-${stamp}Z.png`;
}

// The picture of the map. It follows the map, which may still be drawing or refresh while the
// window is open.
export function imagePart(current: () => Shown, snapshot: PropagationMap["snapshot"]) {
  const easel = el("easel");
  const drawing = flowing(child(easel, "canvas"), child(easel, "img"));
  const image = el("card", HTMLImageElement);
  const copy = button("copyImage");
  const save = button("saveImage");
  let made: { blob: Blob; name: string } | undefined;
  // Counts up whenever a picture still on its way no longer matters.
  let turn = 0;

  function discard() {
    turn++;
    made = undefined;
    image.hidden = true;
    copy.disabled = save.disabled = true;
  }
  async function draw() {
    discard();
    const mine = turn;
    drawing.play();
    text("copyImage", "Drawing…");
    const state = current();
    const { frame } = state;
    if (!frame || !state.settled) return;
    const blob = await card({ ...snapshot(1200), ...caption(state) }).catch(() => undefined);
    // A newer map draws its own picture.
    if (mine !== turn) return;
    if (!blob) {
      drawing.pause();
      text("copyImage", "Drawing failed. Try again");
      copy.disabled = false;
      return;
    }
    made = { blob, name: fileName(state) };
    URL.revokeObjectURL(image.src);
    image.src = URL.createObjectURL(blob);
    await image.decode().catch(() => {});
    if (mine !== turn) return;
    image.hidden = false;
    drawing.pause();
    text("copyImage", "Copy image");
    copy.disabled = save.disabled = false;
  }
  copy.onclick = async () => {
    if (!made) return draw();
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": made.blob })]);
      text("copyImage", "Copied");
    } catch {
      text("copyImage", "Copying is blocked. Save the image instead");
    }
  };
  save.onclick = () => {
    if (!made) return;
    const link = document.createElement("a");
    link.href = image.src;
    link.download = made.name;
    link.click();
  };
  return { draw, discard, pause: drawing.pause };
}
