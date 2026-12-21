import init, { Engine } from "../pkg/propotrack";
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
      lastRaster = "";
      start(currentJob);
    }
  })
  .catch((error) => {
    console.warn("Using Wasm for map rendering", error);
    report("GPU startup failed");
  });
let abort = new AbortController();
let previous: string;
let lastRaster: string;
let finalRaster: { pixels: Uint8Array; size: number; backend: Frame["backend"] };
let engine: Engine;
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

async function drawWasm(
  { engine, mhz, oval, width, height, view }: RasterInput,
  signal: AbortSignal,
) {
  const window = new Float64Array(
    view ? [view.left, view.top, view.width, view.height, height] : [],
  );
  const pixels = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row += 16) {
    signal.throwIfAborted();
    pixels.set(
      engine.rows(mhz, width, row, Math.min(row + 16, height), oval, window),
      row * width * 4,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return pixels;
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
    engine = model({ lat, lon }, time, {
      flux: result.flux,
      kp: result.kp?.kp,
      drap: result.drap?.grid,
      ion: result.ion,
    });
    previous = key;
  }

  const { flux, effective, kp, drap, forecast, es, ion } = conditions;
  const esMuf =
    pick && es
      ? engine.es_muf(
          pick[0],
          pick[1],
          new Float64Array(es.cells.flatMap(({ lat, lon, muf }) => [lat, lon, muf])),
        )
      : undefined;
  const oval = forecast?.grid ?? new Uint8Array();
  const rasterKey = [key, mhz].join("/");
  const stages: (number | NonNullable<Job["view"]>)[] =
    lastRaster === rasterKey || gpu ? [320] : [80, 320];
  if (job.view) stages.push(job.view);
  for (const stage of stages) {
    const view = typeof stage === "number" ? undefined : stage;
    const [width, height] = typeof stage === "number" ? [stage, stage] : dimensions(stage);
    let size = width;
    let backend: Frame["backend"] = "Wasm";
    let pixels: Uint8Array | undefined;
    if (!view && lastRaster === rasterKey) {
      pixels = finalRaster.pixels.slice();
      size = finalRaster.size;
      backend = finalRaster.backend;
    } else {
      const input = { engine, mhz, drap: drap?.grid, oval, width, height, view };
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
        pixels = await drawWasm(input, signal);
        signal.throwIfAborted();
      }
      if (stage === 320) {
        lastRaster = rasterKey;
        finalRaster = { pixels: pixels.slice(), size, backend };
      }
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
      f2: ion?.f2?.time,
      observed: ion?.regions?.length ? ion.time : undefined,
      kp: kp?.kp,
      source: kp?.observed,
      drap: drap?.valid,
      warning: drap?.warning,
      forecast: forecast?.valid,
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
