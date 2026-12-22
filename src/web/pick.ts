// Which model is under a point of the canvas.
//
// Two passes, the first that finds something wins:
// 1. Lights. Lights are projected to drawing-buffer pixels in chunks of up to
//    1024 consecutive lights of one model, and only for chunks whose screen
//    rectangle (their light bounds projected, grown by the pick reach) contains
//    the point; a chunk's projection is kept until the camera or the viewport
//    changes. A light whose drawn shape covers the
//    point is a hit, and of those the nearest to the camera wins, because it is
//    the one drawn on top: a point light's square of PixelSize + 1 pixels
//    (taken as its inscribed circle), a circle-style light's disc in its
//    model's plane (an ellipse on screen, edge-on a line that covers
//    nothing). Failing that, the light whose centre is nearest the point
//    within 12 CSS px (a point light: or its drawn radius) wins; distances
//    within half a pixel count as a tie, and the nearer light breaks it.
// 2. Boxes. A ray through the point against each model's world bounding box
//    (its lights, with the fixed box of a DMX model, PickLights.modelBox),
//    padded so thin props are easy to hit; the nearest entry wins, as xLights'
//    3D selection does (LayoutPanel::FindNearestModel3D).
//
// xLights tests oriented model boxes in model space (ModelScreenLocation::HitTest3D
// with the model's ModelMatrix). The show keeps no model matrices, only world
// light positions, so the boxes here are world-axis-aligned boxes around the
// lights.
//
// Units: x, y and every radius are drawing-buffer pixels with y down from the
// top of the canvas, the units of canvas.width/height and of the projection the
// player draws with.
//
// pickPoint and spotAt go on past the props to the meshes (house, lawn,
// driveway) and, for spotAt, the ground plane (src/web/surface.ts).
// pickFront (double-click, drag pivots) lets a mesh in front of a prop's
// padded box win over the box.
//
// Cost: nothing runs per animation frame. A pick projects 8 box corners per
// chunk, then projects (first pick after a camera change) and scans only the
// lights of the chunks near the point, in preallocated typed arrays.
// test/pick.test.ts times a million lights in 1000 models, in one model, and
// scattered at random (the worst case: every chunk spans the screen, so every
// light is projected and scanned).

import type { Mat4 } from '../core/math.ts';
import { mat4Inverse, mat4Multiply } from '../core/math.ts';
import type { SurfaceHits, SurfaceKind } from './surface.ts';

// The lights the renderer draws (src/web/renderer.ts PixelBatch, src/core/show.ts ShowPixels).
export interface PickLights {
  positions: Float32Array; // xyz per light, world space
  sizePx: Float32Array; // per light, xLights PixelSize
  style: Uint8Array; // per light: 0 square, 1 smooth, 2 solid circle, 3 blended circle
  modelStart?: Uint32Array; // index of the first light of each model, ascending
  // Per model, the axes its circle-style lights' discs lie on, u then v (6
  // floats, src/core/draw-order.ts discAxes): a disc is the light's position
  // plus (cos u + sin v) * max(PixelSize, 1). Without them a disc lies in
  // the world's XY plane, u = (0.5, 0, 0) and v = (0, 0.5, 0), as the
  // renderer draws it then.
  modelDisc?: Float32Array;
  // Per model, a fixed world box the box pass adds to its lights' bounds
  // (src/core/show.ts ShowModel.box, a DMX model's), or undefined. A model
  // with one is found by the box pass even with no lights.
  modelBox?: readonly ({ min: ArrayLike<number>; max: ArrayLike<number> } | undefined)[];
}

export interface PickViewport {
  width: number; // drawing-buffer pixels (canvas.width)
  height: number; // drawing-buffer pixels (canvas.height)
  pixelRatio: number; // drawing-buffer pixels per CSS pixel
}

// The pick radius floor, in CSS pixels.
export const PICK_MIN_RADIUS_CSS = 12;
// Two lights whose centres are this close in distance from the point are a tie.
const TIE_PX = 0.5;

// port of src-core/models/ModelScreenLocation.cpp:31 BOUNDING_RECT_OFFSET
const BOUNDING_RECT_OFFSET = 8;
// Extra padding on every side of a model box, as a fraction of its largest extent.
const BOX_PAD_FRACTION = 0.03;
// The most lights culled and projected together.
const CHUNK_LIGHTS = 1024;

// The radius, in drawing-buffer pixels, of a light as src/web/renderer.ts draws
// it. Styles 0 and 1 are points of PixelSize + 1 pixels (calcPixelSize, then
// xlMetalGraphicsContext::setPointSize). Styles 2 and 3 are discs in their
// model's plane; this is the radius of one PixelSize world units across seen
// face on (the axes PickLights.modelDisc defaults to), which shrinks with
// depth (clipW) and grows with the projection's y scale (proj[5]). The picker
// tests a disc against its own axes.
export function drawnRadiusPx(sizePx: number, style: number, clipW: number, projYScale: number, heightPx: number): number {
  const size = sizePx > 1 ? sizePx : 1;
  if (style >= 2) return ((size / 2) * projYScale * heightPx) / (2 * clipW);
  return (size + 1) / 2;
}

// port of src-core/models/ModelScreenLocation.cpp:825 ModelScreenLocation::UpdateBoundingBox
// (the minimum bounding box: an extent under 4 grows by BOUNDING_RECT_OFFSET on
// each side), plus `fraction` of the largest extent on every side (picking
// uses BOX_PAD_FRACTION; framing a model uses 0). Writes into outMin/outMax
// (which may be min/max themselves).
export function padBox(
  min: ArrayLike<number>,
  max: ArrayLike<number>,
  outMin: { [k: number]: number },
  outMax: { [k: number]: number },
  fraction = BOX_PAD_FRACTION,
): void {
  const ex = max[0] - min[0];
  const ey = max[1] - min[1];
  const ez = max[2] - min[2];
  const pad = fraction * Math.max(ex, ey, ez);
  const e = [ex, ey, ez];
  for (let k = 0; k < 3; k++) {
    const extra = e[k] < 4 ? BOUNDING_RECT_OFFSET : 0;
    const lo = min[k] - extra - pad;
    const hi = max[k] + extra + pad;
    outMin[k] = lo;
    outMax[k] = hi;
  }
}

// port of src-core/utils/VectorMath.cpp:19 VectorMath::ScreenPosToWorldRay
// x, y in drawing-buffer pixels from the top left (xLights takes y from the
// bottom; LayoutPanel::GetMouseLocation flips it). Returns origin (on the near
// plane) and the unit direction in out[0..5].
export function screenRay(x: number, y: number, width: number, height: number, view: Mat4, proj: Mat4, out: Float64Array): void {
  const inv = mat4Inverse(mat4Multiply(proj, view));
  const nx = (x / width - 0.5) * 2;
  const ny = ((height - y) / height - 0.5) * 2;
  const s = unproject(inv, nx, ny, -1);
  const e = unproject(inv, nx, ny, 0);
  let dx = e[0] - s[0];
  let dy = e[1] - s[1];
  let dz = e[2] - s[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  dx /= len;
  dy /= len;
  dz /= len;
  out[0] = s[0];
  out[1] = s[1];
  out[2] = s[2];
  out[3] = dx;
  out[4] = dy;
  out[5] = dz;
}

function unproject(inv: Mat4, x: number, y: number, z: number): [number, number, number] {
  const w = inv[3] * x + inv[7] * y + inv[11] * z + inv[15];
  return [
    (inv[0] * x + inv[4] * y + inv[8] * z + inv[12]) / w,
    (inv[1] * x + inv[5] * y + inv[9] * z + inv[13]) / w,
    (inv[2] * x + inv[6] * y + inv[10] * z + inv[14]) / w,
  ];
}

// port of src-core/utils/VectorMath.cpp:52 VectorMath::TestRayOBBIntersection
// with an identity ModelMatrix (a world-aligned box). Returns the distance along
// the ray to the entry point (0 when the origin is inside), or -1 for a miss.
// xLights caps tMax at 100000; the cap is dropped here, as the projection's far
// plane is 200000.
export function rayBoxDistance(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  min: ArrayLike<number>,
  max: ArrayLike<number>,
  at = 0,
): number {
  let tMin = 0;
  let tMax = Infinity;
  for (let k = 0; k < 3; k++) {
    const e = -(k === 0 ? ox : k === 1 ? oy : oz);
    const f = k === 0 ? dx : k === 1 ? dy : dz;
    const lo = min[at + k];
    const hi = max[at + k];
    if (Math.abs(f) > 0.001) {
      let t1 = (e + lo) / f;
      let t2 = (e + hi) / f;
      if (t1 > t2) {
        const w = t1;
        t1 = t2;
        t2 = w;
      }
      if (t2 < tMax) tMax = t2;
      if (t1 > tMin) tMin = t1;
      if (tMax < tMin) return -1;
    } else if (e + lo > 0 || e + hi < 0) {
      return -1;
    }
  }
  return tMin;
}

// How the last pick found its model.
export type PickVia = 'none' | 'cover' | 'near' | 'box';

export class Picker {
  readonly lightCount: number;
  readonly modelCount: number;
  // Per light, the index of its model (into modelStart / Show.models).
  readonly modelOfLight: Uint32Array;
  // Per model, the padded world box for the ray pass (xyz min, xyz max);
  // models with no lights and no fixed box (PickLights.modelBox) have min > max.
  readonly boxMin: Float64Array;
  readonly boxMax: Float64Array;

  // Details of the last pick() for callers that want them; no object is made.
  lastLight = -1;
  lastVia: PickVia = 'none';
  lastDistancePx = 0;
  lastDepth = 0;
  // Lights projected since construction (to check the projection is lazy).
  projectedLights = 0;

  // The batch's positions until moveModel first moves a model, then a copy.
  private positions: Float32Array;
  private ownPositions = false;
  // Per model, its first light, the light after its last, and its first
  // chunk (modelCount + 1 entries, the last the chunk count).
  private readonly modelBegin: Int32Array;
  private readonly modelEnd: Int32Array;
  private readonly modelChunk: Int32Array;
  private readonly sizePx: Float32Array;
  // Lights are culled and projected in chunks: runs of at most CHUNK_LIGHTS
  // consecutive lights of one model (consecutive lights are neighbours on the
  // string, so a chunk's bounds are tight even inside a very large model).
  // Per chunk: first light (chunkCount + 1 entries), the lights' own bounds,
  // and the largest point radius (px) and disc radius (world) among its lights.
  readonly chunkCount: number;
  // Int32, not Uint32: V8 keeps int32 loop indices in registers, while a
  // uint32 start pushes the projection loop onto float64 indices (about 2x slower).
  private readonly start: Int32Array;
  private readonly end: Int32Array;
  private readonly lightMin: Float64Array;
  private readonly lightMax: Float64Array;
  private readonly maxPointR: Float32Array;
  private readonly maxDiscR: Float32Array;
  // Per light, its reach split so the projection has no branch: a point's
  // radius in pixels (0 for discs) and the world radius of a circle around a
  // disc, max(PixelSize, 1) times its longer axis (0 for points).
  private readonly pointR: Float32Array;
  private readonly discR: Float32Array;
  // Per model, its discs' axes u then v (PickLights.modelDisc).
  private readonly discAxes: Float32Array;
  // Projected lights: x, y (drawing-buffer px), clip w (depth), drawn radius (px).
  private readonly sx: Float32Array;
  private readonly sy: Float32Array;
  private readonly sw: Float32Array;
  private readonly sr: Float32Array;
  // Per chunk, the camera version its lights were projected for (0 = never).
  private readonly stamp: Uint32Array;
  private version = 0;
  private readonly pv = new Float64Array(16);
  private discScale = 0;
  private halfW = 0;
  private halfH = 0;
  private readonly cacheView = new Float64Array(16);
  private readonly cacheProj = new Float64Array(16);
  private cacheW = -1;
  private cacheH = -1;
  private readonly ray = new Float64Array(6);
  // The ray of the last surface test (pick's own is left as the box pass set it).
  private readonly surfaceRay = new Float64Array(6);
  // The meshes and the ground, or null for none.
  readonly surfaces: SurfaceHits | null;

  // boxes: per model, a world box for a model drawn with no lights (an Image
  // or Label's square), hit by the ray pass as a light model's box is.
  constructor(lights: PickLights, surfaces: SurfaceHits | null = null, boxes: readonly ({ min: readonly number[]; max: readonly number[] } | undefined)[] = []) {
    this.surfaces = surfaces;
    const n = Math.floor(lights.positions.length / 3);
    this.lightCount = n;
    this.positions = lights.positions;
    this.sizePx = lights.sizePx;
    const starts = lights.modelStart && lights.modelStart.length ? lights.modelStart : Uint32Array.of(0);
    const models = starts.length;
    this.modelCount = models;
    const modelBegin = (m: number): number => Math.min(starts[m], n);
    const modelEnd = (m: number): number => Math.max(modelBegin(m), m + 1 < models ? Math.min(starts[m + 1], n) : n);
    this.modelBegin = Int32Array.from({ length: models }, (_, m) => modelBegin(m));
    this.modelEnd = Int32Array.from({ length: models }, (_, m) => modelEnd(m));
    this.modelChunk = new Int32Array(models + 1);

    this.modelOfLight = new Uint32Array(n);
    for (let m = 0; m < models; m++) this.modelOfLight.fill(m, modelBegin(m), modelEnd(m));
    this.discAxes = new Float32Array(models * 6);
    const given = lights.modelDisc && lights.modelDisc.length >= models * 6 ? lights.modelDisc : null;
    const axisLen = new Float32Array(models); // the longer of u and v
    for (let m = 0; m < models; m++) {
      if (given) this.discAxes.set(given.subarray(m * 6, m * 6 + 6), m * 6);
      else this.discAxes.set([0.5, 0, 0, 0, 0.5, 0], m * 6);
      axisLen[m] = longerAxis(this.discAxes, m * 6);
    }
    this.pointR = new Float32Array(n);
    this.discR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const s = lights.sizePx[i] > 1 ? lights.sizePx[i] : 1;
      // Styles 2 and 3 are discs (circleTriangles), the rest points
      // (drawnRadiusPx), a DMX model's node (LIGHT_SHAPE) among them.
      if (lights.style[i] === 2 || lights.style[i] === 3) this.discR[i] = s * axisLen[this.modelOfLight[i]];
      else this.pointR[i] = (s + 1) / 2;
    }

    // Chunks.
    let chunks = 0;
    for (let m = 0; m < models; m++) chunks += Math.ceil((modelEnd(m) - modelBegin(m)) / CHUNK_LIGHTS);
    this.chunkCount = chunks;
    this.start = new Int32Array(chunks + 1);
    const chunkEnd = new Int32Array(chunks);
    for (let m = 0, c = 0; m < models; m++) {
      this.modelChunk[m] = c;
      for (let b = modelBegin(m), e = modelEnd(m); b < e; b += CHUNK_LIGHTS, c++) {
        this.start[c] = b;
        chunkEnd[c] = Math.min(e, b + CHUNK_LIGHTS);
      }
    }
    this.modelChunk[models] = chunks;
    this.start[chunks] = n;
    this.end = chunkEnd;
    this.lightMin = new Float64Array(chunks * 3);
    this.lightMax = new Float64Array(chunks * 3);
    this.maxPointR = new Float32Array(chunks);
    this.maxDiscR = new Float32Array(chunks);
    const p = lights.positions;
    const b6 = new Float64Array(6);
    for (let c = 0; c < chunks; c++) {
      bounds(p, this.start[c], chunkEnd[c], b6);
      this.lightMin.set(b6.subarray(0, 3), c * 3);
      this.lightMax.set(b6.subarray(3, 6), c * 3);
      let pr = 0;
      let dr = 0;
      for (let i = this.start[c]; i < chunkEnd[c]; i++) {
        if (this.pointR[i] > pr) pr = this.pointR[i];
        if (this.discR[i] > dr) dr = this.discR[i];
      }
      this.maxPointR[c] = pr;
      this.maxDiscR[c] = dr;
    }

    // Per model: the padded box of the ray pass.
    this.boxMin = new Float64Array(models * 3).fill(Infinity);
    this.boxMax = new Float64Array(models * 3).fill(-Infinity);
    for (let m = 0; m < models; m++) {
      // A DMX model's fixed box joins its lights' bounds; a model with no
      // lights and no fixed box (an Image or Label) takes its surface box.
      this.setModelBox(m, lights.modelBox?.[m] ?? (modelEnd(m) <= modelBegin(m) ? boxes[m] : undefined), b6);
    }
    this.sx = new Float32Array(n);
    this.sy = new Float32Array(n);
    this.sw = new Float32Array(n);
    this.sr = new Float32Array(n);
    this.stamp = new Uint32Array(chunks);
  }

  // Model m's padded box of the ray pass: its lights' bounds joined with
  // fixed; none for a model with neither.
  private setModelBox(m: number, fixed: { min: ArrayLike<number>; max: ArrayLike<number> } | undefined, b6: Float64Array): void {
    const begin = this.modelBegin[m];
    const end = this.modelEnd[m];
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    if (end <= begin && fixed === undefined) {
      for (let k = 0; k < 3; k++) {
        this.boxMin[m * 3 + k] = Infinity;
        this.boxMax[m * 3 + k] = -Infinity;
      }
      return;
    }
    if (end > begin) bounds(this.positions, begin, end, b6);
    for (let k = 0; k < 3; k++) {
      lo[k] = end > begin ? b6[k] : Infinity;
      hi[k] = end > begin ? b6[3 + k] : -Infinity;
      if (fixed !== undefined) {
        lo[k] = Math.min(lo[k], fixed.min[k]);
        hi[k] = Math.max(hi[k], fixed.max[k]);
      }
    }
    padBox(lo, hi, lo, hi);
    for (let k = 0; k < 3; k++) {
      this.boxMin[m * 3 + k] = lo[k];
      this.boxMax[m * 3 + k] = hi[k];
    }
  }

  // Moves model m to where it is drawn now: its lights to xyz (x, y, z per
  // light, in its light order; null keeps them), its fixed box to fixed
  // (the box it was built with, moved; undefined for none) and its circle
  // lights' discs onto the axes disc (u then v, as PickLights.modelDisc; null
  // keeps them). For a model that follows a moving part (src/core/show.ts
  // ShowMotion). Its chunks are projected again on the next pick; nothing
  // else changes.
  moveModel(
    m: number,
    xyz: ArrayLike<number> | null,
    fixed: { min: ArrayLike<number>; max: ArrayLike<number> } | undefined,
    disc: ArrayLike<number> | null = null,
  ): void {
    if (!(m >= 0 && m < this.modelCount)) return;
    const begin = this.modelBegin[m];
    const end = this.modelEnd[m];
    const b6 = new Float64Array(6);
    if (disc !== null && disc.length >= 6) {
      for (let k = 0; k < 6; k++) this.discAxes[m * 6 + k] = disc[k];
      const len = longerAxis(this.discAxes, m * 6);
      for (let c = this.modelChunk[m]; c < this.modelChunk[m + 1]; c++) {
        let most = 0;
        for (let i = this.start[c]; i < this.end[c]; i++) {
          if (this.pointR[i] > 0) continue; // a point, which has no disc
          this.discR[i] = (this.sizePx[i] > 1 ? this.sizePx[i] : 1) * len;
          if (this.discR[i] > most) most = this.discR[i];
        }
        this.maxDiscR[c] = most;
        this.stamp[c] = 0;
      }
    }
    if (xyz !== null && end > begin && xyz.length >= (end - begin) * 3) {
      if (!this.ownPositions) {
        this.positions = this.positions.slice();
        this.ownPositions = true;
      }
      for (let i = begin * 3, j = 0; i < end * 3; i++, j++) this.positions[i] = xyz[j];
      for (let c = this.modelChunk[m]; c < this.modelChunk[m + 1]; c++) {
        bounds(this.positions, this.start[c], this.end[c], b6);
        this.lightMin.set(b6.subarray(0, 3), c * 3);
        this.lightMax.set(b6.subarray(3, 6), c * 3);
        this.stamp[c] = 0; // never a camera's version: projected again
      }
    }
    this.setModelBox(m, fixed, b6);
  }

  // Drops every model's projection (the matrices are also compared on every
  // pick, so this is only needed if a caller mutates them in place).
  invalidate(): void {
    this.cacheW = -1;
  }

  // Makes (view, proj, viewport size) the camera the projections are for.
  // Returns true when it differs from the last one, which drops every model's
  // projection; nothing is projected here.
  useCamera(view: Mat4, proj: Mat4, width: number, height: number): boolean {
    if (width === this.cacheW && height === this.cacheH && same(view, this.cacheView) && same(proj, this.cacheProj)) return false;
    this.cacheView.set(view);
    this.cacheProj.set(proj);
    this.cacheW = width;
    this.cacheH = height;
    this.pv.set(mat4Multiply(proj, view));
    this.halfW = width / 2;
    this.halfH = height / 2;
    this.discScale = proj[5] * this.halfH;
    if (this.version === 0xffffffff) {
      this.stamp.fill(0);
      this.version = 0;
    }
    this.version++;
    return true;
  }

  // Projects every light for the current camera (useCamera first).
  projectAll(): void {
    for (let c = 0; c < this.chunkCount; c++) if (this.stamp[c] !== this.version) this.projectChunk(c);
  }

  private projectChunk(chunk: number): void {
    const m = this.pv;
    const m0 = m[0], m4 = m[4], m8 = m[8], m12 = m[12];
    const m1 = m[1], m5 = m[5], m9 = m[9], m13 = m[13];
    const m3 = m[3], m7 = m[7], m11 = m[11], m15 = m[15];
    const halfW = this.halfW;
    const halfH = this.halfH;
    const ds = this.discScale;
    const p = this.positions;
    const pr = this.pointR;
    const dr = this.discR;
    const sx = this.sx;
    const sy = this.sy;
    const sw = this.sw;
    const sr = this.sr;
    const begin = this.start[chunk];
    const end = this.end[chunk];
    for (let i = begin, j = i * 3; i < end; i++, j += 3) {
      const x = p[j];
      const y = p[j + 1];
      const z = p[j + 2];
      const w = m3 * x + m7 * y + m11 * z + m15;
      // w <= 0 (behind the camera) leaves junk in x, y, r; the scan skips it by w.
      const inv = 1 / w;
      sx[i] = ((m0 * x + m4 * y + m8 * z + m12) * inv + 1) * halfW;
      sy[i] = (1 - (m1 * x + m5 * y + m9 * z + m13) * inv) * halfH;
      sw[i] = w;
      sr[i] = pr[i] + dr[i] * ds * inv;
    }
    this.projectedLights += end - begin;
    this.stamp[chunk] = this.version;
  }

  // Does circle-style light i (projected) cover (x, y)? Its disc's rim is
  // its position plus (cos u + sin v) * size; on screen, u and v become the
  // pixel offsets of the position plus size u and plus size v, and the point
  // is covered when it is a * U + b * V from the centre with a^2 + b^2 <= 1.
  // A disc seen edge-on (U and V parallel) covers nothing, as it draws none.
  private discCovers(i: number, x: number, y: number): boolean {
    const m = this.pv;
    const a = this.modelOfLight[i] * 6;
    const ax = this.discAxes;
    const s = this.sizePx[i] > 1 ? this.sizePx[i] : 1;
    const j = i * 3;
    const px = this.positions[j];
    const py = this.positions[j + 1];
    const pz = this.positions[j + 2];
    const cx = this.sx[i];
    const cy = this.sy[i];
    let ux = 0;
    let uy = 0;
    let vx = 0;
    let vy = 0;
    for (let k = 0; k < 2; k++) {
      const qx = px + s * ax[a + k * 3];
      const qy = py + s * ax[a + k * 3 + 1];
      const qz = pz + s * ax[a + k * 3 + 2];
      const w = m[3] * qx + m[7] * qy + m[11] * qz + m[15];
      if (!(w > 0)) return false;
      const ox = ((m[0] * qx + m[4] * qy + m[8] * qz + m[12]) / w + 1) * this.halfW - cx;
      const oy = (1 - (m[1] * qx + m[5] * qy + m[9] * qz + m[13]) / w) * this.halfH - cy;
      if (k === 0) {
        ux = ox;
        uy = oy;
      } else {
        vx = ox;
        vy = oy;
      }
    }
    const det = ux * vy - vx * uy;
    if (!(Math.abs(det) > 1e-9)) return false;
    const dx = x - cx;
    const dy = y - cy;
    const pa = (dx * vy - vx * dy) / det;
    const pb = (ux * dy - dx * uy) / det;
    return pa * pa + pb * pb <= 1;
  }

  // Can any light of the chunk be within reach of (x, y)? Projects the 8
  // corners of its light bounds: the lights project inside their rectangle, and
  // their depth is at least the corners' smallest. Returns the largest reach of
  // any of its lights (px), or -1 when none can reach. A box reaching behind
  // the camera is always a candidate, with no bound on the reach.
  private chunkReach(chunk: number, x: number, y: number, minR: number): number {
    const m = this.pv;
    const at = chunk * 3;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    let minW = Infinity;
    for (let c = 0; c < 8; c++) {
      const px = c & 1 ? this.lightMax[at] : this.lightMin[at];
      const py = c & 2 ? this.lightMax[at + 1] : this.lightMin[at + 1];
      const pz = c & 4 ? this.lightMax[at + 2] : this.lightMin[at + 2];
      const w = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (!(w > 1e-6)) return Infinity;
      const sxc = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / w + 1) * this.halfW;
      const syc = (1 - (m[1] * px + m[5] * py + m[9] * pz + m[13]) / w) * this.halfH;
      if (sxc < x0) x0 = sxc;
      if (sxc > x1) x1 = sxc;
      if (syc < y0) y0 = syc;
      if (syc > y1) y1 = syc;
      if (w < minW) minW = w;
    }
    let reach = minR;
    if (this.maxPointR[chunk] > reach) reach = this.maxPointR[chunk];
    const disc = (this.maxDiscR[chunk] * this.discScale) / minW;
    if (disc > reach) reach = disc;
    return x >= x0 - reach && x <= x1 + reach && y >= y0 - reach && y <= y1 + reach ? reach : -1;
  }

  // The index of the model under (x, y), or -1. x, y in drawing-buffer pixels
  // from the canvas's top left.
  pick(x: number, y: number, view: Mat4, proj: Mat4, vp: PickViewport): number {
    this.useCamera(view, proj, vp.width, vp.height);
    const minR = PICK_MIN_RADIUS_CSS * (vp.pixelRatio > 0 ? vp.pixelRatio : 1);
    const sx = this.sx;
    const sy = this.sy;
    const sw = this.sw;
    const sr = this.sr;
    const dr = this.discR;
    // Lights whose drawn shape covers the point: the front-most is drawn on top.
    let cover = -1;
    let coverDepth = Infinity;
    let coverDist = 0;
    // Otherwise the nearest centre within reach.
    let near = -1;
    let nearDist = Infinity;
    let nearDepth = Infinity;
    for (let chunk = 0; chunk < this.chunkCount; chunk++) {
      const most = this.chunkReach(chunk, x, y, minR);
      if (most < 0) continue;
      if (this.stamp[chunk] !== this.version) this.projectChunk(chunk);
      const begin = this.start[chunk];
      const end = this.end[chunk];
      for (let i = begin; i < end; i++) {
        // Cheap rejects against the chunk's largest reach first (also passes NaN on).
        const dx = sx[i] - x;
        if (dx > most || dx < -most) continue;
        const dy = sy[i] - y;
        if (dy > most || dy < -most) continue;
        const r = sr[i];
        const disc = dr[i] > 0;
        // A disc's r bounds it; only its centre is in reach beyond what it covers.
        const reach = r > minR && !disc ? r : minR;
        const depth = sw[i];
        if (!(depth > 0)) continue; // behind the camera
        const d2 = dx * dx + dy * dy;
        if (!(d2 <= reach * reach) && !(disc && d2 <= r * r)) continue;
        if (d2 <= r * r && (!disc || this.discCovers(i, x, y))) {
          if (depth < coverDepth) {
            cover = i;
            coverDepth = depth;
            coverDist = Math.sqrt(d2);
          }
          continue;
        }
        if (!(d2 <= reach * reach)) continue;
        const d = Math.sqrt(d2);
        if (d < nearDist - TIE_PX || (d <= nearDist + TIE_PX && depth < nearDepth)) {
          near = i;
          nearDist = d;
          nearDepth = depth;
        }
      }
    }
    if (cover >= 0) return this.found(cover, 'cover', coverDist, coverDepth);
    if (near >= 0) return this.found(near, 'near', nearDist, nearDepth);
    return this.pickBox(x, y, view, proj, vp);
  }

  // pick(), with the padded-box fallback kept to boxes in sight: a box the ray
  // starts inside (the eye is in a large prop's box, as a glide can leave it)
  // is passed over, and a box entered behind a mesh (a prop behind the house
  // wall) yields to the mesh. Light hits are pick()'s. What a double-click
  // selects and a drag pivots on.
  pickFront(x: number, y: number, view: Mat4, proj: Mat4, vp: PickViewport): number {
    const m = this.pick(x, y, view, proj, vp);
    if (this.lastVia !== 'box') return m;
    return this.pickBox(x, y, view, proj, vp, true);
  }

  // The world position of what pickFront() picks at (x, y): the light's own
  // position, or for the padded-box fallback the point of the ray where it
  // enters the box. The same search as a double-click's, so a click on a prop
  // and a pivot on that prop agree. Where it finds nothing, the nearest mesh
  // point under (x, y); the ground plane is left out, so a press on the open
  // yard or the sky still falls back to the orbit centre. Null for none.
  pickPoint(x: number, y: number, view: Mat4, proj: Mat4, vp: PickViewport): [number, number, number] | null {
    if (this.pickFront(x, y, view, proj, vp) >= 0) {
      if (this.lastVia !== 'box') {
        const i = this.lastLight * 3;
        return [this.positions[i], this.positions[i + 1], this.positions[i + 2]];
      }
      const r = this.ray;
      const t = this.lastDepth;
      return [r[0] + r[3] * t, r[1] + r[4] * t, r[2] + r[5] * t];
    }
    const hit = this.surfaceAt(x, y, view, proj, vp, false);
    return hit ? hit.point : null;
  }

  // The point of a mesh or the ground plane under (x, y), nearest first, and
  // which it is; props are not tested (pick() first). Null for the sky: no
  // mesh, and the ground is behind the camera, above the horizon or beyond its
  // reach. What a double-click glides to.
  spotAt(x: number, y: number, view: Mat4, proj: Mat4, vp: PickViewport): { point: [number, number, number]; kind: SurfaceKind } | null {
    return this.surfaceAt(x, y, view, proj, vp, true);
  }

  private surfaceAt(
    x: number,
    y: number,
    view: Mat4,
    proj: Mat4,
    vp: PickViewport,
    withGround: boolean,
  ): { point: [number, number, number]; kind: SurfaceKind } | null {
    const s = this.surfaces;
    if (!s) return null;
    const r = this.surfaceRay;
    screenRay(x, y, vp.width, vp.height, view, proj, r);
    const hit = s.ray(r[0], r[1], r[2], r[3], r[4], r[5], withGround);
    if (!hit) return null;
    return { point: [r[0] + r[3] * hit.t, r[1] + r[4] * hit.t, r[2] + r[5] * hit.t], kind: hit.kind };
  }

  private found(light: number, via: PickVia, dist: number, depth: number): number {
    this.lastLight = light;
    this.lastVia = via;
    this.lastDistancePx = dist;
    this.lastDepth = depth;
    return this.modelOfLight[light];
  }

  // port of src-ui-wx/layout/LayoutPanel.cpp:5283 LayoutPanel::FindNearestModel3D
  // (nearest HitTest3D entry wins). Equal entries (the ray starts inside both
  // boxes) go to the smaller box. With `front` (pickFront), boxes the ray
  // starts inside are skipped and a mesh nearer than the winner's entry wins.
  private pickBox(x: number, y: number, view: Mat4, proj: Mat4, vp: PickViewport, front = false): number {
    const r = this.ray;
    screenRay(x, y, vp.width, vp.height, view, proj, r);
    let best = -1;
    let bestT = Infinity;
    let bestVol = Infinity;
    for (let m = 0; m < this.modelCount; m++) {
      const at = m * 3;
      if (!(this.boxMin[at] <= this.boxMax[at])) continue; // a model with no lights and no fixed box
      const t = rayBoxDistance(r[0], r[1], r[2], r[3], r[4], r[5], this.boxMin, this.boxMax, at);
      if (t < 0 || (front && !(t > 0))) continue;
      const vol = (this.boxMax[at] - this.boxMin[at]) * (this.boxMax[at + 1] - this.boxMin[at + 1]) * (this.boxMax[at + 2] - this.boxMin[at + 2]);
      if (t < bestT - 1e-6 || (Math.abs(t - bestT) <= 1e-6 && vol < bestVol)) {
        best = m;
        bestT = t;
        bestVol = vol;
      }
    }
    // The ray is unit length (screenRay), so the box and mesh distances compare.
    if (front && best >= 0 && this.surfaces && this.surfaces.meshRay(r[0], r[1], r[2], r[3], r[4], r[5], bestT) > 0) best = -1;
    this.lastLight = -1;
    this.lastVia = best >= 0 ? 'box' : 'none';
    this.lastDistancePx = 0;
    this.lastDepth = best >= 0 ? bestT : 0;
    return best;
  }
}

// The length of the longer of a disc's axes, u then v in a from at.
function longerAxis(a: Float32Array, at: number): number {
  return Math.max(Math.hypot(a[at], a[at + 1], a[at + 2]), Math.hypot(a[at + 3], a[at + 4], a[at + 5]));
}

// The bounds of lights [begin, end) into out (xyz min, xyz max).
function bounds(p: Float32Array, begin: number, end: number, out: Float64Array): void {
  let x0 = Infinity;
  let y0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let z1 = -Infinity;
  for (let i = begin; i < end; i++) {
    const x = p[i * 3];
    const y = p[i * 3 + 1];
    const z = p[i * 3 + 2];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  out[0] = x0;
  out[1] = y0;
  out[2] = z0;
  out[3] = x1;
  out[4] = y1;
  out[5] = z1;
}

function same(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
  return true;
}
