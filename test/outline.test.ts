// The selected model's outline (src/web/outline.ts): the padded box projected
// with the renderer's own view and projection, edges behind the camera cut at
// the near plane or dropped, nothing without a model with lights.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aimGuide, BRACKET_FRACTION, MAX_SEGMENTS, outlineSegments, SEGMENT_FLOATS } from '../src/web/outline.ts';
import { cameraMatrices, projectionMatrix } from '../src/web/camera.ts';
import { padBox } from '../src/web/pick.ts';
import { mat4Identity, mat4Multiply, mat4MulVec4 } from '../src/core/math.ts';
import type { Mat4 } from '../src/core/math.ts';
import type { LayoutCamera } from '../src/core/layout.ts';

type V3 = [number, number, number];

const W = 1600;
const H = 900;

function model(min: V3, max: V3, nodeCount = 50): { nodeCount: number; bboxMin: V3; bboxMax: V3 } {
  return { nodeCount, bboxMin: min, bboxMax: max };
}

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

// A world point to drawing-buffer pixels, y down: an independent projection.
function project(view: Mat4, proj: Mat4, p: V3): [number, number] {
  const c = mat4MulVec4(mat4Multiply(proj, view), [p[0], p[1], p[2], 1]);
  return [((c[0] / c[3] + 1) / 2) * W, ((1 - c[1] / c[3]) / 2) * H];
}

function paddedCorners(min: V3, max: V3): V3[] {
  const lo = [0, 0, 0];
  const hi = [0, 0, 0];
  padBox(min, max, lo, hi);
  const out: V3[] = [];
  for (let i = 0; i < 8; i++) out.push([i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]]);
  return out;
}

function points(segs: Float64Array, from: number, to: number): [number, number][] {
  const out: [number, number][] = [];
  for (let s = from; s < to; s++) {
    const at = s * SEGMENT_FLOATS;
    out.push([segs[at], segs[at + 1]], [segs[at + 2], segs[at + 3]]);
  }
  return out;
}

function near(a: [number, number], b: [number, number], eps = 1e-6): boolean {
  return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
}

const out = (): Float64Array => new Float64Array(MAX_SEGMENTS * SEGMENT_FLOATS);

test('nothing is drawn without a selected model or for a model with no lights', () => {
  const { view, proj } = cameraMatrices(camera({}), W, H);
  assert.deepEqual(outlineSegments(undefined, view, proj, W, H, out()), { edges: 0, brackets: 0 });
  assert.deepEqual(outlineSegments(model([0, 0, 0], [0, 0, 0], 0), view, proj, W, H, out()), { edges: 0, brackets: 0 });
  assert.deepEqual(outlineSegments(model([0, 0, 0], [100, 100, 0]), view, proj, 0, H, out()), { edges: 0, brackets: 0 });
});

test('a box in view: 12 edges between its padded corners, projected with the view and projection', () => {
  const cam = camera({ angleX: 15, angleY: 30, distance: -2500, posX: -100 });
  const { view, proj } = cameraMatrices(cam, W, H);
  const min: V3 = [-200, 0, -50];
  const max: V3 = [300, 400, 50];
  const segs = out();
  const counts = outlineSegments(model(min, max), view, proj, W, H, segs);
  assert.equal(counts.edges, 12);
  assert.equal(counts.brackets, 24);
  const corners = paddedCorners(min, max).map((c) => project(view, proj, c));
  // Every edge end is a projected corner, and every corner ends three edges.
  const ends = points(segs, 0, counts.edges);
  for (const e of ends) assert.ok(corners.some((c) => near(c, e, 1e-6)), `edge end ${e} is a corner`);
  for (const c of corners) assert.equal(ends.filter((e) => near(c, e, 1e-6)).length, 3);
  // Each bracket starts at a corner and runs BRACKET_FRACTION along an edge.
  const pc = paddedCorners(min, max);
  for (let s = counts.edges; s < counts.edges + counts.brackets; s++) {
    const at = s * SEGMENT_FLOATS;
    const start: [number, number] = [segs[at], segs[at + 1]];
    const ci = corners.findIndex((c) => near(c, start, 1e-6));
    assert.ok(ci >= 0, 'bracket starts at a corner');
    const end: [number, number] = [segs[at + 2], segs[at + 3]];
    const along = [1, 2, 4].map((bit) => {
      const a = pc[ci];
      const b = pc[ci ^ bit];
      return project(view, proj, [a[0] + (b[0] - a[0]) * BRACKET_FRACTION, a[1] + (b[1] - a[1]) * BRACKET_FRACTION, a[2] + (b[2] - a[2]) * BRACKET_FRACTION]);
    });
    assert.ok(along.some((p) => near(p, end, 1e-6)), 'bracket runs along an edge');
  }
});

test('the box is padded off the lights, as picking pads it', () => {
  // A flat box seen head-on from the origin: its outline is wider than the lights.
  const view = mat4Identity();
  const proj = projectionMatrix(W, H);
  const min: V3 = [-100, -50, -1000];
  const max: V3 = [100, 50, -1000];
  const segs = out();
  const counts = outlineSegments(model(min, max), view, proj, W, H, segs);
  const xs = points(segs, 0, counts.edges).map((p) => p[0]);
  const lights = [project(view, proj, min)[0], project(view, proj, max)[0]];
  assert.ok(Math.min(...xs) < lights[0] - 1);
  assert.ok(Math.max(...xs) > lights[1] + 1);
});

test('a box partly behind the camera keeps what is in front, cut at the near plane', () => {
  // Eye at the origin looking down -z; the near plane is z = -1.
  const view = mat4Identity();
  const proj = projectionMatrix(W, H);
  // Off-centre, so a corner behind the camera, projected mirrored, does not
  // fall on a corner in front.
  const min: V3 = [-100, -60, -500];
  const max: V3 = [150, 100, 500];
  const segs = out();
  const counts = outlineSegments(model(min, max), view, proj, W, H, segs);
  // The 4 edges of the far face (in front) and the 4 running along z, cut;
  // the 4 of the face behind the camera are dropped.
  assert.equal(counts.edges, 8);
  const ends = points(segs, 0, counts.edges);
  for (const e of ends) assert.ok(Number.isFinite(e[0]) && Number.isFinite(e[1]), 'finite');
  const pc = paddedCorners(min, max);
  const zFront = pc[0][2];
  assert.ok(zFront < -1);
  // The cut ends lie where the z edges cross the near plane.
  for (const c of pc.filter((p) => p[2] === zFront)) {
    // At the near plane a point lands far off screen: compare relatively.
    const cut = project(view, proj, [c[0], c[1], -1]);
    assert.ok(Math.abs(cut[0]) > 10 * W, 'the near plane is far off screen');
    assert.ok(ends.some((e) => near(e, cut, 1e-5 * Math.max(Math.abs(cut[0]), Math.abs(cut[1])))), `cut end for corner ${c}`);
  }
  // No end lands on a corner behind the camera (which would project mirrored).
  for (const c of pc.filter((p) => p[2] > 0)) {
    const mirrored = project(view, proj, c);
    assert.ok(!ends.some((e) => near(e, mirrored, 1e-3)));
  }
  // The 12 brackets at the 4 corners in front stay; the 12 behind are gone
  // (each runs only BRACKET_FRACTION of the way, so none reaches the front).
  assert.equal(counts.brackets, 12);
});

test('a box wholly behind the camera draws nothing', () => {
  const view = mat4Identity();
  const proj = projectionMatrix(W, H);
  const counts = outlineSegments(model([-100, -100, 200], [100, 100, 400]), view, proj, W, H, out());
  assert.deepEqual(counts, { edges: 0, brackets: 0 });
});

test('the counts object passed in is reused and reset', () => {
  const view = mat4Identity();
  const proj = projectionMatrix(W, H);
  const counts = { edges: 0, brackets: 0 };
  const segs = out();
  assert.equal(outlineSegments(model([-1, -1, -100], [1, 1, -90]), view, proj, W, H, segs, counts), counts);
  assert.equal(counts.edges, 12);
  outlineSegments(undefined, view, proj, W, H, segs, counts);
  assert.deepEqual(counts, { edges: 0, brackets: 0 });
});

test('aim guide: each lamp numbered in order, the current one marked, a line from it to its aim point', () => {
  const { view, proj } = cameraMatrices(camera({}), W, H);
  const lamps: V3[] = [[-200, 0, 100], [0, 0, 100], [200, 0, 100]];
  const aim: V3 = [0, 150, -50];
  const g = aimGuide(lamps, 1, aim, view, proj, W, H);
  assert.ok(g);
  assert.deepEqual(g.lamps.map((l) => [l.n, l.current]), [[1, false], [2, true], [3, false]]);
  g.lamps.forEach((l, i) => assert.ok(near([l.x, l.y], project(view, proj, lamps[i]), 1e-6), `lamp ${l.n}`));
  assert.ok(g.aim && near(g.aim, project(view, proj, aim), 1e-6));
  assert.ok(g.line);
  assert.ok(near([g.line[0], g.line[1]], project(view, proj, lamps[1]), 1e-6));
  assert.ok(near([g.line[2], g.line[3]], project(view, proj, aim), 1e-6));
  // Past the last lamp (no current), and nothing at all.
  const done = aimGuide(lamps, 3, null, view, proj, W, H);
  assert.ok(done && done.line === null && done.aim === null && done.lamps.every((l) => !l.current));
  assert.equal(aimGuide([], 0, null, view, proj, W, H), null);
  assert.equal(aimGuide(lamps, 0, aim, view, proj, 0, H), null);
});

test('aim guide: a lamp behind the camera is left out, and its line is cut at the near plane', () => {
  // Identity view: the camera at the origin looking down -z.
  const view = mat4Identity();
  const proj = projectionMatrix(W, H);
  const behind: V3 = [0, 0, 50];
  const g = aimGuide([behind, [10, 0, -100]], 0, [0, 0, -200], view, proj, W, H);
  assert.ok(g);
  assert.deepEqual(g.lamps.map((l) => l.n), [2]);
  assert.ok(g.line, 'the part in front is drawn');
  assert.ok(g.aim && near(g.aim, project(view, proj, [0, 0, -200]), 1e-6));
});
