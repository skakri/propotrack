import { closest, inspection } from "./engine/chance.ts";
import { beaconLayer } from "./layers/beacons.ts";
import { createMap } from "./map/map.ts";
import { destination } from "./page/destination.ts";
import { layers } from "./page/layers.ts";
import { parseLink } from "./share/links.ts";
import { nearest } from "./shared/bands.ts";
import { button, el, input, text } from "./shared/dom.ts";
import { locator, project, station } from "./shared/geo.ts";
import { flowing } from "./shared/logo.ts";
import { store } from "./shared/store.ts";
import { minute } from "./shared/time.ts";
import type { Point } from "./shared/types.ts";
import "./page/page.ts";
import { forecast } from "./forecast/forecast.ts";
import { reports } from "./layers/reports.ts";
import { pathLines } from "./page/path.ts";
import { timeline } from "./page/timeline.ts";
import { tuner } from "./page/tuner.ts";
import { createRequests } from "./request.ts";
import { share } from "./share/share.ts";
import { showWeather } from "./space/space.ts";
import { createState } from "./state.ts";
import { gear } from "./station/gear.ts";
import { cached, demo, remembered, stationDialog } from "./station/location.ts";
import { basis, saved } from "./weather/feeds.ts";

// Connects the parts: each tells this file what happened, and this file tells the others.
const state = createState(demo.point);
const current = () => state.current;

const engine = createRequests(
  () => {
    const { home, mhz, time, pick, waiting } = current();
    if (waiting) return;
    return {
      ...home,
      mhz,
      time,
      pick,
      view: map.visible(),
      shade: mine.shading(),
      es: shown("es"),
      aurora: shown("aurora"),
    };
  },
  {
    start(moving) {
      text("status", "Calculating…");
      if (!moving) el("path").hidden = true;
      markChart();
      shaded = JSON.stringify(mine.shading());
    },
    frame(frame) {
      loading(false);
      text(
        "renderer",
        `${frame.backend}, ${frame.size} × ${frame.pixels.length / (frame.size * 4)}`,
      );
      el("map").dataset.resolution = frame.view ? "detail" : "global";
      repaint();
      showBasis();
      showPath();
      void showWeather(frame, current().time);
      void sharing.draw();
    },
    failed(unusable) {
      loading(false);
      text(
        "status",
        unusable
          ? "The map could not load. Reload the page."
          : "Model failed to load. Try again or reload the page.",
      );
    },
    acceleration: (words) => text("acceleration", words),
  },
);
const { request } = engine;

// The logo stands in for the map until the first frame.
const flow = flowing(el("logo", HTMLCanvasElement), el("still"));
function loading(on: boolean) {
  el("plot").classList.toggle("loading", on);
  el("demo").hidden = !current().waiting;
  if (on) flow.play();
  else flow.pause();
}

const map = createMap(el("map", HTMLCanvasElement), {
  select(place) {
    state.choose(place);
    // First, so that the frame of the previous point no longer counts.
    request();
    updateChart(true);
  },
  refine: (settled) => request(true, !settled),
  repaint,
});
el("plus").onclick = () => map.glide(1.5);
el("minus").onclick = () => map.glide(1 / 1.5);
el("home").onclick = () => map.glide(0);
const esPath = button("esPath");
esPath.onclick = () => map.nextEsPath();
function repaint() {
  if (!engine.frame) return;
  const support = shown("support");
  // Path support has a value everywhere.
  const unknown = support && mine.shading() ? closest : 0;
  const count = map.paint(engine.frame, support, shown("night"), shown("rings"), unknown);
  esPath.hidden = !count || !shown("es");
  esPath.textContent = count > 1 ? `Cycle Es paths (${count})` : "Show Es path";
}

const chart = forecast({
  choose(mhz, hour) {
    state.shift(hour * 60);
    tune(mhz);
    showTime();
  },
  close: leave,
  refresh: () => updateChart(),
});
const markChart = () => chart.mark(nearest(current().mhz)[1], current().minutes / 60);
function updateChart(unfold = false) {
  showDestination();
  void heard.refresh();
  map.hold(() => chart.show(current(), unfold));
  showProof();
  // It may have new cells.
  markChart();
}

const showTo = destination({
  choose(point, label) {
    const { waiting, home } = current();
    // Without a location yet, the path follows once the map has a centre.
    if (!waiting) {
      map.choose(project(home, point));
      el("plot").scrollIntoView({ block: "nearest" });
    }
    state.name(label, point);
    showProof();
  },
  clear() {
    state.name(undefined);
    if (current().pick) leave();
  },
});
function showDestination() {
  const { waiting, pick, to } = current();
  // A clicked point gets its name with the next frame.
  button("share").disabled = waiting || Boolean(pick && !to);
  showTo(current());
}
function leave() {
  state.choose(undefined);
  map.clear();
  updateChart(true);
  request();
}

const showFrequency = tuner((mhz, moving) => tune(mhz, moving));
function tune(mhz: number, moving = false, save = true) {
  state.tune(mhz);
  showFrequency(current().mhz);
  if (save) store.setItem("frequency", current().mhz.toFixed(3));
  heard.update();
  showBeacons();
  request(false, moving);
}

const showMoment = timeline({
  shift(minutes) {
    state.shift(minutes);
    showTime(true);
  },
  now() {
    state.pin(undefined);
    updateChart();
    showTime();
  },
});
function showTime(moving = false) {
  showMoment(current());
  void heard.refresh();
  showBeacons();
  request(false, moving);
}
function refreshLive() {
  // The visibility handler catches up when the tab is shown again.
  if (current().pinned || document.hidden) return;
  state.tick();
  updateChart();
  showTime();
}
setInterval(refreshLive, 5 * minute);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - current().now >= 5 * minute) refreshLive();
});

const showBeacons = beaconLayer(current, map.beacons);
let overlay = "";
const heard = reports(current, (fields) => {
  const before = overlay;
  map.heard(fields);
  showProof();
  showPath();
  overlay = JSON.stringify([fields, el("path").textContent]);
  // A picture that is being shared shows both.
  if (overlay !== before) void sharing.draw();
});
// The contacts on the selected path. They do not depend on the calculated map.
function showProof() {
  const proof = heard.between();
  chart.confirm(proof?.pairs);
  return proof;
}
// Restored before openLink() schedules the first weather request.
const shown = layers((layer) => {
  if (layer === "aurora" || layer === "es") request();
  else if (layer === "heard") void heard.refresh();
  else if (layer === "beacons") showBeacons();
  else repaint();
});

const mine = gear((typing) => {
  const shade = mine.shading();
  chart.by(shade);
  if (JSON.stringify(shade) !== shaded) request(false, typing);
  else showPath();
});
// What the map was last requested for.
let shaded = JSON.stringify(mine.shading());
chart.by(mine.shading());

function showBasis() {
  const frame = engine.answer;
  if (!frame) return;
  const old = saved(frame.collected, Date.now(), navigator.onLine);
  text("status", frame.pending ? "Refining…" : (old ?? basis(frame, current().time)));
  if (current().live) text("mode", old ? (frame.collected ? "Saved data" : "Typical") : "Current");
}
window.addEventListener("offline", showBasis);
window.addEventListener("online", () => {
  showBasis();
  engine.reconnected();
  if (current().pinned) {
    updateChart();
    request();
  } else refreshLive();
});

function showPath() {
  const frame = engine.answer;
  if (!frame) return;
  const { mhz, pick, to, live } = current();
  const { info } = frame;
  const chance = mine.estimate(mhz, pick && Math.hypot(...pick), info);
  if (!info || !pick) return;
  if (!to) {
    const { lat, lon } = inspection(info);
    state.name(locator({ lat, lon }), { lat, lon });
  }
  showDestination();
  const proof = showProof();
  const lines = pathLines({
    info,
    pick,
    to: current().to,
    mhz,
    esMuf: shown("es") ? frame.esMuf : undefined,
    chance,
    proof: live ? proof : undefined,
  });
  el("path").hidden = false;
  text("path", lines.join("\n"));
}

function center(point: Point, label: string, to?: string) {
  state.settle(point, label, to);
  el("demo").hidden = true;
  updateChart();
  engine.forget();
  esPath.hidden = true;
  text("locator", label);
  place.settled();
  void map.center(point, current().pick);
  showBeacons();
  heard.update();
  request();
}
const place = stationDialog(
  current,
  (point, label, to) => {
    if (!point) return text("locator", label);
    if (sharing.withdraw()) notice(`The station moved to ${label}. Share again to include it.`);
    center(point, label, to);
  },
  () => map.magnify(0),
);

const sharing = share(
  () => ({
    ...current(),
    frame: engine.frame,
    settled: engine.answer?.pending === false,
    station: mine.shading(),
  }),
  map.snapshot,
);

let noticeTimer = 0;
function notice(words = "") {
  clearTimeout(noticeTimer);
  el("notice").hidden = !words;
  text("notice", words);
  if (words) noticeTimer = window.setTimeout(notice, 6000);
}
function openLink() {
  sharing.withdraw();
  // A link names its destination by grid.
  state.choose(undefined);
  const { state: link, invalid } = parseLink(new URL(window.location.href));
  const linked = station(link.grid ?? "");
  const own = remembered();
  input("remember").checked = !linked && Boolean(own);
  state.pin(link.time);
  const known = linked && link.grid ? { point: linked, label: link.grid } : own;
  const last = known ?? cached();
  if (last) center(last.point, last.label, link.to);
  else {
    // Don't calculate a demo map while the browser is acquiring a GPS fix.
    state.wait(link.to);
    engine.forget();
    updateChart();
    el("path").hidden = true;
    loading(true);
    text("locator", "Locating…");
    text("status", "Waiting for location…");
  }
  if (known) place.stop();
  else place.find();
  tune(link.mhz ?? Number(store.getItem("frequency")), false, false);
  showTime();
  notice(invalid.length ? `Ignored invalid link settings: ${invalid.join(", ")}` : "");
}
window.addEventListener("hashchange", openLink);
loading(true);
openLink();
