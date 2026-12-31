import { at } from "../shared/at.ts";
import { project, rad, rim } from "../shared/geo.ts";
import type { Offset, Point } from "../shared/types.ts";
import { spacing } from "../shared/viewport.ts";
import { amount, type Link, outline } from "../weather/heard.ts";
import type { Colours } from "./colours.ts";
import { cloudSize, type Scene } from "./scene.ts";
import type { MapView, Spot } from "./view.ts";

type Ctx = CanvasRenderingContext2D;
// Where a place is drawn, from the station.
const spot = ([east, north]: Offset, r: number): Spot => ({
  x: (east * r) / rim,
  y: (-north * r) / rim,
});
const small = "11px monospace";
const orange = "#ffba69";
const solid = "#101416ed";

// Text on a dark plate. The plate is `pad` wider than the text.
function label(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  color: string,
  plate: string,
  pad: number,
) {
  const width = Math.ceil(ctx.measureText(text).width) + pad;
  ctx.fillStyle = plate;
  ctx.fillRect(x - width / 2, y - 7, width, 14);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function dot(ctx: Ctx, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
}

// Hatches the surroundings that have no estimate. They keep the colour of the nearest estimate.
function drawUnknown(ctx: Ctx, r: number) {
  // The station covers it.
  if (r < 9) return;
  ctx.save();
  dot(ctx, 0, 0, r);
  ctx.clip();
  ctx.strokeStyle = "#101416a0";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = -2 * r; x < 2 * r; x += 7) {
    ctx.moveTo(x - r, r);
    ctx.lineTo(x + r, -r);
  }
  ctx.stroke();
  ctx.restore();
}

function drawCoastline(ctx: Ctx, paths: Path2D[], r: number) {
  ctx.save();
  ctx.scale(r, r);
  paths.forEach((path, i) => {
    ctx.strokeStyle = i ? "#e8e8d44d" : "#fff7ddae";
    ctx.lineWidth = (i ? 0.65 : 1.05) / r;
    ctx.stroke(path);
  });
  ctx.restore();
}

// A field from which the station was heard.
function drawField(ctx: Ctx, home: Point, { field, count }: Link, r: number, zoom: number) {
  const corners = outline(field);
  const place = (p: Point): Spot => spot(project(home, p), r);
  ctx.beginPath();
  let whole = true;
  let last: Spot | undefined;
  for (const { x, y } of corners.map(place)) {
    // A field around the antipode is torn apart along the edge of the map.
    const torn = last && Math.hypot(x - last.x, y - last.y) > r / 2;
    if (torn) whole = false;
    if (last && !torn) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    last = { x, y };
  }
  ctx.strokeStyle = "#d5e6ff";
  ctx.fillStyle = "#d5e6ff26";
  ctx.lineWidth = count < 10 ? 1 : count < 30 ? 2 : 3;
  if (whole) ctx.fill();
  ctx.stroke();
  ctx.lineWidth = 1;
  const { lat, lon } = at(corners, 0);
  const { x, y } = place({ lat: lat + 5, lon: lon + 10 });
  label(ctx, zoom >= 2 ? `${field} ${amount(count)}` : field, x, y, "#d5e6ff", "#101416c0", 6);
}

function drawRings(ctx: Ctx, { radius: r, dx, dy }: MapView, w: number, h: number) {
  ctx.strokeStyle = "#f1f5ee32";
  ctx.beginPath();
  for (let a = 0; a < 360; a += 30) {
    ctx.moveTo(0, 0);
    ctx.lineTo(r * Math.sin(a * rad), r * Math.cos(a * rad));
  }
  const { step, labels } = spacing(r / rim);
  // Skip rings beyond the farthest corner of the canvas, and those crowding the rim.
  const corner = (Math.hypot(w / 2 + Math.abs(dx), h / 2 + Math.abs(dy)) * rim) / r;
  for (let km = step; km < Math.min(corner, rim - step); km += step) {
    const d = (km * r) / rim;
    ctx.moveTo(d, 0);
    ctx.arc(0, 0, d, 0, Math.PI * 2);
  }
  ctx.stroke();
  for (let km = labels; km < Math.min(corner, rim - labels); km += labels) {
    const text = km < 1000 || km % 1000 ? `${km} km` : `${km / 1000}k km`;
    label(ctx, text, 0, (km * r) / rim, "#dedfdb", "#101416b5", 6);
  }
}

// Sporadic E clouds. Zoomed in, they show their MUF.
function drawClouds(ctx: Ctx, { markers, selected }: Scene, r: number, zoom: number) {
  const size = cloudSize(r, 3);
  const occupied = markers.map(({ x, y }) => ({ x: x * r, y: y * r, w: size, h: size }));
  occupied.push({ x: 0, y: 0, w: 8, h: 8 });
  if (selected) occupied.push({ ...spot(selected, r), w: 6, h: 6 });
  ctx.save();
  for (const { x, y, muf, active, endpoint } of markers) {
    const [px, py] = [x * r, y * r];
    const color = active ? "#50f1ff" : "#b9a2ff";
    dot(ctx, px, py, size);
    ctx.fillStyle = active ? "#0cbbda88" : "#482b7580";
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = active ? 2 : 1;
    ctx.stroke();
    if (endpoint) {
      ctx.fillStyle = "#fff";
      dot(ctx, px, py, 1.6);
      ctx.fill();
    }
    if (zoom < 2) continue;
    const text = `${muf} MHz`;
    const width = Math.ceil(ctx.measureText(text).width) + 8;
    // Try each side, leaving room for the station, markers and previous labels.
    const side = size + width / 2 + 3;
    const free = [
      { x: px, y: py - size - 10 },
      { x: px, y: py + size + 10 },
      { x: px - side, y: py },
      { x: px + side, y: py },
    ].find((spot) =>
      occupied.every(
        (box) =>
          Math.abs(spot.x - box.x) >= width / 2 + box.w + 1 ||
          Math.abs(spot.y - box.y) >= 8 + box.h,
      ),
    );
    if (!free) continue;
    occupied.push({ ...free, w: width / 2, h: 7 });
    label(ctx, text, free.x, free.y, color, solid, 8);
  }
  ctx.restore();
}

function drawBeacons(ctx: Ctx, { beacons }: Scene, r: number, zoom: number) {
  for (const { call, place, active } of beacons) {
    const { x, y } = spot(place, r);
    ctx.fillStyle = active ? orange : "#fff7ddcc";
    ctx.strokeStyle = "#101416";
    ctx.lineWidth = 1.5;
    dot(ctx, x, y, active ? 5 : 3);
    ctx.stroke();
    ctx.fill();
    if (active || zoom >= 2) label(ctx, call, x, y - 15, active ? orange : "#fff7dd", solid, 8);
  }
}

function drawPath(ctx: Ctx, selected: Offset, r: number) {
  const { x, y } = spot(selected, r);
  ctx.strokeStyle = "#fff";
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(x, y);
  ctx.stroke();
  ctx.setLineDash([]);
  dot(ctx, x, y, 5);
  ctx.stroke();
}

function drawCompass(ctx: Ctx, r: number) {
  ctx.strokeStyle = "#758081";
  dot(ctx, 0, 0, r);
  ctx.stroke();
  for (let a = 0; a < 360; a += 5) {
    const x = Math.sin(a * rad);
    const y = -Math.cos(a * rad);
    const major = a % 30 === 0;
    ctx.strokeStyle = major ? "#babeb8" : "#677072";
    ctx.beginPath();
    ctx.moveTo(x * (r + 3), y * (r + 3));
    ctx.lineTo(x * (r + (major ? 10 : 6)), y * (r + (major ? 10 : 6)));
    ctx.stroke();
    if (!major) continue;
    const cardinal = ["N", "E", "S", "W"][a / 90];
    ctx.font = cardinal ? "bold 14px monospace" : small;
    ctx.fillStyle = cardinal ? orange : "#b3bbbd";
    ctx.fillText(cardinal ?? `${a}°`, x * (r + 22), y * (r + 22));
  }
}

function drawStation(ctx: Ctx) {
  dot(ctx, 0, 0, 6);
  ctx.fillStyle = orange;
  ctx.fill();
  ctx.strokeStyle = "#161718";
  ctx.lineWidth = 2;
  ctx.stroke();
}

// Draws the whole map, from the colours at the bottom to the station on top.
export function drawMap(
  ctx: Ctx,
  view: MapView,
  colours: Colours,
  scene: Scene,
  w: number,
  h: number,
) {
  const { radius: r, zoom } = view;
  ctx.translate(w / 2 + view.dx, h / 2 + view.dy);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = small;
  ctx.save();
  dot(ctx, 0, 0, r);
  ctx.clip();
  ctx.fillStyle = "#202a2d";
  ctx.fillRect(-r, -r, 2 * r, 2 * r);
  colours.draw(ctx, r);
  drawUnknown(ctx, (scene.unknown * r) / rim);
  drawCoastline(ctx, scene.paths, r);
  if (scene.home) for (const link of scene.heard) drawField(ctx, scene.home, link, r, zoom);
  if (scene.rings) drawRings(ctx, view, w, h);
  drawClouds(ctx, scene, r, zoom);
  drawBeacons(ctx, scene, r, zoom);
  if (scene.selected) drawPath(ctx, scene.selected, r);
  ctx.restore();
  drawCompass(ctx, r);
  drawStation(ctx);
}
