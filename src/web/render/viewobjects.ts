// The view objects besides meshes (Gridlines, Image, Terrain, Ruler;
// src/core/view-objects.ts) on the GPU, and the two passes the faithful look
// draws them with: coloured lines and textured triangles.
//
// Sources (xLights / xLights-macOS):
// - src-apple-core/Shaders/MetalShaders.metal:33 multiColorVertexShader and :63
//   colorFragmentShader (lines with a colour per vertex), :24
//   singleColorVertexShader (Terrain's grid, one colour), :82
//   textureVertexShader and :89 textureFragmentShader (the picture times
//   (b, b, b, a), discarded where its alpha is 0; linear filtering, no mipmaps,
//   Metal's default clamp-to-edge addressing);
// - src-core/graphics/metal/xlMetalGraphicsContext.mm:1540 drawLines and :1726
//   drawTexture (brightness / 100, alpha / 255), drawn in the frame's default
//   depth state (LESS_EQUAL with writes) with the preview's blending.
//
// The cinematic look draws the same objects through its mesh program
// (render/meshgpu.ts CinematicMeshProgram): a picture as a lit surface, which
// takes the show's light, the sun and the floods as the house does, and lines
// dimmed as a MeshOnly mesh's wireframe is. They cast no shadows.

import type { Mat4 } from '../../core/math.ts';
import type { MeshSlot } from '../../core/view-objects.ts';
import { program } from './gl.ts';
import type { Program } from './gl.ts';
import { mulInto, uploadTexture } from './meshgpu.ts';
import type { GpuMaterial, MeshGpu, MeshGroup, MeshTexture } from './meshgpu.ts';

export interface SceneLineStep {
  kind: 'lines';
  positions: Float32Array; // xyz per vertex, world space, two per line
  colours: Uint8Array; // rgba per vertex
}

export interface SceneTextureStep {
  kind: 'texture';
  positions: Float32Array; // xyz per vertex, world space, three per triangle
  uvs: Float32Array; // uv per vertex, v = 0 the picture's top row
  brightness: number; // percent
  alpha: number; // 0..255
  image: MeshTexture;
}

// The draws of mesh i of setMeshes: its solids (or wireframe) in the solid
// list, its translucent submeshes in the transparent one.
export type SceneMeshStep = MeshSlot;

export type SceneStep = SceneLineStep | SceneTextureStep | SceneMeshStep;

// The steps of xLights' solidViewObjectProgram and transparentViewObjectProgram,
// in the order they run.
export interface SceneSteps {
  solid: SceneStep[];
  transparent: SceneStep[];
}

// One line or texture step on the GPU; meshes stay with the mesh code.
interface StepGpu {
  kind: 'lines' | 'texture';
  vao: WebGLVertexArrayObject;
  count: number;
  texture: WebGLTexture | null; // texture steps; null when it could not be uploaded
  brightness: number;
  alpha: number;
  cinematic: MeshGpu; // the same draw for the cinematic mesh program
}

// Attribute locations: the cinematic mesh program reads 0 (position),
// 1 (normal) and 2 (uv); the faithful line program reads 3 (colour).
const A_POS = 0;
const A_NORMAL = 1;
const A_UV = 2;
const A_COLOUR = 3;

// port of src-apple-core/Shaders/MetalShaders.metal:33 multiColorVertexShader
// and :63 colorFragmentShader
const LINE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 3) in vec4 a_colour;
uniform mat4 u_mvp;
out vec4 v_colour;
void main() {
  gl_Position = u_mvp * vec4(a_pos, 1.0);
  v_colour = a_colour;
}`;
const LINE_FS = `#version 300 es
precision highp float;
in vec4 v_colour;
out vec4 o_color;
void main() {
  o_color = v_colour;
}`;

// port of src-apple-core/Shaders/MetalShaders.metal:82 textureVertexShader
// and :89 textureFragmentShader
const TEX_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 2) in vec2 a_uv;
uniform mat4 u_mvp;
out vec2 v_uv;
void main() {
  gl_Position = u_mvp * vec4(a_pos, 1.0);
  v_uv = a_uv;
}`;
const TEX_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec4 u_force;   // (b, b, b, a): brightness / 100, alpha / 255
out vec4 o_color;
void main() {
  vec4 c = texture(u_tex, v_uv) * u_force;
  if (c.a == 0.0) discard;
  o_color = c;
}`;

const IDENTITY: Mat4 = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

// Runs of equal colour in a line list, as mesh groups over line vertices.
function colourRuns(colours: Uint8Array, count: number): { groups: MeshGroup[]; materials: GpuMaterial[] } {
  const groups: MeshGroup[] = [];
  const materials: GpuMaterial[] = [];
  const key = (v: number): number => ((colours[v * 4] << 24) | (colours[v * 4 + 1] << 16) | (colours[v * 4 + 2] << 8) | colours[v * 4 + 3]) >>> 0;
  for (let v = 0; v + 1 < count; v += 2) {
    const k = key(v);
    const last = groups[groups.length - 1];
    if (last && key(last.first) === k) {
      last.count += 2;
      continue;
    }
    materials.push({ color: [colours[v * 4] / 255, colours[v * 4 + 1] / 255, colours[v * 4 + 2] / 255, colours[v * 4 + 3] / 255], texture: null, opaque: true });
    groups.push({ first: v, count: 2, material: materials.length - 1 });
  }
  return { groups, materials };
}

// Per-vertex face normals of a triangle list, for the cinematic shading.
function faceNormals(p: Float32Array): Float32Array {
  const n = new Float32Array(p.length);
  for (let t = 0; t + 8 < p.length; t += 9) {
    const ux = p[t + 3] - p[t];
    const uy = p[t + 4] - p[t + 1];
    const uz = p[t + 5] - p[t + 2];
    const vx = p[t + 6] - p[t];
    const vy = p[t + 7] - p[t + 1];
    const vz = p[t + 8] - p[t + 2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 0) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      ny = 1;
    }
    for (let k = 0; k < 3; k++) {
      n[t + k * 3] = nx;
      n[t + k * 3 + 1] = ny;
      n[t + k * 3 + 2] = nz;
    }
  }
  return n;
}

export class ViewObjectsGpu {
  private steps: SceneSteps = { solid: [], transparent: [] };
  private gpu = new Map<SceneStep, StepGpu>();
  private buffers: WebGLBuffer[] = [];
  private textures = new Map<MeshTexture, WebGLTexture | null>();
  private lineProg: Program | null = null;
  private texProg: Program | null = null;
  private sampler: WebGLSampler | null = null;
  private readonly pv = new Float64Array(16);
  private readonly f1 = new Float32Array(16);
  // The cinematic look's view of the same draws, in step order.
  cinematic: MeshGpu[] = [];
  readonly warnings: string[] = [];

  get current(): SceneSteps {
    return this.steps;
  }

  // Builds the programs; again after a context loss.
  init(gl: WebGL2RenderingContext): void {
    this.lineProg = program(gl, LINE_VS, LINE_FS, ['u_mvp']);
    this.texProg = program(gl, TEX_VS, TEX_FS, ['u_mvp', 'u_tex', 'u_force']);
    this.sampler = gl.createSampler();
    if (this.sampler) {
      gl.samplerParameteri(this.sampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.samplerParameteri(this.sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.samplerParameteri(this.sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.samplerParameteri(this.sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    // Whatever the old context held is gone with it.
    this.gpu = new Map();
    this.buffers = [];
    this.textures = new Map();
    this.cinematic = [];
  }

  // Replaces the steps and uploads their buffers and pictures.
  set(gl: WebGL2RenderingContext, steps: SceneSteps): void {
    this.release(gl);
    this.steps = steps;
    this.upload(gl);
  }

  // Uploads the steps held (after set, or after a context loss and init).
  upload(gl: WebGL2RenderingContext): void {
    this.warnings.length = 0;
    const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    for (const s of [...this.steps.solid, ...this.steps.transparent]) {
      if (s.kind === 'mesh' || this.gpu.has(s)) continue;
      const vao = gl.createVertexArray();
      if (!vao) throw new Error('createVertexArray failed');
      gl.bindVertexArray(vao);
      const attr = (loc: number, size: number, data: Float32Array | Uint8Array): void => {
        const b = gl.createBuffer();
        if (!b) throw new Error('createBuffer failed');
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc);
        if (data instanceof Uint8Array) gl.vertexAttribPointer(loc, size, gl.UNSIGNED_BYTE, true, 0, 0);
        else gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
        this.buffers.push(b);
      };
      const count = Math.floor(s.positions.length / 3);
      attr(A_POS, 3, s.positions);
      let texture: WebGLTexture | null = null;
      let cinematic: MeshGpu;
      if (s.kind === 'lines') {
        attr(A_COLOUR, 4, s.colours);
        // Lines face up for the cinematic light.
        const up = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) up[i * 3 + 1] = 1;
        attr(A_NORMAL, 3, up);
        gl.disableVertexAttribArray(A_UV);
        gl.vertexAttrib2f(A_UV, 0, 0);
        const { groups, materials } = colourRuns(s.colours, count);
        cinematic = { vao, buffers: [], count, wireframe: true, lineColours: true, model: IDENTITY, brightness: 100, groups, materials, textures: [], hasTransparent: false };
      } else {
        attr(A_UV, 2, s.uvs);
        attr(A_NORMAL, 3, faceNormals(s.positions));
        if (!this.textures.has(s.image)) {
          const t = uploadTexture(gl, s.image, maxSize);
          this.textures.set(s.image, t);
          if (!t) this.warnings.push(`a ${s.image.width}x${s.image.height} picture exceeds this GPU's ${maxSize} limit and is not drawn`);
        }
        texture = this.textures.get(s.image) ?? null;
        const opaque = s.alpha === 255;
        const material: GpuMaterial = { color: [1, 1, 1, s.alpha / 255], texture, opaque, surfaceAlpha: s.alpha / 255 };
        cinematic = {
          vao,
          buffers: [],
          count,
          wireframe: false,
          model: IDENTITY,
          brightness: s.brightness,
          groups: texture ? [{ first: 0, count, material: 0 }] : [],
          materials: [material],
          textures: [],
          hasTransparent: texture !== null && !opaque,
        };
      }
      gl.bindVertexArray(null);
      this.gpu.set(s, { kind: s.kind, vao, count, texture, brightness: s.kind === 'texture' ? s.brightness : 100, alpha: s.kind === 'texture' ? s.alpha : 255, cinematic });
    }
    this.cinematic = [...this.steps.solid, ...this.steps.transparent].flatMap((s) => {
      const g = s.kind === 'mesh' ? undefined : this.gpu.get(s);
      return g ? [g.cinematic] : [];
    });
  }

  // Draws one line or texture step in the faithful look. Mesh steps are the
  // caller's. Leaves the program, VAO, texture unit 0 and sampler unbound.
  draw(gl: WebGL2RenderingContext, step: SceneLineStep | SceneTextureStep, view: Float64Array, proj: Float64Array): void {
    const g = this.gpu.get(step);
    if (!g) return;
    mulInto(this.pv, proj, view);
    this.f1.set(this.pv);
    gl.depthFunc(gl.LEQUAL);
    if (g.kind === 'lines') {
      if (!this.lineProg) return;
      gl.useProgram(this.lineProg.prog);
      gl.uniformMatrix4fv(this.lineProg.u.u_mvp, false, this.f1);
      gl.bindVertexArray(g.vao);
      gl.drawArrays(gl.LINES, 0, g.count);
    } else {
      if (!this.texProg || !g.texture) return;
      gl.useProgram(this.texProg.prog);
      gl.uniformMatrix4fv(this.texProg.u.u_mvp, false, this.f1);
      const b = g.brightness / 100;
      gl.uniform4f(this.texProg.u.u_force, b, b, b, g.alpha / 255);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, g.texture);
      gl.bindSampler(0, this.sampler);
      gl.uniform1i(this.texProg.u.u_tex, 0);
      gl.bindVertexArray(g.vao);
      gl.drawArrays(gl.TRIANGLES, 0, g.count);
      gl.bindSampler(0, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.bindVertexArray(null);
  }

  // Frees the GPU copies; the steps stay, for upload after a context loss.
  release(gl: WebGL2RenderingContext): void {
    for (const g of this.gpu.values()) gl.deleteVertexArray(g.vao);
    for (const b of this.buffers) gl.deleteBuffer(b);
    for (const t of this.textures.values()) if (t) gl.deleteTexture(t);
    this.gpu = new Map();
    this.buffers = [];
    this.textures = new Map();
    this.cinematic = [];
  }

  dispose(gl: WebGL2RenderingContext): void {
    this.release(gl);
    if (this.lineProg) gl.deleteProgram(this.lineProg.prog);
    if (this.texProg) gl.deleteProgram(this.texProg.prog);
    if (this.sampler) gl.deleteSampler(this.sampler);
    this.lineProg = null;
    this.texProg = null;
    this.sampler = null;
    this.steps = { solid: [], transparent: [] };
  }
}
