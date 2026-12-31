// The xLights 3D house-preview camera: view and projection matrices built the
// way ModelPreview::StartDrawing builds them, and this viewer's own controller
// (OrbitController) that moves it: grab pan, smooth tilt-limited orbit around
// what is pressed, wheel zoom and trackpad gestures. xLights' drag handlers are
// not followed.
//
// Matrices are glm-style column-major Float64Arrays (see src/core/math.ts).
// Camera fields are stored as C++ float in PreviewCamera, so they are rounded
// through Math.fround before use; the matrix maths itself runs in float64.

import type { LayoutCamera } from '../core/layout.ts';
import type { Mat4, Vec3 } from '../core/math.ts';
import { mat4Identity, mat4Multiply, mat4Perspective, mat4Rotate, mat4Translate, radians } from '../core/math.ts';

const f32 = Math.fround;

// port of src-core/render/ViewpointMgr.cpp:78 PreviewCamera::GetViewMatrix
// (identical to the 3D branch of src-ui-wx/layout/ModelPreview.cpp:1764 StartDrawing, at :1892).
// Note the distance translate is (1, 1, distance * zoom): xLights translates
// x and y by 1.0, not 0, and that is kept.
export function viewMatrix(cam: LayoutCamera): Mat4 {
  const panX = f32(f32(cam.posX) + f32(cam.panX));
  const panY = f32(f32(cam.posY) + f32(cam.panY));
  const panZ = f32(f32(cam.posZ) + f32(cam.panZ));
  const viewTranslatePan = mat4Translate(mat4Identity(), [panX, panY, panZ]);
  const viewTranslateDistance = mat4Translate(mat4Identity(), [1, 1, f32(f32(cam.distance) * f32(cam.zoom))]);
  const viewRotateX = mat4Rotate(mat4Identity(), radians(f32(cam.angleX)), [1, 0, 0]);
  const viewRotateY = mat4Rotate(mat4Identity(), radians(f32(cam.angleY)), [0, 1, 0]);
  const viewRotateZ = mat4Rotate(mat4Identity(), radians(f32(cam.angleZ)), [0, 0, 1]);
  // ViewTranslateDistance * ViewRotateX * ViewRotateY * ViewRotateZ * ViewTranslatePan
  let m = mat4Multiply(viewTranslateDistance, viewRotateX);
  m = mat4Multiply(m, viewRotateY);
  m = mat4Multiply(m, viewRotateZ);
  return mat4Multiply(m, viewTranslatePan);
}

// port of src-ui-wx/layout/ModelPreview.cpp:1764 StartDrawing (3D ProjMatrix, at :1899)
// glm::perspective(glm::radians(45.0f), backingWidth / backingHeight, 1.0f, 200000.0f).
// The Metal viewport (src-core/graphics/metal/xlMetalGraphicsContext.mm:1784 SetViewport)
// builds the same matrix.
export function projectionMatrix(widthPx: number, heightPx: number): Mat4 {
  const aspect = f32(widthPx) / f32(heightPx > 0 ? heightPx : 1);
  return mat4Perspective(radians(45), aspect, 1, FAR_PLANE);
}
const FAR_PLANE = 200000;

// proj with its near and far planes here: only the two numbers depth comes from
// change, so every point stays where it was in the picture. A copy.
function withPlanes(proj: Float64Array, near: number, far: number): Float64Array {
  const out = Float64Array.from(proj);
  out[10] = -(far + near) / (far - near);
  out[14] = -(2 * far * near) / (far - near);
  return out;
}

// A 2D layout's projection with its depth range fitted to the layout. The
// 2D preview xLights draws has a LEQUAL depth buffer that keeps the 0.5 plane
// the DMX shapes sit on in front of the lights at z = 0 (ModelPreview.h:223
// RequiresDepthBuffer, glm::ortho), and the viewer's perspective camera has to
// resolve that half unit. With the near and far planes at 1 and 200000 a
// 24-bit buffer steps by about distance^2 / (near * 2^24), which is 0.24 at
// 2000 and over 1 at 4000, so the planes go to a tenth and ten times the
// distance of the layout's plane from the eye (view[14]: the eye-space z of
// the world origin, where a straight-on view puts every light), which steps
// by about distance * 6e-7. A copy; the same proj when the distance is too
// small for that to be a valid range.
export function flatDepthProjection(view: ArrayLike<number>, proj: Float64Array): Float64Array {
  const d = Math.abs(view[14]);
  if (!(d >= 10)) return proj;
  return withPlanes(proj, 0.1 * d, 10 * d);
}

// The near plane xLights draws with on a Mac. It hands projectionMatrix, made
// for a depth of -1 to 1, to Metal, which cuts off everything below 0 and
// stores the rest as it is (src-core/graphics/metal). WebGL stores half the
// depth plus a half, and this plane makes that the same number: 2 z - 1 in
// place of z is a plane at 2 near far / (near + far). xLights on Windows draws
// through OpenGL, where the plane is at 1 and the steps are twice as coarse.
const MAC_NEAR_PLANE = (2 * FAR_PLANE) / (1 + FAR_PLANE);

// With the near plane at 2 a 24-bit buffer steps by about distance^2 / 2^25:
// by half a unit this far off, and by 3.5 at 10900, where the demo's yard is
// seen from on an upright phone, so a sign's posts show through it.
const COARSE_DEPTH = 4096;

// A 3D layout's projection to draw with: xLights' own planes on a Mac, which
// decide what shows where two things all but touch, or, once anything drawn is
// COARSE_DEPTH away, the near plane moved out towards what is drawn.
// boxes hold everything drawn (corners past the edge of the picture count too,
// which only keeps the plane nearer), groundY is the height of the endless
// ground, null for none. The plane goes half way from the eye to the nearest
// of them, never nearer than MAC_NEAR_PLANE. A copy.
export function fittedDepthProjection(
  view: ArrayLike<number>,
  proj: Float64Array,
  boxes: Iterable<{ readonly min: ArrayLike<number>; readonly max: ArrayLike<number> }>,
  groundY: number | null,
): Float64Array {
  // Along the line of sight a point p is this far off: -(row 2 of view) . p.
  const [x, y, z] = [view[2], view[6], view[10]];
  let nearest = Infinity;
  let farthest = 0;
  for (const { min, max } of boxes) {
    nearest = Math.min(nearest, -(x * (x > 0 ? max[0] : min[0]) + y * (y > 0 ? max[1] : min[1]) + z * (z > 0 ? max[2] : min[2]) + view[14]));
    farthest = Math.max(farthest, -(x * (x > 0 ? min[0] : max[0]) + y * (y > 0 ? min[1] : max[1]) + z * (z > 0 ? min[2] : max[2]) + view[14]));
  }
  if (farthest < COARSE_DEPTH) nearest = 0;
  if (groundY !== null) {
    // The eye's height over the ground, and how fast the steepest sight line
    // in the picture falls towards it (rises, for an eye under it).
    const h = -(view[4] * view[12] + view[5] * view[13] + view[6] * view[14]) - groundY;
    const spread = Math.abs(view[5]) / proj[5] + Math.abs(view[4]) / proj[0];
    const fall = (h < 0 ? -y : y) + spread;
    if (fall > 0) nearest = Math.min(nearest, Math.abs(h) / fall);
  }
  return withPlanes(proj, Math.max(MAC_NEAR_PLANE, Math.min(nearest / 2, FAR_PLANE / 2)), FAR_PLANE);
}

// The 3D preview camera for a saved viewpoint. xLights uses this path only for
// is_3d cameras; 2D viewpoints (an ortho projection over the virtual canvas)
// are not ported, and this returns the 3D matrices for them too. A 2D layout
// is drawn with this camera looking straight on (all angles 0) at lights put
// on z = 0 (src/core/show.ts), which places them as the ortho view does, and
// is never offered its saved viewpoints (src/web/player.ts startCameras).
export function cameraMatrices(cam: LayoutCamera, widthPx: number, heightPx: number): { view: Float64Array; proj: Float64Array } {
  return { view: viewMatrix(cam), proj: projectionMatrix(widthPx, heightPx) };
}

// The name of the camera made when a layout saves no 3D camera (player.ts
// startCameras).
export const ALL_MODELS_CAMERA = 'All models';

// The camera menu: the saved cameras in the order the layout file lists them,
// which is the order ViewpointMgr keeps them in, then a camera with xLights'
// default values.
// port of src-core/render/ViewpointMgr.cpp:321 ViewpointMgr::Load (file order kept)
// port of src-core/render/ViewpointMgr.cpp:38 PreviewCamera::PreviewCamera (the default values)
export function cameraChoices(saved: LayoutCamera[]): LayoutCamera[] {
  return [
    ...saved,
    {
      name: 'Default',
      is3d: true,
      posX: 0,
      posY: 0,
      posZ: 0,
      angleX: 20,
      angleY: 5,
      angleZ: 0,
      distance: -2000,
      zoom: 1,
      panX: 0,
      panY: 0,
      panZ: 0,
      zoomCorrX: 0,
      zoomCorrY: 0,
    },
  ];
}

// ------------------------------------------------------------------ mouse control
//
// Pure helpers first (tested in test/camera.test.ts), then the DOM controller.

// port of src-core/render/ViewpointMgr.cpp:92 PreviewCamera::SetAngleX (SetAngleY, SetAngleZ are identical)
// One wrap only, exactly as xLights: add or subtract 360 once.
export function wrapAngle(value: number): number {
  let a = f32(value);
  if (a < 0) a = f32(a + 360);
  if (a >= 360) a = f32(a - 360);
  return a;
}

// port of src-ui-wx/layout/ModelPreview.cpp:1739 ModelPreview::SetZoomDelta (3D branch)
export function zoomDelta(cam: LayoutCamera, delta: number): void {
  cam.zoom = f32(f32(cam.zoom) * f32(1 + delta));
}

// port of src-ui-wx/layout/ModelPreview.cpp:1751 ModelPreview::SetPan (3D branch)
export function applyPan(cam: LayoutCamera, d: Vec3): void {
  cam.panX = f32(f32(cam.panX) + f32(d[0]));
  cam.panY = f32(f32(cam.panY) + f32(d[1]));
  cam.panZ = f32(f32(cam.panZ) + f32(d[2]));
}

// wxWidgets reports wheel rotation in units of 120 per notch, positive for
// scrolling up (vertical) or right (horizontal). Browser WheelEvent deltas are
// positive for scrolling down/right, in pixels, lines or pages.
const WX_WHEEL_DELTA = 120;
function wheelRotation(e: WheelEvent, axis: 'x' | 'y'): number {
  const raw = axis === 'y' ? -e.deltaY : e.deltaX;
  if (e.deltaMode === 1) return raw * (WX_WHEEL_DELTA / 3); // lines: wx counts 3 lines per notch
  if (e.deltaMode === 2) return raw * WX_WHEEL_DELTA * 3; // pages
  return raw;
}

function cloneCamera(c: LayoutCamera): LayoutCamera {
  return { ...c };
}

// Two-finger pinch: the camera moves closer as the fingers spread, by the ratio
// of the finger distances, through the same multiply as the wheel (SetZoomDelta).
export function pinchZoom(cam: LayoutCamera, prevDistance: number, distance: number): void {
  if (!(prevDistance > 0) || !(distance > 0)) return;
  zoomDelta(cam, prevDistance / distance - 1);
}

// ------------------------------------------------------------------ grab pan and orbit maths
//
// The view is V = T(1, 1, D) * R * T(c), D = distance * zoom, c = pos + pan and
// R = Rx * Ry * Rz, so a world point P sits at eye position R (P + c) + (1, 1, D)
// and the orbit centre, world -c, at eye (1, 1, D). Column j of R is
// v[4j..4j+2] of the view matrix (column-major), so component j of R^T e is
// v[4j] * e.x + v[4j + 1] * e.y + v[4j + 2] * e.z.

function sumPos(cam: LayoutCamera): Vec3 {
  return [f32(f32(cam.posX) + f32(cam.panX)), f32(f32(cam.posY) + f32(cam.panY)), f32(f32(cam.posZ) + f32(cam.panZ))];
}

function eyeDepth(cam: LayoutCamera): number {
  return f32(cam.distance) * f32(cam.zoom);
}

// R^T e for the rotation of the view matrix v (see above).
function rotateBack(v: Mat4, ex: number, ey: number, ez: number): Vec3 {
  return [v[0] * ex + v[1] * ey + v[2] * ez, v[4] * ex + v[5] * ey + v[6] * ez, v[8] * ex + v[9] * ey + v[10] * ez];
}

// Moves the pan so the world point P is drawn at (nx, ny), normalised device
// coordinates (-1..1, y up), keeping its depth: the pan changes the eye
// position by R c', and c' is chosen so that change is (dx, dy, 0). The camera's
// own right and up axes (rows 0 and 1 of R) carry it, so the pan has no
// direction that changes with tilt. p0 and p5 are projectionMatrix [0] and [5].
// False, with the camera untouched, when P is not in front of the camera.
export function grabPan(cam: LayoutCamera, world: Vec3, nx: number, ny: number, p0: number, p5: number): boolean {
  if (!(p0 > 0) || !(p5 > 0)) return false;
  const v = viewMatrix(cam);
  const ex = v[0] * world[0] + v[4] * world[1] + v[8] * world[2] + v[12];
  const ey = v[1] * world[0] + v[5] * world[1] + v[9] * world[2] + v[13];
  const ez = v[2] * world[0] + v[6] * world[1] + v[10] * world[2] + v[14];
  if (!(ez < 0)) return false;
  const dx = (nx * -ez) / p0 - ex;
  const dy = (ny * -ez) / p5 - ey;
  const d = rotateBack(v, dx, dy, 0);
  applyPan(cam, d);
  return true;
}

// The world point drawn at (nx, ny) at eye depth ez (negative, in front of the
// camera), or null when ez is not in front.
export function worldAtDepth(cam: LayoutCamera, nx: number, ny: number, ez: number, p0: number, p5: number): Vec3 | null {
  if (!(ez < 0) || !(p0 > 0) || !(p5 > 0)) return null;
  const v = viewMatrix(cam);
  const r = rotateBack(v, (nx * -ez) / p0 - 1, (ny * -ez) / p5 - 1, ez - eyeDepth(cam));
  const c = sumPos(cam);
  return [r[0] - c[0], r[1] - c[1], r[2] - c[2]];
}

// The point of the plane z = 0 (where a 2D layout's lights are) drawn at
// (nx, ny), or null when the line of sight there does not cross the plane in
// front of the camera.
export function pointOnFlat(cam: LayoutCamera, nx: number, ny: number, p0: number, p5: number): Vec3 | null {
  // Two points of the line of sight, at eye depths -1 and -2.
  const a = worldAtDepth(cam, nx, ny, -1, p0, p5);
  const b = worldAtDepth(cam, nx, ny, -2, p0, p5);
  if (!a || !b) return null;
  const dz = b[2] - a[2];
  if (!(Math.abs(dz) > 1e-12)) return null;
  const t = -a[2] / dz;
  // Eye depth -1 - t: in front of the camera when t > -1.
  if (!(t > -1) || !Number.isFinite(t)) return null;
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), 0];
}

// A pan by (dxPx, dyPx) cursor pixels (y down) of the point at the orbit
// centre's depth, in a viewport of widthPx by heightPx: the orbit centre moves
// with the cursor. False when the viewport is empty or the camera is at or in
// front of its orbit centre.
export function panPixels(cam: LayoutCamera, dxPx: number, dyPx: number, widthPx: number, heightPx: number): boolean {
  const depth = eyeDepth(cam);
  if (!(widthPx > 0) || !(heightPx > 0) || !(depth < 0)) return false;
  const proj = projectionMatrix(widthPx, heightPx);
  const c = sumPos(cam);
  const centre: Vec3 = [-c[0], -c[1], -c[2]];
  // The centre is at eye (1, 1, D): NDC (p0 / -D, p5 / -D).
  return grabPan(cam, centre, proj[0] / -depth + (2 * dxPx) / widthPx, proj[5] / -depth - (2 * dyPx) / heightPx, proj[0], proj[5]);
}

// Tilt is angleX. With y up, the viewing direction's vertical part is -sin(angleX)
// (Rx maps the world's forward axis to (0, -sin, -cos)): angleX 90 looks
// straight down, which is what the saved overhead cameras use, and 270 straight
// up. The view stops MAX_TILT_DEGREES short of both, so angleX stays within
// -89..89 (as 0..360: 0..89 and 271..360) and never goes upside down. Roll
// (angleZ) is not part of the limit.
export const MAX_TILT_DEGREES = 89;

// angleX after turning by delta degrees (positive tilts down), limited. A
// camera already past the limit is not snapped: it may move toward the band
// and stops at its edge, and never moves further out.
export function tiltBy(angleX: number, delta: number): number {
  if (delta === 0) return angleX;
  const a = f32(angleX);
  const s = a > 180 ? a - 360 : a; // -180 < s <= 180
  const t = s + delta;
  let out: number;
  if (s > MAX_TILT_DEGREES) out = Math.min(s, Math.max(t, MAX_TILT_DEGREES));
  else if (s < -MAX_TILT_DEGREES) out = Math.max(s, Math.min(t, -MAX_TILT_DEGREES));
  else out = Math.max(-MAX_TILT_DEGREES, Math.min(MAX_TILT_DEGREES, t));
  if (out === s) return angleX;
  return wrapAny(out);
}

// An angle into 0..360 whatever its size (wrapAngle wraps once).
function wrapAny(value: number): number {
  let a = value % 360;
  if (a < 0) a += 360;
  return wrapAngle(a);
}

// Turns the camera by (dAngleX, dAngleY) degrees: angleY wraps, angleX is
// limited by tiltBy. With a pivot (a world point) the pan is adjusted so the
// pivot keeps its eye-space position, and so its screen position:
//   R (P + c) = R' (P + c')  ->  c' = R'^T R (P + c) - P
// with distance and zoom unchanged. Without one the orbit centre -c, which is
// always at eye (1, 1, D), is the pivot and the pan stays.
export function orbitBy(cam: LayoutCamera, dAngleX: number, dAngleY: number, pivot: Vec3 | null): void {
  let eye: Vec3 | null = null;
  if (pivot) {
    const v = viewMatrix(cam);
    const c = sumPos(cam);
    const q: Vec3 = [pivot[0] + c[0], pivot[1] + c[1], pivot[2] + c[2]];
    // R q: row i of R is (v[i], v[4 + i], v[8 + i]).
    eye = [
      v[0] * q[0] + v[4] * q[1] + v[8] * q[2],
      v[1] * q[0] + v[5] * q[1] + v[9] * q[2],
      v[2] * q[0] + v[6] * q[1] + v[10] * q[2],
    ];
  }
  cam.angleX = tiltBy(cam.angleX, dAngleX);
  if (dAngleY !== 0) cam.angleY = wrapAny(f32(cam.angleY) + dAngleY);
  if (pivot && eye) {
    const v = viewMatrix(cam);
    const back = rotateBack(v, eye[0], eye[1], eye[2]);
    cam.panX = f32(back[0] - pivot[0] - f32(cam.posX));
    cam.panY = f32(back[1] - pivot[1] - f32(cam.posY));
    cam.panZ = f32(back[2] - pivot[2] - f32(cam.posZ));
  }
}

// Multiplies zoom by k (below 1 moves closer) and pans so that the point at the
// orbit centre's depth under (nx, ny), in normalised device coordinates (-1..1,
// y up), stays under it. p0 and p5 are projectionMatrix [0] and [5].
//
// The orbit centre sits at eye (0, 0, D), D = distance * zoom, and the point
// under the pointer at that depth at eye (xe, ye, D), xe = nx * -D / p0. Scaling
// D by k alone would move it to nx / k on screen; shifting the eye by
// ((k - 1) xe, (k - 1) ye, 0), which is R^T of that in pos + pan, puts it back.
// The (1, 1) translate of viewMatrix moves both alike and cancels. A camera at
// or in front of its pivot (D >= 0) just zooms.
export function zoomAt(cam: LayoutCamera, k: number, nx: number, ny: number, p0: number, p5: number): void {
  if (!(k > 0) || k === 1) return;
  const before = f32(cam.distance) * f32(cam.zoom);
  cam.zoom = f32(f32(cam.zoom) * k);
  const after = f32(cam.distance) * f32(cam.zoom);
  if (!(before < 0) || !(p0 > 0) || !(p5 > 0)) return;
  const s = after / before - 1;
  const ex = (s * nx * -before) / p0;
  const ey = (s * ny * -before) / p5;
  // R's rows from the view matrix (column-major v[col * 4 + row]); R^T e is
  // e.x * row0 + e.y * row1.
  const v = viewMatrix({ ...cam, posX: 0, posY: 0, posZ: 0, panX: 0, panY: 0, panZ: 0, distance: 0 });
  applyPan(cam, [ex * v[0] + ey * v[1], ex * v[4] + ey * v[5], ex * v[8] + ey * v[9]]);
}

// ------------------------------------------------------------------ wheel input
//
// A browser does not say whether a wheel event came from a mouse wheel or a
// trackpad, and the two want different things: a notch is a zoom step, a
// two-finger swipe is a drag. classifyWheel guesses from one event; the
// controller asks it once per stream (events under WHEEL_STREAM_GAP_MS apart)
// and keeps the answer, so a trackpad's momentum tail, which can look like
// anything, stays a trackpad.

export type WheelDevice = 'mouse' | 'trackpad';

// The fields classifyWheel and wheelNotches read. wheelDeltaX/Y are the
// non-standard (but Chrome, Safari and Edge) mousewheel deltas: 120 per notch,
// positive for up/left, so the opposite sign of deltaX/Y.
export interface WheelSample {
  deltaMode: number;
  deltaX: number;
  deltaY: number;
  wheelDeltaX?: number;
  wheelDeltaY?: number;
}

// Wheel events closer together than this belong to one gesture stream, which
// includes the momentum events macOS keeps sending after the fingers lift.
export const WHEEL_STREAM_GAP_MS = 180;
// A mouse notch on macOS is this many pixels, or a whole multiple of it with
// the system's acceleration. MapLibre GL JS identifies a mouse wheel by the
// same value in every browser (scroll_zoom.ts wheelZoomDelta); which browsers
// send it was not checked here.
export const MAC_NOTCH_PX = 4.000244140625;
// A pixel delta this large on a stream's first event, with nothing else to go
// on, is a wheel notch (Chrome on Windows sends 100, Firefox ~50); a trackpad
// stream starts with a few pixels.
const MOUSE_MIN_PX = 40;

function multipleOf(value: number, step: number): boolean {
  const n = Math.abs(value) / step;
  return n >= 1 && Math.abs(n - Math.round(n)) < 1e-6;
}

// The guess, in order:
// 1. deltaMode lines or pages: a wheel (trackpads always report pixels).
// 2. a whole multiple of MAC_NOTCH_PX: a mouse on macOS.
// 3. wheelDelta exactly -3 times delta: a continuous device (trackpad, Magic
//    Mouse). MDN says Chrome on macOS reports a continuous device's
//    wheelDelta from the accelerated amount, as Safari does; the factor of
//    -3 is a widely used assumption, not checked against a source.
// 4. wheelDelta a whole multiple of 120: a notched wheel (MDN: Chrome reports
//    the unaccelerated 120 per notch for one).
// 5. motion on both axes at once: a trackpad (a wheel turns one axis; a
//    Shift + wheel on macOS arrives as deltaX alone, which is one axis).
// 6. otherwise the size: MOUSE_MIN_PX and over is a notch.
// The axis read is deltaY, or deltaX when deltaY is 0.
export function classifyWheel(s: WheelSample): WheelDevice {
  if (s.deltaMode !== 0) return 'mouse';
  const useY = s.deltaY !== 0;
  const d = useY ? s.deltaY : s.deltaX;
  const wd = useY ? s.wheelDeltaY : s.wheelDeltaX;
  if (d === 0) return 'trackpad';
  if (multipleOf(d, MAC_NOTCH_PX)) return 'mouse';
  if (typeof wd === 'number' && wd !== 0) {
    if (wd === -3 * d) return 'trackpad';
    if (multipleOf(wd, 120)) return 'mouse';
  }
  if (s.deltaX !== 0 && s.deltaY !== 0) return 'trackpad';
  return Math.abs(d) >= MOUSE_MIN_PX ? 'mouse' : 'trackpad';
}

// How many notches a mouse wheel event is, positive for scrolling down (away
// from the screen's top: zoom out), at most MAX_NOTCHES either way. Lines count
// 3 to a notch, as wx does. A wheelDelta of 120 per notch is the unaccelerated
// count and wins, except where it is just -3 * delta (an accelerated value that
// happens to be a multiple of 120); then the MAC_NOTCH_PX multiple counts,
// with the system's acceleration in it.
export function wheelNotches(s: WheelSample): number {
  const d = s.deltaY;
  if (d === 0) return 0;
  const wd = s.wheelDeltaY;
  let n: number;
  if (s.deltaMode === 1) n = d / 3;
  else if (s.deltaMode === 2) n = d;
  else if (typeof wd === 'number' && multipleOf(wd, 120) && Math.abs(wd + 3 * d) > 0.05) n = -wd / 120;
  else if (multipleOf(d, MAC_NOTCH_PX)) n = d / MAC_NOTCH_PX;
  else n = d / 100;
  return Math.max(-MAX_NOTCHES, Math.min(MAX_NOTCHES, n));
}
const MAX_NOTCHES = 4;

// One mouse notch zooms by 10%: zoom times 0.9 in, divided by 0.9 out.
export const NOTCH_ZOOM = 0.9;
// A trackpad pinch (ctrl + wheel) zooms by e per this many pixels of deltaY,
// smoothly and multiplicatively, so in and out by the same amount cancel.
export const PINCH_PX_PER_E = 100;
// How much of the fingers' own spread a pinch turns into zoom, for the
// ctrl + wheel pinch and Safari's gesture scale alike: zoom changes by the
// finger scale to this power. At 1 (the scene following the fingers) the
// person found it "way too sensitive" on a Mac trackpad, and at 1/3 "better
// but still too sensitive", and at 1/6 asked for "60% more less sensitive".
// Those tries never reached the pinch (it was read as a 10% mouse notch);
// once it did, 1/15 was "too slow".
export const PINCH_GAIN = 1 / 5;
// Two-finger swipe orbit: degrees per CSS pixel of scroll delta.
export const ORBIT_PX_PER_DEGREE = 4;
// Mouse and touch drag orbit: degrees per CSS pixel.
export const DEGREES_PER_PX = 0.5;
// A Safari twist turns the scene only once the fingers have turned this far.
export const TWIST_START_DEGREES = 6;

// The gesture speeds an OrbitController uses, set per controller (the Scene
// drawer's Controls, src/web/controls.ts). The constants above are the
// defaults.
export interface CameraRates {
  pinchGain: number; // PINCH_GAIN: ctrl + wheel pinch and Safari gesture pinch
  orbitPxPerDegree: number; // ORBIT_PX_PER_DEGREE: trackpad two-finger swipe
  degreesPerPx: number; // DEGREES_PER_PX: mouse drag and one-finger touch drag
  notchZoom: number; // NOTCH_ZOOM: one mouse-wheel notch, between 0 and 1
}

export const DEFAULT_CAMERA_RATES: Readonly<CameraRates> = Object.freeze({
  pinchGain: PINCH_GAIN,
  orbitPxPerDegree: ORBIT_PX_PER_DEGREE,
  degreesPerPx: DEGREES_PER_PX,
  notchZoom: NOTCH_ZOOM,
});

// Whether a rate can be used: finite and above 0, and a notch zoom below 1 (at
// 1 a notch does nothing, above it the wheel turns round).
function usableRate(key: keyof CameraRates, v: unknown): v is number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return false;
  return key !== 'notchZoom' || v < 1;
}

// The Safari (WebKit) gesture event: scale and rotation (degrees, clockwise
// positive) are cumulative since gesturestart. Not in TypeScript's DOM types.
interface GestureLikeEvent extends Event {
  scale: number;
  rotation: number;
  clientX?: number;
  clientY?: number;
}

// A press becomes a drag once the pointer has moved this far (CSS pixels) from
// where it went down. Below it the press is a click: it does not move the
// camera, so a double-click never also rotates it.
export const DRAG_SLOP_PX = 4;
// Two clicks (or taps) this close in time and place are a double-click.
export const DOUBLE_CLICK_MS = 500;
export const DOUBLE_CLICK_SLOP_PX = 6;
export const DOUBLE_TAP_SLOP_PX = 24;

export type DragMode = 'none' | 'rotate' | 'pan';
type TouchMode = 'none' | 'rotate' | 'pan' | 'pinch';

// What a mouse press starts: the left button turns the view, or pans with
// Shift or Ctrl (a Mac's Ctrl-click is its right click); the middle and right
// buttons pan. In a flat view (a 2D layout, OrbitController.flat) nothing
// turns, so the left button pans too.
export function pressMode(button: number, shift: boolean, ctrl: boolean, flat: boolean): DragMode {
  if (button === 0) return shift || ctrl || flat ? 'pan' : 'rotate';
  if (button === 1 || button === 2) return 'pan';
  return 'none';
}

// What a one-finger touch drag does: turns the view, or pans a flat one.
export function oneFingerMode(flat: boolean): 'rotate' | 'pan' {
  return flat ? 'pan' : 'rotate';
}

interface TouchPoint {
  x: number;
  y: number;
}

// Mouse, touch and trackpad control of a 3D camera. The rules:
// - Pan is a grab. The world point under the cursor at the press (or at the
//   start of a gesture) stays under it for the whole drag, at any distance,
//   tilt and roll, along the camera's own right and up axes. Its depth is the
//   picked point's when the press hit a light or prop (pointAt), else the
//   orbit centre's. Middle drag, right drag, shift + left drag, ctrl + left
//   drag (a Mac's Ctrl-click, its trackpad's secondary click) and a two-finger
//   touch (its midpoint) pan; so do shift + swipe and shift + wheel, whose
//   delta counts as cursor pixels moved (about the orbit centre's depth). The
//   context menu is suppressed on the element, so a right or Ctrl-click drag
//   never opens it.
// - Orbit is smooth: left drag and one finger turn 0.5 degree per pixel, a
//   trackpad swipe 1 / ORBIT_PX_PER_DEGREE, a Safari twist as the fingers
//   turn, all in fractional degrees with nothing latched. Those are the
//   default rates; setRates() changes the drag, swipe, pinch and wheel-notch
//   rates (CameraRates), never the twist or the touch pinch. Tilt (angleX) stops
//   MAX_TILT_DEGREES short of straight down and up and never goes upside down
//   (tiltBy). A camera already past that, as a saved camera or a fly-to can
//   leave it, is not snapped by a drag: it may move back toward the band, never
//   further out. Saved cameras, flights and set() write angles as given.
// - A rotate that starts on a light, prop or mesh turns around that world
//   point, which keeps its screen position (orbitBy); on empty space it turns
//   around the orbit focus when there is one (setOrbitFocus: the spot a
//   double-click glided to), else the orbit centre. pointAt is asked once per
//   press, per touch rotate start and per trackpad swipe stream, never per
//   move. A Safari twist always turns around the orbit centre. set(), a pan
//   that moves, a pinch and a zoom drop the focus.
// - Wheel (classifyWheel tells the devices apart): a mouse wheel zooms toward
//   the pointer, 10% per notch by default; a trackpad two-finger swipe orbits; a pinch
//   (ctrl + wheel in Chrome and Firefox, gesture events in Safari, two
//   fingers on touch) zooms toward the pointer.
// - Flat (a 2D layout): nothing turns the view. A left drag and a one-finger
//   touch pan as a right drag does (pressMode, oneFingerMode), a trackpad
//   swipe pans as a Shift + swipe does, and a Safari twist does nothing. Zoom
//   and double-clicks are as above.
// A press that moves less than DRAG_SLOP_PX is a click and leaves the camera
// alone. Two left clicks (not Ctrl-clicks, which are a Mac's right click) or
// two taps close together call onDoubleClick, unless onClick took either.
//
// Animation (src/web/flyto.ts CameraFlight) writes through setAnimated() and
// listens with addInterruptListener(): any press, touch or Safari gesture on
// the element, the first event of a wheel stream, and any set(), interrupt it.
// A wheel stream that was already running when a double-click, set() or
// setAnimated() happened is dead: its later events (macOS momentum after the
// fingers lift) are swallowed until a gap ends it, so they neither stop a
// fly-to nor move the camera once it lands. A press that starts no fly-to
// leaves the stream running.
export class OrbitController {
  onChange: (() => void) | null = null;
  // A left double-click or a double tap, in client coordinates.
  onDoubleClick: ((clientX: number, clientY: number) => void) | null = null;
  // Each left click or tap that did not become a drag, before the double-click
  // test, in client coordinates. Returning true takes the click: it does not
  // count toward a double-click (the player aims a flood with it).
  onClick: ((clientX: number, clientY: number) => boolean) | null = null;
  // The world position of the light, prop or mesh drawn at a client position,
  // or null for empty space. Set by the player from its Picker; null means every press
  // is on empty space.
  pointAt: ((clientX: number, clientY: number) => Vec3 | null) | null = null;
  // A 2D layout: every gesture that would turn the view pans it or does
  // nothing (see above). The player sets it for each show it loads; a press
  // already under way keeps what it started as.
  flat = false;

  private cam: LayoutCamera;
  // The world point a pan keeps under the cursor, and the one a rotate turns
  // around (null: the orbit centre), both fixed when the press starts.
  private grab: Vec3 | null = null;
  private pivot: Vec3 | null = null;
  // What a rotate on empty space turns around instead of the orbit centre
  // (setOrbitFocus), or null.
  private focus: Vec3 | null = null;
  private el: HTMLElement | null = null;
  private mode: DragMode = 'none';
  private pointerId = -1;
  private pressButton = -1;
  private dragging = false;
  private downX = 0;
  private downY = 0;
  private lastX = 0;
  private lastY = 0;

  private readonly touches = new Map<number, TouchPoint>();
  private touchMode: TouchMode = 'none';
  private touchTap = false;
  private pinchDistance = 0;
  private pinchX = 0;
  private pinchY = 0;

  // The last click or tap that could start a double-click.
  private tapTime = -Infinity;
  private tapX = 0;
  private tapY = 0;
  private tapTouch = false;

  // The current wheel stream: when its last event came, the ctrlKey it was
  // started with, the device it was classified as (null until an event that
  // moves), whether a double-click, set() or setAnimated() has killed it, and the
  // pivot of its orbit (asked of pointAt once, at its first orbit event).
  private wheelLast = -Infinity;
  private wheelCtrl = false;
  private wheelDevice: WheelDevice | null = null;
  private wheelDead = false;
  // The device the last classified stream was, kept across streams and
  // detach; null until one is seen. A ctrl + wheel in pixels is a pinch
  // whatever it is classed as, so it does not change this.
  private lastDevice: WheelDevice | null = null;
  private orbitPivot: Vec3 | null = null;
  private orbitPivotSet = false;

  // Safari gestures: the last cumulative scale and rotation, and whether this
  // browser has sent one (it then pinches
  // through gestures, and its ctrl + wheel for the same pinch is ignored).
  private gestureScale = 1;
  private gestureRotation = 0;
  private twistLive = false;
  private sawGesture = false;
  // The last pointer position over the element, for a gesture event that
  // carries none.
  private hoverX = NaN;
  private hoverY = NaN;

  private readonly interruptListeners = new Set<() => void>();

  // The gesture speeds in use (setRates).
  private rate: CameraRates = { ...DEFAULT_CAMERA_RATES };

  private readonly onPointerDown = (e: PointerEvent): void => this.pointerDown(e);
  private readonly onPointerMove = (e: PointerEvent): void => this.pointerMove(e);
  private readonly onPointerUp = (e: PointerEvent): void => this.pointerUp(e);
  private readonly onWheel = (e: WheelEvent): void => this.wheel(e);
  private readonly onContextMenu = (e: Event): void => e.preventDefault();
  private readonly onGestureStart = (e: Event): void => this.gestureStart(e as GestureLikeEvent);
  private readonly onGestureChange = (e: Event): void => this.gestureChange(e as GestureLikeEvent);
  private readonly onGestureEnd = (e: Event): void => e.preventDefault();

  constructor(start: LayoutCamera) {
    this.cam = cloneCamera(start);
  }

  attach(el: HTMLElement): void {
    if (this.el) this.detach();
    this.el = el;
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointermove', this.onPointerMove);
    el.addEventListener('pointerup', this.onPointerUp);
    el.addEventListener('pointercancel', this.onPointerUp);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', this.onContextMenu);
    el.addEventListener('gesturestart', this.onGestureStart, { passive: false });
    el.addEventListener('gesturechange', this.onGestureChange, { passive: false });
    el.addEventListener('gestureend', this.onGestureEnd, { passive: false });
    if (!el.style.touchAction) el.style.touchAction = 'none';
  }

  detach(): void {
    const el = this.el;
    if (!el) return;
    this.mode = 'none';
    this.dragging = false;
    if (this.pointerId >= 0 && el.hasPointerCapture(this.pointerId)) el.releasePointerCapture(this.pointerId);
    this.pointerId = -1;
    for (const id of this.touches.keys()) if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
    this.touches.clear();
    this.touchMode = 'none';
    this.tapTime = -Infinity;
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('pointermove', this.onPointerMove);
    el.removeEventListener('pointerup', this.onPointerUp);
    el.removeEventListener('pointercancel', this.onPointerUp);
    el.removeEventListener('wheel', this.onWheel);
    el.removeEventListener('contextmenu', this.onContextMenu);
    el.removeEventListener('gesturestart', this.onGestureStart);
    el.removeEventListener('gesturechange', this.onGestureChange);
    el.removeEventListener('gestureend', this.onGestureEnd);
    this.wheelLast = -Infinity;
    this.wheelDevice = null;
    this.killWheelStream();
    this.el = null;
  }

  current(): LayoutCamera {
    return cloneCamera(this.cam);
  }

  // Replace the camera (e.g. the user picked a saved viewpoint). Interrupts any
  // animation.
  set(cam: LayoutCamera): void {
    this.interrupt();
    this.cam = cloneCamera(cam);
    this.focus = null;
    this.killWheelStream();
    this.changed();
  }

  // The world point a rotate that presses on nothing turns around, in place
  // of the orbit centre; null drops it. Moves nothing.
  setOrbitFocus(point: Vec3 | null): void {
    this.focus = point ? [point[0], point[1], point[2]] : null;
  }

  get orbitFocus(): Vec3 | null {
    return this.focus ? [this.focus[0], this.focus[1], this.focus[2]] : null;
  }

  // One step of an animation: replaces the camera without interrupting. A
  // wheel stream already running (momentum) is killed, so it cannot stop or
  // move the animation.
  setAnimated(cam: LayoutCamera): void {
    this.cam = cloneCamera(cam);
    this.killWheelStream();
    this.changed();
  }

  // The gesture speeds in use, a copy.
  get rates(): CameraRates {
    return { ...this.rate };
  }

  // Changes gesture speeds; the next event uses them, also in the middle of a
  // drag or a wheel stream. A rate that is missing, not finite, not above 0, or
  // a notch zoom not below 1, keeps its current value. Moves nothing, so it
  // neither interrupts an animation nor calls onChange.
  setRates(changes: Partial<CameraRates>): void {
    const next = { ...this.rate };
    for (const key of Object.keys(DEFAULT_CAMERA_RATES) as (keyof CameraRates)[]) {
      const v = changes[key];
      if (usableRate(key, v)) next[key] = v;
    }
    this.rate = next;
  }

  // The wheel device last detected (classifyWheel), or null before any wheel
  // or two-finger swipe, for the shortcut sheet to show.
  get lastWheelDevice(): WheelDevice | null {
    return this.lastDevice;
  }

  // True while a mouse button or a finger is down on the element.
  get busy(): boolean {
    return this.mode !== 'none' || this.touches.size > 0;
  }

  // fn runs when user input or set() should stop an animation. Returns the
  // function that removes it.
  addInterruptListener(fn: () => void): () => void {
    this.interruptListeners.add(fn);
    return () => {
      this.interruptListeners.delete(fn);
    };
  }

  private interrupt(): void {
    for (const fn of this.interruptListeners) fn();
  }

  // The rest of the current wheel stream is ignored, and its pivot is dropped
  // (the camera it was found for is gone).
  private killWheelStream(): void {
    this.wheelDead = true;
    this.orbitPivot = null;
    this.orbitPivotSet = false;
  }

  // The element's size as the projection's aspect and the NDC of a client
  // position, or null while the element has no size or the position is unknown.
  private ndcAt(clientX: number, clientY: number): { nx: number; ny: number; p0: number; p5: number } | null {
    const el = this.el;
    if (!el || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0) || !(r.height > 0)) return null;
    const proj = projectionMatrix(r.width, r.height);
    return { nx: ((clientX - r.left) / r.width) * 2 - 1, ny: 1 - ((clientY - r.top) / r.height) * 2, p0: proj[0], p5: proj[5] };
  }

  // Starts a grab pan at a client position: asks pointAt once; with no hit the
  // grabbed point is the one under the position at the orbit centre's depth.
  private startGrab(clientX: number, clientY: number): void {
    const hit = this.pointAt ? this.pointAt(clientX, clientY) : null;
    if (hit) {
      this.grab = [hit[0], hit[1], hit[2]];
      return;
    }
    const g = this.ndcAt(clientX, clientY);
    this.grab = g ? worldAtDepth(this.cam, g.nx, g.ny, eyeDepth(this.cam), g.p0, g.p5) : null;
  }

  // Draws the grabbed point at a client position.
  private grabTo(clientX: number, clientY: number): void {
    this.focus = null;
    const g = this.ndcAt(clientX, clientY);
    if (this.grab && g) grabPan(this.cam, this.grab, g.nx, g.ny, g.p0, g.p5);
  }

  // What a rotate pressed at a client position turns around: the point
  // pointAt finds there, else the orbit focus, else null (the orbit centre).
  private rotatePivot(clientX: number, clientY: number): Vec3 | null {
    const hit = this.pointAt ? this.pointAt(clientX, clientY) : null;
    if (hit) return [hit[0], hit[1], hit[2]];
    return this.focus ? [this.focus[0], this.focus[1], this.focus[2]] : null;
  }

  // Starts a rotate at a client position: asks pointAt once.
  private startRotate(clientX: number, clientY: number): void {
    this.pivot = this.rotatePivot(clientX, clientY);
  }

  // Starts what one finger does (touchMode, already set): a rotate, or a
  // grab pan.
  private startOneFinger(clientX: number, clientY: number): void {
    if (this.touchMode === 'pan') this.startGrab(clientX, clientY);
    else this.startRotate(clientX, clientY);
  }

  private changed(): void {
    if (this.onChange) this.onChange();
  }

  // A click or tap that did not become a drag. The second within
  // DOUBLE_CLICK_MS and the slop of the first is a double-click.
  private tap(x: number, y: number, time: number, touch: boolean): void {
    // A click taken by onClick (aiming a flood) is never half of a double-click.
    if (this.onClick?.(x, y) === true) {
      this.tapTime = -Infinity;
      return;
    }
    const slop = touch ? DOUBLE_TAP_SLOP_PX : DOUBLE_CLICK_SLOP_PX;
    if (touch === this.tapTouch && time - this.tapTime <= DOUBLE_CLICK_MS && Math.hypot(x - this.tapX, y - this.tapY) <= slop) {
      this.tapTime = -Infinity; // a third click starts a new pair
      // A double-click may start a fly-to, so momentum already coming must
      // not stop or move it.
      this.killWheelStream();
      if (this.onDoubleClick) this.onDoubleClick(x, y);
      return;
    }
    this.tapTime = time;
    this.tapX = x;
    this.tapY = y;
    this.tapTouch = touch;
  }

  private pointerDown(e: PointerEvent): void {
    if (!this.el) return;
    if (e.pointerType === 'touch') {
      this.touchDown(e);
      return;
    }
    if (this.mode !== 'none') return;
    const mode = pressMode(e.button, e.shiftKey, e.ctrlKey, this.flat);
    if (mode === 'none') return;
    e.preventDefault();
    this.interrupt();
    this.mode = mode;
    // A Ctrl-click counts as the right button: it never starts a double-click.
    this.pressButton = e.button === 0 && e.ctrlKey ? 2 : e.button;
    this.dragging = false;
    this.pointerId = e.pointerId;
    this.el.setPointerCapture(e.pointerId);
    this.downX = this.lastX = e.clientX;
    this.downY = this.lastY = e.clientY;
    if (mode === 'rotate') this.startRotate(e.clientX, e.clientY);
    else this.startGrab(e.clientX, e.clientY);
  }

  private pointerMove(e: PointerEvent): void {
    this.hoverX = e.clientX;
    this.hoverY = e.clientY;
    if (this.touches.has(e.pointerId)) {
      this.touchMove(e);
      return;
    }
    if (this.mode === 'none' || e.pointerId !== this.pointerId) return;
    if (!this.dragging) {
      if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) < DRAG_SLOP_PX) return;
      this.dragging = true;
    }
    if (this.mode === 'rotate') {
      orbitBy(this.cam, (e.clientY - this.lastY) * this.rate.degreesPerPx, (e.clientX - this.lastX) * this.rate.degreesPerPx, this.pivot);
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    } else {
      this.grabTo(e.clientX, e.clientY);
    }
    this.changed();
  }

  private pointerUp(e: PointerEvent): void {
    if (this.touches.has(e.pointerId)) {
      this.touchUp(e);
      return;
    }
    if (this.mode === 'none' || e.pointerId !== this.pointerId) return;
    const dragged = this.dragging;
    this.mode = 'none';
    this.dragging = false;
    if (this.el && this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
    this.pointerId = -1;
    if (dragged) {
      this.tapTime = -Infinity;
      this.changed();
    } else if (e.type === 'pointerup' && this.pressButton === 0) {
      this.tap(e.clientX, e.clientY, e.timeStamp, false);
    }
  }

  // ---------------------------------------------------------------- touch

  // The first two fingers down, in the order they landed.
  private firstTwo(): [TouchPoint, TouchPoint] | null {
    let a: TouchPoint | null = null;
    for (const t of this.touches.values()) {
      if (!a) a = t;
      else return [a, t];
    }
    return null;
  }

  private startPinch(): void {
    const two = this.firstTwo();
    if (!two) return;
    const [a, b] = two;
    this.pinchDistance = Math.hypot(b.x - a.x, b.y - a.y);
    this.pinchX = (a.x + b.x) / 2;
    this.pinchY = (a.y + b.y) / 2;
    this.startGrab(this.pinchX, this.pinchY);
  }

  private touchDown(e: PointerEvent): void {
    if (!this.el) return;
    e.preventDefault();
    this.interrupt();
    this.el.setPointerCapture(e.pointerId);
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touches.size === 1) {
      this.touchMode = oneFingerMode(this.flat);
      this.dragging = false;
      this.touchTap = true;
      this.downX = this.lastX = e.clientX;
      this.downY = this.lastY = e.clientY;
      this.startOneFinger(e.clientX, e.clientY);
    } else if (this.touches.size === 2) {
      this.touchMode = 'pinch';
      this.dragging = false;
      this.touchTap = false;
      this.tapTime = -Infinity;
      this.startPinch();
    }
  }

  private touchMove(e: PointerEvent): void {
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    t.x = e.clientX;
    t.y = e.clientY;
    if (this.touchMode === 'rotate' || this.touchMode === 'pan') {
      if (!this.dragging) {
        if (Math.hypot(t.x - this.downX, t.y - this.downY) < DRAG_SLOP_PX) return;
        this.dragging = true;
        this.touchTap = false;
      }
      if (this.touchMode === 'pan') this.grabTo(t.x, t.y);
      else orbitBy(this.cam, (t.y - this.lastY) * this.rate.degreesPerPx, (t.x - this.lastX) * this.rate.degreesPerPx, this.pivot);
      this.lastX = t.x;
      this.lastY = t.y;
      this.changed();
    } else if (this.touchMode === 'pinch') {
      const two = this.firstTwo();
      if (!two) return;
      const [a, b] = two;
      if (t !== a && t !== b) return;
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      pinchZoom(this.cam, this.pinchDistance, dist);
      this.grabTo(mx, my);
      if (dist > 0) this.pinchDistance = dist;
      this.pinchX = mx;
      this.pinchY = my;
      this.changed();
    }
  }

  private touchUp(e: PointerEvent): void {
    if (!this.touches.delete(e.pointerId)) return;
    if (this.el && this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
    if (this.touchMode === 'rotate' || this.touchMode === 'pan') {
      const dragged = this.dragging;
      if (dragged) this.changed();
      this.touchMode = 'none';
      this.dragging = false;
      if (!dragged && this.touchTap && e.type === 'pointerup') this.tap(e.clientX, e.clientY, e.timeStamp, true);
      return;
    }
    if (this.touchMode === 'pinch') {
      if (this.touches.size >= 2) {
        this.startPinch();
      } else if (this.touches.size === 1) {
        // The finger left on the glass rotates (or pans) from where it is
        // now, so the view does not jump.
        const rest = this.touches.values().next().value as TouchPoint;
        this.touchMode = oneFingerMode(this.flat);
        this.dragging = false;
        this.touchTap = false;
        this.downX = this.lastX = rest.x;
        this.downY = this.lastY = rest.y;
        this.startOneFinger(rest.x, rest.y);
      } else {
        this.touchMode = 'none';
      }
    }
  }

  // ---------------------------------------------------------------- wheel and trackpad

  // A two-finger swipe, as finger motion in CSS pixels, turns the angles by
  // fractions of a degree around the stream's pivot. False when nothing moved.
  private orbit(dx: number, dy: number, clientX: number, clientY: number): boolean {
    if (dx === 0 && dy === 0) return false;
    if (!this.orbitPivotSet) {
      this.orbitPivotSet = true;
      this.orbitPivot = this.rotatePivot(clientX, clientY);
    }
    orbitBy(this.cam, dy / this.rate.orbitPxPerDegree, dx / this.rate.orbitPxPerDegree, this.orbitPivot);
    return true;
  }

  // Zoom by k toward the point under (clientX, clientY); toward the centre
  // when the position or the element's size is unknown.
  private zoomToward(k: number, clientX: number, clientY: number): void {
    if (!this.el) return;
    this.focus = null;
    const g = this.ndcAt(clientX, clientY);
    if (!g) {
      zoomAt(this.cam, k, 0, 0, 1, 1);
      return;
    }
    zoomAt(this.cam, k, g.nx, g.ny, g.p0, g.p5);
  }

  // A shift + wheel or shift + swipe pan: the delta is cursor pixels moved.
  private panPixelsBy(dxPx: number, dyPx: number): boolean {
    const el = this.el;
    if (!el) return false;
    this.focus = null;
    const r = el.getBoundingClientRect();
    return panPixels(this.cam, dxPx, dyPx, r.width, r.height);
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    const t = e.timeStamp;
    // A gap, or the ctrl key changing (a pinch after a swipe), starts a new
    // stream: it is classified afresh and stops an animation. A dead stream
    // only ends at a gap: ctrl pressed during momentum (a ctrl-click on a Mac)
    // must not revive it and stop the fly-to it was killed for. The cost is
    // that a pinch begun with no pause after killed momentum waits for one.
    const gap = !(t - this.wheelLast <= WHEEL_STREAM_GAP_MS);
    if (gap || (!this.wheelDead && e.ctrlKey !== this.wheelCtrl)) {
      this.wheelCtrl = e.ctrlKey;
      this.wheelDevice = null;
      this.wheelDead = false;
      this.orbitPivot = null;
      this.orbitPivotSet = false;
      this.interrupt();
    }
    this.wheelLast = t;
    if (this.wheelDead) return;
    if (this.mode === 'pan') return; // m_wheel_down: xLights ignores the wheel while panning
    // deltaMode is read before the deltas: MDN warns that some browsers change
    // the deltas' units by whether the page has read deltaMode.
    const legacy = e as WheelEvent & { wheelDeltaX?: number; wheelDeltaY?: number };
    const s: WheelSample = { deltaMode: e.deltaMode, deltaX: e.deltaX, deltaY: e.deltaY, wheelDeltaX: legacy.wheelDeltaX, wheelDeltaY: legacy.wheelDeltaY };
    if (s.deltaX === 0 && s.deltaY === 0) return;
    if (!this.wheelDevice) {
      this.wheelDevice = classifyWheel(s);
      if (!e.ctrlKey || s.deltaMode !== 0) this.lastDevice = this.wheelDevice;
    }
    const mouse = this.wheelDevice === 'mouse';
    if (e.ctrlKey) {
      // A pixel-mode ctrl + wheel is a pinch, whatever the stream was classed
      // as: on a Mac, ctrl + a mouse wheel goes to the system's screen zoom,
      // and a pinch whose first event looked like a notch zoomed 10% an event,
      // where PINCH_GAIN never reached it. Line or page mode is a real wheel.
      if (mouse && s.deltaMode !== 0) {
        this.zoomToward(Math.pow(this.rate.notchZoom, -wheelNotches(s)), e.clientX, e.clientY);
      } else {
        // Safari pinches through gesture events; a ctrl + wheel it sends for
        // the same pinch would zoom twice.
        if (this.sawGesture) return;
        // Fingers apart: deltaY < 0, closer.
        const x = Math.max(-0.7, Math.min(0.7, s.deltaY / PINCH_PX_PER_E)) * this.rate.pinchGain;
        this.zoomToward(Math.exp(x), e.clientX, e.clientY);
      }
    } else if (e.shiftKey) {
      if (mouse) {
        // port of src-ui-wx/layout/ModelPreview.cpp:673 ModelPreview::mouseWheelMoved (3D, shift)
        const horizontal = e.deltaY === 0 && e.deltaX !== 0;
        const rotation = horizontal ? wheelRotation(e, 'x') : wheelRotation(e, 'y');
        if (rotation === 0) return;
        let newX = horizontal ? -rotation : 0;
        let newY = horizontal ? 0 : rotation;
        if (Math.abs(rotation) >= WX_WHEEL_DELTA) {
          newX /= 4;
          newY /= 4;
        }
        if (!this.panPixelsBy(newX, newY)) return;
      } else {
        // The browser reports scroll, the opposite of the fingers' motion
        // (natural scrolling moves the page with them); pan follows the
        // fingers as a middle drag follows the mouse.
        if (!this.panPixelsBy(-s.deltaX, -s.deltaY)) return;
      }
    } else if (mouse) {
      const n = wheelNotches(s);
      if (n === 0) return;
      this.zoomToward(Math.pow(this.rate.notchZoom, -n), e.clientX, e.clientY);
    } else {
      // Not while a mouse drag or a touch is moving the same camera.
      if (this.mode !== 'none' || this.touches.size > 0) return;
      if (this.flat) {
        // A flat view does not turn: the swipe pans, as with Shift.
        if (!this.panPixelsBy(-s.deltaX, -s.deltaY)) return;
      } else if (!this.orbit(-s.deltaX, -s.deltaY, e.clientX, e.clientY)) return;
    }
    this.changed();
  }

  // ---------------------------------------------------------------- Safari gestures
  //
  // Safari on a Mac sends gesturestart / gesturechange / gestureend for a
  // trackpad pinch or twist. Each is cancelled so the page does not zoom. On a
  // touch screen (iPad) the same fingers also arrive as touch pointers, which
  // the touch code above handles, so gestures are ignored while a touch is
  // down.

  private gestureStart(e: GestureLikeEvent): void {
    e.preventDefault();
    this.sawGesture = true;
    this.gestureScale = 1;
    this.gestureRotation = 0;
    this.twistLive = false;
    if (!this.el || this.touches.size > 0) return;
    this.interrupt();
  }

  private gestureChange(e: GestureLikeEvent): void {
    e.preventDefault();
    if (!this.el) return;
    const scale = e.scale;
    const rotation = e.rotation;
    if (this.mode !== 'none' || this.touches.size > 0) {
      // Blocked by a held button or a touch: keep up with the fingers, so the
      // gesture resumes from where they are instead of jumping by everything
      // that happened meanwhile.
      if (scale > 0 && Number.isFinite(scale)) this.gestureScale = scale;
      if (this.twistLive && Number.isFinite(rotation)) this.gestureRotation = rotation;
      return;
    }
    let moved = false;
    if (scale > 0 && Number.isFinite(scale)) {
      if (scale !== this.gestureScale) {
        const x = Number.isFinite(e.clientX) ? (e.clientX as number) : this.hoverX;
        const y = Number.isFinite(e.clientY) ? (e.clientY as number) : this.hoverY;
        this.zoomToward(Math.pow(this.gestureScale / scale, this.rate.pinchGain), x, y);
        moved = true;
      }
      this.gestureScale = scale;
    }
    // A flat view does not turn, so a twist does nothing there.
    if (!this.flat && Number.isFinite(rotation)) {
      // A pinch always twists a little; the twist only turns the scene once it
      // passes TWIST_START_DEGREES, and then from where it is, so it does not jump.
      if (!this.twistLive && Math.abs(rotation) >= TWIST_START_DEGREES) {
        this.twistLive = true;
        this.gestureRotation = rotation;
      }
      if (this.twistLive) {
        // Clockwise fingers (rotation up) turn the scene clockwise as seen
        // from above, which is angleY down.
        const deg = -(rotation - this.gestureRotation);
        this.gestureRotation = rotation;
        if (deg !== 0) {
          orbitBy(this.cam, 0, deg, null);
          moved = true;
        }
      }
    }
    if (moved) this.changed();
  }
}
