import { tint } from "../engine/raster";
import { outlines, project, rad, rim } from "../geo";
import type { Frame, Point } from "../types";
import { spacing, viewport } from "../viewport";
import { amount, type Link, outline } from "../weather/heard";
import { store } from "./store";

// A failed download is tried again with the next station. Until then the map has no coastlines.
let coastline: Promise<ArrayBuffer | undefined> | undefined;
function load() {
  coastline ??= fetch("/map_outlines.bin")
    .then((response) => {
      if (!response.ok) throw Error(`Coastlines ${response.status}`);
      return response.arrayBuffer();
    })
    .catch((error) => {
      console.warn(error);
      coastline = undefined;
      return undefined;
    });
  return coastline;
}
void load();
function context(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Canvas unavailable");
  return ctx;
}

export function chart(
  canvas: HTMLCanvasElement,
  select: (pick?: number[]) => void,
  // `settled` after a click, when no further movement follows.
  refine: (settled?: boolean) => void,
  // Paints the last frame again.
  repaint: () => void,
) {
  const ctx = context(canvas);
  let raster = document.createElement("canvas");
  let detail = document.createElement("canvas");
  // Phones may take the graphics memory of a hidden page. Its canvases come back empty, half a
  // second after the page is shown. A picture, which needs no such memory, stands in until then.
  const still = new Image();
  still.alt = "";
  still.decoding = "sync";
  still.hidden = true;
  canvas.before(still);
  // Whether the picture still shows what the map shows.
  let kept = false;
  function swap(away: boolean) {
    canvas.style.visibility = away ? "hidden" : "";
    still.hidden = !away;
  }
  function resume() {
    if (document.hidden || ctx.isContextLost?.()) return;
    const same = kept;
    // These may be lost too, and learn of it later. New ones work at once.
    raster = document.createElement("canvas");
    detail = document.createElement("canvas");
    repaint();
    kept = same;
    swap(false);
  }
  canvas.addEventListener("contextrestored", resume);
  // A page that was frozen may learn of the loss only after it is shown.
  canvas.addEventListener("contextlost", () => {
    if (kept && still.naturalWidth) swap(true);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return resume();
    // Left again before the map was back: the picture is still the good one.
    if (!still.hidden) return;
    kept = true;
    URL.revokeObjectURL(still.src);
    still.removeAttribute("src");
    canvas.toBlob((blob) => {
      if (blob) still.src = URL.createObjectURL(blob);
    });
  });
  // Not decode(), which hidden pages put off.
  still.onload = () => {
    if (kept && document.hidden) swap(true);
  };
  let patch: Frame["view"];
  // The last frame, and the last one of the whole map.
  let last: Frame | undefined;
  let whole: Frame | undefined;
  function visible() {
    return viewport(canvas.clientWidth, canvas.clientHeight, dx, dy, radius);
  }
  let paths: Path2D[] = [];
  let zoom = 1,
    dx = 0,
    dy = 0,
    radius = 1;
  // Keeping the scale of a map that got shorter can push the zoom beyond ten.
  const limit = (value: number) => Math.max(1, Math.min(Math.max(10, zoom), value));
  zoom = limit(Number(store.getItem("map.zoom")) || 1);
  const fit = () => Math.max(1, Math.min(canvas.clientWidth, canvas.clientHeight) / 2 - 36);
  // How much shorter the open chart makes the map. The saved zoom is for the full height.
  let squeeze = 1;
  const save = (value: number) => store.setItem("map.zoom", String(Math.max(1, value / squeeze)));
  // Set while the chart opens or closes.
  let follow: (() => void) | undefined;
  let rings = true;
  let heard: Link[] = [];
  let home: Point;
  let markers: { x: number; y: number; muf: number; active: boolean; endpoint?: number[] }[] = [];
  function reachable() {
    return markers.filter((marker) => marker.endpoint);
  }
  let beacons: { call: string; place: number[]; active: boolean }[] = [];
  let selected: number[] | undefined;
  function drawField({ field, count }: Link) {
    const corners = outline(field);
    const place = (p: Point) => project(home, p).map((d, i) => ((i ? -d : d) * radius) / rim);
    ctx.beginPath();
    let whole = true;
    let last: number[] | undefined;
    for (const [x, y] of corners.map(place)) {
      // A field around the antipode is torn apart along the edge of the map.
      const torn = last && Math.hypot(x - last[0], y - last[1]) > radius / 2;
      if (torn) whole = false;
      if (last && !torn) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      last = [x, y];
    }
    ctx.strokeStyle = "#d5e6ff";
    ctx.fillStyle = "#d5e6ff26";
    ctx.lineWidth = count < 10 ? 1 : count < 30 ? 2 : 3;
    if (whole) ctx.fill();
    ctx.stroke();
    ctx.lineWidth = 1;
    const [x, y] = place({ lat: corners[0].lat + 5, lon: corners[0].lon + 10 });
    const label = zoom >= 2 ? `${field} ${amount(count)}` : field;
    const width = Math.ceil(ctx.measureText(label).width) + 6;
    ctx.fillStyle = "#101416c0";
    ctx.fillRect(x - width / 2, y - 7, width, 14);
    ctx.fillStyle = "#d5e6ff";
    ctx.fillText(label, x, y);
  }
  function draw(scale = devicePixelRatio) {
    kept = false;
    // The chart may have grown since the last frame. Catch up, or the scale would drift.
    follow?.();
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    canvas.width = w * scale;
    canvas.height = h * scale;
    ctx.scale(scale, scale);
    const nextRadius = fit() * zoom;
    dx *= nextRadius / radius;
    dy *= nextRadius / radius;
    radius = nextRadius;
    canvas.dataset.radius = radius.toFixed(1);
    ctx.translate(w / 2 + dx, h / 2 + dy);
    const r = radius;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = "#202a2d";
    ctx.fillRect(-r, -r, 2 * r, 2 * r);
    if (raster.width) ctx.drawImage(raster, -r, -r, 2 * r, 2 * r);
    if (patch)
      ctx.drawImage(detail, r * patch.left, r * patch.top, r * patch.width, r * patch.height);
    ctx.save();
    ctx.scale(r, r);
    paths.forEach((path, i) => {
      ctx.strokeStyle = i ? "#e8e8d44d" : "#fff7ddae";
      ctx.lineWidth = (i ? 0.65 : 1.05) / r;
      ctx.stroke(path);
    });
    ctx.restore();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "11px monospace";
    for (const link of heard) drawField(link);
    if (rings) {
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
        const d = (km * r) / rim;
        const label = km < 1000 || km % 1000 ? `${km} km` : `${km / 1000}k km`;
        const width = Math.ceil(ctx.measureText(label).width) + 6;
        ctx.fillStyle = "#101416b5";
        ctx.fillRect(-width / 2, d - 7, width, 14);
        ctx.fillStyle = "#dedfdb";
        ctx.fillText(label, 0, d);
      }
    }
    const size = Math.max(3, (200 * r) / rim);
    const occupied = markers.map(({ x, y }) => ({ x: x * r, y: y * r, w: size, h: size }));
    occupied.push({ x: 0, y: 0, w: 8, h: 8 });
    if (selected)
      occupied.push({ x: (selected[0] * r) / rim, y: (-selected[1] * r) / rim, w: 6, h: 6 });
    for (const { x, y, muf, active, endpoint } of markers) {
      ctx.save();
      ctx.translate(x * r, y * r);
      const color = active ? "#50f1ff" : "#b9a2ff";
      ctx.beginPath();
      ctx.arc(0, 0, size, 0, Math.PI * 2);
      ctx.fillStyle = active ? "#0cbbda88" : "#482b7580";
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = active ? 2 : 1;
      ctx.stroke();
      if (endpoint) {
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(0, 0, 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
      if (zoom >= 2) {
        const label = `${muf} MHz`;
        const width = Math.ceil(ctx.measureText(label).width) + 8;
        // Try each side, leaving room for the station, markers and previous labels.
        const side = size + width / 2 + 3;
        for (const [lx, ly] of [
          [0, -size - 10],
          [0, size + 10],
          [-side, 0],
          [side, 0],
        ]) {
          const cx = x * r + lx;
          const cy = y * r + ly;
          if (
            occupied.some(
              (box) =>
                Math.abs(cx - box.x) < width / 2 + box.w + 1 && Math.abs(cy - box.y) < 8 + box.h,
            )
          )
            continue;
          occupied.push({ x: cx, y: cy, w: width / 2, h: 7 });
          ctx.fillStyle = "#101416ed";
          ctx.fillRect(lx - width / 2, ly - 7, width, 14);
          ctx.fillStyle = color;
          ctx.fillText(label, lx, ly);
          break;
        }
      }
      ctx.restore();
    }
    for (const { call, place, active } of beacons) {
      const x = (place[0] * r) / rim;
      const y = (-place[1] * r) / rim;
      ctx.fillStyle = active ? "#ffba69" : "#fff7ddcc";
      ctx.strokeStyle = "#101416";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, active ? 5 : 3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fill();
      if (!active && zoom < 2) continue;
      const width = Math.ceil(ctx.measureText(call).width) + 8;
      ctx.fillStyle = "#101416ed";
      ctx.fillRect(x - width / 2, y - 22, width, 14);
      ctx.fillStyle = active ? "#ffba69" : "#fff7dd";
      ctx.fillText(call, x, y - 15);
    }
    if (selected) {
      const x = (selected[0] * r) / rim,
        y = (-selected[1] * r) / rim;
      ctx.strokeStyle = "#fff";
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = "#758081";
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();
    for (let a = 0; a < 360; a += 5) {
      const x = Math.sin(a * rad),
        y = -Math.cos(a * rad);
      const major = a % 30 === 0;
      ctx.strokeStyle = major ? "#babeb8" : "#677072";
      ctx.beginPath();
      ctx.moveTo(x * (r + 3), y * (r + 3));
      ctx.lineTo(x * (r + (major ? 10 : 6)), y * (r + (major ? 10 : 6)));
      ctx.stroke();
      if (major) {
        const cardinal = ["N", "E", "S", "W"][a / 90];
        ctx.font = cardinal ? "bold 14px monospace" : "11px monospace";
        ctx.fillStyle = cardinal ? "#ffba69" : "#b3bbbd";
        ctx.fillText(cardinal ?? `${a}°`, x * (r + 22), y * (r + 22));
      }
    }
    ctx.beginPath();
    ctx.arc(0, 0, 6, 0, Math.PI * 2);
    ctx.fillStyle = "#ffba69";
    ctx.fill();
    ctx.strokeStyle = "#161718";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function fill(target: HTMLCanvasElement, frame: Frame, support: boolean, night: boolean) {
    const { size, pixels } = frame;
    target.width = size;
    target.height = pixels.length / (size * 4);
    const bitmap = context(target);
    const image = bitmap.createImageData(size, target.height);
    tint(pixels, image.data, support, night);
    bitmap.putImageData(image, 0, 0);
  }

  function paint(frame: Frame, support: boolean, night: boolean, showRings: boolean) {
    rings = showRings;
    markers =
      frame.es?.cells.map((cell) => {
        const [x, y] = project(home, cell);
        // The map is azimuthal equidistant. Continue along this bearing for the second half.
        const hop = 2 * Math.hypot(x, y);
        const endpoint = hop > 0 && hop <= frame.esMaxHop ? [2 * x, 2 * y] : undefined;
        return { x: x / rim, y: -y / rim, muf: cell.muf, active: cell.muf >= frame.mhz, endpoint };
      }) ?? [];
    patch = frame.view;
    if (!patch) whole = frame;
    // The same frame again means that a layer was switched, which also changes the map around it.
    else if (frame === last && whole) fill(raster, whole, support, night);
    last = frame;
    fill(patch ? detail : raster, frame, support, night);
    draw();
    return reachable().length;
  }

  // Zoom while moving the map point under `from` to `to`, both relative to the canvas centre.
  function zoomTo(next: number, from = { x: 0, y: 0 }, to = from) {
    const scale = next / zoom;
    zoom = next;
    // draw() scales the offset along with the radius.
    const shift = (d: number, a: number, b: number) =>
      zoom === 1 ? 0 : Math.max(-radius, Math.min(radius, d - a + b / scale));
    dx = shift(dx, from.x, to.x);
    dy = shift(dy, from.y, to.y);
    draw();
  }

  // Run a change that makes the map taller or shorter, such as opening the chart. The scale stays,
  // and so does the point in the middle, on every frame if the change is animated.
  function hold(change: () => Animation | undefined) {
    const before = fit();
    let height = canvas.clientHeight;
    const motion = change();
    const step = () => {
      if (canvas.clientHeight === height) return;
      height = canvas.clientHeight;
      keep(before);
    };
    step();
    follow = motion && step;
    motion?.finished
      .catch(() => {})
      .then(() => {
        if (follow !== step) return;
        follow = undefined;
        step();
        refine(true);
      });
  }
  function keep(before: number) {
    squeeze = Math.max(1, before / fit());
    stop();
    zoom = Math.max(1, radius / fit());
    if (zoom < 1.001) {
      zoom = 1;
      dx = dy = 0;
    } else if (selected) {
      // Move just enough to show a destination that would end up outside.
      const edge = canvas.clientHeight / 2 - 24;
      const y = dy - (selected[1] / rim) * radius;
      dy += Math.max(-edge, Math.min(edge, y)) - y;
    }
    draw();
  }

  // Wheel, pinch and new stations: at once.
  function magnify(factor: number, from?: { x: number; y: number }, to = from) {
    stop();
    zoomTo(limit(zoom * factor), from, to);
    save(zoom);
    refine();
  }

  // Buttons: glide there. Only the last frame asks for a sharp patch.
  let gliding = 0;
  let goal = 1;
  function stop() {
    cancelAnimationFrame(gliding);
    gliding = 0;
  }
  function glide(factor: number) {
    const target = limit((gliding ? goal : zoom) * factor);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return magnify(target / zoom);
    stop();
    goal = target;
    save(goal);
    const start = zoom;
    let begun: number | undefined;
    const frame = (now: number) => {
      begun ??= now;
      const t = Math.min(1, (now - begun) / 250);
      const next = t === 1 ? goal : start * (goal / start) ** (1 - (1 - t) ** 3);
      if (goal === 1 && zoom > 1) {
        // Drift back to the centre instead of jumping there at the end.
        const left = (next - 1) / (zoom - 1);
        dx *= left;
        dy *= left;
      }
      zoomTo(next);
      gliding = t < 1 ? requestAnimationFrame(frame) : 0;
      if (!gliding) refine(true);
    };
    gliding = requestAnimationFrame(frame);
  }

  let drag: { x: number; y: number; dx: number; dy: number } | undefined;
  const pointers = new Map<number, { x: number; y: number }>();
  const position = (e: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    return {
      x: e.clientX - box.left - box.width / 2,
      y: e.clientY - box.top - box.height / 2,
    };
  };
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, position(e));
    // A second finger turns the gesture into a pinch, which must not end as a tap.
    drag = pointers.size === 1 ? { x: e.clientX, y: e.clientY, dx, dy } : undefined;
  };
  canvas.onpointermove = (e) => {
    const before = pointers.get(e.pointerId);
    if (before && pointers.size === 2) {
      const now = position(e);
      pointers.set(e.pointerId, now);
      for (const [id, other] of pointers) {
        if (id === e.pointerId) continue;
        const gap = (p: typeof now) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
        const middle = (p: typeof now) => ({ x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 });
        magnify(gap(now) / gap(before), middle(before), middle(now));
      }
      return;
    }
    if (!drag || zoom === 1) return;
    dx = Math.max(-radius, Math.min(radius, drag.dx + e.clientX - drag.x));
    dy = Math.max(-radius, Math.min(radius, drag.dy + e.clientY - drag.y));
    draw();
    refine();
  };
  canvas.onpointercancel = (e) => {
    pointers.delete(e.pointerId);
    drag = undefined;
  };
  canvas.onpointerup = (e) => {
    pointers.delete(e.pointerId);
    if (drag && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) {
      const x = (e.offsetX - canvas.clientWidth / 2 - dx) / radius;
      const y = (canvas.clientHeight / 2 - e.offsetY + dy) / radius;
      let nearest = Math.max(5, (200 * radius) / rim);
      selected = Math.hypot(x, y) <= 1 ? [x * rim, y * rim] : undefined;
      for (const marker of reachable()) {
        const distance = radius * Math.hypot(x - marker.x, y + marker.y);
        if (distance < nearest) {
          nearest = distance;
          selected = marker.endpoint;
        }
      }
      let reach = 12;
      for (const { place } of beacons) {
        const distance = radius * Math.hypot(x - place[0] / rim, y - place[1] / rim);
        if (distance < reach) {
          reach = distance;
          selected = place;
        }
      }
      select(selected);
      draw();
    }
    drag = undefined;
  };
  canvas.onwheel = (e) => {
    e.preventDefault();
    if (e.deltaY) magnify(e.deltaY < 0 ? 1.2 : 1 / 1.2);
  };
  new ResizeObserver(() => {
    if (follow) return follow();
    draw();
    refine();
  }).observe(canvas);
  return {
    visible,
    // A copy of what is on the screen, at least `width` pixels wide and without empty sides.
    snapshot(width: number) {
      const { clientWidth, clientHeight } = canvas;
      const side = Math.min(clientWidth, clientHeight);
      const [w, h] = zoom === 1 ? [side, side] : [clientWidth, clientHeight];
      const scale = Math.max(devicePixelRatio, width / w);
      const copy = document.createElement("canvas");
      copy.width = Math.ceil(w * scale);
      copy.height = Math.ceil(h * scale);
      draw(scale);
      const left = ((clientWidth - w) / 2) * scale;
      context(copy).drawImage(canvas, -left, (-(clientHeight - h) / 2) * scale);
      draw();
      return { map: copy, scale };
    },
    nextEsPath() {
      const paths = reachable();
      if (!paths.length) return;
      const current = paths.findIndex(
        ({ endpoint }) => endpoint?.[0] === selected?.[0] && endpoint?.[1] === selected?.[1],
      );
      selected = paths[(current + 1) % paths.length].endpoint;
      select(selected);
      stop();
      dx = dy = 0;
      zoom = Math.max(zoom, 6);
      draw();
    },
    // Like a click there, wherever it is.
    choose(point: number[]) {
      const x = (point[0] / rim) * radius + dx;
      const y = (-point[1] / rim) * radius + dy;
      if (Math.abs(x) > canvas.clientWidth / 2 || Math.abs(y) > canvas.clientHeight / 2) magnify(0);
      selected = point;
      select(selected);
      draw();
    },
    clear() {
      selected = undefined;
      draw();
    },
    hold,
    magnify,
    glide,
    paint,
    beacons(next: typeof beacons) {
      beacons = next;
      draw();
    },
    heard(links: Link[]) {
      heard = links;
      draw();
    },
    async center(p: Point, destination?: number[]) {
      home = p;
      markers = [];
      heard = [];
      selected = destination;
      raster.width = 0;
      patch = undefined;
      whole = undefined;
      stop();
      // Keep the zoom, unless that could hide the destination of a link.
      if (destination) zoom = 1;
      dx = dy = 0;
      // The first job asks for the visible part before anything is drawn.
      radius = fit() * zoom;
      const data = await load();
      paths = data ? outlines(data, p) : [];
      draw();
      refine();
    },
  };
}
