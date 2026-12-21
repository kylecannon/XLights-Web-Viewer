// Flying the xLights camera (src/web/camera.ts) to frame a model, and back.
//
// The camera is xLights' PreviewCamera: angles, distance, zoom, pos and pan,
// drawn as view = T(1, 1, distance*zoom) * Rx * Ry * Rz * T(pos + pan). The
// world point at the centre of the screen (the look point) is the one that
// lands on eye (0, 0, distance*zoom); because of xLights' (1, 1) translate that
// is R^T (-1, -1, 0) - (pos + pan), not -(pos + pan).
//
// Framing keeps the viewing direction (angleX/angleY) unless the box would be
// seen edge-on, puts the box centre on the look point, keeps `distance` and
// sets `zoom` so the box's larger projected side is FRAME_FILL of the shorter
// viewport side.
//
// A glide (a double-click on the house, a mesh or the ground, moving toward
// the spot clicked as a street-level map viewer does) keeps the angles and ends with the spot at the
// centre of the screen at half the eye's distance to it, never nearer than a
// minimum (glideDistance). When the camera that centres the spot would not see
// it (a wall or the ground in between, or the eye under the ground), the eye
// moves along its line of sight to the spot instead, which keeps the spot
// where it is on screen. Until another flight, set(), a pan or a zoom, a drag
// that presses on nothing turns around the spot (OrbitController.setOrbitFocus).
//
// The maths is pure and node-tested (test/flyto.test.ts). CameraFlight drives it
// from the animation-frame time the caller passes in; it has no timers of its own.
// No xLights behaviour is matched here: xLights has no fly-to.

import type { LayoutCamera } from '../core/layout.ts';
import { radians } from '../core/math.ts';
import { pointOnFlat, projectionMatrix, viewMatrix } from './camera.ts';
import { padBox } from './pick.ts';

const f32 = Math.fround;

export interface FlyViewport {
  width: number; // drawing-buffer pixels (canvas.width): the projection's aspect
  height: number;
}

// The box's larger projected side, as a fraction of the shorter viewport side.
export const FRAME_FILL = 0.6;
// The longest flight, in seconds; short hops take less (flightSeconds).
export const FLY_SECONDS = 0.8;
const MIN_FLY_FRACTION = 0.35;
// A view within this angle of a flat box's plane, or of a thin box's long axis,
// sees it edge-on.
const EDGE_ON_DEGREES = 20;
// An extent under this fraction of the next larger one is thin.
const THIN_RATIO = 0.15;

type V3 = [number, number, number];

function wrap360(a: number): number {
  const r = a % 360;
  return r < 0 ? r + 360 : r;
}

// -180..180: the signed form of a 0..360 angle.
function signedAngle(a: number): number {
  const w = wrap360(a);
  return w > 180 ? w - 360 : w;
}

// The shortest turn from a to b, in degrees, -180..180.
export function shortestTurn(a: number, b: number): number {
  return signedAngle(b - a);
}

// The camera's rotation R (row-major, r[row * 3 + col]), the upper 3x3 of
// viewMatrix for the same angles, so the f32 rounding matches what is drawn.
export function cameraRotation(angleX: number, angleY: number, angleZ: number): Float64Array {
  const v = viewMatrix({
    name: '',
    is3d: true,
    posX: 0,
    posY: 0,
    posZ: 0,
    angleX,
    angleY,
    angleZ,
    distance: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    panZ: 0,
    zoomCorrX: 0,
    zoomCorrY: 0,
  });
  const r = new Float64Array(9);
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) r[row * 3 + col] = v[col * 4 + row];
  return r;
}

// The world direction the camera looks along: R^T (0, 0, -1).
export function viewDirection(angleX: number, angleY: number, angleZ: number): V3 {
  const r = cameraRotation(angleX, angleY, angleZ);
  return [-r[6], -r[7], -r[8]];
}

// The world point drawn at the centre of the screen.
export function lookPoint(cam: LayoutCamera): V3 {
  const r = cameraRotation(cam.angleX, cam.angleY, cam.angleZ);
  const px = f32(f32(cam.posX) + f32(cam.panX));
  const py = f32(f32(cam.posY) + f32(cam.panY));
  const pz = f32(f32(cam.posZ) + f32(cam.panZ));
  // R^T (-1, -1, 0) is minus the sum of R's first two rows.
  return [-(r[0] + r[3]) - px, -(r[1] + r[4]) - py, -(r[2] + r[5]) - pz];
}

// pos + pan that puts world point c at the centre of the screen for rotation r.
function panFor(r: Float64Array, c: V3): V3 {
  return [-(r[0] + r[3]) - c[0], -(r[1] + r[4]) - c[1], -(r[2] + r[5]) - c[2]];
}

// The world position of the eye: the point drawn at eye (0, 0, 0), which is
// R^T (-1, -1, -D) - (pos + pan), D = distance * zoom.
export function eyePosition(cam: LayoutCamera): V3 {
  const r = cameraRotation(cam.angleX, cam.angleY, cam.angleZ);
  const d = f32(cam.distance) * f32(cam.zoom);
  const px = f32(f32(cam.posX) + f32(cam.panX));
  const py = f32(f32(cam.posY) + f32(cam.panY));
  const pz = f32(f32(cam.posZ) + f32(cam.panZ));
  return [-(r[0] + r[3] + r[6] * d) - px, -(r[1] + r[4] + r[7] * d) - py, -(r[2] + r[5] + r[8] * d) - pz];
}

// cam with rotation r (its own angles) moved so the look point is `look` at
// `depth` (> 0) in front of the eye. Depth goes into zoom, as frameBox does;
// a camera at distance 0 (or in front of its pivot) takes it as distance.
function cameraLookingAt(cam: LayoutCamera, r: Float64Array, look: V3, depth: number): LayoutCamera {
  let distance = cam.distance;
  let zoom: number;
  if (f32(distance) < -1e-3) {
    zoom = -depth / f32(distance);
  } else {
    distance = -depth;
    zoom = 1;
  }
  const p = panFor(r, look);
  return { ...cam, distance, zoom, panX: p[0] - f32(cam.posX), panY: p[1] - f32(cam.posY), panZ: p[2] - f32(cam.posZ) };
}

// The glide's nearest end, in world units: GLIDE_MIN_FRACTION of the scene's
// radius across the ground, at least GLIDE_MIN_UNITS (ten times the near
// plane, so the spot is never clipped).
export const GLIDE_MIN_FRACTION = 0.02;
export const GLIDE_MIN_UNITS = 10;

export function glideMinDistance(sceneRadius: number): number {
  return Math.max(GLIDE_MIN_UNITS, Number.isFinite(sceneRadius) ? sceneRadius * GLIDE_MIN_FRACTION : 0);
}

// The eye's distance to the spot after a glide from distance d: half of it,
// but not under minDistance, and never further than d (a glide never backs off).
export function glideDistance(d: number, minDistance: number): number {
  return Math.max(d / 2, Math.min(d, minDistance));
}

// Whether an eye at `from` sees `to` with nothing in between and from the
// side of `to`'s surface that `eye` (the camera the spot was picked from)
// sees it from (SurfaceHits.clear).
export type GlideClear = (from: V3, to: V3, eye: V3) => boolean;

// The camera a double-click glide ends on (see the top of the file). Without
// `clear` the spot is always centred. Pure.
export function glideCamera(cam: LayoutCamera, spot: V3, minDistance: number, clear?: GlideClear): LayoutCamera {
  const eye = eyePosition(cam);
  const d = Math.hypot(spot[0] - eye[0], spot[1] - eye[1], spot[2] - eye[2]);
  if (!(d > 0) || !Number.isFinite(d)) return { ...cam };
  const nd = glideDistance(d, minDistance);
  const r = cameraRotation(cam.angleX, cam.angleY, cam.angleZ);
  const v: V3 = [-r[6], -r[7], -r[8]];
  const centred: V3 = [spot[0] - v[0] * nd, spot[1] - v[1] * nd, spot[2] - v[2] * nd];
  if (!clear || clear(centred, spot, eye)) return cameraLookingAt(cam, r, spot, nd);
  // Along the line of sight: the eye moves toward the spot, the angles stay,
  // so the spot keeps its place on screen; the look point keeps its share of
  // the distance.
  const k = nd / d;
  const e: V3 = [spot[0] + (eye[0] - spot[0]) * k, spot[1] + (eye[1] - spot[1]) * k, spot[2] + (eye[2] - spot[2]) * k];
  const depth0 = -(f32(cam.distance) * f32(cam.zoom));
  const depth = depth0 > 0 ? depth0 * k : nd;
  return cameraLookingAt(cam, r, [e[0] + v[0] * depth, e[1] + v[1] * depth, e[2] + v[2] * depth], depth);
}

// The angles to frame a box from: the camera's own unless that sees the box
// edge-on. Changed angles are whole degrees, which reads well in the saved
// camera values; nothing requires it since drags turn in fractional degrees.
// Assumes angleZ = 0 when choosing new angles (xLights' cameras
// never set it).
export function chooseAngles(cam: LayoutCamera, min: ArrayLike<number>, max: ArrayLike<number>): { angleX: number; angleY: number } {
  const keep = { angleX: cam.angleX, angleY: cam.angleY };
  const ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const order = [0, 1, 2].sort((a, b) => ext[b] - ext[a]);
  const [big, mid, small] = order;
  if (!(ext[big] > 0)) return keep;
  const v = viewDirection(cam.angleX, cam.angleY, cam.angleZ);
  const edge = Math.sin(radians(EDGE_ON_DEGREES));
  const ax = signedAngle(cam.angleX);
  const up = ax >= 0 ? 1 : -1; // keep looking down (or up) as the camera does

  if (ext[mid] < THIN_RATIO * ext[big]) {
    // A line: edge-on when looking along it.
    const along = Math.abs(v[big]);
    if (Math.sqrt(Math.max(0, 1 - along * along)) >= edge) return keep;
    if (big === 1) return { angleX: wrap360(up * EDGE_ON_DEGREES), angleY: cam.angleY };
    // Horizontal line: turn so the horizontal view is square to it.
    const a = [0, 0, 0];
    a[big] = 1;
    return { angleX: cam.angleX, angleY: headingSquareTo(cam.angleY, [-a[2], a[0]], [a[2], -a[0]]) };
  }
  if (ext[small] < THIN_RATIO * ext[mid]) {
    // A flat box: edge-on when its normal is nearly square to the view.
    if (Math.abs(v[small]) >= edge) return keep;
    if (small === 1) return { angleX: wrap360(up * 30), angleY: cam.angleY };
    const n = [0, 0, 0];
    n[small] = 1;
    // Face the side the camera is already turned towards.
    const h = [Math.sin(radians(cam.angleY)), -Math.cos(radians(cam.angleY))];
    const s = h[0] * n[0] + h[1] * n[2] >= 0 ? 1 : -1;
    const angleY = headingSquareTo(cam.angleY, [s * n[0], s * n[2]], [s * n[0], s * n[2]]);
    const angleX = Math.abs(ax) > 90 - EDGE_ON_DEGREES ? wrap360(up * EDGE_ON_DEGREES) : cam.angleX;
    return { angleX, angleY };
  }
  return keep;
}

// The whole-degree angleY whose horizontal view direction, (sin ay, -cos ay)
// in world (x, z), is h1 or h2, whichever is the smaller turn from angleY.
function headingSquareTo(angleY: number, h1: [number, number], h2: [number, number]): number {
  const a1 = wrap360(Math.round((Math.atan2(h1[0], -h1[1]) * 180) / Math.PI));
  const a2 = wrap360(Math.round((Math.atan2(h2[0], -h2[1]) * 180) / Math.PI));
  return Math.abs(shortestTurn(angleY, a1)) <= Math.abs(shortestTurn(angleY, a2)) ? a1 : a2;
}

// The larger projected side of the box (corner offsets q from the centre, in
// eye axes) at eye depth a (distance*zoom = -a), over the shorter viewport side.
function spanFraction(q: Float64Array, a: number, p0: number, p5: number, w: number, h: number): number {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < 8; i++) {
    const d = a - q[i * 3 + 2];
    const x = (p0 * q[i * 3]) / d;
    const y = (p5 * q[i * 3 + 1]) / d;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return Math.max(((x1 - x0) * w) / 2, ((y1 - y0) * h) / 2) / Math.min(w, h);
}

// The camera that frames the box [min, max] (world space) in a viewport of the
// given drawing-buffer size, starting from cam. keepAngles keeps cam's angles
// even when they see the box edge-on (a 2D layout's straight-on view). Pure.
export function frameBox(cam: LayoutCamera, min: ArrayLike<number>, max: ArrayLike<number>, vp: FlyViewport, fill = FRAME_FILL, keepAngles = false): LayoutCamera {
  const w = Math.max(1, vp.width);
  const h = Math.max(1, vp.height);
  const lo: V3 = [min[0], min[1], min[2]];
  const hi: V3 = [max[0], max[1], max[2]];
  // A box under 4 units on a side grows as xLights' selection box does, so a
  // one-light model still has a size to frame.
  padBox(lo, hi, lo, hi, 0);
  const { angleX, angleY } = keepAngles ? { angleX: cam.angleX, angleY: cam.angleY } : chooseAngles(cam, min, max);
  const r = cameraRotation(angleX, angleY, cam.angleZ);
  const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];

  // Corner offsets from the centre, rotated into eye axes.
  const q = new Float64Array(24);
  let nearest = -Infinity;
  for (let i = 0; i < 8; i++) {
    const dx = (i & 1 ? hi[0] : lo[0]) - c[0];
    const dy = (i & 2 ? hi[1] : lo[1]) - c[1];
    const dz = (i & 4 ? hi[2] : lo[2]) - c[2];
    for (let row = 0; row < 3; row++) q[i * 3 + row] = r[row * 3] * dx + r[row * 3 + 1] * dy + r[row * 3 + 2] * dz;
    if (q[i * 3 + 2] > nearest) nearest = q[i * 3 + 2];
  }

  // Eye depth a = -(distance*zoom): the span shrinks as a grows. Every corner
  // stays beyond the near plane (1).
  const proj = projectionMatrix(w, h);
  const p0 = proj[0];
  const p5 = proj[5];
  let aLo = Math.max(nearest + 1 + 1e-6, 1e-3);
  let a: number;
  if (spanFraction(q, aLo, p0, p5, w, h) <= fill) {
    a = aLo;
  } else {
    let aHi = Math.max(aLo * 2, 1);
    for (let i = 0; i < 200 && spanFraction(q, aHi, p0, p5, w, h) > fill; i++) aHi *= 2;
    for (let i = 0; i < 100; i++) {
      const m = (aLo + aHi) / 2;
      if (spanFraction(q, m, p0, p5, w, h) > fill) aLo = m;
      else aHi = m;
    }
    a = aHi;
  }

  const depth = -a;
  let distance = cam.distance;
  let zoom: number;
  if (f32(distance) < -1e-3) {
    zoom = depth / f32(distance);
  } else {
    // A camera at distance 0 (or in front of its pivot) cannot zoom there.
    distance = depth;
    zoom = 1;
  }
  const p = panFor(r, c);
  return {
    ...cam,
    angleX,
    angleY,
    distance,
    zoom,
    panX: p[0] - f32(cam.posX),
    panY: p[1] - f32(cam.posY),
    panZ: p[2] - f32(cam.posZ),
  };
}

// How much of each viewport side frameFlat leaves empty at each edge.
export const FLAT_MARGIN = 0.05;

// The part of the viewport a 2D layout is framed into: insetBottom pixels of
// the bottom edge (drawing-buffer pixels) are left out, where the player's
// controls cover the view.
export interface FlatViewport extends FlyViewport {
  insetBottom?: number;
}

// The straight-on camera (every angle 0: looking down -z, y up) that fits the
// box [min, max] (world space) in the viewport: the box's width and height
// both fit, with FLAT_MARGIN of the visible area left at each edge, its
// centre in the middle of that area. A 2D layout opens on it. Distance and
// the pos of cam are kept, the depth goes into zoom as frameBox does. Pure.
export function frameFlat(cam: LayoutCamera, min: ArrayLike<number>, max: ArrayLike<number>, vp: FlatViewport, margin = FLAT_MARGIN): LayoutCamera {
  const w = Math.max(1, vp.width);
  const h = Math.max(1, vp.height);
  // The visible area may not be under half the viewport's height.
  const inset = Math.min(Math.max(0, vp.insetBottom ?? 0), h / 2);
  const lo: V3 = [min[0], min[1], min[2]];
  const hi: V3 = [max[0], max[1], max[2]];
  padBox(lo, hi, lo, hi, 0);
  const proj = projectionMatrix(w, h);
  const p0 = proj[0];
  const p5 = proj[5];
  const hx = (hi[0] - lo[0]) / 2;
  const hy = (hi[1] - lo[1]) / 2;
  const hz = (hi[2] - lo[2]) / 2;
  // The visible area's half height in NDC (1 with no inset), and how far its
  // centre is below the screen's centre.
  const visible = 1 - inset / h;
  const shift = inset / h;
  const fill = Math.max(1e-6, 1 - 2 * margin);
  // The box's front face (depth a - hz) fits when p0 hx / (a - hz) <= fill
  // and p5 hy / (a - hz) <= fill * visible.
  const a = hz + Math.max(1 + 1e-6, (p0 * hx) / fill, (p5 * hy) / (fill * visible));
  const r = cameraRotation(0, 0, 0);
  // The box centre goes at NDC (0, shift): the look point sits that far below it.
  const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2 - (shift * a) / p5, (lo[2] + hi[2]) / 2];
  let distance = cam.distance;
  let zoom: number;
  if (f32(distance) < -1e-3) {
    zoom = -a / f32(distance);
  } else {
    distance = -a;
    zoom = 1;
  }
  const p = panFor(r, c);
  return {
    ...cam,
    angleX: 0,
    angleY: 0,
    angleZ: 0,
    distance,
    zoom,
    panX: p[0] - f32(cam.posX),
    panY: p[1] - f32(cam.posY),
    panZ: p[2] - f32(cam.posZ),
  };
}

// How far past the models' box a double-click on a 2D layout still glides,
// as a fraction of the box's larger side; further out it flies back.
export const FLAT_SPOT_GROW = 0.1;

// Where a double-click at (nx, ny) (NDC; p0, p5 from projectionMatrix) on a
// 2D layout glides to: the point of the layout's plane, z = 0, under it, when
// that is within the box [min, max] of every model grown by FLAT_SPOT_GROW;
// else null, as for the sky in 3D. Pure.
export function flatSpot(cam: LayoutCamera, nx: number, ny: number, p0: number, p5: number, min: ArrayLike<number>, max: ArrayLike<number>): V3 | null {
  const p = pointOnFlat(cam, nx, ny, p0, p5);
  if (!p) return null;
  const g = FLAT_SPOT_GROW * Math.max(max[0] - min[0], max[1] - min[1], 0);
  if (p[0] < min[0] - g || p[0] > max[0] + g || p[1] < min[1] - g || p[1] > max[1] + g) return null;
  return [p[0], p[1], p[2]];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// Smooth start and stop (cubic).
export function easeInOut(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

// Flight length in seconds: FLY_SECONDS for a big move, down to
// MIN_FLY_FRACTION of it for a small one, 0 when there is nothing to do.
export function flightSeconds(a: LayoutCamera, b: LayoutCamera): number {
  const turn = Math.max(
    Math.abs(shortestTurn(a.angleX, b.angleX)),
    Math.abs(shortestTurn(a.angleY, b.angleY)),
    Math.abs(shortestTurn(a.angleZ, b.angleZ)),
  ) / 90;
  const da = a.distance * a.zoom;
  const db = b.distance * b.zoom;
  const depth = da < 0 && db < 0 ? Math.abs(Math.log(db / da)) / Math.log(8) : da === db ? 0 : 1;
  const la = lookPoint(a);
  const lb = lookPoint(b);
  const scale = Math.max(Math.min(Math.abs(da), Math.abs(db)), 1);
  const move = Math.hypot(lb[0] - la[0], lb[1] - la[1], lb[2] - la[2]) / scale;
  const posMove = Math.hypot(b.posX - a.posX, b.posY - a.posY, b.posZ - a.posZ) / scale;
  const hop = Math.min(1, Math.max(turn, depth, move, posMove));
  if (hop < 1e-4) return 0;
  return FLY_SECONDS * (MIN_FLY_FRACTION + (1 - MIN_FLY_FRACTION) * Math.sqrt(hop));
}

// The camera a fraction t (0..1, already eased) of the way from a to b, written
// into out. Angles take the shorter way round, depth (distance*zoom) moves
// geometrically, and the look point moves in a straight line, so the target
// slides smoothly to the screen centre while the camera turns. t >= 1 gives b
// exactly.
export function interpolateCamera(a: LayoutCamera, b: LayoutCamera, t: number, out: LayoutCamera): LayoutCamera {
  Object.assign(out, b);
  if (t >= 1) return out;
  const angleX = wrap360(a.angleX + shortestTurn(a.angleX, b.angleX) * t);
  const angleY = wrap360(a.angleY + shortestTurn(a.angleY, b.angleY) * t);
  const angleZ = wrap360(a.angleZ + shortestTurn(a.angleZ, b.angleZ) * t);
  const da = f32(a.distance) * f32(a.zoom);
  const db = f32(b.distance) * f32(b.zoom);
  const depth = da < 0 && db < 0 ? -Math.exp(lerp(Math.log(-da), Math.log(-db), t)) : lerp(da, db, t);
  const distance = lerp(a.distance, b.distance, t);
  const zoom = Math.abs(distance) > 1e-3 ? depth / distance : lerp(a.zoom, b.zoom, t);
  const posX = lerp(a.posX, b.posX, t);
  const posY = lerp(a.posY, b.posY, t);
  const posZ = lerp(a.posZ, b.posZ, t);
  const la = lookPoint(a);
  const lb = lookPoint(b);
  const look: V3 = [lerp(la[0], lb[0], t), lerp(la[1], lb[1], t), lerp(la[2], lb[2], t)];
  const p = panFor(cameraRotation(angleX, angleY, angleZ), look);
  out.angleX = angleX;
  out.angleY = angleY;
  out.angleZ = angleZ;
  out.distance = distance;
  out.zoom = zoom;
  out.posX = posX;
  out.posY = posY;
  out.posZ = posZ;
  out.panX = p[0] - posX;
  out.panY = p[1] - posY;
  out.panZ = p[2] - posZ;
  return out;
}

// What CameraFlight needs from the camera controller (OrbitController).
// setOrbitFocus, where the controller has it, is told the point a drag on
// nothing turns around after the flight (null: the orbit centre).
export interface FlightController {
  current(): LayoutCamera;
  setAnimated(cam: LayoutCamera): void;
  addInterruptListener(fn: () => void): () => void;
  setOrbitFocus?(point: V3 | null): void;
  readonly busy: boolean;
}

// Runs one flight at a time on a controller. step(now) is called with the
// requestAnimationFrame time; the first step after a start fixes the start
// time. Any press, wheel or touch on the canvas, and any controller.set(),
// stops the flight where it is.
export class CameraFlight {
  private readonly controller: FlightController;
  private readonly removeInterrupt: () => void;
  private from: LayoutCamera | null = null;
  private to: LayoutCamera | null = null;
  private seconds = 0;
  private startMs = NaN;
  private readonly scratch: LayoutCamera;

  constructor(controller: FlightController) {
    this.controller = controller;
    this.removeInterrupt = controller.addInterruptListener(() => this.cancel());
    this.scratch = { ...controller.current() };
  }

  get active(): boolean {
    return this.to !== null;
  }

  // The camera the flight is heading for, or null.
  get target(): LayoutCamera | null {
    return this.to ? { ...this.to } : null;
  }

  // Fly to frame a world box, in a viewport of the given drawing-buffer size;
  // keepAngles as in frameBox. A box that is not finite (src/web/player.ts
  // hasPlace) has nothing to frame, and the view stays.
  flyToBox(min: ArrayLike<number>, max: ArrayLike<number>, vp: FlyViewport, keepAngles = false): void {
    for (let k = 0; k < 3; k++) if (!Number.isFinite(min[k]) || !Number.isFinite(max[k])) return;
    this.start(frameBox(this.controller.current(), min, max, vp, FRAME_FILL, keepAngles));
  }

  // Fly back to a saved camera; it ends on that camera field for field.
  resetTo(cam: LayoutCamera): void {
    this.start(cam);
  }

  // Glide toward a world point on a surface (glideCamera). The point becomes
  // the controller's orbit focus at once, so a press that stops the glide
  // early already turns around it.
  glideTo(spot: V3, minDistance: number, clear?: GlideClear): void {
    this.start(glideCamera(this.controller.current(), spot, minDistance, clear), spot);
  }

  // Every flight but a glide drops the orbit focus.
  start(target: LayoutCamera, focus: V3 | null = null): void {
    this.from = this.controller.current();
    this.to = { ...target };
    this.seconds = flightSeconds(this.from, this.to);
    this.startMs = NaN;
    if (this.controller.setOrbitFocus) this.controller.setOrbitFocus(focus ? [focus[0], focus[1], focus[2]] : null);
  }

  // Moves the camera for the animation-frame time nowMs (ms). Returns true when
  // it moved the camera (the controller's onChange has run).
  step(nowMs: number): boolean {
    const from = this.from;
    const to = this.to;
    if (!from || !to) return false;
    if (this.controller.busy) {
      this.cancel();
      return false;
    }
    if (Number.isNaN(this.startMs)) this.startMs = nowMs;
    const t = this.seconds > 0 ? (nowMs - this.startMs) / (this.seconds * 1000) : 1;
    if (t >= 1) {
      this.from = null;
      this.to = null;
      this.controller.setAnimated(to);
      return true;
    }
    this.controller.setAnimated(interpolateCamera(from, to, easeInOut(t), this.scratch));
    return true;
  }

  cancel(): void {
    this.from = null;
    this.to = null;
  }

  dispose(): void {
    this.cancel();
    this.removeInterrupt();
  }
}

// What a double-click (or double tap) at client (x, y) needs from the player.
export interface DoubleClickHost {
  pickModel(x: number, y: number): string | undefined; // Picker.pickFront
  spotAt(x: number, y: number): V3 | null; // Picker.spotAt: a mesh or the ground, null for the sky
  select(name: string | undefined): void;
  flyTo(name: string): void;
  glideTo(spot: V3): void;
  resetView(): void; // drops the pick and flies back to the chosen camera
}

export type DoubleClickAction = 'model' | 'glide' | 'back';

// A double-click on a model selects it and flies to it. Anywhere else drops
// the pick: on the house, a mesh or the ground it glides toward the spot, on
// the sky it flies back to the chosen camera.
export function routeDoubleClick(x: number, y: number, host: DoubleClickHost): DoubleClickAction {
  const name = host.pickModel(x, y);
  if (name !== undefined) {
    host.select(name);
    host.flyTo(name);
    return 'model';
  }
  const spot = host.spotAt(x, y);
  if (!spot) {
    host.resetView();
    return 'back';
  }
  host.select(undefined);
  host.glideTo(spot);
  return 'glide';
}
