import type { Frame } from "../engine/messages.ts";
import { at } from "../shared/at.ts";
import { context } from "../shared/canvas.ts";
import { store } from "../shared/store.ts";
import type { Offset, Point } from "../shared/types.ts";
import type { Link } from "../weather/heard.ts";
import { coastline } from "./coastline.ts";
import { createColours } from "./colours.ts";
import { drawMap } from "./draw.ts";
import { gestures } from "./gestures.ts";
import { motion } from "./motion.ts";
import { type Beacon, clouds, reachable, type Scene, target } from "./scene.ts";
import { standby } from "./standby.ts";
import { createView, type Spot } from "./view.ts";

export type { Beacon } from "./scene.ts";

// The map on its canvas. The rest of the page uses only what this returns.
export type PropagationMap = ReturnType<typeof createMap>;
export function createMap(
  canvas: HTMLCanvasElement,
  on: {
    select: (place?: Offset) => void;
    // The view changed and needs a sharper map. `settled` when no further movement follows.
    refine: (settled?: boolean) => void;
    // Paint the last frame again.
    repaint: () => void;
  },
) {
  const ctx = context(canvas);
  const scene: Scene = {
    home: undefined,
    selected: undefined,
    paths: [],
    rings: true,
    unknown: 0,
    heard: [],
    markers: [],
    beacons: [],
  };
  const colours = createColours();
  const view = createView(
    () => ({ width: canvas.clientWidth, height: canvas.clientHeight }),
    Number(store.getItem("map.zoom")) || 1,
  );
  const save = (zoom: number) => store.setItem("map.zoom", String(view.full(zoom)));
  const move = motion(canvas, view, draw, on.refine);
  const picture = standby(canvas, () => {
    colours.renew();
    on.repaint();
  });

  function draw(scale = devicePixelRatio) {
    picture.outdate();
    move.follow();
    const { clientWidth, clientHeight } = canvas;
    canvas.width = clientWidth * scale;
    canvas.height = clientHeight * scale;
    ctx.scale(scale, scale);
    view.scale();
    canvas.dataset.radius = view.radius.toFixed(1);
    drawMap(ctx, view, colours, scene, clientWidth, clientHeight);
  }
  function select(place?: Offset) {
    scene.selected = place;
    on.select(place);
  }
  // Wheel, pinch and new stations: at once.
  function magnify(factor: number, from?: Spot, to = from) {
    move.stop();
    view.zoomTo(view.limit(view.zoom * factor), from, to);
    draw();
    save(view.zoom);
    on.refine();
  }

  gestures(canvas, {
    grab() {
      const { dx, dy } = view;
      return (x, y) => {
        if (view.zoom === 1) return;
        view.moveTo(dx + x, dy + y);
        draw();
        on.refine();
      };
    },
    zoom: magnify,
    tap(spot) {
      select(target(scene, view.at(spot), view.radius));
      draw();
    },
  });
  new ResizeObserver(() => {
    if (move.follow()) return;
    draw();
    on.refine();
  }).observe(canvas);

  return {
    visible: view.visible,
    // A copy of what is on the screen, at least `width` pixels wide and without empty sides.
    snapshot(width: number) {
      const { clientWidth, clientHeight } = canvas;
      const side = Math.min(clientWidth, clientHeight);
      const [w, h] = view.zoom === 1 ? [side, side] : [clientWidth, clientHeight];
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
      const paths = reachable(scene);
      if (!paths.length) return;
      const current = paths.findIndex(
        ({ endpoint }) =>
          endpoint?.[0] === scene.selected?.[0] && endpoint?.[1] === scene.selected?.[1],
      );
      select(at(paths, (current + 1) % paths.length).endpoint);
      move.stop();
      view.center(Math.max(view.zoom, 6));
      draw();
    },
    // Like a click there, wherever it is.
    choose(place: Offset) {
      const { x, y } = view.spot(place);
      if (Math.abs(x) > canvas.clientWidth / 2 || Math.abs(y) > canvas.clientHeight / 2) magnify(0);
      select(place);
      draw();
    },
    clear() {
      scene.selected = undefined;
      draw();
    },
    hold: (change: () => Animation | undefined) => move.hold(change, () => scene.selected),
    magnify,
    // Buttons glide there.
    glide(factor: number) {
      const zoom = move.next(factor);
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return magnify(zoom / view.zoom);
      save(zoom);
      move.glide(zoom);
    },
    // Returns how many sporadic E paths there are.
    paint(frame: Frame, support: boolean, night: boolean, rings: boolean, unknown: number) {
      Object.assign(scene, { rings, unknown });
      scene.markers = scene.home ? clouds(scene.home, frame) : [];
      colours.paint(frame, support, night);
      draw();
      return reachable(scene).length;
    },
    // Without marks before and after, the picture stays. Tuning passes through here on every step.
    beacons(next: Beacon[]) {
      if (!next.length && !scene.beacons.length) return;
      scene.beacons = next;
      draw();
    },
    heard(links: Link[]) {
      if (!links.length && !scene.heard.length) return;
      scene.heard = links;
      draw();
    },
    async center(home: Point, destination?: Offset) {
      Object.assign(scene, { home, markers: [], heard: [], selected: destination });
      colours.clear();
      move.stop();
      // Keep the zoom, unless that could hide the destination of a link. The first job asks for the
      // visible part before anything is drawn.
      view.center(destination ? 1 : view.zoom);
      scene.paths = await coastline(home);
      draw();
      on.refine();
    },
  };
}
