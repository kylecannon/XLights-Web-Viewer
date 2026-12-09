// The xLights 3D house-preview camera: view and projection matrices built the
// way ModelPreview::StartDrawing builds them, and a mouse controller that moves
// the camera the way ModelPreview's mouse handlers do. Trackpad gestures (two
// finger orbit, pinch to the pointer, Safari's twist) and the wheel's zoom to
// the pointer are this viewer's own: xLights has none of them.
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
  return mat4Perspective(radians(45), aspect, 1, 200000);
}

// The 3D preview camera for a saved viewpoint. xLights uses this path only for
// is_3d cameras; 2D viewpoints (an ortho projection over the virtual canvas)
// are not ported, and this returns the 3D matrices for them too.
export function cameraMatrices(cam: LayoutCamera, widthPx: number, heightPx: number): { view: Float64Array; proj: Float64Array } {
  return { view: viewMatrix(cam), proj: projectionMatrix(widthPx, heightPx) };
}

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

// C++ int conversion and int division truncate toward zero.
function cInt(v: number): number {
  return Math.trunc(v);
}

// State of ModelPreview::SetCameraView: the latched angles and last offsets are
// C++ ints (ModelPreview.h _cameraView_latched_x etc.).
export interface RotateState {
  latchedX: number;
  latchedY: number;
  lastOffsetX: number;
  lastOffsetY: number;
}

// port of src-ui-wx/layout/ModelPreview.cpp:1680 ModelPreview::SetCameraView (reset branch)
export function rotateReset(cam: LayoutCamera): RotateState {
  return { latchedX: cInt(cam.angleX), latchedY: cInt(cam.angleY), lastOffsetX: 0, lastOffsetY: 0 };
}

// port of src-ui-wx/layout/ModelPreview.cpp:1680 ModelPreview::SetCameraView (latch == false)
// camerax/cameray are the mouse offsets since the button went down, in window
// (logical) pixels. Mutates cam and st.
export function rotateDrag(cam: LayoutCamera, st: RotateState, camerax: number, cameray: number): void {
  const offX = cInt(cInt(cameray) / 2);
  const offY = cInt(cInt(camerax) / 2);
  cam.angleX = wrapAngle(st.latchedX + offX);
  cam.angleY = wrapAngle(st.latchedY + offY);
  st.lastOffsetX = offX;
  st.lastOffsetY = offY;
}

// port of src-ui-wx/layout/ModelPreview.cpp:1680 ModelPreview::SetCameraView (latch == true)
export function rotateLatch(cam: LayoutCamera, st: RotateState): void {
  cam.angleX = wrapAngle(st.latchedX + st.lastOffsetX);
  cam.angleY = wrapAngle(st.latchedY + st.lastOffsetY);
  st.latchedX = cInt(cam.angleX);
  st.latchedY = cInt(cam.angleY);
  st.lastOffsetX = 0;
  st.lastOffsetY = 0;
}

// port of src-ui-wx/layout/ModelPreview.cpp:1739 ModelPreview::SetZoomDelta (3D branch)
export function zoomDelta(cam: LayoutCamera, delta: number): void {
  cam.zoom = f32(f32(cam.zoom) * f32(1 + delta));
}

// port of src-ui-wx/layout/ModelPreview.cpp:399 ModelPreview::mouseMoved (m_wheel_down, 3D branch)
// and the identical block in src-ui-wx/layout/ModelPreview.cpp:673 mouseWheelMoved (shift-wheel).
// newX/newY are the mouse deltas; the result is added to the pan (ModelPreview::SetPan).
// mouseMoved negates delta_y when "!upside_down_view && is3d", mouseWheelMoved
// when "!upside_down_view"; for a 3D preview the two are the same.
export function panDelta(cam: LayoutCamera, newX: number, newY: number): Vec3 {
  const angleX = f32(radians(cam.angleX));
  const angleY = f32(radians(cam.angleY));
  let deltaX = 0;
  let deltaY = 0;
  let deltaZ = 0;
  const topView = angleX > radians(45) && angleX < radians(135);
  const bottomView = angleX > radians(225) && angleX < radians(315);
  const upsideDownView = angleX >= radians(135) && angleX <= radians(225);
  if (topView) {
    deltaX = newX * Math.cos(angleY) - newY * Math.sin(angleY);
    deltaZ = newY * Math.cos(angleY) + newX * Math.sin(angleY);
  } else if (bottomView) {
    deltaX = -newX * Math.sin(angleY) - newY * Math.cos(angleY);
    deltaZ = newY * Math.sin(angleY) - newX * Math.cos(angleY);
  } else {
    deltaX = newX * Math.cos(angleY);
    deltaY = newY;
    deltaZ = newX * Math.sin(angleY);
    if (!upsideDownView) deltaY *= -1;
  }
  const k = f32(cam.zoom) * 2;
  return [deltaX * k, deltaY * k, deltaZ * k];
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
// Two-finger swipe orbit: degrees per CSS pixel of scroll delta.
export const ORBIT_PX_PER_DEGREE = 4;
// A Safari twist turns the scene only once the fingers have turned this far.
export const TWIST_START_DEGREES = 6;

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

type DragMode = 'none' | 'rotate' | 'pan';
type TouchMode = 'none' | 'rotate' | 'pinch';

interface TouchPoint {
  x: number;
  y: number;
}

// Mouse and touch control of a 3D camera, following ModelPreview:
// - left drag rotates (angleX from vertical motion, angleY from horizontal,
//   half a degree per pixel, latched to whole degrees on release);
// - middle drag pans (xLights), and so do right drag and shift + left drag;
// - touch: one finger rotates as a left drag does, two fingers pinch to zoom
//   and move together to pan (as a middle drag does).
// The wheel and trackpad are this viewer's own, as a Mac 3D viewer does them
// (classifyWheel tells the devices apart):
// - mouse wheel: zooms toward the point under the pointer, 10% per notch;
//   shift + wheel pans;
// - trackpad two-finger swipe: orbits, following the fingers (angleY from
//   horizontal, angleX from vertical, ORBIT_PX_PER_DEGREE, whole-degree
//   latching as the drag does); shift + swipe pans with the fingers;
// - pinch (ctrl + wheel in Chrome and Firefox, gesture events in Safari):
//   zooms toward the pointer; Safari's two-finger twist turns angleY.
// A press that moves less than DRAG_SLOP_PX is a click and leaves the camera
// alone. Two left clicks or two taps close together call onDoubleClick.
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

  private cam: LayoutCamera;
  private rot: RotateState;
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
  // orbit pixels not yet turned into a whole degree.
  private wheelLast = -Infinity;
  private wheelCtrl = false;
  private wheelDevice: WheelDevice | null = null;
  private wheelDead = false;
  private orbitRestX = 0;
  private orbitRestY = 0;

  // Safari gestures: the last cumulative scale and rotation, the twist not
  // yet a whole degree, and whether this browser has sent one (it then pinches
  // through gestures, and its ctrl + wheel for the same pinch is ignored).
  private gestureScale = 1;
  private gestureRotation = 0;
  private twistRest = 0;
  private twistLive = false;
  private sawGesture = false;
  // The last pointer position over the element, for a gesture event that
  // carries none.
  private hoverX = NaN;
  private hoverY = NaN;

  private readonly interruptListeners = new Set<() => void>();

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
    // ModelPreview's constructor calls SetCameraView(0, 0, false, true).
    this.rot = rotateReset(this.cam);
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
    if ((this.mode === 'rotate' || this.touchMode === 'rotate') && this.dragging) rotateLatch(this.cam, this.rot);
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
    this.rot = rotateReset(this.cam);
    this.killWheelStream();
    this.changed();
  }

  // One step of an animation: replaces the camera without interrupting. A
  // wheel stream already running (momentum) is killed, so it cannot stop or
  // move the animation.
  setAnimated(cam: LayoutCamera): void {
    this.cam = cloneCamera(cam);
    this.rot = rotateReset(this.cam);
    this.killWheelStream();
    this.changed();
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

  // The rest of the current wheel stream is ignored, and the orbit and twist
  // remainders are dropped (the angles they were relative to are gone).
  private killWheelStream(): void {
    this.wheelDead = true;
    this.orbitRestX = 0;
    this.orbitRestY = 0;
    this.twistRest = 0;
  }

  private changed(): void {
    if (this.onChange) this.onChange();
  }

  // A click or tap that did not become a drag. The second within
  // DOUBLE_CLICK_MS and the slop of the first is a double-click.
  private tap(x: number, y: number, time: number, touch: boolean): void {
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
    let mode: DragMode = 'none';
    if (e.button === 0) mode = e.shiftKey ? 'pan' : 'rotate';
    else if (e.button === 1 || e.button === 2) mode = 'pan';
    if (mode === 'none') return;
    e.preventDefault();
    this.interrupt();
    this.mode = mode;
    this.pressButton = e.button;
    this.dragging = false;
    this.pointerId = e.pointerId;
    this.el.setPointerCapture(e.pointerId);
    this.downX = this.lastX = e.clientX;
    this.downY = this.lastY = e.clientY;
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
      // ModelPreview::mouseMoved: the delta is from the button-down point.
      rotateDrag(this.cam, this.rot, Math.round(e.clientX - this.downX), Math.round(e.clientY - this.downY));
    } else {
      const d = panDelta(this.cam, e.clientX - this.lastX, e.clientY - this.lastY);
      applyPan(this.cam, d);
      this.lastX = e.clientX;
      this.lastY = e.clientY;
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
    if (this.mode === 'rotate' && dragged) rotateLatch(this.cam, this.rot);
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
  }

  private touchDown(e: PointerEvent): void {
    if (!this.el) return;
    e.preventDefault();
    this.interrupt();
    this.el.setPointerCapture(e.pointerId);
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touches.size === 1) {
      this.touchMode = 'rotate';
      this.dragging = false;
      this.touchTap = true;
      this.downX = e.clientX;
      this.downY = e.clientY;
    } else if (this.touches.size === 2) {
      if (this.touchMode === 'rotate' && this.dragging) {
        rotateLatch(this.cam, this.rot);
        this.changed();
      }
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
    if (this.touchMode === 'rotate') {
      if (!this.dragging) {
        if (Math.hypot(t.x - this.downX, t.y - this.downY) < DRAG_SLOP_PX) return;
        this.dragging = true;
        this.touchTap = false;
      }
      rotateDrag(this.cam, this.rot, Math.round(t.x - this.downX), Math.round(t.y - this.downY));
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
      applyPan(this.cam, panDelta(this.cam, mx - this.pinchX, my - this.pinchY));
      if (dist > 0) this.pinchDistance = dist;
      this.pinchX = mx;
      this.pinchY = my;
      this.changed();
    }
  }

  private touchUp(e: PointerEvent): void {
    if (!this.touches.delete(e.pointerId)) return;
    if (this.el && this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
    if (this.touchMode === 'rotate') {
      const dragged = this.dragging;
      if (dragged) {
        rotateLatch(this.cam, this.rot);
        this.changed();
      }
      this.touchMode = 'none';
      this.dragging = false;
      if (!dragged && this.touchTap && e.type === 'pointerup') this.tap(e.clientX, e.clientY, e.timeStamp, true);
      return;
    }
    if (this.touchMode === 'pinch') {
      if (this.touches.size >= 2) {
        this.startPinch();
      } else if (this.touches.size === 1) {
        // The finger left on the glass rotates from where it is now, so the
        // view does not jump.
        const rest = this.touches.values().next().value as TouchPoint;
        this.touchMode = 'rotate';
        this.dragging = false;
        this.touchTap = false;
        this.downX = rest.x;
        this.downY = rest.y;
      } else {
        this.touchMode = 'none';
      }
    }
  }

  // ---------------------------------------------------------------- wheel and trackpad

  // Whole degrees of turn (angleX from vertical, angleY from horizontal),
  // through the drag's rotateDrag and latched at once, so the angles stay
  // whole degrees, wrap once and a later drag starts from them without a jump.
  // A fast flick can be more than a turn in one event; wrapAngle only wraps
  // once, so whole turns are dropped first.
  private turn(degX: number, degY: number): void {
    rotateDrag(this.cam, this.rot, (degY % 360) * 2, (degX % 360) * 2);
    rotateLatch(this.cam, this.rot);
  }

  // A two-finger swipe, as finger motion in CSS pixels. Sub-degree motion is
  // kept for the next event. False when the angles did not change.
  private orbit(dx: number, dy: number): boolean {
    this.orbitRestX += dx;
    this.orbitRestY += dy;
    const degY = Math.trunc(this.orbitRestX / ORBIT_PX_PER_DEGREE);
    const degX = Math.trunc(this.orbitRestY / ORBIT_PX_PER_DEGREE);
    this.orbitRestX -= degY * ORBIT_PX_PER_DEGREE;
    this.orbitRestY -= degX * ORBIT_PX_PER_DEGREE;
    if (degX === 0 && degY === 0) return false;
    this.turn(degX, degY);
    return true;
  }

  // Zoom by k toward the point under (clientX, clientY); toward the centre
  // when the position or the element's size is unknown.
  private zoomToward(k: number, clientX: number, clientY: number): void {
    const el = this.el;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0) || !(r.height > 0) || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      zoomAt(this.cam, k, 0, 0, 1, 1);
      return;
    }
    const proj = projectionMatrix(r.width, r.height);
    const nx = ((clientX - r.left) / r.width) * 2 - 1;
    const ny = 1 - ((clientY - r.top) / r.height) * 2;
    zoomAt(this.cam, k, nx, ny, proj[0], proj[5]);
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
      this.orbitRestX = 0;
      this.orbitRestY = 0;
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
    if (!this.wheelDevice) this.wheelDevice = classifyWheel(s);
    const mouse = this.wheelDevice === 'mouse';
    if (e.ctrlKey) {
      if (mouse) {
        this.zoomToward(Math.pow(NOTCH_ZOOM, -wheelNotches(s)), e.clientX, e.clientY);
      } else {
        // Safari pinches through gesture events; a ctrl + wheel it sends for
        // the same pinch would zoom twice.
        if (this.sawGesture) return;
        // Fingers apart: deltaY < 0, closer.
        const x = Math.max(-0.7, Math.min(0.7, s.deltaY / PINCH_PX_PER_E));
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
        applyPan(this.cam, panDelta(this.cam, newX, newY));
      } else {
        // The browser reports scroll, the opposite of the fingers' motion
        // (natural scrolling moves the page with them); pan follows the
        // fingers as a middle drag follows the mouse.
        applyPan(this.cam, panDelta(this.cam, -s.deltaX, -s.deltaY));
      }
    } else if (mouse) {
      const n = wheelNotches(s);
      if (n === 0) return;
      this.zoomToward(Math.pow(NOTCH_ZOOM, -n), e.clientX, e.clientY);
    } else {
      // Not while a mouse drag or a touch is rotating the same angles.
      if (this.mode !== 'none' || this.touches.size > 0) return;
      if (!this.orbit(-s.deltaX, -s.deltaY)) return;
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
    this.twistRest = 0;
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
        this.zoomToward(this.gestureScale / scale, x, y);
        moved = true;
      }
      this.gestureScale = scale;
    }
    if (Number.isFinite(rotation)) {
      // A pinch always twists a little; the twist only turns the scene once it
      // passes TWIST_START_DEGREES, and then from where it is, so it does not jump.
      if (!this.twistLive && Math.abs(rotation) >= TWIST_START_DEGREES) {
        this.twistLive = true;
        this.gestureRotation = rotation;
      }
      if (this.twistLive) {
        // Clockwise fingers (rotation up) turn the scene clockwise as seen
        // from above, which is angleY down.
        this.twistRest -= rotation - this.gestureRotation;
        this.gestureRotation = rotation;
        const deg = Math.trunc(this.twistRest);
        if (deg !== 0) {
          this.twistRest -= deg;
          this.turn(0, deg);
          moved = true;
        }
      }
    }
    if (moved) this.changed();
  }
}
