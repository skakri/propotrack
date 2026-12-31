import { antenna, chance, describe, type Station, toPath } from "../engine/chance.ts";
import { el, input, text } from "../shared/dom.ts";
import { store } from "../shared/store.ts";

// The optional station details for the chance of being heard, and the switch between that chance and
// path support. The details never leave the browser.
export function gear(changed: (typing: boolean) => void) {
  const fields = ["watts", "txMode", "antenna", "antennaHeight", "wireLength"].map((id) =>
    el<HTMLInputElement | HTMLSelectElement>(id),
  );
  function station(): Station {
    const [watts, mode, type, height, length] = fields.map((field) =>
      field.value && field.checkValidity() ? field.value : undefined,
    );
    const number = (value?: string) => (value ? Number(value) : undefined);
    return { watts: number(watts), mode, type, height: number(height), length: number(length) };
  }
  // The station to colour the map and chart by, or nothing for path support.
  function shading() {
    const mine = station();
    return store.getItem("map.mode") !== "support" && mine.watts ? mine : undefined;
  }
  function show() {
    const mine = shading();
    el("bySupport").setAttribute("aria-pressed", String(!mine));
    el("byChance").setAttribute("aria-pressed", String(Boolean(mine)));
    text("low", mine ? "0%" : "Closed");
    text("high", mine ? "55%+" : "Open");
    summarize(station());
    const { type } = station();
    const hide = (id: string, hidden: boolean) => {
      const label = el(id).closest("label");
      if (label) label.hidden = hidden;
    };
    hide("antennaHeight", !type || type === "vertical");
    hide("wireLength", type !== "wire");
  }
  function summarize({ watts, mode }: Station, gain = "") {
    // The page assumes a common station until the visitor enters a power.
    const assumed = store.getItem("station.watts") ? "" : "Assumed ";
    text("chanceStatus", watts ? `${assumed}${watts} W, ${mode}${gain}` : "Optional");
  }
  // The line about the selected path. The summary names the antenna's gain only while there is one.
  function estimate(mhz: number, km = 0, info?: Float64Array) {
    const mine = station();
    summarize(mine);
    if (!mine.watts || !info) return [];
    const path = toPath(km, info);
    const p = chance(mine, mhz, path);
    if (p === undefined) return ["Too close to estimate a chance"];
    const gain = Math.round(antenna(mine, mhz, km, path.hops));
    if (mine.type) summarize(mine, `, ${gain > 0 ? "+" : ""}${gain} dB`);
    return [`${mine.mode} at ${mine.watts} W: heard ${describe(p)}`];
  }
  function update(typing = false) {
    show();
    changed(typing);
  }
  for (const field of fields) {
    const key = `station.${field.id}`;
    field.value = store.getItem(key) || field.value;
    field.oninput = () => {
      store.setItem(key, field.value);
      update(field instanceof HTMLInputElement);
    };
  }
  el("bySupport").onclick = () => {
    store.setItem("map.mode", "support");
    update();
  };
  el("byChance").onclick = () => {
    store.setItem("map.mode", "chance");
    update();
    if (shading()) return;
    // The colours follow as soon as the power is known.
    el<HTMLDetailsElement>("gear").open = true;
    input("watts").focus();
  };
  show();
  return { shading, estimate };
}
