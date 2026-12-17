// The view objects besides meshes (Gridlines, Image, Terrain, Ruler, and a
// Controller's body, LED and label; src/core/view-objects.ts) on the GPU, and
// the passes the faithful look draws them with: coloured lines and
// triangles, textured triangles and tinted text.
//
// Sources (xLights / xLights-macOS):
// - src-apple-core/Shaders/MetalShaders.metal:33 multiColorVertexShader and :63
//   colorFragmentShader (lines with a colour per vertex), :24
//   singleColorVertexShader (Terrain's grid, one colour), and the texture
//   program the Image and Label models use too (render/textured.ts: the
//   picture times (b, b, b, a), discarded where its alpha is 0; linear
//   filtering, no mipmaps, Metal's default clamp-to-edge addressing);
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
import { TEXTURED_A_POS, TEXTURED_A_UV, TEXTURED_PICTURE, TEXTURED_TINT, texturedProgram } from './textured.ts';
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

// Coloured triangles (a controller object's body, fallback box and LED).
export interface SceneTriangleStep {
  kind: 'triangles';
  positions: Float32Array; // xyz per vertex, world space, three per triangle
  colours: Uint8Array; // rgba per vertex
}

// Tinted text (a controller object's label): the colour, at the alpha of
// the image's texels. The image is the font's atlas as white with its alpha.
export interface SceneTextStep {
  kind: 'text';
  positions: Float32Array; // xyz per vertex, world space, three per triangle
  uvs: Float32Array; // uv per vertex, v = 0 the atlas's top row
  colour: [number, number, number, number]; // bytes
  image: MeshTexture;
}

// The draws of mesh i of setMeshes: its solids (or wireframe) in the solid
// list, its translucent submeshes in the transparent one.
export type SceneMeshStep = MeshSlot;

export type SceneDrawStep = SceneLineStep | SceneTextureStep | SceneTriangleStep | SceneTextStep;
export type SceneStep = SceneDrawStep | SceneMeshStep;

// The steps of xLights' solidViewObjectProgram and transparentViewObjectProgram,
// in the order they run.
export interface SceneSteps {
  solid: SceneStep[];
  transparent: SceneStep[];
}

// One step on the GPU; meshes stay with the mesh code.
interface StepGpu {
  kind: SceneDrawStep['kind'];
  vao: WebGLVertexArrayObject;
  positions: WebGLBuffer; // the step's xyz per vertex (movePositions)
  normals: WebGLBuffer | null; // its face normals; null for lines, which face up
  count: number;
  texture: WebGLTexture | null; // texture and text steps; null when it could not be uploaded
  brightness: number;
  alpha: number;
  colour: [number, number, number, number]; // a text step's, bytes
  cinematic: MeshGpu; // the same draw for the cinematic mesh program
}

// Attribute locations: the cinematic mesh program reads 0 (position),
// 1 (normal) and 2 (uv), as the faithful texture program reads 0 and 2
// (render/textured.ts); the faithful line program reads 3 (colour).
const A_POS = TEXTURED_A_POS;
const A_NORMAL = 1;
const A_UV = TEXTURED_A_UV;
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

const IDENTITY: Mat4 = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

// Runs of equal colour in a line list (per 2 vertices) or a triangle list
// (per 3), as mesh groups over its vertices.
function colourRuns(colours: Uint8Array, count: number, per: 2 | 3): { groups: MeshGroup[]; materials: GpuMaterial[] } {
  const groups: MeshGroup[] = [];
  const materials: GpuMaterial[] = [];
  const key = (v: number): number => ((colours[v * 4] << 24) | (colours[v * 4 + 1] << 16) | (colours[v * 4 + 2] << 8) | colours[v * 4 + 3]) >>> 0;
  for (let v = 0; v + per <= count; v += per) {
    const k = key(v);
    const last = groups[groups.length - 1];
    if (last && key(last.first) === k) {
      last.count += per;
      continue;
    }
    materials.push({ color: [colours[v * 4] / 255, colours[v * 4 + 1] / 255, colours[v * 4 + 2] / 255, colours[v * 4 + 3] / 255], texture: null, opaque: true });
    groups.push({ first: v, count: per, material: materials.length - 1 });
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
    this.texProg = texturedProgram(gl);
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
      const attr = (loc: number, size: number, data: Float32Array | Uint8Array): WebGLBuffer => {
        const b = gl.createBuffer();
        if (!b) throw new Error('createBuffer failed');
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc);
        if (data instanceof Uint8Array) gl.vertexAttribPointer(loc, size, gl.UNSIGNED_BYTE, true, 0, 0);
        else gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
        this.buffers.push(b);
        return b;
      };
      const count = Math.floor(s.positions.length / 3);
      const positions = attr(A_POS, 3, s.positions);
      let texture: WebGLTexture | null = null;
      let normals: WebGLBuffer | null = null;
      let cinematic: MeshGpu;
      if (s.kind === 'lines' || s.kind === 'triangles') {
        attr(A_COLOUR, 4, s.colours);
        // Lines face up for the cinematic light; triangles face out.
        if (s.kind === 'lines') {
          const up = new Float32Array(count * 3);
          for (let i = 0; i < count; i++) up[i * 3 + 1] = 1;
          attr(A_NORMAL, 3, up);
        } else {
          normals = attr(A_NORMAL, 3, faceNormals(s.positions));
        }
        gl.disableVertexAttribArray(A_UV);
        gl.vertexAttrib2f(A_UV, 0, 0);
        const lines = s.kind === 'lines';
        const { groups, materials } = colourRuns(s.colours, count, lines ? 2 : 3);
        cinematic = { vao, buffers: [], count, wireframe: lines, lineColours: lines, model: IDENTITY, brightness: 100, groups, materials, textures: [], hasTransparent: false, depthEqual: true };
      } else {
        attr(A_UV, 2, s.uvs);
        normals = attr(A_NORMAL, 3, faceNormals(s.positions));
        if (!this.textures.has(s.image)) {
          const t = uploadTexture(gl, s.image, maxSize);
          this.textures.set(s.image, t);
          if (!t) this.warnings.push(`a ${s.image.width}x${s.image.height} picture exceeds this GPU's ${maxSize} limit and is not drawn`);
        }
        texture = this.textures.get(s.image) ?? null;
        // Text is its colour at the atlas's alpha: a lit white surface cut
        // out by the glyphs, as a picture with transparent parts is.
        const alpha = s.kind === 'texture' ? s.alpha : s.colour[3];
        const tint: [number, number, number, number] = s.kind === 'texture' ? [1, 1, 1, alpha / 255] : [s.colour[0] / 255, s.colour[1] / 255, s.colour[2] / 255, alpha / 255];
        const opaque = alpha === 255;
        const material: GpuMaterial = { color: tint, texture, opaque, surfaceAlpha: alpha / 255 };
        cinematic = {
          vao,
          buffers: [],
          count,
          wireframe: false,
          model: IDENTITY,
          brightness: s.kind === 'texture' ? s.brightness : 100,
          groups: texture ? [{ first: 0, count, material: 0 }] : [],
          materials: [material],
          textures: [],
          hasTransparent: texture !== null && !opaque,
          depthEqual: true,
        };
      }
      gl.bindVertexArray(null);
      this.gpu.set(s, {
        kind: s.kind,
        vao,
        positions,
        normals,
        count,
        texture,
        brightness: s.kind === 'texture' ? s.brightness : 100,
        alpha: s.kind === 'texture' ? s.alpha : 255,
        colour: s.kind === 'text' ? s.colour : [255, 255, 255, 255],
        cinematic,
      });
    }
    this.cinematic = [...this.steps.solid, ...this.steps.transparent].flatMap((s) => {
      const g = s.kind === 'mesh' ? undefined : this.gpu.get(s);
      return g ? [g.cinematic] : [];
    });
  }

  // Uploads step's positions again, after its owner moved them in place (a
  // Custom background that follows a moving part): the same vertex count,
  // its face normals turned with it, its other attributes as they were.
  movePositions(gl: WebGL2RenderingContext, step: SceneDrawStep): void {
    const g = this.gpu.get(step);
    if (!g || step.positions.length !== g.count * 3) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, g.positions);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, step.positions);
    if (g.normals) {
      gl.bindBuffer(gl.ARRAY_BUFFER, g.normals);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, faceNormals(step.positions));
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  // Draws one step other than a mesh in the faithful look. Mesh steps are
  // the caller's. Leaves the program, VAO, texture unit 0 and sampler unbound.
  draw(gl: WebGL2RenderingContext, step: SceneDrawStep, view: Float64Array, proj: Float64Array): void {
    const g = this.gpu.get(step);
    if (!g) return;
    mulInto(this.pv, proj, view);
    this.f1.set(this.pv);
    gl.depthFunc(gl.LEQUAL);
    if (g.kind === 'lines' || g.kind === 'triangles') {
      // xlMetalGraphicsContext.mm:1540 drawLines and drawTriangles: the
      // same colour-per-vertex program.
      if (!this.lineProg) return;
      gl.useProgram(this.lineProg.prog);
      gl.uniformMatrix4fv(this.lineProg.u.u_mvp, false, this.f1);
      gl.bindVertexArray(g.vao);
      gl.drawArrays(g.kind === 'lines' ? gl.LINES : gl.TRIANGLES, 0, g.count);
    } else {
      if (!this.texProg || !g.texture) return;
      gl.useProgram(this.texProg.prog);
      gl.uniformMatrix4fv(this.texProg.u.u_mvp, false, this.f1);
      if (g.kind === 'text') {
        // xlMetalGraphicsContext.mm:1759 drawTexture with a colour
        // (textureColorFragmentShader): the colour at the texel's alpha.
        const c = g.colour;
        gl.uniform1i(this.texProg.u.u_mode, TEXTURED_TINT);
        gl.uniform4f(this.texProg.u.u_color, c[0] / 255, c[1] / 255, c[2] / 255, c[3] / 255);
      } else {
        // xlMetalGraphicsContext.mm:1726: colour (b, b, b, a), b = brightness / 100.
        const b = g.brightness / 100;
        gl.uniform1i(this.texProg.u.u_mode, TEXTURED_PICTURE);
        gl.uniform4f(this.texProg.u.u_color, b, b, b, g.alpha / 255);
      }
      gl.uniform1i(this.texProg.u.u_linear, 0);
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
