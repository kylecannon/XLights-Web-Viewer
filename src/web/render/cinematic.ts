// Cinematic look: a night photograph of the show, or with the time of day
// moved, a dusk or daylight one (daylight.ts). The scene is drawn into an
// HDR target (RGBA16F, 4x MSAA where the GPU allows; RGBA8 when
// EXT_color_buffer_float is missing), then bloomed, tonemapped and written to
// the canvas.
//
// Order: the sun's shadow map when the meshes or the sun moved, and each
// flood lamp's when it or the meshes moved (shadow.ts) -> sky -> ground,
// house and the other view objects' pictures and lines (ambient, the sun by day in and out of the house's shadows, the
// show's own light, and the flood lamps' washes in and out of theirs) ->
// translucent house materials -> lamp heads -> the solid parts of Image and
// Label models (their xLights colours as linear light) -> haze -> DMX beams and
// the rest of those models, back to front; in a 2D layout beams, haze and then
// those models whole -> bulbs -> glow halos ->
// MSAA resolve -> bloom -> ACES tonemap, vignette, sRGB.

import type { Vec3 } from '../../core/math.ts';
import { Bloom } from './bloom.ts';
import { FULLSCREEN_VS, framebufferFor, makeTexture2D, program } from './gl.ts';
import type { Program } from './gl.ts';
import { GlowPass, LampPass } from './glow.ts';
import type { GlowOptions, GlowRange } from './glow.ts';
import { CinematicMeshProgram, mulInto } from './meshgpu.ts';
import type { CinematicShading, FloodShadowBinding, MeshGpu, SunShadowBinding } from './meshgpu.ts';
import { FLOOD_SHADOW_SIZE, HazePass, MAX_FLOODS } from './floods.ts';
import type { FloodLamp } from './floods.ts';
import { SUN_SHADOW_SIZE, ShadowDepthPass, ShadowMap, shadowLift } from './shadow.ts';
import type { ShadowFrame } from './shadow.ts';
import { Tonemap } from './tonemap.ts';
import type { ToneOptions } from './tonemap.ts';

export interface CinematicOptions extends GlowOptions, ToneOptions {
  ambient: number; // house light as a fraction of the faithful look's light (linear)
  ambientTint: [number, number, number]; // moonlight tint
  lightGain: number; // how strongly the show lights the house, per spacing^2
  bloomRadius: number; // upsample tent radius, texels of each mip
  zenith: [number, number, number]; // sky, linear
  horizon: [number, number, number];
  groundAlbedo: [number, number, number]; // sRGB 0..1
  // 0 night, 0.5 dusk, 1 day. The other settings describe the night; the frame
  // is drawn with atTimeOfDay (daylight.ts), which blends them toward day. The
  // sun it brings is in CinematicShading, set by the renderer.
  timeOfDay: number;
  haze: number; // 0..1, how much the flood lamps' beams show in the air
}

export const DEFAULT_CINEMATIC: CinematicOptions = {
  coreGain: 6,
  haloGain: 0.35,
  haloScale: 4,
  minCorePx: 1.1,
  bulbFloor: 0.4,
  minEnergy: 0.3,
  haloMaxK: 6,
  glass: [0.012, 0.012, 0.014],
  controllerBrightness: true,
  exposure: 1.0,
  bloomStrength: 0.05,
  vignette: 0.25,
  ambient: 0.12,
  ambientTint: [0.75, 0.85, 1.0],
  lightGain: 1.0,
  bloomRadius: 1.0,
  zenith: [0.0008, 0.0012, 0.0035],
  horizon: [0.006, 0.008, 0.016],
  groundAlbedo: [0.25, 0.25, 0.23],
  timeOfDay: 0,
  haze: 0,
};

// The ground's quads per side (ensureGround).
const GROUND_CELLS = 32;

const SKY_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform mat4 u_view;
uniform vec2 u_projScale;    // proj[0][0], proj[1][1]
uniform vec3 u_zenith;
uniform vec3 u_horizon;
out vec4 o_color;
void main() {
  vec2 ndc = v_uv * 2.0 - 1.0;
  vec3 dv = normalize(vec3(ndc.x / u_projScale.x, ndc.y / u_projScale.y, -1.0));
  vec3 dw = transpose(mat3(u_view)) * dv;
  float y = clamp(dw.y, 0.0, 1.0);
  vec3 c = mix(u_horizon, u_zenith, pow(y, 0.4));
  o_color = vec4(c, 1.0);
}`;

export interface CinematicScene {
  ranges: GlowRange[];
  colourTex: WebGLTexture | null;
  texWidth: number;
  outputTex: WebGLTexture | null; // controller output table, 256 x rows RGBA32F
  meshes: MeshGpu[]; // the house meshes, which cast the shadows
  // What is drawn as the house is: the meshes, then the view objects' pictures
  // and lines (render/viewobjects.ts), which cast no shadow. Absent: the meshes.
  drawn?: MeshGpu[];
  shading: CinematicShading;
  ground: { y: number; cx: number; cz: number; radius: number } | null;
  // The sun's shadow frame, null when the sun is down or nothing casts. The
  // map is drawn again only when version changes.
  sunShadow: { version: number; frame: ShadowFrame } | null;
  floods: CinematicFloods;
  // Draws the Image and Label models into the HDR target, in linear light,
  // after the house and before the bulbs (render/surfaces.ts). pixels: 'solid'
  // for what of them hides what is behind it, 'rest' for what does not and the
  // DMX beams, each in its model's turn, back to front.
  surfaces?: (gl: WebGL2RenderingContext, pixels?: 'solid' | 'rest') => void;
  // Draws the DMX models' shapes of the solid or the transparent program
  // into the HDR target, colours linear (render/dmxgpu.ts); their meshes
  // through drawMesh, lit as the house is (they cast no shadow of their own).
  // drawMesh leaves the blending and depth writes as its pass wants them.
  // beams: false for all but the beams.
  shapes?: (transparent: boolean, drawMesh: (meshes: MeshGpu[], pass: 'solid' | 'transparent') => void, beams?: false) => void;
  flat: boolean; // a 2D layout, whose shapes and pictures share one plane
}

// The flood lamps (floods.ts). shading.floods holds the uniforms of the ones
// that light the house, the first shading.floods.count of lamps; frames are
// their shadow frames, a map drawn again only when version changes.
export interface CinematicFloods {
  version: number; // changes when the lamps, their aims or the meshes change
  lamps: FloodLamp[]; // the lamps drawn: at most MAX_FLOODS
  rows: number[]; // per lamp, its row of the output table
  frames: ShadowFrame[]; // per lamp
  headHalfWidth: number; // world units
}

export class Cinematic {
  readonly hdrFormat: 'RGBA16F' | 'RGBA8';
  readonly notes: string[] = [];
  private readonly internal: number;
  samples = 0;
  private readonly sky: Program;
  private readonly skyVao: WebGLVertexArrayObject;
  private readonly mesh: CinematicMeshProgram;
  private readonly glow: GlowPass;
  private readonly bloom: Bloom;
  private readonly tone: Tonemap;
  // The sun's shadow map: allocated full size on the first sunlit frame.
  private readonly depthPass: ShadowDepthPass;
  readonly sunMap: ShadowMap;
  private sunMapNoted = false;
  private readonly sunBinding: SunShadowBinding = { texture: null, on: false, viewProj: new Float32Array(16), texel: 0, lift: 0 };
  // The flood lamps: a shadow map per slot, made when a lamp first needs it,
  // their binding, the head pass and the haze pass.
  readonly floodMaps: ShadowMap[] = [];
  private floodMapNoted = false;
  private readonly floodBinding: FloodShadowBinding = {
    textures: [],
    viewProj: new Float32Array(MAX_FLOODS * 16),
    params: new Float32Array(MAX_FLOODS * 4),
  };
  private readonly lamps: LampPass;
  private readonly haze: HazePass;
  private readonly viewProj = new Float64Array(16);
  private readonly sampler: WebGLSampler | null;
  private w = 0;
  private h = 0;
  private msaaFb: WebGLFramebuffer | null = null;
  private msaaColor: WebGLRenderbuffer | null = null;
  private depth: WebGLRenderbuffer | null = null;
  private resolveTex: WebGLTexture | null = null;
  private resolveFb: WebGLFramebuffer | null = null;
  private groundVao: WebGLVertexArrayObject | null = null;
  private groundBufs: WebGLBuffer[] = [];
  private groundKey = '';
  private readonly f1 = new Float32Array(16);

  constructor(gl: WebGL2RenderingContext) {
    const float = gl.getExtension('EXT_color_buffer_float') !== null;
    if (float) {
      this.hdrFormat = 'RGBA16F';
      this.internal = gl.RGBA16F;
    } else {
      this.hdrFormat = 'RGBA8';
      this.internal = gl.RGBA8;
      this.notes.push('EXT_color_buffer_float is not available: the cinematic look renders to RGBA8, so bright lights clip before bloom and tonemapping, and toward Day sunlit walls clip to one flat colour.');
    }
    this.sky = program(gl, FULLSCREEN_VS, SKY_FS, ['u_view', 'u_projScale', 'u_zenith', 'u_horizon']);
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('createVertexArray failed');
    this.skyVao = vao;
    this.mesh = new CinematicMeshProgram(gl);
    this.glow = new GlowPass(gl);
    this.bloom = new Bloom(gl, this.internal);
    this.tone = new Tonemap(gl);
    this.depthPass = new ShadowDepthPass(gl);
    this.sunMap = new ShadowMap(gl, this.depthPass, SUN_SHADOW_SIZE);
    this.noteSunMap();
    this.lamps = new LampPass(gl);
    this.haze = new HazePass(gl);
    this.sampler = gl.createSampler();
    if (this.sampler) {
      gl.samplerParameteri(this.sampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.samplerParameteri(this.sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.samplerParameteri(this.sampler, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.samplerParameteri(this.sampler, gl.TEXTURE_WRAP_T, gl.REPEAT);
      const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
      if (aniso) {
        const max = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number;
        gl.samplerParameterf(this.sampler, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
      }
    }
  }

  private releaseTargets(gl: WebGL2RenderingContext): void {
    if (this.msaaFb && this.msaaFb !== this.resolveFb) gl.deleteFramebuffer(this.msaaFb);
    if (this.resolveFb) gl.deleteFramebuffer(this.resolveFb);
    if (this.msaaColor) gl.deleteRenderbuffer(this.msaaColor);
    if (this.depth) gl.deleteRenderbuffer(this.depth);
    if (this.resolveTex) gl.deleteTexture(this.resolveTex);
    this.msaaFb = this.resolveFb = null;
    this.msaaColor = this.depth = null;
    this.resolveTex = null;
    this.w = this.h = 0;
  }

  private ensureTargets(gl: WebGL2RenderingContext, w: number, h: number): void {
    if (w === this.w && h === this.h && this.msaaFb) return;
    this.releaseTargets(gl);
    this.resolveTex = makeTexture2D(gl, this.internal, w, h, gl.LINEAR);
    this.resolveFb = framebufferFor(gl, this.resolveTex);
    let samples = 0;
    const supported = gl.getInternalformatParameter(gl.RENDERBUFFER, this.internal, gl.SAMPLES) as Int32Array | null;
    if (supported && supported.length) samples = Math.min(4, Math.max(...Array.from(supported)));
    const build = (n: number): boolean => {
      if (n > 1) {
        const fb = gl.createFramebuffer();
        const col = gl.createRenderbuffer();
        const dep = gl.createRenderbuffer();
        if (!fb || !col || !dep) return false;
        gl.bindRenderbuffer(gl.RENDERBUFFER, col);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, this.internal, w, h);
        gl.bindRenderbuffer(gl.RENDERBUFFER, dep);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, gl.DEPTH_COMPONENT24, w, h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, col);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, dep);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          gl.deleteFramebuffer(fb);
          gl.deleteRenderbuffer(col);
          gl.deleteRenderbuffer(dep);
          return false;
        }
        this.msaaFb = fb;
        this.msaaColor = col;
        this.depth = dep;
        this.samples = n;
        return true;
      }
      const dep = gl.createRenderbuffer();
      if (!dep || !this.resolveFb) return false;
      gl.bindRenderbuffer(gl.RENDERBUFFER, dep);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.resolveFb);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, dep);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.deleteRenderbuffer(dep);
        return false;
      }
      this.msaaFb = this.resolveFb;
      this.depth = dep;
      this.samples = 0;
      return true;
    };
    if (!build(samples) && !build(0)) throw new Error(`the ${this.hdrFormat} render target is not complete on this GPU`);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.bloom.resize(gl, w, h);
    this.w = w;
    this.h = h;
  }

  // Says once, in notes, that the sun's shadow map failed and why.
  private noteSunMap(): void {
    if (this.sunMap.failed === null || this.sunMapNoted) return;
    this.sunMapNoted = true;
    this.notes.push(`The sun casts no shadows: ${this.sunMap.failed}.`);
  }

  // Draws the flood maps that are out of date and fills their binding. Every
  // slot gets a depth texture: its own map, else the sun's, which the shader
  // never reads there.
  private updateFloodMaps(gl: WebGL2RenderingContext, s: CinematicScene): void {
    const b = this.floodBinding;
    const lit = s.shading.floods.count;
    for (let i = 0; i < MAX_FLOODS; i++) {
      let on = false;
      if (i < lit && s.meshes.length > 0) {
        if (!this.floodMaps[i]) this.floodMaps[i] = new ShadowMap(gl, this.depthPass, FLOOD_SHADOW_SIZE);
        const map = this.floodMaps[i];
        const f = s.floods.frames[i];
        if (f && map.failed === null) {
          map.update(gl, s.floods.version, f.viewProj, s.meshes);
          on = map.failed === null;
          if (on) {
            b.viewProj.set(f.viewProj, i * 16);
            b.params[i * 4 + 1] = b.params[i * 4 + 2] = 1 / map.size;
            b.params[i * 4 + 3] = shadowLift(f, map.size);
          }
        }
        if (map.failed !== null && !this.floodMapNoted) {
          this.floodMapNoted = true;
          this.notes.push(`The flood lamps cast no shadows: ${map.failed}.`);
        }
      }
      b.params[i * 4] = on ? 1 : 0;
      b.textures[i] = on ? this.floodMaps[i].texture : this.sunMap.texture;
    }
    // Maps for lamps that are gone are freed. A lamp that is only dark (by
    // day the floods light nothing) keeps its map.
    while (this.floodMaps.length > s.floods.lamps.length) this.floodMaps.pop()?.dispose(gl);
  }

  // The camera's position, from the view matrix: -R^T t.
  private static eye(view: Float64Array): Vec3 {
    const t = [view[12], view[13], view[14]];
    return [
      -(view[0] * t[0] + view[1] * t[1] + view[2] * t[2]),
      -(view[4] * t[0] + view[5] * t[1] + view[6] * t[2]),
      -(view[8] * t[0] + view[9] * t[1] + view[10] * t[2]),
    ];
  }

  private ensureGround(gl: WebGL2RenderingContext, g: { y: number; cx: number; cz: number; radius: number }): void {
    const key = `${g.y}|${g.cx}|${g.cz}|${g.radius}`;
    if (key === this.groundKey && this.groundVao) return;
    this.releaseGround(gl);
    const R = g.radius * 40;
    const x0 = g.cx - R;
    const x1 = g.cx + R;
    const z0 = g.cz - R;
    const z1 = g.cz + R;
    const y = g.y;
    // GROUND_CELLS x GROUND_CELLS quads rather than one: a triangle tens of
    // thousands of units across, clipped at the near plane, gets its depth
    // interpolated too coarsely to keep a grid on y = 0 in front of the ground
    // a unit under it.
    const n = GROUND_CELLS;
    const pos = new Float32Array(n * n * 18);
    let k = 0;
    for (let j = 0; j < n; j++) {
      const za = z0 + ((z1 - z0) * j) / n;
      const zb = z0 + ((z1 - z0) * (j + 1)) / n;
      for (let i = 0; i < n; i++) {
        const xa = x0 + ((x1 - x0) * i) / n;
        const xb = x0 + ((x1 - x0) * (i + 1)) / n;
        pos.set([xa, y, za, xb, y, zb, xb, y, za, xa, y, za, xa, y, zb, xb, y, zb], k);
        k += 18;
      }
    }
    const nrm = new Float32Array(pos.length);
    for (let i = 0; i < pos.length / 3; i++) nrm[i * 3 + 1] = 1;
    const uv = new Float32Array((pos.length / 3) * 2);
    const vao = gl.createVertexArray();
    if (!vao) return;
    gl.bindVertexArray(vao);
    const bufs: WebGLBuffer[] = [];
    ([[0, 3, pos], [1, 3, nrm], [2, 2, uv]] as [number, number, Float32Array][]).forEach(([loc, size, data]) => {
      const b = gl.createBuffer();
      if (!b) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      bufs.push(b);
    });
    gl.bindVertexArray(null);
    this.groundVao = vao;
    this.groundBufs = bufs;
    this.groundKey = key;
  }

  private releaseGround(gl: WebGL2RenderingContext): void {
    if (this.groundVao) gl.deleteVertexArray(this.groundVao);
    for (const b of this.groundBufs) gl.deleteBuffer(b);
    this.groundVao = null;
    this.groundBufs = [];
    this.groundKey = '';
  }

  render(gl: WebGL2RenderingContext, view: Float64Array, proj: Float64Array, w: number, h: number, s: CinematicScene, o: CinematicOptions): void {
    this.ensureTargets(gl, w, h);
    if (!this.msaaFb || !this.resolveFb || !this.resolveTex) return;

    // The sun's shadow map, drawn again only when the meshes or the sun moved.
    // A map the GPU could not draw leaves the sun unshadowed, nothing more.
    const sun = this.sunBinding;
    sun.on = s.sunShadow !== null && s.meshes.length > 0 && this.sunMap.failed === null;
    if (s.sunShadow && sun.on) {
      const f = s.sunShadow.frame;
      this.sunMap.update(gl, s.sunShadow.version, f.viewProj, s.meshes);
      if (this.sunMap.failed !== null) {
        sun.on = false;
        this.noteSunMap();
      }
      sun.viewProj.set(f.viewProj);
      sun.texel = 1 / this.sunMap.size;
      sun.lift = shadowLift(f, this.sunMap.size);
    }
    sun.texture = this.sunMap.texture;
    this.updateFloodMaps(gl, s);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.msaaFb);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 1);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // Sky
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(this.sky.prog);
    this.f1.set(view);
    gl.uniformMatrix4fv(this.sky.u.u_view, false, this.f1);
    gl.uniform2f(this.sky.u.u_projScale, proj[0], proj[5]);
    gl.uniform3f(this.sky.u.u_zenith, o.zenith[0], o.zenith[1], o.zenith[2]);
    gl.uniform3f(this.sky.u.u_horizon, o.horizon[0], o.horizon[1], o.horizon[2]);
    gl.bindVertexArray(this.skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    // Ground and house
    gl.enable(gl.DEPTH_TEST);
    let extra: { vao: WebGLVertexArrayObject; count: number; color: [number, number, number, number] } | undefined;
    if (s.ground) {
      this.ensureGround(gl, s.ground);
      if (this.groundVao) extra = { vao: this.groundVao, count: GROUND_CELLS * GROUND_CELLS * 6, color: [o.groundAlbedo[0], o.groundAlbedo[1], o.groundAlbedo[2], 1] };
    }
    const drawn = s.drawn ?? s.meshes;
    this.mesh.draw(gl, drawn, view, proj, 'solid', this.sampler, s.shading, sun, this.floodBinding, extra);
    // Flood lamp heads, opaque like the house
    const fl = s.floods;
    const heads = fl.lamps.length > 0 && s.colourTex !== null;
    const eye = heads ? Cinematic.eye(view) : null;
    if (heads && s.colourTex && eye) {
      this.lamps.update(gl, fl.version, fl.lamps, fl.rows, fl.headHalfWidth);
      this.lamps.draw(gl, s.colourTex, s.texWidth, s.outputTex, view, proj, eye, w, h, o, s.shading);
    }
    // The DMX models' shapes, at their own brightness, and their meshes lit
    // as the house is (render/dmxgpu.ts)
    const dmxMesh = (meshes: MeshGpu[], pass: 'solid' | 'transparent'): void => {
      this.mesh.draw(gl, meshes, view, proj, pass, this.sampler, s.shading, sun, this.floodBinding);
    };
    s.shapes?.(false, dmxMesh);
    if (drawn.some((m) => m.hasTransparent)) this.mesh.draw(gl, drawn, view, proj, 'transparent', this.sampler, s.shading, sun, this.floodBinding);
    // Pictures and text. In 3D the DMX beams and the haze come after their
    // solid parts, whose depth hides a beam behind them: a beam's model may
    // stand behind a picture and the beam lean out before it. What shows
    // through of them is drawn among the beams, by the models' order. The rest
    // of the DMX shapes, a servo's pictures among them, stay under them.
    const drawSurfaces = (pixels?: 'solid' | 'rest'): void => {
      if (!s.surfaces) return;
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      s.surfaces(gl, pixels);
    };
    const among = s.surfaces !== undefined && !s.flat;
    s.shapes?.(true, dmxMesh, among ? false : undefined);
    if (among) drawSurfaces('solid');
    // The flood lamps' beams in the haze
    if (eye) this.haze.draw(gl, fl.lamps, s.shading.floods, mulInto(this.viewProj, proj, view), eye, o.haze);
    drawSurfaces(among ? 'rest' : undefined);

    // Lights
    if (s.colourTex && s.ranges.length) this.glow.draw(gl, s.ranges, s.colourTex, s.texWidth, s.outputTex, view, proj, w, h, o);

    // Resolve, bloom, tonemap
    if (this.msaaFb !== this.resolveFb) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msaaFb);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.resolveFb);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    const bloom = o.bloomStrength > 0 ? this.bloom.run(gl, this.resolveTex, w, h, o.bloomRadius) : null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    this.tone.draw(gl, this.resolveTex, bloom, w, h, o);
  }

  dispose(gl: WebGL2RenderingContext): void {
    this.releaseTargets(gl);
    this.releaseGround(gl);
    this.bloom.dispose(gl);
    this.tone.dispose(gl);
    this.glow.dispose(gl);
    this.mesh.dispose(gl);
    this.sunMap.dispose(gl);
    for (const m of this.floodMaps) m.dispose(gl);
    this.floodMaps.length = 0;
    this.lamps.dispose(gl);
    this.haze.dispose(gl);
    this.depthPass.dispose(gl);
    gl.deleteProgram(this.sky.prog);
    gl.deleteVertexArray(this.skyVao);
    if (this.sampler) gl.deleteSampler(this.sampler);
  }
}
