import shader from "../../pkg/propagation.glsl?raw";
import { Engine } from "../../pkg/propotrack.js";
import { detailSize } from "../shared/viewport.ts";
import { columns } from "./chance.ts";
import { parameters, type RasterInput } from "./raster.ts";

// No vertex buffers. The fragment at (0,0) is also the first pixel read back.
const triangle = `#version 300 es
void main(){
  vec2 corner=vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position=vec4(corner*2.0-1.0,0.0,1.0);
}`;

export class GlRaster {
  readonly name = "WebGL 2";
  private previous?: Engine;
  private readonly gl: WebGL2RenderingContext;
  // Taken away by the browser, not closed after an error.
  lost = false;

  static create() {
    if (typeof OffscreenCanvas === "undefined") return;
    const gl = new OffscreenCanvas(1, 1).getContext("webgl2", {
      failIfMajorPerformanceCaveat: true,
      antialias: false,
    });
    if (!gl) return;
    try {
      const debug = gl.getExtension("WEBGL_debug_renderer_info");
      if (
        debug &&
        /swiftshader|llvmpipe|software/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))
      )
        throw Error("Software WebGL");
      return new GlRaster(gl);
    } catch (error) {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      throw error;
    }
  }

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const program = gl.createProgram();
    for (const [kind, source] of [
      [gl.VERTEX_SHADER, triangle],
      [gl.FRAGMENT_SHADER, shader],
    ] as const) {
      const stage = gl.createShader(kind);
      if (!stage) throw Error("Shader unavailable");
      gl.shaderSource(stage, source);
      gl.compileShader(stage);
      if (!gl.getShaderParameter(stage, gl.COMPILE_STATUS))
        throw Error(gl.getShaderInfoLog(stage) ?? "Shader failed");
      gl.attachShader(program, stage);
      gl.deleteShader(stage);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error(gl.getProgramInfoLog(program) ?? "Link failed");
    gl.useProgram(program);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, gl.createBuffer());
    gl.bufferData(gl.UNIFORM_BUFFER, 80, gl.DYNAMIC_DRAW);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    const output = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, output);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8UI, detailSize * 2, detailSize * 2);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, output);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error("Integer framebuffer unavailable");
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (const i of [1, 2, 3, 4, 5, 7]) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.uniform1i(gl.getUniformLocation(program, `grid${i}`), i);
    }
    this.upload(2, 91, gl.R32F, gl.RED, Engine.modip_grid());
    this.upload(7, columns, gl.R32F, gl.RED, new Float32Array(9 * columns));
  }

  private upload(
    i: number,
    width: number,
    internal: number,
    format: number,
    data: Float32Array | Uint8Array,
  ) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + i);
    const height = data.length / width / (format === gl.RG ? 2 : 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      internal,
      width,
      height,
      0,
      format,
      data instanceof Uint8Array ? gl.UNSIGNED_BYTE : gl.FLOAT,
      data,
    );
  }

  async render(input: RasterInput) {
    const { engine, oval, drap, width, height } = input;
    const gl = this.gl;
    if (engine !== this.previous) {
      this.upload(1, 73, gl.RG32F, gl.RG, engine.layers());
      this.upload(3, 24, gl.RG32F, gl.RG, engine.factors());
      this.upload(4, 90, gl.R32F, gl.RED, drap?.length ? drap : new Float32Array(8100));
      this.upload(5, 181, gl.R8UI, gl.RED_INTEGER, oval.length ? oval : new Uint8Array(360 * 181));
      this.previous = engine;
    }
    if (input.shade) this.upload(7, columns, gl.R32F, gl.RED, input.shade.table);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, parameters(input));
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, pixels);
    // A loss during the read leaves the pixels empty and only shows after this task.
    await new Promise((resolve) => setTimeout(resolve));
    this.lost = gl.isContextLost();
    if (this.lost || gl.getError() !== gl.NO_ERROR) throw Error("WebGL readback failed");
    return pixels;
  }
  close() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
