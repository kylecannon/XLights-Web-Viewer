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
// and each light's position in the batch.
//
// A position matches within 1e-4 of the model's size (its largest extent in
// the oracle, at least 1).
//
// A DMX model draws a shape in place of its nodes. For a layout with an
// <oracleFrames> element the dump also holds, per DMX model and frame, the
// draw calls xLights' house preview makes (tools/xlights-oracle/dump.cpp):
// the test draws the same frames, in the same order, with show.fillDmx and
// compares call by call: kind, vertex count, colours and texture settings
// exactly, positions within 1e-4 of the call's own extent.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import type { LayoutModel } from '../src/core/layout.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import type { Show, ShowModel } from '../src/core/show.ts';
import { nodeChannel } from '../src/core/geometry/types.ts';
import { LIGHT_SHAPE } from '../src/core/show.ts';
import { DMX_LINES, DMX_TEXTURE, DMX_TRIANGLES, DmxGeometry } from '../src/core/dmx/draw.ts';
import type { DmxCall } from '../src/core/dmx/draw.ts';
import { child, children, parseXml } from '../src/core/xml.ts';

const DIR = join(import.meta.dirname, 'fixtures', 'xlights-oracle');
const PIN_FILE = join(import.meta.dirname, '..', 'tools', 'xlights-oracle', 'XLIGHTS_COMMIT');
const REGENERATE = 'regenerate with tools/xlights-oracle/run.sh';
const REL_TOLERANCE = 1e-4;

// [x, y, z, bufX, bufY]
type OracleCoord = [number, number, number, number, number];

interface OracleCall {
  kind: 'lines' | 'triangles' | 'texture';
  v: number[][]; // [x, y, z, r, g, b, a], or [x, y, z, u, v] for a texture
  image?: string;
  bright?: number;
  alpha?: number;
}

interface OracleDraw {
  solid: OracleCall[];
  transparent: OracleCall[];
}

interface OracleModel {
  name: string;
  displayAs: string;
  type: string;
  active: boolean;
  startChannel: number;
  nodes: { ch: number; coords: OracleCoord[] }[];
  draws?: OracleDraw[]; // DMX models, one per <oracleFrames> frame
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
const NOT_BUILT: Record<string, string> = {};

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
    if (vm.built.dmx !== undefined) {
      for (let c = 0; c < lights; c++) {
        assert.equal(show.pixels.style[sm.firstLight + i + c], LIGHT_SHAPE, `${where} node ${i}: a DMX node is not drawn as a light`);
      }
    }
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
}

// The frames of a layout's <oracleFrames>: per frame, every channel from 0,
// as tools/xlights-oracle/dump.cpp builds them.
function oracleFrames(xml: string): Uint8Array[] {
  const frames = child(parseXml(xml), 'oracleFrames');
  if (frames === undefined) return [];
  return children(frames, 'frame').map((f) => {
    const data = new Uint8Array(1 << 16);
    for (const set of children(f, 'set')) {
      let ch = Number(set.attrs.ch) - 1;
      for (const v of (set.attrs.values ?? '').split(',')) data[ch++] = Number(v);
    }
    return data;
  });
}

const IMAGES = join(DIR, 'images');
// The dump sees test/fixtures/xlights-oracle/images/ at /images.
function imageReady(file: string): boolean {
  return file.startsWith('/images/') && existsSync(join(IMAGES, file.slice('/images/'.length)));
}

const KIND: Record<string, number> = { triangles: DMX_TRIANGLES, lines: DMX_LINES, texture: DMX_TEXTURE };

function compareCalls(where: string, want: OracleCall[], got: DmxCall[], g: DmxGeometry): void {
  assert.deepEqual(
    got.map((c) => `${c.kind}x${c.count}`),
    want.map((c) => `${KIND[c.kind]}x${c.v.length}`),
    `${where}: draw calls (kind x vertices; 0 triangles, 1 lines, 2 texture)`,
  );
  for (let k = 0; k < want.length; k++) {
    const w = want[k];
    const c = got[k];
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of w.v) for (let a = 0; a < 3; a++) {
      lo = Math.min(lo, v[a]);
      hi = Math.max(hi, v[a]);
    }
    const tol = REL_TOLERANCE * Math.max(1, hi - lo);
    if (w.kind === 'texture') {
      assert.deepEqual([c.image, c.bright, c.alpha], [w.image, w.bright, w.alpha], `${where} call ${k}: texture`);
    }
    for (let i = 0; i < w.v.length; i++) {
      const at = c.first + i;
      const p = [g.pos[at * 3], g.pos[at * 3 + 1], g.pos[at * 3 + 2]];
      const off = Math.max(...[0, 1, 2].map((a) => Math.abs(p[a] - w.v[i][a])));
      assert.ok(off <= tol, `${where} call ${k} vertex ${i}: at [${p.map((x) => x.toFixed(5))}], xLights [${w.v[i].slice(0, 3)}]`);
      if (w.kind === 'texture') {
        assert.deepEqual([g.uv[at * 2], g.uv[at * 2 + 1]], w.v[i].slice(3), `${where} call ${k} vertex ${i}: uv`);
      } else {
        assert.deepEqual([...g.col.subarray(at * 4, at * 4 + 4)], w.v[i].slice(3), `${where} call ${k} vertex ${i}: colour`);
      }
    }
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

  const frames = oracleFrames(xml);
  const dmxOracle = oracle.models.filter((om) => om.draws !== undefined);
  if (frames.length > 0 || dmxOracle.length > 0) {
    test(`${name}: every DMX model draws what xLights draws, frame by frame`, () => {
      assert.ok(dmxOracle.length > 0, 'the dump has no draws: regenerate it');
      // Each model is drawn once with every channel 0 first, as the dump does.
      const g = new DmxGeometry();
      show.fillDmx(new Uint8Array(1 << 16), g, imageReady);
      for (let f = 0; f < frames.length; f++) {
        show.fillDmx(frames[f], g, imageReady);
        for (const om of dmxOracle) {
          const want = (om.draws as OracleDraw[])[f];
          const d = g.models.find((m) => m.name === om.name);
          const where = `${om.name} frame ${f}`;
          if (d === undefined) {
            assert.deepEqual(want, { solid: [], transparent: [] }, `${where}: not drawn, xLights draws it`);
            continue;
          }
          compareCalls(`${where} solid`, want.solid, d.solid, g);
          compareCalls(`${where} transparent`, want.transparent, d.transparent, g);
        }
      }
    });
  }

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
        // Model::DisplayModelOnWindow (Model.cpp:3141) draws nothing for it.
        assert.equal(sm, undefined, `${om.name} is drawn, but xLights does not draw an inactive model`);
        assert.ok(show.inactive.includes(om.name), `${om.name} is not in show.inactive`);
        return;
      }
      assert.ok(sm !== undefined, `${om.name} is not drawn`);
      compareModel(om, vm, sm, show);
    });
  }
}
