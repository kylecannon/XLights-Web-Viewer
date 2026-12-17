// WebGL2 drawing of the house preview the way xLights' Metal 3D preview draws it.
//
// Sources (xLights / xLights-macOS):
// - src-apple-core/Shaders/MetalShaders.metal: indexedColorVertexShader,
//   colorFragmentShader, pointSmoothFragmentShader, textureVertexShader,
//   textureFragmentShader, meshVertexShader, meshSolidFragmentShader,
//   meshWireframeVertexShader.
// - src-core/graphics/metal/xlMetalGraphicsContext.mm: setPointSize (smooth
//   falloff), drawTexture (brightness and alpha), drawMeshSolids (depth
//   LESS), the frame setup (depth LESS_EQUAL, black clear) and
//   drawMeshWireframe.
// - src-apple-core/osxUtils/MetalDeviceManager.mm: getPipelineState blend factors.
// - src-core/models/Model.cpp:3137 DisplayModelOnWindow: point size and the
//   circle styles; src-core/models/CustomModel.cpp:148 the background image;
//   src-ui-wx/layout/ModelPreview.cpp:1302 Render (model order), :1637
//   calcPixelSize and :1905 EndDrawing (draw order).
//
// Lights are instances: point styles a quad expanded in the vertex shader,
// circle styles a fan of triangles in the model's plane. Colours come from an
// RGBA8 texture indexed by node with texelFetch.
//
// Two looks (setLook): 'faithful' is the xLights preview, drawn straight to the
// canvas; 'cinematic' is the night photograph of src/web/render/cinematic.ts,
// drawn through an HDR target from the same light instances, colour texture
// and meshes. The faithful light path is untouched by the cinematic one; the
// dev gate (src/web/dev/gate.html) checks it byte for byte.

import type { Mat4 } from '../core/math.ts';
import type { Look, LookRenderer } from './types.ts';
import { link } from './render/gl.ts';
import { FaithfulMeshProgram, meshWorldBox, releaseMesh, uploadMesh } from './render/meshgpu.ts';
import type { MeshBatch, MeshGpu, MeshTexture } from './render/meshgpu.ts';
import { Cinematic, DEFAULT_CINEMATIC } from './render/cinematic.ts';
import { atTimeOfDay, sunColour, sunDirection } from './render/daylight.ts';
import { sunShadowFrame } from './render/shadow.ts';
import type { ShadowFrame } from './render/shadow.ts';
import type { CinematicOptions } from './render/cinematic.ts';
import { bulbRadii, buildClusters, clusterColours, lightColour } from './render/bulbs.ts';
import type { LightClusters, OutputLookup } from './render/bulbs.ts';
import { FLOOD, MAX_FLOODS, emptyFloodUniforms, fillFloodUniforms, floodShadowFrame } from './render/floods.ts';
import type { FloodLamp } from './render/floods.ts';
import type { CinematicFloods } from './render/cinematic.ts';
import { DEFAULT_OUTPUT_BRIGHTNESS, DEFAULT_OUTPUT_GAMMA, outputTableRow } from '../core/controller-output.ts';
import { MAX_SHADING_LIGHTS } from './render/meshgpu.ts';
import { circleSegments, modelDrawOrder, modelSortKeys } from '../core/draw-order.ts';
import type { CinematicShading } from './render/meshgpu.ts';

export type { MeshBatch, MeshGroup, MeshMaterial, MeshTexture } from './render/meshgpu.ts';
export type { CinematicOptions } from './render/cinematic.ts';
export type { FloodLamp } from './render/floods.ts';

// The cinematic fog over the ground starts and ends this many scene radii
// from the scene's centre (groundPlane).
export const GROUND_FOG_START = 3;
export const GROUND_FOG_END = 14;

export interface PixelBatch {
  positions: Float32Array; // xyz per light, world space
  nodeIndex: Uint32Array; // per light, index into the colour texture
  sizePx: Float32Array; // per light, xLights PixelSize
  style: Uint8Array; // per light, pixel style 0 square, 1 smooth, 2 solid circle, 3 blended circle
  nodeCount: number;
  // Optional: index of the first light of each model, ascending. xLights sorts
  // the lights of each non-square model back to front (Model.cpp:3180); with no
  // modelStart the whole batch is sorted as one model.
  modelStart?: Uint32Array;
  // Optional, cinematic look only: per light, its row of outputTable, the light
  // its pixel gives per displayed byte and channel under its controller's
  // brightness and gamma (src/core/show.ts). Without them every light uses
  // brightness 100% and gamma 1.0.
  outputRow?: Uint32Array;
  outputTable?: Float32Array; // 256 * 4 floats per row
  // Optional, per model (src/core/draw-order.ts, src/core/show.ts): its
  // centre (xyz), which orders the models as ModelPreview::Render does; its
  // place in the preview's list of models, which orders models with the same
  // key; 1 when the transparent program draws it; its circle-style lights'
  // disc axes (u then v, 6 floats). Without a centre models draw in batch
  // order; without a rank ties go in batch order; without the flag a light
  // is transparent when it is a blended circle; without axes a disc lies in
  // the world's XY plane, PixelSize across.
  modelCentre?: Float32Array;
  modelRank?: Uint32Array;
  modelTransparent?: Uint8Array;
  modelDisc?: Float32Array;
}

// A Custom model's background image (src/core/show.ts ShowBackground) with
// its decoded image: drawn in the xLights look before the model's lights.
export interface BackgroundQuad {
  // The model's index in the batch (modelStart), or -1 for an inactive
  // model, which has no lights in the batch: its background is drawn in the
  // model order by centre and rank, as the batch's models are.
  model: number;
  centre: [number, number, number];
  rank: number;
  vertices: Float32Array; // six of x, y, z, u, v, world space
  brightness: number; // percent
  alpha: number; // 0..255
  image: MeshTexture;
}

export interface RendererOptions {
  look?: Look; // default 'faithful'
}

// What the renderer is drawing with, for status lines and checks.
export interface LookInfo {
  look: Look;
  hdrFormat: 'RGBA16F' | 'RGBA8' | 'none'; // 'none' until the cinematic look has been set up
  samples: number; // MSAA samples of the cinematic target
  notes: string[];
}

// ------------------------------------------------------------------ shaders

// port of src-apple-core/Shaders/MetalShaders.metal:51 indexedColorVertexShader
// with src-core/graphics/metal/xlMetalGraphicsContext.mm:1915 xlMetalGraphicsContext::setPointSize
// (point size and smooth falloff limits) and the circle styles of
// src-core/models/Model.cpp:3137 Model::DisplayModelOnWindow.
const PIXEL_VS = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec2 a_corner;   // -0.5..0.5
layout(location = 1) in vec3 a_pos;
layout(location = 2) in float a_size;
layout(location = 3) in uint a_node;
layout(location = 4) in uint a_style;
uniform mat4 u_view;
uniform mat4 u_proj;
uniform vec2 u_viewport;                 // drawing-buffer pixels
uniform sampler2D u_colors;
uniform int u_texWidth;
out vec4 v_color;
out vec2 v_uv;
flat out int v_style;
flat out vec2 v_smooth;
void main() {
  int idx = int(a_node);
  v_color = texelFetch(u_colors, ivec2(idx % u_texWidth, idx / u_texWidth), 0);
  v_style = int(a_style);
  v_uv = a_corner + 0.5;
  v_smooth = vec2(0.0, 1.0);
  // calcPixelSize: max(PixelSize, 1) (ModelPreview draws 3D at logical scale 1).
  float size = max(a_size, 1.0);
  vec4 clip = u_proj * (u_view * vec4(a_pos, 1.0));
  if (clip.w <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // xlMetalGraphicsContext::setPointSize: ps = pointSize + 1 drawable pixels.
  float ps = size + 1.0;
  float delta = 1.0 / ps;
  float mid = min(0.35 + 0.15 * ((ps - 2.0) / 25.0), 0.5);
  v_smooth = vec2(max(0.0, mid - delta), min(1.0, mid + delta));
  clip.xy += a_corner * ps * 2.0 / u_viewport * clip.w;
  gl_Position = clip;
}`;

// port of src-apple-core/Shaders/MetalShaders.metal:67 pointSmoothFragmentShader
// (style 1) and :63 colorFragmentShader (style 0).
const PIXEL_FS = `#version 300 es
precision highp float;
in vec4 v_color;
in vec2 v_uv;
flat in int v_style;
flat in vec2 v_smooth;
out vec4 o_color;
void main() {
  vec4 c = v_color;
  if (v_style == 1) {
    // pointSmoothFragmentShader
    float dist = length(v_uv - vec2(0.5));
    c.a *= 1.0 - smoothstep(v_smooth.x, v_smooth.y, dist);
    if (c.a == 0.0) discard;
  }
  o_color = c;
}`;

// The circle styles (2 solid, 3 blended): each light is a fan of triangles in
// its model's local XY plane, drawn with gl_VertexID as (rim k, rim k + 1,
// centre) for k below its segment count; the draw covers the most segments
// of any of its lights and the rest of a light's triangles collapse to a
// point off screen. The rim of a blended circle has the node colour at alpha
// 0, so the colour fades out from the centre.
// port of src-core/models/Model.cpp:3137 Model::DisplayModelOnWindow (circles, at :3369)
// with src-core/graphics/xlGraphicsAccumulators.cpp:213 xlVertexIndexedColorAccumulator::AddCircleAsTriangles
// and src-apple-core/Shaders/MetalShaders.metal:51 indexedColorVertexShader
// (see src/core/draw-order.ts circleTriangles, which the oracle test checks).
const CIRCLE_VS = `#version 300 es
precision highp float;
precision highp int;
layout(location = 1) in vec3 a_pos;
layout(location = 2) in float a_size;
layout(location = 3) in uint a_node;
layout(location = 4) in uint a_style;
uniform mat4 u_view;
uniform mat4 u_proj;
uniform sampler2D u_colors;
uniform int u_texWidth;
uniform vec3 u_axisU;                    // model X over its span, world units
uniform vec3 u_axisV;                    // model Y over its span
out vec4 v_color;
void main() {
  int idx = int(a_node);
  vec4 c = texelFetch(u_colors, ivec2(idx % u_texWidth, idx / u_texWidth), 0);
  int segments = max(16, int(a_size));
  int tri = gl_VertexID / 3;
  int corner = gl_VertexID - tri * 3;
  if (tri >= segments) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    v_color = vec4(0.0);
    return;
  }
  vec3 p = a_pos;
  if (corner < 2) {
    float theta = 2.0 * 3.1415926 / float(segments);
    float a = float(tri + corner) * theta;
    p += (cos(a) * u_axisU + sin(a) * u_axisV) * max(a_size, 1.0);
    if (a_style == 3u) c.a = 0.0;
  }
  v_color = c;
  gl_Position = u_proj * (u_view * vec4(p, 1.0));
}`;

// A Custom model's background: a textured quad tinted by (b, b, b, a), b the
// brightness over 100 and a the alpha over 255, sampled linearly with no
// mipmaps, and dropped where the result has no alpha.
// port of src-core/graphics/metal/xlMetalGraphicsContext.mm:1726 xlMetalGraphicsContext::drawTexture (brightness, alpha)
// with src-apple-core/Shaders/MetalShaders.metal:82 textureVertexShader and :89 textureFragmentShader
const BACKGROUND_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec2 a_uv;
uniform mat4 u_view;
uniform mat4 u_proj;
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = u_proj * (u_view * vec4(a_pos, 1.0));
}`;

const BACKGROUND_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_image;
uniform vec4 u_tint;
out vec4 o_color;
void main() {
  vec4 c = texture(u_image, v_uv) * u_tint;
  if (c.a == 0.0) discard;
  o_color = c;
}`;

// The texture unit the backgrounds are drawn from, clear of the colour
// texture (0) and the cinematic look's samplers.
const BACKGROUND_UNIT = 2;

// port of src-apple-core/Shaders/MetalShaders.metal:63 colorFragmentShader
const CIRCLE_FS = `#version 300 es
precision highp float;
in vec4 v_color;
out vec4 o_color;
void main() {
  o_color = v_color;
}`;

// ------------------------------------------------------------------ helpers

// Copies a Mat4 into a reused Float32Array, so a render allocates nothing.
function f32Into(out: Float32Array, m: Mat4): Float32Array {
  out.set(m);
  return out;
}

// Whether two flood lamp lists draw the same: every field of every lamp equal,
// in the same order. Field by field whatever FloodLamp holds, so a field added
// to it is compared without being named here.
function sameLamps(a: readonly FloodLamp[], b: readonly FloodLamp[]): boolean {
  if (a.length !== b.length) return false;
  const same = (x: unknown, y: unknown): boolean =>
    Array.isArray(x) && Array.isArray(y) ? x.length === y.length && x.every((v, k) => v === y[k]) : x === y;
  return a.every((f, i) => {
    const g = b[i];
    const keys = Object.keys(f) as (keyof FloodLamp)[];
    return keys.length === Object.keys(g).length && keys.every((k) => same(f[k], g[k]));
  });
}

interface Segment {
  from: number;
  to: number;
  sort: boolean;
  model: number;
  circle: boolean;
  segments: number; // circles: the most any of its lights has
}

interface PixelRange {
  vao: WebGLVertexArrayObject;
  first: number;
  count: number;
}

const COLOR_TEX_MAX_WIDTH = 4096;

// One output table row at brightness 100% and gamma 1.0, no dimming curve.
function defaultOutputTable(): Float32Array {
  const t = new Float32Array(256 * 4);
  outputTableRow(t, 0, { brightness: DEFAULT_OUTPUT_BRIGHTNESS, gamma: DEFAULT_OUTPUT_GAMMA }, null);
  return t;
}

// The batch's output rows and table when they agree with it, else every light
// on the default row.
function outputLookupFor(b: PixelBatch): OutputLookup {
  const n = b.nodeIndex.length;
  const t = b.outputTable;
  const rows = t ? Math.floor(t.length / 1024) : 0;
  const ok = b.outputRow !== undefined && b.outputRow.length >= n && t !== undefined && rows > 0 && b.outputRow.subarray(0, n).every((r) => r < rows);
  if (ok) return { row: b.outputRow as Uint32Array, table: t as Float32Array };
  return { row: new Uint32Array(n), table: defaultOutputTable() };
}

export class Renderer implements LookRenderer {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private lost = false;
  private disposed = false;
  private currentLook: Look;

  // CPU copies, kept so a lost context can be rebuilt.
  private pixels: PixelBatch | null = null;
  private order: Uint32Array = new Uint32Array(0); // instance -> light, opaque styles first
  private baseOrder: Uint32Array = new Uint32Array(0); // order before depth sorting
  // Runs of order that draw alike: one model's lights in one program, points
  // or circles. Depth sorting reorders lights only inside a segment.
  private segments: Segment[] = [];
  // Per program (solid, transparent), per model: its segments.
  private modelSegments: [number[][], number[][]] = [[], []];
  // What ModelPreview::Render orders: the batch's models (slot = batch
  // index), then one slot per inactive model's background; per slot its
  // centre and its place in the preview's list (rebuildSlots).
  private batchModels = 0;
  private slotCentre: Float32Array | null = null; // null: draw in slot order
  private slotRank: Uint32Array = new Uint32Array(0);
  // The slots in drawing order and their sort keys, and what the order was
  // worked out for: the 2D key, which never changes, or in 3D the z row of
  // projection * view (orderZ), so a still camera sorts nothing.
  private modelOrder: Uint32Array = new Uint32Array(0);
  private modelKeys: Int32Array = new Int32Array(0);
  private orderFor: 'none' | 'flat' | '3d' = 'none';
  private readonly orderZ = new Float64Array(4);
  private readonly projView = new Float64Array(16);
  private sortAxis: [number, number, number] | null = null;
  private opaqueCount = 0;
  private meshes: MeshBatch[] = [];
  private colourBytes: Uint8Array = new Uint8Array(4);
  private paddedColours: Uint8Array = new Uint8Array(0); // reused when the last texture row is partial
  private hasSortable = false;
  // Cinematic CPU state: bulb radius per light, light clusters, scene extent.
  private radii: Float32Array = new Float32Array(0);
  private clusters: LightClusters | null = null;
  private clusterSums: Float32Array = new Float32Array(MAX_SHADING_LIGHTS * 4);
  private clustersDirty = true;
  // The controller output table and each light's row in it (see PixelBatch).
  private output: OutputLookup = { row: new Uint32Array(0), table: defaultOutputTable() };
  private spacing = 4;
  private lightBox: { min: [number, number, number]; max: [number, number, number] } | null = null;
  private meshBoxes: ({ min: [number, number, number]; max: [number, number, number] } | null)[] = [];
  // The options as set (the night settings and the time of day), and what a
  // frame is drawn with: those blended to the time of day (daylight.ts).
  private cinematicOptions: CinematicOptions = { ...DEFAULT_CINEMATIC };
  private drawnOptions: CinematicOptions = atTimeOfDay(this.cinematicOptions);
  // angleY of the camera the show opened on; the sun stands behind-left of it.
  private sunHeading = 0;
  private flat = false; // a 2D layout: no ground (setFlat)
  // Counts setMeshes calls, so the sun's shadow frame knows the casters changed.
  private meshVersion = 0;
  // The sun's shadow frame and what it was worked out from (sunShadowFor).
  private sunShadow: { version: number; frame: ShadowFrame } | null = null;
  private sunShadowVersion = 0;
  private readonly sunShadowFrom = { meshes: -1, dir: [NaN, NaN, NaN], groundY: NaN as number | null };
  private readonly shading: CinematicShading = {
    ambient: [0, 0, 0],
    lightCount: 0,
    lightPos: new Float32Array(MAX_SHADING_LIGHTS * 4),
    lightCol: new Float32Array(MAX_SHADING_LIGHTS * 4),
    lightGain: 0,
    fogColor: [0, 0, 0],
    fog: [0, 0, 0, 0],
    sunDir: [0, 1, 0],
    sunColour: [0, 0, 0],
    floods: emptyFloodUniforms(),
  };
  // Flood lamps (render/floods.ts): the ones drawn (at most MAX_FLOODS), how
  // many more were asked for, and per light 1 for a lamp's light, which then
  // draws no bulb and is in no cluster. The scene's floods are rebuilt under
  // a new version when the lamps or the meshes change.
  private floodLamps: FloodLamp[] = [];
  private floodsLeftOver = 0;
  private floodMask: Uint8Array | null = null;
  private floodVersion = 0;
  private floodScene: CinematicFloods = { version: 0, lamps: [], rows: [], frames: [], headHalfWidth: 1 };
  private floodSceneFor = { version: -1, meshes: -1 };
  private floodSceneVersion = 0;
  readonly meshWarnings: string[] = [];
  // Scratch matrices, so render() allocates nothing.
  private readonly scratchF1 = new Float32Array(16);
  private readonly scratchF2 = new Float32Array(16);

  // GPU resources.
  private pixelProg: WebGLProgram | null = null;
  private circleProg: WebGLProgram | null = null;
  // The faithful look's VAO, pointed at each run of instances as it is drawn
  // (WebGL2 has no base instance).
  private stepVao: WebGLVertexArrayObject | null = null;
  private uCircle: Record<string, WebGLUniformLocation | null> = {};
  // Custom model backgrounds: what was set (kept to rebuild after a context
  // loss), per slot the ones it has, and their GPU objects.
  private backgrounds: BackgroundQuad[] = [];
  private backgroundsOf = new Map<number, number[]>();
  private bgProg: WebGLProgram | null = null;
  private bgSampler: WebGLSampler | null = null;
  private bgGpu: { vao: WebGLVertexArrayObject; buf: WebGLBuffer; tex: WebGLTexture }[] = [];
  private uBg: Record<string, WebGLUniformLocation | null> = {};
  readonly backgroundWarnings: string[] = [];
  private faithfulMesh: FaithfulMeshProgram | null = null;
  private faithfulSampler: WebGLSampler | null = null;
  private cinematic: Cinematic | null = null;
  private cornerBuf: WebGLBuffer | null = null;
  private instBufs: WebGLBuffer[] = [];
  private ranges: PixelRange[] = [];
  private colourTex: WebGLTexture | null = null;
  private outputTex: WebGLTexture | null = null;
  private texWidth = 1;
  private texHeight = 1;
  private meshGpu: MeshGpu[] = [];
  private meshHasTransparent = false;
  private cinematicError: string | null = null;
  private uPix: Record<string, WebGLUniformLocation | null> = {};

  private readonly onLost = (e: Event): void => {
    e.preventDefault();
    this.lost = true;
  };
  private readonly onRestored = (): void => {
    this.lost = false;
    this.initGl();
  };

  constructor(canvas: HTMLCanvasElement, options: RendererOptions = {}) {
    this.canvas = canvas;
    this.currentLook = options.look ?? 'faithful';
    // xLights' 3D preview uses MSAA (MetalDeviceManager picks the first supported
    // of 2/4/8 samples) and a BGRA8 non-sRGB target with an opaque black clear.
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      depth: true,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.resize();
    this.initGl();
  }

  // (Re)creates every GPU resource from the CPU copies.
  private initGl(): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    // After a context loss every old GPU object is gone: drop the references
    // and build again from the CPU copies.
    this.pixelProg = link(gl, PIXEL_VS, PIXEL_FS);
    this.faithfulMesh = new FaithfulMeshProgram(gl);
    for (const n of ['u_view', 'u_proj', 'u_viewport', 'u_colors', 'u_texWidth']) {
      this.uPix[n] = gl.getUniformLocation(this.pixelProg, n);
    }
    this.circleProg = link(gl, CIRCLE_VS, CIRCLE_FS);
    for (const n of ['u_view', 'u_proj', 'u_colors', 'u_texWidth', 'u_axisU', 'u_axisV']) {
      this.uCircle[n] = gl.getUniformLocation(this.circleProg, n);
    }
    this.bgProg = link(gl, BACKGROUND_VS, BACKGROUND_FS);
    for (const n of ['u_view', 'u_proj', 'u_image', 'u_tint']) {
      this.uBg[n] = gl.getUniformLocation(this.bgProg, n);
    }
    // Metal's sampler defaults: clamp to edge; linear, no mipmaps.
    this.bgSampler = gl.createSampler();
    if (this.bgSampler) {
      gl.samplerParameteri(this.bgSampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.samplerParameteri(this.bgSampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.samplerParameteri(this.bgSampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.samplerParameteri(this.bgSampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    // The faithful mesh texture sampler: linear, repeat, no mipmaps (an
    // xlMetalTexture has none; MetalShaders.metal:203 defaultSampler).
    this.faithfulSampler = gl.createSampler();
    if (this.faithfulSampler) {
      gl.samplerParameteri(this.faithfulSampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.samplerParameteri(this.faithfulSampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.samplerParameteri(this.faithfulSampler, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.samplerParameteri(this.faithfulSampler, gl.TEXTURE_WRAP_T, gl.REPEAT);
    }
    this.cinematic = null; // built on the first cinematic frame
    this.cinematicError = null;
    this.cornerBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cornerBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), gl.STATIC_DRAW);
    this.instBufs = [];
    this.ranges = [];
    this.stepVao = null;
    this.colourTex = null;
    this.outputTex = null;
    this.meshGpu = [];
    this.bgGpu = [];
    if (this.pixels) this.uploadPixels();
    this.uploadMeshes();
    this.uploadBackgrounds();
  }

  // ---------------------------------------------------------------- looks

  setLook(look: Look): void {
    this.currentLook = look;
  }

  get look(): Look {
    return this.currentLook;
  }

  // Tuning for the cinematic look; unspecified fields keep their values.
  setCinematicOptions(o: Partial<CinematicOptions>): void {
    const before = this.cinematicOptions.controllerBrightness;
    this.cinematicOptions = { ...this.cinematicOptions, ...o };
    this.drawnOptions = atTimeOfDay(this.cinematicOptions);
    // The house light sums the lights' output: redo it, or a paused frame keeps the old spill.
    if (this.cinematicOptions.controllerBrightness !== before) this.clustersDirty = true;
  }

  // Places the sun behind and to the left of a camera at this angleY. Set once
  // per show, from the camera it opens on, so the sun stays put as the person
  // moves the camera.
  setSunHeading(angleYDegrees: number): void {
    this.sunHeading = angleYDegrees;
  }

  // A 2D layout (set per show): it has no ground. Its lights stand on one
  // upright plane seen straight on, and a ground under them would be a line
  // at best, and a wall hiding every light once the eye is below it (a pan
  // down, or a show fitted above the controls on a tall phone).
  setFlat(flat: boolean): void {
    if (flat !== this.flat) this.orderFor = 'none';
    this.flat = flat;
  }

  getCinematicOptions(): CinematicOptions {
    return { ...this.cinematicOptions };
  }

  lookInfo(): LookInfo {
    const c = this.cinematic;
    const notes = c ? c.notes.slice() : [];
    if (this.cinematicError !== null) notes.push(`The cinematic look could not be set up (${this.cinematicError}); the faithful look is drawn instead.`);
    const flood = this.floodNote();
    if (flood !== null) notes.push(flood);
    return {
      look: this.currentLook,
      hdrFormat: c ? c.hdrFormat : 'none',
      samples: c ? c.samples : 0,
      notes,
    };
  }

  // What lookInfo says about flood lamps past the most that light the house, or
  // null when none are left over.
  floodNote(): string | null {
    if (this.floodsLeftOver <= 0) return null;
    return `${MAX_FLOODS + this.floodsLeftOver} flood lamps are set, and at most ${MAX_FLOODS} can light the house: the first ${MAX_FLOODS} in layout order do, the other ${this.floodsLeftOver} are drawn as bulbs.`;
  }

  private releasePixels(): void {
    const gl = this.gl;
    for (const r of this.ranges) gl.deleteVertexArray(r.vao);
    if (this.stepVao) gl.deleteVertexArray(this.stepVao);
    this.stepVao = null;
    for (const b of this.instBufs) gl.deleteBuffer(b);
    if (this.colourTex) gl.deleteTexture(this.colourTex);
    if (this.outputTex) gl.deleteTexture(this.outputTex);
    this.ranges = [];
    this.instBufs = [];
    this.colourTex = null;
    this.outputTex = null;
  }

  private releaseMeshes(): void {
    const gl = this.gl;
    for (const m of this.meshGpu) releaseMesh(gl, m);
    this.meshGpu = [];
  }

  setPixels(b: PixelBatch): void {
    const n = b.nodeIndex.length;
    if (b.positions.length < n * 3 || b.sizePx.length < n || b.style.length < n) {
      throw new Error('PixelBatch arrays disagree on the light count');
    }
    this.pixels = b;
    // The instances: the solid program's lights (models in batch order), then
    // the transparent program's; drawing goes model by model in the order of
    // their centres (render). Each model's points and circles are separate
    // segments, and a segment with any non-square light gets depth sorted.
    const models = b.modelStart && b.modelStart.length ? b.modelStart.length : 1;
    const startOf = (m: number): number => (m === 0 || !b.modelStart ? 0 : Math.min(n, Math.max(b.modelStart[m], b.modelStart[m - 1])));
    const endOf = (m: number): number => (m + 1 < models && b.modelStart ? Math.min(n, Math.max(b.modelStart[m + 1], startOf(m))) : n);
    const transparentFlag = b.modelTransparent && b.modelTransparent.length >= models ? b.modelTransparent : null;
    const order = new Uint32Array(n);
    const segments: Segment[] = [];
    const modelSegments: [number[][], number[][]] = [[], []];
    let k = 0;
    for (const transparent of [false, true]) {
      const pass = modelSegments[transparent ? 1 : 0];
      for (let m = 0; m < models; m++) {
        const mine: number[] = [];
        for (const circle of [false, true]) {
          const from = k;
          let sortable = false;
          let most = 0;
          for (let i = startOf(m); i < endOf(m); i++) {
            const t = transparentFlag ? transparentFlag[m] === 1 : b.style[i] === 3;
            if (t !== transparent || (b.style[i] >= 2) !== circle) continue;
            order[k++] = i;
            if (b.style[i] !== 0) sortable = true;
            if (circle) most = Math.max(most, circleSegments(b.sizePx[i]));
          }
          if (k > from) {
            mine.push(segments.length);
            segments.push({ from, to: k, sort: sortable, model: m, circle, segments: most });
          }
        }
        pass.push(mine);
      }
      if (!transparent) this.opaqueCount = k;
    }
    this.order = order;
    this.baseOrder = order.slice();
    this.segments = segments;
    this.modelSegments = modelSegments;
    this.batchModels = models;
    this.rebuildSlots();
    this.hasSortable = segments.some((s) => s.sort);
    this.sortAxis = null;
    // Cinematic: bulb sizes, light clusters and the extent of the lights. A
    // new batch has no flood lamps until setFloods.
    const bulbs = bulbRadii(b);
    this.radii = bulbs.radii;
    this.spacing = bulbs.spacing;
    this.floodLamps = [];
    this.floodsLeftOver = 0;
    this.floodMask = null;
    this.floodVersion++;
    this.rebuildClusters();
    this.output = outputLookupFor(b);
    let box: { min: [number, number, number]; max: [number, number, number] } | null = null;
    for (let i = 0; i < n; i++) {
      const x = b.positions[i * 3];
      const y = b.positions[i * 3 + 1];
      const z = b.positions[i * 3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (!box) box = { min: [x, y, z], max: [x, y, z] };
      else {
        if (x < box.min[0]) box.min[0] = x;
        if (y < box.min[1]) box.min[1] = y;
        if (z < box.min[2]) box.min[2] = z;
        if (x > box.max[0]) box.max[0] = x;
        if (y > box.max[1]) box.max[1] = y;
        if (z > box.max[2]) box.max[2] = z;
      }
    }
    this.lightBox = box;
    const need = Math.max(1, b.nodeCount) * 4;
    if (this.colourBytes.length !== need) {
      const old = this.colourBytes;
      this.colourBytes = new Uint8Array(need);
      this.colourBytes.set(old.subarray(0, Math.min(old.length, need)));
    }
    if (!this.lost && !this.gl.isContextLost()) this.uploadPixels();
  }

  // The flood lamps of the batch set last (render/floods.ts), in layout
  // order; [] for none. The first MAX_FLOODS light the house in the cinematic
  // look and draw a lamp head instead of their bulbs; the rest stay bulbs and
  // lookInfo says so, counting leftOver more that were not passed in. The
  // faithful look draws every light as before. Lamps the same as those drawn
  // change nothing: no shadow map is drawn again.
  setFloods(lamps: readonly FloodLamp[], leftOver = 0): void {
    const b = this.pixels;
    const n = b ? b.nodeIndex.length : 0;
    const valid = lamps.filter((f) => f.lights.length > 0 && f.lights.every((i) => Number.isInteger(i) && i >= 0 && i < n));
    const drawn = valid.slice(0, MAX_FLOODS);
    this.floodsLeftOver = valid.length - drawn.length + Math.max(0, leftOver);
    if (sameLamps(drawn, this.floodLamps)) return;
    this.floodLamps = drawn.map((f) => ({ ...f, lights: f.lights.slice() }));
    let mask: Uint8Array | null = null;
    if (drawn.length) {
      mask = new Uint8Array(n);
      for (const f of drawn) for (const i of f.lights) mask[i] = 1;
    }
    this.floodMask = mask;
    this.floodVersion++;
    this.rebuildClusters();
    if (!this.lost && !this.gl.isContextLost()) this.writeInstances();
  }

  // The light clusters of the batch, leaving out the flood lamps' lights
  // (floodMask): the one place they are built.
  private rebuildClusters(): void {
    const b = this.pixels;
    const n = b ? b.nodeIndex.length : 0;
    this.clusters = b && n > 0 ? buildClusters(b.positions, n, b.modelStart, this.spacing, this.floodMask ?? undefined) : null;
    this.clustersDirty = true;
  }

  // The flood lamps drawn now, for checks.
  floods(): FloodLamp[] {
    return this.floodLamps.map((f) => ({ ...f, lights: f.lights.slice() }));
  }

  private uploadPixels(): void {
    const gl = this.gl;
    const b = this.pixels;
    if (!b || !this.pixelProg) return;
    this.releasePixels();
    const n = this.order.length;
    const mk = (): WebGLBuffer => {
      const buf = gl.createBuffer();
      if (!buf) throw new Error('createBuffer failed');
      return buf;
    };
    const posBuf = mk();
    const sizeBuf = mk();
    const nodeBuf = mk();
    const styleBuf = mk();
    const radiusBuf = mk(); // cinematic bulb radius; the faithful program does not read it
    const rowBuf = mk(); // cinematic output table row; the faithful program does not read it
    this.instBufs = [posBuf, sizeBuf, nodeBuf, styleBuf, radiusBuf, rowBuf];
    this.writeInstances();

    // WebGL2 has no base instance, so each range gets a VAO whose instance
    // attributes start at that range's first light.
    const makeRange = (first: number, count: number): PixelRange => {
      const vao = gl.createVertexArray();
      if (!vao) throw new Error('createVertexArray failed');
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cornerBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, first * 12);
      gl.vertexAttribDivisor(1, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, sizeBuf);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, first * 4);
      gl.vertexAttribDivisor(2, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, nodeBuf);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, 0, first * 4);
      gl.vertexAttribDivisor(3, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, styleBuf);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_BYTE, 0, first);
      gl.vertexAttribDivisor(4, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, radiusBuf);
      gl.enableVertexAttribArray(5);
      gl.vertexAttribPointer(5, 1, gl.FLOAT, false, 0, first * 4);
      gl.vertexAttribDivisor(5, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, rowBuf);
      gl.enableVertexAttribArray(6);
      gl.vertexAttribIPointer(6, 1, gl.UNSIGNED_INT, 0, first * 4);
      gl.vertexAttribDivisor(6, 1);
      gl.bindVertexArray(null);
      return { vao, first, count };
    };
    if (this.opaqueCount > 0) this.ranges.push(makeRange(0, this.opaqueCount));
    if (n - this.opaqueCount > 0) this.ranges.push(makeRange(this.opaqueCount, n - this.opaqueCount));
    if (n > 0) this.stepVao = makeRange(0, n).vao;

    // Colour texture: one texel per node, rows of up to texWidth.
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const nodes = Math.max(1, b.nodeCount);
    this.texWidth = Math.min(COLOR_TEX_MAX_WIDTH, maxTex, nodes);
    this.texHeight = Math.ceil(nodes / this.texWidth);
    if (this.texHeight > maxTex) throw new Error(`${nodes} nodes exceed the colour texture limit`);
    const tex = gl.createTexture();
    if (!tex) throw new Error('createTexture failed');
    this.colourTex = tex;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, this.texWidth, this.texHeight);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.uploadColours();
    this.uploadOutputTable(maxTex);
  }

  // The controller output table: 256 x rows, RGBA32F, read with texelFetch only.
  // With more rows than a texture holds the cinematic look reads the lights as
  // sRGB, as with the switch off.
  private uploadOutputTable(maxTex: number): void {
    const gl = this.gl;
    const rows = Math.floor(this.output.table.length / 1024);
    if (rows < 1 || rows > maxTex) return;
    const tex = gl.createTexture();
    if (!tex) return;
    this.outputTex = tex;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 256, rows);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, rows, gl.RGBA, gl.FLOAT, this.output.table.subarray(0, rows * 1024));
  }

  // Fills the instance buffers in the current draw order.
  private writeInstances(): void {
    const gl = this.gl;
    const b = this.pixels;
    if (!b || this.instBufs.length !== 6) return;
    const n = this.order.length;
    const pos = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const node = new Uint32Array(n);
    const style = new Uint8Array(n);
    const radius = new Float32Array(n);
    const row = new Uint32Array(n);
    const radii = this.radii.length === b.nodeIndex.length ? this.radii : null;
    // A flood lamp's light gets radius 0: the glow pass draws no bulb for it.
    const flood = this.floodMask;
    const rows = this.output.row;
    for (let i = 0; i < n; i++) {
      const s = this.order[i];
      pos[i * 3] = b.positions[s * 3];
      pos[i * 3 + 1] = b.positions[s * 3 + 1];
      pos[i * 3 + 2] = b.positions[s * 3 + 2];
      size[i] = b.sizePx[s];
      node[i] = b.nodeIndex[s];
      style[i] = b.style[s];
      radius[i] = flood && flood[s] ? 0 : radii ? radii[s] : 1;
      row[i] = rows[s];
    }
    const data: ArrayBufferView[] = [pos, size, node, style, radius, row];
    for (let i = 0; i < data.length; i++) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instBufs[i]);
      gl.bufferData(gl.ARRAY_BUFFER, data[i], gl.DYNAMIC_DRAW);
    }
  }

  // port of src-core/models/Model.cpp:3137 Model::DisplayModelOnWindow (depth sort, from :3176)
  // Non-square models are drawn back to front: lights sorted ascending on the
  // camera-space z of their node's first coordinate, the third row of the view
  // matrix dotted with the position (positions here are already world space, so
  // the model matrix is folded in). The order is rebuilt only when the sort axis
  // has turned by more than about 14 degrees (normalised dot < 0.97).
  private depthSort(view: Float64Array): boolean {
    const b = this.pixels;
    if (!b || !this.hasSortable) return false;
    const ax = view[2];
    const ay = view[6];
    const az = view[10];
    const prev = this.sortAxis;
    if (prev) {
      const la = Math.hypot(ax, ay, az);
      const lp = Math.hypot(prev[0], prev[1], prev[2]);
      const d = (ax * prev[0] + ay * prev[1] + az * prev[2]) / (la * lp);
      if (d >= 0.97) return false;
    }
    // Allocates only when the order is rebuilt (the camera turned by ~14 degrees).
    const axis: [number, number, number] = [ax, ay, az];
    this.sortAxis = axis;
    const base = this.baseOrder;
    const order = this.order;
    const keyOf = (i: number): number => {
      const z = axis[0] * b.positions[i * 3] + axis[1] * b.positions[i * 3 + 1] + axis[2] * b.positions[i * 3 + 2];
      return Number.isFinite(z) ? z : 0;
    };
    for (const seg of this.segments) {
      if (!seg.sort) {
        order.set(base.subarray(seg.from, seg.to), seg.from);
        continue;
      }
      // Key per node from its first light, so the lights of one node stay together.
      const nodeKey = new Map<number, number>();
      const nodeRank = new Map<number, number>();
      for (let k = seg.from; k < seg.to; k++) {
        const i = base[k];
        const nd = b.nodeIndex[i];
        if (!nodeKey.has(nd)) {
          nodeKey.set(nd, keyOf(i));
          nodeRank.set(nd, nodeRank.size);
        }
      }
      const items = Array.from(base.subarray(seg.from, seg.to));
      items.sort((x, y) => {
        const nx = b.nodeIndex[x];
        const ny = b.nodeIndex[y];
        const kx = nodeKey.get(nx) as number;
        const ky = nodeKey.get(ny) as number;
        if (kx !== ky) return kx - ky;
        const rx = nodeRank.get(nx) as number;
        const ry = nodeRank.get(ny) as number;
        if (rx !== ry) return rx - ry;
        return x - y;
      });
      order.set(items, seg.from);
    }
    return true;
  }

  // The meshes, with their materials and decoded textures. The renderer keeps
  // the batches (and so the textures' images) to rebuild after a context loss.
  setMeshes(m: MeshBatch[]): void {
    this.meshes = m.slice();
    this.meshBoxes = this.meshes.map((mb) => meshWorldBox(mb));
    this.meshVersion++;
    if (!this.lost && !this.gl.isContextLost()) this.uploadMeshes();
  }

  private uploadMeshes(): void {
    const gl = this.gl;
    this.releaseMeshes();
    this.meshWarnings.length = 0;
    for (const mb of this.meshes) this.meshGpu.push(uploadMesh(gl, mb, this.meshWarnings));
    this.meshHasTransparent = this.meshGpu.some((m) => m.hasTransparent);
  }

  // The Custom models' background images of the batch set last; [] for none.
  // Drawn by the xLights look only.
  setBackgrounds(list: BackgroundQuad[]): void {
    this.backgrounds = list.filter((b) => b.vertices.length >= 30);
    this.rebuildSlots();
    if (!this.lost && !this.gl.isContextLost()) this.uploadBackgrounds();
  }

  // The slots ModelPreview::Render orders (modelOrder): the batch's models,
  // then each inactive model's background, which CustomModel adds to the
  // solid program before Model::DisplayModelOnWindow returns for the model.
  // Without the batch's centres every slot draws in slot order.
  private rebuildSlots(): void {
    const b = this.pixels;
    const n = this.batchModels;
    this.backgroundsOf = new Map();
    let slots = n;
    const extra: number[] = [];
    this.backgrounds.forEach((bg, i) => {
      let slot = bg.model;
      if (slot < 0) {
        slot = slots++;
        extra.push(i);
      }
      const at = this.backgroundsOf.get(slot);
      if (at) at.push(i);
      else this.backgroundsOf.set(slot, [i]);
    });
    const centred = b !== null && b.modelCentre !== undefined && b.modelCentre.length >= n * 3;
    const rank = new Uint32Array(slots);
    const ranked = b !== null && b.modelRank !== undefined && b.modelRank.length >= n;
    for (let m = 0; m < n; m++) rank[m] = ranked ? (b.modelRank as Uint32Array)[m] : m;
    let centre: Float32Array | null = null;
    if (centred) {
      centre = new Float32Array(slots * 3);
      centre.set((b.modelCentre as Float32Array).subarray(0, n * 3));
    }
    extra.forEach((i, k) => {
      const bg = this.backgrounds[i];
      rank[n + k] = bg.rank;
      if (centre) centre.set(bg.centre, (n + k) * 3);
    });
    this.slotCentre = centre;
    this.slotRank = rank;
    this.modelOrder = Uint32Array.from({ length: slots }, (_, i) => i);
    this.modelKeys = new Int32Array(slots);
    this.orderFor = 'none';
  }

  private releaseBackgrounds(): void {
    const gl = this.gl;
    for (const g of this.bgGpu) {
      gl.deleteVertexArray(g.vao);
      gl.deleteBuffer(g.buf);
      gl.deleteTexture(g.tex);
    }
    this.bgGpu = [];
  }

  private uploadBackgrounds(): void {
    const gl = this.gl;
    this.releaseBackgrounds();
    this.backgroundWarnings.length = 0;
    for (const b of this.backgrounds) {
      const vao = gl.createVertexArray();
      const buf = gl.createBuffer();
      const tex = gl.createTexture();
      if (!vao || !buf || !tex) throw new Error('could not create a background image');
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, b.vertices.subarray(0, 30), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
      gl.bindVertexArray(null);
      gl.activeTexture(gl.TEXTURE0 + BACKGROUND_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, b.image);
      } catch (err) {
        this.backgroundWarnings.push(`a background image could not be uploaded (${err instanceof Error ? err.message : String(err)})`);
      }
      gl.activeTexture(gl.TEXTURE0);
      this.bgGpu.push({ vao, buf, tex });
    }
  }

  // Background i through the background program, at the solid program's
  // place for its model.
  private drawBackground(i: number, view: Float32Array, proj: Float32Array): void {
    const gl = this.gl;
    const g = this.bgGpu[i];
    const b = this.backgrounds[i];
    if (!g || !b || !this.bgProg) return;
    gl.useProgram(this.bgProg);
    gl.uniformMatrix4fv(this.uBg.u_view, false, view);
    gl.uniformMatrix4fv(this.uBg.u_proj, false, proj);
    gl.uniform4f(this.uBg.u_tint, b.brightness / 100, b.brightness / 100, b.brightness / 100, b.alpha / 255);
    gl.uniform1i(this.uBg.u_image, BACKGROUND_UNIT);
    gl.activeTexture(gl.TEXTURE0 + BACKGROUND_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, g.tex);
    gl.bindSampler(BACKGROUND_UNIT, this.bgSampler);
    gl.bindVertexArray(g.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindSampler(BACKGROUND_UNIT, null);
    gl.activeTexture(gl.TEXTURE0);
  }

  setColours(rgba: Uint8Array): void {
    const n = Math.min(rgba.length, this.colourBytes.length);
    this.colourBytes.set(n === rgba.length ? rgba : rgba.subarray(0, n));
    this.clustersDirty = true;
    if (!this.lost && !this.gl.isContextLost()) this.uploadColours();
  }

  private uploadColours(): void {
    const gl = this.gl;
    if (!this.colourTex) return;
    const full = this.texWidth * this.texHeight * 4;
    let data = this.colourBytes;
    if (data.length !== full) {
      // The last row is partial; upload from a padded copy, reused between uploads.
      if (this.paddedColours.length !== full) this.paddedColours = new Uint8Array(full);
      this.paddedColours.set(data.subarray(0, Math.min(data.length, full)));
      data = this.paddedColours;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.colourTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.texWidth, this.texHeight, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }

  // Matches the drawing buffer to the canvas's CSS size in device pixels, as
  // xLights' MTKView drawable is the view size times the backing scale.
  resize(): void {
    const dpr = typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  render(view: Float64Array, proj: Float64Array): void {
    const gl = this.gl;
    if (this.disposed || this.lost || gl.isContextLost()) return;
    if (this.currentLook === 'cinematic' && this.cinematicError === null) {
      try {
        this.renderCinematic(view, proj);
        return;
      } catch (err) {
        // A GPU that cannot build the night look draws the faithful one instead,
        // and lookInfo() says why.
        this.cinematicError = err instanceof Error ? err.message : String(err);
        this.cinematic = null;
      }
    }
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    // The cinematic look draws into its own framebuffers and binds a sampler
    // object on unit 1: back to the canvas and plain texture state.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindSampler(0, null);
    gl.bindSampler(1, null);
    gl.colorMask(true, true, true, true);
    gl.blendEquation(gl.FUNC_ADD);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 1);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    // ModelPreview::StartDrawing enables blending for every draw.
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // ModelPreview::EndDrawing in 3D (src-ui-wx/layout/ModelPreview.cpp:1920):
    // solidViewObjectProgram, solidProgram, transparentViewObjectProgram,
    // transparentProgram.
    // 1. The mesh's opaque submeshes (drawMeshSolids) or its wireframe.
    if (this.faithfulMesh && this.meshGpu.length) {
      this.faithfulMesh.draw(gl, this.meshGpu, view, proj, 'solid', this.faithfulSampler);
    }

    // 2. Lights of the solid program, 4. those of the transparent program
    //    (blended circles); depth LESS_EQUAL with writes (the frame's default state).
    const lights = this.pixelProg && this.colourTex && this.ranges.length;
    if (lights || this.bgGpu.length > 0) {
      if (lights && this.depthSort(view)) this.writeInstances();
      this.sortModels(view, proj);
      this.drawFaithfulLights(view, proj, w, h, false);
    }
    // 3. The mesh's translucent submeshes (drawMeshTransparents).
    if (this.faithfulMesh && this.meshHasTransparent) {
      this.faithfulMesh.draw(gl, this.meshGpu, view, proj, 'transparent', this.faithfulSampler);
    }
    if (lights) this.drawFaithfulLights(view, proj, w, h, true);
  }

  // Orders the models as ModelPreview::Render does before it draws them:
  // back to front by their centres through this camera, or in 2D by minus
  // their z (src/core/draw-order.ts). The order is kept while what it was
  // worked out from holds: in 2D always, in 3D while the z row of
  // projection * view is unchanged.
  private sortModels(view: Float64Array, proj: Float64Array): void {
    const keys = this.modelKeys;
    const centres = this.slotCentre;
    if (keys.length < 2 || centres === null) return;
    let pv: Float64Array | null = null;
    if (this.flat) {
      if (this.orderFor === 'flat') return;
      this.orderFor = 'flat';
    } else {
      // Only the z row of projection * view is read.
      pv = this.projView;
      for (let c = 0; c < 4; c++) {
        let z = 0;
        for (let k = 0; k < 4; k++) z += proj[k * 4 + 2] * view[c * 4 + k];
        pv[c * 4 + 2] = z;
      }
      const z = this.orderZ;
      if (this.orderFor === '3d' && z[0] === pv[2] && z[1] === pv[6] && z[2] === pv[10] && z[3] === pv[14]) return;
      z[0] = pv[2];
      z[1] = pv[6];
      z[2] = pv[10];
      z[3] = pv[14];
      this.orderFor = '3d';
    }
    modelSortKeys(centres, pv, keys);
    modelDrawOrder(keys, this.modelOrder, this.slotRank);
  }

  // One program's lights (ModelPreview's solidProgram or transparentProgram),
  // model by model in drawing order: points through the point program, runs
  // of them that follow on in the instance buffers drawn at once, and each
  // model's circles through the circle program with the model's disc axes.
  private drawFaithfulLights(view: Float64Array, proj: Float64Array, w: number, h: number, transparent: boolean): void {
    const gl = this.gl;
    const b = this.pixels;
    if (!b || !this.pixelProg || !this.circleProg || !this.colourTex) return;
    const pass = this.modelSegments[transparent ? 1 : 0];
    const backgrounds = !transparent && this.bgGpu.length > 0;
    // A batch with no lights has no step VAO and no segments; its
    // backgrounds (inactive models') are still drawn.
    const lights = this.stepVao !== null && pass.some((m) => m.length > 0);
    if (!backgrounds && !lights) return;
    gl.depthFunc(gl.LEQUAL);
    const viewF = f32Into(this.scratchF1, view);
    const projF = f32Into(this.scratchF2, proj);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.colourTex);
    gl.useProgram(this.circleProg);
    gl.uniformMatrix4fv(this.uCircle.u_view, false, viewF);
    gl.uniformMatrix4fv(this.uCircle.u_proj, false, projF);
    gl.uniform1i(this.uCircle.u_texWidth, this.texWidth);
    gl.uniform1i(this.uCircle.u_colors, 0);
    gl.useProgram(this.pixelProg);
    gl.uniformMatrix4fv(this.uPix.u_view, false, viewF);
    gl.uniformMatrix4fv(this.uPix.u_proj, false, projF);
    gl.uniform2f(this.uPix.u_viewport, w, h);
    gl.uniform1i(this.uPix.u_texWidth, this.texWidth);
    gl.uniform1i(this.uPix.u_colors, 0);
    let program: 'points' | 'circles' | 'other' = 'points';
    gl.bindVertexArray(this.stepVao);
    const disc = b.modelDisc && b.modelDisc.length >= pass.length * 6 ? b.modelDisc : null;
    let runFrom = 0;
    let runTo = 0;
    const flushPoints = (): void => {
      if (runTo <= runFrom) return;
      if (program !== 'points') {
        gl.useProgram(this.pixelProg);
        program = 'points';
      }
      this.pointInstancesAt(runFrom);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, runTo - runFrom);
      runFrom = runTo = 0;
    };
    for (const m of this.modelOrder) {
      const bgs = backgrounds ? this.backgroundsOf.get(m) : undefined;
      if (bgs) {
        // CustomModel::DisplayModelOnWindow adds its background to the solid
        // program before the model's own lights.
        flushPoints();
        for (const i of bgs) this.drawBackground(i, viewF, projF);
        program = 'other';
        gl.bindVertexArray(this.stepVao);
      }
      for (const si of pass[m] ?? []) {
        const seg = this.segments[si];
        if (!seg.circle) {
          if (runTo > runFrom && runTo === seg.from) runTo = seg.to;
          else {
            flushPoints();
            runFrom = seg.from;
            runTo = seg.to;
          }
          continue;
        }
        flushPoints();
        if (program !== 'circles') {
          gl.useProgram(this.circleProg);
          program = 'circles';
        }
        if (disc) {
          gl.uniform3f(this.uCircle.u_axisU, disc[m * 6], disc[m * 6 + 1], disc[m * 6 + 2]);
          gl.uniform3f(this.uCircle.u_axisV, disc[m * 6 + 3], disc[m * 6 + 4], disc[m * 6 + 5]);
        } else {
          gl.uniform3f(this.uCircle.u_axisU, 0.5, 0, 0);
          gl.uniform3f(this.uCircle.u_axisV, 0, 0.5, 0);
        }
        this.pointInstancesAt(seg.from);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, seg.segments * 3, seg.to - seg.from);
      }
    }
    flushPoints();
    gl.bindVertexArray(null);
  }

  // Points the step VAO's instance attributes (position, size, node, style)
  // at instance first.
  private pointInstancesAt(first: number): void {
    const gl = this.gl;
    const [posBuf, sizeBuf, nodeBuf, styleBuf] = this.instBufs;
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, first * 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, sizeBuf);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, first * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, nodeBuf);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, 0, first * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, styleBuf);
    gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_BYTE, 0, first);
  }

  // ---------------------------------------------------------------- cinematic

  // The scene extent: lights and meshes together.
  private sceneBox(): { min: [number, number, number]; max: [number, number, number] } | null {
    let box: { min: [number, number, number]; max: [number, number, number] } | null = this.lightBox
      ? { min: [...this.lightBox.min], max: [...this.lightBox.max] }
      : null;
    for (const mb of this.meshBoxes) {
      if (!mb) continue;
      if (!box) box = { min: [...mb.min], max: [...mb.max] };
      else
        for (let k = 0; k < 3; k++) {
          box.min[k] = Math.min(box.min[k], mb.min[k]);
          box.max[k] = Math.max(box.max[k], mb.max[k]);
        }
    }
    return box;
  }

  private updateShading(): void {
    const o = this.drawnOptions;
    const s = this.shading;
    s.ambient = [o.ambient * o.ambientTint[0], o.ambient * o.ambientTint[1], o.ambient * o.ambientTint[2]];
    const cl = this.clusters;
    if (cl && this.clustersDirty) {
      const ctrl = o.controllerBrightness && this.outputTex !== null;
      clusterColours(cl, this.pixels ? this.pixels.nodeIndex : new Uint32Array(0), this.colourBytes, this.clusterSums, undefined, ctrl ? this.output : undefined);
      for (let c = 0; c < cl.count; c++) {
        s.lightPos[c * 4] = cl.centre[c * 4];
        s.lightPos[c * 4 + 1] = cl.centre[c * 4 + 1];
        s.lightPos[c * 4 + 2] = cl.centre[c * 4 + 2];
        s.lightPos[c * 4 + 3] = cl.centre[c * 4 + 3];
        s.lightCol[c * 4] = this.clusterSums[c * 4];
        s.lightCol[c * 4 + 1] = this.clusterSums[c * 4 + 1];
        s.lightCol[c * 4 + 2] = this.clusterSums[c * 4 + 2];
        s.lightCol[c * 4 + 3] = 0;
      }
      this.clustersDirty = false;
    }
    s.lightCount = cl ? cl.count : 0;
    s.lightGain = o.lightGain * this.spacing * this.spacing;
    s.fogColor = [o.horizon[0], o.horizon[1], o.horizon[2]];
    s.sunDir = sunDirection(o.timeOfDay, this.sunHeading);
    s.sunColour = sunColour(o.timeOfDay);
    // The floods light on the spill's scale, with the light spill setting at
    // this time of day, so by day they have gone as the spill has.
    fillFloodUniforms(s.floods, this.floodLamps, o.lightGain, this.spacing, this.floodColour);
  }

  // Flood lamp i's linear colour now, read as the bulbs read theirs.
  private readonly floodColour = (i: number, out: Float32Array, at: number): void => {
    const f = this.floodLamps[i];
    const ctrl = this.drawnOptions.controllerBrightness && this.outputTex !== null;
    lightColour(f.node, f.lights[0], this.colourBytes, out, at, ctrl ? this.output : undefined);
  };

  // The flood lamps for the cinematic scene, rebuilt when they or the meshes
  // change: their shadow frames reach past the scene box.
  private floodsForScene(): CinematicFloods {
    const from = this.floodSceneFor;
    if (from.version !== this.floodVersion || from.meshes !== this.meshVersion) {
      from.version = this.floodVersion;
      from.meshes = this.meshVersion;
      const box = this.sceneBox();
      const lamps = this.floodLamps;
      this.floodScene = {
        version: ++this.floodSceneVersion,
        lamps,
        rows: lamps.map((f) => this.output.row[f.lights[0]] ?? 0),
        frames: box ? lamps.map((f) => floodShadowFrame(f, box)) : [],
        headHalfWidth: this.spacing * FLOOD.headOfSpacing,
      };
    }
    return this.floodScene;
  }

  // The ground under the scene (lights and meshes): its height, centre and
  // the scene's radius across it, or null with nothing loaded or a 2D layout
  // (setFlat). The cinematic
  // look draws it and fogs it from GROUND_FOG_START to GROUND_FOG_END radii
  // out; a double-click glide (src/web/pick.ts spotAt) lands on it.
  groundPlane(): { y: number; cx: number; cz: number; radius: number } | null {
    if (this.flat) return null;
    const box = this.sceneBox();
    if (!box) return null;
    const cx = (box.min[0] + box.max[0]) / 2;
    const cz = (box.min[2] + box.max[2]) / 2;
    const radius = Math.max(Math.hypot(box.max[0] - box.min[0], box.max[2] - box.min[2]) / 2, this.spacing * 10);
    // Just under everything, so a mesh's own terrain draws over it.
    return { y: box.min[1] - Math.max(0.5, radius * 0.002), cx, cz, radius };
  }

  private renderCinematic(view: Float64Array, proj: Float64Array): void {
    const gl = this.gl;
    if (!this.cinematic) this.cinematic = new Cinematic(gl);
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    this.updateShading();
    const ground = this.groundPlane();
    if (ground) {
      this.shading.fog = [ground.cx, ground.cz, ground.radius * GROUND_FOG_START, ground.radius * GROUND_FOG_END];
    } else {
      this.shading.fog = [0, 0, 1e9, 2e9];
    }
    this.cinematic.render(
      gl,
      view,
      proj,
      w,
      h,
      {
        ranges: this.ranges,
        colourTex: this.colourTex,
        texWidth: this.texWidth,
        outputTex: this.outputTex,
        meshes: this.meshGpu,
        shading: this.shading,
        ground,
        sunShadow: this.sunShadowFor(ground),
        floods: this.floodsForScene(),
      },
      this.drawnOptions,
    );
  }

  // The sun's shadow frame for this frame's shading: null at night or with no
  // solid mesh. It is worked out again, under a new version, only when the
  // sun's direction, the meshes or the ground height change; the map is drawn
  // only for a new version.
  private sunShadowFor(ground: { y: number } | null): { version: number; frame: ShadowFrame } | null {
    const s = this.shading;
    if (s.sunColour[0] === 0 && s.sunColour[1] === 0 && s.sunColour[2] === 0) return null;
    const from = this.sunShadowFrom;
    const d = s.sunDir;
    const gy = ground ? ground.y : null;
    if (from.meshes !== this.meshVersion || from.dir[0] !== d[0] || from.dir[1] !== d[1] || from.dir[2] !== d[2] || from.groundY !== gy) {
      from.meshes = this.meshVersion;
      from.dir[0] = d[0];
      from.dir[1] = d[1];
      from.dir[2] = d[2];
      from.groundY = gy;
      const casters = this.meshBoxes.filter((_, i) => this.meshes[i].meshOnly !== true);
      const frame = sunShadowFrame(d, casters, gy);
      this.sunShadow = frame ? { version: ++this.sunShadowVersion, frame } : null;
    }
    return this.sunShadow;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    const gl = this.gl;
    if (!gl.isContextLost()) {
      this.releasePixels();
      this.releaseMeshes();
      if (this.cornerBuf) gl.deleteBuffer(this.cornerBuf);
      if (this.pixelProg) gl.deleteProgram(this.pixelProg);
      if (this.circleProg) gl.deleteProgram(this.circleProg);
      this.releaseBackgrounds();
      if (this.bgProg) gl.deleteProgram(this.bgProg);
      if (this.bgSampler) gl.deleteSampler(this.bgSampler);
      if (this.faithfulMesh) this.faithfulMesh.dispose(gl);
      if (this.faithfulSampler) gl.deleteSampler(this.faithfulSampler);
      if (this.cinematic) this.cinematic.dispose(gl);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    this.cornerBuf = null;
    this.pixelProg = null;
    this.circleProg = null;
    this.bgProg = null;
    this.bgSampler = null;
    this.backgrounds = [];
    this.faithfulMesh = null;
    this.faithfulSampler = null;
    this.cinematic = null;
    this.pixels = null;
    this.meshes = [];
  }
}
