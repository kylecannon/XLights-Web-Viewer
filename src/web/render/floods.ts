// Flood lamps in the cinematic look. A prop set to lamp 'flood' (its per-prop
// settings, src/web/prop-settings.ts) stops being a string of bulbs: each of
// its nodes is a lamp head (glow.ts LampPass) throwing a cone of its node's
// colour onto the house and yard (meshgpu.ts CINEMATIC_FS, the flood loop),
// shadowed by the house through a perspective shadow map of its own
// (shadow.ts spotShadowFrame), and with Haze up a faint beam in the air
// (HazePass below).
//
// A layout has no physical unit, so a flood's strength is set by its throw,
// the distance from the lamp to the point it is aimed at: the light there is
// the node's colour times FLOOD.gain whatever the units, falling off with the
// square of the distance either side of it.
//
// At most MAX_FLOODS nodes light the house. Each costs a shadow map
// (FLOOD_SHADOW_SIZE square, 4 MB) and a texture unit in the house shader,
// where 16 are guaranteed and three are taken. Flood nodes past that, in
// layout order, stay bulbs, and the look's notes say so.

import type { Vec3 } from '../../core/math.ts';
import { program } from './gl.ts';
import type { Program } from './gl.ts';
import { spotShadowFrame } from './shadow.ts';
import type { Box, ShadowFrame } from './shadow.ts';

export const MAX_FLOODS = 8;

// A flood map's size, texels square. At a 120-degree beam a texel is about
// half a percent of the throw across, a few centimetres on a house wall.
export const FLOOD_SHADOW_SIZE = 1024;

// The first texture unit of the flood maps in the house shader: 1 is the
// mesh texture, 2 the sun's map.
export const FLOOD_MAP_UNIT = 3;

export const DEFAULT_BEAM_DEGREES = 120;

// The widest beam drawn. A shadow map is a perspective frame, which cannot
// open to 180 degrees; at 156 the beam and its soft edge (FLOOD.mapMargin)
// stay inside a 170-degree map, so no part of a wash goes unshadowed. A
// wider beamDegrees in the settings is drawn at this.
export const MAX_BEAM_DEGREES = 156;
const MAX_MAP_DEGREES = 170;

export function clampBeam(beamDegrees: number): number {
  return Math.min(Math.max(beamDegrees, 1), MAX_BEAM_DEGREES);
}

export const FLOOD = {
  gain: 2.0, // light at the aim point, as about this multiple of the node's linear colour, before the face's angle
  core: 0.6, // full strength out to this share of the half-angle, then soft to the edge
  soften: 0.25, // softening radius as a share of the throw, so the yard at the lamp's foot is not a white blot
  mapMargin: 1.08, // the map's cone as a multiple of the beam, so the soft edge is inside it
  nearOfThrow: 0.02, // the map's near plane as a share of the throw
  headOfSpacing: 1.6, // a lamp head's half-width in light spacings (render/bulbs.ts)
  hazeGain: 1.0, // a beam's brightness in the air at Haze 100%, as a share of the node's colour
};

// One flood node, world space.
export interface FloodLamp {
  position: Vec3; // the lamp: the mean of its node's lights
  direction: Vec3; // unit, along the beam's axis
  throw: number; // distance down the axis to the point it is aimed at, > 0
  beamDegrees: number; // the full width of the beam, drawn at most MAX_BEAM_DEGREES
  node: number; // index into the node colours
  lights: number[]; // its lights in the PixelBatch
}

// The cosines of the beam's half-angle (where it ends) and of its core
// (where the soft edge starts), for smoothstep in the shader.
export function floodCone(beamDegrees: number): { cosOuter: number; cosInner: number } {
  const half = ((clampBeam(beamDegrees) / 2) * Math.PI) / 180;
  return { cosOuter: Math.cos(half), cosInner: Math.cos(half * FLOOD.core) };
}

// The flood's shadow frame: a perspective frame from the lamp down its axis,
// a little wider than the beam, reaching past the farthest corner of the
// scene box.
export function floodShadowFrame(f: FloodLamp, scene: Box): ShadowFrame {
  let far = 0;
  for (let c = 0; c < 8; c++) {
    const x = (c & 1 ? scene.max[0] : scene.min[0]) - f.position[0];
    const y = (c & 2 ? scene.max[1] : scene.min[1]) - f.position[1];
    const z = (c & 4 ? scene.max[2] : scene.min[2]) - f.position[2];
    far = Math.max(far, Math.hypot(x, y, z));
  }
  far = Math.max(far, f.throw) * 1.02 + 1;
  const near = Math.max(f.throw * FLOOD.nearOfThrow, far * 1e-4);
  return spotShadowFrame(f.position, f.direction, Math.min(clampBeam(f.beamDegrees) * FLOOD.mapMargin, MAX_MAP_DEGREES), near, far);
}

// The house shader's flood uniforms, MAX_FLOODS of each.
export interface FloodUniforms {
  count: number;
  pos: Float32Array; // 4 per flood: lamp xyz, softening radius
  dir: Float32Array; // 4 per flood: unit axis, cos of the outer half-angle
  col: Float32Array; // 4 per flood: linear rgb times throw squared, cos of the core's half-angle
}

export function emptyFloodUniforms(): FloodUniforms {
  return { count: 0, pos: new Float32Array(MAX_FLOODS * 4), dir: new Float32Array(MAX_FLOODS * 4), col: new Float32Array(MAX_FLOODS * 4) };
}

// Fills u for the first MAX_FLOODS lamps. colour(i, out, at) writes lamp i's
// linear colour; scale multiplies it (the light spill setting at the time of
// day, so the wash fades by day as the spill does). A scale of 0 lights none.
export function fillFloodUniforms(u: FloodUniforms, lamps: readonly FloodLamp[], scale: number, colour: (i: number, out: Float32Array, at: number) => void): void {
  const n = scale > 0 ? Math.min(lamps.length, MAX_FLOODS) : 0;
  u.count = n;
  for (let i = 0; i < n; i++) {
    const f = lamps[i];
    const cone = floodCone(f.beamDegrees);
    u.pos[i * 4] = f.position[0];
    u.pos[i * 4 + 1] = f.position[1];
    u.pos[i * 4 + 2] = f.position[2];
    u.pos[i * 4 + 3] = f.throw * FLOOD.soften;
    u.dir[i * 4] = f.direction[0];
    u.dir[i * 4 + 1] = f.direction[1];
    u.dir[i * 4 + 2] = f.direction[2];
    u.dir[i * 4 + 3] = cone.cosOuter;
    colour(i, u.col, i * 4);
    const k = FLOOD.gain * scale * f.throw * f.throw;
    u.col[i * 4] *= k;
    u.col[i * 4 + 1] *= k;
    u.col[i * 4 + 2] *= k;
    u.col[i * 4 + 3] = cone.cosInner;
  }
}

// A right-handed basis for a lamp aimed along f: x right, y up, z along f.
export function lampBasis(f: Vec3): { right: Vec3; up: Vec3 } {
  let r: Vec3 = [-f[2], 0, f[0]]; // f x (0, 1, 0)
  let l = Math.hypot(r[0], r[1], r[2]);
  if (l < 1e-6) {
    r = [1, 0, 0];
    l = 1;
  }
  r = [r[0] / l, r[1] / l, r[2] / l];
  const up: Vec3 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  return { right: r, up };
}

// ------------------------------------------------------------------ haze

// The beams in the air: each lit flood's cone drawn as an open surface, both
// faces, added over the scene. Where the beam is seen across, a face is
// looked at straight on and adds the most; toward its silhouette it fades, so
// the cone reads as a soft shaft rather than a solid. It dims down the throw
// and is gone before the aim point, so it never pokes out of the wall. The
// house's depth hides the part of a beam behind it.

const HAZE_SEGMENTS = 48;

const HAZE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_cone; // cos and sin round the axis, share of the throw
uniform mat4 u_viewProj;
uniform vec3 u_apex;
uniform vec3 u_right;
uniform vec3 u_up;
uniform vec3 u_fwd;
uniform float u_len;
uniform float u_tan;
out vec3 v_world;
out vec3 v_n;
out float v_h;
void main() {
  float r = u_tan * u_len;
  vec3 radial = u_right * a_cone.x + u_up * a_cone.y;
  v_world = u_apex + radial * (r * a_cone.z) + u_fwd * (u_len * a_cone.z);
  // Outward normal of the cone's side.
  v_n = radial * u_len - u_fwd * r;
  v_h = a_cone.z;
  gl_Position = u_viewProj * vec4(v_world, 1.0);
}`;

const HAZE_FS = `#version 300 es
precision highp float;
in vec3 v_world;
in vec3 v_n;
in float v_h;
uniform vec3 u_eye;
uniform vec3 u_col;
out vec4 o_color;
void main() {
  vec3 n = normalize(v_n);
  vec3 v = normalize(u_eye - v_world);
  float face = abs(dot(n, v));
  float along = (1.0 - smoothstep(0.55, 0.95, v_h)) / (1.0 + 3.0 * v_h * v_h) * smoothstep(0.0, 0.04, v_h);
  o_color = vec4(u_col * (face * face * along), 0.0);
}`;

export class HazePass {
  private readonly p: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buf: WebGLBuffer;
  private readonly count: number;
  private readonly f1 = new Float32Array(16);

  constructor(gl: WebGL2RenderingContext) {
    this.p = program(gl, HAZE_VS, HAZE_FS, ['u_viewProj', 'u_apex', 'u_right', 'u_up', 'u_fwd', 'u_len', 'u_tan', 'u_eye', 'u_col']);
    // One triangle per segment from the apex to the ring at the throw.
    const v: number[] = [];
    for (let s = 0; s < HAZE_SEGMENTS; s++) {
      const a0 = (s / HAZE_SEGMENTS) * Math.PI * 2;
      const a1 = ((s + 1) / HAZE_SEGMENTS) * Math.PI * 2;
      const am = (a0 + a1) / 2;
      v.push(Math.cos(am), Math.sin(am), 0, Math.cos(a0), Math.sin(a0), 1, Math.cos(a1), Math.sin(a1), 1);
    }
    this.count = v.length / 3;
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    if (!vao || !buf) throw new Error('createVertexArray failed');
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.vao = vao;
    this.buf = buf;
  }

  // Adds the beams of the lit floods in u, at haze (0..1). Depth test on,
  // depth writes off.
  draw(gl: WebGL2RenderingContext, lamps: readonly FloodLamp[], u: FloodUniforms, viewProj: Float64Array, eye: Vec3, haze: number): void {
    if (!(haze > 0) || u.count === 0) return;
    const p = this.p.u;
    gl.useProgram(this.p.prog);
    this.f1.set(viewProj);
    gl.uniformMatrix4fv(p.u_viewProj, false, this.f1);
    gl.uniform3f(p.u_eye, eye[0], eye[1], eye[2]);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(this.vao);
    for (let i = 0; i < u.count; i++) {
      const f = lamps[i];
      const { right, up } = lampBasis(f.direction);
      const half = ((clampBeam(f.beamDegrees) / 2) * Math.PI) / 180;
      gl.uniform3f(p.u_apex, f.position[0], f.position[1], f.position[2]);
      gl.uniform3f(p.u_right, right[0], right[1], right[2]);
      gl.uniform3f(p.u_up, up[0], up[1], up[2]);
      gl.uniform3f(p.u_fwd, f.direction[0], f.direction[1], f.direction[2]);
      gl.uniform1f(p.u_len, f.throw);
      gl.uniform1f(p.u_tan, Math.tan(half));
      // The light at the aim point (col / throw^2), scaled by the haze.
      const k = (haze * FLOOD.hazeGain) / (f.throw * f.throw);
      gl.uniform3f(p.u_col, u.col[i * 4] * k, u.col[i * 4 + 1] * k, u.col[i * 4 + 2] * k);
      gl.drawArrays(gl.TRIANGLES, 0, this.count);
    }
    gl.bindVertexArray(null);
    gl.depthMask(true);
  }

  dispose(gl: WebGL2RenderingContext): void {
    gl.deleteProgram(this.p.prog);
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.buf);
  }
}
