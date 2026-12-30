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
  fittedDepthProjection,
  flatDepthProjection,
  grabPan,
  MAX_TILT_DEGREES,
  orbitBy,
  panPixels,
  tiltBy,
  worldAtDepth,
  wrapAngle,
  zoomDelta,
} from '../src/web/camera.ts';
import type { LayoutCamera } from '../src/core/layout.ts';
import {
  classifyWheel,
  DEFAULT_CAMERA_RATES,
  DOUBLE_CLICK_MS,
  DOUBLE_CLICK_SLOP_PX,
  DOUBLE_TAP_SLOP_PX,
  DEGREES_PER_PX,
  DRAG_SLOP_PX,
  MAC_NOTCH_PX,
  NOTCH_ZOOM,
  PINCH_GAIN,
  OrbitController,
  ORBIT_PX_PER_DEGREE,
  pinchZoom,
  projectionMatrix,
  viewMatrix,
  WHEEL_STREAM_GAP_MS,
  wheelNotches,
  zoomAt,
} from '../src/web/camera.ts';
import { CameraFlight, FLY_SECONDS } from '../src/web/flyto.ts';
import { cameraRates, DEFAULT_CONTROLS } from '../src/web/controls.ts';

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

test('a 2D layout resolves the half unit between z 0 and the DMX 0.5 plane in a 24-bit depth buffer', () => {
  for (const distance of [-500, -2000, -8000]) {
    const { view, proj } = cameraMatrices(camera({ distance }), 1280, 720);
    const tight = flatDepthProjection(view, proj);
    // depth in [0, 1] of a point at world z, straight on
    const depth = (p: Float64Array, z: number): number => {
      const eye = apply(view, [0, 0, z]);
      const clip = apply(p, [eye[0], eye[1], eye[2]]);
      return (clip[2] / clip[3] + 1) / 2;
    };
    const steps = (p: Float64Array): number => (depth(p, 0) - depth(p, 0.5)) * 2 ** 24;
    assert.ok(steps(tight) > 100, `distance ${distance}: ${steps(tight)} steps at the fitted range`);
    assert.ok(depth(tight, 0.5) < depth(tight, 0), 'the 0.5 plane is nearer');
  }
  const { view, proj } = cameraMatrices(camera({ distance: 0 }), 100, 100);
  assert.equal(flatDepthProjection(view, proj), proj, 'no distance, no change');
});

// The demo's house on an upright phone: seen from 10,907 away, with panels that
// stand 3 units in front of its walls.
test('a 3D view from far away resolves surfaces 3 units apart in a 24-bit depth buffer, and moves nothing across the picture', () => {
  const yard = { min: [-1700, 0, -900] as V3, max: [1700, 1000, 1400] as V3 };
  for (const [distance, w, h] of [[-10907, 390, 844], [-7610, 820, 1180], [-4000, 1920, 1080]]) {
    const { view, proj } = cameraMatrices(camera({ angleX: 14, distance }), w, h);
    const fitted = fittedDepthProjection(view, proj, [yard], 0);
    const depth = (p: Float64Array, at: V3): number => {
      const e = apply(view, at);
      const c = apply(p, [e[0], e[1], e[2]]);
      assert.ok(c[2] >= -c[3] && c[2] <= c[3], `${at.join(', ')} is between the planes`);
      return (c[2] / c[3] + 1) / 2;
    };
    const steps = (p: Float64Array, a: V3, b: V3): number => (depth(p, b) - depth(p, a)) * 2 ** 24;
    assert.ok(steps(fitted, [0, 300, 3], [0, 300, 0]) > 100, `distance ${distance}: ${steps(fitted, [0, 300, 3], [0, 300, 0])} steps`);
    if (distance === -10907) assert.ok(steps(proj, [0, 300, 3], [0, 300, 0]) < 1, 'and under one step with the near plane at 1');
    // Everything in the box is still in front of the near plane, and a point
    // lands on the same pixel: only the depth row changed.
    for (const x of [yard.min[0], yard.max[0]]) for (const y of [yard.min[1], yard.max[1]]) for (const z of [yard.min[2], yard.max[2]]) depth(fitted, [x, y, z]);
    assert.deepEqual([...fitted].filter((_, i) => i !== 10 && i !== 14), [...proj].filter((_, i) => i !== 10 && i !== 14));
  }
});

// xLights on a Mac hands glm's -1 to 1 depth to Metal, which keeps 0 to 1 of it
// (what is nearer is cut off) and stores it as it is; WebGL stores half of it
// plus a half. The picture's depth has to come out the same number.
test('the depth of a 3D view is the number xLights has in its buffer on a Mac', () => {
  const { view, proj } = cameraMatrices(camera({ distance: -3000 }), 1280, 720);
  const drawn = fittedDepthProjection(view, proj, [{ min: [-900, 0, -900], max: [900, 900, 900] }], 0);
  for (const far of [2, 2.5, 10, 700, 3000, 4095, 150000]) {
    const metal = (proj[10] * -far + proj[14]) / far;
    const webgl = ((drawn[10] * -far + drawn[14]) / far + 1) / 2;
    assert.ok(Math.abs(webgl - metal) < 1e-12, `${far} away: ${webgl}, xLights ${metal}`);
  }
  const at = (d: number): number => (drawn[10] * -d + drawn[14]) / d;
  assert.ok(at(1.99) < -1 && at(2) > -1, 'xLights cuts off what is under 1.99999 units from the eye');
});

test('the near plane stays where xLights has it near what is drawn and among it, and never cuts the ground in view', () => {
  const nearOf = (p: Float64Array): number => p[14] / (p[10] - 1);
  const { view, proj } = cameraMatrices(camera({ distance: -5000 }), 1280, 720);
  const there = { min: [-900, 0, -900] as V3, max: [900, 900, 900] as V3 };
  const xlights = nearOf(fittedDepthProjection(view, proj, [], null));
  assert.ok(Math.abs(xlights - 2) < 1e-4, `nothing drawn: ${xlights}`);
  assert.ok(nearOf(fittedDepthProjection(view, proj, [there], null)) > 2000, 'moved out for a box far away');
  assert.equal(nearOf(fittedDepthProjection(view, proj, [there, { min: [-900, 0, -900], max: [900, 900, 5900] }], null)), xlights, 'inside a box');
  assert.equal(nearOf(fittedDepthProjection(view, proj, [there, { min: [-1, -1, 4999], max: [1, 1, 4999] }], null)), xlights, 'something just in front of the eye');
  // Close enough that xLights' planes tell everything apart, they stay.
  const close = cameraMatrices(camera({ distance: -3000 }), 1280, 720);
  assert.equal(nearOf(fittedDepthProjection(close.view, close.proj, [there], 0)), xlights, 'at 3000');
  // The ground at the bottom edge of the picture, however the camera is turned.
  const far = { min: [-10, 0, -10] as V3, max: [10, 10, 10] as V3 };
  for (const angleX of [2, 14, 40, 89]) {
    for (const angleZ of [0, 30, 90]) {
      const cam = camera({ angleX, angleZ, distance: -9000, panY: -100 });
      const m = cameraMatrices(cam, 1280, 720);
      const fitted = fittedDepthProjection(m.view, m.proj, [far], 0);
      const nearPlane = fitted[14] / (fitted[10] - 1);
      // Where the sight line through each corner of the picture meets y = 0.
      for (const [nx, ny] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const a = worldAtDepth(cam, nx, ny, -1, m.proj[0], m.proj[5])!;
        const b = worldAtDepth(cam, nx, ny, -2, m.proj[0], m.proj[5])!;
        const t = a[1] / (a[1] - b[1]);
        if (t > 0) assert.ok(1 + t >= nearPlane, `angleX ${angleX}, angleZ ${angleZ}: the ground at ${(1 + t).toFixed(0)}, the near plane at ${nearPlane.toFixed(0)}`);
      }
      assert.ok(nearPlane >= 1);
    }
  }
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

test('orbitBy turns in fractional degrees and wraps angleY into 0..360', () => {
  const cam = { ...OBLIQUE };
  // dy = -41 px, dx = 80 px at DEGREES_PER_PX: angleX 15 - 20.5, angleY 330 + 40 -> 10.
  assert.equal(DEGREES_PER_PX, 0.5);
  orbitBy(cam, -41 * DEGREES_PER_PX, 80 * DEGREES_PER_PX, null);
  assert.equal(cam.angleX, 354.5);
  assert.equal(cam.angleY, 10);
  const c2 = camera({ angleX: 13.7, angleY: 20.2 });
  orbitBy(c2, 0.5, 0.5, null);
  near(c2.angleX, 14.2, 1e-5, 'angleX kept fractional');
  near(c2.angleY, 20.7, 1e-5, 'angleY kept fractional');
  const c3 = camera({ angleY: 10 });
  orbitBy(c3, 0, -2000, null);
  near(c3.angleY, 10 - 2000 + 2160, 1e-4, 'a flick of several turns wraps');
});

test('wheel zoom multiplies zoom by (1 + delta)', () => {
  const cam = camera({ zoom: 1 });
  zoomDelta(cam, -0.1); // wheel up
  near(cam.zoom, 0.9, 1e-7, 'zoom');
  zoomDelta(cam, 0.1);
  near(cam.zoom, 0.99, 1e-6, 'zoom');
});

test('applyPan adds to the pan through float32', () => {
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
  rect = { left: 50, top: 20, width: 800, height: 600 };
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return this.rect;
  }
  count(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
  prevented = 0;
  fire(type: string, init: Record<string, unknown>): void {
    const e = {
      type,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      shiftKey: false,
      ctrlKey: false,
      clientX: 0,
      clientY: 0,
      timeStamp: 0,
      deltaX: 0,
      deltaY: 0,
      deltaMode: 0,
      preventDefault: () => {
        this.prevented++;
      },
      ...init,
    };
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

test('past the slop, a drag rotates half a degree per pixel from the last position', () => {
  const { el, ctl } = rig({ ...OBLIQUE });
  el.fire('pointerdown', { clientX: 100, clientY: 100 });
  el.fire('pointermove', { clientX: 103, clientY: 100 }); // under DRAG_SLOP_PX
  assert.equal(ctl.current().angleY, 330);
  el.fire('pointermove', { clientX: 180, clientY: 59 });
  // dx 80, dy -41 from the press: angleX 15 - 20.5, angleY 330 + 40 -> 10.
  assert.equal(ctl.current().angleX, 354.5);
  assert.equal(ctl.current().angleY, 10);
  el.fire('pointerup', { clientX: 180, clientY: 59 });
  assert.equal(ctl.busy, false);
  assert.equal(ctl.current().angleX, 354.5, 'nothing latches on release');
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

test('Ctrl-clicks (a Mac right click) never make a double-click, and the context menu is suppressed', () => {
  const { el, doubles, ctl } = rig({ ...OBLIQUE });
  el.fire('pointerdown', { ctrlKey: true, clientX: 200, clientY: 150, timeStamp: 1000 });
  el.fire('pointerup', { ctrlKey: true, clientX: 200, clientY: 150, timeStamp: 1060 });
  el.fire('pointerdown', { ctrlKey: true, clientX: 200, clientY: 150, timeStamp: 1200 });
  el.fire('pointerup', { ctrlKey: true, clientX: 200, clientY: 150, timeStamp: 1260 });
  assert.equal(doubles.length, 0);
  assert.deepEqual(ctl.current(), OBLIQUE, 'a Ctrl-click that does not move leaves the camera alone');
  const before = el.prevented;
  el.fire('contextmenu', {});
  assert.equal(el.prevented, before + 1, 'contextmenu is cancelled on the element');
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
  assert.deepEqual([ctl.current().angleX, ctl.current().angleY], [354.5, 10]);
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
  // Both fingers move right by 10 px: the point that was under the midpoint
  // when the fingers landed is under the midpoint, which is now 10 px right.
  const grabbed = underPointer(start, 150, 200);
  el.fire('pointermove', { pointerType: 'touch', pointerId: 1, clientX: 60, clientY: 200 });
  el.fire('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 260, clientY: 200 });
  const [gx, gy] = toClient(ctl.current(), grabbed);
  near(gx, 160, 0.5, 'grabbed point x');
  near(gy, 200, 0.5, 'grabbed point y');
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

test('onClick hears every click and tap that is not a drag; a click it takes is never half of a double-click', () => {
  const { el, doubles, ctl } = rig({ ...OBLIQUE });
  const clicks: [number, number][] = [];
  let take = true;
  ctl.onClick = (x, y) => {
    clicks.push([x, y]);
    return take;
  };
  const click = (x: number, y: number, t: number): void => {
    el.fire('pointerdown', { clientX: x, clientY: y, timeStamp: t });
    el.fire('pointerup', { clientX: x, clientY: y, timeStamp: t + 60 });
  };
  // Taken (aiming a flood): two quick clicks are two clicks, no double-click.
  click(200, 150, 1000);
  click(201, 150, 1200);
  assert.deepEqual(clicks, [[200, 150], [201, 150]]);
  assert.equal(doubles.length, 0);
  // A drag is not a click, and still moves the camera.
  const before = ctl.current().angleY;
  el.fire('pointerdown', { clientX: 300, clientY: 300, timeStamp: 2000 });
  el.fire('pointermove', { clientX: 340, clientY: 300, timeStamp: 2010 });
  el.fire('pointerup', { clientX: 340, clientY: 300, timeStamp: 2020 });
  assert.equal(clicks.length, 2);
  assert.notEqual(ctl.current().angleY, before);
  // A tap counts too.
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 7, clientX: 50, clientY: 60, timeStamp: 3000 });
  el.fire('pointerup', { pointerType: 'touch', pointerId: 7, clientX: 50, clientY: 60, timeStamp: 3050 });
  assert.deepEqual(clicks[2], [50, 60]);
  // Not taken: double-clicks work as before.
  take = false;
  click(400, 150, 5000);
  click(401, 150, 5200);
  assert.deepEqual(doubles, [[401, 150]]);
  // A right click is no click.
  el.fire('pointerdown', { button: 2, clientX: 10, clientY: 10, timeStamp: 6400 });
  el.fire('pointerup', { button: 2, clientX: 10, clientY: 10, timeStamp: 6450 });
  assert.equal(clicks.length, 5);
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

// ------------------------------------------------------------------ wheel and trackpad
//
// The sample events are typical shapes, not recordings: a continuous device
// (trackpad) with wheelDelta = -3 * delta in Chrome and Safari (assumed),
// Chrome's notched wheel with wheelDelta 120 per notch (MDN), a macOS mouse
// notch of 4.000244140625 px times the acceleration (MapLibre), Firefox's
// wheel in lines.

const RECT = { left: 50, top: 20, width: 800, height: 600 };

// Where a world point is drawn, in client coordinates, for the rig's element.
function toClient(cam: LayoutCamera, p: V3): [number, number] {
  const e = apply(viewMatrix(cam), p);
  const c = apply(projectionMatrix(RECT.width, RECT.height), [e[0], e[1], e[2]]);
  return [RECT.left + ((c[0] / c[3] + 1) / 2) * RECT.width, RECT.top + ((1 - c[1] / c[3]) / 2) * RECT.height];
}

// The world point under a client position at the depth of the orbit centre,
// by inverting the view: eye (nx * -D / p0, ny * -D / p5, D), minus the
// (1, 1, D) translate, through R^T, minus pos + pan.
function underPointer(cam: LayoutCamera, x: number, y: number): V3 {
  const proj = projectionMatrix(RECT.width, RECT.height);
  const nx = ((x - RECT.left) / RECT.width) * 2 - 1;
  const ny = 1 - ((y - RECT.top) / RECT.height) * 2;
  const d = Math.fround(cam.distance) * Math.fround(cam.zoom);
  const ex = (nx * -d) / proj[0] - 1;
  const ey = (ny * -d) / proj[5] - 1;
  const v = viewMatrix({ ...cam, posX: 0, posY: 0, posZ: 0, panX: 0, panY: 0, panZ: 0, distance: 0 });
  return [
    v[0] * ex + v[1] * ey - (cam.posX + cam.panX),
    v[4] * ex + v[5] * ey - (cam.posY + cam.panY),
    v[8] * ex + v[9] * ey - (cam.posZ + cam.panZ),
  ];
}

// The orbit centre, world -(pos + pan).
function centreOf(cam: LayoutCamera): V3 {
  return [-(cam.posX + cam.panX), -(cam.posY + cam.panY), -(cam.posZ + cam.panZ)];
}

function assertStaysUnder(before: LayoutCamera, after: LayoutCamera, x: number, y: number, what: string): void {
  const p = underPointer(before, x, y);
  const [bx, by] = toClient(before, p);
  // viewMatrix rounds the camera fields to float32: a few millionths of a pixel.
  near(bx, x, 1e-3, `${what}: inverse check x`);
  near(by, y, 1e-3, `${what}: inverse check y`);
  const [ax, ay] = toClient(after, p);
  near(ax, x, 0.05, `${what}: x after`);
  near(ay, y, 0.05, `${what}: y after`);
}

test('classifyWheel: typical mouse and trackpad events of Chrome, Safari and Firefox', () => {
  const s = (over: Partial<Parameters<typeof classifyWheel>[0]>) => ({ deltaMode: 0, deltaX: 0, deltaY: 0, ...over });
  // Mouse wheels.
  assert.equal(classifyWheel(s({ deltaY: 100, wheelDeltaY: -120 })), 'mouse', 'Chrome, notched wheel');
  assert.equal(classifyWheel(s({ deltaY: -200, wheelDeltaY: 240 })), 'mouse', 'Chrome, two notches');
  assert.equal(classifyWheel(s({ deltaY: MAC_NOTCH_PX, wheelDeltaY: -12 })), 'mouse', 'Safari, one notch');
  assert.equal(classifyWheel(s({ deltaY: -3 * MAC_NOTCH_PX, wheelDeltaY: 36 })), 'mouse', 'Safari, accelerated notch');
  assert.equal(classifyWheel(s({ deltaX: MAC_NOTCH_PX, wheelDeltaX: -12 })), 'mouse', 'Safari, shift + wheel arrives as deltaX');
  assert.equal(classifyWheel(s({ deltaMode: 1, deltaY: 3 })), 'mouse', 'Firefox, lines');
  assert.equal(classifyWheel(s({ deltaMode: 2, deltaY: 1 })), 'mouse', 'pages');
  assert.equal(classifyWheel(s({ deltaY: 57 })), 'mouse', 'pixels, no wheelDelta, notch-sized');
  // Trackpads.
  assert.equal(classifyWheel(s({ deltaX: -2, deltaY: 5, wheelDeltaX: 6, wheelDeltaY: -15 })), 'trackpad', 'Chrome, diagonal');
  assert.equal(classifyWheel(s({ deltaY: 40, wheelDeltaY: -120 })), 'trackpad', 'Chrome, fast: -3 ratio wins over 120');
  assert.equal(classifyWheel(s({ deltaY: 3, wheelDeltaY: -9 })), 'trackpad', 'Safari, vertical');
  assert.equal(classifyWheel(s({ deltaX: -7, wheelDeltaX: 21 })), 'trackpad', 'Safari, horizontal');
  assert.equal(classifyWheel(s({ deltaY: 1.5 })), 'trackpad', 'Firefox, small pixels');
  assert.equal(classifyWheel(s({ deltaX: 30, deltaY: 50 })), 'trackpad', 'Firefox, both axes');
  assert.equal(classifyWheel(s({ deltaY: -2.5 })), 'trackpad', 'a pinch (ctrl + wheel)');
});

test('wheelNotches: one notch is 1 in every browser shape; capped at 4', () => {
  const s = (over: Partial<Parameters<typeof wheelNotches>[0]>) => ({ deltaMode: 0, deltaX: 0, deltaY: 0, ...over });
  near(wheelNotches(s({ deltaY: 100, wheelDeltaY: -120 })), 1, 1e-12, 'Chrome');
  near(wheelNotches(s({ deltaY: 3 * MAC_NOTCH_PX, wheelDeltaY: -120 })), 1, 1e-12, 'Chrome on macOS: the unaccelerated 120 counts');
  near(wheelNotches(s({ deltaY: MAC_NOTCH_PX, wheelDeltaY: -12 })), 1, 1e-12, 'Safari');
  near(wheelNotches(s({ deltaY: -3 * MAC_NOTCH_PX, wheelDeltaY: 36 })), -3, 1e-12, 'Safari, accelerated');
  near(wheelNotches(s({ deltaY: 2 * MAC_NOTCH_PX, wheelDeltaY: -24 })), 2, 1e-12, 'Safari: wheelDelta -3 * delta is not 120 per notch');
  near(wheelNotches(s({ deltaY: 40, wheelDeltaY: -120 })), 0.4, 1e-12, 'wheelDelta -3 * delta is accelerated, not a notch');
  near(wheelNotches(s({ deltaMode: 1, deltaY: 3 })), 1, 1e-12, 'Firefox lines');
  near(wheelNotches(s({ deltaY: 50 })), 0.5, 1e-12, 'plain pixels: 100 to a notch');
  assert.equal(wheelNotches(s({ deltaY: 5000 })), 4);
  assert.equal(wheelNotches(s({ deltaY: -30 * MAC_NOTCH_PX })), -4);
  assert.equal(wheelNotches(s({ deltaX: 100 })), 0, 'a horizontal wheel does not zoom');
});

test('zoomAt keeps the point under the pointer at the orbit depth, and undoes itself', () => {
  const proj = projectionMatrix(RECT.width, RECT.height);
  const at = (x: number, y: number): [number, number] => [((x - RECT.left) / RECT.width) * 2 - 1, 1 - ((y - RECT.top) / RECT.height) * 2];
  for (const start of [OBLIQUE, OVERHEAD, camera({ angleX: 20, angleY: 5, angleZ: 10, distance: -2000, posX: 30, panY: -40 })]) {
    const cam = { ...start };
    const [nx, ny] = at(700, 120);
    zoomAt(cam, 0.8, nx, ny, proj[0], proj[5]);
    near(cam.zoom, start.zoom * 0.8, 1e-6, 'zoom');
    assertStaysUnder(start, cam, 700, 120, start.name);
    zoomAt(cam, 1 / 0.8, nx, ny, proj[0], proj[5]);
    near(cam.zoom, start.zoom, 1e-6, 'back');
    near(cam.panX, start.panX, 1e-3, 'panX back');
    near(cam.panY, start.panY, 1e-3, 'panY back');
    near(cam.panZ, start.panZ, 1e-3, 'panZ back');
  }
  // At the centre nothing pans.
  const c = { ...OBLIQUE };
  zoomAt(c, 0.5, 0, 0, proj[0], proj[5]);
  assert.deepEqual([c.panX, c.panY, c.panZ], [OBLIQUE.panX, OBLIQUE.panY, OBLIQUE.panZ]);
});

test('mouse wheel: 10% per notch toward the pointer; shift + wheel still pans', () => {
  const start = { ...OBLIQUE };
  const { el, ctl, changes } = rig(start);
  el.rect = RECT;
  // Chrome, one notch up (toward the screen): closer by 10%.
  el.fire('wheel', { deltaY: -100, wheelDeltaY: 120, clientX: 650, clientY: 150, timeStamp: 1000 });
  near(ctl.current().zoom, start.zoom * NOTCH_ZOOM, 1e-6, 'one notch in');
  assert.deepEqual([ctl.current().angleX, ctl.current().angleY], [start.angleX, start.angleY], 'no orbit');
  assertStaysUnder(start, ctl.current(), 650, 150, 'Chrome notch');
  assert.equal(changes(), 1);
  // Safari, one notch down, a new stream: back out.
  const mid = ctl.current();
  el.fire('wheel', { deltaY: MAC_NOTCH_PX, wheelDeltaY: -12, clientX: 300, clientY: 400, timeStamp: 2000 });
  near(ctl.current().zoom, start.zoom, 1e-6, 'one notch out');
  assertStaysUnder(mid, ctl.current(), 300, 400, 'Safari notch');
  // Firefox, 3 lines down.
  el.fire('wheel', { deltaMode: 1, deltaY: 3, clientX: 450, clientY: 320, timeStamp: 3000 });
  near(ctl.current().zoom, start.zoom / NOTCH_ZOOM, 1e-6, 'Firefox notch out');

  // Shift + wheel pans: a 100 px Chrome notch down drags the orbit centre 100
  // px up the screen.
  const before = ctl.current();
  const [cx, cy] = toClient(before, centreOf(before));
  el.fire('wheel', { deltaY: 100, wheelDeltaY: -120, shiftKey: true, timeStamp: 4000 });
  const [ax, ay] = toClient(ctl.current(), centreOf(before));
  near(ax, cx, 0.05, 'centre x');
  near(ay, cy - 100, 0.05, 'centre y');
  assert.equal(ctl.current().zoom, before.zoom);
});

test('trackpad two-finger swipe orbits with the fingers, both axes, a quarter degree per pixel, fractional', () => {
  const { el, ctl, changes } = rig({ ...OBLIQUE }); // angleX 15, angleY 330
  let t = 1000;
  const swipe = (deltaX: number, deltaY: number): void => {
    el.fire('wheel', { deltaX, deltaY, wheelDeltaX: -3 * deltaX, wheelDeltaY: -3 * deltaY, timeStamp: t });
    t += 16;
  };
  // Fingers 40 px right: the browser reports deltaX -40 (scrolling follows the
  // fingers with natural scrolling). Turns angleY the same way as a rightward
  // mouse drag does.
  swipe(-40, 0);
  assert.equal(ctl.current().angleY, 340);
  assert.equal(ctl.current().angleX, 15);
  assert.equal(ORBIT_PX_PER_DEGREE, 4);
  // Fingers 20 px down: tilt, as a downward drag.
  swipe(0, -20);
  assert.deepEqual([ctl.current().angleX, ctl.current().angleY], [20, 340]);
  // A diagonal uses both deltas of the one event.
  swipe(8, 12);
  assert.deepEqual([ctl.current().angleX, ctl.current().angleY], [17, 338]);
  // One pixel is a quarter degree at once; nothing waits in a remainder.
  const n = changes();
  swipe(-1, 0);
  assert.equal(changes(), n + 1);
  assert.equal(ctl.current().angleY, 338.25);
  swipe(0, -3);
  assert.equal(ctl.current().angleX, 17.75);
  // A big flick wraps into 0..360.
  swipe(-2000, 0); // 500 degrees: 338.25 + 500 = 838.25 -> 118.25
  assert.equal(ctl.current().angleY, 118.25);
  for (let i = 0; i < 50; i++) swipe(-37, 23);
  const a = ctl.current();
  assert.ok(a.angleY >= 0 && a.angleY < 360 && !Number.isInteger(a.angleY));
  assert.ok(a.angleX === 360 - MAX_TILT_DEGREES, `tilt stopped at the limit, got ${a.angleX}`);
  assert.equal(a.zoom, OBLIQUE.zoom, 'a swipe does not zoom');
  // A drag afterwards starts from the swiped angles, without a jump.
  el.fire('pointerdown', { clientX: 100, clientY: 100, timeStamp: t + 500 });
  el.fire('pointermove', { clientX: 110, clientY: 100, timeStamp: t + 520 });
  assert.equal(ctl.current().angleY, wrapAngle(a.angleY + 5));
  assert.equal(ctl.current().angleX, a.angleX);
  el.fire('pointerup', { clientX: 110, clientY: 100, timeStamp: t + 540 });
});

test('shift + two-finger swipe pans with the fingers on both axes', () => {
  const start = { ...OBLIQUE };
  const { el, ctl } = rig(start);
  el.fire('wheel', { deltaX: -30, deltaY: 20, wheelDeltaX: 90, wheelDeltaY: -60, shiftKey: true, timeStamp: 1000 });
  // Fingers moved 30 px right and 20 px up: the orbit centre follows them.
  const [cx, cy] = toClient(start, centreOf(start));
  const [ax, ay] = toClient(ctl.current(), centreOf(start));
  near(ax, cx + 30, 0.05, 'centre x');
  near(ay, cy - 20, 0.05, 'centre y');
  const c = ctl.current();
  assert.deepEqual([c.angleX, c.angleY, c.zoom], [start.angleX, start.angleY, start.zoom]);
});

test('pinch as ctrl + wheel zooms toward the pointer, smoothly and multiplicatively', () => {
  const start = { ...OBLIQUE };
  const { el, ctl } = rig(start);
  el.rect = RECT;
  // Fingers apart (Chrome reports deltaY < 0): closer.
  el.fire('wheel', { deltaY: -10, ctrlKey: true, clientX: 200, clientY: 500, timeStamp: 1000 });
  near(ctl.current().zoom, start.zoom * Math.exp(-0.1 * PINCH_GAIN), 1e-6, 'pinch out, at PINCH_GAIN of the finger spread');
  assertStaysUnder(start, ctl.current(), 200, 500, 'pinch');
  el.fire('wheel', { deltaY: -2.5, ctrlKey: true, clientX: 200, clientY: 500, timeStamp: 1016 });
  el.fire('wheel', { deltaY: 12.5, ctrlKey: true, clientX: 200, clientY: 500, timeStamp: 1032 });
  near(ctl.current().zoom, start.zoom, 1e-6, 'in and out by the same amount cancel');
  assert.deepEqual([ctl.current().angleX, ctl.current().angleY], [start.angleX, start.angleY], 'a pinch never orbits');
  // A pixel-mode ctrl + wheel that looks like a notch is still a pinch, at
  // PINCH_GAIN (clamped to 0.7 e a event), never a 10% step.
  const z0 = ctl.current().zoom;
  el.fire('wheel', { deltaY: 100, wheelDeltaY: -120, ctrlKey: true, clientX: 200, clientY: 500, timeStamp: 3000 });
  near(ctl.current().zoom, z0 * Math.exp(0.7 * PINCH_GAIN), 1e-6, 'notch-like ctrl + wheel is a pinch');
  // Ctrl + a line-mode wheel (a real wheel, as Firefox reports it) is a 10% notch.
  const z1 = ctl.current().zoom;
  el.fire('wheel', { deltaMode: 1, deltaY: 3, ctrlKey: true, clientX: 200, clientY: 500, timeStamp: 4000 });
  near(ctl.current().zoom, z1 / NOTCH_ZOOM, 1e-6, 'ctrl + line-mode notch');
});

test('Safari gestures: pinch zooms toward the pointer once, twist turns angleY, every gesture event is cancelled', () => {
  const start = { ...OBLIQUE };
  const { el, ctl, interrupts } = rig(start);
  el.rect = RECT;
  const p0 = el.prevented;
  el.fire('gesturestart', { scale: 1, rotation: 0, clientX: 600, clientY: 200, timeStamp: 1000 });
  assert.equal(interrupts(), 1, 'a gesture stops a flight');
  el.fire('gesturechange', { scale: 2, rotation: 0, clientX: 600, clientY: 200, timeStamp: 1016 });
  near(ctl.current().zoom, start.zoom / Math.pow(2, PINCH_GAIN), 1e-6, 'fingers twice as far apart: zoom divided by 2 to the PINCH_GAIN');
  assertStaysUnder(start, ctl.current(), 600, 200, 'gesture pinch');
  // Safari's ctrl + wheel for the same pinch is ignored.
  const z = ctl.current().zoom;
  el.fire('wheel', { deltaY: -8, ctrlKey: true, clientX: 600, clientY: 200, timeStamp: 1020 });
  assert.equal(ctl.current().zoom, z, 'not zoomed twice');
  el.fire('gesturechange', { scale: 1, rotation: 0, clientX: 600, clientY: 200, timeStamp: 1032 });
  near(ctl.current().zoom, start.zoom, 1e-6, 'back to the start scale');
  // A pinch's small twist does nothing; past the threshold it turns from
  // where the fingers are, clockwise down in angleY.
  el.fire('gesturechange', { scale: 1, rotation: 4, clientX: 600, clientY: 200, timeStamp: 1048 });
  assert.equal(ctl.current().angleY, 330);
  el.fire('gesturechange', { scale: 1, rotation: 10, clientX: 600, clientY: 200, timeStamp: 1064 });
  assert.equal(ctl.current().angleY, 330, 'no jump when the twist starts');
  el.fire('gesturechange', { scale: 1, rotation: 25.5, clientX: 600, clientY: 200, timeStamp: 1080 });
  assert.equal(ctl.current().angleY, 314.5, 'fractional, nothing latched');
  el.fire('gesturechange', { scale: 1, rotation: 5, clientX: 600, clientY: 200, timeStamp: 1096 });
  assert.equal(ctl.current().angleY, 335, 'counter-clockwise turns back up');
  assert.equal(ctl.current().angleX, 15, 'a twist does not tilt');
  el.fire('gestureend', { scale: 1, rotation: 5, timeStamp: 1112 });
  assert.equal(el.prevented - p0, 9, 'every gesture event and the wheel are cancelled');
  // No position on the event: the last hover position is the pivot.
  el.fire('pointermove', { clientX: 250, clientY: 450, timeStamp: 2000 });
  el.fire('gesturestart', { scale: 1, rotation: 0, clientX: undefined, clientY: undefined, timeStamp: 2100 });
  const before = ctl.current();
  el.fire('gesturechange', { scale: 1.25, rotation: 0, clientX: undefined, clientY: undefined, timeStamp: 2116 });
  assertStaysUnder(before, ctl.current(), 250, 450, 'gesture at the hover position');
  // On a touch screen the fingers are touch pointers; their gestures are ignored.
  const z2 = ctl.current().zoom;
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 5, clientX: 100, clientY: 100, timeStamp: 3000 });
  el.fire('gesturechange', { scale: 3, rotation: 0, clientX: 100, clientY: 100, timeStamp: 3016 });
  assert.equal(ctl.current().zoom, z2);
  el.fire('pointerup', { pointerType: 'touch', pointerId: 5, clientX: 100, clientY: 100, timeStamp: 3032 });
  ctl.detach();
  assert.equal(el.count(), 0, 'gesture listeners removed too');
});

test('Safari gestures blocked by a held button resume from where the fingers are', () => {
  const start = { ...OBLIQUE };
  const { el, ctl } = rig(start);
  el.rect = RECT;
  const g = (type: string, scale: number, rotation: number, t: number): void =>
    el.fire(type, { scale, rotation, clientX: 600, clientY: 200, timeStamp: t });
  // Scale: the pinch goes on while a right-button pan is held; once it is
  // released the next 1% spread is a 1% zoom, not a jump.
  g('gesturestart', 1, 0, 1000);
  el.fire('pointerdown', { button: 2, clientX: 400, clientY: 300, timeStamp: 1010 });
  g('gesturechange', 3, 0, 1016);
  assert.equal(ctl.current().zoom, start.zoom, 'ignored while the button is held');
  el.fire('pointerup', { button: 2, clientX: 400, clientY: 300, timeStamp: 1020 });
  g('gesturechange', 3.03, 0, 1032);
  near(ctl.current().zoom, start.zoom / Math.pow(1.01, PINCH_GAIN), 1e-6, 'a 1% spread, not threefold');
  g('gestureend', 3.03, 0, 1048);
  // Twist: live at 10 degrees, then held through 90, then one more degree.
  g('gesturestart', 1, 0, 2000);
  g('gesturechange', 1, 10, 2016);
  assert.equal(ctl.current().angleY, 330);
  el.fire('pointerdown', { button: 2, clientX: 400, clientY: 300, timeStamp: 2020 });
  g('gesturechange', 1, 90, 2032);
  el.fire('pointerup', { button: 2, clientX: 400, clientY: 300, timeStamp: 2040 });
  assert.equal(ctl.current().angleY, 330, 'ignored while the button is held');
  g('gesturechange', 1, 91, 2048);
  assert.equal(ctl.current().angleY, 329, 'one degree, not 81');
  // A twist that passes the threshold while blocked starts from there too.
  g('gesturestart', 1, 0, 3000);
  el.fire('pointerdown', { button: 2, clientX: 400, clientY: 300, timeStamp: 3010 });
  g('gesturechange', 1, 40, 3016);
  el.fire('pointerup', { button: 2, clientX: 400, clientY: 300, timeStamp: 3020 });
  g('gesturechange', 1, 42, 3032);
  assert.equal(ctl.current().angleY, 329, 'the twist goes live here, without a jump');
  g('gesturechange', 1, 44, 3048);
  assert.equal(ctl.current().angleY, 327);
});

test('a wheel stream keeps its first classification; a gap starts a new one', () => {
  const start = { ...OBLIQUE };
  const { el, ctl } = rig(start);
  // A Safari mouse notch, then in the same stream an event that alone would
  // read as a trackpad (both axes): still a mouse, so it zooms and does not orbit.
  el.fire('wheel', { deltaY: MAC_NOTCH_PX, wheelDeltaY: -12, timeStamp: 1000 });
  el.fire('wheel', { deltaX: 2, deltaY: 3, timeStamp: 1000 + WHEEL_STREAM_GAP_MS - 10 });
  assert.deepEqual([ctl.current().angleX, ctl.current().angleY], [start.angleX, start.angleY]);
  assert.ok(ctl.current().zoom > start.zoom / NOTCH_ZOOM, 'the second event zoomed out a little more');
  // After a gap the same event is a trackpad: it orbits (by under a degree,
  // so add another).
  const t = 1000 + 3 * WHEEL_STREAM_GAP_MS;
  el.fire('wheel', { deltaX: -2, deltaY: 3, timeStamp: t });
  el.fire('wheel', { deltaX: -2, deltaY: 0, timeStamp: t + 16 });
  assert.equal(ctl.current().angleY, 331);
});

test('lastWheelDevice reports the last stream classified; a pixel pinch leaves it alone', () => {
  const { el, ctl } = rig({ ...OBLIQUE });
  assert.equal(ctl.lastWheelDevice, null, 'nothing seen yet');
  el.fire('wheel', { deltaY: MAC_NOTCH_PX, wheelDeltaY: -12, timeStamp: 1000 });
  assert.equal(ctl.lastWheelDevice, 'mouse');
  el.fire('wheel', { deltaX: -2, deltaY: 3, timeStamp: 2000 });
  assert.equal(ctl.lastWheelDevice, 'trackpad');
  // A ctrl + wheel in pixels is a pinch whatever it would be classed as.
  el.fire('wheel', { deltaY: 100, ctrlKey: true, timeStamp: 3000 });
  assert.equal(ctl.lastWheelDevice, 'trackpad');
  // A ctrl + wheel in lines is a real wheel.
  el.fire('wheel', { deltaY: 3, deltaMode: 1, ctrlKey: true, timeStamp: 4000 });
  assert.equal(ctl.lastWheelDevice, 'mouse');
  ctl.detach();
  assert.equal(ctl.lastWheelDevice, 'mouse', 'kept after detach');
});

test('momentum: a wheel stream begun before a fly-to neither stops nor moves it; a new stream does', () => {
  const start = { ...OBLIQUE };
  const target = camera({ angleX: 40, angleY: 100, distance: -3000, zoom: 0.5, panX: 10, panY: 20, panZ: 30 });
  const { el, ctl, interrupts } = rig(start);
  const f = new CameraFlight(ctl);
  ctl.onDoubleClick = () => f.start(target);
  const swipe = (t: number): void => el.fire('wheel', { deltaX: -12, wheelDeltaX: 36, timeStamp: t });

  // A swipe, then the fingers lift and momentum keeps coming every 16 ms.
  for (let t = 1000; t <= 1064; t += 16) swipe(t);
  assert.notEqual(ctl.current().angleY, start.angleY, 'the swipe orbited');
  assert.equal(interrupts(), 1, 'only the stream start interrupts');
  // A double-click (a trackpad click) in the middle of the momentum.
  el.fire('pointerdown', { clientX: 400, clientY: 300, timeStamp: 1070 });
  el.fire('pointerup', { clientX: 400, clientY: 300, timeStamp: 1075 });
  swipe(1080);
  swipe(1096);
  el.fire('pointerdown', { clientX: 400, clientY: 300, timeStamp: 1100 });
  el.fire('pointerup', { clientX: 400, clientY: 300, timeStamp: 1105 });
  assert.ok(f.active, 'the double-click started the flight');
  // Momentum before the flight's first frame: ignored.
  const atStart = ctl.current();
  swipe(1112);
  assert.ok(f.active, 'momentum before the first frame does not stop it');
  assert.deepEqual(ctl.current(), atStart, 'nor move the camera');
  // Momentum between frames, all the way to landing.
  let t = 1128;
  for (let frame = 1120; frame <= 1120 + FLY_SECONDS * 1000 + 20; frame += 16) {
    f.step(frame);
    swipe(t);
    t += 16;
  }
  assert.equal(f.active, false);
  assert.deepEqual(ctl.current(), { ...target }, 'landed exactly on the target');
  // Momentum after landing (same stream): still nothing.
  swipe(t);
  swipe(t + 16);
  assert.deepEqual(ctl.current(), { ...target });
  // A new swipe after a gap is the user again: it moves the camera.
  const fresh = t + 16 + WHEEL_STREAM_GAP_MS + 50;
  swipe(fresh);
  assert.equal(ctl.current().angleY, wrapAngle(target.angleY + 3));

  // A new stream during a flight stops it where it is.
  f.start(start);
  f.step(fresh + 1000);
  f.step(fresh + 1100);
  assert.ok(f.active);
  swipe(fresh + 1100 + WHEEL_STREAM_GAP_MS + 50);
  assert.equal(f.active, false, 'a new stream interrupts');

  // A flight started without a press (the F key) during a stream: the stream
  // does not stop it, and once it is under way the stream is ignored.
  const s0 = fresh + 5000;
  swipe(s0);
  swipe(s0 + 16);
  f.start(target);
  swipe(s0 + 32);
  assert.ok(f.active, 'not stopped by the stream that was already running');
  f.step(s0 + 40);
  const flying = ctl.current();
  swipe(s0 + 48);
  assert.deepEqual(ctl.current(), flying, 'and not moved by it');

  // Ctrl pressed during killed momentum (a ctrl-click on a Mac) does not
  // revive the stream: the flight goes on and nothing pinch-zooms.
  const c0 = s0 + 5000;
  swipe(c0);
  el.fire('pointerdown', { clientX: 400, clientY: 300, timeStamp: c0 + 5 });
  el.fire('pointerup', { clientX: 400, clientY: 300, timeStamp: c0 + 10 });
  swipe(c0 + 16);
  el.fire('pointerdown', { clientX: 400, clientY: 300, timeStamp: c0 + 20 });
  el.fire('pointerup', { clientX: 400, clientY: 300, timeStamp: c0 + 25 });
  f.step(c0 + 30);
  assert.ok(f.active, 'the double-click started a flight');
  const mid = ctl.current();
  el.fire('wheel', { deltaX: -12, deltaY: 8, wheelDeltaX: 36, ctrlKey: true, timeStamp: c0 + 32 });
  el.fire('wheel', { deltaX: -12, deltaY: 8, wheelDeltaX: 36, ctrlKey: true, timeStamp: c0 + 48 });
  assert.ok(f.active, 'a ctrl flip in the same stream does not stop the flight');
  assert.deepEqual(ctl.current(), mid, 'nor zoom or orbit');
  // After a real gap a ctrl + wheel is a new stream: a pinch that stops it.
  el.fire('wheel', { deltaY: 8, ctrlKey: true, timeStamp: c0 + 48 + WHEEL_STREAM_GAP_MS + 50 });
  assert.equal(f.active, false, 'a pinch after a gap interrupts');
  assert.notEqual(ctl.current().zoom, mid.zoom, 'and zooms');
  f.dispose();
});

test('a press that starts no fly-to leaves a running wheel stream live', () => {
  const start = { ...OBLIQUE };
  const { el, ctl, doubles } = rig(start);
  el.rect = RECT;
  // A trackpad swipe every 16 ms: 12 px is 3 degrees of angleY per event.
  const swipe = (t: number): void => el.fire('wheel', { deltaX: -12, wheelDeltaX: 36, timeStamp: t });
  for (let t = 1000; t <= 1064; t += 16) swipe(t);
  const a0 = ctl.current().angleY;
  // A single click mid-stream: not a double-click, no flight.
  el.fire('pointerdown', { clientX: 400, clientY: 300, timeStamp: 1070 });
  el.fire('pointerup', { clientX: 400, clientY: 300, timeStamp: 1075 });
  assert.equal(doubles.length, 0);
  swipe(1080);
  swipe(1096);
  assert.equal(ctl.current().angleY, wrapAngle(a0 + 6), 'the swipe keeps orbiting after a click');
  // A right-button press pans; the wheel waits while it is held and resumes after.
  el.fire('pointerdown', { button: 2, clientX: 400, clientY: 300, timeStamp: 1100 });
  swipe(1112);
  assert.equal(ctl.current().angleY, wrapAngle(a0 + 6), 'not while the button is held');
  el.fire('pointerup', { button: 2, clientX: 400, clientY: 300, timeStamp: 1120 });
  swipe(1128);
  assert.equal(ctl.current().angleY, wrapAngle(a0 + 9), 'resumes after the press');
  // A touch tap mid-stream leaves it live too.
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 9, clientX: 100, clientY: 100, timeStamp: 1130 });
  el.fire('pointerup', { pointerType: 'touch', pointerId: 9, clientX: 100, clientY: 100, timeStamp: 1135 });
  swipe(1144);
  assert.equal(ctl.current().angleY, wrapAngle(a0 + 12), 'resumes after a touch');

  // A mouse wheel spun continuously keeps zooming across a click.
  const z0 = ctl.current().zoom;
  const notch = (t: number): void => el.fire('wheel', { deltaY: 100, wheelDeltaY: -120, clientX: 450, clientY: 320, timeStamp: t });
  const m0 = 1144 + 3 * WHEEL_STREAM_GAP_MS;
  notch(m0);
  notch(m0 + 40);
  el.fire('pointerdown', { clientX: 450, clientY: 320, timeStamp: m0 + 50 });
  el.fire('pointerup', { clientX: 450, clientY: 320, timeStamp: m0 + 55 });
  notch(m0 + 80);
  near(ctl.current().zoom, z0 / Math.pow(NOTCH_ZOOM, 3), 1e-6, 'three notches, the one after the click included');
});

// ------------------------------------------------------------------ grab pan, tilt limit, pivots

function tilted(angleX: number, over: Partial<LayoutCamera> = {}): LayoutCamera {
  return camera({ angleX, angleY: 37, distance: -3000, zoom: 0.7, posX: 10, panX: 120, panY: -40, panZ: 300, ...over });
}

// Moves the mouse from (x0, y0) to (x1, y1) in n steps with the given press.
function dragMouse(el: FakeElement, x0: number, y0: number, x1: number, y1: number, press: Record<string, unknown>, n = 10, each?: (i: number) => void): void {
  el.fire('pointerdown', { clientX: x0, clientY: y0, ...press });
  for (let i = 1; i <= n; i++) {
    el.fire('pointermove', { clientX: x0 + ((x1 - x0) * i) / n, clientY: y0 + ((y1 - y0) * i) / n, ...press });
    if (each) each(i);
  }
  el.fire('pointerup', { clientX: x1, clientY: y1, ...press });
}

test('grab pan keeps the pressed point under the cursor at any tilt, with and without roll', () => {
  const presses: [string, Record<string, unknown>][] = [
    ['middle', { button: 1 }],
    ['right', { button: 2 }],
    ['shift + left', { button: 0, shiftKey: true }],
    ['ctrl + left', { button: 0, ctrlKey: true }], // a Mac's Ctrl-click
  ];
  for (const roll of [0, 25]) {
    for (const tilt of [0, 30, 60, 85]) {
      for (const [name, press] of presses) {
        const start = tilted(tilt, { angleZ: roll });
        const { el, ctl } = rig(start);
        const grabbed = underPointer(start, 300, 200);
        dragMouse(el, 300, 200, 640, 470, press, 10, (i) => {
          const [x, y] = toClient(ctl.current(), grabbed);
          near(x, 300 + (340 * i) / 10, 1, `${name} tilt ${tilt} roll ${roll} step ${i} x`);
          near(y, 200 + (270 * i) / 10, 1, `${name} tilt ${tilt} roll ${roll} step ${i} y`);
        });
        assert.deepEqual([ctl.current().angleX, ctl.current().angleY, ctl.current().zoom], [start.angleX, start.angleY, start.zoom]);
      }
    }
  }
});

test('grab pan is the same at another distance and window size', () => {
  const start = tilted(40, { distance: -300, zoom: 3 });
  const { el, ctl } = rig(start);
  el.rect = { left: 0, top: 0, width: 300, height: 900 };
  const grabbed = worldAtDepth(start, -0.6, 0, Math.fround(start.distance) * Math.fround(start.zoom), projectionMatrix(300, 900)[0], projectionMatrix(300, 900)[5]);
  assert.ok(grabbed);
  // (-0.6, 0) is client x 60 of 300, y 450 of 900.
  dragMouse(el, 60, 450, 220, 100, { button: 1 });
  const e = apply(viewMatrix(ctl.current()), grabbed);
  const c = apply(projectionMatrix(300, 900), [e[0], e[1], e[2]]);
  near(((c[0] / c[3] + 1) / 2) * 300, 220, 1, 'x');
  near(((1 - c[1] / c[3]) / 2) * 900, 100, 1, 'y');
});

test('grab pan has no direction change across 45 and 135 degrees of tilt', () => {
  for (const [lo, hi] of [[40, 50], [130, 140]]) {
    let prev: V3 | null = null;
    let first: V3 | null = null;
    for (let a = lo; a <= hi; a += 0.5) {
      const cam = tilted(a, { panX: 0, panY: 0, panZ: 0, posX: 0 });
      const before = { ...cam };
      assert.ok(panPixels(cam, 50, 30, 800, 600));
      const d: V3 = [cam.panX - before.panX, cam.panY - before.panY, cam.panZ - before.panZ];
      if (!first) first = d;
      if (prev) {
        const step = Math.hypot(d[0] - prev[0], d[1] - prev[1], d[2] - prev[2]);
        assert.ok(step < 0.03 * Math.hypot(...d), `pan vector jumps by ${step} at ${a} degrees`);
      }
      prev = d;
    }
    assert.ok(first);
  }
});

test('grabPan does nothing for a point behind the camera', () => {
  const cam = camera({ distance: -1000 });
  const proj = projectionMatrix(800, 600);
  assert.equal(grabPan(cam, [0, 0, 5000], 0, 0, proj[0], proj[5]), false);
  assert.deepEqual([cam.panX, cam.panY, cam.panZ], [0, 0, 0]);
  assert.equal(worldAtDepth(camera({ distance: 0 }), 0, 0, 0, proj[0], proj[5]), null);
});

test('a 5000 px vertical drag never passes the tilt limit, either way', () => {
  const lo = 360 - MAX_TILT_DEGREES;
  const inBand = (a: number): boolean => a <= MAX_TILT_DEGREES || a >= lo;
  for (const [dy, edge] of [[5000, MAX_TILT_DEGREES], [-5000, lo]] as const) {
    const { el, ctl } = rig({ ...OBLIQUE });
    dragMouse(el, 100, 100, 100, 100 + dy, {}, 50, () => assert.ok(inBand(ctl.current().angleX), `angleX ${ctl.current().angleX}`));
    assert.equal(ctl.current().angleX, edge);
  }
  // Reversing from the stop moves at once, with no dead travel.
  const { el, ctl } = rig({ ...OBLIQUE });
  el.fire('pointerdown', { clientX: 100, clientY: 100 });
  el.fire('pointermove', { clientX: 100, clientY: 3000 });
  assert.equal(ctl.current().angleX, MAX_TILT_DEGREES);
  el.fire('pointermove', { clientX: 100, clientY: 2990 });
  assert.equal(ctl.current().angleX, MAX_TILT_DEGREES - 5);
  // Trackpad and the helper hold the same limit.
  assert.equal(tiltBy(88, 10), MAX_TILT_DEGREES);
  assert.equal(tiltBy(2, -10), 352);
  assert.equal(tiltBy(352, -100), 360 - MAX_TILT_DEGREES);
  el.fire('pointerup', { clientX: 100, clientY: 2990 });
  for (let i = 0; i < 40; i++) el.fire('wheel', { deltaX: 0, deltaY: -300, wheelDeltaX: 0, wheelDeltaY: 900, timeStamp: 100000 + i * 16 });
  assert.equal(ctl.current().angleX, MAX_TILT_DEGREES);
});

test('a camera past the tilt limit is not snapped by a drag; it moves back only', () => {
  // Past the down limit and upside down.
  const { el, ctl } = rig(camera({ angleX: 120, angleY: 30 }));
  el.fire('pointerdown', { clientX: 100, clientY: 100 });
  el.fire('pointermove', { clientX: 140, clientY: 100 }); // sideways only
  assert.equal(ctl.current().angleX, 120, 'no snap at drag start');
  assert.equal(ctl.current().angleY, 50);
  el.fire('pointermove', { clientX: 140, clientY: 140 }); // further down: refused
  assert.equal(ctl.current().angleX, 120);
  el.fire('pointermove', { clientX: 140, clientY: 120 }); // 20 px back up: 10 degrees
  assert.equal(ctl.current().angleX, 110);
  el.fire('pointermove', { clientX: 140, clientY: -4000 }); // far back: stops at the edge
  assert.equal(ctl.current().angleX, MAX_TILT_DEGREES);
  el.fire('pointerup', { clientX: 140, clientY: -4000 });
  // Past the up limit.
  const up = rig(camera({ angleX: 265 }));
  up.el.fire('pointerdown', { clientX: 100, clientY: 100 });
  up.el.fire('pointermove', { clientX: 100, clientY: 60 }); // further up: refused
  assert.equal(up.ctl.current().angleX, 265);
  up.el.fire('pointermove', { clientX: 100, clientY: 68 }); // 8 px back down: 4 degrees
  assert.equal(up.ctl.current().angleX, 269);
  up.el.fire('pointermove', { clientX: 100, clientY: 4000 });
  assert.equal(up.ctl.current().angleX, 360 - MAX_TILT_DEGREES);
  // set() and a fly-to write what they are given.
  up.ctl.set(camera({ angleX: 180 }));
  assert.equal(up.ctl.current().angleX, 180);
  up.ctl.setAnimated(camera({ angleX: 100 }));
  assert.equal(up.ctl.current().angleX, 100);
});

test('rotate about a picked point keeps it at the same screen position', () => {
  const P: V3 = [140, 60, -220];
  for (const how of ['mouse', 'touch', 'trackpad'] as const) {
    const start = tilted(30);
    const { el, ctl } = rig(start);
    ctl.pointAt = () => P;
    const [px, py] = toClient(start, P);
    if (how === 'mouse') {
      dragMouse(el, px, py, px + 220, py - 90, {}, 8, () => {
        const [x, y] = toClient(ctl.current(), P);
        near(x, px, 1, 'x');
        near(y, py, 1, 'y');
      });
    } else if (how === 'touch') {
      el.fire('pointerdown', { pointerType: 'touch', pointerId: 4, clientX: px, clientY: py });
      el.fire('pointermove', { pointerType: 'touch', pointerId: 4, clientX: px - 150, clientY: py + 60 });
      el.fire('pointerup', { pointerType: 'touch', pointerId: 4, clientX: px - 150, clientY: py + 60 });
    } else {
      el.fire('wheel', { deltaX: -30, deltaY: -10, wheelDeltaX: 90, wheelDeltaY: 30, clientX: px, clientY: py, timeStamp: 1000 });
      el.fire('wheel', { deltaX: -50, deltaY: 40, wheelDeltaX: 150, wheelDeltaY: -120, clientX: px + 400, clientY: py, timeStamp: 1016 });
    }
    const now = ctl.current();
    assert.notEqual(now.angleY, start.angleY, `${how} turned`);
    const [x, y] = toClient(now, P);
    near(x, px, 1, `${how} x`);
    near(y, py, 1, `${how} y`);
    assert.equal(now.distance, start.distance);
    assert.equal(now.zoom, start.zoom);
  }
  // Pushed into the tilt limit the point still holds.
  const start = tilted(30);
  const { el, ctl } = rig(start);
  ctl.pointAt = () => P;
  const [px, py] = toClient(start, P);
  dragMouse(el, px, py, px + 50, py + 4000, {}, 20);
  assert.equal(ctl.current().angleX, MAX_TILT_DEGREES);
  const [x, y] = toClient(ctl.current(), P);
  near(x, px, 1, 'limit x');
  near(y, py, 1, 'limit y');
});

test('rotate on empty space keeps the orbit centre and the pan; pointAt null and unset are empty space', () => {
  for (const mode of ['null', 'unset'] as const) {
    const start = tilted(30);
    const { el, ctl } = rig(start);
    if (mode === 'null') ctl.pointAt = () => null;
    const [cx, cy] = toClient(start, centreOf(start));
    dragMouse(el, 200, 200, 330, 270, {}, 6);
    const now = ctl.current();
    assert.notEqual(now.angleY, start.angleY);
    assert.deepEqual([now.panX, now.panY, now.panZ], [start.panX, start.panY, start.panZ], 'pan untouched');
    const [x, y] = toClient(now, centreOf(now));
    near(x, cx, 0.01, `${mode} centre x`);
    near(y, cy, 0.01, `${mode} centre y`);
  }
});

test('a press asks pointAt once, however far it drags; a trackpad stream asks once', () => {
  const calls: [number, number][] = [];
  const { el, ctl } = rig(tilted(30));
  ctl.pointAt = (x, y) => {
    calls.push([x, y]);
    return null;
  };
  dragMouse(el, 120, 130, 400, 300, {}, 25);
  assert.deepEqual(calls, [[120, 130]]);
  dragMouse(el, 120, 130, 400, 300, { button: 1 }, 25);
  assert.equal(calls.length, 2, 'a pan press asks once too');
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 70, clientY: 80 });
  el.fire('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 170, clientY: 80 });
  el.fire('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 270, clientY: 80 });
  el.fire('pointerup', { pointerType: 'touch', pointerId: 2, clientX: 270, clientY: 80 });
  assert.equal(calls.length, 3);
  const n = calls.length;
  for (let i = 0; i < 12; i++) el.fire('wheel', { deltaX: -6, deltaY: -3, wheelDeltaX: 18, wheelDeltaY: 9, clientX: 500, clientY: 250, timeStamp: 10000 + i * 16 });
  assert.equal(calls.length, n + 1, 'one stream, one pick');
  assert.deepEqual(calls[n], [500, 250]);
  el.fire('wheel', { deltaX: -6, deltaY: -3, wheelDeltaX: 18, wheelDeltaY: 9, clientX: 510, clientY: 260, timeStamp: 20000 });
  assert.equal(calls.length, n + 2, 'a new stream picks again');
});

test('angles move in fractional degrees for mouse, touch, trackpad and twist', () => {
  const start = camera({ angleX: 20, angleY: 100 });
  const mouse = rig(start);
  mouse.el.fire('pointerdown', { clientX: 100, clientY: 100 });
  mouse.el.fire('pointermove', { clientX: 105, clientY: 101 });
  assert.deepEqual([mouse.ctl.current().angleX, mouse.ctl.current().angleY], [20.5, 102.5]);
  mouse.el.fire('pointermove', { clientX: 106, clientY: 101 });
  assert.equal(mouse.ctl.current().angleY, 103, 'one pixel is half a degree');

  const touch = rig(start);
  touch.el.fire('pointerdown', { pointerType: 'touch', pointerId: 9, clientX: 100, clientY: 100 });
  touch.el.fire('pointermove', { pointerType: 'touch', pointerId: 9, clientX: 107, clientY: 100 });
  assert.equal(touch.ctl.current().angleY, 103.5);

  const pad = rig(start);
  pad.el.fire('wheel', { deltaX: -1, deltaY: -1, wheelDeltaX: 3, wheelDeltaY: 3, timeStamp: 1000 });
  assert.deepEqual([pad.ctl.current().angleX, pad.ctl.current().angleY], [20.25, 100.25]);

  const twist = rig(start);
  twist.el.fire('gesturestart', { scale: 1, rotation: 0, timeStamp: 1000 });
  twist.el.fire('gesturechange', { scale: 1, rotation: 7, timeStamp: 1016 });
  twist.el.fire('gesturechange', { scale: 1, rotation: 8.5, timeStamp: 1032 });
  assert.equal(twist.ctl.current().angleY, 98.5);
  assert.equal(twist.ctl.current().angleX, 20);
});

test('shift + left drag asks pointAt and grabs the picked point at its own depth', () => {
  const P: V3 = [140, 60, -220];
  const start = tilted(50);
  const { el, ctl } = rig(start);
  ctl.pointAt = () => P;
  const [px, py] = toClient(start, P);
  dragMouse(el, px, py, px - 160, py + 120, { shiftKey: true }, 8, () => undefined);
  const [x, y] = toClient(ctl.current(), P);
  near(x, px - 160, 1, 'x');
  near(y, py + 120, 1, 'y');
});

test('the trackpad swipe orbit with a picked point asks once and keeps the point still', () => {
  const P: V3 = [-90, 30, 140];
  const start = tilted(35);
  const { el, ctl } = rig(start);
  let asked = 0;
  ctl.pointAt = () => {
    asked++;
    return P;
  };
  const [px, py] = toClient(start, P);
  for (let i = 0; i < 20; i++) el.fire('wheel', { deltaX: -9, deltaY: 4, wheelDeltaX: 27, wheelDeltaY: -12, clientX: px, clientY: py, timeStamp: 1000 + i * 16 });
  assert.equal(asked, 1);
  const [x, y] = toClient(ctl.current(), P);
  near(x, px, 1, 'x');
  near(y, py, 1, 'y');
});

// ---------------------------------------------------------------- gesture speeds (setRates)

// The rates for the Scene drawer's Controls with some changed (controls.ts).
const ratesWith = (changes: Partial<typeof DEFAULT_CONTROLS>) => cameraRates({ ...DEFAULT_CONTROLS, ...changes });

test('a controller starts at the constant rates, bit for bit, and the default Controls set the same', () => {
  const { ctl } = rig({ ...OBLIQUE });
  const r = ctl.rates;
  assert.ok(r.pinchGain === PINCH_GAIN && r.orbitPxPerDegree === ORBIT_PX_PER_DEGREE && r.degreesPerPx === DEGREES_PER_PX && r.notchZoom === NOTCH_ZOOM);
  assert.deepEqual(r, { ...DEFAULT_CAMERA_RATES });
  ctl.setRates(cameraRates(DEFAULT_CONTROLS));
  assert.deepEqual(ctl.rates, { ...DEFAULT_CAMERA_RATES });
});

test('the default rates give the numbers each gesture gave before they could change', () => {
  // The same events as the tests above, after setRates with the defaults.
  const drag = rig({ ...OBLIQUE });
  drag.ctl.setRates(cameraRates(DEFAULT_CONTROLS));
  drag.el.fire('pointerdown', { clientX: 100, clientY: 100 });
  drag.el.fire('pointermove', { clientX: 180, clientY: 59 });
  assert.deepEqual([drag.ctl.current().angleX, drag.ctl.current().angleY], [354.5, 10], 'drag: half a degree a pixel');
  const swipe = rig({ ...OBLIQUE });
  swipe.ctl.setRates(cameraRates(DEFAULT_CONTROLS));
  swipe.el.fire('wheel', { deltaX: -1, deltaY: 0, wheelDeltaX: 3, wheelDeltaY: 0, timeStamp: 1000 });
  assert.equal(swipe.ctl.current().angleY, 330.25, 'swipe: a quarter degree a pixel');
  const wheel = rig({ ...OBLIQUE });
  wheel.ctl.setRates(cameraRates(DEFAULT_CONTROLS));
  wheel.el.rect = RECT;
  wheel.el.fire('wheel', { deltaY: -100, wheelDeltaY: 120, clientX: 650, clientY: 150, timeStamp: 1000 });
  near(wheel.ctl.current().zoom, OBLIQUE.zoom * 0.9, 1e-6, 'wheel: 10% a notch');
  const pinch = rig({ ...OBLIQUE });
  pinch.ctl.setRates(cameraRates(DEFAULT_CONTROLS));
  pinch.el.rect = RECT;
  pinch.el.fire('wheel', { deltaY: -10, ctrlKey: true, clientX: 200, clientY: 500, timeStamp: 1000 });
  near(pinch.ctl.current().zoom, OBLIQUE.zoom * Math.exp(-0.1 / 5), 1e-6, 'pinch: a fifth of the finger spread');
});

test('drag speed scales mouse and one-finger turns in proportion', () => {
  for (const speed of [0.5, 2]) {
    const { el, ctl } = rig({ ...OBLIQUE }); // angleX 15, angleY 330
    ctl.setRates(ratesWith({ dragSpeed: speed }));
    el.fire('pointerdown', { clientX: 100, clientY: 100 });
    el.fire('pointermove', { clientX: 180, clientY: 92 }); // dx 80, dy -8
    assert.equal(ctl.current().angleY, wrapAngle(330 + 80 * DEGREES_PER_PX * speed), `mouse at ${speed}x`);
    assert.equal(ctl.current().angleX, wrapAngle(15 - 8 * DEGREES_PER_PX * speed), `mouse tilt at ${speed}x`);
    el.fire('pointerup', { clientX: 180, clientY: 92 });
    const t = rig({ ...OBLIQUE });
    t.ctl.setRates(ratesWith({ dragSpeed: speed }));
    t.el.fire('pointerdown', { pointerType: 'touch', pointerId: 7, clientX: 100, clientY: 100 });
    t.el.fire('pointermove', { pointerType: 'touch', pointerId: 7, clientX: 140, clientY: 100 });
    assert.equal(t.ctl.current().angleY, wrapAngle(330 + 40 * DEGREES_PER_PX * speed), `touch at ${speed}x`);
  }
});

test('swipe speed scales the trackpad two-finger orbit in proportion, and nothing else', () => {
  for (const speed of [0.25, 0.5, 2, 3]) {
    const { el, ctl } = rig({ ...OBLIQUE });
    ctl.setRates(ratesWith({ swipeSpeed: speed }));
    el.fire('wheel', { deltaX: -40, deltaY: -8, wheelDeltaX: 120, wheelDeltaY: 24, timeStamp: 1000 });
    near(ctl.current().angleY, wrapAngle(330 + (40 / ORBIT_PX_PER_DEGREE) * speed), 1e-9, `turn at ${speed}x`);
    near(ctl.current().angleX, 15 + (8 / ORBIT_PX_PER_DEGREE) * speed, 1e-9, `tilt at ${speed}x`);
    // A mouse drag on the same controller still turns at the drag rate.
    el.fire('pointerdown', { clientX: 100, clientY: 100, timeStamp: 2000 });
    const before = ctl.current().angleY;
    el.fire('pointermove', { clientX: 110, clientY: 100, timeStamp: 2016 });
    near(ctl.current().angleY, wrapAngle(before + 10 * DEGREES_PER_PX), 1e-9, 'drag unchanged');
  }
});

test('pinch speed scales the ctrl + wheel pinch and the Safari pinch in proportion; the touch pinch follows the fingers', () => {
  for (const speed of [0.2, 0.5, 3, 4]) {
    const gain = PINCH_GAIN * speed;
    const w = rig({ ...OBLIQUE });
    w.el.rect = RECT;
    w.ctl.setRates(ratesWith({ pinchSpeed: speed }));
    w.el.fire('wheel', { deltaY: -10, ctrlKey: true, clientX: 200, clientY: 500, timeStamp: 1000 });
    near(w.ctl.current().zoom, OBLIQUE.zoom * Math.exp(-0.1 * gain), 1e-6, `ctrl + wheel at ${speed}x`);
    assertStaysUnder(OBLIQUE, w.ctl.current(), 200, 500, 'still toward the pointer');
    const g = rig({ ...OBLIQUE });
    g.el.rect = RECT;
    g.ctl.setRates(ratesWith({ pinchSpeed: speed }));
    g.el.fire('gesturestart', { scale: 1, rotation: 0, clientX: 600, clientY: 200, timeStamp: 1000 });
    g.el.fire('gesturechange', { scale: 2, rotation: 0, clientX: 600, clientY: 200, timeStamp: 1016 });
    near(g.ctl.current().zoom, OBLIQUE.zoom / Math.pow(2, gain), 1e-6, `Safari at ${speed}x`);
    // In log terms the zoom moved speed times as far as at the default.
    near(Math.log(OBLIQUE.zoom / g.ctl.current().zoom), speed * Math.log(Math.pow(2, PINCH_GAIN)), 1e-5, 'proportional');
  }
  // Touch: two fingers twice as far apart zoom by 2 at any pinch speed.
  const t = rig({ ...OBLIQUE });
  t.el.rect = RECT;
  t.ctl.setRates(ratesWith({ pinchSpeed: 4 }));
  t.el.fire('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 300, clientY: 300 });
  t.el.fire('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 400, clientY: 300 });
  t.el.fire('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 500, clientY: 300 });
  const touched = t.ctl.current().zoom;
  const ref = rig({ ...OBLIQUE });
  ref.el.rect = RECT;
  ref.el.fire('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 300, clientY: 300 });
  ref.el.fire('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 400, clientY: 300 });
  ref.el.fire('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 500, clientY: 300 });
  assert.equal(touched, ref.ctl.current().zoom);
});

test('the wheel notch setting is the zoom of one mouse notch, in and out, ctrl + line mode too', () => {
  for (const percent of [2, 5, 20, 30]) {
    const k = 1 - percent / 100;
    const { el, ctl } = rig({ ...OBLIQUE });
    el.rect = RECT;
    ctl.setRates(ratesWith({ wheelPercent: percent }));
    el.fire('wheel', { deltaY: -100, wheelDeltaY: 120, clientX: 650, clientY: 150, timeStamp: 1000 });
    near(ctl.current().zoom, OBLIQUE.zoom * k, 1e-6, `one notch in at ${percent}%`);
    el.fire('wheel', { deltaY: 100, wheelDeltaY: -120, clientX: 650, clientY: 150, timeStamp: 2000 });
    near(ctl.current().zoom, OBLIQUE.zoom, 1e-6, 'and back out');
    el.fire('wheel', { deltaMode: 1, deltaY: 3, ctrlKey: true, clientX: 200, clientY: 500, timeStamp: 3000 });
    near(ctl.current().zoom, OBLIQUE.zoom / k, 1e-6, `ctrl + line-mode notch at ${percent}%`);
  }
});

test('setRates applies at the next event, moves nothing, and keeps the rate for an unusable value', () => {
  const { el, ctl, changes, interrupts } = rig({ ...OBLIQUE });
  ctl.setRates({ degreesPerPx: 1 });
  assert.equal(changes(), 0, 'no onChange');
  assert.equal(interrupts(), 0, 'no interrupt');
  assert.deepEqual(ctl.current(), { ...OBLIQUE }, 'the camera did not move');
  // Mid-drag: the next move uses the new rate from the last position.
  el.fire('pointerdown', { clientX: 100, clientY: 100 });
  el.fire('pointermove', { clientX: 110, clientY: 100 });
  assert.equal(ctl.current().angleY, 340);
  ctl.setRates({ degreesPerPx: 2 });
  el.fire('pointermove', { clientX: 120, clientY: 100 });
  assert.equal(ctl.current().angleY, 0, '340 + 10 px at 2 degrees');
  el.fire('pointerup', { clientX: 120, clientY: 100 });
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    ctl.setRates({ pinchGain: bad, orbitPxPerDegree: bad, degreesPerPx: bad, notchZoom: bad });
  }
  ctl.setRates({ notchZoom: 1 });
  ctl.setRates({ notchZoom: 1.2 });
  assert.deepEqual(ctl.rates, { ...DEFAULT_CAMERA_RATES, degreesPerPx: 2 }, 'unusable values change nothing');
  // The copy it returns is not the controller's own.
  const r = ctl.rates;
  r.notchZoom = 0.5;
  assert.equal(ctl.rates.notchZoom, NOTCH_ZOOM);
});
