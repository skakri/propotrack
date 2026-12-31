import { Engine } from "../../pkg/propotrack.js";
import { at } from "../shared/at.ts";
import { rim } from "../shared/geo.ts";
import { detailSize } from "../shared/viewport.ts";
import { chance, chanceTable, columns, scale, toPath } from "./chance.ts";
import compute from "./compute.wgsl?raw";
import shader from "./propagation.wgsl?raw";
import { parameters, type RasterInput } from "./raster.ts";
import { GlRaster } from "./webgl.ts";
export type Accelerator = GpuRaster | GlRaster;

export class GpuRaster {
  readonly name = "WebGPU";
  private readonly pipeline: GPUComputePipeline;
  private readonly device: GPUDevice;
  private readonly buffers: Record<
    "uniforms" | "layers" | "modip" | "factors" | "drap" | "oval",
    GPUBuffer
  >;
  private readonly group: GPUBindGroup;
  private previous?: Engine;
  private failed = false;
  // Taken away by the browser, not closed after an error.
  lost = false;

  static async create(adapter: GPUAdapter) {
    const device = await adapter.requestDevice();
    try {
      const module = device.createShaderModule({ code: shader + compute });
      const pipeline = await device.createComputePipelineAsync({
        layout: "auto",
        compute: { module, entryPoint: "main" },
      });
      return new GpuRaster(device, pipeline);
    } catch (error) {
      device.destroy();
      throw error;
    }
  }

  private constructor(device: GPUDevice, pipeline: GPUComputePipeline) {
    this.device = device;
    this.pipeline = pipeline;
    device.lost.then(() => {
      this.lost = !this.failed;
      this.failed = true;
    });
    device.addEventListener("uncapturederror", () => this.close());
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    const create = (size: number, usage = storage) => device.createBuffer({ size, usage });
    // Binding order follows propagation.wgsl. All grids are f32 except OVATION (u32).
    this.buffers = {
      uniforms: create(80, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
      layers: create(37 * 73 * 8),
      modip: create(91 * 91 * 4),
      factors: create(2 * 19 * 24 * 8),
      drap: create(90 * 90 * 4),
      oval: create(360 * 181 * 4),
    };
    device.queue.writeBuffer(this.buffers.modip, 0, Engine.modip_grid().slice());
    this.output = create(
      (2 * detailSize) ** 2 * 4,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    );
    this.readback = create(this.output.size, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    this.chances = create(9 * columns * 4);
    this.group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [...Object.values(this.buffers), this.output, this.chances].map(
        (buffer, binding) => ({
          binding,
          resource: { buffer },
        }),
      ),
    });
  }

  private readonly chances: GPUBuffer;
  private readonly output: GPUBuffer;
  private readonly readback: GPUBuffer;
  close() {
    if (!this.failed) this.device.destroy();
    this.failed = true;
  }

  // Callers take turns, because there is only one readback buffer.
  async render(input: RasterInput) {
    const { engine, drap, oval, width, height } = input;
    if (this.failed) throw Error("GPU unavailable");
    const { device, buffers } = this;
    const bytes = width * height * 4;
    if (bytes > this.output.size) throw Error("Raster exceeds buffer capacity");
    device.queue.writeBuffer(buffers.uniforms, 0, parameters(input));
    if (this.previous !== engine) {
      device.queue.writeBuffer(buffers.layers, 0, engine.layers().slice());
      device.queue.writeBuffer(buffers.factors, 0, engine.factors().slice());
      device.queue.writeBuffer(
        buffers.drap,
        0,
        drap?.length ? new Float32Array(drap) : new Float32Array(8100),
      );
      device.queue.writeBuffer(
        buffers.oval,
        0,
        oval.length ? new Uint32Array(oval) : new Uint32Array(360 * 181),
      );
      this.previous = engine;
    }
    if (input.shade) device.queue.writeBuffer(this.chances, 0, input.shade.table.slice());
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
    encoder.copyBufferToBuffer(this.output, 0, this.readback, 0, bytes);
    device.queue.submit([encoder.finish()]);
    await this.readback.mapAsync(GPUMapMode.READ, 0, bytes);
    try {
      if (this.failed) throw Error("GPU lost");
      return new Uint8Array(this.readback.getMappedRange(0, bytes).slice(0));
    } finally {
      this.readback.unmap();
    }
  }
}

// WebGPU compiles its pipeline while Wasm draws the preview. Compiling for WebGL can hold up the
// first map by about 100 ms.
export async function initializeGpu() {
  let reason = "Browser did not offer a hardware WebGPU adapter";
  try {
    const gpu = await webGpu();
    if (gpu) return { gpu, reason: "" };
  } catch (error) {
    console.warn("WebGPU initialization failed", error);
    reason = "WebGPU initialization failed";
  }
  try {
    const gl = GlRaster.create();
    if (gl) return { gpu: await verify(gl), reason };
    return { gpu: undefined, reason: `${reason}. Hardware WebGL 2 unavailable` };
  } catch (error) {
    console.warn("WebGL initialization failed", error);
    return { gpu: undefined, reason: `${reason}. WebGL 2 initialization failed` };
  }
}

async function webGpu() {
  const adapter = await navigator.gpu?.requestAdapter();
  if (
    !adapter ||
    adapter.info?.isFallbackAdapter ||
    /swiftshader|llvmpipe/i.test(adapter.info?.architecture ?? "")
  )
    return;
  return verify(await GpuRaster.create(adapter));
}

async function verify(gpu: Accelerator) {
  const engine = new Engine(56.95, 24.1, 12, Date.UTC(2026, 11, 20, 8), 120, 6, new Float32Array());
  try {
    // Check nontrivial support and the globe mask before trusting a driver.
    const oval = new Uint8Array();
    const size = 32;
    const actual = await gpu.render({ engine, oval, mhz: 7.074, width: size, height: size });
    const expected = engine.rows(
      7.074,
      size,
      0,
      size,
      oval,
      new Float64Array(),
      new Float32Array(),
    );
    let error = 0;
    for (let i = 0; i < expected.length; i += 4) {
      if (at(actual, i + 3) !== at(expected, i + 3)) throw Error("GPU coverage mismatch");
      error += Math.abs(at(actual, i) - at(expected, i));
    }
    if (error > size * size * 0.5) throw Error("GPU model mismatch");
    // The chance of being heard along one line, on a day without flares.
    const mhz = 7.074;
    const station = { watts: 20 };
    const shade = chanceTable(station, mhz);
    const line = { left: 0.02, top: -0.3, width: 0.6, height: 0.01 };
    const drawn = await gpu.render({
      engine,
      oval,
      mhz,
      width: size,
      height: 1,
      view: line,
      shade,
    });
    error = 0;
    for (let i = 0; i < size; i++) {
      const x = (line.left + ((i + 0.5) * line.width) / size) * rim;
      const y = -(line.top + line.height / 2) * rim;
      const path = toPath(Math.hypot(x, y), engine.inspect(x, y, mhz));
      error += Math.abs(at(drawn, i * 4) - Math.sqrt(scale(chance(station, mhz, path) ?? 0)) * 255);
    }
    if (error > size * 2) throw Error("GPU chance mismatch");
    return gpu;
  } catch (error) {
    gpu.close();
    throw error;
  } finally {
    engine.free();
  }
}
