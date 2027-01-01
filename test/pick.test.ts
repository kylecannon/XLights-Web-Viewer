// Picking (src/web/pick.ts) on synthetic lights. Screen positions are worked
// out here through cameraMatrices and a plain matrix multiply, not through the
// picker's own projection. A real-show check runs when XLWV_SHOW is set; it
// writes no model names or positions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Picker, drawnRadiusPx, padBox, rayBoxDistance, screenRay } from '../src/web/pick.ts';
import { cameraChoices, cameraMatrices } from '../src/web/camera.ts';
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
    angleX: 0,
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
const FRONT = camera({});
const VP1 = { width: W, height: H, pixelRatio: 1 };

// World point -> drawing-buffer pixel (y down) and clip w.
function toScreen(cam: LayoutCamera, p: V3, w = W, h = H): [number, number, number] {
  const { view, proj } = cameraMatrices(cam, w, h);
  const e = [0, 1, 2, 3].map((r) => view[r] * p[0] + view[4 + r] * p[1] + view[8 + r] * p[2] + view[12 + r]);
  const c = [0, 1, 3].map((r) => proj[r] * e[0] + proj[4 + r] * e[1] + proj[8 + r] * e[2] + proj[12 + r] * e[3]);
  return [((c[0] / c[2] + 1) * w) / 2, ((1 - c[1] / c[2]) * h) / 2, c[2]];
}

// Builds a light batch from models given as lists of [x, y, z, size, style].
function batch(models: [number, number, number, number?, number?][][]): {
  positions: Float32Array;
  sizePx: Float32Array;
  style: Uint8Array;
  modelStart: Uint32Array;
} {
  const all = models.flat();
  const positions = new Float32Array(all.length * 3);
  const sizePx = new Float32Array(all.length);
  const style = new Uint8Array(all.length);
  const modelStart = new Uint32Array(models.length);
  let i = 0;
  models.forEach((m, mi) => {
    modelStart[mi] = i;
    for (const l of m) {
      positions.set([l[0], l[1], l[2]], i * 3);
      sizePx[i] = l[3] ?? 2;
      style[i] = l[4] ?? 1;
      i++;
    }
  });
  return { positions, sizePx, style, modelStart };
}

function pickAt(p: Picker, cam: LayoutCamera, x: number, y: number, vp = VP1): number {
  const { view, proj } = cameraMatrices(cam, vp.width, vp.height);
  return p.pick(x, y, view, proj, vp);
}

test('each light maps to its model; empty models are skipped', () => {
  // Model 1 has no lights (its start equals model 2's).
  const b = batch([[[0, 0, 0], [10, 0, 0]], [], [[100, 0, 0]]]);
  const p = new Picker(b);
  assert.deepEqual(Array.from(p.modelOfLight), [0, 0, 2]);
  assert.equal(p.modelCount, 3);
  assert.ok(!(p.boxMin[3] <= p.boxMax[3]), 'the empty model has no box');
});

test('a model with no lights is picked by the box given for it (an Image or Label square)', () => {
  const b = batch([[[-200, 0, 0]], [], [[200, 0, 0]]]);
  const p = new Picker(b, null, [undefined, { min: [-50, -40, 0], max: [50, 40, 0] }]);
  assert.ok(p.boxMin[3] <= p.boxMax[3], 'the square has a box');
  const [x, y] = toScreen(FRONT, [10, 10, 0]);
  assert.equal(pickAt(p, FRONT, x, y), 1);
  assert.equal(p.lastVia, 'box');
  const [x0, y0] = toScreen(FRONT, [-200, 0, 0]);
  assert.equal(pickAt(p, FRONT, x0, y0), 0, 'a light still wins at its own spot');
});

test('moveModel: a follower of a moving part is picked where it is drawn now, not where it was saved', () => {
  const b = batch([[[-200, 0, 0]], [[100, 0, 0], [120, 0, 0]], []]);
  const before = b.positions.slice();
  const p = new Picker(b, null, [undefined, undefined, { min: [-20, 150, 0], max: [20, 190, 0] }]);
  const [ox, oy] = toScreen(FRONT, [110, 0, 0]);
  assert.equal(pickAt(p, FRONT, ox, oy), 1);
  // Projected for this camera already: moving must project the model again.
  p.moveModel(1, Float32Array.of(100, -150, 0, 120, -150, 0), undefined);
  p.moveModel(2, null, { min: [180, 150, 0], max: [220, 190, 0] });
  assert.deepEqual(b.positions, before, "the show's own positions are not touched");
  const [nx, ny] = toScreen(FRONT, [120, -150, 0]);
  assert.equal(pickAt(p, FRONT, nx, ny), 1);
  assert.equal(p.lastVia, 'cover');
  assert.equal(pickAt(p, FRONT, ox, oy), -1, 'the empty spot it rested at still picks it');
  const [sx, sy] = toScreen(FRONT, [200, 170, 0]);
  assert.equal(pickAt(p, FRONT, sx, sy), 2);
  const [qx, qy] = toScreen(FRONT, [0, 170, 0]);
  assert.equal(pickAt(p, FRONT, qx, qy), -1, 'the square still picks where it was');
  // out of range and short input change nothing
  p.moveModel(7, Float32Array.of(0, 0, 0), undefined);
  p.moveModel(1, Float32Array.of(0, 0, 0), undefined);
  assert.equal(pickAt(p, FRONT, nx, ny), 1);
});

test('a click on a light picks its model', () => {
  const b = batch([[[-200, 0, 0]], [[200, 50, 0]]]);
  const p = new Picker(b);
  const [x0, y0] = toScreen(FRONT, [-200, 0, 0]);
  const [x1, y1] = toScreen(FRONT, [200, 50, 0]);
  assert.equal(pickAt(p, FRONT, x0, y0), 0);
  assert.equal(p.lastVia, 'cover');
  assert.equal(pickAt(p, FRONT, x1, y1), 1);
  assert.equal(p.lastLight, 1);
});

test('within 12 CSS px of a light is a hit, scaled by the pixel ratio', () => {
  // One light: its box is padded to +-8 units, about +-6 px at this depth, so
  // the box fallback does not reach the test points.
  const b = batch([[[0, 0, 0, 2, 1]]]);
  const p = new Picker(b);
  const [x, y] = toScreen(FRONT, [0, 0, 0]);
  assert.equal(pickAt(p, FRONT, x + 10, y), 0);
  assert.equal(p.lastVia, 'near');
  assert.ok(Math.abs(p.lastDistancePx - 10) < 1e-3);
  // 30 px away: outside 12 px and outside the box.
  assert.equal(pickAt(p, FRONT, x + 30, y), -1);
  assert.equal(p.lastVia, 'none');
  // pixelRatio 2: the floor is 24 drawing-buffer pixels. The box is the same in
  // world units, so use a canvas twice the size (the same CSS view).
  const vp2 = { width: W * 2, height: H * 2, pixelRatio: 2 };
  const [x2, y2] = toScreen(FRONT, [0, 0, 0], W * 2, H * 2);
  assert.equal(pickAt(p, FRONT, x2 + 22, y2, vp2), 0);
  assert.equal(p.lastVia, 'near');
});

test('a light drawn larger than 12 px is hit anywhere on its disc', () => {
  // Style 2 (solid circle): a disc 200 world units across. At depth 1000 with
  // proj[5] = 2.414 and H = 600: radius = 100 * 2.414 * 300 / 1000 = 72.4 px.
  const b = batch([[[0, 0, 0, 200, 2]]]);
  const p = new Picker(b);
  const [x, y, w] = toScreen(FRONT, [0, 0, 0]);
  const r = drawnRadiusPx(200, 2, w, cameraMatrices(FRONT, W, H).proj[5], H);
  assert.ok(Math.abs(r - 72.4264) < 1e-3, `radius ${r}`);
  assert.equal(pickAt(p, FRONT, x + 60, y), 0);
  assert.equal(p.lastVia, 'cover');
  // A point light's radius is (PixelSize + 1) / 2 drawing-buffer pixels.
  assert.equal(drawnRadiusPx(20, 1, 500, 2.4, 600), 10.5);
  assert.equal(drawnRadiusPx(0, 0, 500, 2.4, 600), 1);
});

test('lights at the same screen point: the nearer one wins, whatever the order', () => {
  // Nearly the same direction from the camera, different depths: (0,0,200) at
  // depth 800 and (0,0,-500) at 1500.
  const near: V3 = [0, 0, 200];
  const far: V3 = [0, 0, -500];
  const [xn, yn] = toScreen(FRONT, near);
  const [xf, yf] = toScreen(FRONT, far);
  // Not exactly the same pixel (the (1,1) offset scales with depth), but well
  // within each other's discs.
  assert.ok(Math.hypot(xn - xf, yn - yf) < 1);
  const front = new Picker(batch([[[...near, 4, 1]], [[...far, 4, 1]]]));
  assert.equal(pickAt(front, FRONT, xf, yf), 0);
  const back = new Picker(batch([[[...far, 4, 1]], [[...near, 4, 1]]]));
  assert.equal(pickAt(back, FRONT, xf, yf), 1);

  // Outside both discs and at equal screen distance: the nearer one again.
  assert.equal(pickAt(front, FRONT, xf + 8, yf), 0);
  assert.equal(front.lastVia, 'near');
  assert.equal(pickAt(back, FRONT, xf + 8, yf), 1);
});

test('a covering disc in front beats a nearer centre behind it', () => {
  // A big solid circle in front, and a small light behind whose centre is
  // exactly under the point: the big disc is what is drawn there.
  const b = batch([[[0, 0, -400, 2, 1]], [[30, 0, 300, 120, 2]]]);
  const p = new Picker(b);
  const [x, y] = toScreen(FRONT, [0, 0, -400]);
  assert.equal(pickAt(p, FRONT, x, y), 1);
  assert.equal(p.lastVia, 'cover');
});

test('lights behind the camera are never picked', () => {
  // Camera at depth 1000 looking down -z: z = 1500 is behind it.
  const b = batch([[[0, 0, 1500, 50, 1]], [[400, 300, 0]]]);
  const p = new Picker(b);
  for (let x = 0; x < W; x += 50) for (let y = 0; y < H; y += 50) assert.notEqual(pickAt(p, FRONT, x, y), 0);
});

test('between the lights of a sparse prop, the padded box catches the click', () => {
  // A line of 3 lights 300 units apart along x (y and z extent 0, padded to +-8,
  // plus 3% of 600 = 18). Halfway between two lights is ~70 px from each.
  const b = batch([[[-300, 0, 0], [0, 0, 0], [300, 0, 0]]]);
  const p = new Picker(b);
  const [x, y] = toScreen(FRONT, [150, 10, 0]);
  assert.equal(pickAt(p, FRONT, x, y), 0);
  assert.equal(p.lastVia, 'box');
  // Well above the line: nothing.
  const [xa, ya] = toScreen(FRONT, [150, 80, 0]);
  assert.equal(pickAt(p, FRONT, xa, ya), -1);
});

test("a circle light is hit on its disc in its model's plane, not on a camera-facing one", () => {
  // PixelSize 200 on a model scaled 1 across by 4 up (u = 0.125 x, v = 0.5 y):
  // the disc is 25 world units to each side and 100 up and down, about 18 px
  // and 72 px at depth 1000. The picker used to hit a round 72 px disc.
  const b = { ...batch([[[0, 0, 0, 200, 2]]]), modelDisc: Float32Array.from([0.125, 0, 0, 0, 0.5, 0]) };
  const p = new Picker(b);
  const [x, y] = toScreen(FRONT, [0, 0, 0]);
  const [, yUp] = toScreen(FRONT, [0, 90, 0]);
  const [xSide] = toScreen(FRONT, [20, 0, 0]);
  assert.equal(pickAt(p, FRONT, x, yUp), 0, 'inside the disc, along v');
  assert.equal(p.lastVia, 'cover');
  assert.equal(pickAt(p, FRONT, xSide, y), 0, 'inside the disc, along u');
  assert.equal(p.lastVia, 'cover');
  const [xOut] = toScreen(FRONT, [80, 0, 0]);
  assert.ok(xOut - x > 40, 'outside the disc and the 12 px floor');
  assert.equal(pickAt(p, FRONT, xOut, y), -1, 'beside the disc, where nothing is drawn');

  // Turned 90 degrees about Y (u along -z): seen from the front the disc is
  // edge-on, a line that covers nothing; only its centre's 12 px reach is left.
  const edge = new Picker({ ...batch([[[0, 0, 0, 200, 2]]]), modelDisc: Float32Array.from([0, 0, -0.5, 0, 0.5, 0]) });
  assert.equal(pickAt(edge, FRONT, x + 40, y), -1);
  assert.equal(pickAt(edge, FRONT, x + 5, y), 0);
  assert.equal(edge.lastVia, 'near');
});

test('moveModel: circle lights are hit on their discs as they are turned now, not as they were saved', () => {
  // A disc 100 units to each side of a light, a point light beside its centre
  // behind it, and a turn of 90 degrees about Y, which moves neither light.
  const facing = [0.5, 0, 0, 0, 0.5, 0];
  const edgeOn = [0, 0, -0.5, 0, 0.5, 0];
  const at = Float32Array.of(0, 0, 0);
  const lights = batch([[[0, 0, 0, 200, 2]], [[60, 0, -50]]]);
  const picker = (disc: number[]): Picker => new Picker({ ...lights, modelDisc: Float32Array.from([...disc, ...facing]) });
  const [x, y] = toScreen(FRONT, [60, 0, -50]);
  const [side] = toScreen(FRONT, [-80, 0, 0]);
  const [rim] = toScreen(FRONT, [-160, 0, 0]);

  // Turned edge-on, nothing of the disc is drawn over the light behind it.
  const p = picker(facing);
  assert.equal(pickAt(p, FRONT, x, y), 0);
  p.moveModel(0, at, undefined, edgeOn);
  assert.equal(pickAt(p, FRONT, x, y), 1, 'the light behind a disc turned edge-on');
  assert.equal(pickAt(p, FRONT, side, y), -1);
  // Turned back, and to face the camera from edge-on: the disc covers it again.
  p.moveModel(0, at, undefined, facing);
  const q = picker(edgeOn);
  assert.equal(pickAt(q, FRONT, x, y), 1);
  assert.equal(pickAt(q, FRONT, side, y), -1);
  q.moveModel(0, at, undefined, facing);
  for (const turned of [p, q]) {
    assert.deepEqual([pickAt(turned, FRONT, x, y), pickAt(turned, FRONT, side, y), pickAt(turned, FRONT, rim, y)], [0, 0, -1]);
  }
  // A disc drawn as a point (a 2D layout drops the axes' z) or longer than it
  // was: its reach goes with it, out to the rim.
  const flat = picker([0, 0, 0, 0, 0, 0]);
  assert.equal(pickAt(flat, FRONT, side, y), -1);
  for (const [scale, hit] of [[1, -1], [2, 0], [1, -1]]) {
    flat.moveModel(0, at, undefined, facing.map((v) => v * scale));
    assert.deepEqual([pickAt(flat, FRONT, side, y), pickAt(flat, FRONT, rim, y)], [0, hit], `${scale} times`);
  }
  // Without axes they stay as they are.
  flat.moveModel(0, at, undefined);
  assert.equal(pickAt(flat, FRONT, side, y), 0);
});

test('box fallback: the nearest entry wins, and the smaller box when the ray starts inside both', () => {
  // Two boxes along the view axis, each made of two far-apart corner lights.
  const front: [number, number, number][] = [[-100, -100, 100], [100, 100, 150]];
  const back: [number, number, number][] = [[-300, -300, -300], [300, 300, -200]];
  const [x, y] = toScreen(FRONT, [0, 0, 0]);
  assert.equal(pickAt(new Picker(batch([back, front])), FRONT, x, y), 1);
  assert.equal(pickAt(new Picker(batch([front, back])), FRONT, x, y), 0);

  // rayBoxDistance: origin inside gives 0; behind the origin is a miss.
  assert.equal(rayBoxDistance(0, 0, 0, 0, 0, -1, [-1, -1, -1], [1, 1, 1]), 0);
  assert.equal(rayBoxDistance(0, 0, 10, 0, 0, -1, [-1, -1, -1], [1, 1, 1]), 9);
  assert.equal(rayBoxDistance(0, 0, -10, 0, 0, -1, [-1, -1, -1], [1, 1, 1]), -1);
  assert.equal(rayBoxDistance(5, 0, 10, 0, 0, -1, [-1, -1, -1], [1, 1, 1]), -1);
});

test('screenRay goes through the projected point', () => {
  const { view, proj } = cameraMatrices(camera({ angleX: 20, angleY: 30, panX: 50 }), W, H);
  const target: V3 = [120, -40, 60];
  const [x, y] = toScreen(camera({ angleX: 20, angleY: 30, panX: 50 }), target);
  const r = new Float64Array(6);
  screenRay(x, y, W, H, view, proj, r);
  // Distance from the target to the ray line.
  const v = [target[0] - r[0], target[1] - r[1], target[2] - r[2]];
  const t = v[0] * r[3] + v[1] * r[4] + v[2] * r[5];
  const off = Math.hypot(v[0] - t * r[3], v[1] - t * r[4], v[2] - t * r[5]);
  assert.ok(off < 1e-6 * Math.hypot(...v) + 1e-6, `off ${off}`);
  assert.ok(Math.abs(Math.hypot(r[3], r[4], r[5]) - 1) < 1e-12);
});

test('padBox: thin sides grow by 8 as xLights selection boxes do, plus the fraction', () => {
  const lo = [0, 0, 0];
  const hi = [100, 2, 0];
  padBox([0, 0, 0], [100, 2, 0], lo, hi, 0);
  assert.deepEqual([lo, hi], [[0, -8, -8], [100, 10, 8]]);
  padBox([0, 0, 0], [100, 50, 10], lo, hi, 0.1);
  assert.deepEqual([lo, hi], [[-10, -10, -10], [110, 60, 20]]);
});

test('a camera change is noticed by value; projections are kept until it changes', () => {
  const p = new Picker(batch([[[0, 0, 0]]]));
  const a = cameraMatrices(FRONT, W, H);
  assert.equal(p.useCamera(a.view, a.proj, W, H), true);
  assert.equal(p.useCamera(a.view, a.proj, W, H), false);
  const copy = { view: new Float64Array(a.view), proj: new Float64Array(a.proj) };
  assert.equal(p.useCamera(copy.view, copy.proj, W, H), false, 'equal values, new arrays');
  assert.equal(p.useCamera(a.view, a.proj, W, H + 1), true);
  const b = cameraMatrices(camera({ angleY: 1 }), W, H + 1);
  assert.equal(p.useCamera(b.view, b.proj, W, H + 1), true);
  p.invalidate();
  assert.equal(p.useCamera(b.view, b.proj, W, H + 1), true);
});

test('only the models near the point are projected, once per camera', () => {
  // Three models far apart on screen, 100 lights each.
  const row = (x0: number): [number, number, number][] => Array.from({ length: 100 }, (_, i) => [x0 + (i % 10) * 5, Math.floor(i / 10) * 5, 0] as [number, number, number]);
  const p = new Picker(batch([row(-400), row(0), row(350)]));
  const [x, y] = toScreen(FRONT, [20, 20, 0]);
  assert.equal(pickAt(p, FRONT, x, y), 1);
  assert.equal(p.projectedLights, 100, 'one model projected');
  assert.equal(pickAt(p, FRONT, x + 2, y + 2), 1);
  assert.equal(p.projectedLights, 100, 'same camera: reused');
  const [x2, y2] = toScreen(FRONT, [370, 20, 0]);
  assert.equal(pickAt(p, FRONT, x2, y2), 2);
  assert.equal(p.projectedLights, 200);
  const moved = camera({ angleY: 2 });
  const [x3, y3] = toScreen(moved, [20, 20, 0]);
  assert.equal(pickAt(p, moved, x3, y3), 1);
  assert.equal(p.projectedLights, 300, 'new camera: projected again');
});

// A seeded generator, so the timing data is the same every run.
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// What 14 picks of each kind take: the best time, which is printed, and the
// most lights any one of them projected, which is what makes a pick slow.
// Counted rather than timed, a slow or busy machine gives the same answer; the
// times only have to be ones a click does not feel.
const CLICK_MS = 100;
function timePicks(p: Picker, label: string, points: [number, number][]): { fresh: number; cached: number; hits: number } {
  const cams = [camera({ distance: -6300, angleX: 10, angleY: 5 }), camera({ distance: -6300, angleX: 12, angleY: 355 })];
  const mats = cams.map((c) => cameraMatrices(c, 1920, 1080));
  const vp = { width: 1920, height: 1080, pixelRatio: 2 };
  const fresh: number[] = [];
  const cached: number[] = [];
  const projected = { fresh: 0, cached: 0 };
  let hits = 0;
  for (let k = 0; k < 14; k++) {
    const { view, proj } = mats[k % 2];
    const [x, y] = points[k % points.length];
    const before = p.projectedLights;
    let t = performance.now();
    if (p.pick(x, y, view, proj, vp) >= 0) hits++; // camera changed: projects first
    fresh.push(performance.now() - t);
    const between = p.projectedLights;
    t = performance.now();
    if (p.pick(x + 3, y + 3, view, proj, vp) >= 0) hits++; // same camera: cached
    cached.push(performance.now() - t);
    projected.fresh = Math.max(projected.fresh, between - before);
    projected.cached = Math.max(projected.cached, p.projectedLights - between);
  }
  const after = (a: number[]): number[] => a.slice(4).sort((u, v) => u - v); // after warm-up
  const f = after(fresh);
  const c = after(cached);
  console.log(
    `pick timing, ${label}: camera change + pick best ${f[0].toFixed(2)} / median ${f[f.length >> 1].toFixed(2)} ms; ` +
      `same camera best ${c[0].toFixed(2)} / median ${c[c.length >> 1].toFixed(2)} ms; ` +
      `at most ${projected.fresh} lights projected, then ${projected.cached}; ${hits}/28 hits`,
  );
  assert.ok(f[0] < CLICK_MS, `${label}: camera change + pick ${f[0]} ms`);
  assert.ok(c[0] < CLICK_MS, `${label}: same camera ${c[0]} ms`);
  return { ...projected, hits };
}

test('a million lights: a pick projects a few of them in 1000 models and in one model, and never the same one twice', () => {
  const N = 1_000_000;
  const MODELS = 1000;
  const r = rng(7);
  const positions = new Float32Array(N * 3);
  const sizePx = new Float32Array(N);
  const style = new Uint8Array(N);
  const modelStart = new Uint32Array(MODELS);
  for (let m = 0; m < MODELS; m++) modelStart[m] = (m * N) / MODELS;
  for (let i = 0; i < N; i++) {
    const m = Math.floor(i / (N / MODELS));
    // Models spread over a 4000 x 2000 x 1000 house front.
    const cx = (m % 40) * 100 - 2000;
    const cy = Math.floor(m / 40) * 80 - 1000;
    positions[i * 3] = cx + r() * 80;
    positions[i * 3 + 1] = cy + r() * 60;
    positions[i * 3 + 2] = r() * 1000 - 500;
    sizePx[i] = 1 + Math.floor(r() * 4);
    style[i] = i % 7 === 0 ? 2 : 1;
  }
  // Points over the house front (it spans about x 530..1390, y 335..745 here).
  const points: [number, number][] = [];
  for (let k = 0; k < 7; k++) points.push([600 + ((k * 137) % 700), 350 + ((k * 89) % 380)]);

  let t0 = performance.now();
  const spread = new Picker({ positions, sizePx, style, modelStart });
  console.log(`pick timing: Picker for ${N} lights in ${MODELS} models built in ${(performance.now() - t0).toFixed(1)} ms`);
  const a = timePicks(spread, `${N} lights in ${MODELS} models`, points);
  assert.ok(a.hits > 0);
  assert.ok(a.fresh <= 60_000, `camera change + pick projected ${a.fresh} lights`);
  assert.ok(a.cached <= 15_000, `same camera projected ${a.cached} more`);

  // One model holding every light: its chunks still cull.
  t0 = performance.now();
  const one = new Picker({ positions, sizePx, style, modelStart: Uint32Array.of(0) });
  console.log(`pick timing: Picker for ${N} lights in 1 model built in ${(performance.now() - t0).toFixed(1)} ms`);
  const b = timePicks(one, `${N} lights in 1 model`, points);
  assert.equal(b.hits, 28, 'every click lands inside the one model');
  assert.ok(b.fresh <= 80_000, `camera change + pick projected ${b.fresh} lights`);
  assert.ok(b.cached <= 15_000, `same camera projected ${b.cached} more`);

  // The worst case: lights in random order over the whole front, so every
  // chunk's rectangle covers the point and every light is projected and scanned.
  const scattered = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    scattered[i * 3] = r() * 4000 - 2000;
    scattered[i * 3 + 1] = r() * 2000 - 1000;
    scattered[i * 3 + 2] = r() * 1000 - 500;
  }
  // About 6 ms for a pick after a camera change on an idle machine, near 11 ms
  // when other processes load it.
  const worst = new Picker({ positions: scattered, sizePx, style, modelStart });
  const c = timePicks(worst, `${N} lights scattered at random over ${MODELS} models (every light projected)`, points);
  assert.equal(c.hits, 28);
  assert.equal(c.fresh, N, 'each light once');
  assert.equal(c.cached, 0, 'same camera: none again');
});

// ------------------------------------------------------------------ real show

const SHOW = process.env.XLWV_SHOW;

test('real show: from every saved camera, a click on a model\'s middle light picks that model or one drawn in front of it (XLWV_SHOW)', { skip: !SHOW }, () => {
  const dir = SHOW as string;
  const rgb = fs.readFileSync(path.join(dir, 'xlights_rgbeffects.xml'), 'utf8');
  const netPath = path.join(dir, 'xlights_networks.xml');
  const net = fs.existsSync(netPath) ? fs.readFileSync(netPath, 'utf8') : undefined;
  const layout = loadShowLayout(rgb, net);
  const show = buildShow(layout, { storedOffset: (c) => c });
  const p = new Picker(show.pixels);
  let checked = 0;
  let own = 0;
  for (const cam of cameraChoices(layout.cameras)) {
    const { view, proj } = cameraMatrices(cam, 1600, 900);
    for (let mi = 0; mi < show.models.length; mi++) {
      const m = show.models[mi];
      if (m.lightCount === 0) continue;
      const li = m.firstLight + Math.floor(m.lightCount / 2);
      const pos = show.pixels.positions;
      const [x, y, w] = toScreen(cam, [pos[li * 3], pos[li * 3 + 1], pos[li * 3 + 2]], 1600, 900);
      if (!(w > 1) || x < 0 || y < 0 || x > 1600 || y > 900) continue;
      const got = p.pick(x, y, view, proj, { width: 1600, height: 900, pixelRatio: 1 });
      checked++;
      assert.ok(got >= 0, 'a click on a visible light finds a model');
      if (got === mi) own++;
      else assert.ok(p.lastDepth <= w + 1e-3, 'another model wins only when it is drawn in front');
    }
  }
  assert.ok(checked > 0);
  console.log(`real show pick: ${own}/${checked} middle-light clicks picked their own model`);

  // How much of the screen is empty space (a double-click there resets the view)?
  for (const [ci, cam] of cameraChoices(layout.cameras).entries()) {
    const { view, proj } = cameraMatrices(cam, 1600, 900);
    let empty = 0;
    let lights = 0;
    let boxes = 0;
    for (let gx = 0; gx < 40; gx++) {
      for (let gy = 0; gy < 24; gy++) {
        const got = p.pick(20 + gx * 40, 18 + gy * 37.5, view, proj, { width: 1600, height: 900, pixelRatio: 1 });
        if (got < 0) empty++;
        else if (p.lastVia === 'box') boxes++;
        else lights++;
      }
    }
    console.log(`real show pick grid, camera ${ci}: of 960 points ${lights} hit a light, ${boxes} a model box, ${empty} empty`);
    assert.ok(empty > 0, 'some of the screen is empty space');
  }
});

function pointAtScreen(p: Picker, cam: LayoutCamera, x: number, y: number, vp = VP1): [number, number, number] | null {
  const { view, proj } = cameraMatrices(cam, vp.width, vp.height);
  return p.pickPoint(x, y, view, proj, vp);
}

test('pickPoint: a covered or near light gives that light\'s position, agreeing with pick()', () => {
  const b = batch([[[-200, 0, 0]], [[200, 50, 0]]]);
  const p = new Picker(b);
  const [x1, y1] = toScreen(FRONT, [200, 50, 0]);
  const pt = pointAtScreen(p, FRONT, x1, y1);
  assert.deepEqual(pt, [200, 50, 0]);
  assert.equal(pickAt(p, FRONT, x1, y1), 1, 'pick() names the same prop');
  assert.equal(p.lastLight, 1);
  // Near but not covering: 8 px off still hits the same light.
  const near = pointAtScreen(p, FRONT, x1 + 8, y1);
  assert.deepEqual(near, [200, 50, 0]);
  assert.equal(p.lastVia, 'near');
});

test('pickPoint: of two lights at one screen point, the nearer one', () => {
  const b = batch([[[0, 0, -300]], [[0, 0, 100]]]);
  const p = new Picker(b);
  const [x, y] = toScreen(FRONT, [0, 0, 100]);
  assert.deepEqual(pointAtScreen(p, FRONT, x, y), [0, 0, 100]);
  assert.equal(pickAt(p, FRONT, x, y), 1);
});

test('pickPoint: the box fallback gives the point where the ray enters the padded box', () => {
  const b = batch([[[-300, 0, 0], [0, 0, 0], [300, 0, 0]]]);
  const p = new Picker(b);
  const [x, y] = toScreen(FRONT, [150, 10, 0]);
  const pt = pointAtScreen(p, FRONT, x, y);
  assert.equal(p.lastVia, 'box');
  assert.equal(pickAt(p, FRONT, x, y), 0, 'pick() names the same prop');
  assert.ok(pt);
  // The front face of the padded box is at z = +(8 + 3% of the 600 span) = 26. The
  // camera is 1000 away, so the ray through (150, 10, 0) meets that face at
  // x y scaled by (1000 - 26) / 1000.
  assert.ok(Math.abs(pt[2] - 26) < 0.5, `entry z ${pt[2]}`);
  assert.ok(Math.abs(pt[0] - 146.1) < 0.5 && Math.abs(pt[1] - 9.74) < 0.5, `entry x y ${pt[0]} ${pt[1]}`);
  // Round trip: the entry point is drawn where the click was.
  const [sx, sy] = toScreen(FRONT, pt);
  assert.ok(Math.abs(sx - x) < 0.5 && Math.abs(sy - y) < 0.5);
});

test('pickPoint: a camera inside a prop\'s padded box gets null, not a point at the eye', () => {
  // Two lights far apart around the camera (1000 in front of the origin): the
  // padded box holds the camera, so the ray through the screen centre starts
  // inside it. pick() still names the prop; there is no point to grab.
  const p = new Picker(batch([[[-3000, -500, -3000], [3000, 500, 3000]]]));
  assert.equal(pickAt(p, FRONT, W / 2, H / 2), 0);
  assert.equal(p.lastVia, 'box');
  assert.equal(pointAtScreen(p, FRONT, W / 2, H / 2), null);
});

test('pickPoint: nothing under the point is null, as pick() is -1', () => {
  const p = new Picker(batch([[[-300, 0, 0], [0, 0, 0], [300, 0, 0]]]));
  const [x, y] = toScreen(FRONT, [150, 80, 0]);
  assert.equal(pointAtScreen(p, FRONT, x, y), null);
  assert.equal(pickAt(p, FRONT, x, y), -1);
});
