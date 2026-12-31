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
// RGBA8 texture indexed by node with texelFetch. The layout's view objects
// besides meshes (grids, pictures, terrain, rulers) are render/viewobjects.ts;
// Image and Label models render/surfaces.ts. The faithful look draws every
// model's part of each program (lights, a Custom model's background, an
// Image or Label) in one order, the preview's (src/core/draw-order.ts).
//
// Two looks (setLook): 'faithful' is the xLights preview, drawn straight to the
// canvas; 'cinematic' is the night photograph of src/web/render/cinematic.ts,
// drawn through an HDR target from the same light instances, colour texture
// and meshes. The faithful light path is untouched by the cinematic one; the
// dev gate (src/web/dev/gate.html) checks it byte for byte.

import type { Mat4, Vec3 } from '../core/math.ts';
import type { Look, LookRenderer } from './types.ts';
import { link } from './render/gl.ts';
import { fittedDepthProjection, flatDepthProjection } from './camera.ts';
import { Extent } from './render/extent.ts';
import type { Box } from './render/extent.ts';
import { FaithfulMeshProgram, fitsTexture, meshWorldBox, mulInto, releaseMesh, uploadMesh } from './render/meshgpu.ts';
import type { MeshBatch, MeshGpu, MeshTexture } from './render/meshgpu.ts';
import { Cinematic, DEFAULT_CINEMATIC } from './render/cinematic.ts';
import { atTimeOfDay, sunColour, sunDirection } from './render/daylight.ts';
import { sunShadowFrame } from './render/shadow.ts';
import type { ShadowFrame } from './render/shadow.ts';
import type { CinematicOptions } from './render/cinematic.ts';
import { bulbRadii, buildClusters, clusterColours, lightColour, moveClusters } from './render/bulbs.ts';
import type { LightClusters, OutputLookup } from './render/bulbs.ts';
import { clampBeam, FLOOD, MAX_FLOODS, emptyFloodUniforms, fillFloodUniforms, floodShadowFrame } from './render/floods.ts';
import type { FloodLamp } from './render/floods.ts';
import type { CinematicFloods } from './render/cinematic.ts';
import { DEFAULT_OUTPUT_BRIGHTNESS, DEFAULT_OUTPUT_GAMMA, outputTableRow } from '../core/controller-output.ts';
import { MAX_SHADING_LIGHTS } from './render/meshgpu.ts';
import { circleSegments, drawPart, MAX_CIRCLE_SEGMENTS, modelDrawOrder, modelSortKeys, planProgram, runLayout, PART_BACKGROUND, PART_CIRCLES, PART_ITEM, PART_POINTS, PART_SHAPES } from '../core/draw-order.ts';
import type { DrawPart } from '../core/draw-order.ts';
import type { CinematicShading } from './render/meshgpu.ts';
import { readImagePixels, SurfacePass } from './render/surfaces.ts';
import type { SurfaceItem } from './render/surfaces.ts';
import { TEXTURED_ALL, TEXTURED_REST, TEXTURED_SOLID } from './render/textured.ts';
import { ViewObjectsGpu } from './render/viewobjects.ts';
import type { SceneSteps, SceneTextureStep } from './render/viewobjects.ts';
import { DmxGpu } from './render/dmxgpu.ts';
import type { DmxMeshDraw } from './render/dmxgpu.ts';
import { DMX_MESH } from '../core/dmx/draw.ts';
import type { DmxGeometry } from '../core/dmx/draw.ts';
import { LIGHT_SHAPE } from '../core/show.ts';
import type { ShowMotion } from '../core/show.ts';

// instanceOf's entry for a light with no instance (a DMX model's node).
const NO_INSTANCE = 0xffffffff;

export type { SurfaceItem } from './render/surfaces.ts';

export type { MeshBatch, MeshGroup, MeshMaterial, MeshTexture } from './render/meshgpu.ts';
export type { SceneDrawStep, SceneLineStep, SceneMeshStep, SceneStep, SceneSteps, SceneTextStep, SceneTextureStep, SceneTriangleStep } from './render/viewobjects.ts';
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
  // centre (xyz, never flattened), which orders the models as
  // ModelPreview::Render does, every frame the camera moves; its place in the
  // preview's list of models, which orders models with the same key; 1 when
  // the transparent program draws it; its circle-style lights' disc axes (u
  // then v, 6 floats); its matrix, model to world, by which it is told how far
  // the camera has turned round it (depthSort). Without a centre models draw
  // in batch order; without a rank ties go in batch order; without the flag a
  // light is transparent when it is a blended circle; without axes a disc
  // lies in the world's XY plane, PixelSize across; without a matrix a model
  // is not stretched.
  modelCentre?: Float32Array;
  modelRank?: Uint32Array;
  modelTransparent?: Uint8Array;
  modelDisc?: Float32Array;
  modelMatrix?: readonly ArrayLike<number>[];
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
  // circleSegments (src/core/draw-order.ts): clamped as a float first, so a
  // PixelSize past int range cannot wrap.
  int segments = int(clamp(a_size, 16.0, ${MAX_CIRCLE_SEGMENTS}.0));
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

// port of src-apple-core/Shaders/MetalShaders.metal:63 colorFragmentShader
const CIRCLE_FS = `#version 300 es
precision highp float;
in vec4 v_color;
out vec4 o_color;
void main() {
  o_color = v_color;
}`;

// ------------------------------------------------------------------ helpers

const IDENTITY: Float64Array = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

// Copies a Mat4 into a reused Float32Array, so a render allocates nothing.
function f32Into(out: Float32Array, m: Mat4): Float32Array {
  out.set(m);
  return out;
}

// The world bounds of each picture step (positions are in world space).
function pictureBoxes(steps: SceneSteps): { min: [number, number, number]; max: [number, number, number] }[] {
  const out: { min: [number, number, number]; max: [number, number, number] }[] = [];
  for (const s of [...steps.solid, ...steps.transparent]) {
    if (s.kind !== 'texture' || s.positions.length < 3) continue;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    const p = s.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p[i + k]);
        max[k] = Math.max(max[k], p[i + k]);
      }
    }
    out.push({ min, max });
  }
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
  transparent: boolean; // the program: solid or transparent
  segments: number; // circles: the most any of its lights has
  axis?: number[]; // the line of sight in the model's own axes when its lights were last sorted
}

interface PixelRange {
  vao: WebGLVertexArrayObject;
  first: number;
  count: number;
}

const COLOR_TEX_MAX_WIDTH = 4096;

// How long the models' order holds before the instance buffers are laid out
// for it: longer than the gaps between the steps of a slow drag.
const RELAY_HOLD_MS = 300;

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
  // Per program (solid, transparent), per slot: what the slot draws in it
  // (rebuildParts); and per program its draws in modelOrder (planProgram),
  // planned again when the order or the parts change.
  private slotParts: [DrawPart[][], DrawPart[][]] = [[], []];
  private plans: [DrawPart[], DrawPart[]] = [[], []];
  private planCounts: [number, number] = [0, 0];
  private planned = false;
  // The instance buffers' run layout follows modelOrder (relayInstances):
  // orderVersion counts changes of modelOrder, layoutVersion the one the
  // runs were last laid out for. The rest is scratch for the layout:
  // per slot its place in modelOrder, the runs in their new order, and the
  // spare order arrays the runs are copied into.
  private orderVersion = 0;
  private layoutVersion = -1;
  private orderChangedAt = -Infinity; // performance.now() of the last frame that changed modelOrder
  private slotPlace: Uint32Array = new Uint32Array(0);
  private runOrder: Uint32Array = new Uint32Array(0);
  private spareBase: Uint32Array = new Uint32Array(0);
  private spareOrder: Uint32Array = new Uint32Array(0);
  // writeInstances' CPU copies of the instance buffers, for n instances.
  private instData: { n: number; data: ArrayBufferView[] } = { n: -1, data: [] };
  private opaqueCount = 0;
  private meshes: MeshBatch[] = [];
  // The DMX models' shapes for the frame shown and their pictures (setDmx).
  private dmxGeometry: DmxGeometry | null = null;
  private dmxImages: ReadonlyMap<string, MeshTexture> = new Map();
  // Their meshes, by file as the layout names it (setDmxMeshes).
  private dmxMeshes: ReadonlyMap<string, MeshBatch> = new Map();
  private dmxHidden: ReadonlySet<number> = new Set();
  private dmxReach: { min: Vec3; max: Vec3 }[] = [];
  private maxTextureSize = 0; // MAX_TEXTURE_SIZE, read in initGl
  // The batch models the geometry draws for, in its order: each gets a
  // PART_SHAPES in both programs (rebuildParts).
  private dmxSlots: number[] = [];
  // Per light, 1 for a DMX model's node: drawn as its model's shapes, never as a light.
  private shapeMask: Uint8Array | null = null;
  private colourBytes: Uint8Array = new Uint8Array(4);
  private paddedColours: Uint8Array = new Uint8Array(0); // reused when the last texture row is partial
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
  private houseMeshes = 0; // how many of the meshes, from the first, are the house's (setMeshes)
  private pictureBoxes: { min: [number, number, number]; max: [number, number, number] }[] = [];
  // Where everything drawn is, for the near plane (drawnBoxes): every light,
  // the followers and whatever moves with them wherever they have been since
  // the batch was set, the view objects' lines, pictures and text, the
  // Custom backgrounds, and the DMX models' shapes and meshes on this frame.
  private readonly lightsAt = new Extent();
  private readonly movedTo = new Extent();
  private readonly objectsAt = new Extent();
  private readonly backgroundsAt = new Extent();
  private readonly dmxAt = new Extent();
  private readonly meshSizes = new WeakMap<MeshBatch, Extent>(); // a DMX mesh file's own box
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
  private floodGiven: FloodLamp[] = []; // as setFloods was given them, before followFloods
  private floodsLeftOver = 0;
  private floodMask: Uint8Array | null = null;
  private floodVersion = 0;
  private floodScene: CinematicFloods = { version: 0, lamps: [], rows: [], frames: [], headHalfWidth: 1 };
  private floodSceneFor = { version: -1, meshes: -1 };
  private floodSceneVersion = 0;
  readonly meshWarnings: string[] = [];
  // Image and Label models (render/surfaces.ts), drawn at their model's
  // place in its program (rebuildParts).
  private surfaceItems: SurfaceItem[] = [];
  private surfacePass: SurfacePass | null = null;
  // The models that follow a moving part of another (setMotion), as the
  // frame shown moved them: every light's position (the batch's, the
  // followers' moved), each model's circle disc axes, and the matrix an
  // Image or Label is drawn through, by model. Null and empty while nothing
  // has moved; a new batch clears them. instanceOf is order's inverse, light
  // to instance (NO_INSTANCE for a DMX model's node), as writeInstances last
  // laid the instances out.
  private livePositions: Float32Array | null = null;
  private liveDisc: Float32Array | null = null;
  private readonly surfaceMotion = new Map<number, Float64Array>();
  private instanceOf: Uint32Array = new Uint32Array(0);
  // The ShowMotion version written last (-1: none since the batch or the
  // backgrounds were set), and per light, 1 for a follower's.
  private motionSeen = -1;
  private followerMask: Uint8Array | null = null;
  // Per flood lamp, the point setFloods aimed it at: a lamp of a follower
  // moves with its lights and keeps aiming there (followFloods).
  private floodTargets: Vec3[] = [];
  // Scratch matrices, so render() allocates nothing.
  private readonly scratchF1 = new Float32Array(16);
  private readonly scratchF2 = new Float32Array(16);
  private readonly flatProj = new Float64Array(16);
  private readonly frameEye = { view: IDENTITY, proj: IDENTITY }; // set by oneDepth

  // GPU resources.
  private pixelProg: WebGLProgram | null = null;
  private circleProg: WebGLProgram | null = null;
  // The faithful look's VAO, pointed at each run of instances as it is drawn
  // (WebGL2 has no base instance).
  private stepVao: WebGLVertexArrayObject | null = null;
  private uCircle: Record<string, WebGLUniformLocation | null> = {};
  // Custom model backgrounds: what was set, the slot each one goes to, and
  // each as a picture step drawn through the view objects' texture pass
  // (render/viewobjects.ts), which keeps them to rebuild after a context loss.
  private backgrounds: BackgroundQuad[] = [];
  private backgroundSlot: number[] = [];
  private backgroundSteps: SceneTextureStep[] = [];
  private backgroundOfRank = new Map<number, number>(); // layout rank -> index in backgrounds (setMotion)
  private readonly backgroundGpu = new ViewObjectsGpu();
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
  // The view-object steps setMeshes was given (null: the meshes alone, in
  // order), their GPU copies, and what the cinematic look draws as the house.
  private sceneSteps: SceneSteps | null = null;
  private readonly viewObjects = new ViewObjectsGpu();
  private cinematicDrawn: MeshGpu[] = [];
  private readonly oneMesh: MeshGpu[] = [];
  private dmxGpu: DmxGpu | null = null;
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
    this.viewObjects.init(gl);
    this.backgroundGpu.init(gl);
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.dmxGpu = new DmxGpu(gl);
    this.dmxGpu.setImages(gl, this.dmxImages);
    this.dmxGpu.setMeshes(gl, this.dmxMeshes);
    this.dmxGpu.setHidden(this.dmxHidden);
    if (this.dmxGeometry) this.dmxGpu.upload(gl, this.dmxGeometry);
    if (this.pixels) this.uploadPixels();
    this.uploadMeshes();
    this.uploadBackgrounds();
    this.surfacePass = new SurfacePass(gl);
    this.surfacePass.set(gl, this.surfaceItems);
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
    this.viewObjects.release(gl);
    this.cinematicDrawn = [];
  }

  // extent: the lights' part of the scene box, which the ground lies under
  // (src/web/player.ts lightsBox, which leaves out lights with no place in the
  // show); absent, the box of every light.
  setPixels(b: PixelBatch, extent?: { min: [number, number, number]; max: [number, number, number] } | null): void {
    const n = b.nodeIndex.length;
    if (b.positions.length < n * 3 || b.sizePx.length < n || b.style.length < n) {
      throw new Error('PixelBatch arrays disagree on the light count');
    }
    this.pixels = b;
    this.livePositions = null;
    this.liveDisc = null;
    this.surfaceMotion.clear();
    this.motionSeen = -1;
    this.followerMask = null;
    // The instances: the solid program's lights (models in batch order), then
    // the transparent program's; drawing goes model by model in the order of
    // their centres (render). Each model's points and circles are separate
    // segments, and a segment with any non-square light gets depth sorted.
    const models = b.modelStart && b.modelStart.length ? b.modelStart.length : 1;
    const startOf = (m: number): number => (m === 0 || !b.modelStart ? 0 : Math.min(n, Math.max(b.modelStart[m], b.modelStart[m - 1])));
    const endOf = (m: number): number => (m + 1 < models && b.modelStart ? Math.min(n, Math.max(b.modelStart[m + 1], startOf(m))) : n);
    const transparentFlag = b.modelTransparent && b.modelTransparent.length >= models ? b.modelTransparent : null;
    // A DMX model's nodes (style LIGHT_SHAPE) are not lights: they get no
    // instance, so neither look draws them, and no cluster. Its model's
    // shapes draw in its place (setDmx).
    let shapes: Uint8Array | null = null;
    let lit = n;
    for (let i = 0; i < n; i++) {
      if (b.style[i] !== LIGHT_SHAPE) continue;
      shapes ??= new Uint8Array(n);
      shapes[i] = 1;
      lit--;
    }
    this.shapeMask = shapes;
    const order = new Uint32Array(lit);
    const segments: Segment[] = [];
    let k = 0;
    for (const transparent of [false, true]) {
      for (let m = 0; m < models; m++) {
        for (const circle of [false, true]) {
          const from = k;
          let sortable = false;
          let most = 0;
          for (let i = startOf(m); i < endOf(m); i++) {
            if (shapes && shapes[i]) continue;
            const t = transparentFlag ? transparentFlag[m] === 1 : b.style[i] === 3;
            if (t !== transparent || (b.style[i] >= 2) !== circle) continue;
            order[k++] = i;
            if (b.style[i] !== 0) sortable = true;
            if (circle) most = Math.max(most, circleSegments(b.sizePx[i]));
          }
          if (k > from) segments.push({ from, to: k, sort: sortable, model: m, circle, transparent, segments: most });
        }
      }
      if (!transparent) this.opaqueCount = k;
    }
    this.order = order;
    this.baseOrder = order.slice();
    this.segments = segments;
    this.runOrder = new Uint32Array(segments.length);
    this.spareBase = new Uint32Array(lit);
    this.spareOrder = new Uint32Array(lit);
    this.layoutVersion = -1;
    this.batchModels = models;
    // Cinematic: bulb sizes, light clusters and the extent of the lights. A
    // new batch has no flood lamps until setFloods.
    const bulbs = bulbRadii(b, shapes ?? undefined);
    this.radii = bulbs.radii;
    this.spacing = bulbs.spacing;
    this.floodLamps = [];
    this.floodTargets = [];
    this.floodGiven = [];
    this.floodsLeftOver = 0;
    this.floodMask = null;
    this.floodVersion++;
    this.rebuildClusters();
    // Nor Image or Label models until setSurfaces.
    this.surfaceItems = [];
    if (this.surfacePass && !this.lost && !this.gl.isContextLost()) this.surfacePass.set(this.gl, []);
    this.rebuildSlots();
    this.output = outputLookupFor(b);
    this.movedTo.clear();
    const at = this.lightsAt;
    at.clear();
    at.addPoints(b.positions, 0, n);
    this.lightBox = extent !== undefined ? extent : at.empty ? null : { min: [...at.min], max: [...at.max] };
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
    if (sameLamps(drawn, this.floodGiven)) return;
    this.floodGiven = drawn.map((f) => ({ ...f, lights: f.lights.slice() }));
    this.floodLamps = drawn.map((f) => ({ ...f, lights: f.lights.slice() }));
    this.floodTargets = drawn.map((f) => [f.position[0] + f.direction[0] * f.throw, f.position[1] + f.direction[1] * f.throw, f.position[2] + f.direction[2] * f.throw]);
    // A follower's lamp stands where its lights are now.
    this.followFloods();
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

  // Puts each flood lamp of a follower (followerMask) at the mean of its
  // lights where they are now (livePositions), aimed at the point setFloods
  // aimed it at; the shadow frames are drawn again when one moved. A lamp
  // standing on its aim point keeps its direction.
  private followFloods(): void {
    const at = this.livePositions;
    const mask = this.followerMask;
    if (!at || !mask) return;
    let moved = false;
    this.floodLamps.forEach((f, i) => {
      if (f.lights.length === 0 || !mask[f.lights[0]]) return;
      const p: Vec3 = [0, 0, 0];
      for (const l of f.lights) for (let k = 0; k < 3; k++) p[k] += at[l * 3 + k] / f.lights.length;
      if (!p.every(Number.isFinite) || (p[0] === f.position[0] && p[1] === f.position[1] && p[2] === f.position[2])) return;
      const t = this.floodTargets[i];
      const d: Vec3 = [t[0] - p[0], t[1] - p[1], t[2] - p[2]];
      const reach = Math.hypot(d[0], d[1], d[2]);
      const aimed = reach > 1e-9 && Number.isFinite(reach);
      this.floodLamps[i] = {
        ...f,
        position: p,
        direction: aimed ? [d[0] / reach, d[1] / reach, d[2] / reach] : f.direction,
        throw: aimed ? reach : f.throw,
      };
      moved = true;
    });
    if (moved) this.floodVersion++;
  }

  // The light clusters of the batch, leaving out the flood lamps' lights
  // (floodMask): the one place they are built.
  private rebuildClusters(): void {
    const b = this.pixels;
    const n = b ? b.nodeIndex.length : 0;
    let skip = this.floodMask ?? this.shapeMask ?? undefined;
    if (this.floodMask && this.shapeMask) {
      skip = this.floodMask.slice();
      for (let i = 0; i < skip.length; i++) skip[i] |= this.shapeMask[i];
    }
    this.clusters = b && n > 0 && (!skip || skip.some((v) => v === 0)) ? buildClusters(this.livePositions ?? b.positions, n, b.modelStart, this.spacing, skip) : null;
    this.clustersDirty = true;
  }

  // The flood lamps drawn now, for checks.
  floods(): FloodLamp[] {
    return this.floodLamps.map((f) => ({ ...f, lights: f.lights.slice() }));
  }

  // Points vao's attributes at the corner buffer and at the instance buffers
  // from instance first on.
  private pointInstances(vao: WebGLVertexArrayObject, first: number): void {
    const gl = this.gl;
    const [posBuf, sizeBuf, nodeBuf, styleBuf, radiusBuf, rowBuf] = this.instBufs;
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
      this.pointInstances(vao, first);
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

  // Fills the instance buffers in the current draw order: all of them, or once
  // they have been, the instances of one segment.
  private writeInstances(seg?: Segment): void {
    const gl = this.gl;
    const b = this.pixels;
    if (!b || this.instBufs.length !== 6) return;
    const n = this.order.length;
    const { from, to } = seg ?? { from: 0, to: n };
    // The CPU copies are kept between calls: the depth sort writes them again
    // each time the camera turns far enough.
    if (this.instData.n !== n) {
      this.instData = {
        n,
        data: [new Float32Array(n * 3), new Float32Array(n), new Uint32Array(n), new Uint8Array(n), new Float32Array(n), new Uint32Array(n)],
      };
    }
    const data = this.instData.data;
    const [pos, size, node, style, radius, row] = data as [Float32Array, Float32Array, Uint32Array, Uint8Array, Float32Array, Uint32Array];
    const radii = this.radii.length === b.nodeIndex.length ? this.radii : null;
    // A flood lamp's light gets radius 0: the glow pass draws no bulb for it.
    const flood = this.floodMask;
    const rows = this.output.row;
    // Where the lights are drawn: moved, for a model that follows a moving part.
    const at = this.livePositions ?? b.positions;
    if (this.instanceOf.length !== b.nodeIndex.length) this.instanceOf = new Uint32Array(b.nodeIndex.length);
    if (!seg) this.instanceOf.fill(NO_INSTANCE);
    for (let i = from; i < to; i++) {
      const s = this.order[i];
      this.instanceOf[s] = i;
      pos[i * 3] = at[s * 3];
      pos[i * 3 + 1] = at[s * 3 + 1];
      pos[i * 3 + 2] = at[s * 3 + 2];
      size[i] = b.sizePx[s];
      node[i] = b.nodeIndex[s];
      style[i] = b.style[s];
      radius[i] = flood && flood[s] ? 0 : radii ? radii[s] : 1;
      row[i] = rows[s];
    }
    for (let i = 0; i < data.length; i++) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instBufs[i]);
      const each = i ? 1 : 3; // numbers an instance
      if (seg) gl.bufferSubData(gl.ARRAY_BUFFER, (from * data[i].byteLength) / n, data[i], from * each, (to - from) * each);
      else gl.bufferData(gl.ARRAY_BUFFER, data[i], gl.DYNAMIC_DRAW);
    }
  }

  // port of src-core/models/Model.cpp:3137 Model::DisplayModelOnWindow (depth sort, from :3176)
  // Non-square models are drawn back to front: lights sorted ascending on the
  // camera-space z of their node's first coordinate, the third row of the view
  // matrix dotted with the position (positions here are already world space, so
  // the model matrix is folded in). A model is sorted again only when that row,
  // in the model's own axes, has turned by more than about 14 degrees
  // (normalised dot < 0.97): one stretched along an axis, sooner or later than
  // the camera itself. Each segment is one model's lights, so the sort stays
  // inside the model; the models' own order is sortModels'. Returns the
  // segments it sorted.
  private depthSort(view: Float64Array): Segment[] {
    const b = this.pixels as PixelBatch;
    const [x, y, z] = [view[2], view[6], view[10]];
    return this.segments.filter((seg) => {
      if (!seg.sort) return false;
      const m = b.modelMatrix?.[seg.model] ?? IDENTITY;
      const ax = x * m[0] + y * m[1] + z * m[2];
      const ay = x * m[4] + y * m[5] + z * m[6];
      const az = x * m[8] + y * m[9] + z * m[10];
      const p = seg.axis;
      // A model squashed flat along the line of sight has no axis: NaN, sorted once.
      if (p && !((ax * p[0] + ay * p[1] + az * p[2]) / (Math.hypot(ax, ay, az) * Math.hypot(...p)) < 0.97)) return false;
      seg.axis = [ax, ay, az];
      const lights = this.baseOrder.slice(seg.from, seg.to);
      const n = lights.length;
      // Key per node from its first light, so the lights of one node stay together.
      const keys = new Float64Array(n);
      let node = -1;
      let key = 0;
      let lo = Infinity;
      let hi = -Infinity;
      for (let k = 0; k < n; k++) {
        const i = lights[k];
        if (b.nodeIndex[i] !== node) {
          node = b.nodeIndex[i];
          key = x * b.positions[i * 3] + y * b.positions[i * 3 + 1] + z * b.positions[i * 3 + 2];
          if (!Number.isFinite(key)) key = 0;
          lo = Math.min(lo, key);
          hi = Math.max(hi, key);
        }
        keys[k] = key;
      }
      // Key and place packed in one number, the key above in the 52 bits less
      // those of n (xLights' keys are floats, of 24), which sort without a call
      // back per comparison: ten times sooner. Equal keys keep the base order.
      const step = 2 ** 52 / n / (hi - lo || 1);
      for (let k = 0; k < n; k++) keys[k] = Math.floor((keys[k] - lo) * step) * n + k;
      keys.sort();
      for (let k = 0; k < n; k++) this.order[seg.from + k] = lights[keys[k] % n];
      return true;
    });
  }

  // The Image and Label models of the batch set last, in its model order;
  // [] for none. Each is drawn in its xLights program (an Image's picture in
  // the solid one with the square, smooth and solid-circle lights, a Label's
  // text in the transparent one with the blended circles) at its model's
  // place in the frame's model order, as each model adds its draws to the
  // program in turn (ModelPreview::Render, Model::DisplayModelOnWindow). An
  // item whose model is out of range, or shares a model with one before it,
  // is not drawn. The renderer keeps the items to rebuild after a context loss.
  setSurfaces(items: readonly SurfaceItem[]): void {
    this.surfaceItems = items.slice();
    this.rebuildParts();
    if (this.lost || this.gl.isContextLost()) return;
    this.surfacePass?.set(this.gl, this.surfaceItems);
  }

  // A decoded picture's bytes, read through this GL context
  // (render/surfaces.ts readImagePixels); null while the context is lost or
  // when the picture is larger than a texture.
  readImagePixels(image: ImageBitmap): { width: number; height: number; rgba: Uint8Array } | null {
    if (this.lost || this.gl.isContextLost()) return null;
    return readImagePixels(this.gl, image);
  }

  // The meshes, with their materials and decoded textures, and the layout's
  // other view objects as the steps of xLights' two view-object programs
  // (render/viewobjects.ts), which place each mesh among them; without steps
  // the meshes alone are drawn, in order. The first house of them are the
  // layout's own; the rest, the controllers' enclosures, are no part of the
  // scene the ground goes under (sceneBox). The renderer keeps the batches and
  // steps (and so the textures' images) to rebuild after a context loss.
  setMeshes(m: MeshBatch[], steps?: SceneSteps, house = m.length): void {
    this.meshes = m.slice();
    this.meshBoxes = this.meshes.map((mb) => meshWorldBox(mb));
    this.houseMeshes = house;
    this.sceneSteps = steps ?? null;
    this.pictureBoxes = steps ? pictureBoxes(steps) : [];
    this.objectsAt.clear();
    if (steps) for (const s of [...steps.solid, ...steps.transparent]) if (s.kind !== 'mesh') this.objectsAt.addPoints(s.positions);
    this.meshVersion++;
    if (!this.lost && !this.gl.isContextLost()) this.uploadMeshes();
  }

  // Warnings from the last upload of the view objects: a picture too large for the GPU.
  get viewObjectWarnings(): readonly string[] {
    return this.viewObjects.warnings;
  }

  // The DMX models' shapes for the frame now shown (show.fillDmx). The
  // renderer keeps the geometry, which the caller fills again for each new
  // frame and passes in again. Each model's shapes draw at its place in the
  // model order (rebuildParts), so a new set of models plans again.
  setDmx(g: DmxGeometry): void {
    this.dmxGeometry = g;
    const slots = g.models.map((m) => m.model);
    if (slots.length !== this.dmxSlots.length || slots.some((s, i) => s !== this.dmxSlots[i])) {
      this.dmxSlots = slots;
      this.rebuildParts();
    }
    this.placeDmx();
    if (!this.lost && !this.gl.isContextLost() && this.dmxGpu) this.dmxGpu.upload(this.gl, g);
  }

  // Where the DMX shapes and meshes of the frame shown are (drawnBoxes).
  private placeDmx(): void {
    const g = this.dmxGeometry;
    this.dmxAt.clear();
    if (!g) return;
    this.dmxAt.addPoints(g.pos, 0, g.count);
    for (const m of g.models) for (const c of m.solid) if (c.kind === DMX_MESH && c.matrix) this.addDmxMesh(c.image, c.matrix);
  }

  private addDmxMesh(file: string, matrix: Mat4): void {
    const batch = this.dmxMeshes.get(file);
    if (!batch) return;
    let size = this.meshSizes.get(batch);
    if (!size) {
      this.meshSizes.set(batch, (size = new Extent()));
      size.addPoints(batch.positions);
    }
    this.dmxAt.addBox(size, matrix);
  }

  // Where the models that follow a moving part of another are drawn on the
  // frame now shown (show.fillDmx, src/core/show.ts ShowMotion): their
  // lights, their circle lights' discs, an Image's or Label's matrix and a
  // Custom model's background, and the flood lamps of moved lights (each
  // keeps aiming at the point it was aimed at). The rest of the batch is
  // untouched, and the depth sort and the model order keep the saved
  // places, as xLights sorts by them. Only what moved since the last call
  // (ShowMotion's versions) is written and uploaded: a frame that moves
  // nothing costs nothing. An entry that does not fit the batch is skipped.
  setMotion(m: ShowMotion): void {
    const b = this.pixels;
    if (!b) return;
    if (m.version === this.motionSeen) return;
    const since = this.motionSeen;
    this.motionSeen = m.version;
    const n = b.nodeIndex.length;
    const gl = this.gl;
    const live = !this.lost && !gl.isContextLost();
    if (m.lightRanges.length > 0) {
      this.livePositions ??= b.positions.slice();
      const at = this.livePositions;
      if (this.followerMask === null) {
        this.followerMask = new Uint8Array(n);
        for (let r = 0; r + 1 < m.lightRanges.length; r += 2) {
          const first = m.lightRanges[r];
          const count = m.lightRanges[r + 1];
          if (first + count <= n) this.followerMask.fill(1, first, first + count);
        }
      }
      const inst = this.instData.n === this.order.length && this.instanceOf.length === n ? (this.instData.data[0] as Float32Array) : null;
      // The instances written, to upload only their span.
      let lo = Infinity;
      let hi = -1;
      const moved: number[] = [];
      let from = 0;
      for (let r = 0; r + 1 < m.lightRanges.length; r += 2) {
        const first = m.lightRanges[r];
        const count = m.lightRanges[r + 1];
        if (first + count > n || from + count * 3 > m.lights.length) break;
        const range = from;
        from += count * 3;
        if (m.lightVersion[r / 2] <= since) continue;
        moved.push(first, count);
        at.set(m.lights.subarray(range, range + count * 3), first * 3);
        this.movedTo.addPoints(m.lights, range / 3, count);
        if (!inst) continue;
        for (let i = first; i < first + count; i++) {
          const k = this.instanceOf[i];
          if (k === NO_INSTANCE) continue;
          inst[k * 3] = at[i * 3];
          inst[k * 3 + 1] = at[i * 3 + 1];
          inst[k * 3 + 2] = at[i * 3 + 2];
          if (k < lo) lo = k;
          if (k > hi) hi = k;
        }
      }
      if (inst && live && this.instBufs.length === 6 && hi >= lo) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instBufs[0]);
        gl.bufferSubData(gl.ARRAY_BUFFER, lo * 12, inst, lo * 3, (hi - lo + 1) * 3);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
      }
      if (moved.length > 0) {
        if (this.clusters) {
          moveClusters(this.clusters, at, this.spacing, Uint32Array.from(moved));
          this.clustersDirty = true;
        }
        this.followFloods();
      }
    }
    if (m.discModels.length > 0 && b.modelDisc && b.modelDisc.length >= this.batchModels * 6) {
      this.liveDisc ??= b.modelDisc.slice();
      for (let k = 0; k < m.discModels.length; k++) {
        const model = m.discModels[k];
        if (model < this.batchModels && k * 6 + 6 <= m.disc.length) this.liveDisc.set(m.disc.subarray(k * 6, k * 6 + 6), model * 6);
      }
    }
    for (let k = 0; k < m.surfaceModels.length && k * 16 + 16 <= m.surfaceMatrices.length; k++) {
      const at = m.surfaceMatrices.slice(k * 16, k * 16 + 16);
      this.surfaceMotion.set(m.surfaceModels[k], at);
      // A picture or text is turned and moved, never stretched: from its own
      // origin nothing of it is farther than its box's farthest corner was.
      const it = this.surfaceItems.find((s) => s.model === m.surfaceModels[k]);
      if (!it) continue;
      const far = [0, 1, 2].map((q) => Math.max(it.matrix[12 + q] - it.boxMin[q], it.boxMax[q] - it.matrix[12 + q]));
      this.movedTo.add(at[12], at[13], at[14], Math.hypot(...far));
    }
    for (let k = 0; k < m.backgroundRanks.length && k * 18 + 18 <= m.backgroundPositions.length; k++) {
      const step = this.backgroundSteps[this.backgroundOfRank.get(m.backgroundRanks[k]) ?? -1];
      if (!step || step.positions.length !== 18) continue;
      step.positions.set(m.backgroundPositions.subarray(k * 18, k * 18 + 18));
      this.movedTo.addPoints(step.positions);
      if (live) this.backgroundGpu.movePositions(gl, step);
    }
  }

  // The DMX models' pictures, by file as the layout names it.
  setDmxImages(images: ReadonlyMap<string, MeshTexture>): void {
    this.dmxImages = images;
    if (!this.lost && !this.gl.isContextLost() && this.dmxGpu) this.dmxGpu.setImages(this.gl, images);
  }

  // The DMX models' meshes, by file as the layout names it: each file's
  // triangles and materials, drawn at the matrix and brightness each frame's
  // calls give (render/dmxgpu.ts). A new show's replace the last show's.
  // reach is the world box each model's meshes stay inside (Show.dmxMeshReach),
  // part of the scene the ground goes under.
  setDmxMeshes(meshes: ReadonlyMap<string, MeshBatch>, reach: readonly ({ min: Vec3; max: Vec3 } | undefined)[] = []): void {
    this.dmxMeshes = meshes;
    this.dmxReach = reach.filter((b) => b !== undefined);
    this.meshVersion++;
    if (!this.lost && !this.gl.isContextLost() && this.dmxGpu) this.dmxGpu.setMeshes(this.gl, meshes);
  }

  // More of the show's DMX meshes, which came after setDmxMeshes: its reach
  // already took them in, and a DMX mesh casts no shadow, so nothing but the
  // meshes themselves is drawn anew. The near plane keeps in front of them
  // from now on, also on a frame that was set before they came.
  addDmxMeshes(meshes: ReadonlyMap<string, MeshBatch>): void {
    this.dmxMeshes = new Map([...this.dmxMeshes, ...meshes]);
    this.placeDmx();
    if (!this.lost && !this.gl.isContextLost() && this.dmxGpu) this.dmxGpu.addMeshes(this.gl, this.dmxMeshes);
  }

  // The models, by their index in Show.models, whose meshes wait to be drawn
  // until all of them are here (render/dmxgpu.ts setHidden).
  setDmxHidden(models: ReadonlySet<number>): void {
    this.dmxHidden = models;
    this.dmxGpu?.setHidden(models);
  }

  // Warnings from the DMX meshes' uploads: a material texture too large for the GPU.
  get dmxMeshWarnings(): readonly string[] {
    return this.dmxGpu ? this.dmxGpu.meshWarnings : [];
  }

  // Whether a DMX picture of setDmxImages is on the GPU: false for one too
  // large for it, which the model then draws as xLights draws a servo
  // without that picture.
  // Decided by size against the GPU's limit, read when the context was made,
  // so it holds while a lost context is waiting to be restored.
  dmxImageReady(file: string): boolean {
    const img = this.dmxImages.get(file);
    return img !== undefined && fitsTexture(img, this.maxTextureSize);
  }

  // Warnings from the last upload of the DMX pictures: a picture too large for the GPU.
  get dmxImageWarnings(): readonly string[] {
    return this.dmxGpu ? this.dmxGpu.warnings : [];
  }

  private uploadMeshes(): void {
    const gl = this.gl;
    this.releaseMeshes();
    this.meshWarnings.length = 0;
    for (const mb of this.meshes) this.meshGpu.push(uploadMesh(gl, mb, this.meshWarnings));
    this.meshHasTransparent = this.meshGpu.some((m) => m.hasTransparent);
    this.viewObjects.set(gl, this.sceneSteps ?? { solid: [], transparent: [] });
    this.cinematicDrawn = this.viewObjects.cinematic.length > 0 ? this.meshGpu.concat(this.viewObjects.cinematic) : this.meshGpu;
  }

  // The Custom models' background images of the batch set last; [] for none.
  // Drawn by the xLights look only.
  setBackgrounds(list: BackgroundQuad[]): void {
    this.backgrounds = list.filter((b) => b.vertices.length >= 30);
    // Each as a picture step: positions and uvs from its six x, y, z, u, v.
    this.backgroundSteps = this.backgrounds.map((b) => {
      const positions = new Float32Array(18);
      const uvs = new Float32Array(12);
      for (let v = 0; v < 6; v++) {
        positions.set(b.vertices.subarray(v * 5, v * 5 + 3), v * 3);
        uvs.set(b.vertices.subarray(v * 5 + 3, v * 5 + 5), v * 2);
      }
      return { kind: 'texture', positions, uvs, brightness: b.brightness, alpha: b.alpha, image: b.image };
    });
    this.backgroundsAt.clear();
    for (const s of this.backgroundSteps) this.backgroundsAt.addPoints(s.positions);
    this.backgroundOfRank = new Map(this.backgrounds.map((b, i) => [b.rank, i]));
    // at their saved places: the next setMotion writes every follower again
    this.motionSeen = -1;
    this.rebuildSlots();
    if (!this.lost && !this.gl.isContextLost()) this.uploadBackgrounds();
  }

  // Warnings from the last upload of the backgrounds: a picture too large for the GPU.
  get backgroundWarnings(): readonly string[] {
    return this.backgroundGpu.warnings;
  }

  // The slots ModelPreview::Render orders (modelOrder): the batch's models,
  // then each inactive model's background, which CustomModel adds to the
  // solid program before Model::DisplayModelOnWindow returns for the model.
  // Without the batch's centres every slot draws in slot order.
  private rebuildSlots(): void {
    const b = this.pixels;
    const n = this.batchModels;
    let slots = n;
    const extra: number[] = [];
    this.backgroundSlot = this.backgrounds.map((bg, i) => {
      if (bg.model >= 0) return bg.model;
      extra.push(i);
      return slots++;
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
    this.slotPlace = new Uint32Array(slots);
    this.orderFor = 'none';
    this.orderVersion++;
    this.rebuildParts();
  }

  // What each slot draws in each program (src/core/draw-order.ts parts), in
  // the order the model adds it: a background (solid), an Image or Label
  // item (its program), its points, its circles, a DMX model's shapes. An
  // item whose model is out of range, or shares a model with one before it,
  // is left out.
  private rebuildParts(): void {
    const slots = this.modelOrder.length;
    const parts: [DrawPart[][], DrawPart[][]] = [[], []];
    for (let p = 0; p < 2; p++) for (let s = 0; s < slots; s++) parts[p].push([]);
    this.backgroundSlot.forEach((slot, i) => {
      if (slot < slots) parts[0][slot].push(drawPart(PART_BACKGROUND, i));
    });
    const itemOf = new Set<number>();
    this.surfaceItems.forEach((it, i) => {
      if (!Number.isInteger(it.model) || it.model < 0 || it.model >= this.batchModels || itemOf.has(it.model)) return;
      itemOf.add(it.model);
      parts[it.transparent ? 1 : 0][it.model].push(drawPart(PART_ITEM, i));
    });
    this.segments.forEach((seg, i) => {
      if (seg.model < slots) parts[seg.transparent ? 1 : 0][seg.model].push(drawPart(seg.circle ? PART_CIRCLES : PART_POINTS, i, seg.from, seg.to));
    });
    // A DMX model's shapes, in both programs: its nodes are not lights, so
    // nothing else of it is in either.
    for (const m of this.dmxSlots) {
      if (!Number.isInteger(m) || m < 0 || m >= this.batchModels) continue;
      for (let p = 0; p < 2; p++) parts[p][m].push(drawPart(PART_SHAPES, m));
    }
    this.slotParts = parts;
    for (let p = 0; p < 2; p++) {
      let total = 0;
      for (const mine of parts[p]) total += mine.length;
      const plan = this.plans[p];
      while (plan.length < total) plan.push(drawPart(PART_POINTS, 0));
    }
    this.planned = false;
  }

  // Plans both programs for modelOrder (planProgram); nothing when neither
  // the order nor the parts changed since the last plan.
  private plan(): void {
    if (this.planned) return;
    const slots = this.modelOrder.length;
    for (let p = 0; p < 2; p++) this.planCounts[p] = planProgram(this.modelOrder, slots, this.slotParts[p], this.plans[p]);
    this.planned = true;
  }

  private uploadBackgrounds(): void {
    this.backgroundGpu.set(this.gl, { solid: this.backgroundSteps, transparent: [] });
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
    // xLights' own projection, near plane at 1, orders the models (sortModels).
    const asXlights = proj;
    const cinematic = this.currentLook === 'cinematic' && this.cinematicError === null;
    // A 2D layout keeps xLights' depth order (DMX shapes on the 0.5 plane in
    // front of the lights at z = 0), so its depth range is fitted to resolve
    // it; a 3D one's gives xLights' own depth on a Mac, or from far away
    // resolves a wall and the panel on it.
    proj = this.flat ? flatDepthProjection(view, proj) : fittedDepthProjection(view, proj, this.drawnBoxes(), cinematic ? (this.groundPlane()?.y ?? null) : null);
    if (cinematic) {
      try {
        this.renderCinematic(view, proj, asXlights);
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

    const eye = this.oneDepth(view, proj);

    // ModelPreview::EndDrawing in 3D (src-ui-wx/layout/ModelPreview.cpp:1920):
    // solidViewObjectProgram, solidProgram, transparentViewObjectProgram,
    // transparentProgram. In 2D (:1932) each view-object program runs after
    // its model program instead; the lights and view objects there are at
    // z = 0, so with depth LESS_EQUAL the later draw covers the earlier, and
    // the DMX shapes on the 0.5 plane (z = 0.5 + 0.001 z) cover both.
    // 1. The view objects' solid steps in name order: each mesh's opaque
    //    submeshes (drawMeshSolids) or wireframe, grid lines, opaque
    //    pictures, a controller's enclosure, LED and label.
    const flat = this.flat;
    if (!flat) this.drawViewObjects('solid', eye.view, eye.proj);

    // 2. The solid program, 4. the transparent program: each model's part of
    //    it in the preview's model order (sortModels, plan), so its lights, a
    //    Custom model's background, an Image or Label and a DMX model's
    //    shapes go in together; depth LESS_EQUAL with writes (the frame's
    //    default state).
    // The order first, then the instance buffers laid out for it and depth
    // sorted, written at most once. The layout waits until the order has held
    // for RELAY_HOLD_MS: while the camera is turned, however slowly, the
    // models draw one by one in their order rather than have about 30 bytes a
    // light rewritten at every step, and a camera at rest gets the joined
    // draws at the first frame after the wait.
    const now = performance.now();
    if (this.sortModels(view, asXlights)) this.orderChangedAt = now;
    const held = now - this.orderChangedAt >= RELAY_HOLD_MS;
    const relaid = held && this.layoutVersion !== this.orderVersion && this.relayInstances();
    const sorted = this.pixelProg !== null && this.colourTex !== null && this.ranges.length > 0 ? this.depthSort(view) : [];
    // A few models sorted: their instances alone.
    if (relaid || sorted.length > 32) this.writeInstances();
    else for (const seg of sorted) this.writeInstances(seg);
    this.plan();
    this.drawFaithfulProgram(eye.view, eye.proj, w, h, false);
    if (flat) this.drawViewObjects('solid', eye.view, eye.proj);
    // 3. The view objects' transparent steps: each mesh's translucent
    //    submeshes (drawMeshTransparents), faded pictures, rulers.
    if (!flat) this.drawViewObjects('transparent', eye.view, eye.proj);
    this.drawFaithfulProgram(eye.view, eye.proj, w, h, true);
    if (flat) this.drawViewObjects('transparent', eye.view, eye.proj);
  }

  // The boxes that hold everything the frame draws but the endless ground
  // (fittedDepthProjection).
  private *drawnBoxes(): Generator<Box> {
    for (const e of [this.lightsAt, this.movedTo, this.objectsAt, this.backgroundsAt, this.dmxAt]) if (!e.empty) yield e;
    for (const b of this.meshBoxes) if (b) yield b;
    for (const s of this.surfaceItems) yield { min: s.boxMin, max: s.boxMax };
    // The flood lamps' beams in the haze end round the points they are aimed at.
    for (const f of this.floodLamps) {
      const r = f.throw * Math.tan((clampBeam(f.beamDegrees) * Math.PI) / 360);
      const end = f.position.map((v, k) => v + f.direction[k] * f.throw);
      yield { min: end.map((v) => v - r), max: end.map((v) => v + r) };
    }
  }

  // The matrices the programs draw this frame with. A 2D layout's models
  // share the plane z = 0, which xLights draws at one depth, its projection
  // being orthographic, so that with LESS_EQUAL the later draw covers the
  // earlier. Here some programs place a vertex by u_proj * (u_view * p) and
  // some by one matrix multiplied on the CPU, and the two round to depths a
  // step apart. So for a flat layout, whose camera looks straight on, the
  // view goes into the projection once, here: every program then works out
  // the plane's clip z from the same two numbers and gets the same one. A 3D
  // layout's matrices are passed on as they are.
  private oneDepth(view: Float64Array, proj: Float64Array): { view: Float64Array; proj: Float64Array } {
    const f = this.frameEye;
    f.view = this.flat ? IDENTITY : view;
    f.proj = this.flat ? mulInto(this.flatProj, proj, view) : proj;
    return f;
  }

  // The cinematic look's DMX shapes of one program, into its linear HDR
  // target, in the preview's model order as the xLights look draws them;
  // depth LESS_EQUAL with writes and the frame's blending, as the lights. In
  // 3D the beams write no depth, or the bulbs drawn next would be hidden
  // behind them; in 2D, where they share the lights' plane, they do.
  // A mesh goes through the night look's lit mesh program, which sets its
  // own blending and depth state; the shapes' state is set again after it.
  // beams: false for all but the beams, which cinematicSurfaces then draws.
  private drawDmxCinematic(view: Float64Array, proj: Float64Array, transparent: boolean, drawMesh: DmxMeshDraw, beams?: false): void {
    const gl = this.gl;
    const dmx = this.dmxGpu;
    if (!dmx || dmx.empty) return;
    const state = (): void => {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    };
    const mesh: DmxMeshDraw = (m, pass) => {
      drawMesh(m, pass);
      state();
    };
    state();
    dmx.begin(view, proj, true, !this.flat);
    for (const slot of this.modelOrder) {
      for (const part of this.slotParts[transparent ? 1 : 0][slot] ?? []) {
        if (part.kind === PART_SHAPES) dmx.drawModel(gl, part.index, transparent, mesh, beams);
      }
    }
  }

  // Orders the models as ModelPreview::Render does before it draws them:
  // back to front by their centres through this camera, or in 2D by minus
  // their z (src/core/draw-order.ts). The order is kept while what it was
  // worked out from holds: in 2D always, in 3D while the z row of
  // projection * view is unchanged. A new order is planned again (plan).
  // Returns whether the order changed.
  private sortModels(view: Float64Array, proj: Float64Array): boolean {
    const keys = this.modelKeys;
    const centres = this.slotCentre;
    if (keys.length < 2 || centres === null) return false;
    let pv: Float64Array | null = null;
    if (this.flat) {
      if (this.orderFor === 'flat') return false;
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
      if (this.orderFor === '3d' && z[0] === pv[2] && z[1] === pv[6] && z[2] === pv[10] && z[3] === pv[14]) return false;
      z[0] = pv[2];
      z[1] = pv[6];
      z[2] = pv[10];
      z[3] = pv[14];
      this.orderFor = '3d';
    }
    modelSortKeys(centres, pv, keys);
    if (!modelDrawOrder(keys, this.modelOrder, this.slotRank)) return false;
    this.planned = false;
    this.orderVersion++;
    return true;
  }

  // Lays the instance runs (segments) out in modelOrder (src/core/draw-order.ts
  // runLayout), so that one program's points runs that follow each other in
  // the plan lie together in the buffers and planProgram joins them into one
  // draw: a show of point lights draws each program in a few draws, not one
  // per model. Each run keeps its lights in their depth-sorted order, the
  // solid program's runs stay before the transparent one's (the cinematic
  // ranges), and the parts' from..to follow their runs. Returns whether any
  // run moved, when the caller writes the instance buffers again. The order
  // arrays swap with spares, so a new layout allocates none.
  private relayInstances(): boolean {
    this.layoutVersion = this.orderVersion;
    const segs = this.segments;
    const order = this.modelOrder;
    const place = this.slotPlace;
    if (segs.length < 2 || place.length !== order.length) return false;
    for (let i = 0; i < order.length; i++) place[order[i]] = i;
    const runs = this.runOrder;
    if (!runLayout(segs, place, runs)) return false;
    const base = this.baseOrder;
    const cur = this.order;
    const nextBase = this.spareBase;
    const nextOrder = this.spareOrder;
    let k = 0;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[runs[i]];
      const from = k;
      for (let j = s.from; j < s.to; j++, k++) {
        nextBase[k] = base[j];
        nextOrder[k] = cur[j];
      }
      s.from = from;
      s.to = k;
    }
    this.baseOrder = nextBase;
    this.order = nextOrder;
    this.spareBase = base;
    this.spareOrder = cur;
    for (const program of this.slotParts) {
      for (const mine of program) {
        for (const p of mine) {
          if (p.kind !== PART_POINTS && p.kind !== PART_CIRCLES) continue;
          const s = segs[p.index];
          p.from = s.from;
          p.to = s.to;
        }
      }
    }
    this.planned = false;
    return true;
  }

  private drawViewObjects(pass: 'solid' | 'transparent', view: Float64Array, proj: Float64Array): void {
    const gl = this.gl;
    const mesh = this.faithfulMesh;
    const steps = this.sceneSteps ? this.sceneSteps[pass] : null;
    if (!steps) {
      if (mesh && (pass === 'solid' ? this.meshGpu.length > 0 : this.meshHasTransparent)) {
        mesh.draw(gl, this.meshGpu, view, proj, pass, this.faithfulSampler);
      }
      return;
    }
    for (const s of steps) {
      if (s.kind !== 'mesh') {
        this.viewObjects.draw(gl, s, view, proj);
        continue;
      }
      const m = this.meshGpu[s.mesh];
      if (!mesh || !m || (pass === 'transparent' && (m.wireframe || !m.hasTransparent))) continue;
      this.oneMesh[0] = m;
      mesh.draw(gl, this.oneMesh, view, proj, pass, this.faithfulSampler);
    }
  }

  // One xLights program (ModelPreview's solidProgram or transparentProgram):
  // its draws in plan order. Points go through the point program, a run of
  // them that follows on in the instance buffers as one draw; each model's
  // circles through the circle program with the model's disc axes; a
  // background, an Image or a Label, or a DMX model's shapes through its own
  // pass, after which the lights' texture, VAO and program are bound again.
  private drawFaithfulProgram(view: Float64Array, proj: Float64Array, w: number, h: number, transparent: boolean): void {
    const gl = this.gl;
    const p = transparent ? 1 : 0;
    const count = this.planCounts[p];
    if (count === 0) return;
    const plan = this.plans[p];
    const b = this.pixels;
    const pixelProg = this.pixelProg;
    const circleProg = this.circleProg;
    const lights = b !== null && pixelProg !== null && circleProg !== null && this.colourTex !== null && this.stepVao !== null;
    if (lights) {
      const viewF = f32Into(this.scratchF1, view);
      const projF = f32Into(this.scratchF2, proj);
      gl.useProgram(circleProg);
      gl.uniformMatrix4fv(this.uCircle.u_view, false, viewF);
      gl.uniformMatrix4fv(this.uCircle.u_proj, false, projF);
      gl.uniform1i(this.uCircle.u_texWidth, this.texWidth);
      gl.uniform1i(this.uCircle.u_colors, 0);
      gl.useProgram(pixelProg);
      gl.uniformMatrix4fv(this.uPix.u_view, false, viewF);
      gl.uniformMatrix4fv(this.uPix.u_proj, false, projF);
      gl.uniform2f(this.uPix.u_viewport, w, h);
      gl.uniform1i(this.uPix.u_texWidth, this.texWidth);
      gl.uniform1i(this.uPix.u_colors, 0);
    }
    const disc = b && b.modelDisc && b.modelDisc.length >= this.batchModels * 6 ? (this.liveDisc ?? b.modelDisc) : null;
    // The program bound for the lights: null after another pass drew, which
    // leaves texture unit 0, the VAO and the program its own.
    let bound: WebGLProgram | null = null;
    let dmxBegun = false;
    for (let k = 0; k < count; k++) {
      const s = plan[k];
      if (s.kind === PART_BACKGROUND) {
        const step = this.backgroundSteps[s.index];
        if (step) this.backgroundGpu.draw(gl, step, view, proj);
        bound = null;
        continue;
      }
      if (s.kind === PART_ITEM) {
        this.drawFaithfulSurface(s.index, view, proj);
        bound = null;
        continue;
      }
      if (s.kind === PART_SHAPES) {
        // A DMX model's shapes (render/dmxgpu.ts): depth LESS_EQUAL with
        // writes and the frame's blending, which render() turns on and
        // nothing in this look turns off.
        const dmx = this.dmxGpu;
        if (!dmx) continue;
        if (!dmxBegun) {
          dmx.begin(view, proj, false);
          this.dmxMeshView.set(view);
          this.dmxMeshProj.set(proj);
          dmxBegun = true;
        }
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(true);
        dmx.drawModel(gl, s.index, transparent, this.faithfulDmxMesh);
        bound = null;
        continue;
      }
      if (!lights || s.to <= s.from) continue;
      const want = s.kind === PART_CIRCLES ? circleProg : pixelProg;
      if (bound === null) {
        gl.depthFunc(gl.LEQUAL);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.colourTex);
        gl.bindVertexArray(this.stepVao);
      }
      if (bound !== want) {
        gl.useProgram(want);
        bound = want;
      }
      this.pointInstancesAt(s.from);
      if (s.kind === PART_POINTS) {
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, s.to - s.from);
        continue;
      }
      const seg = this.segments[s.index];
      const m = seg.model;
      if (disc) {
        gl.uniform3f(this.uCircle.u_axisU, disc[m * 6], disc[m * 6 + 1], disc[m * 6 + 2]);
        gl.uniform3f(this.uCircle.u_axisV, disc[m * 6 + 3], disc[m * 6 + 4], disc[m * 6 + 5]);
      } else {
        gl.uniform3f(this.uCircle.u_axisU, 0.5, 0, 0);
        gl.uniform3f(this.uCircle.u_axisV, 0, 0.5, 0);
      }
      gl.drawArraysInstanced(gl.TRIANGLES, 0, seg.segments * 3, s.to - s.from);
    }
    gl.bindVertexArray(null);
  }

  // One Image or Label model, in the frame's state (ModelPreview::StartDrawing
  // enables blending for every draw; depth LESS_EQUAL with writes).
  private drawFaithfulSurface(i: number, view: Float64Array, proj: Float64Array): void {
    const gl = this.gl;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.surfacePass?.draw(gl, i, view, proj, this.colourBytes, false, this.surfaceMatrix(i));
  }

  // The matrix Image or Label item i is drawn through when its model follows
  // a moving part (setMotion); undefined for its own.
  private surfaceMatrix(i: number): Float64Array | undefined {
    const it = this.surfaceItems[i];
    return it === undefined ? undefined : this.surfaceMotion.get(it.model);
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

  // The scene extent: lights, meshes (a Moving Head Adv's too) and the Image
  // and Terrain pictures together. Grid and ruler lines are left out: the default grid spans
  // 2,000 units and would spread the ground, fog and shadows thin. So are the
  // controllers' enclosures, unless there is nothing else: one hung low or
  // far off would take the ground down from the house or its fog off centre.
  private sceneBox(): { min: [number, number, number]; max: [number, number, number] } | null {
    let box: { min: [number, number, number]; max: [number, number, number] } | null = this.lightBox
      ? { min: [...this.lightBox.min], max: [...this.lightBox.max] }
      : null;
    const add = (min: readonly number[], max: readonly number[]): void => {
      if (!box) box = { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
      else
        for (let k = 0; k < 3; k++) {
          box.min[k] = Math.min(box.min[k], min[k]);
          box.max[k] = Math.max(box.max[k], max[k]);
        }
    };
    const house = this.meshBoxes.slice(0, this.houseMeshes);
    for (const mb of [...house, ...this.pictureBoxes, ...this.dmxReach]) if (mb) add(mb.min, mb.max);
    for (const s of this.surfaceItems) add(s.boxMin, s.boxMax);
    if (!box) for (const mb of this.meshBoxes.slice(this.houseMeshes)) if (mb) add(mb.min, mb.max);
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

  // The ground under the scene (lights, meshes, pictures): its height, centre and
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

  // The Image and Label models in the cinematic look, in the preview's model
  // order as the xLights look draws them, with the view and projection of
  // the frame being drawn; with the 'rest' of them, the DMX beams of a 3D
  // layout in their models' turns (render/cinematic.ts surfaces).
  private readonly cinematicFrame = { view: new Float64Array(16), proj: new Float64Array(16) };
  private readonly cinematicSurfaces = (gl: WebGL2RenderingContext, pixels?: 'solid' | 'rest'): void => {
    const f = this.cinematicFrame;
    const which = pixels === undefined ? TEXTURED_ALL : pixels === 'solid' ? TEXTURED_SOLID : TEXTURED_REST;
    const beams = pixels === 'rest' && this.dmxGpu && !this.dmxGpu.empty ? this.dmxGpu : null;
    beams?.begin(f.view, f.proj, true, true);
    for (const slot of this.modelOrder) {
      for (let p = 0; p < 2; p++) {
        for (const part of this.slotParts[p][slot] ?? []) {
          if (part.kind === PART_ITEM) this.surfacePass?.draw(gl, part.index, f.view, f.proj, this.colourBytes, true, this.surfaceMatrix(part.index), which);
          else if (part.kind === PART_SHAPES && p === 1) beams?.drawModel(gl, part.index, true, null, true);
        }
      }
    }
  };

  // A DMX mesh in the xLights look: the view objects' xLights mesh program,
  // in the model's own program, which leaves the depth test LESS_EQUAL and
  // the frame's blending as they were. The camera is the pass's, set where
  // its first DMX model is drawn.
  private readonly dmxMeshView = new Float64Array(16);
  private readonly dmxMeshProj = new Float64Array(16);
  private readonly faithfulDmxMesh: DmxMeshDraw = (meshes, pass) => {
    if (this.faithfulMesh) this.faithfulMesh.draw(this.gl, meshes, this.dmxMeshView, this.dmxMeshProj, pass, this.faithfulSampler);
  };

  private readonly cinematicShapes = (transparent: boolean, drawMesh: DmxMeshDraw, beams?: false): void => {
    const f = this.cinematicFrame;
    this.drawDmxCinematic(f.view, f.proj, transparent, drawMesh, beams);
  };

  private renderCinematic(view: Float64Array, proj: Float64Array, asXlights: Float64Array): void {
    const gl = this.gl;
    // The pictures' and the DMX shapes' matrices; the bulbs need the eye's
    // own view, and stand in front of their plane by their radius.
    const eye = this.oneDepth(view, proj);
    this.cinematicFrame.view.set(eye.view);
    this.cinematicFrame.proj.set(eye.proj);
    this.sortModels(view, asXlights);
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
        drawn: this.cinematicDrawn,
        shading: this.shading,
        ground,
        sunShadow: this.sunShadowFor(ground),
        floods: this.floodsForScene(),
        surfaces: this.surfaceItems.length > 0 ? this.cinematicSurfaces : undefined,
        shapes: this.dmxSlots.length > 0 ? this.cinematicShapes : undefined,
        flat: this.flat,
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
      this.viewObjects.dispose(gl);
      if (this.cornerBuf) gl.deleteBuffer(this.cornerBuf);
      if (this.pixelProg) gl.deleteProgram(this.pixelProg);
      if (this.circleProg) gl.deleteProgram(this.circleProg);
      this.backgroundGpu.dispose(gl);
      if (this.faithfulMesh) this.faithfulMesh.dispose(gl);
      if (this.faithfulSampler) gl.deleteSampler(this.faithfulSampler);
      if (this.cinematic) this.cinematic.dispose(gl);
      if (this.surfacePass) this.surfacePass.dispose(gl);
      if (this.dmxGpu) this.dmxGpu.dispose(gl);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    this.surfacePass = null;
    this.surfaceItems = [];
    this.cornerBuf = null;
    this.stepVao = null;
    this.pixelProg = null;
    this.circleProg = null;
    this.backgrounds = [];
    this.backgroundSteps = [];
    this.slotParts = [[], []];
    this.planCounts = [0, 0];
    this.faithfulMesh = null;
    this.faithfulSampler = null;
    this.cinematic = null;
    this.dmxGpu = null;
    this.pixels = null;
    this.meshes = [];
    this.sceneSteps = null;
    this.dmxGeometry = null;
    this.dmxSlots = [];
  }
}
