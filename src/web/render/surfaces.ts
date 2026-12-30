// The models xLights draws as a picture or as text rather than as lights
// (src/core/show.ts ShowSurface): Image models as a textured square, or a red
// box with a cross when the picture is missing, and Label models as one
// textured quad per character from a bitmap font.
//
// Sources:
// - src-core/models/ImageModel.cpp:256 ImageModel::DisplayModelOnWindow and
//   src-core/models/LabelModel.cpp:125 LabelModel::DisplayModelOnWindow.
// - src-core/graphics/metal/xlMetalGraphicsContext.mm:1726 and :1759, the two
//   drawTexture calls they make, through xLights' texture programs
//   (render/textured.ts, shared with the view objects' pictures): linear
//   filtering, no mipmaps, edges clamped, a fragment of alpha 0 discarded.
//
// The renderer (src/web/renderer.ts) says where each item goes among the
// lights; this file only draws one item.

import type { Mat4 } from '../../core/math.ts';
import { mat4Multiply } from '../../core/math.ts';
import { imageBrightness, imageChannelValue } from '../../core/image-model.ts';
import type { Program } from './gl.ts';
import { TEXTURED_A_POS, TEXTURED_A_UV, TEXTURED_ALL, TEXTURED_ATLAS, TEXTURED_COLOUR, TEXTURED_PICTURE, TEXTURED_TINT, texturedProgram } from './textured.ts';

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
  // frame's model order (src/core/draw-order.ts).
  model: number;
  node: number; // index into the node colour buffer
  matrix: Mat4; // model-local to world
  boxMin: [number, number, number];
  boxMax: [number, number, number];
  image?: SurfaceImage;
  label?: SurfaceLabel;
}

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
  // One texture per picture or atlas, whatever number of items draw it: items
  // with the same bytes (src/web/image-label.ts shares them) share it.
  private readonly textures = new Map<Uint8Array, WebGLTexture>();
  private readonly mvp = new Float32Array(16);

  constructor(gl: WebGL2RenderingContext) {
    this.prog = texturedProgram(gl);
  }

  // Uploads the items (after a context loss too, from the same CPU copies).
  set(gl: WebGL2RenderingContext, items: readonly SurfaceItem[]): void {
    this.release(gl);
    const shared = (internal: number, format: number, w: number, h: number, data: Uint8Array): WebGLTexture => {
      let t = this.textures.get(data);
      if (!t) this.textures.set(data, (t = texture(gl, internal, format, w, h, data)));
      return t;
    };
    for (const item of items) {
      let verts: Float32Array;
      let tex: WebGLTexture | null = null;
      let overlay: WebGLTexture | null = null;
      if (item.label) {
        verts = item.label.quads;
        const a = item.label.atlas;
        tex = shared(gl.R8, gl.RED, a.width, a.height, a.alpha);
      } else if (item.image?.pixels) {
        verts = IMAGE_QUAD;
        const p = item.image.pixels;
        tex = shared(gl.RGBA8, gl.RGBA, p.width, p.height, p.base);
        if (p.overlay) overlay = shared(gl.RGBA8, gl.RGBA, p.width, p.height, p.overlay);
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
        // x, y per vertex: the program reads z as 0.
        gl.enableVertexAttribArray(TEXTURED_A_POS);
        gl.vertexAttribPointer(TEXTURED_A_POS, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(TEXTURED_A_UV);
        gl.vertexAttribPointer(TEXTURED_A_UV, 2, gl.FLOAT, false, 16, 8);
        gl.bindVertexArray(null);
      }
      this.items.push({ item, vao, buf, count: verts.length / 4, tex, overlay });
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  // Draws item i with the frame's view and projection; colours is the node
  // colour buffer (RGBA per node). The caller has set the depth and blend
  // state of the pass (LEQUAL with writes, alpha blending). matrix, when
  // given, stands in for the item's own: where a model that follows a
  // moving part is drawn on this frame. part: which of its fragments
  // (render/textured.ts u_part).
  draw(gl: WebGL2RenderingContext, i: number, view: Float64Array, proj: Float64Array, colours: Uint8Array, linear: boolean, matrix?: Mat4, part = TEXTURED_ALL): void {
    const g = this.items[i];
    if (!g || !g.vao || g.count === 0) return;
    const it = g.item;
    const u = this.prog.u;
    gl.useProgram(this.prog.prog);
    this.mvp.set(mat4Multiply(mat4Multiply(proj, view), matrix ?? it.matrix));
    gl.uniformMatrix4fv(u.u_mvp, false, this.mvp);
    gl.uniform1i(u.u_linear, linear ? 1 : 0);
    gl.uniform1i(u.u_part, part);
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
      gl.uniform1i(u.u_mode, TEXTURED_ATLAS);
      gl.uniform4f(u.u_color, c[0] / 255, c[1] / 255, c[2] / 255, c[3] / 255);
      gl.drawArrays(gl.TRIANGLES, 0, g.count);
    } else if (it.image && g.tex) {
      // xlMetalGraphicsContext.mm:1726: colour (b, b, b, a) with b = brightness / 100.
      const bright = imageBrightness(it.image.offBrightness, imageChannelValue(r, gr, b)) / 100;
      gl.bindTexture(gl.TEXTURE_2D, g.tex);
      gl.uniform1i(u.u_mode, TEXTURED_PICTURE);
      gl.uniform4f(u.u_color, bright, bright, bright, it.image.alpha / 255);
      gl.drawArrays(gl.TRIANGLES, 0, g.count);
      if (g.overlay) {
        // ImageModel.cpp:352: the overlay in the node's colour, opaque (xlColor's alpha 255).
        gl.bindTexture(gl.TEXTURE_2D, g.overlay);
        gl.uniform1i(u.u_mode, TEXTURED_TINT);
        gl.uniform4f(u.u_color, r / 255, gr / 255, b / 255, 1);
        gl.drawArrays(gl.TRIANGLES, 0, g.count);
      }
    } else {
      gl.uniform1i(u.u_mode, TEXTURED_COLOUR);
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
    }
    for (const t of this.textures.values()) gl.deleteTexture(t);
    this.textures.clear();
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
