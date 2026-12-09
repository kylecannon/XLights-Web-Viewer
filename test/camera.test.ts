// Checks the port of xLights' 3D preview camera against values worked out by hand
// from the C++ formula (ViewpointMgr.cpp PreviewCamera::GetViewMatrix and the 3D
// branch of ModelPreview::StartDrawing):
//
//   view = T(1, 1, distance*zoom) * Rx(angleX) * Ry(angleY) * Rz(angleZ) * T(pos + pan)
//   proj = glm::perspective(radians(45), w/h, 1, 200000)
//
// glm::rotate is right-handed: Rx(a) maps (x, y, z) to (x, y cos a - z sin a, y sin a + z cos a),
// Ry(a) maps (x, y, z) to (x cos a + z sin a, y, -x sin a + z cos a).
// The expected numbers below come from that arithmetic, not from src/core/math.ts.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPan,
  cameraChoices,
  cameraMatrices,
  panDelta,
  rotateDrag,
  rotateLatch,
  rotateReset,
  wrapAngle,
  zoomDelta,
} from '../src/web/camera.ts';
import type { LayoutCamera } from '../src/core/layout.ts';
import {
  DOUBLE_CLICK_MS,
  DOUBLE_CLICK_SLOP_PX,
  DOUBLE_TAP_SLOP_PX,
  DRAG_SLOP_PX,
  OrbitController,
  pinchZoom,
} from '../src/web/camera.ts';

type V3 = [number, number, number];

// m * (p, 1), column-major, no divide.
function apply(m: Float64Array, p: V3): [number, number, number, number] {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
    m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15],
  ];
}

function near(actual: number, expected: number, tol: number, what: string): void {
  assert.ok(Math.abs(actual - expected) <= tol, `${what}: got ${actual}, expected ${expected} (tol ${tol})`);
}

function nearVec(actual: ArrayLike<number>, expected: number[], tol: number, what: string): void {
  for (let i = 0; i < expected.length; i++) near(actual[i], expected[i], tol, `${what}[${i}]`);
}

function camera(over: Partial<LayoutCamera>): LayoutCamera {
  return {
    name: 'test',
    is3d: true,
    posX: 0,
    posY: 0,
    posZ: 0,
    angleX: 0,
    angleY: 0,
    angleZ: 0,
    distance: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    panZ: 0,
    zoomCorrX: 0,
    zoomCorrY: 0,
    ...over,
  };
}

// Two invented saved cameras: one looking down at an angle, one straight down.
const OBLIQUE = camera({
  name: 'Oblique',
  angleX: 15,
  angleY: 330,
  distance: -2500,
  zoom: 0.4,
  panX: -100,
  panY: 25,
  panZ: -150,
});
const OVERHEAD = camera({ name: 'Overhead', angleX: 90, angleY: 0, distance: -5000, zoom: 1, panX: -10, panY: -60, panZ: -120 });

// float32 camera fields put the results within ~1e-4 of exact decimal arithmetic.
const TOL = 2e-3;

test('the distance translate is (1, 1, distance*zoom), not (0, 0, ...)', () => {
  const { view } = cameraMatrices(camera({ distance: 0 }), 100, 100);
  nearVec(apply(view, [0, 0, 0]), [1, 1, 0, 1], 0, 'origin');
  const { view: v2 } = cameraMatrices(camera({ distance: -10, zoom: 2 }), 100, 100);
  nearVec(apply(v2, [0, 0, 0]), [1, 1, -20, 1], 0, 'origin');
});

test('overhead view matrix', () => {
  // angleX = 90: cos = 0, sin = 1, so Rx maps (x, y, z) to (x, -z, y). angleY = angleZ = 0.
  // distance*zoom = -5000 * 1 = -5000. pos + pan = (-10, -60, -120).
  //
  // Columns of the view matrix (column-major):
  //   col0 = Rx * (1,0,0) = (1, 0, 0)
  //   col1 = Rx * (0,1,0) = (0, cos, sin) = (0, 0, 1)
  //   col2 = Rx * (0,0,1) = (0, -sin, cos) = (0, -1, 0)
  //   col3 = (1, 1, -5000) + Rx * (-10, -60, -120) = (1, 1, -5000) + (-10, 120, -60) = (-9, 121, -5060)
  const { view } = cameraMatrices(OVERHEAD, 1600, 900);
  nearVec(view, [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, -9, 121, -5060, 1], 1e-9, 'view');

  // World (100, 0, 0): +pan -> (90, -60, -120); Rx -> (90, 120, -60); +T -> (91, 121, -5060).
  nearVec(apply(view, [100, 0, 0]), [91, 121, -5060, 1], 1e-9, 'p(100,0,0)');
  // World (0, 0, 120): +pan -> (-10, -60, 0); Rx -> (-10, 0, -60); +T -> (-9, 1, -5060).
  nearVec(apply(view, [0, 0, 120]), [-9, 1, -5060, 1], 1e-9, 'p(0,0,120)');
});

test('oblique view matrix', () => {
  // angleX = 15:  cos 15 = 0.9659258262890683, sin 15 = 0.25881904510252074
  // angleY = 330: cos 330 = cos 30 = 0.8660254037844387, sin 330 = -sin 30 = -0.5
  // distance*zoom = -2500 * 0.4 = -1000
  // pos + pan = (-100, 25, -150)
  const { view } = cameraMatrices(OBLIQUE, 1600, 900);

  // World point -(pos + pan) lands on (0,0,0) before the rotations, so it ends at
  // the distance translate: (1, 1, -1000).
  nearVec(apply(view, [100, -25, 150]), [1, 1, -1000, 1], TOL, 'look point');

  // World origin:
  //   + pan:  (-100, 25, -150)
  //   Ry(330):
  //     x' = x cos + z sin = -100 * 0.8660254038 + (-150) * (-0.5)
  //        = -86.602540378 + 75 = -11.602540378
  //     y' = 25
  //     z' = -x sin + z cos = -(-100)(-0.5) + (-150)(0.8660254038)
  //        = -50 - 129.903810568 = -179.903810568
  //   Rx(15):
  //     y'' = y' cos - z' sin = 25 * 0.9659258263 + 179.903810568 * 0.2588190451
  //         = 24.148145657 + 46.562532461 = 70.710678119
  //     z'' = y' sin + z' cos = 25 * 0.2588190451 - 179.903810568 * 0.9659258263
  //         = 6.470476128 - 173.773736875 = -167.303260748
  //   + (1, 1, -1000): (-10.602540378, 71.710678119, -1167.303260748)
  nearVec(apply(view, [0, 0, 0]), [-10.602540378, 71.710678119, -1167.303260748, 1], TOL, 'origin');

  // Rotation part, column 0 = Rx(15) * Ry(330) * (1,0,0) = Rx(15) * (cos330, 0, -sin330)
  //   = Rx(15) * (0.8660254038, 0, 0.5)
  //   = (0.8660254038, -0.5 * 0.2588190451, 0.5 * 0.9659258263)
  //   = (0.8660254038, -0.1294095226, 0.4829629131)
  nearVec([view[0], view[1], view[2]], [0.8660254038, -0.1294095226, 0.4829629131], 1e-6, 'col0');
  // Column 1 = Rx(15) * (0,1,0) = (0, cos15, sin15) = (0, 0.9659258263, 0.2588190451)
  nearVec([view[4], view[5], view[6]], [0, 0.9659258263, 0.2588190451], 1e-6, 'col1');
});

test('projection is glm::perspective(45 deg, w/h, 1, 200000)', () => {
  // tan(22.5 deg) = sqrt(2) - 1 = 0.41421356237309503; aspect = 1600/900 = 1.7777777777777777
  // [0][0] = 1 / (aspect * tan) = 1 / 0.7363796664410578 = 1.3579951288348657
  // [1][1] = 1 / tan = 2.414213562373095
  // [2][2] = -(far + near) / (far - near) = -200001 / 199999 = -1.0000100000500003
  // [2][3] = -1
  // [3][2] = -(2 far near) / (far - near) = -400000 / 199999 = -2.0000100000500005
  const { proj } = cameraMatrices(OVERHEAD, 1600, 900);
  nearVec(proj, [1.3579951288348657, 0, 0, 0, 0, 2.414213562373095, 0, 0, 0, 0, -1.0000100000500003, -1, 0, 0, -2.0000100000500005, 0], 1e-12, 'proj');

  // Overhead, world origin -> eye (-9, 121, -5060) -> clip:
  //   x = 1.3579951288 * -9 = -12.2219561595;  y = 2.4142135624 * 121 = 292.1198410471
  //   z = -1.00001000005 * -5060 - 2.00001000005 = 5058.0505902530;  w = 5060
  //   ndc = (-0.00241541, 0.05773119, 0.99961474)
  const { view } = cameraMatrices(OVERHEAD, 1600, 900);
  const e = apply(view, [0, 0, 0]);
  const c = apply(proj, [e[0], e[1], e[2]]);
  nearVec(c, [-12.2219561595, 292.1198410471, 5058.050590253, 5060], 1e-6, 'clip');
  nearVec([c[0] / c[3], c[1] / c[3], c[2] / c[3]], [-0.00241541, 0.05773119, 0.99961474], 1e-7, 'ndc');
});

test('SetAngleX wraps once into 0..360', () => {
  assert.equal(wrapAngle(-2), 358);
  assert.equal(wrapAngle(365), 5);
  assert.equal(wrapAngle(360), 0);
  assert.equal(wrapAngle(-400), -40); // one wrap only, as xLights
});

test('left drag rotates by half a degree per pixel and latches whole degrees', () => {
  const cam = { ...OBLIQUE };
  const st = rotateReset(cam);
  assert.deepEqual([st.latchedX, st.latchedY], [15, 330]);
  // dx = 80, dy = -41: angleX = 15 + trunc(-41/2) = 15 - 20 = -5 -> 355; angleY = 330 + 40 = 370 -> 10
  rotateDrag(cam, st, 80, -41);
  assert.equal(cam.angleX, 355);
  assert.equal(cam.angleY, 10);
  rotateLatch(cam, st);
  assert.deepEqual([cam.angleX, cam.angleY, st.latchedX, st.latchedY], [355, 10, 355, 10]);

  // A fractional angle is truncated by the int latch, as ModelPreview does.
  const c2 = camera({ angleX: 13.7, angleY: 20.2 });
  const s2 = rotateReset(c2);
  rotateDrag(c2, s2, 1, 1); // offsets trunc(1/2) = 0
  assert.equal(c2.angleX, 13);
  assert.equal(c2.angleY, 20);
});

test('wheel zoom multiplies zoom by (1 + delta)', () => {
  const cam = camera({ zoom: 1 });
  zoomDelta(cam, -0.1); // wheel up
  near(cam.zoom, 0.9, 1e-7, 'zoom');
  zoomDelta(cam, 0.1);
  near(cam.zoom, 0.99, 1e-6, 'zoom');
});

test('pan follows the camera heading', () => {
  // Oblique, angleX 15 (not top/bottom/upside down), angleY 330, zoom 0.4:
  //   newX = 10: dx = 10 cos330 = 8.660254038, dz = 10 sin330 = -5, dy = 0
  //   scale = zoom * 2 = 0.8 -> (6.928203, 0, -4)
  const d = panDelta(OBLIQUE, 10, 0);
  nearVec(d, [6.928203, 0, -4], 1e-4, 'pan x');
  //   newY = 10: dy = 10, negated (not upside down) -> -10 * 0.8 = -8
  nearVec(panDelta(OBLIQUE, 0, 10), [0, -8, 0], 1e-4, 'pan y');

  // Overhead (angleX 90 is a top view), angleY 0, zoom 1:
  //   newX = 10: dx = 10 cos0 - 0 = 10, dz = 0 + 10 sin0 = 0 -> (20, 0, 0)
  //   newY = 10: dx = -10 sin0 = 0, dz = 10 cos0 = 10 -> (0, 0, 20)
  nearVec(panDelta(OVERHEAD, 10, 0), [20, 0, 0], 1e-9, 'top x');
  nearVec(panDelta(OVERHEAD, 0, 10), [0, 0, 20], 1e-9, 'top y');

  const cam = { ...OVERHEAD };
  applyPan(cam, [20, 0, 0]);
  near(cam.panX, 10, 0, 'panX');
});

test('the camera menu keeps the saved cameras in file order, then the xLights default', () => {
  // ViewpointMgr::Load pushes each <Camera> in document order; no name is
  // moved to the front.
  const saved = [OVERHEAD, OBLIQUE, camera({ name: 'Third' })];
  const list = cameraChoices(saved);
  assert.deepEqual(
    list.map((c) => c.name),
    ['Overhead', 'Oblique', 'Third', 'Default'],
  );
  assert.equal(list[0], OVERHEAD, 'saved cameras are passed through, not copied');
  // PreviewCamera::PreviewCamera: angleX 20, angleY 5, distance -2000, zoom 1, the rest 0.
  const def = list[3];
  assert.deepEqual(
    [def.is3d, def.posX, def.posY, def.posZ, def.angleX, def.angleY, def.angleZ, def.distance, def.zoom, def.panX, def.panY, def.panZ, def.zoomCorrX, def.zoomCorrY],
    [true, 0, 0, 0, 20, 5, 0, -2000, 1, 0, 0, 0, 0, 0],
  );
  assert.deepEqual(cameraChoices([]).map((c) => c.name), ['Default']);
  assert.equal(saved.length, 3, 'the input list is not changed');
});

// ------------------------------------------------------------------ OrbitController
//
// Driven through a fake element and plain event objects: the controller only
// calls addEventListener / removeEventListener, the pointer-capture methods and
// style.touchAction, and reads the event fields set below.

type Listener = (e: unknown) => void;

class FakeElement {
  style = { touchAction: '' };
  captured = new Set<number>();
  private listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, fn: Listener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  setPointerCapture(id: number): void {
    this.captured.add(id);
  }
  hasPointerCapture(id: number): boolean {
    return this.captured.has(id);
  }
  releasePointerCapture(id: number): void {
    this.captured.delete(id);
  }
  count(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
  fire(type: string, init: Record<string, unknown>): void {
    const e = { type, pointerId: 1, pointerType: 'mouse', button: 0, shiftKey: false, ctrlKey: false, clientX: 0, clientY: 0, timeStamp: 0, deltaX: 0, deltaY: 0, deltaMode: 0, preventDefault() {}, ...init };
    for (const fn of this.listeners.get(type) ?? []) fn(e);
  }
}

function rig(start: LayoutCamera): { el: FakeElement; ctl: OrbitController; changes: () => number; interrupts: () => number; doubles: [number, number][] } {
  const el = new FakeElement();
  const ctl = new OrbitController(start);
  ctl.attach(el as unknown as HTMLElement);
  let changes = 0;
  let interrupts = 0;
  const doubles: [number, number][] = [];
  ctl.onChange = () => changes++;
  ctl.addInterruptListener(() => interrupts++);
  ctl.onDoubleClick = (x, y) => doubles.push([x, y]);
  return { el, ctl, changes: () => changes, interrupts: () => interrupts, doubles };
}

test('a press that moves less than the drag slop is a click and leaves the camera alone', () => {
  const start = camera({ angleX: 13.7, angleY: 20.2 });
  const { el, ctl, changes } = rig(start);
  el.fire('pointerdown', { clientX: 100, clientY: 100 });
  el.fire('pointermove', { clientX: 102, clientY: 101 });
  el.fire('pointerup', { clientX: 102, clientY: 101 });
  assert.equal(changes(), 0);
  assert.deepEqual(ctl.current(), start, 'no latch to whole degrees either');
});

test('past the slop, a drag rotates exactly as before (delta from the down point)', () => {
  const { el, ctl } = rig({ ...OBLIQUE });
  el.fire('pointerdown', { clientX: 100, clientY: 100 });
  el.fire('pointermove', { clientX: 103, clientY: 100 }); // under DRAG_SLOP_PX
  assert.equal(ctl.current().angleY, 330);
  el.fire('pointermove', { clientX: 180, clientY: 59 });
  // Same numbers as the rotateDrag test: dx 80, dy -41 -> angleX 355, angleY 10.
  assert.equal(ctl.current().angleX, 355);
  assert.equal(ctl.current().angleY, 10);
  el.fire('pointerup', { clientX: 180, clientY: 59 });
  assert.equal(ctl.busy, false);
  assert.ok(DRAG_SLOP_PX > 3 && DRAG_SLOP_PX < 10);
});

test('two left clicks close in time and place are a double-click; far apart or slow are not', () => {
  const { el, doubles, ctl } = rig({ ...OBLIQUE });
  const click = (x: number, y: number, t: number): void => {
    el.fire('pointerdown', { clientX: x, clientY: y, timeStamp: t });
    el.fire('pointerup', { clientX: x, clientY: y, timeStamp: t + 60 });
  };
  click(200, 150, 1000);
  click(202, 151, 1250);
  assert.deepEqual(doubles, [[202, 151]]);
  click(202, 151, 1400); // a third click starts a new pair
  assert.equal(doubles.length, 1);
  click(300, 150, 5000);
  click(300 + DOUBLE_CLICK_SLOP_PX + 5, 150, 5200); // too far
  click(400, 150, 9000);
  click(400, 150, 9000 + DOUBLE_CLICK_MS + 100); // too slow
  assert.equal(doubles.length, 1);
  // A drag between the clicks breaks the pair, and the right button never counts.
  click(500, 150, 20000);
  el.fire('pointerdown', { clientX: 500, clientY: 150, timeStamp: 20100 });
  el.fire('pointermove', { clientX: 540, clientY: 150, timeStamp: 20150 });
  el.fire('pointerup', { clientX: 540, clientY: 150, timeStamp: 20200 });
  click(540, 150, 20300);
  assert.equal(doubles.length, 1);
  el.fire('pointerdown', { button: 2, clientX: 600, clientY: 150, timeStamp: 30000 });
  el.fire('pointerup', { button: 2, clientX: 600, clientY: 150, timeStamp: 30050 });
  el.fire('pointerdown', { button: 2, clientX: 600, clientY: 150, timeStamp: 30100 });
  el.fire('pointerup', { button: 2, clientX: 600, clientY: 150, timeStamp: 30150 });
  assert.equal(doubles.length, 1);
  assert.equal(ctl.current().angleX, OBLIQUE.angleX, 'the drag above rotated angleY only (dx 40)');
});

test('interrupts: press, wheel, touch and set() fire them; moves, setAnimated() and onChange do not', () => {
  const { el, ctl, interrupts } = rig({ ...OBLIQUE });
  el.fire('pointermove', { clientX: 10, clientY: 10 }); // hover
  assert.equal(interrupts(), 0);
  ctl.setAnimated(camera({ angleY: 40 }));
  assert.equal(interrupts(), 0);
  assert.equal(ctl.current().angleY, 40);
  el.fire('pointerdown', { clientX: 10, clientY: 10 });
  assert.equal(interrupts(), 1);
  el.fire('pointermove', { clientX: 50, clientY: 10 });
  el.fire('pointerup', { clientX: 50, clientY: 10 });
  assert.equal(interrupts(), 1);
  el.fire('wheel', { deltaY: 100 });
  assert.equal(interrupts(), 2);
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 7, clientX: 10, clientY: 10 });
  assert.equal(interrupts(), 3);
  el.fire('pointerup', { pointerType: 'touch', pointerId: 7, clientX: 10, clientY: 10 });
  ctl.set(camera({}));
  assert.equal(interrupts(), 4);
  const remove = ctl.addInterruptListener(() => {
    throw new Error('removed listeners do not run');
  });
  remove();
  ctl.set(camera({}));
});

test('touch: one finger rotates like a left drag', () => {
  const { el, ctl } = rig({ ...OBLIQUE });
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 3, clientX: 100, clientY: 100 });
  assert.equal(ctl.busy, true);
  el.fire('pointermove', { pointerType: 'touch', pointerId: 3, clientX: 180, clientY: 59 });
  assert.deepEqual([ctl.current().angleX, ctl.current().angleY], [355, 10]);
  el.fire('pointerup', { pointerType: 'touch', pointerId: 3, clientX: 180, clientY: 59 });
  assert.equal(ctl.busy, false);
  assert.equal(el.captured.size, 0);
});

test('touch: two fingers pinch to zoom by the distance ratio and pan by the midpoint', () => {
  const start = { ...OBLIQUE };
  const { el, ctl } = rig(start);
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 200 });
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 200, clientY: 200 });
  // Spread from 100 px apart to 200 px apart, midpoint fixed: zoom halves.
  el.fire('pointermove', { pointerType: 'touch', pointerId: 1, clientX: 50, clientY: 200 });
  el.fire('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 250, clientY: 200 });
  near(ctl.current().zoom, start.zoom / 2, 1e-6, 'zoom');
  assert.deepEqual([ctl.current().angleX, ctl.current().angleY], [start.angleX, start.angleY], 'no rotation');
  // Both fingers move right by 10 px: pan as a 10 px middle drag. Fingers report
  // one at a time, so the first half pans at the zoom of a 190 px pinch: within
  // 3% of the single 10 px drag.
  const before = ctl.current();
  const d = panDelta(before, 10, 0);
  el.fire('pointermove', { pointerType: 'touch', pointerId: 1, clientX: 60, clientY: 200 });
  el.fire('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 260, clientY: 200 });
  near(ctl.current().panX - before.panX, d[0], Math.abs(d[0]) * 0.03, 'panX');
  near(ctl.current().panZ - before.panZ, d[2], Math.abs(d[2]) * 0.03, 'panZ');
  near(ctl.current().zoom, start.zoom / 2, 1e-6, 'zoom back where it was once both fingers moved');
  // pinchZoom alone: fingers closing from 200 to 100 doubles zoom.
  const c = camera({ zoom: 1 });
  pinchZoom(c, 200, 100);
  near(c.zoom, 2, 1e-7, 'pinch in');
  pinchZoom(c, 0, 100);
  near(c.zoom, 2, 1e-7, 'a zero distance changes nothing');
});

test('touch: lifting one finger of a pinch rotates from where the other is, without a jump', () => {
  const { el, ctl } = rig({ ...OBLIQUE });
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 200 });
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 200, clientY: 200 });
  el.fire('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 300, clientY: 260 });
  el.fire('pointerup', { pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 200 });
  const after = ctl.current();
  el.fire('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 302, clientY: 261 });
  assert.deepEqual([ctl.current().angleX, ctl.current().angleY], [after.angleX, after.angleY], 'within the slop: nothing');
  el.fire('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 320, clientY: 260 });
  assert.equal(ctl.current().angleY, wrapAngle(after.angleY + 10), '20 px from the re-based point: 10 degrees');
  el.fire('pointerup', { pointerType: 'touch', pointerId: 2, clientX: 320, clientY: 260 });
  assert.equal(ctl.busy, false);
});

test('touch: a double tap calls onDoubleClick; a pinch is never a tap', () => {
  const { el, doubles } = rig({ ...OBLIQUE });
  const tap = (x: number, t: number, id: number): void => {
    el.fire('pointerdown', { pointerType: 'touch', pointerId: id, clientX: x, clientY: 300, timeStamp: t });
    el.fire('pointerup', { pointerType: 'touch', pointerId: id, clientX: x, clientY: 300, timeStamp: t + 80 });
  };
  tap(100, 1000, 1);
  tap(115, 1250, 2); // within DOUBLE_TAP_SLOP_PX
  assert.deepEqual(doubles, [[115, 300]]);
  assert.ok(DOUBLE_TAP_SLOP_PX >= 15);
  // A two-finger touch then a tap: not a double tap.
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 3, clientX: 100, clientY: 300, timeStamp: 5000 });
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 4, clientX: 150, clientY: 300, timeStamp: 5010 });
  el.fire('pointerup', { pointerType: 'touch', pointerId: 4, clientX: 150, clientY: 300, timeStamp: 5050 });
  el.fire('pointerup', { pointerType: 'touch', pointerId: 3, clientX: 100, clientY: 300, timeStamp: 5060 });
  tap(100, 5200, 5);
  assert.equal(doubles.length, 1);
  // A mouse click then a tap: not a pair.
  el.fire('pointerdown', { clientX: 100, clientY: 300, timeStamp: 9000 });
  el.fire('pointerup', { clientX: 100, clientY: 300, timeStamp: 9050 });
  tap(100, 9200, 6);
  assert.equal(doubles.length, 1);
});

test('detach removes every listener and releases captured touches', () => {
  const { el, ctl } = rig({ ...OBLIQUE });
  assert.ok(el.count() > 0);
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 200 });
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 200, clientY: 200 });
  ctl.detach();
  assert.equal(el.count(), 0);
  assert.equal(el.captured.size, 0);
  assert.equal(ctl.busy, false);
});
