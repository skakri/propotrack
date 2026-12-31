import type { PropagationMap } from "../map/map.ts";
import { el, text } from "../shared/dom.ts";
import { imagePart } from "./image.ts";
import { linkPart } from "./link.ts";
import { describe, type Shown } from "./shown.ts";

// The window that shares the map as a link or a picture.
export function share(current: () => Shown, snapshot: PropagationMap["snapshot"]) {
  const sharing = el("sharing", HTMLDialogElement);
  const parts = [
    { button: el("asLink"), part: el("linkPart") },
    { button: el("asImage"), part: el("imagePart") },
  ];
  const link = linkPart();
  const image = imagePart(current, snapshot);
  async function drawCard() {
    if (sharing.open && !el("imagePart").hidden) await image.draw();
  }
  el("share").onclick = () => {
    const state = current();
    text("summary", describe(state));
    link.offer(state);
    sharing.showModal();
    void drawCard();
  };
  sharing.onclose = image.pause;
  for (const { button, part } of parts)
    button.onclick = () => {
      for (const other of parts) {
        other.button.ariaPressed = String(other.part === part);
        other.part.hidden = other.part !== part;
      }
      void drawCard();
    };
  return {
    // Draws the picture again, for when the map has changed.
    draw: drawCard,
    // For another station or link. What the visitor checked before sharing no longer holds. Says
    // whether the window was open.
    withdraw() {
      const { open } = sharing;
      image.discard();
      sharing.close();
      return open;
    },
  };
}
