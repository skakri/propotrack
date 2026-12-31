import { context } from "../shared/canvas.ts";

// Phones may take the graphics memory of a hidden page. Its canvases come back empty, half a second
// after the page is shown. A picture, which needs no such memory, stands in until then.
export function standby(canvas: HTMLCanvasElement, restore: () => void) {
  const ctx = context(canvas);
  const still = new Image();
  still.alt = "";
  still.decoding = "sync";
  still.hidden = true;
  canvas.before(still);
  // Whether the picture still shows what the map shows.
  let kept = false;
  function swap(away: boolean) {
    canvas.style.visibility = away ? "hidden" : "";
    still.hidden = !away;
  }
  function resume() {
    if (document.hidden || ctx.isContextLost?.()) return;
    const same = kept;
    restore();
    kept = same;
    swap(false);
  }
  canvas.addEventListener("contextrestored", resume);
  // A page that was frozen may learn of the loss only after it is shown.
  canvas.addEventListener("contextlost", () => {
    if (kept && still.naturalWidth) swap(true);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return resume();
    // Left again before the map was back: the picture is still the good one.
    if (!still.hidden) return;
    kept = true;
    URL.revokeObjectURL(still.src);
    still.removeAttribute("src");
    canvas.toBlob((blob) => {
      if (blob) still.src = URL.createObjectURL(blob);
    });
  });
  // Not decode(), which hidden pages put off.
  still.onload = () => {
    if (kept && document.hidden) swap(true);
  };
  return {
    // The map was drawn again, so the picture is out of date.
    outdate() {
      kept = false;
    },
  };
}
