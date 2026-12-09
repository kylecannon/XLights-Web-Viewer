// Double-click glides (src/web/flyto.ts glideCamera, routeDoubleClick,
// CameraFlight.glideTo) and the orbit focus they leave on the controller
// (src/web/camera.ts). Results are checked through cameraMatrices and the
// inverse of the view matrix, not through flyto's own helpers. Made-up scene:
// one prop (Prop-1), a house wall and the ground.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CameraFlight, FLY_SECONDS, frameBox, glideCamera, glideDistance, glideMinDistance, routeDoubleClick, GLIDE_MIN_UNITS } from '../src/web/flyto.ts';
import type { DoubleClickHost } from '../src/web/flyto.ts';
import { OrbitController, cameraMatrices } from '../src/web/camera.ts';
import { Picker } from '../src/web/pick.ts';
import { SurfaceHits } from '../src/web/surface.ts';
import { mat4Identity, mat4Inverse } from '../src/core/math.ts';
import type { LayoutCamera } from '../src/core/layout.ts';

type V3 = [number, number, number];

function camera(over: Partial<LayoutCamera>): LayoutCamera {
  return {
    name: 'test',
    is3d: true,
    posX: 0,
    posY: 0,
    posZ: 0,
    angleX: 20,
    angleY: 0,
    angleZ: 0,
    distance: -1000,
    zoom: 1,
    panX: 0,
    panY: 0,
    panZ: 0,
    zoomCorrX: 0,
    zoomCorrY: 0,
    ...over,
  };
}

const W = 800;
const H = 600;
const VP = { width: W, height: H, pixelRatio: 1 };

function toScreen(cam: LayoutCamera, p: V3): [number, number, number] {
  const { view, proj } = cameraMatrices(cam, W, H);
  const e = [0, 1, 2, 3].map((r) => view[r] * p[0] + view[4 + r] * p[1] + view[8 + r] * p[2] + view[12 + r]);
  const c = [0, 1, 3].map((r) => proj[r] * e[0] + proj[4 + r] * e[1] + proj[8 + r] * e[2] + proj[12 + r] * e[3]);
  return [((c[0] / c[2] + 1) * W) / 2, ((1 - c[1] / c[2]) * H) / 2, c[2]];
}

// The eye in world space: the inverse view matrix's translation.
function eyeOf(cam: LayoutCamera): V3 {
  const inv = mat4Inverse(cameraMatrices(cam, W, H).view);
  return [inv[12], inv[13], inv[14]];
}

function dist(a: V3, b: V3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function nearV(a: V3 | null, b: V3, what: string): void {
  assert.ok(a && dist(a, b) < 1e-6, `${what}: ${a} vs ${b}`);
}

function assertCentred(cam: LayoutCamera, p: V3, what: string): void {
  const [x, y, w] = toScreen(cam, p);
  assert.ok(Math.hypot(x - W / 2, y - H / 2) <= 0.05, `${what}: drawn at (${x}, ${y})`);
  assert.ok(w > 1, `${what}: in front of the near plane`);
}

// ------------------------------------------------------------------ the target camera

const CAMS = [
  camera({}),
  camera({ name: 'turned', angleX: 35, angleY: 30, distance: -2000, zoom: 0.7, panX: -40, panY: 20, panZ: 60 }),
  camera({ name: 'with pos', posX: 300, posY: -50, posZ: 700, angleX: 10, angleY: 320 }),
  camera({ name: 'rolled', angleX: 25, angleY: 60, angleZ: 15 }),
  camera({ name: 'at distance 0', distance: 0, zoom: 1, panZ: -1200 }),
];

test('glideCamera: the spot centred, at half the eye distance, the angles kept', () => {
  for (const cam of CAMS) {
    const spot: V3 = [60, -40, 120];
    const before = dist(eyeOf(cam), spot);
    const t = glideCamera(cam, spot, GLIDE_MIN_UNITS);
    assertCentred(t, spot, cam.name);
    const after = dist(eyeOf(t), spot);
    assert.ok(Math.abs(after - before / 2) <= before * 1e-5, `${cam.name}: ${after} for ${before}`);
    assert.equal(t.angleX, cam.angleX);
    assert.equal(t.angleY, cam.angleY);
    assert.equal(t.angleZ, cam.angleZ);
    assert.equal(t.posX, cam.posX, 'pos is left as it is');
  }
});

test('glideCamera repeated: halves until the minimum, then holds there; never backs off', () => {
  const spot: V3 = [0, -100, 200];
  let cam = camera({});
  const min = 50;
  const seen: number[] = [];
  for (let i = 0; i < 12; i++) {
    cam = glideCamera(cam, spot, min);
    assertCentred(cam, spot, `glide ${i + 1}`);
    seen.push(dist(eyeOf(cam), spot));
  }
  for (let i = 1; i < seen.length; i++) {
    assert.ok(seen[i] <= seen[i - 1] + 1e-6, `glide ${i + 1} moved away`);
    assert.ok(seen[i] >= min - 1e-3, `glide ${i + 1} at ${seen[i]}`);
  }
  assert.ok(Math.abs(seen[seen.length - 1] - min) < 1e-3, `ends at the minimum: ${seen[seen.length - 1]}`);
  // From nearer than the minimum it only centres.
  const e0 = eyeOf(camera({}));
  const nearSpot: V3 = [e0[0] + 5, e0[1] - 10, e0[2] - 25];
  const close = glideCamera(camera({}), nearSpot, 50);
  assertCentred(close, nearSpot, 'near spot');
  assert.ok(Math.abs(dist(eyeOf(close), nearSpot) - dist(e0, nearSpot)) < 1e-3);
  assert.equal(glideDistance(400, 50), 200);
  assert.equal(glideDistance(80, 50), 50);
  assert.equal(glideDistance(30, 50), 30);
  assert.equal(glideMinDistance(0), GLIDE_MIN_UNITS);
  assert.equal(glideMinDistance(5000), 100);
});

test('glideCamera: with the view blocked it moves along the line of sight, the spot staying where it is on screen', () => {
  const cam = CAMS[1];
  const spot: V3 = [150, -60, 40];
  const [x0, y0] = toScreen(cam, spot);
  const before = dist(eyeOf(cam), spot);
  const t = glideCamera(cam, spot, GLIDE_MIN_UNITS, () => false);
  const [x1, y1] = toScreen(t, spot);
  assert.ok(Math.hypot(x1 - x0, y1 - y0) < 0.05, `moved on screen from (${x0}, ${y0}) to (${x1}, ${y1})`);
  assert.ok(Math.abs(dist(eyeOf(t), spot) - before / 2) <= before * 1e-5);
  assert.equal(t.angleX, cam.angleX);
  assert.equal(t.angleY, cam.angleY);
});

// The 12 triangles of a closed box [a, b].
function boxMesh(a: V3, b: V3): Float32Array {
  const c = (i: number): V3 => [i & 1 ? b[0] : a[0], i & 2 ? b[1] : a[1], i & 4 ? b[2] : a[2]];
  const faces = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]];
  const out: number[] = [];
  for (const f of faces) {
    const q = f.map(c);
    out.push(...q[0], ...q[1], ...q[2], ...q[0], ...q[2], ...q[3]);
  }
  return new Float32Array(out);
}

// A level camera turned by angleY whose eye is at e.
function placed(angleY: number, e: V3): LayoutCamera {
  const c = camera({ angleX: 0, angleY });
  const e0 = eyeOf(c);
  const cam = { ...c, panX: e0[0] - e[0], panY: e0[1] - e[1], panZ: e0[2] - e[2] };
  assert.ok(dist(eyeOf(cam), e) < 1e-3, `placed at ${eyeOf(cam)}`); // float32 pan
  return cam;
}

test('glideCamera: a side wall seen at an angle; the eye stays on the outside, the spot where it was on screen', () => {
  // The house x [-200, 200], y [-100, 150], z [-400, 0], closed or as its one
  // side wall x = 200; the eye outside it at x = 260, looking a little right of -z.
  const sideWall = new Float32Array([200, -100, -400, 200, -100, 0, 200, 150, 0, 200, -100, -400, 200, 150, 0, 200, 150, -400]);
  const cases: [string, Float32Array, [number, number][]][] = [
    ['closed house', boxMesh([-200, -100, -400], [200, 150, 0]), [[5, 200], [10, 100], [15, 20], [15, 100]]],
    ['open wall', sideWall, [[5, 100], [10, 100], [15, 100]]],
  ];
  for (const [what, positions, rows] of cases) {
    const surfaces = new SurfaceHits([{ positions, model: mat4Identity() }], { y: -101, cx: 0, cz: -200, reach: 20000 });
    const picker = new Picker({ positions: new Float32Array(0), sizePx: new Float32Array(0), style: new Uint8Array(0) }, surfaces);
    for (const [angleY, x] of rows) {
      const label = `${what}, angleY ${angleY}, x ${x}`;
      const cam = placed(angleY, [260, 20, 100]);
      const { view, proj } = cameraMatrices(cam, W, H);
      const hit = picker.spotAt(x, H / 2, view, proj, VP);
      assert.equal(hit?.kind, 'mesh', label);
      const spot = hit.point;
      assert.ok(Math.abs(spot[0] - 200) < 1e-3, `${label}: on the side wall at ${spot}`);
      const t = glideCamera(cam, spot, MIN, (a, b, eye) => surfaces.clear(a, b, eye));
      const e = eyeOf(t);
      assert.ok(e[0] > 201, `${label}: the eye at ${e} is behind the wall`);
      const [sx, sy] = toScreen(t, spot);
      assert.ok(Math.hypot(sx - x, sy - H / 2) < 0.05, `${label}: the spot moved on screen to (${sx}, ${sy})`);
      const d0 = dist(eyeOf(cam), spot);
      assert.ok(Math.abs(dist(e, spot) - d0 / 2) < d0 * 1e-5, `${label}: half way`);
      assert.equal(t.angleY, angleY);
    }
  }
});

// ------------------------------------------------------------------ double-click wiring

class FakeCanvas {
  style = { touchAction: '' };
  private listeners = new Map<string, Set<(e: unknown) => void>>();
  private captured = new Set<number>();
  addEventListener(type: string, fn: (e: unknown) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (e: unknown) => void): void {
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
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: W, height: H };
  }
  fire(type: string, init: Record<string, unknown>): void {
    const e = { type, pointerId: 1, pointerType: 'mouse', button: 0, shiftKey: false, ctrlKey: false, clientX: 0, clientY: 0, timeStamp: 0, deltaX: 0, deltaY: 0, deltaMode: 0, preventDefault() {}, ...init };
    for (const fn of this.listeners.get(type) ?? []) fn(e);
  }
}

const GROUND_Y = -100;
const PROP_MIN: V3 = [-600, 0, 0];
const PROP_MAX: V3 = [-560, 0, 0];
const MIN = 20;

// The player's wiring, around a real controller, flight and picker.
function rig(saved: LayoutCamera = camera({})) {
  const el = new FakeCanvas();
  const ctl = new OrbitController(saved);
  ctl.attach(el as unknown as HTMLElement);
  const flight = new CameraFlight(ctl);
  const wallTri = new Float32Array([-200, -100, 0, 200, -100, 0, 200, 150, 0, -200, -100, 0, 200, 150, 0, -200, 150, 0]);
  const surfaces = new SurfaceHits([{ positions: wallTri, model: mat4Identity() }], { y: GROUND_Y, cx: 0, cz: 0, reach: 20000 });
  const picker = new Picker(
    { positions: new Float32Array([...PROP_MIN, ...PROP_MAX]), sizePx: new Float32Array([2, 2]), style: new Uint8Array(2), modelStart: Uint32Array.of(0) },
    surfaces,
  );
  const mats = () => cameraMatrices(ctl.current(), W, H);
  const state = { selected: undefined as string | undefined, actions: [] as string[] };
  ctl.pointAt = (x, y) => picker.pickPoint(x, y, mats().view, mats().proj, VP);
  const host: DoubleClickHost = {
    pickModel: (x, y) => (picker.pickFront(x, y, mats().view, mats().proj, VP) >= 0 ? 'Prop-1' : undefined),
    spotAt: (x, y) => picker.spotAt(x, y, mats().view, mats().proj, VP)?.point ?? null,
    select: (name) => {
      state.selected = name;
    },
    flyTo: () => flight.flyToBox(PROP_MIN, PROP_MAX, VP),
    glideTo: (spot) => flight.glideTo(spot, MIN, (a, b, eye) => surfaces.clear(a, b, eye)),
    resetView: () => {
      state.selected = undefined;
      flight.resetTo(saved);
    },
  };
  ctl.onDoubleClick = (x, y) => state.actions.push(routeDoubleClick(x, y, host));
  let now = 1000;
  const doubleClick = (x: number, y: number): void => {
    for (let i = 0; i < 2; i++) {
      el.fire('pointerdown', { clientX: x, clientY: y, timeStamp: now });
      el.fire('pointerup', { clientX: x, clientY: y, timeStamp: now + 40 });
      now += 150;
    }
  };
  const land = (): void => {
    flight.step(now);
    now += FLY_SECONDS * 1000 + 1;
    flight.step(now);
    now += 1000; // the next click is not a double with the last
    assert.equal(flight.active, false);
  };
  const drag = (x0: number, y0: number, x1: number, y1: number, button = 0): void => {
    el.fire('pointerdown', { clientX: x0, clientY: y0, timeStamp: now, button });
    el.fire('pointermove', { clientX: (x0 + x1) / 2, clientY: (y0 + y1) / 2, timeStamp: now + 10, button });
    el.fire('pointermove', { clientX: x1, clientY: y1, timeStamp: now + 20, button });
    el.fire('pointerup', { clientX: x1, clientY: y1, timeStamp: now + 30, button });
    now += 1000;
  };
  // A point of the top row that shows the sky (no surface, no prop).
  const sky = (): [number, number] => {
    for (let x = 2; x < W; x += 6) {
      if (host.spotAt(x, 3) === null && host.pickModel(x, 3) === undefined) return [x, 3];
    }
    throw new Error('no sky in the top row');
  };
  return { el, ctl, flight, saved, state, doubleClick, land, drag, sky };
}

// The world point under a client position on the wall (z = 0), for a camera.
function wallPointAt(cam: LayoutCamera, x: number, y: number): V3 {
  const { view, proj } = cameraMatrices(cam, W, H);
  const p = new Picker({ positions: new Float32Array(0), sizePx: new Float32Array(0), style: new Uint8Array(0) }, new SurfaceHits([{ positions: new Float32Array([-1e5, -1e5, 0, 1e5, -1e5, 0, 0, 1e5, 0]), model: mat4Identity() }], null));
  const hit = p.spotAt(x, y, view, proj, VP);
  assert.ok(hit);
  return hit.point;
}

test('double-click on a prop selects it and frames it, as before', () => {
  const r = rig();
  const [x, y] = toScreen(r.ctl.current(), [-580, 0, 0]);
  const before = r.ctl.current();
  r.doubleClick(x, y);
  assert.deepEqual(r.state.actions, ['model']);
  assert.equal(r.state.selected, 'Prop-1');
  assert.deepEqual(r.flight.target, frameBox(before, PROP_MIN, PROP_MAX, VP));
  assert.equal(r.ctl.orbitFocus, null);
});

test('double-click on the sky drops the pick and flies back to the saved camera', () => {
  const r = rig();
  const [x, y] = toScreen(r.ctl.current(), [-580, 0, 0]);
  r.doubleClick(x, y);
  r.land();
  assert.equal(r.state.selected, 'Prop-1');
  r.doubleClick(W / 2, 2); // the top of the view looks above the horizon
  assert.deepEqual(r.state.actions, ['model', 'back']);
  assert.equal(r.state.selected, undefined);
  r.land();
  assert.deepEqual(r.ctl.current(), r.saved);
});

test('double-click on the house drops the pick and glides: centred, half way, angles kept; again goes closer', () => {
  const r = rig();
  r.state.selected = 'Prop-1';
  const spot = wallPointAt(r.ctl.current(), 470, 260);
  const d0 = dist(eyeOf(r.ctl.current()), spot);
  r.doubleClick(470, 260);
  assert.deepEqual(r.state.actions, ['glide']);
  assert.equal(r.state.selected, undefined);
  r.land();
  const cam = r.ctl.current();
  assertCentred(cam, spot, 'after the glide');
  assert.ok(Math.abs(dist(eyeOf(cam), spot) - d0 / 2) < d0 * 1e-4);
  assert.equal(cam.angleX, r.saved.angleX);
  assert.equal(cam.angleY, r.saved.angleY);
  r.doubleClick(W / 2, H / 2);
  r.land();
  assert.deepEqual(r.state.actions, ['glide', 'glide']);
  assert.ok(Math.abs(dist(eyeOf(r.ctl.current()), spot) - d0 / 4) < d0 * 1e-3, 'the second glide halves again');
});

test('double-click on the ground glides there; repeated, it stops at the minimum distance', () => {
  const r = rig();
  const cam0 = r.ctl.current();
  const [x, y] = toScreen(cam0, [-300, GROUND_Y, 300]);
  r.doubleClick(x, y);
  r.land();
  assertCentred(r.ctl.current(), [-300, GROUND_Y, 300], 'ground glide');
  for (let i = 0; i < 12; i++) {
    r.doubleClick(W / 2, H / 2);
    r.land();
  }
  const d = dist(eyeOf(r.ctl.current()), [-300, GROUND_Y, 300]);
  assert.ok(Math.abs(d - MIN) < 0.05, `at ${d}`);
  assert.ok(eyeOf(r.ctl.current())[1] > GROUND_Y, 'above the ground');
});

test('double-click on the ground from a level camera moves along the line of sight and stays above the ground', () => {
  const r = rig(camera({ angleX: 0, distance: -800 }));
  const cam0 = r.ctl.current();
  const x = 300;
  const y = 560; // low in the view: the ground in front
  r.doubleClick(x, y);
  r.land();
  const cam = r.ctl.current();
  const eye = eyeOf(cam);
  assert.ok(eye[1] > GROUND_Y + 1, `eye at ${eye[1]}`);
  // The spot is where it was on screen, at half the distance.
  const eye0 = eyeOf(cam0);
  const { view, proj } = cameraMatrices(cam0, W, H);
  const groundOnly = new Picker({ positions: new Float32Array(0), sizePx: new Float32Array(0), style: new Uint8Array(0) }, new SurfaceHits([], { y: GROUND_Y, cx: 0, cz: 0, reach: 20000 }));
  const spot = groundOnly.spotAt(x, y, view, proj, VP)?.point as V3;
  const [sx, sy] = toScreen(cam, spot);
  assert.ok(Math.hypot(sx - x, sy - y) < 0.05, `spot drawn at (${sx}, ${sy})`);
  assert.ok(Math.abs(dist(eye, spot) - dist(eye0, spot) / 2) < 1e-2);
  assert.equal(cam.angleX, 0);
});

test('after a glide a drag on the sky turns around the spot; a drag on the house turns around the house', () => {
  const r = rig();
  const spot = wallPointAt(r.ctl.current(), 330, 330);
  r.doubleClick(330, 330);
  r.land();
  nearV(r.ctl.orbitFocus, spot, 'the focus is the spot');
  const [sx, sy] = r.sky();
  r.drag(sx, sy, sx - 120, sy + 26);
  const cam = r.ctl.current();
  assert.notEqual(cam.angleY, r.saved.angleY, 'it turned');
  assertCentred(cam, spot, 'the spot after the turn');
  // A press on the wall pivots on the wall point pressed, which stays put.
  const pressed: V3 = [-20, 40, 0];
  const [px, py] = toScreen(r.ctl.current(), pressed);
  assert.ok(px > 0 && px < W && py > 0 && py < H, `the wall point is on screen at (${px}, ${py})`);
  nearV(r.ctl.pointAt ? r.ctl.pointAt(px, py) : null, pressed, 'pointAt finds the wall');
  r.drag(px, py, px + 80, py - 10);
  const [qx, qy] = toScreen(r.ctl.current(), pressed);
  assert.ok(Math.hypot(qx - px, qy - py) < 0.05, `pressed wall point at (${qx}, ${qy})`);
  nearV(r.ctl.orbitFocus, spot, 'the focus outlives a turn');
});

test('a glide that ends inside a tall prop\'s padded box: the next double-click glides again, the sky still flies back', () => {
  const ground = { y: -300, cx: 0, cz: 0, reach: 1e5 };
  const cam0 = camera({ angleX: 20, distance: -2000 });
  const click: [number, number] = [W / 2 + 200, H / 2 + 200];
  const m0 = cameraMatrices(cam0, W, H);
  const bare = new Picker({ positions: new Float32Array(0), sizePx: new Float32Array(0), style: new Uint8Array(0) }, new SurfaceHits([], ground));
  const spot = bare.spotAt(click[0], click[1], m0.view, m0.proj, VP)?.point as V3;
  const surfaces = new SurfaceHits([], ground);
  const clear = (a: V3, b: V3, eye: V3): boolean => surfaces.clear(a, b, eye);
  const c = eyeOf(glideCamera(cam0, spot, 10, clear));
  // Prop-1, a base light and a top light, stands around where that glide ends.
  const lights = new Float32Array([c[0] - 60, -300, c[2] - 60, c[0] + 60, c[1] + 100, c[2] + 60]);
  const picker = new Picker({ positions: lights, sizePx: new Float32Array([2, 2]), style: new Uint8Array(2), modelStart: Uint32Array.of(0) }, surfaces);
  let cam = cam0;
  let selected: string | undefined = 'Prop-1';
  const host = (): DoubleClickHost => {
    const { view, proj } = cameraMatrices(cam, W, H);
    return {
      pickModel: (x, y) => (picker.pickFront(x, y, view, proj, VP) >= 0 ? 'Prop-1' : undefined),
      spotAt: (x, y) => picker.spotAt(x, y, view, proj, VP)?.point ?? null,
      select: (name) => {
        selected = name;
      },
      flyTo: () => {},
      glideTo: (s) => {
        cam = glideCamera(cam, s, 10, clear);
      },
      resetView: () => {
        selected = undefined;
        cam = cam0;
      },
    };
  };
  assert.equal(routeDoubleClick(click[0], click[1], host()), 'glide');
  assert.ok(dist(eyeOf(cam), c) < 1e-6, 'the glide ends where the prop stands');
  const { view, proj } = cameraMatrices(cam, W, H);
  assert.equal(picker.pick(W / 2, H / 2, view, proj, VP), 0, "pick() (xLights') still finds the box around the eye");
  // The sky from inside the box: pick() says the prop, the route flies back.
  assert.equal(picker.pick(W / 2, 2, view, proj, VP), 0, "pick() (xLights') finds the box on the sky too");
  const inside = cam;
  assert.equal(routeDoubleClick(W / 2, 2, host()), 'back', 'the sky from inside the box');
  assert.deepEqual(cam, cam0);
  cam = inside;
  selected = 'Prop-1';
  const d1 = dist(eyeOf(cam), spot);
  assert.equal(routeDoubleClick(W / 2, H / 2, host()), 'glide', 'the same spot again');
  assert.ok(Math.abs(dist(eyeOf(cam), spot) - d1 / 2) < d1 * 1e-4, 'closer');
  assert.equal(selected, undefined);
  assert.equal(routeDoubleClick(W / 2, 2, host()), 'back', 'the sky');
  assert.deepEqual(cam, cam0);
});

test('a prop standing behind the house wall: a double-click on the wall glides to the wall, a press pivots on it', () => {
  const cam = camera({ angleX: 0 });
  const { view, proj } = cameraMatrices(cam, W, H);
  const wallTri = new Float32Array([-200, -200, 0, 200, -200, 0, 200, 200, 0, -200, -200, 0, 200, 200, 0, -200, 200, 0]);
  const surfaces = new SurfaceHits([{ positions: wallTri, model: mat4Identity() }], { y: -300, cx: 0, cz: 0, reach: 1e5 });
  const [x, y] = [W / 2 + 30, H / 2 + 20];
  for (const z of [-300, 300]) {
    const picker = new Picker({ positions: new Float32Array([-150, -150, z, 150, 150, z]), sizePx: new Float32Array([2, 2]), style: new Uint8Array(2), modelStart: Uint32Array.of(0) }, surfaces);
    assert.equal(picker.pick(x, y, view, proj, VP), 0, `z ${z}: pick() (xLights') finds the box`);
    const wall = picker.spotAt(x, y, view, proj, VP)?.point as V3;
    assert.ok(Math.abs(wall[2]) < 1e-6, `z ${z}: on the wall`);
    const front = picker.pickFront(x, y, view, proj, VP);
    const point = picker.pickPoint(x, y, view, proj, VP) as V3;
    if (z < 0) {
      assert.equal(front, -1, 'behind the wall: the wall wins');
      nearV(point, wall, 'the pivot is the wall point');
      let glided: V3 | null = null;
      const action = routeDoubleClick(x, y, {
        pickModel: (a, b) => (picker.pickFront(a, b, view, proj, VP) >= 0 ? 'Prop-1' : undefined),
        spotAt: (a, b) => picker.spotAt(a, b, view, proj, VP)?.point ?? null,
        select: () => {},
        flyTo: () => {},
        glideTo: (s) => {
          glided = s;
        },
        resetView: () => {},
      });
      assert.equal(action, 'glide');
      nearV(glided, wall, 'the glide goes to the wall point');
    } else {
      assert.equal(front, 0, 'in front of the wall: the prop wins');
      assert.ok(point[2] > 250, `the pivot is on the prop's box: ${point}`);
    }
  }
});

test('the orbit focus goes with a pan, a wheel zoom, a model fly-to, a fly back and a new camera', () => {
  const r = rig();
  const glide = (): void => {
    r.ctl.set(r.saved);
    r.doubleClick(W / 2, H / 2 + 20);
    r.land();
    assert.deepEqual(r.state.actions.at(-1), 'glide');
    assert.ok(r.ctl.orbitFocus, 'set by the glide');
  };
  glide();
  r.drag(W / 2, 4, W / 2 + 50, 4, 2); // right drag: pan
  assert.equal(r.ctl.orbitFocus, null, 'pan');
  glide();
  r.el.fire('wheel', { clientX: 100, clientY: 100, deltaY: 100, deltaMode: 1, timeStamp: 99_000 });
  assert.equal(r.ctl.orbitFocus, null, 'wheel zoom');
  glide();
  const [x, y] = toScreen(r.ctl.current(), [-580, 0, 0]);
  r.doubleClick(x, y);
  assert.equal(r.ctl.orbitFocus, null, 'model fly-to');
  r.land();
  glide();
  r.doubleClick(...r.sky());
  assert.deepEqual(r.state.actions.at(-1), 'back');
  assert.equal(r.ctl.orbitFocus, null, 'fly back (sky double-click, Esc)');
  r.land();
  glide();
  r.ctl.set(camera({ angleY: 40 }));
  assert.equal(r.ctl.orbitFocus, null, 'set()');
  // With no focus a sky drag turns around the orbit centre: the saved pan stays.
  const before = r.ctl.current();
  const [sx, sy] = r.sky();
  r.drag(sx, sy, sx + 40, sy);
  const after = r.ctl.current();
  assert.notEqual(after.angleY, before.angleY, 'it turned');
  assert.deepEqual([after.panX, after.panY, after.panZ], [before.panX, before.panY, before.panZ]);
});
