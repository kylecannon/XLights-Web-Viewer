// Cinematic look: the lights themselves. Each light is drawn twice from the
// renderer's instance buffers (locations 0-6: corner, position, PixelSize,
// node, style, bulb radius, output table row):
//
// 1. the bulb: a disc of the bulb's world radius, premultiplied-alpha blended.
//    A lit bulb is a bright HDR core in its colour; an off bulb is a faint dark
//    glass bulb with a small sheen, so dark strings read as strings and not as
//    black holes;
// 2. the glow: an additive halo a few bulb radii wide, Gaussian, lit bulbs only.
//
// Both are camera-facing quads sized in world units. When a bulb's core would
// be smaller than u_minCorePx on screen it is drawn at that size with its
// energy scaled down by the area ratio (to no less than u_minEnergy), so a
// distant string stays visible without turning into a band of blown-out dots.
// Sprites are pulled toward the camera by their radius before projection (and
// scaled to keep their screen size), so a halo around a light mounted on a wall
// is not cut in half by that wall's depth.
//
// A light whose radius is 0 is a flood lamp's (floods.ts) and gets neither.
// LampPass draws a lamp head there instead: a small dark box facing its aim,
// with a lens on the front lit in the node's colour.

import { GLSL_SRGB, program } from './gl.ts';
import type { Program } from './gl.ts';
import { lampBasis } from './floods.ts';
import type { FloodLamp } from './floods.ts';

// A light's linear colour in a vertex shader that declares u_colors,
// u_texWidth, u_output and u_ctrl: node idx's colour, with u_ctrl through row
// of the output table (the displayed byte as the controller drives it,
// src/core/controller-output.ts outputTableRow), alpha scaling the light.
// The bulbs and the lamp lenses read it here; the CPU side is bulbs.ts
// lightColour.
const GLSL_NODE_LIGHT = `
vec3 nodeLight(int idx, int row) {
  vec4 c = texelFetch(u_colors, ivec2(idx % u_texWidth, idx / u_texWidth), 0);
  if (u_ctrl) {
    ivec3 v = ivec3(round(c.rgb * 255.0));
    return vec3(
      texelFetch(u_output, ivec2(v.r, row), 0).r,
      texelFetch(u_output, ivec2(v.g, row), 0).g,
      texelFetch(u_output, ivec2(v.b, row), 0).b) * c.a;
  }
  return srgbToLinear(c.rgb) * c.a;
}`;

const GLOW_VS = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec2 a_corner;   // -0.5..0.5
layout(location = 1) in vec3 a_pos;
layout(location = 2) in float a_size;    // the model's xLights PixelSize
layout(location = 3) in uint a_node;
layout(location = 5) in float a_radius;  // world units
layout(location = 6) in uint a_outRow;   // row of u_output (controller brightness and gamma)
uniform mat4 u_view;
uniform mat4 u_proj;
uniform vec2 u_viewport;
uniform sampler2D u_colors;
uniform int u_texWidth;
uniform int u_pass;          // 0 bulb, 1 halo
uniform float u_haloScale;
uniform float u_minCorePx;
uniform float u_floorPx;     // smallest core radius per unit of PixelSize, drawing-buffer px (0: none)
uniform float u_minEnergy;
uniform float u_haloMaxK;    // no halo once the core is enlarged this many times
uniform sampler2D u_output;  // 256 x rows, RGBA32F: light per displayed byte and channel
uniform bool u_ctrl;         // use the controller's brightness and gamma
out vec2 v_p;               // -1..1 over the sprite
flat out vec3 v_color;       // linear, energy-scaled
flat out float v_lit;        // 0 off .. 1 lit
flat out float v_cover;      // how much of the bulb disc is really there (off bulbs)
${GLSL_SRGB}
${GLSL_NODE_LIGHT}
void main() {
  // A radius of 0 is a flood lamp's light: LampPass draws its head instead.
  if (a_radius <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec3 lin = nodeLight(int(a_node), int(a_outRow));
  float peak = max(lin.r, max(lin.g, lin.b));
  v_lit = clamp(peak * 40.0, 0.0, 1.0);
  vec4 eye = u_view * vec4(a_pos, 1.0);
  float dist = -eye.z;
  if (dist <= 0.0 || (u_pass == 1 && peak <= 0.0)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float pxPerUnit = u_proj[1][1] * 0.5 * u_viewport.y / dist;
  float corePx = a_radius * pxPerUnit;
  // Enlarged to the smallest drawable size, and to the floor set from the
  // model's PixelSize, so dense props (snowflakes, a tree) seen from afar stay
  // readable the way xLights draws every node at its pixel size.
  float k = max(1.0, max(u_minCorePx, u_floorPx * a_size) / max(corePx, 1e-6));
  // A halo only for bulbs big enough on screen to have one; for smaller ones
  // the bloom is the glow. Skipping them keeps a 300k-light show from filling
  // tens of millions of blended fragments with halos a few pixels wide.
  float haloFade = 1.0 - smoothstep(1.0, u_haloMaxK, k);
  if (u_pass == 1 && haloFade <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float area = 1.0 / (k * k);
  // With a floor, an enlarged bulb keeps its brightness (it stands for the
  // node, as in xLights); with none, it spreads its light over the larger disc.
  float energy = u_floorPx > 0.0 ? 1.0 : max(area, u_minEnergy);
  v_color = lin * energy * (u_pass == 1 ? haloFade : 1.0);
  v_cover = area;
  float r = a_radius * k * (u_pass == 1 ? u_haloScale : 1.0);
  float pull = min(r, dist * 0.5);
  eye.xyz += normalize(-eye.xyz) * pull;
  float s = -eye.z / dist;
  eye.xy += a_corner * 2.0 * r * s;
  gl_Position = u_proj * eye;
  v_p = a_corner * 2.0;
}`;

const GLOW_FS = `#version 300 es
precision highp float;
precision highp int;
in vec2 v_p;
flat in vec3 v_color;
flat in float v_lit;
flat in float v_cover;
uniform int u_pass;
uniform float u_coreGain;
uniform float u_haloGain;
uniform vec3 u_glass;        // off bulb colour, linear
out vec4 o_color;
void main() {
  float d = length(v_p);
  if (d >= 1.0) discard;
  if (u_pass == 1) {
    // Gaussian halo reaching ~0 at the sprite edge.
    float g = exp(-d * d * 5.0) - exp(-5.0);
    o_color = vec4(v_color * (u_haloGain * g), 0.0);
    return;
  }
  float aa = max(fwidth(d), 1e-3);
  float edge = 1.0 - smoothstep(1.0 - aa * 1.5, 1.0, d);
  // Emissive core: slightly hotter in the middle.
  vec3 emit = v_color * u_coreGain * (1.15 - 0.3 * d * d);
  // Off bulb: dark glass, a little lighter at the rim, a small sheen up-left.
  float sheen = exp(-dot(v_p - vec2(-0.35, 0.4), v_p - vec2(-0.35, 0.4)) * 18.0);
  vec3 glass = u_glass * (0.7 + 0.6 * d * d) + u_glass * 6.0 * sheen;
  float cover = mix(v_cover, 1.0, v_lit);
  float a = edge * cover;
  o_color = vec4((emit + glass * (1.0 - v_lit)) * a, a);
}`;

const UNIFORMS = [
  'u_view', 'u_proj', 'u_viewport', 'u_colors', 'u_texWidth', 'u_pass', 'u_haloScale', 'u_minCorePx', 'u_floorPx', 'u_minEnergy',
  'u_coreGain', 'u_haloGain', 'u_glass', 'u_haloMaxK', 'u_output', 'u_ctrl',
];

export interface GlowOptions {
  coreGain: number; // HDR multiplier of a full-on bulb core
  haloGain: number; // peak of the halo relative to the bulb colour
  haloScale: number; // halo radius in bulb radii
  minCorePx: number; // smallest core radius drawn, drawing-buffer pixels
  bulbFloor: number; // smallest core diameter as a share of the model's PixelSize, CSS pixels; 0 keeps physical sizes
  minEnergy: number; // floor of the energy scale for enlarged distant bulbs
  haloMaxK: number; // halos fade out as a bulb is enlarged from 1x to this many times its size
  glass: [number, number, number]; // off bulb colour, linear
  // Light each bulb with its controller's brightness and gamma (the output
  // table) instead of reading its colour as sRGB.
  controllerBrightness: boolean;
}

export interface GlowRange {
  vao: WebGLVertexArrayObject;
  count: number;
}

export class GlowPass {
  private readonly p: Program;
  private readonly f1 = new Float32Array(16);
  private readonly f2 = new Float32Array(16);

  constructor(gl: WebGL2RenderingContext) {
    this.p = program(gl, GLOW_VS, GLOW_FS, UNIFORMS);
  }

  dispose(gl: WebGL2RenderingContext): void {
    gl.deleteProgram(this.p.prog);
  }

  // Depth test on, depth writes off; blending is set per pass here.
  draw(
    gl: WebGL2RenderingContext,
    ranges: GlowRange[],
    colourTex: WebGLTexture,
    texWidth: number,
    outputTex: WebGLTexture | null,
    view: Float64Array,
    proj: Float64Array,
    w: number,
    h: number,
    o: GlowOptions,
  ): void {
    const u = this.p.u;
    gl.useProgram(this.p.prog);
    this.f1.set(view);
    this.f2.set(proj);
    gl.uniformMatrix4fv(u.u_view, false, this.f1);
    gl.uniformMatrix4fv(u.u_proj, false, this.f2);
    gl.uniform2f(u.u_viewport, w, h);
    gl.uniform1i(u.u_texWidth, texWidth);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, colourTex);
    gl.uniform1i(u.u_colors, 0);
    // Unit 2: unit 1 carries the mesh pass's mipmapping sampler object, which
    // would make the mipless float table incomplete.
    const ctrl = o.controllerBrightness && outputTex !== null;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindSampler(2, null);
    gl.bindTexture(gl.TEXTURE_2D, ctrl ? outputTex : null);
    gl.uniform1i(u.u_output, 2);
    gl.uniform1i(u.u_ctrl, ctrl ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(u.u_haloScale, o.haloScale);
    gl.uniform1f(u.u_minCorePx, o.minCorePx);
    // PixelSize is a diameter in CSS pixels; the shader works in drawing-buffer
    // pixels and radii.
    const cssH = (gl.canvas as HTMLCanvasElement).clientHeight;
    const ratio = cssH > 0 ? h / cssH : 1;
    gl.uniform1f(u.u_floorPx, Math.max(0, o.bulbFloor) * 0.5 * ratio);
    gl.uniform1f(u.u_minEnergy, o.minEnergy);
    gl.uniform1f(u.u_haloMaxK, Math.max(1.001, o.haloMaxK));
    gl.uniform1f(u.u_coreGain, o.coreGain);
    gl.uniform1f(u.u_haloGain, o.haloGain);
    gl.uniform3f(u.u_glass, o.glass[0], o.glass[1], o.glass[2]);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    // 1. bulbs, premultiplied alpha over the scene
    gl.uniform1i(u.u_pass, 0);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const r of ranges) {
      gl.bindVertexArray(r.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, r.count);
    }
    // 2. halos, additive
    gl.uniform1i(u.u_pass, 1);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (const r of ranges) {
      gl.bindVertexArray(r.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, r.count);
    }
    gl.bindVertexArray(null);
    gl.depthMask(true);
  }
}

// ------------------------------------------------------------------ lamp heads

// A lamp head in units of its half-width, looking down +z: a box behind the
// lens, a framed lens on the front face at z = 0 (so the lens sits where the
// node is), and a short knuckle under it. Per vertex: position, normal, and
// 1 on the lens, 0 on the housing.
function lampHeadMesh(): Float32Array {
  const v: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], n: number[], part: number): void => {
    for (const p of [a, b, c, a, c, d]) v.push(p[0], p[1], p[2], n[0], n[1], n[2], part);
  };
  // A box's faces, all but the front (+z) one when open is set.
  const box = (lo: number[], hi: number[], open: boolean): void => {
    const [x0, y0, z0] = lo;
    const [x1, y1, z1] = hi;
    quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [0, 0, -1], 0);
    quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], 0);
    quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0], 0);
    quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], 0);
    quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [0, 1, 0], 0);
    if (!open) quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], 0);
  };
  const W = 1;
  const H = 0.8;
  const lw = 0.82;
  const lh = 0.62;
  box([-W, -H, -0.9], [W, H, 0], true);
  // The front: the lens, and the frame round it.
  quad([-lw, -lh, 0], [lw, -lh, 0], [lw, lh, 0], [-lw, lh, 0], [0, 0, 1], 1);
  quad([-W, -H, 0], [W, -H, 0], [W, -lh, 0], [-W, -lh, 0], [0, 0, 1], 0);
  quad([-W, lh, 0], [W, lh, 0], [W, H, 0], [-W, H, 0], [0, 0, 1], 0);
  quad([-W, -lh, 0], [-lw, -lh, 0], [-lw, lh, 0], [-W, lh, 0], [0, 0, 1], 0);
  quad([lw, -lh, 0], [W, -lh, 0], [W, lh, 0], [lw, lh, 0], [0, 0, 1], 0);
  box([-0.2, -1.5, -0.6], [0.2, -H, -0.25], false);
  return new Float32Array(v);
}

const LAMP_VS = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in float a_part;
layout(location = 3) in vec4 a_lamp;    // the lens centre xyz, half-width (world)
layout(location = 4) in vec3 a_right;
layout(location = 5) in vec3 a_up;
layout(location = 6) in vec3 a_fwd;     // toward the aim
layout(location = 7) in uvec2 a_ids;    // node, output table row
uniform mat4 u_view;
uniform mat4 u_proj;
uniform vec2 u_viewport;
uniform float u_minPx;     // smallest half-width drawn, drawing-buffer px
uniform sampler2D u_colors;
uniform int u_texWidth;
uniform sampler2D u_output;
uniform bool u_ctrl;
out vec3 v_world;
out vec3 v_n;
out float v_part;
flat out vec3 v_lens;      // the node's light, linear
${GLSL_SRGB}
${GLSL_NODE_LIGHT}
void main() {
  v_lens = nodeLight(int(a_ids.x), int(a_ids.y));
  float dist = max(-(u_view * vec4(a_lamp.xyz, 1.0)).z, 1e-3);
  float pxPerUnit = u_proj[1][1] * 0.5 * u_viewport.y / dist;
  float s = max(a_lamp.w, u_minPx / pxPerUnit);
  v_world = a_lamp.xyz + (a_right * a_pos.x + a_up * a_pos.y + a_fwd * a_pos.z) * s;
  v_n = a_right * a_normal.x + a_up * a_normal.y + a_fwd * a_normal.z;
  v_part = a_part;
  gl_Position = u_proj * u_view * vec4(v_world, 1.0);
}`;

// The housing is dark painted metal, lit by the sky and the sun; the lens
// shines in the node's colour, brightest seen head on, and when the node is
// off it is dark glass that catches the sky.
const LAMP_FS = `#version 300 es
precision highp float;
in vec3 v_world;
in vec3 v_n;
in float v_part;
flat in vec3 v_lens;
uniform vec3 u_eye;
uniform vec3 u_ambient;
uniform vec3 u_sunDir;
uniform vec3 u_sunColor;
uniform float u_lensGain;
uniform vec3 u_glass;
out vec4 o_color;
void main() {
  vec3 n = normalize(v_n);
  vec3 v = normalize(u_eye - v_world);
  float camCos = abs(dot(n, v));
  if (v_part > 0.5) {
    float peak = max(v_lens.r, max(v_lens.g, v_lens.b));
    float lit = clamp(peak * 40.0, 0.0, 1.0);
    vec3 emit = v_lens * u_lensGain * (0.35 + 0.65 * max(dot(n, v), 0.0));
    vec3 glass = u_glass * (1.5 + 2.0 * (1.0 - camCos)) + u_sunColor * 0.04 * pow(max(dot(reflect(-v, n), u_sunDir), 0.0), 16.0);
    o_color = vec4(emit + glass * (1.0 - lit), 1.0);
    return;
  }
  vec3 albedo = vec3(0.03, 0.031, 0.034);
  vec3 light = u_ambient * (0.35 + 0.65 * camCos) + u_sunColor * max(dot(n, u_sunDir), 0.0);
  // A little sheen on the edges, so a head reads against a dark lawn.
  float rim = pow(1.0 - camCos, 3.0);
  o_color = vec4(albedo * light + u_ambient * 0.05 * rim, 1.0);
}`;

const LAMP_UNIFORMS = [
  'u_view', 'u_proj', 'u_viewport', 'u_minPx', 'u_colors', 'u_texWidth', 'u_output', 'u_ctrl',
  'u_eye', 'u_ambient', 'u_sunDir', 'u_sunColor', 'u_lensGain', 'u_glass',
];

// Floats per lamp in the instance buffer: lens centre and half-width, then
// right, up and forward.
const LAMP_FLOATS = 13;

// The light a lamp head is drawn in: the house shader's ambient and sun.
export interface LampLight {
  ambient: [number, number, number];
  sunDir: [number, number, number];
  sunColour: [number, number, number];
}

// Draws a lamp head for each flood lamp, opaque, with depth writes.
export class LampPass {
  private readonly p: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly bufs: WebGLBuffer[];
  private readonly vertices: number;
  private count = 0;
  private version = -1;
  private readonly f1 = new Float32Array(16);
  private readonly f2 = new Float32Array(16);

  constructor(gl: WebGL2RenderingContext) {
    this.p = program(gl, LAMP_VS, LAMP_FS, LAMP_UNIFORMS);
    const mesh = lampHeadMesh();
    this.vertices = mesh.length / 7;
    const vao = gl.createVertexArray();
    const meshBuf = gl.createBuffer();
    const instBuf = gl.createBuffer();
    const idBuf = gl.createBuffer();
    if (!vao || !meshBuf || !instBuf || !idBuf) throw new Error('createBuffer failed');
    this.vao = vao;
    this.bufs = [meshBuf, instBuf, idBuf];
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, meshBuf);
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24);
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    const stride = LAMP_FLOATS * 4;
    const inst: [number, number, number][] = [[3, 4, 0], [4, 3, 16], [5, 3, 28], [6, 3, 40]];
    for (const [loc, size, offset] of inst) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, idBuf);
    gl.enableVertexAttribArray(7);
    gl.vertexAttribIPointer(7, 2, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(7, 1);
    gl.bindVertexArray(null);
  }

  // The heads to draw, when version differs from the last: one per lamp,
  // halfWidth world units across from the lens centre, rows[i] lamp i's row
  // of the output table.
  update(gl: WebGL2RenderingContext, version: number, lamps: readonly FloodLamp[], rows: readonly number[], halfWidth: number): void {
    if (version === this.version) return;
    this.version = version;
    const n = lamps.length;
    const data = new Float32Array(Math.max(1, n) * LAMP_FLOATS);
    const ids = new Uint32Array(Math.max(1, n) * 2);
    lamps.forEach((f, i) => {
      const { right, up } = lampBasis(f.direction);
      data.set([f.position[0], f.position[1], f.position[2], halfWidth, ...right, ...up, ...f.direction], i * LAMP_FLOATS);
      ids[i * 2] = f.node;
      ids[i * 2 + 1] = rows[i] ?? 0;
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs[1]);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs[2]);
    gl.bufferData(gl.ARRAY_BUFFER, ids, gl.DYNAMIC_DRAW);
    this.count = n;
  }

  draw(
    gl: WebGL2RenderingContext,
    colourTex: WebGLTexture,
    texWidth: number,
    outputTex: WebGLTexture | null,
    view: Float64Array,
    proj: Float64Array,
    eye: [number, number, number],
    w: number,
    h: number,
    o: GlowOptions,
    light: LampLight,
  ): void {
    if (this.count === 0) return;
    const u = this.p.u;
    gl.useProgram(this.p.prog);
    this.f1.set(view);
    this.f2.set(proj);
    gl.uniformMatrix4fv(u.u_view, false, this.f1);
    gl.uniformMatrix4fv(u.u_proj, false, this.f2);
    gl.uniform2f(u.u_viewport, w, h);
    gl.uniform1f(u.u_minPx, Math.max(2, o.minCorePx * 2.5));
    gl.uniform1i(u.u_texWidth, texWidth);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, colourTex);
    gl.uniform1i(u.u_colors, 0);
    const ctrl = o.controllerBrightness && outputTex !== null;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindSampler(2, null);
    gl.bindTexture(gl.TEXTURE_2D, ctrl ? outputTex : null);
    gl.uniform1i(u.u_output, 2);
    gl.uniform1i(u.u_ctrl, ctrl ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform3f(u.u_eye, eye[0], eye[1], eye[2]);
    gl.uniform3f(u.u_ambient, light.ambient[0], light.ambient[1], light.ambient[2]);
    gl.uniform3f(u.u_sunDir, light.sunDir[0], light.sunDir[1], light.sunDir[2]);
    gl.uniform3f(u.u_sunColor, light.sunColour[0], light.sunColour[1], light.sunColour[2]);
    gl.uniform1f(u.u_lensGain, o.coreGain);
    gl.uniform3f(u.u_glass, o.glass[0], o.glass[1], o.glass[2]);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, this.vertices, this.count);
    gl.bindVertexArray(null);
  }

  dispose(gl: WebGL2RenderingContext): void {
    gl.deleteProgram(this.p.prog);
    gl.deleteVertexArray(this.vao);
    for (const b of this.bufs) gl.deleteBuffer(b);
  }
}
