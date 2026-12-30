import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseXml, children } from '../src/core/xml.ts';
import type { XmlElement } from '../src/core/xml.ts';
import type { Vec3 } from '../src/core/math.ts';
import type { BuildContext, BuiltModel } from '../src/core/geometry/types.ts';
import { UnsupportedModelError } from '../src/core/geometry/types.ts';
import { buildPolyLine } from '../src/core/geometry/polyline.ts';
import { BezierCurveCubic3D, readPolyPointScreenLocation, prepareToDraw } from '../src/core/geometry/polypoint.ts';

const ctx: BuildContext = { channelsPerNode: 3, nodeChannels: 3, is3d: true, xlightsVersion: '2026.21' };

function polyLine(attrs: Record<string, string>): XmlElement {
  const base: Record<string, string> = {
    name: 'Test',
    DisplayAs: 'Poly Line',
    StringType: 'RGB Nodes',
    Dir: 'L',
    DropPattern: '1',
    LightsPerNode: '1',
    PolyStrings: '1',
    ScaleX: '1',
    ScaleY: '1',
    ScaleZ: '1',
    WorldPosX: '0',
    WorldPosY: '0',
    WorldPosZ: '0',
    cPointData: '',
  };
  const all = { ...base, ...attrs };
  const text = Object.entries(all)
    .map(([k, v]) => `${k}="${v}"`)
    .join(' ');
  return parseXml(`<model ${text}/>`);
}

function close(actual: Vec3, expected: Vec3, tol: number, msg: string): void {
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) <= tol, `${msg}: got [${actual.join(', ')}], want [${expected.join(', ')}]`);
  }
}

function single(m: BuiltModel): Vec3[] {
  return m.nodes.map((n) => {
    assert.equal(n.coords.length, 1);
    return n.coords[0];
  });
}

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

test('3-point straight poly line: even spacing along both segments, world offset and scale applied', () => {
  // L-shape in X then Z; local length 30 + 30, 6 nodes -> one node every 10 units,
  // the first half a gap in.
  const m = buildPolyLine(
    polyLine({
      NumPoints: '3',
      PointData: '0,0,0,30,0,0,30,0,30',
      NodesPerString: '6',
      ScaleX: '2',
      ScaleY: '3',
      ScaleZ: '4',
      WorldPosX: '100',
      WorldPosY: '200',
      WorldPosZ: '300',
    }),
    ctx,
  );
  assert.equal(m.nodes.length, 6);
  assert.equal(m.channelCount, 18);
  assert.deepEqual(
    m.nodes.map((n) => n.offset),
    [0, 3, 6, 9, 12, 15],
  );
  const local: Vec3[] = [
    [5, 0, 0],
    [15, 0, 0],
    [25, 0, 0],
    [30, 0, 5],
    [30, 0, 15],
    [30, 0, 25],
  ];
  const pts = single(m);
  local.forEach((p, i) => close(pts[i], [p[0] * 2 + 100, p[1] * 3 + 200, p[2] * 4 + 300], 1e-3, `node ${i}`));
});

test('oblique 3D segments with negative coordinates and non-unit scale interpolate linearly', () => {
  // dx, dy and dz all non-zero on both segments, far from the 0.9999 threshold.
  const P: Vec3[] = [
    [-40, -10, -20],
    [-10, 20, -50],
    [20, -5, -10],
  ];
  const scale: Vec3 = [1.5, 2, 0.5];
  const wp: Vec3 = [11, -22, 33];
  const m = buildPolyLine(
    polyLine({
      NumPoints: '3',
      PointData: P.flat().join(','),
      NodesPerString: '8',
      ScaleX: String(scale[0]),
      ScaleY: String(scale[1]),
      ScaleZ: String(scale[2]),
      WorldPosX: String(wp[0]),
      WorldPosY: String(wp[1]),
      WorldPosZ: String(wp[2]),
    }),
    ctx,
  );
  // Spacing is measured on the unscaled local points, then the whole line is scaled.
  const len = [dist(P[0], P[1]), dist(P[1], P[2])];
  const total = len[0] + len[1];
  const pts = single(m);
  pts.forEach((p, i) => {
    let s = ((i + 0.5) * total) / 8;
    const seg = s > len[0] ? 1 : 0;
    if (seg === 1) s -= len[0];
    const u = s / len[seg];
    const a = P[seg];
    const b = P[seg + 1];
    const want: Vec3 = [0, 1, 2].map((k) => (a[k] + (b[k] - a[k]) * u) * scale[k] + wp[k]) as Vec3;
    close(p, want, 2e-3, `node ${i}`);
  });
});

test('3-point straight poly line in the XY plane', () => {
  const m = buildPolyLine(polyLine({ NumPoints: '3', PointData: '0,0,0,30,0,0,30,30,0', NodesPerString: '6', WorldPosX: '-7' }), ctx);
  const pts = single(m);
  const want: Vec3[] = [
    [5, 0, 0],
    [15, 0, 0],
    [25, 0, 0],
    [30, 5, 0],
    [30, 15, 0],
    [30, 25, 0],
  ];
  want.forEach((p, i) => close(pts[i], [p[0] - 7, p[1], p[2]], 1e-3, `node ${i}`));
});

// B(t) = (1-t)^3 P0 + 3(1-t)^2 t C0 + 3(1-t) t^2 C1 + t^3 P1
function bezier(p0: Vec3, c0: Vec3, c1: Vec3, p1: Vec3, t: number): Vec3 {
  const u = 1 - t;
  const out: Vec3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    out[i] = u * u * u * p0[i] + 3 * u * u * t * c0[i] + 3 * u * t * t * c1[i] + t * t * t * p1[i];
  }
  return out;
}

test('bezier curve samples: 25 float32 steps plus the end point, de Casteljau positions', () => {
  const c = new BezierCurveCubic3D();
  c.p0 = [0, 0, 0];
  c.p1 = [100, 0, 0];
  c.cp0 = [0, 100, 0];
  c.cp1 = [100, 100, 0];
  c.updatePoints();
  assert.equal(c.points.length, 26);
  for (const k of [0, 5, 12, 13, 24]) {
    const b = bezier(c.p0, c.cp0, c.cp1, c.p1, k / 25);
    close([c.points[k].x, c.points[k].y, c.points[k].z], b, 1e-3, `sample ${k}`);
  }
  close([c.points[25].x, c.points[25].y, c.points[25].z], [100, 0, 0], 0, 'end point');
});

test('curved segment: middle light sits on the chord between the two samples around t = 0.5', () => {
  const p0: Vec3 = [0, 0, 0];
  const p1: Vec3 = [100, 0, 0];
  const c0: Vec3 = [0, 100, 0];
  const c1: Vec3 = [100, 100, 0];
  const m = buildPolyLine(
    polyLine({
      NumPoints: '2',
      PointData: '0,0,0,100,0,0',
      cPointData: '0,0,100,0,100,100,0',
      NodesPerString: '5',
      WorldPosX: '10',
      WorldPosY: '20',
      WorldPosZ: '30',
    }),
    ctx,
  );
  assert.equal(m.nodes.length, 5);
  const pts = single(m);
  // Five lights over arc length L sit at L/10, 3L/10, L/2, ...; the curve is
  // symmetric, so L/2 is the middle of sub-segment 12, which runs from t = 0.48
  // to t = 0.52.
  const a = bezier(p0, c0, c1, p1, 0.48);
  const b = bezier(p0, c0, c1, p1, 0.52);
  const mid: Vec3 = [(a[0] + b[0]) / 2 + 10, (a[1] + b[1]) / 2 + 20, (a[2] + b[2]) / 2 + 30];
  close(pts[2], mid, 1e-3, 'middle light');
  // B(0.5).y is 75; the chord midpoint is 74.88, and that is where xLights puts it.
  assert.ok(Math.abs(pts[2][1] - 20 - 75) > 0.1);
  // the curve is symmetric about x = 50
  for (let i = 0; i < 5; i++) {
    const j = 4 - i;
    assert.ok(Math.abs(pts[i][0] - 10 - (100 - (pts[j][0] - 10))) < 1e-3, `symmetry ${i}`);
    assert.ok(Math.abs(pts[i][1] - pts[j][1]) < 1e-3, `symmetry y ${i}`);
  }
  // every light lies on the sampled curve's bounding box
  for (const p of pts) {
    assert.ok(p[1] >= 20 - 1e-3 && p[1] <= 20 + 75, `y ${p[1]}`);
    assert.ok(Math.abs(p[2] - 30) < 1e-4);
  }
});

test('nodes per segment (Seg1/Seg2) with centred, leading and trailing corners', () => {
  const pd = '0,0,0,40,0,0,40,40,0';
  {
    const m = buildPolyLine(polyLine({ NumPoints: '3', PointData: pd, Seg1: '2', Seg2: '4', NodesPerString: '99' }), ctx);
    assert.equal(m.nodes.length, 6);
    const pts = single(m);
    // Seg1: gaps = 0.5 + 0.5 + 2 - 1 = 2 over 2 units -> t = 0.25, 0.75
    close(pts[0], [10, 0, 0], 1e-3, 'seg1 node 0');
    close(pts[1], [30, 0, 0], 1e-3, 'seg1 node 1');
    // Seg2: gaps 4 over 4 units -> t = 0.125, 0.375, 0.625, 0.875
    close(pts[2], [40, 5, 0], 1e-3, 'seg2 node 0');
    close(pts[3], [40, 15, 0], 1e-3, 'seg2 node 1');
    close(pts[4], [40, 25, 0], 1e-3, 'seg2 node 2');
    close(pts[5], [40, 35, 0], 1e-3, 'seg2 node 3');
  }
  {
    // Corner2 "Trailing Segment": segment 1 ends on the corner (trail 1),
    // segment 2 starts on it (lead 0).
    const m = buildPolyLine(
      polyLine({ NumPoints: '3', PointData: pd, Seg1: '2', Seg2: '4', Corner1: 'Neither', Corner2: 'Trailing Segment', Corner3: 'Neither' }),
      ctx,
    );
    const pts = single(m);
    // Seg1: gaps 0.5 + 1 + 1 = 2.5, offset 0.8, positions 0.4, 1.2 of 2
    close(pts[0], [8, 0, 0], 1e-3, 'seg1 node 0');
    close(pts[1], [24, 0, 0], 1e-3, 'seg1 node 1');
    // Seg2: gaps 0 + 0.5 + 3 = 3.5, offset 4/3.5, positions 0, 1, 2, 3 offsets of 4
    const o = 4 / 3.5;
    for (let k = 0; k < 4; k++) close(pts[2 + k], [40, (40 * k * o) / 4, 0], 1e-3, `seg2 node ${k}`);
  }
});

test('auto distribute splits nodes across segments by length', () => {
  // lengths 30 and 10, 4 nodes -> offset 10: three on the first segment, one on the second
  const pts = single(buildPolyLine(polyLine({ NumPoints: '3', PointData: '0,0,0,30,0,0,30,10,0', NodesPerString: '4' }), ctx));
  close(pts[0], [5, 0, 0], 1e-3, 'n0');
  close(pts[1], [15, 0, 0], 1e-3, 'n1');
  close(pts[2], [25, 0, 0], 1e-3, 'n2');
  close(pts[3], [30, 5, 0], 1e-3, 'n3');
});

test('Dir L numbers channels from the start, Dir R from the end; positions do not move', () => {
  const attrs = { NumPoints: '3', PointData: '0,0,0,30,0,0,30,30,0', NodesPerString: '6' };
  const l = buildPolyLine(polyLine({ ...attrs, Dir: 'L' }), ctx);
  const r = buildPolyLine(polyLine({ ...attrs, Dir: 'R' }), ctx);
  assert.deepEqual(
    l.nodes.map((n) => n.offset),
    [0, 3, 6, 9, 12, 15],
  );
  assert.deepEqual(
    r.nodes.map((n) => n.offset),
    [15, 12, 9, 6, 3, 0],
  );
  assert.equal(r.channelCount, 18);
  l.nodes.forEach((n, i) => close(n.coords[0], r.nodes[i].coords[0], 0, `node ${i}`));
});

test('two strings: each string starts at its own channel block, Dir R reverses within each', () => {
  const attrs = { NumPoints: '2', PointData: '0,0,0,100,0,0', NodesPerString: '10', PolyStrings: '2' };
  const l = buildPolyLine(polyLine(attrs), ctx);
  assert.deepEqual(
    l.nodes.map((n) => n.offset),
    [0, 3, 6, 9, 12, 15, 18, 21, 24, 27],
  );
  const r = buildPolyLine(polyLine({ ...attrs, Dir: 'R' }), ctx);
  assert.deepEqual(
    r.nodes.map((n) => n.offset),
    [12, 9, 6, 3, 0, 27, 24, 21, 18, 15],
  );
});

test('lights per node: each light gets its own slot, nodes advance every N lights', () => {
  const m = buildPolyLine(polyLine({ NumPoints: '2', PointData: '0,0,0,60,0,0', NodesPerString: '3', LightsPerNode: '2' }), ctx);
  assert.equal(m.nodes.length, 3);
  assert.deepEqual(
    m.nodes.map((n) => n.offset),
    [0, 3, 6],
  );
  const xs = m.nodes.flatMap((n) => n.coords.map((c) => c[0]));
  [5, 15, 25, 35, 45, 55].forEach((x, i) => assert.ok(Math.abs(xs[i] - x) < 1e-3, `light ${i}: ${xs[i]}`));
});

test('icicle drop pattern: drops hang from evenly spaced points, 10 units per light at ModelHeight 1', () => {
  const m = buildPolyLine(polyLine({ NumPoints: '2', PointData: '0,0,0,40,0,0', NodesPerString: '6', DropPattern: '3', WorldPosY: '50' }), ctx);
  assert.equal(m.nodes.length, 6);
  const pts = single(m);
  const want: Vec3[] = [
    [10, 50, 0],
    [10, 40, 0],
    [10, 30, 0],
    [30, 50, 0],
    [30, 40, 0],
    [30, 30, 0],
  ];
  want.forEach((p, i) => close(pts[i], p, 1e-3, `node ${i}`));
});

test('min/max start at 100000 and 0, as xLights: a nearly flat all-negative segment snaps to the X axis', () => {
  // With max starting at 0 the normalised direction is (0.5, -0.004975), whose
  // x component is above 0.9999, so the segment matrix has no rotation and every
  // node keeps the first point's y. True ranges would slope the nodes instead.
  const m = buildPolyLine(polyLine({ NumPoints: '2', PointData: '-100,-100,0,-50,-100.5,0', NodesPerString: '4' }), ctx);
  for (const p of single(m)) assert.ok(Math.abs(p[1] - -100) < 1e-4, `y ${p[1]}`);
  const loc = readPolyPointScreenLocation(polyLine({ NumPoints: '2', PointData: '-100,-100,0,-50,-100.5,0' }), 2);
  const { minMax } = prepareToDraw(loc, true, 1);
  assert.equal(minMax.maxX, 0);
  assert.equal(minMax.maxY, 0);
});

test('Advanced individual start channels with several strings is refused', () => {
  assert.throws(
    () => buildPolyLine(polyLine({ NumPoints: '2', PointData: '0,0,0,10,0,0', NodesPerString: '4', PolyStrings: '2', Advanced: '1' }), ctx),
    UnsupportedModelError,
  );
});

test("owner's Poly Line models", (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  const root = parseXml(fs.readFileSync(path.join(show, 'xlights_rgbeffects.xml'), 'utf8'));
  const models = children(root, 'models')
    .flatMap((ms) => children(ms, 'model'))
    .filter((m) => m.attrs.DisplayAs === 'Poly Line');
  // The four node counts the task lists for this show; names stay in the file.
  assert.deepEqual(
    models.map((m) => buildPolyLine(m, ctx).nodes.length).sort((a, b) => a - b),
    [33, 46, 71, 112],
  );

  for (const el of models) {
    const name = el.attrs.name;
    const m = buildPolyLine(el, ctx);
    const want = parseInt(el.attrs.NodesPerString, 10);
    assert.deepEqual(m.warnings, [], name);
    assert.equal(m.nodes.length, want, name);
    assert.equal(m.channelCount, want * 3, name);
    const offsets = m.nodes.map((n) => n.offset);
    assert.deepEqual(
      offsets,
      offsets.map((_, i) => i * 3),
      name,
    );
    assert.equal(new Set(offsets).size, offsets.length, name);

    const pts = single(m);
    for (const p of pts) assert.ok(p.every(Number.isFinite), `${name}: non-finite position`);

    const gaps: number[] = [];
    for (let i = 1; i < pts.length; i++) gaps.push(dist(pts[i - 1], pts[i]));
    gaps.sort((a, b) => a - b);
    const median = gaps[Math.floor(gaps.length / 2)];
    const min = gaps[0];
    const max = gaps[gaps.length - 1];
    // Evenly spaced along the path: a corner cuts a gap short, nothing stretches one.
    assert.ok(min > 0, `${name}: coincident nodes`);
    assert.ok(max <= median * 1.05, `${name}: max gap ${max} vs median ${median}`);

    // Control points in world space (scale and world offset only).
    const loc = readPolyPointScreenLocation(el, 2);
    const ctrl: Vec3[] = loc.points.map((p) => [
      p.x * loc.scale[0] + loc.worldPos[0],
      p.y * loc.scale[1] + loc.worldPos[1],
      p.z * loc.scale[2] + loc.worldPos[2],
    ]);
    const cmin = [0, 1, 2].map((k) => Math.min(...ctrl.map((p) => p[k])));
    const cmax = [0, 1, 2].map((k) => Math.max(...ctrl.map((p) => p[k])));
    const bmin = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k])));
    const bmax = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])));
    for (let k = 0; k < 3; k++) {
      assert.ok(bmin[k] >= cmin[k] - 0.5 && bmax[k] <= cmax[k] + 0.5, `${name}: axis ${k} outside the control points`);
    }
    // first and last nodes half a gap in from the ends
    const d0 = dist(pts[0], ctrl[0]);
    const d1 = dist(pts[pts.length - 1], ctrl[ctrl.length - 1]);
    assert.ok(Math.abs(d0 - median / 2) < 0.5, `${name}: first node ${d0} from the start`);
    assert.ok(Math.abs(d1 - median / 2) < 0.5, `${name}: last node ${d1} from the end`);

    // Deviation from plain arc-length interpolation along the world-space control
    // polyline (no curves in these models). xLights departs from it where a
    // segment takes the identity branch of rotationMatrixFromXAxisToVector.
    const segLen = ctrl.slice(1).map((p, i) => dist(ctrl[i], p));
    const total = segLen.reduce((a, b) => a + b, 0);
    let worst = 0;
    let worstSeg = -1;
    pts.forEach((p, i) => {
      let sPos = ((i + 0.5) * total) / pts.length;
      let seg = 0;
      while (seg < segLen.length - 1 && sPos > segLen[seg]) sPos -= segLen[seg++];
      const u = sPos / segLen[seg];
      const a = ctrl[seg];
      const b = ctrl[seg + 1];
      const q: Vec3 = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
      const d = dist(p, q);
      if (d > worst) {
        worst = d;
        worstSeg = seg;
      }
    });
    assert.ok(worst < 5, `${name}: ${worst} from the plain interpolation`);

    // Margin of each segment's normalised direction cosine over 0.9999, using the
    // InitModel min/max (max starting at 0).
    const mmn = [0, 1, 2].map((k) => Math.min(100000, ...loc.points.map((p) => [p.x, p.y, p.z][k])));
    const mmx = [0, 1, 2].map((k) => Math.max(0, ...loc.points.map((p) => [p.x, p.y, p.z][k])));
    const norm = (p: { x: number; y: number; z: number }): number[] =>
      [p.x, p.y, p.z].map((v, k) => {
        const d = mmx[k] - mmn[k];
        if (k === 1 ? Math.abs(d) < 0.1 : d === 0) return 0;
        return (v - mmn[k]) / d;
      });
    const margins: string[] = [];
    for (let i = 0; i + 1 < loc.points.length; i++) {
      const p1 = norm(loc.points[i]);
      const p2 = norm(loc.points[i + 1]);
      const a = [0, 1, 2].map((k) => p2[k] - p1[k]);
      const ax = a[0] / Math.hypot(a[0], a[1], a[2]);
      const margin = ax - Math.fround(0.9999);
      if (Math.abs(margin) < 1e-3) margins.push(`seg ${i} ax-0.9999=${margin.toExponential(2)}`);
    }

    const r = (v: number): string => v.toFixed(2);
    t.diagnostic(
      `${name}: ${m.nodes.length} nodes, spacing min ${r(min)} median ${r(median)} max ${r(max)}, ` +
        `bbox [${bmin.map(r).join(', ')}] .. [${bmax.map(r).join(', ')}], ends ${r(d0)} / ${r(d1)} from the end points, ` +
        `max ${r(worst)} from plain interpolation (segment ${worstSeg}), near-threshold: ${margins.join('; ') || 'none'}`,
    );
  }
});
