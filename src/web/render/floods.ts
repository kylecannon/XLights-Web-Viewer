// Flood lamps in the cinematic look. A prop set to lamp 'flood' (its per-prop
// settings, src/web/prop-settings.ts) stops being a string of bulbs: each of
// its nodes is a lamp head (glow.ts LampPass) throwing a cone of its node's
// colour onto the house and yard (meshgpu.ts CINEMATIC_FS, the flood loop),
// shadowed by the house through a perspective shadow map of its own
// (shadow.ts spotShadowFrame), and with Haze up a faint beam in the air
// (HazePass below).
//
// A flood lights the house on the same scale as the bulbs' spill. The spill
// takes a bulb of linear colour c as a point source that lights a face d away
// with lightGain * spacing^2 * c / d^2 (renderer.ts updateShading, the spill
// loop in CINEMATIC_FS), the spacing standing in for the unit a layout lacks.
// That is the term for a lone bulb: the spill lights through clusters of
// bulbs, each softened by half its size (bulbs.ts buildClusters), so within a
// cluster's size of a string the bulbs light less than this and a flood there
// outshines them by more than the ratio below.
// Here that bulb is an isotropic source of PIXEL_WATTS, and a flood one of
// its watts (the prop's setting, DEFAULT_WATTS without one) poured into its
// beam: intensity I0 cos^m(theta) off the axis, m chosen so it is half at the
// beam's half-angle (the definition of a beam angle; m = 1 at 120 degrees,
// a bare LED's Lambertian spread). That profile holds 2 pi I0 / (m + 1) of
// flux over the hemisphere and the bulb I = flux / (4 pi) in every
// direction, so on its axis a flood is 2 (m + 1) watts / PIXEL_WATTS bulbs of
// its colour (floodOnAxis). From there it falls off as 1/d^2 with nothing
// but the lens's size to soften it, and by Lambert's cosine at the face.
//
// The profile is cut before the edge of the lamp's shadow map, so no light
// reaches a face the map cannot shadow; floodBeam says where.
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

// A flood map's size, texels square. A 120-degree beam's map opens to 153
// degrees (floodBeam), so a texel at its centre is about 0.8% of the distance
// from the lamp across, 2 cm at 2.5 m.
export const FLOOD_SHADOW_SIZE = 1024;

// The first texture unit of the flood maps in the house shader: 1 is the
// mesh texture, 2 the sun's map.
export const FLOOD_MAP_UNIT = 3;

export const DEFAULT_BEAM_DEGREES = 120;

// A flood's light output when its prop's settings give none: the common
// RGB pixel flood is sold as 10 W.
export const DEFAULT_WATTS = 10;

// What a pixel bulb puts out, taken as the same in every direction. An
// assumption, not a measurement: a 12 V WS2811 bullet pixel at full white
// draws about 0.5 W. Floods and bulbs are taken to turn watts into light
// alike, so only the ratio of their watts matters.
export const PIXEL_WATTS = 0.5;

// The widest beam drawn. A shadow map is a perspective frame, which cannot
// open to 180 degrees, so the light is cut at MAX_CUT_DEGREES off the axis,
// inside a map of at most 170; at 156 the beam's half-angle is still short of
// the cut by the narrowest fade (FLOOD.minFadeDegrees). A wider beamDegrees
// in the settings is drawn at this.
export const MAX_BEAM_DEGREES = 156;
const MAX_CUT_DEGREES = 84;
const MAX_MAP_DEGREES = 170;

export function clampBeam(beamDegrees: number): number {
  return Math.min(Math.max(beamDegrees, 1), MAX_BEAM_DEGREES);
}

export const FLOOD = {
  // The profile fades from where it is this share of its on-axis value to
  // where it is cutAt of it, and is dark past that: the lamp's housing. A
  // later cut keeps a little more light (a tenth would keep 97% of a
  // 120-degree lamp's, this 89%) but every degree widens the shadow map, and
  // at a tenth a 120-degree map's texels were 5.4 times the old ones' width,
  // at a quarter 2.
  fadeFrom: 0.4,
  cutAt: 0.25,
  minFadeDegrees: 6, // the narrowest fade, when the cut is held at MAX_CUT_DEGREES
  mapMarginDegrees: 1, // the shadow map's half-angle past the cut
  // The softening radius, as a share of the light spacing: the size of a
  // flood's lens. Pixels sit 3-4 inches apart, so this is 3-4 cm, the
  // radius of a 10 W flood's lens; nearer than that the lamp is no point.
  lensOfSpacing: 0.4,
  nearOfThrow: 0.02, // the map's near plane as a share of the throw
  headOfSpacing: 1.6, // a lamp head's half-width in light spacings (render/bulbs.ts)
  hazeGain: 1.0, // a beam's brightness in the air at Haze 100%, as a share of the light at hazeOfSpacing
  // The air in a beam is drawn as bright as a face this many light spacings
  // down its axis would be lit: about half a metre. A fixed distance, so the
  // haze follows the lamp's output and beam and not where it is aimed; 6
  // keeps a 10 W, 120-degree lamp's haze near what it was before floods had
  // watts.
  hazeOfSpacing: 6,
};

// One flood node, world space.
export interface FloodLamp {
  position: Vec3; // the lamp: the mean of its node's lights
  direction: Vec3; // unit, along the beam's axis
  throw: number; // distance down the axis to the point it is aimed at, > 0
  beamDegrees: number; // the full width of the beam, drawn at most MAX_BEAM_DEGREES
  watts: number; // its light output, > 0
  node: number; // index into the node colours
  lights: number[]; // its lights in the PixelBatch
}

// A beam's shape: I(theta) = I0 cos^m(theta), times a fade to zero from
// fadeFrom to the cut, never starting inside the half-angle. For 120 degrees
// m is 1, the fade runs from 66.4 degrees off the axis to the cut at 75.5
// (cos there is a quarter), and the map opens to 153. A narrow beam is cut
// where cos^m falls to a quarter too (40 degrees: m 11.1, fade from 22,
// cut at 28), so its map stays tight. Past about 142 degrees the cut is held
// at MAX_CUT_DEGREES.
export interface FloodBeam {
  m: number; // the profile's exponent
  cosHalf: number; // cos of the beam's half-angle, where the profile is a half
  cosFade: number; // cos of the angle the fade starts at
  cosCut: number; // cos of the cut, past which the lamp gives no light
  mapDegrees: number; // the shadow map's full cone, the cut and a margin inside it
}

export function floodBeam(beamDegrees: number): FloodBeam {
  const deg = Math.PI / 180;
  const half = (clampBeam(beamDegrees) / 2) * deg;
  const cosHalf = Math.cos(half);
  const m = Math.log(0.5) / Math.log(cosHalf);
  // The angle off the axis where the profile is share of its on-axis value.
  const at = (share: number): number => Math.acos(Math.pow(share, 1 / m));
  const cut = Math.min(at(FLOOD.cutAt), MAX_CUT_DEGREES * deg);
  const fade = Math.max(half, Math.min(at(FLOOD.fadeFrom), cut - FLOOD.minFadeDegrees * deg));
  return {
    m,
    cosHalf,
    cosFade: Math.cos(fade),
    cosCut: Math.cos(cut),
    mapDegrees: Math.min(2 * (cut / deg + FLOOD.mapMarginDegrees), MAX_MAP_DEGREES),
  };
}

// A flood's intensity on its axis, in bulbs of its colour: 2 (m + 1) times
// its watts over a pixel's (the header).
export function floodOnAxis(beamDegrees: number, watts: number): number {
  return (2 * (floodBeam(beamDegrees).m + 1) * watts) / PIXEL_WATTS;
}

// The flood's shadow frame: a perspective frame from the lamp down its axis,
// just wider than the cut, reaching past the farthest corner of the scene box.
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
  return spotShadowFrame(f.position, f.direction, floodBeam(f.beamDegrees).mapDegrees, near, far);
}

// The house shader's flood uniforms, MAX_FLOODS of each.
export interface FloodUniforms {
  count: number;
  pos: Float32Array; // 4 per flood: lamp xyz, softening radius (the lens)
  dir: Float32Array; // 4 per flood: unit axis, cos of the cut
  col: Float32Array; // 4 per flood: linear rgb on the axis, in the spill's terms, cos of the fade's start
  exp: Float32Array; // 1 per flood: the profile's exponent m
  spacing: number; // the light spacing the colours were scaled by
}

export function emptyFloodUniforms(): FloodUniforms {
  return {
    count: 0,
    pos: new Float32Array(MAX_FLOODS * 4),
    dir: new Float32Array(MAX_FLOODS * 4),
    col: new Float32Array(MAX_FLOODS * 4),
    exp: new Float32Array(MAX_FLOODS),
    spacing: 1,
  };
}

// Fills u for the first MAX_FLOODS lamps. colour(i, out, at) writes lamp i's
// linear colour, read as the spill reads a bulb's (controller output
// included). lightGain is the Light spill setting at the time of day and
// spacing the light spacing; the spill lights with lightGain * spacing^2, so
// the wash fades by day as the spill does. A lightGain of 0 lights none.
export function fillFloodUniforms(
  u: FloodUniforms,
  lamps: readonly FloodLamp[],
  lightGain: number,
  spacing: number,
  colour: (i: number, out: Float32Array, at: number) => void,
): void {
  const n = lightGain > 0 ? Math.min(lamps.length, MAX_FLOODS) : 0;
  u.count = n;
  u.spacing = spacing;
  const gain = lightGain * spacing * spacing;
  for (let i = 0; i < n; i++) {
    const f = lamps[i];
    const beam = floodBeam(f.beamDegrees);
    u.pos[i * 4] = f.position[0];
    u.pos[i * 4 + 1] = f.position[1];
    u.pos[i * 4 + 2] = f.position[2];
    u.pos[i * 4 + 3] = spacing * FLOOD.lensOfSpacing;
    u.dir[i * 4] = f.direction[0];
    u.dir[i * 4 + 1] = f.direction[1];
    u.dir[i * 4 + 2] = f.direction[2];
    u.dir[i * 4 + 3] = beam.cosCut;
    colour(i, u.col, i * 4);
    const k = gain * floodOnAxis(f.beamDegrees, f.watts);
    u.col[i * 4] *= k;
    u.col[i * 4 + 1] *= k;
    u.col[i * 4 + 2] *= k;
    u.col[i * 4 + 3] = beam.cosFade;
    u.exp[i] = beam.m;
  }
}

// The light flood i of u throws on a point with unit normal n, as the house
// shader's flood loop works it out but for the shadow map: rgb added to the
// light there. For tests and measurements.
export function floodWash(u: FloodUniforms, i: number, point: Vec3, n: Vec3): Vec3 {
  const dx = u.pos[i * 4] - point[0];
  const dy = u.pos[i * 4 + 1] - point[1];
  const dz = u.pos[i * 4 + 2] - point[2];
  const d2 = dx * dx + dy * dy + dz * dz;
  const inv = 1 / Math.sqrt(Math.max(d2, 1e-12));
  const l: Vec3 = [dx * inv, dy * inv, dz * inv];
  const c = -(l[0] * u.dir[i * 4] + l[1] * u.dir[i * 4 + 1] + l[2] * u.dir[i * 4 + 2]);
  const facing = n[0] * l[0] + n[1] * l[1] + n[2] * l[2];
  const cosCut = u.dir[i * 4 + 3];
  if (c <= cosCut || facing <= 0) return [0, 0, 0];
  const beam = Math.pow(c, u.exp[i]) * smoothstep(cosCut, u.col[i * 4 + 3], c);
  const r0 = u.pos[i * 4 + 3];
  const k = (beam * facing) / (d2 + r0 * r0);
  return [u.col[i * 4] * k, u.col[i * 4 + 1] * k, u.col[i * 4 + 2] * k];
}

// The colour flood i of u gives the air along its beam at haze (0..1): the
// light on a face FLOOD.hazeOfSpacing light spacings down its axis, times
// the haze. It follows the lamp's watts, beam and colour and the time of day
// as the wash does, and does not depend on the throw.
export function hazeColour(u: FloodUniforms, i: number, haze: number): Vec3 {
  const r = FLOOD.hazeOfSpacing * u.spacing;
  const k = (haze * FLOOD.hazeGain) / (r * r);
  return [u.col[i * 4] * k, u.col[i * 4 + 1] * k, u.col[i * 4 + 2] * k];
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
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
      const c = hazeColour(u, i, haze);
      gl.uniform3f(p.u_col, c[0], c[1], c[2]);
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
