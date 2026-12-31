import type { Frame, Job } from "./engine/messages.ts";
import { parseLink } from "./links.ts";
import { createMap } from "./map/map.ts";
import { bands, nearest } from "./shared/bands.ts";
import { el, input, text } from "./shared/dom.ts";
import { locator, project, rad, station } from "./shared/geo.ts";
import { flowing } from "./shared/logo.ts";
import { utc } from "./shared/time.ts";
import type { Point } from "./shared/types.ts";
import type { View } from "./state.ts";
import { beaconLayer } from "./ui/beaconLayer.ts";
import { forecast } from "./ui/forecast.ts";
import { gear } from "./ui/gear.ts";
import { cached, demo, remembered, stationDialog } from "./ui/location.ts";
import "./ui/page.ts";
import { store } from "./shared/store.ts";
import { minute } from "./shared/time.ts";
import { reports } from "./ui/reports.ts";
import { share } from "./ui/share.ts";
import { showWeather } from "./ui/spacePanel.ts";
import { suggest } from "./ui/suggest.ts";
import { basis, saved } from "./weather/feeds.ts";

const worker = new Worker(new URL("./engine/render.ts", import.meta.url), { type: "module" });
const frequency = input("frequency"),
  dial = input("dial"),
  offset = input("offset");
let home: Point = demo.point;
let waitingForLocation = false;
const flow = flowing(el<HTMLCanvasElement>("logo"), el("still"));
// The logo stands in for the map until the first frame.
function loading(on: boolean) {
  el("plot").classList.toggle("loading", on);
  el("demo").hidden = !waitingForLocation;
  if (on) flow.play();
  else flow.pause();
}
const usual = 7.074;
let mhz = usual;
let now = Date.now(),
  time = now,
  id = 0,
  timer = 0;
let pick: number[] | undefined;
let frame: Frame | undefined;
let pinned = false;
const isLive = () => !pinned && offset.valueAsNumber === 0;
let homeGrid = locator(home);
let destination: string | undefined;
// Shows where the path goes, but never replaces what is being typed.
function showDestination() {
  // A clicked point gets its name with the next frame.
  el<HTMLButtonElement>("share").disabled = waitingForLocation || Boolean(pick && !destination);
  if (document.activeElement === el("to")) return;
  input("to").value = destination ?? "";
  input("to").setCustomValidity("");
}
function updatePanel(unfold = false) {
  showDestination();
  void heard.refresh();
  map.hold(() => panel.show(home, pick, now, pinned, unfold));
  // The chart may have new cells.
  panel.mark(nearest(mhz)[1], offset.valueAsNumber / 60);
}
const map = createMap(el("map"), {
  select(point) {
    pick = point;
    destination = undefined;
    // First, so that the frame of the previous point no longer counts.
    request();
    updatePanel(true);
  },
  refine: (settled) => request(true, !settled),
  repaint,
});
const panel = forecast(
  (frequency, hour) => {
    offset.value = String(hour * 60);
    tune(frequency);
    timeline();
  },
  () => leave(),
  () => updatePanel(),
);
function leave() {
  pick = undefined;
  destination = undefined;
  map.clear();
  updatePanel(true);
  request();
}
// Set when the worker's file is gone, most likely replaced by a release.
let unusable = false;
// Weather that could not be downloaded is asked for again after each reconnection.
let reconnects = 0;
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
  if (waitingForLocation) return;
  if (unusable) {
    loading(false);
    text("status", "The map could not load. Reload the page.");
    return;
  }
  text("status", "Calculating…");
  if (!moving) el("path").hidden = true;
  panel.mark(nearest(mhz)[1], offset.valueAsNumber / 60);
  shaded = JSON.stringify(mine.shading());
  urgent = !wait;
  const rest = wait ? 90 : 0;
  timer = window.setTimeout(() => {
    urgent = false;
    sent = part();
    const job: Job = {
      ...home,
      reconnects,
      id,
      mhz,
      time,
      pick,
      view: map.visible(),
      shade: mine.shading(),
      es: input("es").checked,
      aurora: input("aurora").checked,
    };
    worker.postMessage(job);
  }, rest);
}

function tune(value: number, save = true, wait = false) {
  mhz = Math.max(1.8, Math.min(30, value || usual));
  mhz = Number(mhz.toFixed(3));
  frequency.value = mhz.toFixed(3);
  if (save) store.setItem("frequency", frequency.value);
  dial.value = String(mhz);
  const [closest] = nearest(mhz);
  for (const [band] of bands) el(`b${band}`).setAttribute("aria-pressed", String(band === closest));
  heard.update();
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
  void heard.refresh();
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

// The state of the page as the other files see it. Only this file changes it.
const current = (): View => ({
  home,
  grid: homeGrid,
  waiting: waitingForLocation,
  pick,
  to: destination,
  mhz,
  time,
  pinned,
  live: isLive(),
  frame,
  settled: frame?.id === id && !frame.pending,
  station: mine.shading(),
});
const showBeacons = beaconLayer(current, map.beacons);
const heard = reports(current, (fields) => {
  map.heard(fields);
  showPath();
});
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
    else if (layer === "heard") void heard.refresh();
    else if (layer === "beacons") showBeacons();
    else repaint();
    store.setItem(key, String(toggle.checked));
  };
}
const mine = gear(recolour);
// What the map was last requested for.
let shaded = JSON.stringify(mine.shading());
function recolour(typing: boolean) {
  const station = mine.shading();
  panel.by(station);
  if (JSON.stringify(station) !== shaded) request(false, typing);
  else showPath();
}
panel.by(mine.shading());

function showBasis() {
  if (!frame || frame.id !== id) return;
  const old = saved(frame.collected, Date.now(), navigator.onLine);
  text("status", frame.pending ? "Refining…" : (old ?? basis(frame, time)));
  if (isLive()) text("mode", old ? (frame.collected ? "Saved data" : "Typical") : "Current");
}
window.addEventListener("offline", showBasis);
window.addEventListener("online", () => {
  showBasis();
  reconnects++;
  if (pinned) request();
  else refreshLive();
});

worker.onerror = (event) => {
  // Errors inside the worker arrive as an ErrorEvent, a file that did not load as a plain Event.
  unusable = !(event instanceof ErrorEvent);
  if (unusable) return request();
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
  showPath();
  void showWeather(data, time);
  void drawCard();
};

function showPath() {
  if (!frame || frame.id !== id) return;
  const { info, esMuf } = frame;
  const km = pick && Math.hypot(...pick);
  const chance = mine.estimate(mhz, km, info);
  if (!info || !pick || km === undefined) return;
  const [lat, lon, score, muf, loss, hops] = info;
  destination ??= locator({ lat, lon });
  showDestination();
  const bearing = (Math.atan2(pick[0], pick[1]) / rad + 360) % 360;
  const proof = heard.between();
  panel.confirm(proof?.pairs);
  const lines = [
    `${locator({ lat, lon })}, ${km.toFixed(0)} km, ${bearing.toFixed(0)}°`,
    `Support ${score.toFixed(2)}, ${hops} hop${hops === 1 ? "" : "s"}`,
    `F2 MUF ${muf.toFixed(1)} MHz, ${loss.toFixed(1)} dB extra loss`,
  ];
  if (input("es").checked && esMuf)
    lines.push(`Es MUF ≈ ${Math.round(esMuf)} MHz, ${mhz <= esMuf ? "possible" : "below dial"}`);
  lines.push(...chance);
  if (proof && isLive())
    lines.push(`WSPR now ${proof.name}: ${proof.pairs(mhz) ?? "too few reports"}`);
  el("path").hidden = false;
  text("path", lines.join("\n"));
}

function center(point: Point, label = locator(point), to?: string) {
  waitingForLocation = false;
  el("demo").hidden = true;
  home = point;
  homeGrid = label.length === 4 ? label : locator(point);
  destination = to;
  const target = station(to ?? "");
  pick = target ? project(home, target) : undefined;
  updatePanel();
  frame = undefined;
  esPath.hidden = true;
  text("locator", label);
  input("coords").value = `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
  void map.center(home, pick);
  showBeacons();
  heard.update();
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
const place = stationDialog(
  current,
  (point, label, to) => {
    if (point) center(point, label, to);
    else text("locator", label);
  },
  () => map.magnify(0),
);

const drawCard = share(current, map.snapshot);

let warningTimer = 0;
function openLink() {
  const { state, invalid } = parseLink(new URL(window.location.href));
  const linked = station(state.grid ?? "");
  const own = remembered();
  input("remember").checked = !linked && Boolean(own);
  pinned = state.time !== undefined;
  now = state.time ?? Date.now();
  offset.value = "0";
  const known = linked && state.grid ? { point: linked, label: state.grid } : own;
  const last = known ?? cached();
  if (last) center(last.point, last.label, state.to);
  else {
    // Don't calculate a demo map while the browser is acquiring a GPS fix.
    waitingForLocation = true;
    destination = state.to;
    pick = undefined;
    frame = undefined;
    updatePanel();
    el("path").hidden = true;
    loading(true);
    text("locator", "Locating…");
    text("status", "Waiting for location…");
  }
  if (known) place.stop();
  else place.find();
  tune(state.mhz ?? Number(store.getItem("frequency")), false);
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
