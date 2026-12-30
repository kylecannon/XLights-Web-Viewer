// The DMX models' shapes: the triangles, lines and pictures
// src/core/dmx/draw.ts draws for each frame, in place of their nodes.
//
// Faithful look: each call as xLights' Metal context draws it. Lines and
// triangles through colorFragmentShader (the vertex colour, blended); a
// picture through the texture program every textured quad shares
// (render/textured.ts, textureFragmentShader): linear filtering, no mipmaps,
// the sample times (brightness, brightness, brightness, alpha), thrown away
// where that comes out fully transparent. The renderer draws each model's calls of
// a program at that model's place in the preview's model order
// (src/core/draw-order.ts), among the other models' lights, pictures and
// backgrounds (drawModel). Both programs test depth LESS_EQUAL and write it
// (MetalDeviceManager.mm:38 depthStencilStateLE), so where a cone's far side
// is drawn after its near side, the faint near side hides it, as in xLights.
// port of src-core/graphics/metal/xlMetalGraphicsContext.mm:1669 drawTexture
// and xLights-macOS src-apple-core/Shaders/MetalShaders.metal:89 textureFragmentShader
//
// A mesh (a Moving Head Adv's, a Servo 3D's, a Skull's) goes through the
// caller's mesh program, as xLights' Mesh::Draw puts drawMeshSolids and
// drawMeshTransparents in the model's own programs: the faithful look's is
// the view objects' xLights mesh program (render/meshgpu.ts
// FaithfulMeshProgram), the cinematic look's is its lit one
// (CinematicMeshProgram), which shades a moving head as it shades the
// house. Each mesh file is uploaded once per way it is drawn (solids, or
// MeshOnly's wireframe) and drawn at each call's matrix, brightness and
// forced material colours (a Skull's eyes).
//
// Cinematic look: the same shapes in the scene's HDR pass, their colours
// taken to linear light and unlit by the scene: they show at the brightness
// they have, and the bloom spreads what is bright. They light nothing. In a
// 3D layout a beam or a flood's cone writes no depth (begin's seeThrough):
// the look draws every bulb after them, and depth from a beam would hide the
// bulbs behind it. There they are drawn among the Image and Label models
// (drawModel's beams; render/cinematic.ts), so a beam shines over the ones
// behind it.

import type { DmxGeometry, DmxModelDraw, MeshColor } from '../../core/dmx/draw.ts';
import { DMX_LINES, DMX_MESH, DMX_TEXTURE, DMX_TRIANGLES } from '../../core/dmx/draw.ts';
import { GLSL_SRGB, program } from './gl.ts';
import type { Program } from './gl.ts';
import { mulInto, releaseMesh, uploadMesh, uploadTexture } from './meshgpu.ts';
import type { GpuMaterial, MeshBatch, MeshGpu, MeshTexture } from './meshgpu.ts';

// A mesh's materials and whether any is drawn in the transparent pass.
interface MaterialSet {
  materials: GpuMaterial[];
  hasTransparent: boolean;
}

// Draws a run of a DMX model's meshes, in order, in the solid or the
// transparent program: one program setup for the run. The caller's program
// leaves the depth test LESS_EQUAL, blending as it found it (or as
// drawModel's caller sets it again) and texture unit 0 active.
export type DmxMeshDraw = (meshes: MeshGpu[], pass: 'solid' | 'transparent') => void;
import { TEXTURED_A_POS, TEXTURED_A_UV, TEXTURED_PICTURE, texturedProgram } from './textured.ts';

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

export class DmxGpu {
  private colour: Program;
  private texture: Program;
  private vao: WebGLVertexArrayObject;
  private bufs: WebGLBuffer[];
  private textures = new Map<string, WebGLTexture>();
  // The mesh files, by file as the layout names it (setMeshes), and those
  // uploaded, by batch as solids and as wireframes: two names the player
  // found as the same file share one batch, and so one upload.
  private meshBatches: ReadonlyMap<string, MeshBatch> = new Map();
  private meshGpu = new Map<MeshBatch, MeshGpu>();
  private wireGpu = new Map<MeshBatch, MeshGpu>();
  private hidden: ReadonlySet<number> = new Set();
  // From the last setImages: a picture too large for the GPU; and from the
  // meshes' uploads: a material texture too large for it.
  readonly warnings: string[] = [];
  readonly meshWarnings: string[] = [];
  private models: DmxModelDraw[] = [];
  // models by DmxModelDraw.model
  private byModel = new Map<number, DmxModelDraw>();
  private readonly f1 = new Float32Array(16);
  private readonly f2 = new Float32Array(16);
  private readonly mvp = new Float32Array(16);
  private readonly pv = new Float64Array(16);
  // drawModel's run of consecutive meshes.
  private readonly meshRun: MeshGpu[] = [];
  // Per uploaded mesh that a call has forced material colours on: its own
  // materials, and the materials it has been drawn with, by the colours.
  private readonly meshColours = new WeakMap<MeshGpu, { base: MaterialSet; forced: Map<string, MaterialSet> }>();
  private linear = false;
  private seeThrough = false;

  constructor(gl: WebGL2RenderingContext) {
    this.colour = program(gl, COLOUR_VS, COLOUR_FS, ['u_view', 'u_proj', 'u_linear']);
    this.texture = texturedProgram(gl);
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('createVertexArray failed');
    this.vao = vao;
    this.bufs = [0, 1, 2].map(() => {
      const b = gl.createBuffer();
      if (!b) throw new Error('createBuffer failed');
      return b;
    });
    gl.bindVertexArray(vao);
    // Position and uv where the texture program reads them; colour between.
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs[0]);
    gl.enableVertexAttribArray(TEXTURED_A_POS);
    gl.vertexAttribPointer(TEXTURED_A_POS, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs[1]);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs[2]);
    gl.enableVertexAttribArray(TEXTURED_A_UV);
    gl.vertexAttribPointer(TEXTURED_A_UV, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  // The pictures, by file as the layout names it, uploaded as every picture
  // is (render/meshgpu.ts uploadTexture: the file's bytes as they are, top
  // row first, uv 0 the top), then filtered linearly with no mipmaps and
  // clamped. One that does not fit the GPU is left out with a warning; the
  // player then draws its model as xLights draws a servo without that
  // picture (Renderer.dmxImageReady).
  setImages(gl: WebGL2RenderingContext, images: ReadonlyMap<string, MeshTexture>): void {
    for (const t of this.textures.values()) gl.deleteTexture(t);
    this.textures.clear();
    this.warnings.length = 0;
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    // One file under two names in the layout is one picture and one texture.
    const uploaded = new Map<MeshTexture, WebGLTexture>();
    for (const [file, src] of images) {
      const same = uploaded.get(src);
      if (same) {
        this.textures.set(file, same);
        continue;
      }
      const t = uploadTexture(gl, src, max);
      if (!t) {
        this.warnings.push(`${file}: a ${src.width}x${src.height} picture exceeds this GPU's ${max} limit and is not drawn`);
        continue;
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      uploaded.set(src, t);
      this.textures.set(file, t);
    }
  }

  // The meshes, by file as the layout names it: each file's triangles and
  // materials (its model matrix and brightness come from each call). The
  // ones uploaded before are released. Each is uploaded now as solids, so
  // meshWarnings holds every texture too large for the GPU before the first
  // frame; a MeshOnly wireframe, which has no texture, is uploaded when first drawn.
  setMeshes(gl: WebGL2RenderingContext, batches: ReadonlyMap<string, MeshBatch>): void {
    this.releaseMeshes(gl);
    this.addMeshes(gl, batches);
  }

  // batches: the meshes there were and more, which came after the show opened
  // (src/web/late-meshes.ts). Uploads only the new ones, and releases one that
  // another stands in for now: a mesh drawn without its picture until then.
  addMeshes(gl: WebGL2RenderingContext, batches: ReadonlyMap<string, MeshBatch>): void {
    this.meshBatches = batches;
    const named = new Set(batches.values());
    for (const uploaded of [this.meshGpu, this.wireGpu]) {
      for (const [batch, m] of uploaded) {
        if (named.has(batch)) continue;
        releaseMesh(gl, m);
        uploaded.delete(batch);
      }
    }
    for (const file of batches.keys()) this.meshFor(gl, file, false);
  }

  // The models, by their index in Show.models, whose meshes are not drawn:
  // some of theirs are still being downloaded, and a Skull's eyes alone are
  // no Skull.
  setHidden(models: ReadonlySet<number>): void {
    this.hidden = models;
  }

  private releaseMeshes(gl: WebGL2RenderingContext): void {
    for (const m of this.meshGpu.values()) releaseMesh(gl, m);
    for (const m of this.wireGpu.values()) releaseMesh(gl, m);
    this.meshGpu.clear();
    this.wireGpu.clear();
    this.meshWarnings.length = 0;
  }

  // Gives an uploaded mesh the materials a call draws it with: its own, or
  // with the colours the call forces on the materials it names
  // (xlMesh::SetMaterialColor: the colour, its alpha choosing the pass, and
  // forceColor). Kept per colour set, at most 64 of them a mesh.
  private forceColours(mesh: MeshGpu, colors: readonly MeshColor[] | undefined): void {
    let kept = this.meshColours.get(mesh);
    if (colors === undefined || colors.length === 0) {
      if (kept !== undefined) ({ materials: mesh.materials, hasTransparent: mesh.hasTransparent } = kept.base);
      return;
    }
    if (kept === undefined) {
      kept = { base: { materials: mesh.materials, hasTransparent: mesh.hasTransparent }, forced: new Map() };
      this.meshColours.set(mesh, kept);
    }
    const key = colors.map((c) => `${c.material}\u0000${c.rgba.join(',')}`).join('\u0001');
    let set = kept.forced.get(key);
    if (set === undefined) {
      const materials = kept.base.materials.map((m): GpuMaterial => {
        const c = colors.find((f) => f.material === m.name);
        if (c === undefined) return m;
        return { ...m, color: [c.rgba[0] / 255, c.rgba[1] / 255, c.rgba[2] / 255, c.rgba[3] / 255], opaque: c.rgba[3] === 255, forceColor: true };
      });
      set = { materials, hasTransparent: mesh.groups.some((g) => g.material >= 0 && !materials[g.material].opaque) };
      if (kept.forced.size >= 64) kept.forced.clear();
      kept.forced.set(key, set);
    }
    mesh.materials = set.materials;
    mesh.hasTransparent = set.hasTransparent;
  }

  private meshFor(gl: WebGL2RenderingContext, file: string, wire: boolean): MeshGpu | null {
    const batch = this.meshBatches.get(file);
    if (batch === undefined) return null;
    const uploaded = wire ? this.wireGpu : this.meshGpu;
    const have = uploaded.get(batch);
    if (have !== undefined) return have;
    const warnings: string[] = [];
    const m = uploadMesh(gl, { ...batch, meshOnly: wire }, warnings);
    for (const w of warnings) this.meshWarnings.push(`${file}: ${w}`);
    uploaded.set(batch, m);
    return m;
  }

  // One frame's shapes.
  upload(gl: WebGL2RenderingContext, g: DmxGeometry): void {
    this.models = g.models.slice();
    this.byModel.clear();
    for (const m of this.models) this.byModel.set(m.model, m);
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

  // The models drawn this frame, by their index in Show.models.
  get modelIndices(): number[] {
    return this.models.map((m) => m.model);
  }

  // The camera and target for the drawModel calls that follow: linear for
  // the cinematic look's linear HDR target; seeThrough for beams that write no
  // depth, so what is drawn after them shows behind them.
  begin(view: Float64Array, proj: Float64Array, linear: boolean, seeThrough = false): void {
    this.f1.set(view);
    this.f2.set(proj);
    this.mvp.set(mulInto(this.pv, proj, view));
    this.linear = linear;
    this.seeThrough = seeThrough;
  }

  // Draws one model's calls of the solid or the transparent program, with
  // the camera begin set; its meshes through drawMesh (none without one).
  // beams: true for its beams alone, false for all but them. The caller sets
  // the depth test, blending and the target. Leaves the VAO unbound, a program
  // of its own or drawMesh's bound and, after a picture, texture unit 0 holding
  // it.
  drawModel(gl: WebGL2RenderingContext, model: number, transparent: boolean, drawMesh: DmxMeshDraw | null = null, beams?: boolean): void {
    const m = this.byModel.get(model);
    if (m === undefined) return;
    const calls = transparent ? m.transparent : m.solid;
    if (calls.length === 0) return;
    gl.bindVertexArray(this.vao);
    let current: Program | null = null;
    // Consecutive meshes go to drawMesh together, in their order.
    const run = this.meshRun;
    run.length = 0;
    const flush = (): void => {
      if (run.length === 0 || drawMesh === null) return;
      drawMesh(run, transparent ? 'transparent' : 'solid');
      run.length = 0;
      // The mesh program is bound now, and its VAO.
      current = null;
      gl.bindVertexArray(this.vao);
    };
    const hidden = this.hidden.has(model);
    for (const call of calls) {
      // The one thing drawn as triangles in the transparent program: a beam or
      // a flood's cone, light in the air.
      const beam = transparent && call.kind === DMX_TRIANGLES;
      if (beams !== undefined && beams !== beam) continue;
      if (call.kind === DMX_MESH) {
        if (hidden) continue;
        const mesh = drawMesh === null || call.matrix === undefined ? null : this.meshFor(gl, call.image, call.wire === true);
        if (mesh === null || drawMesh === null || call.matrix === undefined) continue;
        // A file drawn twice in a run is one MeshGpu: its first matrix is drawn first.
        if (run.includes(mesh)) flush();
        this.forceColours(mesh, call.colors);
        // Both mesh programs draw nothing of these in the transparent pass.
        if (transparent && (mesh.wireframe || !mesh.hasTransparent)) continue;
        mesh.model = call.matrix;
        mesh.normalModel = call.normal ?? null;
        mesh.brightness = call.bright;
        run.push(mesh);
        continue;
      }
      flush();
      const p = call.kind === DMX_TEXTURE ? this.texture : this.colour;
      if (p !== current) {
        current = p;
        gl.useProgram(p.prog);
        if (p === this.texture) {
          gl.uniformMatrix4fv(p.u.u_mvp, false, this.mvp);
          gl.uniform1i(p.u.u_mode, TEXTURED_PICTURE);
        } else {
          gl.uniformMatrix4fv(p.u.u_view, false, this.f1);
          gl.uniformMatrix4fv(p.u.u_proj, false, this.f2);
        }
        gl.uniform1i(p.u.u_linear, this.linear ? 1 : 0);
      }
      if (call.kind === DMX_TEXTURE) {
        const t = this.textures.get(call.image);
        if (t === undefined) continue;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.uniform1i(p.u.u_tex, 0);
        // xlMetalGraphicsContext.mm:1726: colour (b, b, b, a), b = brightness / 100.
        const b = call.bright / 100;
        gl.uniform4f(p.u.u_color, b, b, b, call.alpha / 255);
        gl.drawArrays(gl.TRIANGLES, call.first, call.count);
      } else {
        const air = this.seeThrough && beam; // hides nothing
        if (air) gl.depthMask(false);
        gl.drawArrays(call.kind === DMX_LINES ? gl.LINES : gl.TRIANGLES, call.first, call.count);
        if (air) gl.depthMask(true);
      }
    }
    flush();
    gl.bindVertexArray(null);
  }

  dispose(gl: WebGL2RenderingContext): void {
    this.releaseMeshes(gl);
    for (const t of this.textures.values()) gl.deleteTexture(t);
    this.textures.clear();
    for (const b of this.bufs) gl.deleteBuffer(b);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.colour.prog);
    gl.deleteProgram(this.texture.prog);
  }
}
