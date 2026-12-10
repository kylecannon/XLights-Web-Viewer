// Shadow maps for the cinematic look: a depth texture drawn from a light, and
// the GLSL that looks it up with soft (PCF) edges.
//
// The sun uses sunShadowFrame, an orthographic frame fitted to the house
// meshes. A spot light (a flood lamp) can use spotShadowFrame, a perspective
// one, with its own ShadowMap: the map, the depth pass and the lookup do not
// care which projection drew them.
//
// A map is drawn only when its frame's version changes (the meshes or the
// light moved), never per frame; ShadowMap.builds counts the draws. Every map
// is drawn by one ShadowDepthPass per GL context, its program and framebuffer
// shared.
//
// Bias against acne comes in two parts: the depth pass draws with a
// slope-scaled polygon offset, and the receiver looks the map up from a point
// lifted off its surface along the normal by LIFT_TEXELS of the map's texels
// there (shadowLift, then GLSL_SHADOW scales it by the light's clip w, so a
// spot light's lift grows with distance from the lamp as its texels do).
//
// A GPU that cannot render into a depth texture gets no shadows: the map
// records why in failed and is never drawn, and everything else still works.

import { mat4Multiply, mat4Ortho, mat4Perspective } from '../../core/math.ts';
import type { Mat4, Vec3 } from '../../core/math.ts';
import { program } from './gl.ts';
import type { Program } from './gl.ts';
import type { MeshGpu } from './meshgpu.ts';

export interface Box {
  min: [number, number, number];
  max: [number, number, number];
}

export interface ShadowFrame {
  viewProj: Mat4; // world -> the light's clip space
  // World size of the map's footprint across x and y where the light's clip w
  // is 1. An orthographic frame has w 1 everywhere, so this is the whole map;
  // a perspective frame has w the distance down its axis, so this is the size
  // one unit from the light. At a point whose clip w is w, one texel of a map
  // size texels across is extent / size * w wide.
  extent: [number, number];
}

// How far a receiver's lookup point is lifted off its surface, in texels of
// the map at that point: enough to clear the filter's reach on a sloped
// surface without the shadow leaving its caster.
export const LIFT_TEXELS = 1.5;

// The lift for frame on a map size texels across, in world units per unit of
// the light's clip w. GLSL_SHADOW multiplies it by the receiver's clip w.
export function shadowLift(frame: ShadowFrame, size: number): number {
  return (Math.max(frame.extent[0], frame.extent[1]) / size) * LIFT_TEXELS;
}

// The sun's map size, texels square. 2048 x 2048 x 32 bits is 16 MB.
export const SUN_SHADOW_SIZE = 2048;

// Empty texels kept round the casters' footprint, so a lookup at the edge of
// the map, filter taps included, reads empty (lit) depth.
const PAD_TEXELS = 4;

// A view matrix looking along forward from eye: x right, y up, the light
// looking down its own -z.
function lookAlong(eye: Vec3, forward: Vec3): Mat4 {
  const f = norm(forward);
  const ref: Vec3 = Math.abs(f[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
  const r = norm(cross(f, ref));
  const u = cross(r, f);
  const m = new Float64Array(16);
  m[0] = r[0];
  m[4] = r[1];
  m[8] = r[2];
  m[1] = u[0];
  m[5] = u[1];
  m[9] = u[2];
  m[2] = -f[0];
  m[6] = -f[1];
  m[10] = -f[2];
  m[12] = -(r[0] * eye[0] + r[1] * eye[1] + r[2] * eye[2]);
  m[13] = -(u[0] * eye[0] + u[1] * eye[1] + u[2] * eye[2]);
  m[14] = f[0] * eye[0] + f[1] * eye[1] + f[2] * eye[2];
  m[15] = 1;
  return m;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, -1];
}

// The sun's frame: toward is the unit vector toward the sun, casters the world
// boxes of the meshes that cast, groundY the height of the ground plane under
// them (or null). Null with no caster or a sun at or below the horizon.
//
// Across x and y the frame covers the casters and nothing more: under a
// parallel light a shadow lands at the same light-space x and y as whatever
// casts it, so nothing outside that footprint can be shadowed, and fitting
// the far wider ground plane would spread the texels thin. In depth it runs
// from the casters' sunward side down the sun's rays to the ground, where a
// low sun throws the longest shadows.
export function sunShadowFrame(toward: Vec3, casters: readonly (Box | null)[], groundY: number | null, size: number = SUN_SHADOW_SIZE): ShadowFrame | null {
  const d = norm(toward);
  if (!(d[1] > 0.01)) return null;
  let lo: Vec3 = [Infinity, Infinity, Infinity];
  let hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of casters) {
    if (!b) continue;
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], b.min[k]);
      hi[k] = Math.max(hi[k], b.max[k]);
    }
  }
  if (!(lo[0] <= hi[0] && lo[1] <= hi[1] && lo[2] <= hi[2])) return null;
  const centre: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const view = lookAlong(centre, [-d[0], -d[1], -d[2]]);
  // Light space of every box corner. z is the height above the centre along
  // the sun: larger is nearer the sun.
  const a: Vec3 = [Infinity, Infinity, Infinity];
  const b: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const box of casters) {
    if (!box) continue;
    for (let c = 0; c < 8; c++) {
      const x = c & 1 ? box.max[0] : box.min[0];
      const y = c & 2 ? box.max[1] : box.min[1];
      const z = c & 4 ? box.max[2] : box.min[2];
      for (let k = 0; k < 3; k++) {
        const v = view[k] * x + view[4 + k] * y + view[8 + k] * z + view[12 + k];
        if (v < a[k]) a[k] = v;
        if (v > b[k]) b[k] = v;
      }
    }
  }
  const padX = ((b[0] - a[0]) * PAD_TEXELS) / size;
  const padY = ((b[1] - a[1]) * PAD_TEXELS) / size;
  a[0] -= padX;
  b[0] += padX;
  a[1] -= padY;
  b[1] += padY;
  // Down each footprint corner's ray to the ground: the ground there is the
  // farthest receiver. The point at light-space (x, y, s) is
  // centre + r x + u y + d s; solve its world y for groundY.
  if (groundY !== null && Number.isFinite(groundY)) {
    const ry = view[4];
    const uy = view[5];
    for (let c = 0; c < 4; c++) {
      const x = c & 1 ? b[0] : a[0];
      const y = c & 2 ? b[1] : a[1];
      const s = (groundY - centre[1] - ry * x - uy * y) / d[1];
      if (s < a[2]) a[2] = s;
    }
  }
  const depth = b[2] - a[2];
  const margin = depth * 0.01 + 1;
  // Near and far are distances down -z, the light's forward.
  const proj = mat4Ortho(a[0], b[0], a[1], b[1], -(b[2] + margin), -(a[2] - margin));
  return { viewProj: mat4Multiply(proj, view), extent: [b[0] - a[0], b[1] - a[1]] };
}

// A spot light's frame: at position, aimed along direction, with a cone of
// coneDegrees across and depth from near to far.
export function spotShadowFrame(position: Vec3, direction: Vec3, coneDegrees: number, near: number, far: number): ShadowFrame {
  const fov = (Math.min(Math.max(coneDegrees, 1), 170) * Math.PI) / 180;
  const view = lookAlong(position, direction);
  const proj = mat4Perspective(fov, 1, near, far);
  const across = 2 * Math.tan(fov / 2);
  return { viewProj: mat4Multiply(proj, view), extent: [across, across] };
}

// GLSL: how much light reaches world, whose unit normal is n, from the map
// drawn with vp, whose texels are texel wide in uv. The lookup point is lifted
// along n by lift (shadowLift) times the light's clip w there. Sixteen
// hardware-filtered taps one texel apart: a soft edge about five texels wide.
// Outside the map is lit; a receiver past the far plane is compared as if at
// it, so the ground beyond still darkens under a caster.
export const GLSL_SHADOW = `
float shadowPcf(highp sampler2DShadow map, mat4 vp, vec3 world, vec3 n, float lift, vec2 texel) {
  float w = (vp * vec4(world, 1.0)).w;
  if (w <= 0.0) return 1.0;
  vec4 clip = vp * vec4(world + n * (lift * w), 1.0);
  if (clip.w <= 0.0) return 1.0;
  vec3 p = clip.xyz / clip.w * 0.5 + 0.5;
  if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0) return 1.0;
  p.z = clamp(p.z, 0.0, 1.0);
  float s = 0.0;
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      vec2 o = (vec2(float(i), float(j)) - 1.5) * texel;
      s += texture(map, vec3(p.xy + o, p.z));
    }
  }
  return s * (1.0 / 16.0);
}`;

const DEPTH_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
uniform mat4 u_mvp;
void main() {
  gl_Position = u_mvp * vec4(a_pos, 1.0);
}`;

const DEPTH_FS = `#version 300 es
precision mediump float;
void main() {}`;

// Slope-scaled depth bias in the depth pass (glPolygonOffset factor, units).
const OFFSET_FACTOR = 2.0;
const OFFSET_UNITS = 4.0;

// The depth pass: one program and one framebuffer per GL context, shared by
// every ShadowMap, which attaches its own texture to draw.
export class ShadowDepthPass {
  private readonly fb: WebGLFramebuffer;
  private readonly prog: Program;
  private readonly f1 = new Float32Array(16);

  constructor(gl: WebGL2RenderingContext) {
    const fb = gl.createFramebuffer();
    if (!fb) throw new Error('createFramebuffer failed');
    this.fb = fb;
    this.prog = program(gl, DEPTH_VS, DEPTH_FS, ['u_mvp']);
  }

  // Makes t the depth target and leaves the pass's framebuffer bound. Returns
  // whether the GPU can render into it.
  bind(gl: WebGL2RenderingContext, t: WebGLTexture): boolean {
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, t, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  }

  // Clears t (size texels square) to the far plane and draws the casters'
  // opaque triangles into it with viewProj. Leaves the default framebuffer
  // bound; the caller sets its own viewport after.
  draw(gl: WebGL2RenderingContext, t: WebGLTexture, size: number, viewProj: Mat4, casters: readonly MeshGpu[]): void {
    this.bind(gl, t);
    gl.viewport(0, 0, size, size);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(OFFSET_FACTOR, OFFSET_UNITS);
    gl.useProgram(this.prog.prog);
    for (const m of casters) {
      if (m.wireframe) continue;
      this.f1.set(mat4Multiply(viewProj, m.model));
      gl.uniformMatrix4fv(this.prog.u.u_mvp, false, this.f1);
      gl.bindVertexArray(m.vao);
      for (const g of m.groups) {
        const mat = g.material >= 0 ? m.materials[g.material] : null;
        if (mat && !mat.opaque) continue; // glass lets the sun through
        gl.drawArrays(gl.TRIANGLES, g.first, g.count);
      }
    }
    gl.bindVertexArray(null);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(0, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  dispose(gl: WebGL2RenderingContext): void {
    gl.deleteFramebuffer(this.fb);
    gl.deleteProgram(this.prog.prog);
  }
}

// A light's depth texture. Until the first draw it is 1 x 1 and holds the far
// plane, so a shader can always have it bound. If the GPU cannot render into
// it, at 1 x 1 or at full size, failed says why, the 1 x 1 texture stays bound
// and the map is never drawn: no shadows, nothing else lost.
export class ShadowMap {
  // Depth draws so far: one per frame version, not one per frame.
  builds = 0;
  failed: string | null = null;
  private readonly want: number;
  private tex: WebGLTexture;
  private texSize = 1;
  private version = -1;
  private readonly pass: ShadowDepthPass;

  constructor(gl: WebGL2RenderingContext, pass: ShadowDepthPass, size: number) {
    this.pass = pass;
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.want = Math.max(1, Math.min(size, max));
    this.tex = depthTexture(gl, 1);
    if (pass.bind(gl, this.tex)) {
      gl.clearDepth(1);
      gl.depthMask(true);
      gl.disable(gl.SCISSOR_TEST);
      gl.clear(gl.DEPTH_BUFFER_BIT);
    } else {
      this.failed = 'this GPU cannot render into a depth texture';
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // The depth texture, compare mode on: bind it to a sampler2DShadow.
  get texture(): WebGLTexture {
    return this.tex;
  }

  // Texels across (and down) the texture as it is now.
  get size(): number {
    return this.texSize;
  }

  // Draws the casters into the map with viewProj, if version differs from the
  // one last drawn, allocating the full-size texture on the first draw.
  // Returns whether it drew; false for good once the map has failed.
  update(gl: WebGL2RenderingContext, version: number, viewProj: Mat4, casters: readonly MeshGpu[]): boolean {
    if (this.failed !== null || version === this.version) return false;
    if (this.texSize !== this.want) {
      const t = depthTexture(gl, this.want);
      const ok = this.pass.bind(gl, t);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (!ok) {
        gl.deleteTexture(t);
        this.failed = `this GPU cannot render a ${this.want} x ${this.want} depth texture`;
        return false;
      }
      gl.deleteTexture(this.tex);
      this.tex = t;
      this.texSize = this.want;
    }
    this.pass.draw(gl, this.tex, this.texSize, viewProj, casters);
    this.version = version;
    this.builds++;
    return true;
  }

  dispose(gl: WebGL2RenderingContext): void {
    gl.deleteTexture(this.tex);
  }
}

// A size x size depth texture. DEPTH_COMPONENT24 is core in WebGL2. LINEAR
// with compare mode on gives each tap a 2 x 2 filtered comparison.
function depthTexture(gl: WebGL2RenderingContext, size: number): WebGLTexture {
  const t = gl.createTexture();
  if (!t) throw new Error('createTexture failed');
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return t;
}
