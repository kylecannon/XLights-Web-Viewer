// Fly-to maths and driver (src/web/flyto.ts). Every framing result is checked
// by projecting through cameraMatrices (the matrices the renderer draws with),
// not through flyto's own helpers. A real-show check runs when XLWV_SHOW is set;
// it writes no model names or positions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CameraFlight,
  FLY_SECONDS,
  chooseAngles,
  easeInOut,
  flightSeconds,
  frameBox,
  interpolateCamera,
  lookPoint,
  shortestTurn,
  viewDirection,
} from '../src/web/flyto.ts';
import type { FlightController } from '../src/web/flyto.ts';
import { OrbitController, cameraChoices, cameraMatrices } from '../src/web/camera.ts';
import { padBox } from '../src/web/pick.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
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
    angleY: 5,
    angleZ: 0,
    distance: -2000,
    zoom: 1,
    panX: 0,
    panY: 0,
    panZ: 0,
    zoomCorrX: 0,
    zoomCorrY: 0,
    ...over,
  };
}

// World point -> drawing-buffer pixel (y down) and clip w.
function toScreen(cam: LayoutCamera, p: V3, w: number, h: number): [number, number, number] {
  const { view, proj } = cameraMatrices(cam, w, h);
  const e = [0, 1, 2, 3].map((r) => view[r] * p[0] + view[4 + r] * p[1] + view[8 + r] * p[2] + view[12 + r]);
  const c = [0, 1, 3].map((r) => proj[r] * e[0] + proj[4 + r] * e[1] + proj[8 + r] * e[2] + proj[12 + r] * e[3]);
  return [((c[0] / c[2] + 1) * w) / 2, ((1 - c[1] / c[2]) * h) / 2, c[2]];
}

// Where the box centre lands and how much of the shorter side the box spans.
function framing(cam: LayoutCamera, min: V3, max: V3, w: number, h: number): { dx: number; dy: number; span: number; minW: number } {
  const c: V3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const [cx, cy] = toScreen(cam, c, w, h);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  let minW = Infinity;
  for (let i = 0; i < 8; i++) {
    const p: V3 = [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]];
    const [x, y, cw] = toScreen(cam, p, w, h);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
    minW = Math.min(minW, cw);
  }
  return { dx: cx - w / 2, dy: cy - h / 2, span: Math.max(x1 - x0, y1 - y0) / Math.min(w, h), minW };
}

function assertFramed(target: LayoutCamera, min: V3, max: V3, w: number, h: number, what: string): void {
  const f = framing(target, min, max, w, h);
  assert.ok(Math.hypot(f.dx, f.dy) <= 1, `${what}: centre off by (${f.dx}, ${f.dy}) px`);
  assert.ok(f.span >= 0.55 && f.span <= 0.65, `${what}: span ${f.span}`);
  assert.ok(f.minW > 1, `${what}: every corner beyond the near plane`);
}

const LANDSCAPE = { width: 1600, height: 900 };
const PORTRAIT = { width: 750, height: 1334 };

test('a cube-ish box: centre to the viewport centre, 55-65% of the shorter side, direction kept', () => {
  const cams = [
    camera({}),
    camera({ name: 'oblique', angleX: 15, angleY: 330, distance: -2500, zoom: 0.4, panX: -100, panY: 25, panZ: -150 }),
    camera({ name: 'overhead', angleX: 90, angleY: 0, distance: -5000, panX: -10, panY: -60, panZ: -120 }),
    camera({ name: 'with pos', posX: 300, posY: -50, posZ: 700, angleX: 10, angleY: 40 }),
    camera({ name: 'low', angleX: 355, angleY: 180, distance: -800, zoom: 2.5 }),
    camera({ name: 'rolled', angleX: 25, angleY: 60, angleZ: 15 }),
  ];
  const boxes: [V3, V3][] = [
    [[100, 0, -50], [400, 250, 150]],
    [[-1200, 300, 900], [-1100, 380, 960]],
    [[0, 0, 0], [50, 400, 60]],
  ];
  for (const cam of cams) {
    for (const [min, max] of boxes) {
      for (const vp of [LANDSCAPE, PORTRAIT]) {
        const t = frameBox(cam, min, max, vp);
        assert.equal(t.angleX, cam.angleX, `${cam.name}: angleX kept`);
        assert.equal(t.angleY, cam.angleY, `${cam.name}: angleY kept`);
        assert.equal(t.distance, cam.distance, `${cam.name}: distance kept (zoom carries the depth)`);
        assert.deepEqual([t.posX, t.posY, t.posZ, t.angleZ, t.name], [cam.posX, cam.posY, cam.posZ, cam.angleZ, cam.name]);
        assertFramed(t, min, max, vp.width, vp.height, `${cam.name} ${vp.width}x${vp.height}`);
      }
    }
  }
});

test('a flat panel seen edge-on turns to face the camera side; otherwise kept', () => {
  // A panel in the XY plane (z thin). angleY = 90 looks along +x: edge-on.
  const min: V3 = [0, 0, 0];
  const max: V3 = [600, 300, 2];
  const side = camera({ angleX: 10, angleY: 90 });
  const v0 = viewDirection(side.angleX, side.angleY, 0);
  assert.ok(Math.abs(v0[2]) < 1e-6, 'starts edge-on');
  const t = frameBox(side, min, max, LANDSCAPE);
  assert.ok(Number.isInteger(t.angleY) && Number.isInteger(t.angleX), 'new angles are whole degrees');
  const v = viewDirection(t.angleX, t.angleY, 0);
  assert.ok(Math.abs(v[2]) > 0.9, `faces the panel: ${v}`);
  assert.equal(t.angleX, 10, 'angleX kept');
  // The panel is padded on its thin side (2 < 4), as xLights' selection box is.
  const pmin = [...min];
  const pmax = [...max];
  padBox(min, max, pmin, pmax, 0);
  assertFramed(t, pmin as V3, pmax as V3, 1600, 900, 'edge-on panel');

  // Slightly turned (40 degrees off the panel plane) is not edge-on: kept.
  const ok = camera({ angleX: 10, angleY: 50 });
  assert.deepEqual(chooseAngles(ok, min, max), { angleX: 10, angleY: 50 });

  // From straight above, a standing panel is edge-on too: angleX comes down.
  const top = camera({ angleX: 90, angleY: 0 });
  const tt = chooseAngles(top, min, max);
  assert.equal(tt.angleX, 20);
  assert.ok(Math.abs(viewDirection(tt.angleX, tt.angleY, 0)[2]) > Math.sin((20 * Math.PI) / 180));
});

test('a flat panel lying down, seen level, gets looked down on', () => {
  const min: V3 = [0, 0, 0];
  const max: V3 = [500, 1, 400];
  assert.deepEqual(chooseAngles(camera({ angleX: 0, angleY: 30 }), min, max), { angleX: 30, angleY: 30 });
  assert.deepEqual(chooseAngles(camera({ angleX: 355, angleY: 30 }), min, max), { angleX: 330, angleY: 30 }, 'from below stays below');
  assert.deepEqual(chooseAngles(camera({ angleX: 40, angleY: 30 }), min, max), { angleX: 40, angleY: 30 });
});

test('a line seen end-on turns square to it', () => {
  // A line along x, looked at along x (angleY 90): edge-on.
  const min: V3 = [0, 0, 0];
  const max: V3 = [800, 2, 2];
  const t = chooseAngles(camera({ angleX: 10, angleY: 80 }), min, max);
  assert.equal(t.angleX, 10);
  assert.ok(t.angleY === 0 || t.angleY === 180, `angleY ${t.angleY}`);
  assert.equal(t.angleY, 0, 'the smaller turn');
  // A vertical line from straight above.
  assert.deepEqual(chooseAngles(camera({ angleX: 90, angleY: 45 }), [0, 0, 0], [3, 900, 3]), { angleX: 20, angleY: 45 });
  // A line along x seen from the front is fine.
  assert.deepEqual(chooseAngles(camera({ angleX: 10, angleY: 5 }), min, max), { angleX: 10, angleY: 5 });
  const f = frameBox(camera({ angleX: 10, angleY: 80 }), min, max, PORTRAIT);
  const pmin = [...min];
  const pmax = [...max];
  padBox(min, max, pmin, pmax, 0);
  assertFramed(f, pmin as V3, pmax as V3, PORTRAIT.width, PORTRAIT.height, 'line');
});

test('a single light (zero-size box) is framed as xLights\' 16-unit minimum box', () => {
  const t = frameBox(camera({}), [10, 20, 30], [10, 20, 30], LANDSCAPE);
  assertFramed(t, [2, 12, 22], [18, 28, 38], 1600, 900, 'single light');
});

test('a camera at distance 0 frames by distance instead of zoom', () => {
  const cam = camera({ distance: 0, zoom: 3 });
  const t = frameBox(cam, [0, 0, 0], [200, 200, 200], LANDSCAPE);
  assert.ok(t.distance < 0);
  assert.equal(t.zoom, 1);
  assertFramed(t, [0, 0, 0], [200, 200, 200], 1600, 900, 'distance 0');
});

test('interpolation: exact ends, shortest arc, geometric depth, straight look-point path', () => {
  const a = camera({ angleX: 350, angleY: 10, distance: -2000, zoom: 1, panX: 40 });
  const b = camera({ name: 'b', angleX: 10, angleY: 300, distance: -2000, zoom: 0.25, panX: -300, panY: 80, posZ: 100 });
  const out = { ...a };
  assert.deepEqual(interpolateCamera(a, b, 1, out), b);
  const s = interpolateCamera(a, b, 0, { ...a });
  for (const k of ['angleX', 'angleY', 'distance', 'zoom', 'panX', 'panY', 'panZ', 'posZ'] as const) {
    assert.ok(Math.abs(s[k] - a[k]) < 1e-6 * Math.max(1, Math.abs(a[k])), `${k} at t=0`);
  }
  const m = interpolateCamera(a, b, 0.5, { ...a });
  assert.ok(Math.abs(m.angleX) < 1e-9 || Math.abs(m.angleX - 360) < 1e-9, `angleX through 0: ${m.angleX}`);
  assert.ok(Math.abs(m.angleY - 335) < 1e-9, `angleY 10 -> 300 the short way: ${m.angleY}`);
  // Depth -2000 -> -500 geometrically: -1000 at the middle.
  assert.ok(Math.abs(m.distance * m.zoom + 1000) < 1e-6);
  const la = lookPoint(a);
  const lb = lookPoint(b);
  const lm = lookPoint(m);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(lm[k] - (la[k] + lb[k]) / 2) < 1e-3, `look point ${k}`);
  assert.equal(shortestTurn(350, 10), 20);
  assert.equal(shortestTurn(10, 300), -70);
});

test('flight length: 0 for no move, up to 0.8 s, shorter for short hops', () => {
  const a = camera({});
  assert.equal(flightSeconds(a, { ...a }), 0);
  const small = flightSeconds(a, camera({ angleY: 7 }));
  const big = flightSeconds(a, camera({ angleY: 185, zoom: 0.05, panX: 3000 }));
  assert.ok(small > 0 && small < big, `${small} < ${big}`);
  assert.equal(big, FLY_SECONDS);
  assert.equal(easeInOut(0), 0);
  assert.equal(easeInOut(1), 1);
  assert.equal(easeInOut(0.5), 0.5);
  assert.ok(Math.abs(easeInOut(0.25) + easeInOut(0.75) - 1) < 1e-12);
});

// A controller like OrbitController, recording what the flight writes.
class FakeController implements FlightController {
  cam: LayoutCamera;
  busy = false;
  writes = 0;
  private listeners = new Set<() => void>();
  constructor(cam: LayoutCamera) {
    this.cam = { ...cam };
  }
  current(): LayoutCamera {
    return { ...this.cam };
  }
  setAnimated(cam: LayoutCamera): void {
    this.cam = { ...cam };
    this.writes++;
  }
  addInterruptListener(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  interrupt(): void {
    for (const fn of this.listeners) fn();
  }
  get listenerCount(): number {
    return this.listeners.size;
  }
}

test('CameraFlight steps on the frame time it is given and lands exactly on the target', () => {
  const start = camera({});
  const c = new FakeController(start);
  const f = new CameraFlight(c);
  const min: V3 = [100, 0, 0];
  const max: V3 = [300, 200, 100];
  f.flyToBox(min, max, LANDSCAPE);
  const target = f.target as LayoutCamera;
  assert.ok(f.active);
  const secs = flightSeconds(start, target);
  // The first step fixes the start time: whatever the clock reads, t = 0.
  assert.equal(f.step(50_000), true);
  assert.ok(Math.abs(c.cam.zoom - start.zoom) < 1e-9);
  f.step(50_000 + (secs * 1000) / 2);
  const mid = c.cam.distance * c.cam.zoom;
  assert.ok(mid < start.distance * start.zoom * 0.99 || mid > start.distance * start.zoom * 1.01, 'moved by the middle');
  f.step(50_000 + secs * 1000 + 1);
  assert.deepEqual(c.cam, target);
  assert.equal(f.active, false);
  assert.equal(f.step(60_000), false, 'nothing to do after landing');
  assertFramed(c.cam, min, max, 1600, 900, 'after the flight');
});

test('CameraFlight: input interrupts it where it is; a busy controller stops it; resetTo lands on the saved camera', () => {
  const saved = camera({ name: 'saved', angleX: 12.5, angleY: 341.25, zoom: 0.8, panX: 12 });
  const c = new FakeController(saved);
  const f = new CameraFlight(c);
  f.flyToBox([0, 0, 0], [50, 50, 50], LANDSCAPE);
  f.step(0);
  f.step(200);
  const at = { ...c.cam };
  c.interrupt();
  assert.equal(f.active, false);
  assert.equal(f.step(300), false);
  assert.deepEqual(c.cam, at, 'stays where the interrupt found it');

  f.resetTo(saved);
  f.step(1000);
  f.step(1000 + FLY_SECONDS * 1000);
  assert.deepEqual(c.cam, saved, 'field for field');

  f.resetTo(camera({ angleY: 100 }));
  c.busy = true;
  assert.equal(f.step(5000), false);
  assert.equal(f.active, false);

  // Nothing to do: one step lands.
  c.busy = false;
  f.resetTo(c.current());
  assert.equal(f.step(9000), true);
  assert.equal(f.active, false);

  f.dispose();
  assert.equal(c.listenerCount, 0, 'dispose removes the interrupt listener');
});

test('CameraFlight on a real OrbitController: set() interrupts, setAnimated() does not', () => {
  const ctl = new OrbitController(camera({}));
  let changes = 0;
  ctl.onChange = () => changes++;
  const f = new CameraFlight(ctl);
  f.flyToBox([0, 0, 0], [100, 100, 100], LANDSCAPE);
  f.step(0);
  f.step(100);
  assert.ok(f.active);
  assert.equal(changes, 2, 'each step notifies onChange once');
  ctl.set(camera({ angleY: 50 }));
  assert.equal(f.active, false);
  assert.equal(ctl.current().angleY, 50);
  f.dispose();
});

// The wiring the player uses: a double-click on the controller starts a flight
// from inside the pointerup handler, and the click events themselves must not
// stop it. A fake element stands in for the canvas.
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
  // The wheel zooms toward the pointer, which needs the element's box.
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 800, height: 600 };
  }
  fire(type: string, init: Record<string, unknown>): void {
    const e = { type, pointerId: 1, pointerType: 'mouse', button: 0, shiftKey: false, ctrlKey: false, clientX: 0, clientY: 0, timeStamp: 0, deltaX: 0, deltaY: 0, deltaMode: 0, preventDefault() {}, ...init };
    for (const fn of this.listeners.get(type) ?? []) fn(e);
  }
}

test('double-click wiring: the flight starts on the second click and survives it; hover does not stop it, a press or wheel does', () => {
  const el = new FakeCanvas();
  const ctl = new OrbitController(camera({}));
  ctl.attach(el as unknown as HTMLElement);
  const f = new CameraFlight(ctl);
  let doubles = 0;
  ctl.onDoubleClick = () => {
    doubles++;
    f.flyToBox([100, 0, 0], [300, 200, 100], LANDSCAPE);
  };
  const click = (t: number): void => {
    el.fire('pointerdown', { clientX: 400, clientY: 300, timeStamp: t });
    el.fire('pointerup', { clientX: 400, clientY: 300, timeStamp: t + 50 });
  };
  click(1000);
  click(1200);
  assert.equal(doubles, 1);
  assert.ok(f.active);
  f.step(1300);
  f.step(1400);
  assert.ok(f.active, 'still flying after two frames');
  el.fire('pointermove', { clientX: 420, clientY: 310, timeStamp: 1450 }); // hover, no button
  f.step(1500);
  assert.ok(f.active, 'hover does not stop it');
  el.fire('pointerdown', { clientX: 420, clientY: 310, timeStamp: 1550 });
  assert.equal(f.active, false, 'a press stops it');
  el.fire('pointerup', { clientX: 420, clientY: 310, timeStamp: 1600 });

  click(5000);
  click(5200);
  assert.ok(f.active);
  f.step(5300);
  el.fire('wheel', { deltaY: 100, timeStamp: 5350 });
  assert.equal(f.active, false, 'the wheel stops it');

  // Left to run, it lands framed.
  click(9000);
  click(9200);
  f.step(10_000);
  f.step(10_000 + FLY_SECONDS * 1000 + 1);
  assertFramed(ctl.current(), [100, 0, 0], [300, 200, 100], LANDSCAPE.width, LANDSCAPE.height, 'after a double-click');
  f.dispose();
  ctl.detach();
});

// ------------------------------------------------------------------ real show

const SHOW = process.env.XLWV_SHOW;

test('real show: every drawn model framed from every saved camera (XLWV_SHOW)', { skip: !SHOW }, () => {
  const dir = SHOW as string;
  const rgb = fs.readFileSync(path.join(dir, 'xlights_rgbeffects.xml'), 'utf8');
  const netPath = path.join(dir, 'xlights_networks.xml');
  const net = fs.existsSync(netPath) ? fs.readFileSync(netPath, 'utf8') : undefined;
  const layout = loadShowLayout(rgb, net);
  const show = buildShow(layout, { storedOffset: (c) => c });
  const pos = show.pixels.positions;
  let framed = 0;
  let turned = 0;
  for (const cam of cameraChoices(layout.cameras)) {
    for (const m of show.models) {
      if (m.lightCount === 0) continue;
      const min: V3 = [Infinity, Infinity, Infinity];
      const max: V3 = [-Infinity, -Infinity, -Infinity];
      for (let i = m.firstLight; i < m.firstLight + m.lightCount; i++) {
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], pos[i * 3 + k]);
          max[k] = Math.max(max[k], pos[i * 3 + k]);
        }
      }
      for (const vp of [LANDSCAPE, PORTRAIT]) {
        const t = frameBox(cam, min, max, vp);
        const pmin = [...min];
        const pmax = [...max];
        padBox(min, max, pmin, pmax, 0);
        assertFramed(t, pmin as V3, pmax as V3, vp.width, vp.height, 'real model');
        if (t.angleX !== cam.angleX || t.angleY !== cam.angleY) turned++;
        framed++;
      }
    }
  }
  assert.ok(framed > 0);
  console.log(`real show fly-to: ${framed} framings checked, ${turned} turned away from an edge-on view`);
});
