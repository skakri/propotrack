import { input } from "../shared/dom.ts";
import { store } from "../shared/store.ts";

const names = ["support", "night", "aurora", "es", "heard", "beacons", "rings"] as const;
export type Layer = (typeof names)[number];

// The switches for the map's layers, as they were left on the last visit. Returns whether one is on.
export function layers(changed: (layer: Layer) => void) {
  for (const layer of names) {
    const toggle = input(layer);
    const key = `map.layer.${layer}`;
    const saved = store.getItem(key);
    if (saved === "true" || saved === "false") toggle.checked = saved === "true";
    toggle.onchange = () => {
      store.setItem(key, String(toggle.checked));
      changed(layer);
    };
  }
  return (layer: Layer) => input(layer).checked;
}
