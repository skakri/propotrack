import { suggest } from "../places/suggest.ts";
import { el, input, text } from "../shared/dom.ts";
import { locator, station } from "../shared/geo.ts";
import { store } from "../shared/store.ts";
import type { Point } from "../shared/types.ts";
import type { State } from "../state.ts";

export const demo = { point: { lat: 56.95, lon: 24.1 }, label: "Riga (demo)" };
const named = (value: string, point = station(value)) =>
  point && { point, label: value.includes(",") ? locator(point) : value };
const tidy = (value: string | null) => (value ?? "").trim().toUpperCase();
export const remembered = () => named(tidy(store.getItem("station")));
export const cached = () => {
  const grid = store.getItem("lastGpsGrid") ?? "";
  return /^[A-R]{2}\d{2}[A-X]{2}$/.test(grid) ? named(grid) : undefined;
};

// Finds the station: from the browser, or as entered in the dialog. Without a point only the label
// changes. A place entered in the dialog resets the zoom first.
export function stationDialog(
  current: () => State,
  go: (point: Point | undefined, label: string, to?: string) => void,
  reset: () => void,
) {
  const dialog = el("location", HTMLDialogElement);
  const coords = input("coords");
  const remember = input("remember");
  const usual = "Location stays in your browser.";
  // The station of the map. The middle of a large grid would come back as a small one.
  function settled() {
    const { home, grid } = current();
    coords.value = grid.length === 4 ? grid : `${home.lat.toFixed(5)}, ${home.lon.toFixed(5)}`;
  }
  // Counts up whenever an answer still on its way no longer matters.
  let turn = 0;
  // Whether the station is remembered while the window is open.
  let keep = false;
  const stop = () => void turn++;
  const showDemo = () => go(demo.point, demo.label, current().to);
  function locate(auto: boolean) {
    const mine = ++turn;
    const giveUp = () => {
      if (mine === turn && auto && current().waiting) showDemo();
    };
    const fail = () => {
      if (mine === turn) text("locationHint", "Location unavailable. Enter a grid or coordinates.");
      giveUp();
    };
    // The browser's own timeout starts only once the visitor has answered its question.
    if (auto) window.setTimeout(giveUp, 15000);
    if (!navigator.geolocation) return fail();
    navigator.geolocation.getCurrentPosition(
      ({ coords: { latitude: lat, longitude: lon } }) => {
        // The window may have been closed a moment ago, before its close event.
        if (mine !== turn || (!auto && !dialog.open)) return;
        const label = locator({ lat, lon });
        store.setItem("lastGpsGrid", label);
        const { waiting, grid, to } = current();
        if (!auto) coords.value = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
        // Keep the map at the cached grid centre so a fix does not reset zoom or selection.
        else go(waiting || label !== grid ? { lat, lon } : undefined, label, to);
        text("locationHint", usual);
      },
      fail,
      { timeout: 10000, maximumAge: 300000 },
    );
  }
  suggest(coords, el("coordsPlaces"), ({ label, grid }) => {
    coords.value = grid;
    text("locationHint", `${label}, ${grid}`);
  });
  el("settings").onsubmit = (e) => {
    e.preventDefault();
    const entered = named(tidy(coords.value));
    if (!entered) {
      text(
        "locationHint",
        "Choose a place from the list, or enter a 4 or 6 character grid or coordinates.",
      );
      return;
    }
    stop();
    keep = remember.checked;
    if (keep) store.setItem("station", coords.value);
    else store.removeItem("station");
    reset();
    go(entered.point, entered.label);
    dialog.close();
  };
  // What is typed counts, also when the location arrives later.
  coords.addEventListener("input", () => {
    stop();
    text("locationHint", usual);
  });
  el("locate").onclick = () => {
    text("locationHint", "Locating…");
    locate(false);
  };
  // A later answer to the location question still moves the map.
  el("demo").onclick = showDemo;
  el("station").onclick = () => {
    stop();
    if (current().waiting) showDemo();
    keep = remember.checked;
    dialog.showModal();
  };
  // Closed without setting a station, everything is as before. An answer that comes later is unwanted.
  dialog.onclose = () => {
    stop();
    settled();
    remember.checked = keep;
    text("locationHint", usual);
  };
  return { find: () => locate(true), stop, settled };
}
