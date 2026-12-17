// xLights' own model code as the oracle for light positions.
//
// test/fixtures/xlights-oracle/<layout>.json is what xLights draws for
// layouts/<layout>.xml: tools/xlights-oracle/run.sh loads the layout with
// xLights' ModelManager in a container and dumps every node's channel and
// every coord's world position (docs/development.md "The xLights oracle").
// This test loads the same XML through loadLayout and the viewer's builders
// and compares, model by model and node by node, what the house preview
// draws: the start channel of each node and each light's position, with z
// flattened to 0 in a 2D layout as src/core/show.ts does.
//
// A position matches within 1e-4 of the model's size (its largest extent in
// the oracle, at least 1).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { parseXml } from '../src/core/xml.ts';
import { loadLayout } from '../src/core/layout.ts';
import type { LayoutModel } from '../src/core/layout.ts';
import { BUILDERS } from '../src/core/geometry/index.ts';

const DIR = join(import.meta.dirname, 'fixtures', 'xlights-oracle');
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
}

interface Oracle {
  xlightsCommit: string;
  is3d: boolean;
  models: OracleModel[];
  notLoaded: string[];
}

// Pairs of models that xLights draws the same on purpose: the same grid or
// tree shape written two ways, and string counts and start nodes, which move
// no light and no channel on a Poly Line. Any other two models with the same
// lights mean an attribute that did nothing (usually a misspelt one), which
// would let the test pass without testing it.
const SAME_ON_PURPOSE = new Set([
  'custom: Grid Base = Grid Compressed',
  'poly-line: Poly String Starts = Poly Strings',
  'tree: Tree 270 Legacy = Tree Typed 270',
  'tree: Tree Flat Legacy = Tree Typed Flat',
  'tree: Tree Ribbon Legacy = Tree Typed Ribbon',
]);

// "<layout>: <model>" -> why the viewer does not match yet.
const TODO: Record<string, string> = {};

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

function compareModel(om: OracleModel, vm: LayoutModel, is3d: boolean): void {
  const where = `${om.name} (${om.displayAs})`;
  const nodes = vm.built.nodes;
  assert.equal(nodes.length, om.nodes.length, `${where}: ${nodes.length} nodes, xLights has ${om.nodes.length}`);
  const tol = REL_TOLERANCE * modelSize(om);
  for (let i = 0; i < om.nodes.length; i++) {
    const want = om.nodes[i];
    const got = nodes[i];
    const ch = vm.startChannel + got.offset;
    assert.equal(ch, want.ch, `${where} node ${i}: starts at channel ${ch}, xLights ${want.ch}`);
    assert.equal(got.coords.length, want.coords.length, `${where} node ${i}: ${got.coords.length} lights, xLights has ${want.coords.length}`);
    for (let c = 0; c < want.coords.length; c++) {
      const w = want.coords[c];
      const g = got.coords[c];
      const gz = is3d ? g[2] : 0;
      const off = Math.max(Math.abs(g[0] - w[0]), Math.abs(g[1] - w[1]), Math.abs(gz - w[2]));
      assert.ok(
        off <= tol,
        `${where} node ${i} light ${c}: at [${g[0].toFixed(5)}, ${g[1].toFixed(5)}, ${gz.toFixed(5)}], ` +
          `xLights [${w[0]}, ${w[1]}, ${w[2]}] (off by ${off.toExponential(2)}, allowed ${tol.toExponential(2)})`,
      );
    }
  }
}

const layouts = readdirSync(join(DIR, 'layouts'))
  .filter((f) => f.endsWith('.xml'))
  .sort();

test('every oracle layout has its xLights dump, from one xLights commit', () => {
  assert.ok(layouts.length > 0);
  const commits = new Set<string>();
  for (const f of layouts) {
    const oracle = JSON.parse(readFileSync(join(DIR, `${basename(f, '.xml')}.json`), 'utf8')) as Oracle;
    assert.match(oracle.xlightsCommit, /^[0-9a-f]{40}$/);
    commits.add(oracle.xlightsCommit);
  }
  assert.equal(commits.size, 1, `dumps from several xLights commits: ${[...commits].join(', ')}`);
});

for (const file of layouts) {
  const name = basename(file, '.xml');
  const oracle = JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8')) as Oracle;
  const layout = loadLayout(parseXml(readFileSync(join(DIR, 'layouts', file), 'utf8')), undefined, BUILDERS);

  test(`${name}: the viewer loads the models xLights loads`, () => {
    assert.equal(layout.is3d, oracle.is3d, '3D mode');
    assert.deepEqual(oracle.notLoaded, [], 'models xLights did not load');
    assert.deepEqual(layout.skipped, [], 'models the viewer skipped');
    assert.deepEqual(
      layout.models.map((m) => m.name).sort(),
      oracle.models.map((m) => m.name).sort(),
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
    test(`${key} matches xLights`, { todo: TODO[key] }, () => {
      const vm = layout.models.find((m) => m.name === om.name);
      assert.ok(vm !== undefined, `${om.name} is not in the viewer's layout`);
      compareModel(om, vm, oracle.is3d);
    });
  }
}
