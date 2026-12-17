// The DMX models' shapes: the triangles, lines and pictures
// src/core/dmx/draw.ts draws for each frame, in place of their nodes.
//
// Faithful look: each call as xLights' Metal context draws it. Lines and
// triangles through colorFragmentShader (the vertex colour, blended); a
// picture through textureFragmentShader: linear filtering, no mipmaps, the
// sample times (brightness, brightness, brightness, alpha), thrown away where
// that comes out fully transparent. The solid program's calls draw after the
// solid lights and the transparent program's after the transparent lights.
// ModelPreview::Render queues the models farthest first by the projected
// centre's z (in steps of 0.01): the transparent calls keep that order here,
// among the DMX models. Both programs test depth LESS_EQUAL and write it
// (MetalDeviceManager.mm:38 depthStencilStateLE), so where a cone's far side
// is drawn after its near side, the faint near side hides it, as in xLights.
// port of src-core/graphics/metal/xlMetalGraphicsContext.mm:1669 drawTexture,
// xLights-macOS src-apple-core/Shaders/MetalShaders.metal:89 textureFragmentShader
// and src-ui-wx/layout/ModelPreview.cpp:1302 ModelPreview::Render (model sort at :1313)
//
// Cinematic look: the same shapes in the scene's HDR pass, their colours
// taken to linear light and unlit by the scene: they show at the brightness
// they have, and the bloom spreads what is bright. They light nothing.

import type { DmxCall, DmxGeometry, DmxModelDraw } from '../../core/dmx/draw.ts';
import { DMX_LINES, DMX_TEXTURE } from '../../core/dmx/draw.ts';
import { GLSL_SRGB, program } from './gl.ts';
import type { Program } from './gl.ts';
import type { MeshTexture } from './meshgpu.ts';

const COLOUR_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec4 a_col;
uniform mat4 u_view;
uniform mat4 u_proj;
out vec4 v_col;
void main() {
  v_col = a_col;
  gl_Position = u_proj * u_view * vec4(a_pos, 1.0);
}`;

const COLOUR_FS = `#version 300 es
precision highp float;
in vec4 v_col;
uniform bool u_linear;
out vec4 o_color;
${GLSL_SRGB}
void main() {
  o_color = u_linear ? vec4(srgbToLinear(v_col.rgb), v_col.a) : v_col;
}`;

const TEXTURE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 2) in vec2 a_uv;
uniform mat4 u_view;
uniform mat4 u_proj;
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = u_proj * u_view * vec4(a_pos, 1.0);
}`;

const TEXTURE_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec4 u_tint;   // brightness / 100 three times, alpha / 255
uniform bool u_linear;
out vec4 o_color;
${GLSL_SRGB}
void main() {
  vec4 c = texture(u_tex, v_uv) * u_tint;
  if (c.a == 0.0) discard;
  o_color = u_linear ? vec4(srgbToLinear(c.rgb), c.a) : c;
}`;

interface Queued {
  call: DmxCall;
  key: number; // the model's sort key, larger first
  order: number; // the model's place in the layout
}

export class DmxGpu {
  private colour: Program;
  private texture: Program;
  private vao: WebGLVertexArrayObject;
  private bufs: WebGLBuffer[];
  private textures = new Map<string, WebGLTexture>();
  private models: DmxModelDraw[] = [];
  private queue: Queued[] = [];
  private readonly f1 = new Float32Array(16);
  private readonly f2 = new Float32Array(16);
  private readonly pv = new Float64Array(16);

  constructor(gl: WebGL2RenderingContext) {
    this.colour = program(gl, COLOUR_VS, COLOUR_FS, ['u_view', 'u_proj', 'u_linear']);
    this.texture = program(gl, TEXTURE_VS, TEXTURE_FS, ['u_view', 'u_proj', 'u_tex', 'u_tint', 'u_linear']);
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('createVertexArray failed');
    this.vao = vao;
    this.bufs = [0, 1, 2].map(() => {
      const b = gl.createBuffer();
      if (!b) throw new Error('createBuffer failed');
      return b;
    });
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs[0]);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs[1]);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs[2]);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  // The pictures, by file as the layout names it. One that does not fit the
  // GPU is left out: its calls draw nothing.
  setImages(gl: WebGL2RenderingContext, images: ReadonlyMap<string, MeshTexture>): void {
    for (const t of this.textures.values()) gl.deleteTexture(t);
    this.textures.clear();
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    for (const [file, src] of images) {
      if (src.width < 1 || src.height < 1 || src.width > max || src.height > max) continue;
      const t = gl.createTexture();
      if (!t) continue;
      gl.bindTexture(gl.TEXTURE_2D, t);
      // The file's bytes as they are, top row first (uv 0 is the top).
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src as TexImageSource);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.textures.set(file, t);
    }
  }

  // One frame's shapes.
  upload(gl: WebGL2RenderingContext, g: DmxGeometry): void {
    this.models = g.models.slice();
    const n = g.count;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs[0]);
    gl.bufferData(gl.ARRAY_BUFFER, g.pos.subarray(0, n * 3), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs[1]);
    gl.bufferData(gl.ARRAY_BUFFER, g.col.subarray(0, n * 4), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs[2]);
    gl.bufferData(gl.ARRAY_BUFFER, g.uv.subarray(0, n * 2), gl.DYNAMIC_DRAW);
  }

  get empty(): boolean {
    return this.models.every((m) => m.solid.length === 0 && m.transparent.length === 0);
  }

  // Draws the solid or the transparent program's calls. The caller sets the
  // depth test, blending and the target.
  draw(gl: WebGL2RenderingContext, view: Float64Array, proj: Float64Array, transparent: boolean, linear: boolean): void {
    const q = this.queue;
    q.length = 0;
    const pv = this.pv;
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += proj[k * 4 + r] * view[c * 4 + k];
        pv[c * 4 + r] = s;
      }
    }
    this.models.forEach((m, order) => {
      const calls = transparent ? m.transparent : m.solid;
      if (calls.length === 0) return;
      const [x, y, z] = m.centre;
      const key = Math.round((pv[2] * x + pv[6] * y + pv[10] * z + pv[14]) * 100);
      for (const call of calls) q.push({ call, key, order });
    });
    if (q.length === 0) return;
    // Farthest first, then layout order; a model's calls keep theirs (a stable sort).
    q.sort((a, b) => b.key - a.key || a.order - b.order);

    this.f1.set(view);
    this.f2.set(proj);
    gl.bindVertexArray(this.vao);
    let current: Program | null = null;
    for (const { call } of q) {
      const p = call.kind === DMX_TEXTURE ? this.texture : this.colour;
      if (p !== current) {
        current = p;
        gl.useProgram(p.prog);
        gl.uniformMatrix4fv(p.u.u_view, false, this.f1);
        gl.uniformMatrix4fv(p.u.u_proj, false, this.f2);
        gl.uniform1i(p.u.u_linear, linear ? 1 : 0);
      }
      if (call.kind === DMX_TEXTURE) {
        const t = this.textures.get(call.image);
        if (t === undefined) continue;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.uniform1i(p.u.u_tex, 0);
        const b = call.bright / 100;
        gl.uniform4f(p.u.u_tint, b, b, b, call.alpha / 255);
        gl.drawArrays(gl.TRIANGLES, call.first, call.count);
      } else {
        gl.drawArrays(call.kind === DMX_LINES ? gl.LINES : gl.TRIANGLES, call.first, call.count);
      }
    }
    gl.bindVertexArray(null);
  }

  dispose(gl: WebGL2RenderingContext): void {
    for (const t of this.textures.values()) gl.deleteTexture(t);
    this.textures.clear();
    for (const b of this.bufs) gl.deleteBuffer(b);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.colour.prog);
    gl.deleteProgram(this.texture.prog);
  }
}
