// Single Line (TwoPoint) and Arches (ThreePoint) node positions and channels.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { parseXml, child, children, attrStr } from '../src/core/xml.ts';
import type { XmlElement } from '../src/core/xml.ts';
import type { Vec3 } from '../src/core/math.ts';
import { nodeChannelCount, nodeClassChannels } from '../src/core/strings.ts';
import type { BuildContext, BuiltModel } from '../src/core/geometry/types.ts';
import { UnsupportedModelError, nodeChannel } from '../src/core/geometry/types.ts';
import { buildSingleLine } from '../src/core/geometry/singleline.ts';
import { buildArches, parseLayerSizes } from '../src/core/geometry/arches.ts';
import { prepareTwoPoint, readTwoPointLocation, translatePoint } from '../src/core/geometry/twopoint.ts';
import { prepareThreePoint, readThreePointLocation } from '../src/core/geometry/threepoint.ts';

const ctx: BuildContext = { channelsPerNode: 3, nodeChannels: 3, is3d: true, xlightsVersion: '2026.21' };

function el(attrs: Record<string, string | number>): XmlElement {
  const s = Object.entries(attrs)
    .map(([k, v]) => `${k}="${String(v)}"`)
    .join(' ');
  return parseXml(`<model ${s}/>`);
}

function line(extra: Record<string, string | number>): XmlElement {
  return el({ DisplayAs: 'Single Line', StringType: 'RGB Nodes', SourceVersion: '2026.21', ...extra });
}

function arch(extra: Record<string, string | number>): XmlElement {
  return el({ DisplayAs: 'Arches', StringType: 'RGB Nodes', SourceVersion: '2026.21', Angle: 0, Height: '1.000000', ...extra });
}

function close(actual: Vec3, expected: Vec3, tol: number, msg?: string): void {
  for (let i = 0; i < 3; i++) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= tol,
      `${msg ?? ''} got [${actual.join(', ')}] expected [${expected.join(', ')}]`,
    );
  }
}

function offsets(m: BuiltModel): number[] {
  return m.nodes.map((n) => n.offset);
}

function firstCoords(m: BuiltModel): Vec3[] {
  return m.nodes.map((n) => n.coords[0]);
}

// ---------------------------------------------------------------- Single Line

test('single line (0,0,0)->(100,0,0) with 5 nodes', () => {
  const m = buildSingleLine(line({ NumStrings: 1, NodesPerString: 5, Dir: 'L', X2: 100 }), ctx);
  assert.equal(m.nodes.length, 5);
  assert.deepEqual(offsets(m), [0, 3, 6, 9, 12]);
  assert.equal(m.channelCount, 15);
  const expected: Vec3[] = [
    [0, 0, 0],
    [25, 0, 0],
    [50, 0, 0],
    [75, 0, 0],
    [100, 0, 0],
  ];
  firstCoords(m).forEach((c, i) => close(c, expected[i], 1e-4, `node ${i}`));
  assert.deepEqual(m.warnings, []);
});

test('single line Dir=R reverses channel order, not positions', () => {
  const m = buildSingleLine(line({ NumStrings: 1, NodesPerString: 5, Dir: 'R', X2: 100 }), ctx);
  assert.deepEqual(offsets(m), [12, 9, 6, 3, 0]);
  assert.equal(m.channelCount, 15);
  close(m.nodes[0].coords[0], [0, 0, 0], 1e-4);
  close(m.nodes[4].coords[0], [100, 0, 0], 1e-4);
});

test('single line with two strings, both directions', () => {
  const l = buildSingleLine(line({ NumStrings: 2, NodesPerString: 3, Dir: 'L', X2: 60 }), ctx);
  assert.deepEqual(offsets(l), [0, 3, 6, 9, 12, 15]);
  // Dir=R walks each string backwards from its own start (Model::NodesPerString(int)).
  const r = buildSingleLine(line({ NumStrings: 2, NodesPerString: 3, Dir: 'R', X2: 60 }), ctx);
  assert.deepEqual(offsets(r), [6, 3, 0, 15, 12, 9]);
  assert.equal(r.channelCount, 18);
  // 6 lights over RenderWi 6: x = 0, 1.2, ... 6 scaled by 10.
  firstCoords(l).forEach((c, i) => close(c, [i * 12, 0, 0], 1e-4, `node ${i}`));
});

test('diagonal 3D line puts nodes on the segment, evenly spaced', () => {
  const m = buildSingleLine(
    line({ NumStrings: 1, NodesPerString: 3, WorldPosX: 10, WorldPosY: 20, WorldPosZ: 30, X2: 30, Y2: 40, Z2: 120 }),
    ctx,
  );
  const expected: Vec3[] = [
    [10, 20, 30],
    [25, 40, 90],
    [40, 60, 150],
  ];
  firstCoords(m).forEach((c, i) => close(c, expected[i], 1e-3, `node ${i}`));
});

test('line pointing down -X takes the 180 degree Z rotation', () => {
  const m = buildSingleLine(line({ NumStrings: 1, NodesPerString: 3, WorldPosX: 5, WorldPosY: 7, X2: -100 }), ctx);
  const expected: Vec3[] = [
    [5, 7, 0],
    [-45, 7, 0],
    [-95, 7, 0],
  ];
  firstCoords(m).forEach((c, i) => close(c, expected[i], 1e-3, `node ${i}`));
});

test('lights per node spreads every light along the line', () => {
  const m = buildSingleLine(line({ NumStrings: 1, NodesPerString: 2, LightsPerNode: 2, X2: 90 }), ctx);
  assert.equal(m.nodes.length, 2);
  assert.equal(m.nodes[0].coords.length, 2);
  const xs = m.nodes.flatMap((n) => n.coords.map((c) => c[0]));
  [0, 30, 60, 90].forEach((x, i) => assert.ok(Math.abs(xs[i] - x) < 1e-3, `light ${i} x=${xs[i]}`));
});

test('single node single light sits at the midpoint', () => {
  const m = buildSingleLine(line({ NumStrings: 1, NodesPerString: 1, X2: 40, Y2: 20 }), ctx);
  close(m.nodes[0].coords[0], [20, 10, 0], 1e-4);
});

test('single colour string: one node per string, nodes-per-string lights', () => {
  const sc = { channelsPerNode: 1, nodeChannels: 1, is3d: true, xlightsVersion: '2026.21' };
  const m = buildSingleLine(line({ StringType: 'Single Color White', NumStrings: 2, NodesPerString: 4, X2: 70 }), sc);
  assert.equal(m.nodes.length, 2);
  assert.equal(m.nodes[0].coords.length, 4);
  assert.deepEqual(offsets(m), [0, 1]);
  assert.equal(m.channelCount, 2);
});

test('zero-length line does not collapse the matrix', () => {
  const p = prepareTwoPoint(readTwoPointLocation(line({ WorldPosX: 3, WorldPosY: 4 })), 5);
  assert.ok(p.matrix.every((v) => Number.isFinite(v)));
  close(translatePoint(p.matrix, [0, 0, 0]), [3, 4, 0], 1e-6);
});

test('Advanced individual start channels are refused', () => {
  assert.throws(
    () => buildSingleLine(line({ NumStrings: 1, NodesPerString: 3, X2: 10, Advanced: 1, String1: '!C:1' }), ctx),
    UnsupportedModelError,
  );
});

// ---------------------------------------------------------------- Arches

// One 180 degree arch of 10 nodes from (0,0,0) to (190,0,0): midpt 4.5, so the
// model spans x = 1..19 (RenderWi 19) and the matrix scale is 10. Node i sits
// at theta = -pi/2 + pi*i/9: x = 10*(10 + 9 sin theta), y = 10*10 cos theta * Height.
function archExpected(i: number, height: number): Vec3 {
  const th = -Math.PI / 2 + (Math.PI * i) / 9;
  return [10 * (10 + 9 * Math.sin(th)), 100 * Math.cos(th) * height, 0];
}

test('arch with 10 nodes and known height', () => {
  const m = buildArches(arch({ NumArches: 1, NodesPerArch: 10, Height: 2, X2: 190, Dir: 'L' }), ctx);
  assert.equal(m.nodes.length, 10);
  assert.deepEqual(offsets(m), [0, 3, 6, 9, 12, 15, 18, 21, 24, 27]);
  assert.equal(m.channelCount, 30);
  firstCoords(m).forEach((c, i) => close(c, archExpected(i, 2), 1e-3, `node ${i}`));
  close(m.nodes[0].coords[0], [10, 0, 0], 1e-3);
  close(m.nodes[9].coords[0], [190, 0, 0], 1e-3);
  const peak = Math.max(...firstCoords(m).map((c) => c[1]));
  assert.ok(Math.abs(peak - 200 * Math.cos(Math.PI / 18)) < 1e-3, `peak ${peak}`);
});

test('arch Dir=R reverses channels', () => {
  const m = buildArches(arch({ NumArches: 1, NodesPerArch: 10, X2: 190, Dir: 'R' }), ctx);
  assert.deepEqual(offsets(m), [27, 24, 21, 18, 15, 12, 9, 6, 3, 0]);
  firstCoords(m).forEach((c, i) => close(c, archExpected(i, 1), 1e-3, `node ${i}`));
});

test('arch drawn right to left (X2 < 0) stays upright and mirrors', () => {
  const m = buildArches(arch({ NumArches: 1, NodesPerArch: 10, X2: -190 }), ctx);
  firstCoords(m).forEach((c, i) => {
    const e = archExpected(i, 1);
    close(c, [-e[0], e[1], 0], 1e-3, `node ${i}`);
  });
});

test('two arches with a gap', () => {
  // width 5 per arch, gap 5: model x = 1,3,5 and 11,13,15 over RenderWi 15.
  const m = buildArches(arch({ NumArches: 2, NodesPerArch: 3, Gap: 5, X2: 150 }), ctx);
  const xs = firstCoords(m).map((c) => c[0]);
  [10, 30, 50, 110, 130, 150].forEach((x, i) => assert.ok(Math.abs(xs[i] - x) < 1e-3, `node ${i} x=${xs[i]}`));
  const ys = firstCoords(m).map((c) => c[1]);
  [0, 30, 0, 0, 30, 0].forEach((y, i) => assert.ok(Math.abs(ys[i] - y) < 1e-3, `node ${i} y=${ys[i]}`));
  assert.deepEqual(offsets(m), [0, 3, 6, 9, 12, 15]);
  const r = buildArches(arch({ NumArches: 2, NodesPerArch: 3, Gap: 5, X2: 150, Dir: 'R' }), ctx);
  assert.deepEqual(offsets(r), [15, 12, 9, 6, 3, 0]);
});

test('arch angle skews the nodes about the base point', () => {
  const m = buildArches(arch({ NumArches: 1, NodesPerArch: 3, Angle: 90, X2: 50 }), ctx);
  // model: x = 1,3,5; y = 0,3,0. Rotating 90 degrees about (x, 0) moves y onto -x.
  const xs = firstCoords(m).map((c) => c[0]);
  [10, 0, 50].forEach((x, i) => assert.ok(Math.abs(xs[i] - x) < 1e-3, `node ${i} x=${xs[i]}`));
});

test('layered arches: outside first from StartSide B, hollow shrinks the inner layer', () => {
  // LayerSizes 3,5 -> maxLen 5, midpt 2, RenderWi 9, scale 10. Layer 1 (5 nodes)
  // is outermost (adj 1); layer 0 (3 nodes, bufX 0,2,4) has adj 1 - 0.5 = 0.5.
  const m = buildArches(
    arch({ NumArches: 1, NodesPerArch: 8, LayerSizes: '3,5', Hollow: 50, StartSide: 'B', Dir: 'L', ZigZag: 'false', X2: 90 }),
    ctx,
  );
  assert.equal(m.nodes.length, 8);
  assert.deepEqual(offsets(m), [0, 3, 6, 9, 12, 15, 18, 21]);
  const outer = (k: number): Vec3 => {
    const th = -Math.PI / 2 + (Math.PI * k) / 4;
    return [10 * (5 + 4 * Math.sin(th)), 50 * Math.cos(th), 0];
  };
  const inner = (k: number): Vec3 => {
    const th = -Math.PI / 2 + (Math.PI * k) / 4;
    return [10 * (5 + 2 * Math.sin(th)), 25 * Math.cos(th), 0];
  };
  const c = firstCoords(m);
  for (let k = 0; k < 5; k++) close(c[k], outer(k), 1e-3, `outer ${k}`);
  [0, 2, 4].forEach((bx, j) => close(c[5 + j], inner(bx), 1e-3, `inner ${j}`));

  // ZigZag flips the direction for the next layer.
  const z = buildArches(
    arch({ NumArches: 1, NodesPerArch: 8, LayerSizes: '3,5', Hollow: 50, StartSide: 'B', Dir: 'L', ZigZag: 'true', X2: 90 }),
    ctx,
  );
  const cz = firstCoords(z);
  [4, 2, 0].forEach((bx, j) => close(cz[5 + j], inner(bx), 1e-3, `zigzag inner ${j}`));

  // Dir=R starts the first layer from the right; StartSide T starts inside.
  const r = buildArches(
    arch({ NumArches: 1, NodesPerArch: 8, LayerSizes: '3,5', Hollow: 50, StartSide: 'T', Dir: 'R', ZigZag: 'false', X2: 90 }),
    ctx,
  );
  const cr = firstCoords(r);
  [4, 2, 0].forEach((bx, j) => close(cr[j], inner(bx), 1e-3, `inside-first ${j}`));
  for (let k = 0; k < 5; k++) close(cr[3 + k], outer(4 - k), 1e-3, `then outer ${k}`);
  assert.deepEqual(offsets(r), [0, 3, 6, 9, 12, 15, 18, 21]);
});

test('layered arches with fewer layer nodes than NodesPerArch keep the rest on channel 0, at the left end of the inner layer, with a warning', () => {
  // As xLights leaves them (test/xlights-oracle.test.ts, rework-short-layers).
  const m = buildArches(arch({ NumArches: 1, NodesPerArch: 10, LayerSizes: '3,5', X2: 90 }), ctx);
  assert.deepEqual(m.nodes.map((n) => nodeChannel(5992, n)), [5992, 5995, 5998, 6001, 6004, 6007, 6010, 6013, 0, 0]);
  assert.equal(m.channelCount, 24);
  const inner = Math.min(...m.nodes.slice(5, 8).map((n) => n.coords[0][0]));
  for (const n of m.nodes.slice(8)) assert.deepEqual(n.coords[0].slice(0, 2).map((v) => v.toFixed(3)), [inner.toFixed(3), '0.000']);
  assert.deepEqual(m.warnings, [
    'LayerSizes="3,5" adds up to fewer than NodesPerArch=10; the last 2 node(s) sit at the left end of the inner layer on channel 1, as xLights leaves them (ActChan 0)',
  ]);
});

test('ZigZag default depends on SourceVersion', () => {
  const attrs = { NumArches: 1, NodesPerArch: 8, LayerSizes: '3,5', Hollow: 50, X2: 90 };
  const pre = buildArches(arch({ ...attrs, SourceVersion: '2025.10' }), ctx);
  const cur = buildArches(arch({ ...attrs }), ctx);
  // Pre-2026 default is zigzag on, so the inner layer runs the other way.
  assert.ok(pre.nodes[5].coords[0][0] > pre.nodes[7].coords[0][0]);
  assert.ok(cur.nodes[5].coords[0][0] < cur.nodes[7].coords[0][0]);
});

test('parseLayerSizes drops empty and non-positive entries', () => {
  assert.deepEqual(parseLayerSizes(''), []);
  assert.deepEqual(parseLayerSizes('50,0,-2,abc,7'), [50, 7]);
});

test('three point matrix ignores height when modelHandleHeight is set', () => {
  const loc = readThreePointLocation(arch({ X2: 100, Height: 3 }));
  const a = prepareThreePoint(loc, 10, { modelHandleHeight: true, supportsShear: false });
  const b = prepareThreePoint(loc, 10, { modelHandleHeight: false, supportsShear: false });
  close(translatePoint(a.matrix, [0, 1, 0]), [0, 10, 0], 1e-4);
  close(translatePoint(b.matrix, [0, 1, 0]), [0, 30, 0], 1e-4);
});

// ---------------------------------------------------------------- the owner's show

// Node counts per type, smallest first. No model names: the show's names stay
// in the show folder (test/real-show.test.ts holds the same counts in
// start-channel order).
const EXPECTED: Record<string, number[]> = {
  'Single Line': [2, 2, 4, 4, 4, 57],
  Arches: [150, 150, 150, 150, 150],
};

function bbox(m: BuiltModel): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const n of m.nodes) {
    for (const c of n.coords) {
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], c[i]);
        max[i] = Math.max(max[i], c[i]);
      }
    }
  }
  return { min, max };
}

function fmt(v: Vec3): string {
  return `(${v.map((x) => x.toFixed(2)).join(', ')})`;
}

test('owner show: Single Line and Arches models (XLWV_SHOW)', (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW not set');
    return;
  }
  const rgb = parseXml(fs.readFileSync(path.join(show, 'xlights_rgbeffects.xml'), 'utf8'));
  const models = children(child(rgb, 'models')!, 'model');
  const wanted = models.filter((m) => {
    const d = attrStr(m, 'DisplayAs');
    return d === 'Single Line' || d === 'Arches';
  });
  assert.equal(wanted.filter((m) => attrStr(m, 'DisplayAs') === 'Single Line').length, 6);
  assert.equal(wanted.filter((m) => attrStr(m, 'DisplayAs') === 'Arches').length, 5);
  const nodeCounts: Record<string, number[]> = { 'Single Line': [], Arches: [] };

  for (const m of wanted) {
    const name = attrStr(m, 'name') ?? '';
    const kind = attrStr(m, 'DisplayAs');
    const stringType = attrStr(m, 'StringType') ?? 'RGB Nodes';
    const c: BuildContext = { channelsPerNode: nodeChannelCount(stringType, 0), nodeChannels: nodeClassChannels(stringType, 0), is3d: true, xlightsVersion: '2026.21' };
    const built = kind === 'Arches' ? buildArches(m, c) : buildSingleLine(m, c);

    nodeCounts[kind ?? ''].push(built.nodes.length);
    assert.equal(built.channelCount, built.nodes.length * 3, `${name} channel count`);
    assert.deepEqual(built.warnings, [], `${name} warnings`);

    const sorted = offsets(built).slice().sort((a, b) => a - b);
    assert.deepEqual(
      sorted,
      sorted.map((_, i) => i * 3),
      `${name} offsets are 0,3,6,... with no duplicates`,
    );

    for (const n of built.nodes) {
      for (const p of n.coords) {
        assert.ok(p.every((v) => Number.isFinite(v)), `${name} finite coords`);
      }
    }

    if (kind === 'Single Line') {
      const loc = readTwoPointLocation(m);
      const a = loc.worldPos;
      const d: Vec3 = [loc.x2, loc.y2, loc.z2];
      const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
      const len = Math.sqrt(len2);
      const tol = 1e-3 + 1e-5 * len;
      for (const n of built.nodes) {
        for (const p of n.coords) {
          const ap: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
          let s = len2 > 0 ? (ap[0] * d[0] + ap[1] * d[1] + ap[2] * d[2]) / len2 : 0;
          s = Math.max(0, Math.min(1, s));
          const q: Vec3 = [a[0] + s * d[0], a[1] + s * d[1], a[2] + s * d[2]];
          const dist = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
          assert.ok(dist <= tol, `${name}: node at ${fmt(p)} is ${dist} from its segment`);
        }
      }
    }

    const bb = bbox(built);
    t.diagnostic(`${kind} "${name}": ${built.nodes.length} nodes, bbox min ${fmt(bb.min)} max ${fmt(bb.max)}`);
  }
  for (const kind of Object.keys(nodeCounts)) nodeCounts[kind].sort((a, b) => a - b);
  assert.deepEqual(nodeCounts, EXPECTED, 'node counts per type');
});
