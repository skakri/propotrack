import assert from "node:assert/strict";
import test from "node:test";
import { createView } from "../web/map/view.ts";
import { rim } from "../web/shared/geo.ts";
import type { Offset } from "../web/shared/types.ts";

const phone = { width: 400, height: 500 };
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test("the whole map fits with room for the compass", () => {
  const view = createView(() => phone, 1);
  view.scale();
  assert.equal(view.radius, 164);
  assert.equal(view.visible(), undefined);
});

test("zooming keeps the place under the fingers", () => {
  const view = createView(() => phone, 1);
  view.scale();
  const finger = { x: 40, y: -30 };
  const before = view.at(finger);
  for (const zoom of [1.5, 3, 7]) {
    view.zoomTo(zoom, finger);
    view.scale();
    near(view.at(finger).x, before.x);
    near(view.at(finger).y, before.y);
  }
  view.zoomTo(1, finger);
  assert.deepEqual([view.dx, view.dy], [0, 0]);
});

test("a place and its spot on the canvas are the same point", () => {
  const view = createView(() => phone, 4);
  view.scale();
  view.moveTo(50, -80);
  const { x, y } = view.at(view.spot([1200, -3400]));
  near(x * rim, 1200);
  near(y * rim, -3400);
});

test("the map cannot be dragged off the canvas or zoomed beyond ten", () => {
  const view = createView(() => phone, 99);
  assert.equal(view.zoom, 10);
  view.scale();
  // The middle of the canvas stays on the globe, in every direction and after every other change.
  const onGlobe = () => assert.ok(Math.hypot(view.dx, view.dy) <= view.radius * 1.000001);
  for (const [x, y] of [
    [1e6, 0],
    [1e6, -1e6],
    [-1e4, 1e6],
  ]) {
    view.moveTo(x, y);
    onGlobe();
    near(Math.hypot(view.dx, view.dy), view.radius);
    near(Math.atan2(view.dy, view.dx), Math.atan2(y, x));
    view.zoomTo(3, { x: 150, y: 200 }, { x: -150, y: -200 });
    view.scale();
    onGlobe();
    phone.height = 300;
    view.scale();
    onGlobe();
    phone.height = 500;
    view.zoomTo(10);
    view.scale();
  }
  assert.equal(view.limit(0), 1);
});

test("a map that gets shorter keeps its scale and saves the zoom of the full height", () => {
  const size = { width: 800, height: 500 };
  const view = createView(() => size, 2);
  view.scale();
  const [before, radius] = [view.fit(), view.radius];
  size.height = 300;
  view.keep(before);
  view.scale();
  near(view.radius, radius);
  near(view.full(view.zoom), 2);
});

test("a map that gets shorter keeps the destination in sight", () => {
  const size = { width: 800, height: 500 };
  const view = createView(() => size, 4);
  view.scale();
  const destination: Offset = [0, (-200 / view.radius) * rim];
  near(view.spot(destination).y, 200);
  const before = view.fit();
  size.height = 300;
  view.keep(before, destination);
  near(view.spot(destination).y, 300 / 2 - 24);
});
