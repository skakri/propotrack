import init, { Engine } from "../pkg/propotrack";
import { chance, chanceTable, type Station, scale, toPath } from "./chance";
import { rim } from "./geo";
import { type Accelerator, initializeGpu } from "./gpu";
import { model } from "./model";
import type { RasterInput } from "./raster";
import { turns } from "./turns";
import type { Frame, Job } from "./types";
import { dimensions } from "./viewport";
import { weather } from "./weather";

const ready = init();
let gpu: Accelerator | undefined;
let currentJob: Job | undefined;
function report(reason: string) {
  postMessage({ acceleration: reason });
}
void ready
  .then(initializeGpu)
  .then(({ gpu: renderer, reason }) => {
    gpu = renderer;
    report(reason);
    // The initial Wasm frame may have finished before GPU compilation.
    if (renderer && currentJob) {
      rasters.clear();
      start(currentJob);
    }
  })
  .catch((error) => {
    console.warn("Using Wasm for map rendering", error);
    report("GPU startup failed");
  });
let abort = new AbortController();
let previous: string;
// Finished drawings for the current time, place and weather: path support and the chance of being
// heard, each for the whole map and the zoomed part.
type Raster = { pixels: Uint8Array; size: number; shaded: boolean; backend: Frame["backend"] };
const rasters = new Map<string, Raster>();
let engine: Engine;
// The same model without flares, for the chance of being heard. Kept until the weather changes.
let calmEngine: Engine | undefined;
let conditions: Awaited<ReturnType<typeof weather>>;

const turn = turns();
async function drawGpu(renderer: Accelerator, input: RasterInput) {
  // It may have failed while this frame waited.
  if (gpu !== renderer) return;
  let timer = 0;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("GPU readback timeout")), 2500);
    });
    return await Promise.race([renderer.render(input), deadline]);
  } catch (error) {
    console.warn("GPU render failed, switching to Wasm", error);
    report(`${renderer.name} failed during rendering. Using Wasm until reload.`);
    renderer.close();
    gpu = undefined;
  } finally {
    clearTimeout(timer);
  }
}

// Lets a newer request arrive. Browsers hold setTimeout back for 4 ms or more.
const channel = new MessageChannel();
channel.port1.start();
async function pause(signal: AbortSignal) {
  await new Promise((resolve) => {
    channel.port1.addEventListener("message", resolve, { once: true });
    channel.port2.postMessage(0);
  });
  signal.throwIfAborted();
}

async function drawWasm(
  { engine, mhz, oval, width, height, view }: RasterInput,
  signal: AbortSignal,
) {
  const window = new Float64Array(
    view ? [view.left, view.top, view.width, view.height, height] : [],
  );
  const pixels = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row += 16) {
    pixels.set(
      engine.rows(mhz, width, row, Math.min(row + 16, height), oval, window),
      row * width * 4,
    );
    await pause(signal);
  }
  return pixels;
}

// Replace the support channel by the chance of being heard. A coarse grid is enough, except where
// the number of hops changes: those edges are worked out for every pixel.
async function shadeChance(
  pixels: Uint8Array,
  width: number,
  view: Job["view"],
  { station, mhz, live, quiet }: { station: Station; mhz: number; live?: Engine; quiet: Engine },
  signal: AbortSignal,
) {
  const height = pixels.length / 4 / width;
  const { left, top, width: w, height: h } = view ?? { left: -1, top: -1, width: 2, height: 2 };
  function at(col: number, row: number) {
    const x = (left + (col * w) / width) * rim || 1,
      y = -(top + (row * h) / height) * rim;
    const distance = Math.hypot(x, y);
    if (distance > rim * 1.03) return [0, 0];
    // Stay within the range of the data and the edge of the map.
    const km = Math.min(rim * 0.999, Math.max(200.01, distance));
    const scaled = km / distance;
    const calm = quiet.inspect(x * scaled, y * scaled, mhz);
    const info = live?.inspect(x * scaled, y * scaled, mhz) ?? calm;
    return [chance(station, mhz, toPath(km, info, calm)) ?? 0, calm[5]];
  }
  const cell = Math.max(2, Math.max(width, height) / 160);
  const cols = Math.ceil(width / cell) + 2,
    rows = Math.ceil(height / cell) + 2;
  const grid = new Float32Array(cols * rows),
    hops = new Uint8Array(cols * rows);
  for (let j = 0; j < rows; j++) {
    if (j % 8 === 0) await pause(signal);
    for (let i = 0; i < cols; i++)
      [grid[j * cols + i], hops[j * cols + i]] = at(i * cell, j * cell);
  }
  for (let row = 0; row < height; row++) {
    if (row % 32 === 0) await pause(signal);
    for (let col = 0; col < width; col++) {
      const u = (col + 0.5) / cell,
        v = (row + 0.5) / cell;
      const k = Math.floor(v) * cols + Math.floor(u);
      const corners = [k, k + 1, k + cols, k + cols + 1];
      const [a, b, c, d] = corners.map((k) => grid[k]);
      const edge = corners.some((q) => hops[q] !== hops[k]) && Math.max(a, b, c, d) > 0.03;
      const s = u % 1,
        t = v % 1;
      const p = edge
        ? at(col + 0.5, row + 0.5)[0]
        : (a + (b - a) * s) * (1 - t) + (c + (d - c) * s) * t;
      pixels[(row * width + col) * 4] = scale(p) * 255;
    }
  }
}

async function render(job: Job, signal: AbortSignal) {
  await ready;
  const { time, lat, lon, mhz, pick, id } = job;
  const key = [lat, lon, time, job.aurora, job.es].join("/");
  if (previous !== key) {
    const result = await weather(time, job.aurora, job.es, signal);
    signal.throwIfAborted();
    conditions = result;
    engine?.free();
    calmEngine?.free();
    calmEngine = undefined;
    engine = model({ lat, lon }, time, {
      flux: result.flux,
      kp: result.kp?.kp,
      drap: result.drap?.grid,
      ion: result.ion,
    });
    rasters.clear();
    previous = key;
  }

  const { flux, effective, collected, kp, drap, forecast, es, ion } = conditions;
  const esMuf =
    pick && es
      ? engine.es_muf(
          pick[0],
          pick[1],
          new Float64Array(es.cells.flatMap(({ lat, lon, muf }) => [lat, lon, muf])),
        )
      : undefined;
  // The chance of being heard treats flare absorption separately.
  function withoutFlares() {
    if (drap?.grid.some((f) => f > 0))
      calmEngine ??= model({ lat, lon }, time, { flux, kp: kp?.kp, ion });
    return calmEngine;
  }
  const calm = pick && withoutFlares()?.inspect(pick[0], pick[1], mhz);
  const oval = forecast?.grid ?? new Uint8Array();
  // A graphics chip works out the chance together with the map. Otherwise it is added afterwards.
  const shade = gpu && job.shade && chanceTable(job.shade, mhz);
  const rasterKey = (view?: Job["view"]) => JSON.stringify([mhz, shade && job.shade, view]);
  const stages: (number | NonNullable<Job["view"]>)[] =
    gpu || rasters.has(rasterKey()) ? [320] : [80, 320];
  if (job.view) stages.push(job.view);
  for (const stage of stages) {
    const view = typeof stage === "number" ? undefined : stage;
    const [width, height] = typeof stage === "number" ? [stage, stage] : dimensions(stage);
    let size = width;
    let backend: Frame["backend"] = "Wasm";
    let pixels: Uint8Array | undefined;
    let shaded = false;
    const drawn = stage === 80 ? undefined : rasters.get(rasterKey(view));
    if (drawn) {
      ({ size, backend, shaded } = drawn);
      pixels = drawn.pixels.slice();
    } else {
      const input = { engine, mhz, drap: drap?.grid, oval, width, height, view, shade };
      if (gpu && stage !== 80) {
        const renderer = gpu;
        pixels = await turn(signal, () =>
          drawGpu(renderer, { ...input, width: width * 2, height: height * 2 }),
        );
        signal.throwIfAborted();
        if (pixels) {
          backend = renderer.name;
          shaded = Boolean(shade);
        }
      }
      if (pixels) {
        size = width * 2;
      } else {
        pixels = await drawWasm(input, signal);
        signal.throwIfAborted();
      }
      if (stage !== 80) {
        rasters.set(rasterKey(view), { pixels: pixels.slice(), size, backend, shaded });
        // The oldest goes first.
        if (rasters.size > 4) rasters.delete(rasters.keys().next().value ?? "");
      }
    }
    if (job.shade && !shaded) {
      const quiet = withoutFlares();
      const engines = { quiet: quiet ?? engine, live: quiet && engine };
      await shadeChance(pixels, size, view, { station: job.shade, mhz, ...engines }, signal);
    }
    const frame: Frame = {
      id,
      pixels,
      es,
      esMuf,
      esMaxHop: Engine.es_max_hop(),
      mhz,
      backend,
      view,
      pending: stage !== stages.at(-1),
      size,
      flux,
      effective,
      collected,
      f2: ion?.f2?.time,
      observed: ion?.regions?.length ? ion.time : undefined,
      kp: kp?.kp,
      source: kp?.observed,
      drap: drap?.valid,
      absorption: drap?.status,
      forecast: forecast?.valid,
      calm,
      info: pick ? engine.inspect(pick[0], pick[1], mhz) : undefined,
    };
    postMessage(frame, { transfer: [pixels.buffer] });
  }
}
globalThis.onmessage = ({ data }: MessageEvent<Job>) => {
  currentJob = data;
  start(data);
};

function start(data: Job) {
  abort.abort();
  abort = new AbortController();
  const signal = abort.signal;
  render(data, signal).catch((error) => {
    if (!signal.aborted) throw error;
  });
}
