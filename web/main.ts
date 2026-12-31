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
import { bands, nearest } from "./bands";
import { beacons, scheduled } from "./beacons";
import { card } from "./card";
import { antenna, chance, describe, type Station, toPath } from "./chance";
import { basis, minute, saved } from "./feeds";
import { forecast } from "./forecast";
import { locator, project, rad, station } from "./geo";
import { amount, heardSlot, links } from "./heard";
import { mapLink, parseLink } from "./links";
import { flowing } from "./logo";
import { chart } from "./map";
import { legend } from "./raster";
import { condition } from "./space";
import { type Space, showSpace } from "./spacePanel";
import { store } from "./store";
import { suggest } from "./suggest";
import type { Frame, Job, Point } from "./types";
import { space } from "./weather";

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
function el<T extends HTMLElement = HTMLElement>(id: string) {
  const element = document.getElementById(id);
  if (!element) throw Error(id);
  return element as T;
}

const input = (id: string) => el<HTMLInputElement>(id);
const text = (id: string, s: string) => {
  el(id).textContent = s;
};

const utc = (time: number) => new Date(time).toISOString().slice(11, 16);
const worker = new Worker(new URL("./render.ts", import.meta.url), { type: "module" });
const locationDialog = el<HTMLDialogElement>("location");
const frequency = input("frequency"),
  dial = input("dial"),
  offset = input("offset");
const demo = { lat: 56.95, lon: 24.1 };
let home: Point = demo;
let waitingForLocation = false;
const flow = flowing(el<HTMLCanvasElement>("logo"), el("still"));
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
// The logo stands in for the map until the first frame.
function loading(on: boolean) {
  el("plot").classList.toggle("loading", on);
  el("demo").hidden = !waitingForLocation;
  if (on) flow.play();
  else flow.pause();
}
const colors = legend.map(({ at, color }) => `${color} ${at * 100}%`);
el("scale").style.background = `linear-gradient(90deg, ${colors})`;
let mhz = Number(store.getItem("frequency")) || 7.074;
let now = Date.now(),
  time = now,
  id = 0,
  timer = 0;
let pick: number[] | undefined;
let frame: Frame | undefined;
let pinned = false;
let homeGrid = locator(home);
let destination: string | undefined;
// Shows where the path goes, but never replaces what is being typed.
function showDestination() {
  if (document.activeElement === el("to")) return;
  input("to").value = destination ?? "";
  input("to").setCustomValidity("");
}
function updatePanel(unfold = false) {
  showDestination();
  void refreshHeard();
  map.hold(() => panel.show(home, pick, now, pinned, unfold));
}
const map = chart(
  el("map"),
  (point) => {
    pick = point;
    destination = undefined;
    el<HTMLButtonElement>("share").disabled = Boolean(point);
    updatePanel(true);
    request();
  },
  (settled) => request(true, !settled),
);
const panel = forecast(
  (frequency, hour) => {
    offset.value = String(hour * 60);
    tune(frequency);
    timeline();
  },
  () => leave(),
  () => {
    updatePanel();
    panel.mark(nearest(mhz)[1], offset.valueAsNumber / 60);
  },
);
function leave() {
  pick = undefined;
  destination = undefined;
  el<HTMLButtonElement>("share").disabled = false;
  map.clear();
  updatePanel(true);
  request();
}
// Whether a job is due without waiting.
let urgent = false;
// The part of the map in the last job, unless another job is due.
let sent: string | undefined;
const part = () => JSON.stringify([map.visible()]);
// Dragging and typing wait until they rest. Clicks do not.
function request(moving = false, wait = moving) {
  // An urgent job takes the newest view anyway. Loading the coastline or resizing can leave the view
  // as it was.
  if (moving && (urgent || sent === part())) return;
  sent = undefined;
  urgent = false;
  id++;
  clearTimeout(timer);
  esPath.disabled = true;
  if (waitingForLocation) return;
  text("status", "Calculating…");
  if (!moving) el("path").hidden = true;
  panel.mark(nearest(mhz)[1], offset.valueAsNumber / 60);
  shaded = JSON.stringify(shading());
  urgent = !wait;
  const rest = wait ? 90 : 0;
  timer = window.setTimeout(() => {
    urgent = false;
    sent = part();
    const job: Job = {
      ...home,
      id,
      mhz,
      time,
      pick,
      view: map.visible(),
      shade: shading(),
      es: input("es").checked,
      aurora: input("aurora").checked,
    };
    worker.postMessage(job);
  }, rest);
}

function tune(value: number, save = true, wait = false) {
  mhz = Math.max(1.8, Math.min(30, value || 7.074));
  mhz = Number(mhz.toFixed(3));
  frequency.value = mhz.toFixed(3);
  if (save) store.setItem("frequency", frequency.value);
  dial.value = String(mhz);
  const [closest] = nearest(mhz);
  for (const [band] of bands) el(`b${band}`).setAttribute("aria-pressed", String(band === closest));
  showHeard();
  showBeacons();
  request(false, wait);
}

for (const [band, f] of bands) {
  const button = document.createElement("button");
  button.id = `b${band}`;
  button.textContent = `${band}m`;
  button.onclick = () => tune(f);
  el("bands").append(button);
}
frequency.onchange = () => tune(frequency.valueAsNumber);
dial.oninput = () => tune(dial.valueAsNumber, true, true);
function timeline(wait = false) {
  const delta = offset.valueAsNumber;
  time = now + delta * minute;
  text("anchor", pinned ? "Pinned" : "Now");
  offset.setAttribute("aria-label", pinned ? "Minutes from linked time" : "Minutes from now");
  text("mode", pinned ? "Pinned" : delta < 0 ? "History" : delta > 0 ? "Forecast" : "Current");
  text(
    "moment",
    new Date(time).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
      year: pinned ? "numeric" : undefined,
    }) +
      ", " +
      utc(time) +
      " UTC",
  );
  offset.setAttribute("aria-valuetext", new Date(time).toUTCString());
  void refreshHeard();
  showBeacons();
  request(false, wait);
}
offset.oninput = () => timeline(true);
el("now").onclick = () => {
  pinned = false;
  now = Date.now();
  updatePanel();
  offset.value = "0";
  timeline();
};

function refreshLive() {
  // The visibility handler catches up when the tab is shown again.
  if (pinned || document.hidden) return;
  now = Date.now();
  updatePanel();
  timeline();
}

// Live WSPR contacts with the station's field. They say nothing about any other moment.
let reports: { slot: number; csv: string } | undefined;
let asking = false;
let retry = 0;
function showHeard() {
  const on = input("heard").checked;
  const live = !pinned && offset.valueAsNumber === 0;
  const recent = reports && Date.now() - reports.slot <= 60 * minute ? reports : undefined;
  const fields =
    on && live && recent && !waitingForLocation ? links(recent.csv, mhz, homeGrid) : [];
  fields.sort((a, b) => b.count - a.count);
  map.heard(fields);
  const found = fields.length
    ? `${fields.length} field${fields.length === 1 ? "" : "s"}`
    : "Too few reports";
  text(
    "heardStatus",
    !on
      ? ""
      : !live
        ? "Only at Now"
        : recent
          ? `${found}, ${utc(recent.slot - 20 * minute)}–${utc(recent.slot)} UTC`
          : asking
            ? "Loading…"
            : "Unavailable",
  );
  el("heardStatus").title = fields.map((f) => `${f.field} ${amount(f.count)}`).join(", ");
  if (frame?.id === id) showPath(frame);
}
// What WSPR stations achieved between the two fields of the selected path, on every band.
function proof() {
  const from = homeGrid.slice(0, 2);
  const to = destination?.slice(0, 2);
  if (pinned || !reports || !to || to === from || Date.now() - reports.slot > 60 * minute) {
    panel.confirm();
    return [];
  }
  const { csv } = reports;
  const pairs = (mhz: number) => {
    const link = links(csv, mhz, homeGrid).find(({ field }) => field === to);
    return link && `${amount(link.count)} pairs`;
  };
  panel.confirm(pairs);
  return offset.valueAsNumber === 0
    ? [`WSPR now ${from}–${to}: ${pairs(mhz) ?? "too few reports"}`]
    : [];
}
async function refreshHeard() {
  const slot = heardSlot(Date.now());
  const wanted = (input("heard").checked || pick) && !pinned && offset.valueAsNumber === 0;
  if (!wanted || document.hidden || asking || reports?.slot === slot || Date.now() < retry)
    return showHeard();
  asking = true;
  showHeard();
  try {
    const response = await fetch(`/api/heard/${slot}`, { signal: AbortSignal.timeout(15000) });
    if (response.ok && response.headers.get("Content-Type")?.startsWith("text/csv"))
      reports = { slot, csv: await response.text() };
  } catch {
    // Keep the last reports until they are an hour old.
  }
  if (reports?.slot !== slot) retry = Date.now() + minute;
  asking = false;
  showHeard();
}
let turn = "";
function showBeacons() {
  const on = input("beacons").checked && !waitingForLocation;
  const live = !pinned && offset.valueAsNumber === 0;
  const active = on && live ? scheduled(Date.now(), mhz) : undefined;
  const next = [on, live, mhz, active?.call, home.lat, home.lon].join();
  if (next === turn) return;
  turn = next;
  text(
    "beaconStatus",
    !on
      ? ""
      : !live
        ? "Only at Now"
        : active
          ? `${active.call}, ${active.mhz.toFixed(3)}`
          : "20–10 m only",
  );
  map.beacons(
    on
      ? beacons.map(({ call, grid }) => ({
          call,
          place: project(home, station(grid) as Point),
          active: call === active?.call,
        }))
      : [],
  );
}
// Their turns change every ten seconds.
setInterval(() => {
  if (!document.hidden) showBeacons();
}, 1000);
setInterval(refreshLive, 5 * minute);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - now >= 5 * minute) refreshLive();
});
el("plus").onclick = () => map.glide(1.5);
el("minus").onclick = () => map.glide(1 / 1.5);
el("home").onclick = () => map.glide(0);
const esPath = el<HTMLButtonElement>("esPath");
esPath.onclick = () => map.nextEsPath();
function repaint() {
  if (!frame) return;
  const count = map.paint(
    frame,
    input("support").checked,
    input("night").checked,
    input("rings").checked,
  );
  esPath.hidden = !count || !input("es").checked;
  esPath.disabled = frame.id !== id;
  esPath.textContent = count > 1 ? `Cycle Es paths (${count})` : "Show Es path";
}

// Restore before openLink() schedules the first weather request.
for (const layer of ["support", "night", "aurora", "es", "heard", "beacons", "rings"]) {
  const toggle = input(layer);
  const key = `map.layer.${layer}`;
  const saved = store.getItem(key);
  if (saved === "true" || saved === "false") toggle.checked = saved === "true";
  toggle.onchange = () => {
    if (layer === "aurora" || layer === "es") request();
    else if (layer === "heard") void refreshHeard();
    else if (layer === "beacons") showBeacons();
    else repaint();
    store.setItem(key, String(toggle.checked));
  };
}
// Optional station details for the chance of being heard. They never leave the browser.
const gear = ["watts", "txMode", "antenna", "antennaHeight", "wireLength"].map((id) =>
  el<HTMLInputElement | HTMLSelectElement>(id),
);
for (const field of gear) {
  const key = `station.${field.id}`;
  field.value = store.getItem(key) || field.value;
  field.oninput = () => {
    store.setItem(key, field.value);
    recolour(field instanceof HTMLInputElement);
  };
}
function myStation(): Station {
  const [watts, mode, type, height, length] = gear.map((field) =>
    field.value && field.checkValidity() ? field.value : undefined,
  );
  const number = (value?: string) => (value ? Number(value) : undefined);
  return { watts: number(watts), mode, type, height: number(height), length: number(length) };
}
// The station to colour the map and chart by, or nothing for path support.
function shading() {
  const mine = myStation();
  return store.getItem("map.mode") !== "support" && mine.watts ? mine : undefined;
}
// The page assumes a common station until the visitor enters a power.
const power = ({ watts, mode }: Station) =>
  `${store.getItem("station.watts") ? "" : "Assumed "}${watts} W, ${mode}`;
function showStation() {
  const mine = myStation();
  text("chanceStatus", mine.watts ? power(mine) : "Optional");
}
// What the map was last requested for.
let shaded: string | undefined;
function recolour(typing = false) {
  const mine = shading();
  el("bySupport").setAttribute("aria-pressed", String(!mine));
  el("byChance").setAttribute("aria-pressed", String(Boolean(mine)));
  text("low", mine ? "0%" : "Closed");
  text("high", mine ? "55%+" : "Open");
  panel.by(mine);
  const { type } = myStation();
  showStation();
  const hide = (id: string, hidden: boolean) => {
    const label = el(id).closest("label");
    if (label) label.hidden = hidden;
  };
  hide("antennaHeight", !type || type === "vertical");
  hide("wireLength", type !== "wire");
  if (JSON.stringify(mine) !== shaded) request(false, typing);
  else if (frame?.id === id) showPath(frame);
}
el("bySupport").onclick = () => {
  store.setItem("map.mode", "support");
  recolour();
};
el("byChance").onclick = () => {
  store.setItem("map.mode", "chance");
  recolour();
  if (shading()) return;
  // The colours follow as soon as the power is known.
  el<HTMLDetailsElement>("gear").open = true;
  el("watts").focus();
};
// openLink() makes the first request.
shaded = JSON.stringify(shading());
recolour();
function heardChance({ info }: Frame, km: number) {
  const mine = myStation();
  if (!mine.watts || !info) return [];
  const path = toPath(km, info);
  const p = chance(mine, mhz, path);
  if (p === undefined) return ["Too close to estimate a chance"];
  const gain = Math.round(antenna(mine, mhz, km, path.hops));
  const sign = gain > 0 ? "+" : "";
  text("chanceStatus", `${power(mine)}${mine.type ? `, ${sign}${gain} dB` : ""}`);
  return [`${mine.mode} at ${mine.watts} W: heard ${describe(p)}`];
}

function showBasis() {
  if (!frame || frame.id !== id) return;
  const old = saved(frame.collected, Date.now(), navigator.onLine);
  text("status", frame.pending ? "Refining…" : (old ?? basis(frame, time)));
  if (!pinned && offset.valueAsNumber === 0)
    text("mode", old ? (frame.collected ? "Saved data" : "Typical") : "Current");
}
window.addEventListener("offline", showBasis);
window.addEventListener("online", () => {
  showBasis();
  refreshLive();
});

worker.onerror = () => {
  loading(false);
  text("status", "Model failed to load");
};
worker.onmessage = ({ data }: MessageEvent<Frame | { acceleration: string }>) => {
  if ("acceleration" in data) {
    text("acceleration", data.acceleration);
    return;
  }
  if (data.id !== id) return;
  frame = data;
  loading(false);
  text("renderer", `${data.backend}, ${data.size} × ${data.pixels.length / (data.size * 4)}`);
  el("map").dataset.resolution = data.view ? "detail" : "global";
  repaint();
  showBasis();
  text("modelFlux", (data.flux ?? 120).toFixed(0));
  // Nobody forecasts the effective flux, so the hours ahead keep its last value.
  const effective = time > Date.now() ? "Held" : "Effective";
  text("modelFluxSource", data.effective ? effective : data.flux ? "Forecast" : "Assumed");
  text("kp", data.kp?.toFixed(2) ?? "—");
  const { kp, source = "" } = data;
  const word = kp === undefined ? "" : condition({ kp, observed: source });
  text("kpSource", word ? `${word}\n${kpSources[source] ?? source}` : "Unavailable");
  el("kp").dataset.condition = /storm|High/.test(word) ? "storm" : word;
  const { drap, absorption } = data;
  const flares = !absorption
    ? "Quiet"
    : absorption.endsWith("late")
      ? "Late"
      : absorption.endsWith("normal")
        ? "Elevated"
        : "Raised";
  text("drap", drap ? flares : "—");
  text("drapSource", drap ? (absorption ?? `${utc(drap)} UTC`) : "Unavailable");
  text(
    "oval",
    input("aurora").checked ? (data.forecast ? `${utc(data.forecast)} UTC` : "Unavailable") : "",
  );
  text(
    "esStatus",
    !input("es").checked
      ? ""
      : time > Date.now()
        ? "No forecast"
        : !data.es
          ? "Unavailable"
          : data.es.cells.length
            ? `${data.es.cells.length} regions, ${utc(data.es.time)} UTC`
            : "No fresh reports",
  );
  showPath(data);
  void showConditions(data.absorption);
  void drawCard();
};

const kpSources: Record<string, string> = {
  observed: "Measured",
  estimated: "Estimated",
  predicted: "Forecast",
  warning: "Storm warning",
};
let known: Promise<Space> = Promise.resolve({});
let loaded = 0;
// The frame that calls this has just stored the same Kp series, so only the flux is downloaded.
async function showConditions(absorption?: string) {
  const shown = id;
  if (Date.now() - loaded > 4 * minute) {
    loaded = Date.now();
    const before = known;
    known = space(new AbortController().signal).then(async ({ kp, flux }) => {
      const old = await before;
      return { kp: kp ?? old.kp, flux: flux ?? old.flux };
    });
  }
  const conditions = await known;
  if (shown === id) showSpace(conditions, time, absorption);
}

function showPath(data: Frame) {
  // heardChance() adds the antenna's gain on this path.
  showStation();
  if (data.info && pick) {
    const [lat, lon, score, muf, loss, hops] = data.info;
    destination ??= locator({ lat, lon });
    showDestination();
    el<HTMLButtonElement>("share").disabled = false;
    const bearing = (Math.atan2(pick[0], pick[1]) / rad + 360) % 360;
    el("path").hidden = false;
    text(
      "path",
      [
        locator({ lat, lon }) +
          ", " +
          Math.hypot(...pick).toFixed(0) +
          " km, " +
          bearing.toFixed(0) +
          "°",
        `Support ${score.toFixed(2)}, ${hops} hop${hops === 1 ? "" : "s"}`,
        `F2 MUF ${muf.toFixed(1)} MHz, ${loss.toFixed(1)} dB extra loss`,
        ...(input("es").checked && data.esMuf
          ? [
              `Es MUF ≈ ${Math.round(data.esMuf)} MHz, ${mhz <= data.esMuf ? "possible" : "below dial"}`,
            ]
          : []),
        ...heardChance(data, Math.hypot(...pick)),
        ...proof(),
      ].join("\n"),
    );
  }
}

function center(point: Point, label = locator(point), to?: string) {
  waitingForLocation = false;
  el("demo").hidden = true;
  home = point;
  homeGrid = label.length === 4 ? label : locator(point);
  destination = to;
  const target = station(to ?? "");
  pick = target ? project(home, target) : undefined;
  el<HTMLButtonElement>("share").disabled = false;
  updatePanel();
  frame = undefined;
  esPath.hidden = true;
  text("locator", label);
  input("coords").value = `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
  void map.center(home, pick);
  showBeacons();
  showHeard();
  request();
}

const to = input("to");
to.oninput = () => {
  to.setCustomValidity("");
  if (to.value) return;
  destination = undefined;
  if (pick) leave();
};
// Enter or leaving the field.
to.onchange = () => {
  const code = to.value.trim().toUpperCase();
  if (!code) return;
  const point = station(code);
  if (!point) {
    to.setCustomValidity(
      "Choose a place from the list, or enter a grid such as JO62 or latitude and longitude.",
    );
    // The message takes the focus, which would undo leaving the field.
    if (document.activeElement === to) to.reportValidity();
    return;
  }
  const label = code.includes(",") ? locator(point) : code;
  to.value = label;
  if (!waitingForLocation) {
    map.choose(project(home, point));
    el("plot").scrollIntoView({ block: "nearest" });
  }
  // Without a location yet, the path follows once the map has a centre.
  destination = label;
  to.blur();
};
suggest(to, el("toPlaces"), ({ grid }) => {
  to.value = grid;
  to.setCustomValidity("");
  to.dispatchEvent(new Event("change"));
});
suggest(input("coords"), el("coordsPlaces"), ({ label, grid }) => {
  input("coords").value = grid;
  text("locationHint", `${label}, ${grid}`);
});

let locating = 0;
function locate(auto: boolean) {
  const token = ++locating;
  const fail = () => {
    if (token !== locating) return;
    text("locationHint", "Location unavailable. Enter a grid or coordinates.");
    if (auto && waitingForLocation) center(demo, "Riga (demo)", destination);
  };
  if (!navigator.geolocation) return fail();
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      if (token !== locating) return;
      const p = { lat: coords.latitude, lon: coords.longitude };
      const grid = locator(p);
      store.setItem("lastGpsGrid", grid);
      if (!auto) {
        input("coords").value = `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
      } else if (waitingForLocation || grid !== homeGrid) {
        center(p, grid, destination);
      } else {
        // Keep the map at the cached grid centre so a fix does not reset zoom or selection.
        text("locator", grid);
      }
      text("locationHint", "Location stays in your browser.");
    },
    fail,
    { timeout: 10000, maximumAge: 300000 },
  );
}

el("settings").onsubmit = (e) => {
  e.preventDefault();
  const p = station(input("coords").value);
  if (!p) {
    text(
      "locationHint",
      "Choose a place from the list, or enter a 4 or 6 character grid or coordinates.",
    );
    return;
  }
  locating++;
  if (input("remember").checked) store.setItem("station", input("coords").value);
  else store.removeItem("station");
  map.magnify(0);
  const entered = input("coords").value.trim().toUpperCase();
  center(p, entered.includes(",") ? locator(p) : entered);
  locationDialog.close();
};

el("locate").onclick = () => locate(false);
// A later answer to the location question still moves the map.
el("demo").onclick = () => center(demo, "Riga (demo)", destination);
el("station").onclick = () => {
  locating++;
  if (waitingForLocation) center(demo, "Riga (demo)", destination);
  locationDialog.showModal();
};

el("about").onclick = () => el<HTMLDialogElement>("details").showModal();
for (const button of document.querySelectorAll<HTMLButtonElement>(".close"))
  button.onclick = () => button.closest("dialog")?.close();

const sharing = el<HTMLDialogElement>("sharing");
const liveLink = input("liveLink");
const permalink = input("permalink");
el("share").onclick = () => {
  const state = { grid: homeGrid, to: destination, mhz };
  const picker = input("linkTime");
  picker.value = new Date(time).toISOString().slice(0, 19);
  text("summary", `${homeGrid}${destination ? ` → ${destination}` : ""}, ${mhz.toFixed(3)} MHz`);
  liveLink.checked = !pinned && offset.valueAsNumber === 0;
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
    const instant = liveLink.checked ? undefined : Date.parse(`${picker.value}Z`);
    permalink.value = mapLink(location.href, {
      ...state,
      time: instant,
    });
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
let shared: { blob: Blob; name: string } | undefined;
async function drawCard() {
  if (!sharing.open || el("imagePart").hidden) return;
  shared = undefined;
  const image = el<HTMLImageElement>("card");
  image.hidden = true;
  drawing.play();
  text("copyImage", "Drawing…");
  el<HTMLButtonElement>("copyImage").disabled = el<HTMLButtonElement>("saveImage").disabled = true;
  if (!frame || frame.id !== id || frame.pending) return;
  const drawn = frame;
  const mine = shading();
  const old = saved(frame.collected, Date.now(), navigator.onLine);
  const moment = new Date(time);
  const day = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" } as const;
  const made = time > Date.now() ? "Forecast" : undefined;
  const blob = await card({
    ...map.snapshot(1200),
    title: `${homeGrid}${destination ? ` → ${destination}` : ""}, ${mhz.toFixed(3)} MHz`,
    lines: [
      [`${moment.toLocaleDateString("en-GB", day)} ${utc(time)} UTC`, made, old]
        .filter(Boolean)
        .join(", "),
      ...(pick ? (el("path").textContent ?? "").split("\n").slice(1) : []),
    ],
    labels: [
      mine ? `Being heard, ${mine.watts} W ${mine.mode}` : "Path support",
      el("low").textContent ?? "",
      el("high").textContent ?? "",
    ],
  }).catch(() => undefined);
  // A newer map draws its own picture.
  if (drawn !== frame) return;
  if (!blob) {
    drawing.pause();
    text("copyImage", "Drawing failed. Try again");
    el<HTMLButtonElement>("copyImage").disabled = false;
    return;
  }
  const stamp = moment.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13);
  shared = { blob, name: `propotrack-${homeGrid}-${Math.round(mhz * 1000)}kHz-${stamp}Z.png` };
  URL.revokeObjectURL(image.src);
  image.src = URL.createObjectURL(blob);
  await image.decode().catch(() => {});
  if (drawn !== frame) return;
  image.hidden = false;
  drawing.pause();
  text("copyImage", "Copy image");
  el<HTMLButtonElement>("copyImage").disabled = el<HTMLButtonElement>("saveImage").disabled = false;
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
el("copyImage").onclick = async () => {
  if (!shared) return drawCard();
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": shared.blob })]);
    text("copyImage", "Copied");
  } catch {
    text("copyImage", "Copying is blocked. Save the image instead");
  }
};
el("saveImage").onclick = () => {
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

let warningTimer = 0;
function openLink() {
  locating++;
  const { state, invalid } = parseLink(new URL(location.href));
  const savedValue = (store.getItem("station") ?? "").trim().toUpperCase();
  const saved = station(savedValue);
  const linked = station(state.grid ?? "");
  const lastGrid = store.getItem("lastGpsGrid") ?? "";
  const cached = /^[A-R]{2}\d{2}[A-X]{2}$/.test(lastGrid) ? station(lastGrid) : undefined;
  const point = linked ?? saved;
  input("remember").checked = !linked && Boolean(saved);
  pinned = state.time !== undefined;
  now = state.time ?? Date.now();
  offset.value = "0";
  if (point) {
    const label = state.grid ?? (savedValue.includes(",") ? locator(point) : savedValue);
    center(point, label, state.to);
  } else if (cached) {
    center(cached, lastGrid, state.to);
    locate(true);
  } else {
    // Don't calculate a demo map while the browser is acquiring a GPS fix.
    waitingForLocation = true;
    destination = state.to;
    pick = undefined;
    frame = undefined;
    updatePanel();
    el("path").hidden = true;
    loading(true);
    el<HTMLButtonElement>("share").disabled = true;
    text("locator", "Locating…");
    text("status", "Waiting for location…");
    locate(true);
    // The browser's own timeout starts only once the visitor has answered its question.
    const token = locating;
    window.setTimeout(() => {
      if (token === locating && waitingForLocation) center(demo, "Riga (demo)", destination);
    }, 15000);
  }
  tune(state.mhz ?? (Number(store.getItem("frequency")) || 7.074), false);
  timeline();
  clearTimeout(warningTimer);
  el("invalid").hidden = invalid.length === 0;
  if (invalid.length) {
    text("invalid", `Ignored invalid link settings: ${invalid.join(", ")}`);
    warningTimer = window.setTimeout(() => {
      el("invalid").hidden = true;
    }, 6000);
  }
}
window.addEventListener("hashchange", openLink);
loading(true);
openLink();

// Lets the map open without a connection.
if (import.meta.env.PROD)
  window.addEventListener("load", () => {
    navigator.serviceWorker?.register("/sw.js").catch(() => {});
  });
