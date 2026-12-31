import {
  antenna,
  chance,
  describe,
  isAntenna,
  isMode,
  type Station,
  toPath,
} from "../engine/chance.ts";
import { el, input, text } from "../shared/dom.ts";
import { store } from "../shared/store.ts";

// The optional station details for the chance of being heard, and the switch between that chance and
// path support. The details never leave the browser.
export function gear(changed: (typing: boolean) => void) {
  const fields = {
    watts: input("watts"),
    mode: el("txMode", HTMLSelectElement),
    type: el("antenna", HTMLSelectElement),
    height: input("antennaHeight"),
    length: input("wireLength"),
  };
  // Read once, so that another tab cannot change the colours of this one halfway.
  let shade = store.getItem("map.mode");
  let assumed = !store.getItem("station.watts");
  function choose(next: "support" | "chance") {
    shade = next;
    store.setItem("map.mode", next);
    update();
  }
  function station(): Station {
    const number = (field: HTMLInputElement) =>
      field.value && field.checkValidity() ? field.valueAsNumber : undefined;
    const mode = fields.mode.value;
    const type = fields.type.value;
    return {
      watts: number(fields.watts),
      mode: isMode(mode) ? mode : undefined,
      type: isAntenna(type) ? type : undefined,
      height: number(fields.height),
      length: number(fields.length),
    };
  }
  // The station to colour the map and chart by, or nothing for path support.
  function shading() {
    const mine = station();
    return shade !== "support" && mine.watts ? mine : undefined;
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
    const what = `${assumed ? "Assumed " : ""}${watts} W, ${mode}${gain}`;
    text("chanceStatus", watts ? what : "Optional");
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
  for (const field of Object.values(fields)) {
    const key = `station.${field.id}`;
    field.value = store.getItem(key) || field.value;
    field.oninput = () => {
      store.setItem(key, field.value);
      if (field === fields.watts) assumed = !field.value;
      update(field instanceof HTMLInputElement);
    };
  }
  el("bySupport").onclick = () => choose("support");
  el("byChance").onclick = () => {
    choose("chance");
    if (shading()) return;
    // The colours follow as soon as the power is known.
    el("gear", HTMLDetailsElement).open = true;
    input("watts").focus();
  };
  show();
  return { shading, estimate };
}
