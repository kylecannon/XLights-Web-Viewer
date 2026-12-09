// Cinematic look: the final pass. Mixes the bloom over the HDR scene, applies
// exposure, the ACES filmic curve (Stephen Hill's fit of the RRT and sRGB ODT,
// with its sRGB -> AP1 -> sRGB matrices), a slight vignette, the sRGB transfer
// function and a half-step of ordered noise against banding in the dark sky.

import { FULLSCREEN_VS, GLSL_SRGB, program } from './gl.ts';
import type { Program } from './gl.ts';

const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_scene;
uniform sampler2D u_bloom;
uniform bool u_hasBloom;
uniform float u_bloomStrength;
uniform float u_exposure;
uniform float u_vignette;
uniform vec2 u_aspect;
out vec4 o_color;
${GLSL_SRGB}
// sRGB -> AP1-ish input, RRT+ODT fit, back to sRGB (Hill, BakingLab ACES.hlsl).
const mat3 ACES_IN = mat3(
  0.59719, 0.07600, 0.02840,
  0.35458, 0.90834, 0.13383,
  0.04823, 0.01566, 0.83777);
const mat3 ACES_OUT = mat3(
   1.60475, -0.10208, -0.00327,
  -0.53108,  1.10813, -0.07276,
  -0.07367, -0.00605,  1.07602);
vec3 rrtOdtFit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 aces(vec3 c) {
  return clamp(ACES_OUT * rrtOdtFit(ACES_IN * c), 0.0, 1.0);
}
float hash(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}
void main() {
  vec3 hdr = texture(u_scene, v_uv).rgb;
  if (u_hasBloom) hdr = mix(hdr, texture(u_bloom, v_uv).rgb, u_bloomStrength);
  vec3 c = aces(hdr * u_exposure);
  vec2 p = (v_uv - 0.5) * u_aspect;
  c *= 1.0 - u_vignette * dot(p, p);
  vec3 s = linearToSrgb(c);
  s += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  o_color = vec4(s, 1.0);
}`;

export interface ToneOptions {
  exposure: number;
  bloomStrength: number; // 0..1, fraction of bloom mixed over the scene
  vignette: number; // 0 none; darkening at the corners
}

export class Tonemap {
  private readonly p: Program;
  private readonly vao: WebGLVertexArrayObject;

  constructor(gl: WebGL2RenderingContext) {
    this.p = program(gl, FULLSCREEN_VS, COMPOSITE_FS, ['u_scene', 'u_bloom', 'u_hasBloom', 'u_bloomStrength', 'u_exposure', 'u_vignette', 'u_aspect']);
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('createVertexArray failed');
    this.vao = vao;
  }

  // Draws to the bound framebuffer over the given viewport.
  draw(gl: WebGL2RenderingContext, scene: WebGLTexture, bloom: WebGLTexture | null, w: number, h: number, o: ToneOptions): void {
    const u = this.p.u;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.depthMask(false);
    gl.useProgram(this.p.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, scene);
    gl.uniform1i(u.u_scene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, bloom);
    gl.uniform1i(u.u_bloom, 1);
    gl.uniform1i(u.u_hasBloom, bloom ? 1 : 0);
    gl.uniform1f(u.u_bloomStrength, o.bloomStrength);
    gl.uniform1f(u.u_exposure, o.exposure);
    gl.uniform1f(u.u_vignette, o.vignette);
    const ax = w >= h ? w / h : 1;
    const ay = w >= h ? 1 : h / w;
    gl.uniform2f(u.u_aspect, ax / Math.hypot(ax, ay) * 2, ay / Math.hypot(ax, ay) * 2);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.depthMask(true);
  }

  dispose(gl: WebGL2RenderingContext): void {
    gl.deleteProgram(this.p.prog);
    gl.deleteVertexArray(this.vao);
  }
}
