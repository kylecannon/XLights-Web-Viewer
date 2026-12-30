import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { XmlElement } from '../src/core/xml.ts';
import { child, children, parseXml } from '../src/core/xml.ts';
import type { Vec3 } from '../src/core/math.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from '../src/core/geometry/types.ts';
import { nodeChannel, UnsupportedModelError } from '../src/core/geometry/types.ts';
import { loadShowLayout } from '../src/core/show.ts';
import { boxedWorldMatrix, readBoxedLocation } from '../src/core/geometry/boxed.ts';
import { buildCustom, parseCompressed, parseCustomModel } from '../src/core/geometry/custom.ts';
import { buildWindowFrame } from '../src/core/geometry/windowframe.ts';
import { buildMatrix } from '../src/core/geometry/matrix.ts';
import { buildTree } from '../src/core/geometry/tree.ts';
import { buildStar } from '../src/core/geometry/star.ts';
import { buildCube } from '../src/core/geometry/cube.ts';
import { transformPoint } from '../src/core/math.ts';

const CTX: BuildContext = { channelsPerNode: 3, nodeChannels: 3, is3d: true, xlightsVersion: '2026.21' };
const EPS = 1e-4;

function model(attrs: Record<string, string>, kids: XmlElement[] = []): XmlElement {
  return { name: 'model', attrs, children: kids, text: '' };
}

function near(actual: Vec3, expected: Vec3, msg = ''): void {
  for (let i = 0; i < 3; i++) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) < EPS,
      `${msg} got [${actual.map((v) => v.toFixed(5)).join(', ')}] want [${expected.join(', ')}]`,
    );
  }
}

function offsets(m: BuiltModel): number[] {
  return m.nodes.map((n) => n.offset);
}

function seq(count: number, step: number): number[] {
  return Array.from({ length: count }, (_, i) => i * step);
}

// ---------------------------------------------------------------- boxed transform

test('boxed matrix: translate * Rz * Ry * Rx * scale', () => {
  const el = model({ WorldPosX: '10', WorldPosY: '20', WorldPosZ: '30', ScaleX: '2', ScaleY: '3', RotateZ: '90' });
  const m = boxedWorldMatrix(el);
  near(transformPoint(m, [-1, 1, 0]), [7, 18, 30]);
  near(transformPoint(m, [1, -1, 0]), [13, 22, 30]);
  const el2 = model({ WorldPosX: '10', WorldPosY: '20', WorldPosZ: '30', ScaleX: '2', ScaleY: '3', RotateY: '90' });
  near(transformPoint(boxedWorldMatrix(el2), [-1, 1, 0]), [10, 23, 32]);
});

test('boxed Init: negative scale becomes 1, angles outside -180..180 become 0', () => {
  const loc = readBoxedLocation(model({ ScaleX: '-2', RotateX: '200', RotateY: '-181', RotateZ: '45' }));
  assert.deepEqual(loc.scale, [1, 1, 1]);
  assert.deepEqual(loc.rotate, [0, 0, 45]);
});

test('boxed 2D: z translation dropped', () => {
  const el = model({ WorldPosX: '1', WorldPosY: '2', WorldPosZ: '3' });
  near(transformPoint(boxedWorldMatrix(el, false), [0, 0, 5]), [1, 2, 5]);
});

// ---------------------------------------------------------------- Custom

test('custom: 3x3 grid at a known position, scale and rotation', () => {
  const el = model({
    DisplayAs: 'Custom',
    CustomWidth: '3',
    CustomHeight: '3',
    CustomModel: '1,2,3;4,5,6;7,8,9',
    WorldPosX: '10',
    WorldPosY: '20',
    WorldPosZ: '30',
    ScaleX: '2',
    ScaleY: '3',
    ScaleZ: '1',
    RotateZ: '90',
  });
  const m = buildCustom(el, CTX);
  assert.equal(m.nodes.length, 9);
  assert.deepEqual(offsets(m), seq(9, 3));
  assert.equal(m.channelCount, 27);
  // node 1 local (-1, 1, 0), node 3 (1, 1, 0), node 5 (0, 0, 0), node 9 (1, -1, 0)
  near(m.nodes[0].coords[0], [7, 18, 30], 'node 1');
  near(m.nodes[2].coords[0], [7, 22, 30], 'node 3');
  near(m.nodes[4].coords[0], [10, 20, 30], 'node 5');
  near(m.nodes[8].coords[0], [13, 22, 30], 'node 9');
});

test('custom: compressed format gives the same nodes as the grid format', () => {
  const grid = buildCustom(model({ CustomModel: '1,2,3;4,5,6;7,8,9', RotateY: '30' }), CTX);
  const comp = buildCustom(
    model({ CustomModelCompressed: '1,0,0;2,0,1;3,0,2;4,1,0;5,1,1;6,1,2;7,2,0;8,2,1;9,2,2', RotateY: '30' }),
    CTX,
  );
  assert.deepEqual(comp, grid);
});

test('custom: centred on occupied cells (2026.11+ rule), node order by number', () => {
  // grid 3 rows x 4 cols, occupied cells only in row 1, cols 1..2; numbered 2 then 1
  const m = buildCustom(model({ CustomModel: ',,,;,2,1,;,,,' }), CTX);
  assert.equal(m.nodes.length, 2);
  near(m.nodes[0].coords[0], [0.5, 0, 0], 'node 1');
  near(m.nodes[1].coords[0], [-0.5, 0, 0], 'node 2');
});

test('custom: sparse numbering keeps channel gaps; repeated number is one node with two lights', () => {
  const m = buildCustom(model({ CustomModel: '1,,3;1,,' }), CTX);
  assert.equal(m.nodes.length, 2);
  assert.deepEqual(offsets(m), [0, 6]);
  assert.equal(m.channelCount, 9);
  assert.equal(m.nodes[0].coords.length, 2);
  near(m.nodes[0].coords[0], [-1, 0.5, 0]);
  near(m.nodes[0].coords[1], [-1, -0.5, 0]);
});

test('custom: depth layers stack on z, first layer in front', () => {
  const m = buildCustom(model({ CustomModel: '1,2|3,4', Depth: '2' }), CTX);
  near(m.nodes[0].coords[0], [-0.5, 0, 0.5]);
  near(m.nodes[2].coords[0], [-0.5, 0, -0.5]);
  const c = parseCompressed('1,0,0;2,0,1;3,0,0,1;4,0,1,1');
  assert.deepEqual(c, parseCustomModel('1,2|3,4'));
});

test('custom: grid parser keeps xLights quirks (ragged rows padded, junk reads as 0)', () => {
  assert.deepEqual(parseCustomModel('1;2,3, x'), [
    [
      [1, -1, -1],
      [2, 3, 0],
    ],
  ]);
});

test('custom: individual start channels on several strings throw', () => {
  const el = model({ CustomModel: '1,2', CustomStrings: '2', Advanced: '1', String1: '1', String2: '4' });
  assert.throws(() => buildCustom(el, CTX), UnsupportedModelError);
});

// ---------------------------------------------------------------- Window Frame

test('window frame: 2 top, 2 per side, 2 bottom, clockwise from bottom left', () => {
  const m = buildWindowFrame(
    model({ DisplayAs: 'Window Frame', TopNodes: '2', SideNodes: '2', BottomNodes: '2', Rotation: 'Clockwise', StartSide: 'B', Dir: 'L' }),
    CTX,
  );
  assert.equal(m.nodes.length, 8);
  assert.deepEqual(offsets(m), seq(8, 3));
  const t = 4 / 3;
  const want: Vec3[] = [
    [-2, -0.5, 0],
    [-2, 0.5, 0],
    [-2 + t, 0.5, 0],
    [-2 + 2 * t, 0.5, 0],
    [2, 0.5, 0],
    [2, -0.5, 0],
    [2 - t, -0.5, 0],
    [2 - 2 * t, -0.5, 0],
  ];
  want.forEach((w, i) => near(m.nodes[i].coords[0], w, `node ${i}`));
});

test('window frame: parm1/2/3 fallback and world placement', () => {
  const m = buildWindowFrame(model({ parm1: '2', parm2: '2', parm3: '2', WorldPosX: '5', ScaleX: '2' }), CTX);
  assert.equal(m.nodes.length, 8);
  near(m.nodes[0].coords[0], [1, -0.5, 0]);
});

test('window frame: counter-clockwise visits every node once', () => {
  const m = buildWindowFrame(model({ TopNodes: '16', SideNodes: '9', BottomNodes: '16', Rotation: 'CCW', StartSide: 'T', Dir: 'R' }), CTX);
  assert.equal(m.nodes.length, 50);
  assert.deepEqual(offsets(m), seq(50, 3));
  const keys = new Set(m.nodes.map((n) => n.coords[0].map((v) => v.toFixed(3)).join(',')));
  assert.equal(keys.size, 50);
});

// ---------------------------------------------------------------- Matrix

test('matrix: horizontal, 2 strings x 3 nodes', () => {
  const m = buildMatrix(model({ DisplayAs: 'Horiz Matrix', NumStrings: '2', NodesPerString: '3', StrandsPerString: '1' }), CTX);
  assert.equal(m.nodes.length, 6);
  assert.deepEqual(offsets(m), seq(6, 3));
  near(m.nodes[0].coords[0], [-1, -1, 0]);
  near(m.nodes[2].coords[0], [1, -1, 0]);
  near(m.nodes[5].coords[0], [1, 0, 0]);
});

test('matrix: vertical with 2 strands per string zig-zags', () => {
  const m = buildMatrix(model({ DisplayAs: 'Vert Matrix', parm1: '1', parm2: '4', parm3: '2' }), CTX);
  const want: Vec3[] = [
    [-1, -1, 0],
    [-1, 0, 0],
    [0, 0, 0],
    [0, -1, 0],
  ];
  want.forEach((w, i) => near(m.nodes[i].coords[0], w, `node ${i}`));
});

test('matrix: alternate nodes', () => {
  const m = buildMatrix(model({ DisplayAs: 'Horiz Matrix', NumStrings: '1', NodesPerString: '4', AlternateNodes: 'true' }), CTX);
  // bufX 0,2,3,1 minus xoffset 2
  assert.deepEqual(
    m.nodes.map((n) => n.coords[0][0]),
    [-2, 0, 1, -1],
  );
});

test('matrix: smart remote ts multiplies the string length', () => {
  const cc: XmlElement = { name: 'ControllerConnection', attrs: { ts: '2' }, children: [], text: '' };
  const m = buildMatrix(model({ DisplayAs: 'Horiz Matrix', NumStrings: '2', NodesPerString: '3' }, [cc]), CTX);
  assert.deepEqual(offsets(m), [0, 3, 6, 18, 21, 24]);
});

test('matrix: individual start channels on several strings throw', () => {
  assert.throws(() => buildMatrix(model({ NumStrings: '2', NodesPerString: '3', Advanced: '1' }), CTX), UnsupportedModelError);
});

// ---------------------------------------------------------------- Tree

const H = 2.5 / 6; // top radius of a 4 x 3 tree

test('tree: 4 strings x 3 nodes, round 360, bottom-left start', () => {
  const m = buildTree(model({ DisplayAs: 'Tree', NumStrings: '4', NodesPerString: '3', TreeRotation: '0', WorldPosX: '100' }), CTX);
  assert.equal(m.nodes.length, 12);
  assert.deepEqual(offsets(m), seq(12, 3));
  near(m.nodes[0].coords[0], [100, -4.5, -2.5], 'string 1 bottom');
  near(m.nodes[1].coords[0], [100, 0, -(2.5 + H) / 2], 'string 1 middle');
  near(m.nodes[2].coords[0], [100, 4.5, -H], 'string 1 top');
  near(m.nodes[3].coords[0], [97.5, -4.5, 0], 'string 2 bottom');
  near(m.nodes[9].coords[0], [102.5, -4.5, 0], 'string 4 bottom');
});

test('tree: top start and right-to-left direction', () => {
  const top = buildTree(model({ NumStrings: '4', NodesPerString: '3', TreeRotation: '0', StartSide: 'T' }), CTX);
  near(top.nodes[0].coords[0], [0, 4.5, -H], 'top start');
  near(top.nodes[2].coords[0], [0, -4.5, -2.5]);
  const rtl = buildTree(model({ NumStrings: '4', NodesPerString: '3', TreeRotation: '0', Dir: 'R' }), CTX);
  near(rtl.nodes[0].coords[0], [2.5, -4.5, 0], 'right-to-left');
  near(rtl.nodes[9].coords[0], [0, -4.5, -2.5]);
  assert.deepEqual(offsets(rtl), seq(12, 3));
});

test('tree: flat and ribbon', () => {
  const flat = buildTree(model({ NumStrings: '4', NodesPerString: '3', TreeType: '1' }), CTX);
  near(flat.nodes[0].coords[0], [-6, -3, 0]);
  near(flat.nodes[2].coords[0], [-1.35, 3, 0]);
  const ribbon = buildTree(model({ DisplayAs: 'Tree Ribbon', NumStrings: '4', NodesPerString: '3' }), CTX);
  assert.equal(ribbon.nodes.length, 12);
  assert.equal(ribbon.nodes[0].coords.length, 3);
});

test('tree: old "Tree 180" DisplayAs, spiral and 2D perspective', () => {
  const m = buildTree(model({ DisplayAs: 'Tree 180', NumStrings: '4', NodesPerString: '10', TreeSpiralRotations: '1.5' }), CTX);
  assert.equal(m.nodes.length, 40);
  for (const n of m.nodes) for (const c of n.coords) assert.ok(c.every(Number.isFinite));
  const flat2d = buildTree(model({ NumStrings: '4', NodesPerString: '3', TreeType: '1' }), { ...CTX, is3d: false });
  const pr = 0.2;
  // flat node 0 local (-6, -3, 0) tilted about x by the 0.2 rad perspective
  near(flat2d.nodes[0].coords[0], [-6, -3 * Math.cos(pr), -3 * Math.sin(pr)]);
});

test('tree: a first export strand other than 1 throws', () => {
  assert.throws(() => buildTree(model({ NumStrings: '4', NodesPerString: '3', exportFirstStrand: '2' }), CTX), UnsupportedModelError);
});

// ---------------------------------------------------------------- Star and Cube
// Their placement is checked against xLights in test/xlights-oracle.test.ts;
// these are the cases the oracle layout leaves out.

// A single-node Star places one string per layer. xLights leaves the strings
// past the last layer at ActChan 0, an absolute channel, with every light at
// the model's centre. The channels and centres below are its own, from
// tools/xlights-oracle run on these models.
test('star: single-node strings past the last layer keep channel 0 at the centre, with a warning', () => {
  const m = buildStar(
    model({ StringType: 'Single Color White', StartChannel: '7919', NumStrings: '3', NodesPerString: '10', LayerSizes: '8,6', WorldPosX: '40', WorldPosY: '70' }),
    { ...CTX, channelsPerNode: 1, nodeChannels: 1 },
  );
  assert.deepEqual(
    m.nodes.map((n) => [nodeChannel(7918, n), n.coords.length]),
    [
      [7918, 10],
      [7919, 10],
      [0, 10],
    ],
  );
  for (const c of m.nodes[2].coords) near(c, [40, 70, 0], 'string 3');
  assert.equal(m.channelCount, 2);
  assert.deepEqual(m.warnings, [
    "a single-node Star places one string per layer, and its 2 layer(s) are fewer than its 3 strings; the last 1 string(s) sit at the model's centre on channel 1, as xLights leaves them (ActChan 0)",
  ]);
});

test("star: two single-node strings and no LayerSizes, and a model chained to it with '@', start at channel 1 as in xLights", () => {
  const star =
    '<model name="A Star" DisplayAs="Star" LayoutGroup="Default" StringType="3 Channel RGB" StartChannel="5993" NumStrings="2" NodesPerString="50" ' +
    'StarPoints="5" StarStartLocation="Bottom Ctr-CW" WorldPosX="100" WorldPosY="100"/>';
  const next = '<model name="Next At" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="@A Star:1" NumStrings="1" NodesPerString="3" X2="10"/>';
  const layout = loadShowLayout(`<xrgb><settings><LayoutMode3D value="1"/></settings><models>${star}${next}</models></xrgb>`);
  const channels = (name: string): number[] => {
    const m = layout.models.find((x) => x.name === name)!;
    return m.built.nodes.map((n) => nodeChannel(m.startChannel, n));
  };
  assert.deepEqual(channels('A Star'), [5992, 0]);
  assert.deepEqual(channels('Next At'), [0, 3, 6]);
  const lost = layout.models.find((x) => x.name === 'A Star')!.built.nodes[1];
  assert.equal(lost.coords.length, 50);
  for (const c of lost.coords) near(c, [100, 100, 0], 'string 2');
});

test('star: individual start channels on several strings throw', () => {
  const el = model({ NumStrings: '2', NodesPerString: '10', Advanced: '1', String1: '1', String2: '31' });
  assert.throws(() => buildStar(el, CTX), UnsupportedModelError);
});

test('cube: individual start channels throw unless String1 is the start channel', () => {
  assert.throws(() => buildCube(model({ CubeWidth: '2', Advanced: '1', StartChannel: '1', String1: '7' }), CTX), UnsupportedModelError);
  const m = buildCube(model({ CubeWidth: '2', Strings: '2', Advanced: '1', StartChannel: '1', String1: '1', String2: '4' }), CTX);
  assert.deepEqual(offsets(m), [0, 3]);
});

// xLights reads a missing or empty String1 as channel 1, whatever StartChannel
// says (Model.cpp:1384; tools/xlights-oracle put every one of these on it).
for (const [displayAs, size] of [
  ['Circle', 'NumStrings="1" NodesPerString="16"'],
  ['Cube', 'CubeWidth="2" CubeHeight="2" CubeDepth="2"'],
  ['Sphere', 'NumStrings="1" NodesPerString="16"'],
  ['Spinner', 'NumStrings="1" NodesPerString="16"'],
  ['Star', 'NumStrings="1" NodesPerString="16"'],
  ['Wreath', 'NumStrings="1" NodesPerString="16"'],
  ['Horiz Matrix', 'NumStrings="1" NodesPerString="16"'],
  ['Tree 360', 'NumStrings="1" NodesPerString="16"'],
  ['Window Frame', 'TopNodes="4" SideNodes="4" BottomNodes="4"'],
  ['Custom', 'CustomModel="1,2,3"'],
]) {
  test(`${displayAs}: individual start channels with no String1 are not drawn on StartChannel; the Status drawer lists the model`, () => {
    const load = (attrs: string) =>
      loadShowLayout(`<xrgb><models><model name="Prop" DisplayAs="${displayAs}" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="5993" ${size} ${attrs}/></models></xrgb>`);
    for (const attrs of ['Advanced="1"', 'Advanced="1" String1=""']) {
      const layout = load(attrs);
      assert.deepEqual(layout.models, [], attrs);
      assert.equal(layout.skipped.length, 1);
      assert.match(layout.skipped[0].reason, /String1="", StartChannel="5993" is not supported/);
    }
    assert.equal(load('Advanced="1" String1="5993"').models[0].startChannel, 5992);
    assert.equal(load('').models[0].startChannel, 5992);
  });
}

// ---------------------------------------------------------------- the owner's show (XLWV_SHOW)

// Node counts per type, smallest first. No model names: the show's names stay
// in the show folder (test/real-show.test.ts holds the same counts in
// start-channel order).
const EXPECTED: Record<string, number[]> = {
  Custom: [48, 48, 90, 96, 99, 99, 99, 99],
  'Window Frame': [50, 50, 50],
  Tree: [800],
};

const BUILDERS: Record<string, ModelBuilder> = {
  Custom: buildCustom,
  'Window Frame': buildWindowFrame,
  Tree: buildTree,
};

test('owner show: Custom, Window Frame and Tree models', (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  const root = parseXml(readFileSync(join(show, 'xlights_rgbeffects.xml'), 'utf8'));
  const models = children(child(root, 'models')!, 'model');
  const nodeCounts: Record<string, number[]> = { Custom: [], 'Window Frame': [], Tree: [] };
  for (const el of models) {
    const type = el.attrs.DisplayAs;
    const builder = BUILDERS[type];
    if (!builder) continue;
    const name = el.attrs.name;
    const built = builder(el, CTX);
    nodeCounts[type].push(built.nodes.length);
    assert.deepEqual(offsets(built), seq(built.nodes.length, 3), `${name} offsets`);
    assert.equal(built.channelCount, built.nodes.length * 3, `${name} channel count`);
    const wp = readBoxedLocation(el).worldPos;
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    let far = 0;
    for (const n of built.nodes) {
      assert.ok(n.coords.length >= 1, `${name} node without lights`);
      for (const c of n.coords) {
        for (let i = 0; i < 3; i++) {
          assert.ok(Number.isFinite(c[i]), `${name} non-finite coordinate`);
          min[i] = Math.min(min[i], c[i]);
          max[i] = Math.max(max[i], c[i]);
        }
        far = Math.max(far, Math.hypot(c[0] - wp[0], c[1] - wp[1], c[2] - wp[2]));
      }
    }
    assert.ok(far < 100, `${name}: a light is ${far.toFixed(1)} from WorldPos`);
    const fmt = (v: Vec3): string => `(${v.map((x) => x.toFixed(1)).join(', ')})`;
    t.diagnostic(`${type} "${name}": ${built.nodes.length} nodes, bbox ${fmt(min)}..${fmt(max)}, worldPos ${fmt(wp)}, farthest ${far.toFixed(1)}${built.warnings.length ? ', warnings: ' + built.warnings.join('; ') : ''}`);
  }
  for (const type of Object.keys(nodeCounts)) nodeCounts[type].sort((a, b) => a - b);
  assert.deepEqual(nodeCounts, EXPECTED, 'node counts per type');
});
