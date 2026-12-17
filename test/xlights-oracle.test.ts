// xLights' own model code as the oracle for light positions.
//
// test/fixtures/xlights-oracle/<layout>.json is what xLights draws for
// layouts/<layout>.xml (with networks/<layout>.xml as its
// xlights_networks.xml when there is one): tools/xlights-oracle/run.sh loads
// the layout with xLights' ModelManager in a container and dumps every node's
// channel and every coord's world position (docs/development.md "The xLights
// oracle"). This test loads the same files with loadShowLayout, builds the
// light batch the renderer draws with buildShow, and compares, model by model
// and node by node: whether the model is drawn, the start channel of each node,
// and each light's position in the batch; and per model the centre the preview
// sorts models by.
//
// A position matches within 1e-4 of the model's size (its largest extent in
// the oracle, at least 1).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import type { LayoutModel } from '../src/core/layout.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import type { Show, ShowModel } from '../src/core/show.ts';
import { nodeChannel } from '../src/core/geometry/types.ts';
import { circleTriangles } from '../src/core/draw-order.ts';

const DIR = join(import.meta.dirname, 'fixtures', 'xlights-oracle');
const PIN_FILE = join(import.meta.dirname, '..', 'tools', 'xlights-oracle', 'XLIGHTS_COMMIT');
const REGENERATE = 'regenerate with tools/xlights-oracle/run.sh';
const REL_TOLERANCE = 1e-4;

// [x, y, z, bufX, bufY]
type OracleCoord = [number, number, number, number, number];

interface OracleModel {
  name: string;
  displayAs: string;
  type: string;
  active: boolean;
  startChannel: number;
  nodes: { ch: number; coords: OracleCoord[] }[];
  // GetHcenterPos, GetVcenterPos, GetDcenterPos: what ModelPreview sorts by
  centre: [number, number, number];
  // the program DisplayModelOnWindow drew into ('none' for no lights)
  program: 'solid' | 'transparent' | 'none';
  // Circle styles only: per node, every vertex of its triangles (xyz, three
  // per triangle) in world space, and the rim vertices' colour index less the
  // centre's (0 solid, the node count blended: alpha 0).
  rimColour?: number;
  circles?: number[][];
  // A Custom model whose background image loaded: its quad's six vertices
  // (x, y, z, u, v), brightness and alpha, the program that drew it and
  // whether any of the model's lights came first.
  background?: { brightness: number; alpha: number; program: string; afterLights: boolean; vertices: number[] };
}

interface Oracle {
  xlightsCommit: string;
  layoutSha256: string;
  networksSha256: string; // '' when the layout has no networks file
  is3d: boolean;
  models: OracleModel[];
  notLoaded: string[];
}

// Pairs of models that xLights draws the same on purpose: the same grid or
// tree shape written two ways, string counts and start nodes, which move no
// light and no channel on a Poly Line or a Cube, and Cube start corners whose
// rows of CubeModel.cpp:31 transformations wire the same at every size (four
// rows repeat the Front Top ones; two Stacked Left/Right pairs differ only by
// rotations that give the same order). Any other two models with the same
// lights mean an attribute that did nothing (usually a misspelt one), which
// would let the test pass without testing it.
const SAME_ON_PURPOSE = new Set([
  'cube: Cube BTL H FB = Cube FTL H FB',
  'cube: Cube BTL S FB = Cube FTL S FB',
  'cube: Cube BTR S LR = Cube FTL S LR',
  'cube: Cube BTR H FB = Cube FTR H FB',
  'cube: Cube BTR S FB = Cube FTR S FB',
  'cube: Cube BTL S LR = Cube FTR S LR',
  'cube: Cube FBL V FB = Cube Strings',
  'custom: Grid Base = Grid Compressed',
  'poly-line: Poly String Starts = Poly Strings',
  'tree: Tree 270 Legacy = Tree Typed 270',
  'tree: Tree Flat Legacy = Tree Typed Flat',
  'tree: Tree Ribbon Legacy = Tree Typed Ribbon',
]);

// "<layout>: <model>" -> why the viewer does not match yet.
const TODO: Record<string, string> = {};

// "<layout>: <model>" -> why the viewer does not build the model as lights.
// Each one must be in the viewer's layout.skipped; its comparison is skipped.
const NOT_BUILT: Record<string, string> = {
  'submodel-chains: Chain Half':
    'chained to a subbuffer submodel, whose nodes come from the parent buffer coordinates the builders do not keep (SubModel::initSubbufferRange)',
};

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function modelSize(om: OracleModel): number {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const n of om.nodes) {
    for (const c of n.coords) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], c[k]);
        hi[k] = Math.max(hi[k], c[k]);
      }
    }
  }
  return Math.max(1, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

// The model's lights relative to its own start channel, for spotting two
// models that came out the same.
function signature(om: OracleModel): string {
  return JSON.stringify(om.nodes.map((n) => [n.ch - om.startChannel, n.coords.map((c) => c.slice(0, 3).map((v) => v.toFixed(3)))]));
}

// Channels come from the layout's nodes, which is where buildShow reads them;
// positions come from the light batch the renderer draws.
function compareModel(om: OracleModel, vm: LayoutModel, sm: ShowModel, show: Show): void {
  const where = `${om.name} (${om.displayAs})`;
  const nodes = vm.built.nodes;
  assert.equal(sm.nodeCount, om.nodes.length, `${where}: ${sm.nodeCount} nodes drawn, xLights has ${om.nodes.length}`);
  const { positions, nodeIndex } = show.pixels;
  const tol = REL_TOLERANCE * modelSize(om);
  let light = sm.firstLight;
  for (let i = 0; i < om.nodes.length; i++) {
    const want = om.nodes[i];
    const ch = nodeChannel(vm.startChannel, nodes[i]);
    assert.equal(ch, want.ch, `${where} node ${i}: starts at channel ${ch}, xLights ${want.ch}`);
    const lights = nodes[i].coords.length;
    assert.equal(lights, want.coords.length, `${where} node ${i}: ${lights} lights, xLights has ${want.coords.length}`);
    for (let c = 0; c < want.coords.length; c++, light++) {
      assert.equal(nodeIndex[light], sm.firstNode + i, `${where} node ${i} light ${c}: drawn with node ${nodeIndex[light] - sm.firstNode}`);
      const w = want.coords[c];
      const g = [positions[light * 3], positions[light * 3 + 1], positions[light * 3 + 2]];
      const off = Math.max(Math.abs(g[0] - w[0]), Math.abs(g[1] - w[1]), Math.abs(g[2] - w[2]));
      assert.ok(
        off <= tol,
        `${where} node ${i} light ${c}: drawn at [${g[0].toFixed(5)}, ${g[1].toFixed(5)}, ${g[2].toFixed(5)}], ` +
          `xLights [${w[0]}, ${w[1]}, ${w[2]}] (off by ${off.toExponential(2)}, allowed ${tol.toExponential(2)})`,
      );
    }
  }
  assert.equal(sm.lightCount, light - sm.firstLight, `${where}: ${sm.lightCount} lights drawn, xLights has ${light - sm.firstLight}`);

  const centre = vm.built.placement.centre;
  const centreOff = Math.max(...centre.map((v, k) => Math.abs(v - om.centre[k])));
  assert.ok(centreOff <= tol, `${where}: centre [${centre.join(', ')}], xLights [${om.centre.join(', ')}]`);

  const mi = show.models.indexOf(sm);
  compareBackground(om, vm, mi, show, tol);
  const px = show.pixels;
  if (om.program !== 'none') {
    const transparent = px.modelTransparent[mi] === 1;
    assert.equal(transparent ? 'transparent' : 'solid', om.program, `${where}: drawn by the wrong program`);
  }
  const style = sm.lightCount > 0 ? px.style[sm.firstLight] : -1;
  assert.equal(om.circles !== undefined, style === 2 || style === 3, `${where}: circle style ${style}, xLights drew ${om.circles ? 'circles' : 'none'}`);
  if (om.circles === undefined) return;
  assert.equal(om.rimColour !== 0, style === 3, `${where}: the rim is ${style === 3 ? 'see-through' : 'solid'}, xLights rim colour ${om.rimColour}`);
  const u: [number, number, number] = [px.modelDisc[mi * 6], px.modelDisc[mi * 6 + 1], px.modelDisc[mi * 6 + 2]];
  const v: [number, number, number] = [px.modelDisc[mi * 6 + 3], px.modelDisc[mi * 6 + 4], px.modelDisc[mi * 6 + 5]];
  light = sm.firstLight;
  for (let i = 0; i < om.nodes.length; i++) {
    const got: number[] = [];
    for (let c = 0; c < om.nodes[i].coords.length; c++, light++) {
      const pos: [number, number, number] = [px.positions[light * 3], px.positions[light * 3 + 1], px.positions[light * 3 + 2]];
      got.push(...circleTriangles(pos, px.sizePx[light], u, v));
    }
    const want = om.circles[i];
    assert.equal(got.length, want.length, `${where} node ${i}: ${got.length / 9} circle triangles, xLights ${want.length / 9}`);
    for (let k = 0; k < want.length; k++) {
      const off = Math.abs(got[k] - want[k]);
      assert.ok(
        off <= tol,
        `${where} node ${i}: circle vertex ${Math.floor(k / 3)} ${'xyz'[k % 3]} is ${got[k]}, xLights ${want[k]} (off by ${off.toExponential(2)})`,
      );
    }
  }
}

// The layouts name their background images as /layouts/<file>, where the
// dump's container mounts the layouts folder. The renderer draws a
// background in the solid program before the model's lights; the dump must
// agree, and the quad, brightness and alpha must match.
// mi is the drawn model's index, or -1 for an inactive model: its lights are
// not drawn, but a Custom model's background is.
function compareBackground(om: OracleModel, vm: LayoutModel, mi: number, show: Show, tol: number): void {
  const where = `${om.name} (${om.displayAs})`;
  const mine = vm.built.background;
  const drawn = show.backgrounds.find((b) => b.name === om.name);
  if (drawn !== undefined) assert.equal(drawn.model, mi, `${where}: the background goes with model ${drawn.model}, not ${mi}`);
  if (om.background === undefined) {
    const there = mine !== undefined && mine.file.startsWith('/layouts/') && existsSync(join(DIR, 'layouts', basename(mine.file)));
    assert.ok(!there, `${where}: xLights draws no background, the viewer would draw ${mine?.file}`);
    return;
  }
  assert.ok(mine !== undefined && drawn !== undefined, `${where}: xLights draws a background, the viewer has none`);
  const want = om.background;
  assert.equal(want.program, 'solid', `${where}: xLights drew the background in the ${want.program} program`);
  assert.equal(want.afterLights, false, `${where}: xLights drew lights before the background`);
  assert.equal(mine.brightness, want.brightness, `${where}: background brightness`);
  assert.equal(mine.alpha, want.alpha, `${where}: background alpha`);
  assert.equal(drawn.vertices.length, want.vertices.length, `${where}: background vertices`);
  for (let k = 0; k < want.vertices.length; k++) {
    const off = Math.abs(drawn.vertices[k] - want.vertices[k]);
    assert.ok(off <= tol, `${where}: background vertex ${Math.floor(k / 5)} value ${k % 5} is ${drawn.vertices[k]}, xLights ${want.vertices[k]}`);
  }
}

const pin = readFileSync(PIN_FILE, 'utf8').trim();
const layouts = readdirSync(join(DIR, 'layouts'))
  .filter((f) => f.endsWith('.xml'))
  .sort();

test('the oracle fixtures are one set: a pinned commit, and a layout for every dump and networks file', () => {
  assert.match(pin, /^[0-9a-f]{40}$/, 'tools/xlights-oracle/XLIGHTS_COMMIT');
  assert.ok(layouts.length > 0);
  const orphans = [
    ...readdirSync(DIR).filter((f) => f.endsWith('.json')),
    ...readdirSync(join(DIR, 'networks')).map((f) => `networks/${f}`),
  ].filter((f) => !layouts.includes(`${basename(basename(f, '.json'), '.xml')}.xml`));
  assert.deepEqual(orphans, [], `files with no layouts/<name>.xml; ${REGENERATE}, which deletes stale dumps`);
  const notBuiltLayouts = Object.keys(NOT_BUILT).filter((k) => !layouts.includes(`${k.slice(0, k.indexOf(': '))}.xml`));
  assert.deepEqual(notBuiltLayouts, [], 'NOT_BUILT keys with no layout');
});

for (const file of layouts) {
  const name = basename(file, '.xml');
  const jsonPath = join(DIR, `${name}.json`);
  if (!existsSync(jsonPath)) {
    test(`${name}: has its xLights dump`, () => {
      assert.fail(`test/fixtures/xlights-oracle/${name}.json is missing; ${REGENERATE}`);
    });
    continue;
  }
  const oracle = JSON.parse(readFileSync(jsonPath, 'utf8')) as Oracle;
  const xml = readFileSync(join(DIR, 'layouts', file), 'utf8');
  const networksPath = join(DIR, 'networks', file);
  const networks = existsSync(networksPath) ? readFileSync(networksPath, 'utf8') : undefined;
  const layout = loadShowLayout(xml, networks);
  const show = buildShow(layout, { storedOffset: (c) => c });
  const notBuilt = Object.keys(NOT_BUILT)
    .filter((k) => k.startsWith(`${name}: `))
    .map((k) => k.slice(name.length + 2))
    .sort();

  test(`${name}: the dump is of this layout, from the pinned xLights commit`, () => {
    assert.equal(oracle.xlightsCommit, pin, `${name}.json is from xLights ${oracle.xlightsCommit}, the pin is ${pin}; ${REGENERATE}`);
    assert.equal(oracle.layoutSha256, sha256(xml), `layouts/${file} changed since ${name}.json was made; ${REGENERATE}`);
    assert.equal(
      oracle.networksSha256,
      networks === undefined ? '' : sha256(networks),
      `networks/${file} changed, appeared or went since ${name}.json was made; ${REGENERATE}`,
    );
  });

  test(`${name}: the viewer loads the models xLights loads`, () => {
    assert.equal(layout.is3d, oracle.is3d, '3D mode');
    assert.deepEqual(oracle.notLoaded, [], 'models xLights did not load');
    assert.deepEqual(
      layout.skipped.map((s) => s.name).sort(),
      notBuilt,
      `models the viewer skipped: ${layout.skipped.map((s) => `${s.name} (${s.reason})`).join('; ')}`,
    );
    assert.deepEqual(
      layout.models.map((m) => m.name).sort(),
      oracle.models
        .map((m) => m.name)
        .filter((n) => !notBuilt.includes(n))
        .sort(),
    );
  });

  test(`${name}: no two models came out the same by accident`, () => {
    const seen = new Map<string, string>();
    const unexpected: string[] = [];
    for (const om of oracle.models) {
      const sig = signature(om);
      const earlier = seen.get(sig);
      if (earlier !== undefined && !SAME_ON_PURPOSE.has(`${name}: ${earlier} = ${om.name}`)) {
        unexpected.push(`${earlier} = ${om.name}`);
      }
      seen.set(sig, om.name);
    }
    assert.deepEqual(unexpected, [], 'models with the same lights in xLights');
  });

  for (const om of oracle.models) {
    const key = `${name}: ${om.name}`;
    if (NOT_BUILT[key] !== undefined) {
      test(`${key} matches xLights`, { skip: NOT_BUILT[key] }, () => {});
      continue;
    }
    test(`${key} matches xLights`, { todo: TODO[key] }, () => {
      const vm = layout.models.find((m) => m.name === om.name);
      assert.ok(vm !== undefined, `${om.name} is not in the viewer's layout`);
      assert.equal(vm.active, om.active, `${om.name}: active is ${vm.active}, xLights ${om.active}`);
      const sm = show.models.find((m) => m.name === om.name);
      if (!om.active) {
        // Model::DisplayModelOnWindow (Model.cpp:3141) draws none of its
        // lights; CustomModel::DisplayModelOnWindow (CustomModel.cpp:148) has
        // added its background before that, in the model order its centre gives.
        assert.equal(sm, undefined, `${om.name} is drawn, but xLights does not draw an inactive model's lights`);
        assert.ok(show.inactive.includes(om.name), `${om.name} is not in show.inactive`);
        assert.equal(om.program, 'none', `${om.name}: xLights drew its lights`);
        const tol = REL_TOLERANCE * modelSize(om);
        const centre = vm.built.placement.centre;
        const centreOff = Math.max(...centre.map((v, k) => Math.abs(v - om.centre[k])));
        assert.ok(centreOff <= tol, `${om.name}: centre [${centre.join(', ')}], xLights [${om.centre.join(', ')}]`);
        compareBackground(om, vm, -1, show, tol);
        return;
      }
      assert.ok(sm !== undefined, `${om.name} is not drawn`);
      compareModel(om, vm, sm, show);
    });
  }
}
