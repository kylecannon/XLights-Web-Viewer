// Cinematic look: bloom over a mip chain, after Jorge Jimenez, "Next
// Generation Post Processing in Call of Duty: Advanced Warfare" (SIGGRAPH 2014):
// a 13-tap downsample (the first one with a Karis average, which keeps single
// very bright pixels from flickering), then a 3x3 tent upsample added back up
// the chain. No threshold: every pixel blooms in proportion to its energy, and
// the composite mixes a small fraction of the result over the scene.

import { FULLSCREEN_VS, framebufferFor, makeTexture2D, program } from './gl.ts';
import type { Program } from './gl.ts';

const DOWN_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_src;
uniform vec2 u_texel;      // source texel size
uniform bool u_karis;
out vec4 o_color;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 avg4(vec3 a, vec3 b, vec3 c, vec3 d) { return (a + b + c + d) * 0.25; }
void main() {
  vec2 t = u_texel;
  vec3 a = texture(u_src, v_uv + t * vec2(-2.0,  2.0)).rgb;
  vec3 b = texture(u_src, v_uv + t * vec2( 0.0,  2.0)).rgb;
  vec3 c = texture(u_src, v_uv + t * vec2( 2.0,  2.0)).rgb;
  vec3 d = texture(u_src, v_uv + t * vec2(-2.0,  0.0)).rgb;
  vec3 e = texture(u_src, v_uv).rgb;
  vec3 f = texture(u_src, v_uv + t * vec2( 2.0,  0.0)).rgb;
  vec3 g = texture(u_src, v_uv + t * vec2(-2.0, -2.0)).rgb;
  vec3 h = texture(u_src, v_uv + t * vec2( 0.0, -2.0)).rgb;
  vec3 i = texture(u_src, v_uv + t * vec2( 2.0, -2.0)).rgb;
  vec3 j = texture(u_src, v_uv + t * vec2(-1.0,  1.0)).rgb;
  vec3 k = texture(u_src, v_uv + t * vec2( 1.0,  1.0)).rgb;
  vec3 l = texture(u_src, v_uv + t * vec2(-1.0, -1.0)).rgb;
  vec3 m = texture(u_src, v_uv + t * vec2( 1.0, -1.0)).rgb;
  vec3 r;
  if (u_karis) {
    vec3 g0 = avg4(j, k, l, m);
    vec3 g1 = avg4(a, b, d, e);
    vec3 g2 = avg4(b, c, e, f);
    vec3 g3 = avg4(d, e, g, h);
    vec3 g4 = avg4(e, f, h, i);
    float w0 = 0.5 / (1.0 + luma(g0));
    float w1 = 0.125 / (1.0 + luma(g1));
    float w2 = 0.125 / (1.0 + luma(g2));
    float w3 = 0.125 / (1.0 + luma(g3));
    float w4 = 0.125 / (1.0 + luma(g4));
    r = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
  } else {
    r = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  o_color = vec4(max(r, vec3(0.0)), 1.0);
}`;

const UP_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_src;
uniform vec2 u_radius;     // tent radius in uv
out vec4 o_color;
void main() {
  vec2 r = u_radius;
  vec3 s = texture(u_src, v_uv + vec2(-r.x,  r.y)).rgb
         + texture(u_src, v_uv + vec2( 0.0,  r.y)).rgb * 2.0
         + texture(u_src, v_uv + vec2( r.x,  r.y)).rgb
         + texture(u_src, v_uv + vec2(-r.x,  0.0)).rgb * 2.0
         + texture(u_src, v_uv).rgb * 4.0
         + texture(u_src, v_uv + vec2( r.x,  0.0)).rgb * 2.0
         + texture(u_src, v_uv + vec2(-r.x, -r.y)).rgb
         + texture(u_src, v_uv + vec2( 0.0, -r.y)).rgb * 2.0
         + texture(u_src, v_uv + vec2( r.x, -r.y)).rgb;
  o_color = vec4(s / 16.0, 1.0);
}`;

interface Mip {
  w: number;
  h: number;
  tex: WebGLTexture;
  fb: WebGLFramebuffer;
}

export const BLOOM_LEVELS = 6;

export class Bloom {
  private readonly down: Program;
  private readonly up: Program;
  private readonly vao: WebGLVertexArrayObject;
  private readonly internal: number;
  private mips: Mip[] = [];
  private w = 0;
  private h = 0;

  constructor(gl: WebGL2RenderingContext, internalFormat: number) {
    this.down = program(gl, FULLSCREEN_VS, DOWN_FS, ['u_src', 'u_texel', 'u_karis']);
    this.up = program(gl, FULLSCREEN_VS, UP_FS, ['u_src', 'u_radius']);
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('createVertexArray failed');
    this.vao = vao;
    this.internal = internalFormat;
  }

  get levels(): number {
    return this.mips.length;
  }

  resize(gl: WebGL2RenderingContext, w: number, h: number): void {
    if (w === this.w && h === this.h && this.mips.length) return;
    this.releaseMips(gl);
    this.w = w;
    this.h = h;
    let mw = w;
    let mh = h;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      mw = Math.max(1, mw >> 1);
      mh = Math.max(1, mh >> 1);
      const tex = makeTexture2D(gl, this.internal, mw, mh, gl.LINEAR);
      const fb = framebufferFor(gl, tex);
      this.mips.push({ w: mw, h: mh, tex, fb });
      if (mw <= 2 || mh <= 2) break;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Runs the chain from src (w x h) and returns the bloom texture (half size).
  // Leaves blending off and framebuffer bindings changed.
  run(gl: WebGL2RenderingContext, src: WebGLTexture, srcW: number, srcH: number, radiusPx: number): WebGLTexture | null {
    if (!this.mips.length) return null;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.depthMask(false);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.useProgram(this.down.prog);
    gl.uniform1i(this.down.u.u_src, 0);
    let sw = srcW;
    let sh = srcH;
    let s = src;
    for (let i = 0; i < this.mips.length; i++) {
      const m = this.mips[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, m.fb);
      gl.viewport(0, 0, m.w, m.h);
      gl.bindTexture(gl.TEXTURE_2D, s);
      gl.uniform2f(this.down.u.u_texel, 1 / sw, 1 / sh);
      gl.uniform1i(this.down.u.u_karis, i === 0 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      s = m.tex;
      sw = m.w;
      sh = m.h;
    }
    gl.useProgram(this.up.prog);
    gl.uniform1i(this.up.u.u_src, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = this.mips.length - 1; i > 0; i--) {
      const from = this.mips[i];
      const to = this.mips[i - 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fb);
      gl.viewport(0, 0, to.w, to.h);
      gl.bindTexture(gl.TEXTURE_2D, from.tex);
      gl.uniform2f(this.up.u.u_radius, radiusPx / from.w, radiusPx / from.h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    return this.mips[0].tex;
  }

  private releaseMips(gl: WebGL2RenderingContext): void {
    for (const m of this.mips) {
      gl.deleteFramebuffer(m.fb);
      gl.deleteTexture(m.tex);
    }
    this.mips = [];
    this.w = 0;
    this.h = 0;
  }

  dispose(gl: WebGL2RenderingContext): void {
    this.releaseMips(gl);
    gl.deleteProgram(this.down.prog);
    gl.deleteProgram(this.up.prog);
    gl.deleteVertexArray(this.vao);
  }
}
