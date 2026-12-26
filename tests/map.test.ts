import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { outlines } from "../web/geo.ts";
import { tint } from "../web/raster.ts";
import { turns } from "../web/turns.ts";

test("coastlines keep their shape with far fewer points", () => {
  let points = 0;
  const lines: number[][][] = [];
  Object.assign(globalThis, {
    Path2D: class {
      moveTo(x: number, y: number) {
        points++;
        lines.push([[x, y]]);
      }
      lineTo(x: number, y: number) {
        points++;
        lines.at(-1)?.push([x, y]);
      }
    },
  });
  const file = readFileSync("public/map_outlines.bin");
  const data = file.buffer.slice(file.byteOffset, file.byteOffset + file.length) as ArrayBuffer;
  const home = { lat: 56.95, lon: 24.1 };
  outlines(data, home, 0);
  const full = lines.splice(0);
  const before = points;
  points = 0;
  outlines(data, home);
  assert.ok(points < before * 0.6, `${points} of ${before}`);
  // Lines still start and end in the same places, so borders meet and rings close.
  assert.equal(lines.length, full.length);
  lines.forEach((line, i) => {
    assert.deepEqual([line[0], line.at(-1)], [full[i][0], full[i].at(-1)]);
  });
});

test("a render waits for the one before and skips superseded ones", async () => {
  const turn = turns();
  const order: string[] = [];
  let finish = () => {};
  const live = new AbortController().signal;
  const stale = new AbortController();
  const first = turn(live, async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    order.push("first");
    throw Error("lost");
  });
  const second = turn(stale.signal, async () => order.push("second"));
  const third = turn(live, async () => order.push("third"));
  stale.abort();
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(order, []);
  finish();
  await assert.rejects(first, /lost/);
  await assert.rejects(second, { name: "AbortError" });
  await third;
  assert.deepEqual(order, ["first", "third"]);
});
test("night darkens the background and not the data", () => {
  const shift = (support: number) => {
    const sum = (night: number) => tint(support, night, 0).reduce((a, b) => a + b);
    return 1 - sum(1) / sum(0);
  };
  assert.ok(Math.abs(shift(0) - 0.4) < 0.01);
  assert.ok(shift(1) < 0.05, String(shift(1)));
  // Aurora stays on top of both.
  assert.deepEqual(tint(1, 1, 1), [208, 99, 243]);
});
