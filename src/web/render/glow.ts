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

import { GLSL_SRGB, program } from './gl.ts';
import type { Program } from './gl.ts';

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
void main() {
  int idx = int(a_node);
  vec4 c = texelFetch(u_colors, ivec2(idx % u_texWidth, idx / u_texWidth), 0);
  vec3 lin;
  if (u_ctrl) {
    // The light the pixel gives: the displayed byte through the model's row of
    // the output table (src/core/controller-output.ts outputTableRow).
    ivec3 v = ivec3(round(c.rgb * 255.0));
    int row = int(a_outRow);
    lin = vec3(
      texelFetch(u_output, ivec2(v.r, row), 0).r,
      texelFetch(u_output, ivec2(v.g, row), 0).g,
      texelFetch(u_output, ivec2(v.b, row), 0).b) * c.a;
  } else {
    lin = srgbToLinear(c.rgb) * c.a;
  }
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
