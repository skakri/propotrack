import init, { Engine } from "../../pkg/propotrack.js";
import { dimensions } from "../shared/viewport.ts";
import { weather } from "../weather/weather.ts";
import { chanceTable, colour } from "./chance.ts";
import { type Accelerator, initializeGpu } from "./gpu.ts";
import type { Frame, Job } from "./messages.ts";
import { model } from "./model.ts";
import type { RasterInput } from "./raster.ts";
import { turns } from "./turns.ts";

let loading: ReturnType<typeof init> | undefined;
// After a failed download the next map tries again.
function load() {
  loading ??= init().then(
    (model) => {
      launch();
      return model;
    },
    (error) => {
      loading = undefined;
      throw error;
    },
  );
  return loading;
}
let gpu: Accelerator | undefined;
let currentJob: Job | undefined;
function report(reason: string) {
  postMessage({ acceleration: reason });
}
// Whether the graphics chip has finished a map, with its zoomed part, since it was started.
let proven = false;
function launch() {
  proven = false;
  initializeGpu()
    .then(({ gpu: renderer, reason }) => {
      gpu = renderer;
      report(reason);
      // Wasm may have finished frames in the meantime.
      if (renderer && currentJob) {
        rasters.clear();
        start(currentJob);
      }
    })
    .catch((error) => {
      console.warn("Using Wasm for map rendering", error);
      report("GPU startup failed");
    });
}
// Starts early. The first job reports a failure.
load().catch(() => {});
let abort = new AbortController();
let previous: string | undefined;
let withEs = false;
// Finished drawings for the current time, place and weather: path support and the chance of being
// heard, each for the whole map and the zoomed part.
type Raster = {
  pixels: Uint8Array;
  size: number;
  backend: Frame["backend"];
  // Only without a graphics chip, for colour().
  paths: Float32Array | undefined;
};
const rasters = new Map<string, Raster>();
// The last one. Making it takes about 5 ms, and panning or moving through time does not change it.
let table: { key: string; value: ReturnType<typeof chanceTable> } | undefined;
let engine: Engine;
let conditions: Awaited<ReturnType<typeof weather>>;
// The newest weather request. Jobs for the same time and place share it.
let incoming:
  | { key: string; abort: AbortController; result: ReturnType<typeof weather> }
  | undefined;

const turn = turns();
async function drawGpu(renderer: Accelerator, input: RasterInput) {
  // It may have failed while this frame waited.
  if (gpu !== renderer) return;
  let timer = 0;
  try {
    const deadline = new Promise<never>((_, reject) => {
      // Phones freeze hidden pages. Many short steps count only the time the page was running.
      let steps = 0;
      timer = setInterval(() => {
        if (++steps === 10) reject(Error("GPU readback timeout"));
      }, 250);
    });
    return await Promise.race([renderer.render(input), deadline]);
  } catch (error) {
    console.warn("GPU render failed, switching to Wasm", error);
    report(`${renderer.name} failed during rendering. Using Wasm until reload.`);
    renderer.close();
    gpu = undefined;
    // Its drawings have no paths to colour the chance of being heard from.
    rasters.clear();
    // Phones may take the graphics chip away from a hidden page. Start it again, unless it was
    // lost before it finished a map.
    if (renderer.lost && proven) launch();
  } finally {
    clearInterval(timer);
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
  const paths = new Float32Array(width * height * 5);
  for (let row = 0; row < height; row += 16) {
    const end = Math.min(row + 16, height);
    const part = paths.subarray(row * width * 5, end * width * 5);
    pixels.set(engine.rows(mhz, width, row, end, oval, window, part), row * width * 4);
    await pause(signal);
  }
  return { pixels, paths };
}

async function render(job: Job, signal: AbortSignal) {
  const { time, lat, lon, mhz, pick, id } = job;
  const key = [lat, lon, time, job.aurora, job.reconnects].join("/");
  // Switching Sporadic E on asks again for reports that are missing.
  if (job.es && !withEs && !conditions?.es && time <= Date.now()) previous = undefined;
  withEs = job.es;
  if (previous !== key) {
    if (incoming?.key !== key) {
      incoming?.abort.abort();
      const abort = new AbortController();
      incoming = { key, abort, result: weather(time, job.aurora, abort.signal) };
    }
    const [result] = await Promise.all([incoming.result, load()]);
    signal.throwIfAborted();
    incoming = undefined;
    conditions = result;
    engine?.free();
    engine = model({ lat, lon }, time, {
      flux: result.flux,
      kp: result.kp?.kp,
      drap: result.drap?.grid,
      ion: result.ion,
    });
    rasters.clear();
    previous = key;
  } else {
    // A request for a time left before its weather arrived would be old by the next visit.
    incoming?.abort.abort();
    incoming = undefined;
  }

  const { flux, effective, collected, kp, drap, forecast, ion } = conditions;
  const es = job.es ? conditions.es : undefined;
  const esMuf =
    pick && es
      ? engine.es_muf(
          pick[0],
          pick[1],
          new Float64Array(es.cells.flatMap(({ lat, lon, muf }) => [lat, lon, muf])),
        )
      : undefined;
  const oval = forecast?.grid ?? new Uint8Array();
  // A graphics chip works out the chance together with the map. Otherwise it is added afterwards.
  const wanted = JSON.stringify([job.shade, mhz]);
  if (table?.key !== wanted)
    table = { key: wanted, value: job.shade && chanceTable(job.shade, mhz) };
  const heard = table.value;
  const shade = gpu && heard;
  const rasterKey = (view?: Job["view"]) => JSON.stringify([mhz, shade && job.shade, view]);
  const stages: (number | NonNullable<Job["view"]>)[] =
    gpu || rasters.has(rasterKey()) ? [320] : [80, 320];
  if (job.view) stages.push(job.view);
  for (const stage of stages) {
    const view = typeof stage === "number" ? undefined : stage;
    const [width, height] =
      typeof stage === "number" ? ([stage, stage] as const) : dimensions(stage);
    let size = width;
    let backend: Frame["backend"] = "Wasm";
    let pixels: Uint8Array | undefined;
    let paths: Float32Array | undefined;
    const drawn = stage === 80 ? undefined : rasters.get(rasterKey(view));
    if (drawn) {
      // Used again, so it is the newest.
      rasters.delete(rasterKey(view));
      rasters.set(rasterKey(view), drawn);
      ({ size, backend, paths } = drawn);
      pixels = drawn.pixels.slice();
    } else {
      const input = { engine, mhz, drap: drap?.grid, oval, width, height, view, shade };
      if (gpu && stage !== 80) {
        const renderer = gpu;
        pixels = await turn(signal, () =>
          drawGpu(renderer, { ...input, width: width * 2, height: height * 2 }),
        );
        signal.throwIfAborted();
        if (pixels) backend = renderer.name;
      }
      if (pixels) {
        size = width * 2;
      } else {
        ({ pixels, paths } = await drawWasm(input, signal));
      }
      if (stage !== 80) {
        rasters.set(rasterKey(view), { pixels: pixels.slice(), size, backend, paths });
        // The one unused for longest goes first.
        if (rasters.size > 4) rasters.delete(rasters.keys().next().value ?? "");
      }
    }
    if (heard && paths) colour(pixels, paths, heard, mhz, size, view);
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
      info: pick ? engine.inspect(pick[0], pick[1], mhz) : undefined,
    };
    postMessage(frame, { transfer: [pixels.buffer] });
  }
  if (gpu) proven = true;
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
    if (!signal.aborted) reportError(error);
  });
}
