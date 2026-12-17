// The models xLights draws as a picture or as text rather than as lights
// (src/core/show.ts ShowSurface): Image models as a textured square, or a red
// box with a cross when the picture is missing, and Label models as one
// textured quad per character from a bitmap font.
//
// Sources:
// - src-core/models/ImageModel.cpp:256 ImageModel::DisplayModelOnWindow and
//   src-core/models/LabelModel.cpp:125 LabelModel::DisplayModelOnWindow.
// - src-core/graphics/metal/xlMetalGraphicsContext.mm:1726 and :1759, the two
//   drawTexture calls they make, with xLights-macOS
//   src-apple-core/Shaders/MetalShaders.metal:89 textureFragmentShader and
//   :111 textureColorFragmentShader: linear filtering, no mipmaps, edges
//   clamped, a fragment of alpha 0 discarded.
//
// The renderer (src/web/renderer.ts) says where each item goes among the
// lights; this file only draws one item.

import type { Mat4 } from '../../core/math.ts';
import { mat4Multiply } from '../../core/math.ts';
import { imageBrightness, imageChannelValue } from '../../core/image-model.ts';
import { GLSL_SRGB, program } from './gl.ts';
import type { Program } from './gl.ts';

export interface SurfaceImage {
  // The picture after ImageModel's processing (src/core/image-model.ts
  // imageTextures), or null when it is missing or does not load: then the
  // red box and cross.
  pixels: { width: number; height: number; base: Uint8Array; overlay: Uint8Array | null } | null;
  offBrightness: number;
  alpha: number; // 0..255, from the model's transparency (imageAlpha)
}

export interface SurfaceLabel {
  quads: Float32Array; // x, y, u, v per vertex in model-local units (src/core/label-text.ts labelQuads)
  colour: [number, number, number, number]; // bytes
  atlas: { width: number; height: number; alpha: Uint8Array };
}

export interface SurfaceItem {
  // Whether xLights adds the draw to its transparent program rather than
  // its solid one: a Label's text always, an Image's red cross when the
  // model has transparency, an Image's picture never.
  transparent: boolean;
  // The model's index in the batch's models (PixelBatch.modelStart,
  // Show.models): the renderer draws the item at that model's place in the
  // frame's model order (render/model-order.ts).
  model: number;
  node: number; // index into the node colour buffer
  matrix: Mat4; // model-local to world
  boxMin: [number, number, number];
  boxMax: [number, number, number];
  image?: SurfaceImage;
  label?: SurfaceLabel;
}

// port of src-apple-core/Shaders/MetalShaders.metal:82 textureVertexShader
const SURFACE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;
uniform mat4 u_mvp;
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = u_mvp * vec4(a_pos, 0.0, 1.0);
}`;

// port of src-apple-core/Shaders/MetalShaders.metal:89 textureFragmentShader
// (mode 0), :111 textureColorFragmentShader (mode 1; mode 2 is the same with a
// one-channel atlas, whose red is the alpha) and :63 colorFragmentShader
// (mode 3, the red cross). u_linear: the cinematic look's linear target.
const SURFACE_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform int u_mode;
uniform vec4 u_color;
uniform bool u_linear;
out vec4 o_color;
${GLSL_SRGB}
void main() {
  vec4 o;
  if (u_mode == 0) {
    o = texture(u_tex, v_uv) * u_color;
  } else if (u_mode == 1) {
    o = vec4(u_color.rgb, texture(u_tex, v_uv).a * u_color.a);
  } else if (u_mode == 2) {
    o = vec4(u_color.rgb, texture(u_tex, v_uv).r * u_color.a);
  } else {
    o = u_color;
  }
  if (u_mode != 3 && o.a == 0.0) discard;
  if (u_linear) o.rgb = srgbToLinear(o.rgb);
  o_color = o;
}`;

// port of src-core/models/ImageModel.cpp:328: the square, two triangles, v = 0
// at the top of the picture.
export const IMAGE_QUAD = new Float32Array([
  -0.5, -0.5, 0, 1,
  0.5, -0.5, 1, 1,
  -0.5, 0.5, 0, 0,
  -0.5, 0.5, 0, 0,
  0.5, -0.5, 1, 1,
  0.5, 0.5, 1, 0,
]);

// port of src-core/models/ImageModel.cpp:362: the box and its two diagonals,
// as lines (x, y, u, v per vertex; u and v unused).
export const MISSING_LINES = new Float32Array([
  -0.5, -0.5, 0, 0, 0.5, -0.5, 0, 0,
  0.5, -0.5, 0, 0, 0.5, 0.5, 0, 0,
  0.5, 0.5, 0, 0, -0.5, 0.5, 0, 0,
  -0.5, 0.5, 0, 0, -0.5, -0.5, 0, 0,
  -0.5, -0.5, 0, 0, 0.5, 0.5, 0, 0,
  0.5, -0.5, 0, 0, -0.5, 0.5, 0, 0,
]);

interface ItemGpu {
  item: SurfaceItem;
  vao: WebGLVertexArrayObject | null;
  buf: WebGLBuffer | null;
  count: number;
  tex: WebGLTexture | null; // the picture, or the font atlas
  overlay: WebGLTexture | null;
}

function texture(gl: WebGL2RenderingContext, internal: number, format: number, w: number, h: number, data: Uint8Array): WebGLTexture {
  const t = gl.createTexture();
  if (!t) throw new Error('createTexture failed');
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.UNSIGNED_BYTE, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

export class SurfacePass {
  private readonly prog: Program;
  private items: ItemGpu[] = [];
  private readonly mvp = new Float32Array(16);

  constructor(gl: WebGL2RenderingContext) {
    this.prog = program(gl, SURFACE_VS, SURFACE_FS, ['u_mvp', 'u_tex', 'u_mode', 'u_color', 'u_linear']);
  }

  // Uploads the items (after a context loss too, from the same CPU copies).
  set(gl: WebGL2RenderingContext, items: readonly SurfaceItem[]): void {
    this.release(gl);
    for (const item of items) {
      let verts: Float32Array;
      let tex: WebGLTexture | null = null;
      let overlay: WebGLTexture | null = null;
      if (item.label) {
        verts = item.label.quads;
        const a = item.label.atlas;
        tex = texture(gl, gl.R8, gl.RED, a.width, a.height, a.alpha);
      } else if (item.image?.pixels) {
        verts = IMAGE_QUAD;
        const p = item.image.pixels;
        tex = texture(gl, gl.RGBA8, gl.RGBA, p.width, p.height, p.base);
        if (p.overlay) overlay = texture(gl, gl.RGBA8, gl.RGBA, p.width, p.height, p.overlay);
      } else {
        verts = MISSING_LINES;
      }
      let vao: WebGLVertexArrayObject | null = null;
      let buf: WebGLBuffer | null = null;
      if (verts.length > 0) {
        vao = gl.createVertexArray();
        buf = gl.createBuffer();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
        gl.bindVertexArray(null);
      }
      this.items.push({ item, vao, buf, count: verts.length / 4, tex, overlay });
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  // Draws item i with the frame's view and projection; colours is the node
  // colour buffer (RGBA per node). The caller has set the depth and blend
  // state of the pass (LEQUAL with writes, alpha blending).
  draw(gl: WebGL2RenderingContext, i: number, view: Float64Array, proj: Float64Array, colours: Uint8Array, linear: boolean): void {
    const g = this.items[i];
    if (!g || !g.vao || g.count === 0) return;
    const it = g.item;
    const u = this.prog.u;
    gl.useProgram(this.prog.prog);
    this.mvp.set(mat4Multiply(mat4Multiply(proj, view), it.matrix));
    gl.uniformMatrix4fv(u.u_mvp, false, this.mvp);
    gl.uniform1i(u.u_linear, linear ? 1 : 0);
    gl.uniform1i(u.u_tex, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(g.vao);
    const n = it.node * 4;
    const r = colours[n] ?? 0;
    const gr = colours[n + 1] ?? 0;
    const b = colours[n + 2] ?? 0;
    if (it.label) {
      const c = it.label.colour;
      gl.bindTexture(gl.TEXTURE_2D, g.tex);
      gl.uniform1i(u.u_mode, 2);
      gl.uniform4f(u.u_color, c[0] / 255, c[1] / 255, c[2] / 255, c[3] / 255);
      gl.drawArrays(gl.TRIANGLES, 0, g.count);
    } else if (it.image && g.tex) {
      // xlMetalGraphicsContext.mm:1726: colour (b, b, b, a) with b = brightness / 100.
      const bright = imageBrightness(it.image.offBrightness, imageChannelValue(r, gr, b)) / 100;
      gl.bindTexture(gl.TEXTURE_2D, g.tex);
      gl.uniform1i(u.u_mode, 0);
      gl.uniform4f(u.u_color, bright, bright, bright, it.image.alpha / 255);
      gl.drawArrays(gl.TRIANGLES, 0, g.count);
      if (g.overlay) {
        // ImageModel.cpp:352: the overlay in the node's colour, opaque (xlColor's alpha 255).
        gl.bindTexture(gl.TEXTURE_2D, g.overlay);
        gl.uniform1i(u.u_mode, 1);
        gl.uniform4f(u.u_color, r / 255, gr / 255, b / 255, 1);
        gl.drawArrays(gl.TRIANGLES, 0, g.count);
      }
    } else {
      gl.uniform1i(u.u_mode, 3);
      gl.uniform4f(u.u_color, 1, 0, 0, 1); // xlRED
      gl.drawArrays(gl.LINES, 0, g.count);
    }
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  get count(): number {
    return this.items.length;
  }

  private release(gl: WebGL2RenderingContext): void {
    for (const g of this.items) {
      if (g.vao) gl.deleteVertexArray(g.vao);
      if (g.buf) gl.deleteBuffer(g.buf);
      if (g.tex) gl.deleteTexture(g.tex);
      if (g.overlay) gl.deleteTexture(g.overlay);
    }
    this.items = [];
  }

  dispose(gl: WebGL2RenderingContext): void {
    this.release(gl);
    gl.deleteProgram(this.prog.prog);
  }
}

// The pixels of a decoded picture, straight alpha, row 0 at the top, as
// xlImage loads a file: uploaded as it is and read back, which keeps every
// byte (a 2D canvas would premultiply them). null when the GPU cannot hold it.
export function readImagePixels(gl: WebGL2RenderingContext, image: ImageBitmap): { width: number; height: number; rgba: Uint8Array } | null {
  const w = image.width;
  const h = image.height;
  if (w <= 0 || h <= 0 || w > (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || h > (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number)) return null;
  const tex = gl.createTexture();
  const fb = gl.createFramebuffer();
  if (!tex || !fb) return null;
  try {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    const rgba = new Uint8Array(w * h * 4);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    return { width: w, height: h, rgba };
  } finally {
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(tex);
  }
}
