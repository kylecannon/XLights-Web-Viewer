// The xLights 3D house-preview camera: view and projection matrices built the
// way ModelPreview::StartDrawing builds them, and a mouse controller that moves
// the camera the way ModelPreview's mouse handlers do.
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
// - wheel zooms by 10% per notch; ctrl + wheel (a trackpad pinch in browsers)
//   zooms by deltaY / 100, as xLights' trackpad path does;
// - shift + wheel pans;
// - touch: one finger rotates as a left drag does, two fingers pinch to zoom
//   and move together to pan (as a middle drag does).
// A press that moves less than DRAG_SLOP_PX is a click and leaves the camera
// alone. Two left clicks or two taps close together call onDoubleClick.
//
// Animation (src/web/flyto.ts CameraFlight) writes through setAnimated() and
// listens with addInterruptListener(): any press, wheel or touch on the
// element, and any set(), interrupts it.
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

  private readonly interruptListeners = new Set<() => void>();

  private readonly onPointerDown = (e: PointerEvent): void => this.pointerDown(e);
  private readonly onPointerMove = (e: PointerEvent): void => this.pointerMove(e);
  private readonly onPointerUp = (e: PointerEvent): void => this.pointerUp(e);
  private readonly onWheel = (e: WheelEvent): void => this.wheel(e);
  private readonly onContextMenu = (e: Event): void => e.preventDefault();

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
    this.changed();
  }

  // One step of an animation: replaces the camera without interrupting.
  setAnimated(cam: LayoutCamera): void {
    this.cam = cloneCamera(cam);
    this.rot = rotateReset(this.cam);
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

  private changed(): void {
    if (this.onChange) this.onChange();
  }

  // A click or tap that did not become a drag. The second within
  // DOUBLE_CLICK_MS and the slop of the first is a double-click.
  private tap(x: number, y: number, time: number, touch: boolean): void {
    const slop = touch ? DOUBLE_TAP_SLOP_PX : DOUBLE_CLICK_SLOP_PX;
    if (touch === this.tapTouch && time - this.tapTime <= DOUBLE_CLICK_MS && Math.hypot(x - this.tapX, y - this.tapY) <= slop) {
      this.tapTime = -Infinity; // a third click starts a new pair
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

  // port of src-ui-wx/layout/ModelPreview.cpp:673 ModelPreview::mouseWheelMoved (3D)
  // The browser cannot tell a trackpad from a mouse, so the trackpad-only
  // branch (two-finger scroll rotates the camera) is not reproduced.
  private wheel(e: WheelEvent): void {
    e.preventDefault();
    if (this.mode === 'pan') return; // m_wheel_down: xLights ignores the wheel while panning
    this.interrupt();
    const horizontal = e.deltaY === 0 && e.deltaX !== 0;
    const rotation = horizontal ? wheelRotation(e, 'x') : wheelRotation(e, 'y');
    if (rotation === 0) return;
    if (e.shiftKey && !e.ctrlKey) {
      let newX = horizontal ? -rotation : 0;
      let newY = horizontal ? 0 : rotation;
      if (Math.abs(rotation) >= WX_WHEEL_DELTA) {
        newX /= 4;
        newY /= 4;
      }
      applyPan(this.cam, panDelta(this.cam, newX, newY));
    } else if (e.ctrlKey) {
      zoomDelta(this.cam, -rotation / 100);
    } else {
      // xLights: a mouse notch is +-0.1. Browsers deliver trackpad and smooth
      // mice as many small events, so the step scales with the delta and a full
      // notch (~100 px or 120 wx units) still gives 0.1.
      const step = Math.max(-1, Math.min(1, rotation / 100));
      zoomDelta(this.cam, -0.1 * step);
    }
    this.changed();
  }
}
