import source from "../../data/places.txt?url";
import { at } from "../shared/at.ts";
import { station } from "../shared/geo.ts";
import { type Hit, type Place, parse, search } from "./places.ts";

let loading: Promise<Place[]> | undefined;
// The first field in use downloads the places. A failure is retried on the next focus.
function load() {
  loading ??= fetch(source)
    .then((response) => {
      if (!response.ok) throw Error(String(response.status));
      return response.text();
    })
    .then(parse)
    .catch((error) => {
      loading = undefined;
      throw error;
    });
  return loading;
}

// Offers places for the text in a field. `list` is an empty element placed near it.
export function suggest(field: HTMLInputElement, list: HTMLElement, choose: (hit: Hit) => void) {
  const options = document.createElement("ul");
  options.id = `${list.id}Options`;
  options.role = "listbox";
  options.ariaLabel = "Places";
  const note = document.createElement("small");
  note.role = "status";
  list.append(options, note);
  field.role = "combobox";
  field.ariaAutoComplete = "list";
  field.setAttribute("aria-controls", options.id);

  let places: Place[] | undefined;
  let failed = false;
  let hits: Hit[] = [];
  let active = -1;

  function mark(index: number) {
    active = index;
    [...options.children].forEach((option, i) => {
      option.ariaSelected = String(i === index);
      if (i === index) option.scrollIntoView({ block: "nearest" });
    });
    if (index < 0) field.removeAttribute("aria-activedescendant");
    else field.setAttribute("aria-activedescendant", `${options.id}${index}`);
  }

  function take(hit: Hit) {
    close();
    choose(hit);
  }

  function show(message = "") {
    note.textContent = message;
    options.replaceChildren(
      ...hits.map((hit, i) => {
        const option = document.createElement("li");
        option.id = `${options.id}${i}`;
        option.role = "option";
        const grid = document.createElement("b");
        grid.textContent = hit.grid;
        option.append(`${hit.label} `, grid);
        option.onclick = () => take(hit);
        return option;
      }),
    );
    options.hidden = !hits.length;
    list.hidden = !hits.length && !message;
    field.ariaExpanded = String(hits.length > 0);
    mark(-1);
  }

  function close() {
    hits = [];
    show();
  }

  function update() {
    const query = field.value.trim();
    // Grids, also unfinished ones, and coordinates need no place.
    if (query.length < 2 || station(query) || /^([A-R]{2}\d|[+-]?\d)/i.test(query)) return close();
    hits = places ? search(places, query) : [];
    if (hits.length) show();
    else if (places) show("No such place in the list. Try a larger town nearby.");
    else if (failed) show("Place search unavailable. Enter a grid or coordinates.");
    else show("Loading places…");
  }

  field.addEventListener("focus", async () => {
    failed = false;
    try {
      places ??= await load();
    } catch {
      failed = true;
    }
    if (document.activeElement === field) update();
  });
  field.addEventListener("input", update);
  field.addEventListener("blur", close);
  // Keep the focus in the field while a place is pressed.
  list.onmousedown = (event) => event.preventDefault();
  field.addEventListener("keydown", (event) => {
    if (list.hidden || event.isComposing) return;
    if (event.key === "Escape") close();
    else if (!hits.length) return;
    else if (event.key === "ArrowDown") mark((active + 1) % hits.length);
    else if (event.key === "ArrowUp") mark(active > 0 ? active - 1 : hits.length - 1);
    else if (event.key !== "Enter") return;
    else if (active >= 0 || hits.length === 1) take(at(hits, Math.max(active, 0)));
    // Several places match: show which one the next press takes.
    else mark(0);
    event.preventDefault();
    event.stopPropagation();
  });
  close();
}
