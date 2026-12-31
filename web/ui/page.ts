import {
  Antenna,
  ChevronDown,
  Crosshair,
  createIcons,
  History,
  Info,
  Layers,
  Link2,
  LocateFixed,
  MapPin,
  Minus,
  Plus,
  Radio,
  Scan,
  Sun,
  X,
} from "lucide";
import { legend } from "../engine/raster.ts";
import { el } from "../shared/dom.ts";
import { flowing } from "../shared/logo.ts";

// What the page needs once and the map never touches again.
createIcons({
  icons: {
    Antenna,
    MapPin,
    ChevronDown,
    Crosshair,
    Plus,
    Minus,
    Scan,
    Radio,
    Sun,
    Layers,
    Info,
    History,
    X,
    Link2,
    LocateFixed,
  },
});
const brand = document.querySelector<HTMLAnchorElement>("h1 a");
const mark = brand?.querySelector("canvas");
const picture = brand?.querySelector("img");
if (brand && mark && picture) {
  const loop = flowing(mark, picture);
  // Phones show the simple logo, which the woven loop would replace on a tap.
  brand.onmouseenter = () => {
    if (!picture.currentSrc.endsWith("/logo-small.svg")) loop.play(true);
  };
}
const colors = legend.map(({ at, color }) => `${color} ${at * 100}%`);
el("scale").style.background = `linear-gradient(90deg, ${colors})`;
el("about").onclick = () => el<HTMLDialogElement>("details").showModal();
for (const button of document.querySelectorAll<HTMLButtonElement>(".close"))
  button.onclick = () => button.closest("dialog")?.close();

// Lets the map open without a connection.
if (import.meta.env.PROD)
  window.addEventListener("load", () => {
    navigator.serviceWorker?.register("/sw.js").catch(() => {});
  });
