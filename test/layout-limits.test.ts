// A layout with a count gone wrong (src/core/geometry/limits.ts): the model is
// left out with the reason, soon and without the memory the count asks for,
// and the rest of the show is drawn. And two other slips of a hand-edited
// file that xLights reads in its own way.
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MAX_LAYOUT_LIGHTS, MAX_MODEL_LIGHTS } from '../src/core/geometry/limits.ts';
import { loadShowLayout } from '../src/core/show.ts';

const model = (name: string, type: string, attrs: string, children = ''): string =>
  `<model name="${name}" DisplayAs="${type}" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="1" WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="1" ScaleY="1" ScaleZ="1" X2="10" Y2="0" Z2="0" ${attrs}>${children}</model>`;
const show = (...models: string[]): ReturnType<typeof loadShowLayout> => loadShowLayout(`<xrgb><models>${models.join('')}</models></xrgb>`);
const PORCH = model('Porch', 'Single Line', 'NumStrings="1" NodesPerString="12" LightsPerNode="1"');

// Each type's counts, one of them wrong: alone, or only when multiplied out.
const HUGE = 1_999_999_999;
const CASES: [string, string][] = [
  ['Single Line', `NumStrings="1" NodesPerString="${HUGE}"`],
  ['Single Line', 'NumStrings="50021" NodesPerString="50021"'],
  ['Single Line', 'NumStrings="1" NodesPerString="50021" LightsPerNode="50021"'],
  ['Arches', `NumArches="${HUGE}" NodesPerArch="7"`],
  ['Arches', 'NumArches="2" NodesPerArch="50021" LightsPerNode="50021"'],
  ['Arches', 'NumArches="1" NodesPerArch="50021" LightsPerNode="50021" LayerSizes="7,9"'],
  ['Candy Canes', `NumCanes="${HUGE}" NodesPerCane="7"`],
  ['Candy Canes', 'NumCanes="3" NodesPerCane="50021" LightsPerNode="50021"'],
  ['Channel Block', `NumChannels="${HUGE}"`],
  ['Circle', `NumStrings="1" NodesPerString="${HUGE}"`],
  ['Cube', 'CubeWidth="2003" CubeHeight="2003" CubeDepth="2003"'],
  ['Custom', `CustomModel="1,2;3,4" CustomStrings="${HUGE}"`],
  ['Custom', `CustomModel="1,2,${HUGE};4,5,6"`],
  ['Custom', `CustomModelCompressed="1,0,0;${HUGE},0,1"`],
  ['Custom', `CustomModelCompressed="1,${HUGE},1"`],
  ['Custom', 'CustomModelCompressed="1,30011,30011"'],
  ['Custom', `CustomModelCompressed="1,0,0;2,0,1;3,0,2,${HUGE}"`],
  ['Custom', `CustomModel="${'1,'.repeat(9011)}${';'.repeat(9011)}"`],
  ['Custom', `CustomModel="${'1|'.repeat(9011)}${'1;'.repeat(9011)}"`],
  ['Arches', `NumArches="1" NodesPerArch="7" LayerSizes="3,${HUGE}"`],
  // 2,000,000,000 in the low 32 bits, which most types read
  ['Circle', 'NumStrings="-2294967296" NodesPerString="7"'],
  ['Star', 'NumStrings="1" NodesPerString="50" StarPoints="-2294967296"'],
  ['DmxGeneral', `DmxChannelCount="${HUGE}"`],
  ['Icicles', 'NumStrings="50021" NodesPerString="50021"'],
  ['Horiz Matrix', 'NumStrings="50021" NodesPerString="50021" StrandsPerString="1"'],
  ['Vert Matrix', `parm1="16" parm2="${HUGE}" parm3="1"`],
  ['Tree 360', 'NumStrings="50021" NodesPerString="50021" StrandsPerString="1"'],
  ['Sphere', `NumStrings="${HUGE}" NodesPerString="7" StrandsPerString="1"`],
  ['MultiPoint', `MultiStrings="${HUGE}" NumPoints="2" PointData="0,0,0,1,1,0"`],
  ['MultiPoint', `MultiStrings="1" NumPoints="${HUGE}" PointData="0,0,0,1,1,0"`],
  ['Poly Line', `PolyStrings="1" NumPoints="2" PointData="0,0,0,1,1,0" Seg1="${HUGE}"`],
  ['Poly Line', 'PolyStrings="1" NumPoints="2" PointData="0,0,0,1,1,0" Seg1="50021" LightsPerNode="50021"'],
  ['Spinner', 'NumStrings="50021" ArmsPerString="3" NodesPerArm="50021"'],
  ['Star', `NumStrings="1" NodesPerString="50" StarPoints="${HUGE}"`],
  ['Window Frame', 'TopNodes="700001" SideNodes="700001" BottomNodes="3"'],
  ['Wreath', 'NumStrings="50021" NodesPerString="50021"'],
];

test('a count gone wrong leaves its model out with the reason, and the rest of the show is drawn', () => {
  for (const type of ['RGB Nodes', 'Single Color Red']) {
    for (const [kind, attrs] of CASES) {
      // a line or a cane of one colour takes no LightsPerNode
      if (type !== 'RGB Nodes' && /Line$|Canes$/.test(kind) && attrs.includes('LightsPerNode')) continue;
      const l = show(model('Wrong', kind, attrs).replace('RGB Nodes', type), PORCH);
      assert.deepEqual(l.models.map((m) => m.name), ['Porch'], `${kind} ${attrs}`);
      assert.match(l.skipped[0].reason, /^unsupported: (?:\w+="-?\d+" is|its \d+ lights are|its grid of \d+ cells is) over the viewer's limit of (?:1048576|67108864)\b/, `${kind} ${attrs}`);
    }
  }
  // but for LightsPerNode, which xLights cuts to 1,000
  assert.equal(show(model('Eaves', 'Single Line', `NumStrings="1" NodesPerString="3" LightsPerNode="${HUGE}"`)).models[0].built.nodes[0].coords.length, 1000);
});

// Every attribute that any model type's builder reads, each with an absurd
// value in turn: a new one that makes something for each of its number and has
// no limit ends this process's memory or its time. In a process of its own,
// which says each one it tries.
test('no attribute of any model type takes the page\'s memory or its time', () => {
  const src = new URL('../src/core/', import.meta.url).href;
  const code = `
    import fs from 'node:fs';
    const { BUILDERS } = await import('${src}geometry/index.ts');
    const { loadLayout } = await import('${src}layout.ts');
    const { parseXml } = await import('${src}xml.ts');
    const names = new Set();
    const spy = (attrs) => new Proxy(attrs, {
      get: (t, k) => (typeof k === 'string' && names.add(k), t[k]),
      getOwnPropertyDescriptor: (t, k) => (typeof k === 'string' && names.add(k), Reflect.getOwnPropertyDescriptor(t, k)),
    });
    const spied = Object.fromEntries(Object.entries(BUILDERS).map(([k, build]) => [k, (el, ctx) => build({ ...el, attrs: spy(el.attrs) }, ctx)]));
    const load = (attrs) => loadLayout(parseXml('<xrgb><models><model ' + Object.entries(attrs).map(([k, v]) => k + '="' + v + '"').join(' ') + '/></models></xrgb>'), undefined, spied);
    // Counts that make a few of everything, so that each is used when another
    // one is absurd. Without them the builders read parm1 to parm3.
    const counts = {};
    for (const k of ['NumStrings', 'NumArches', 'NumCanes', 'ArmsPerString', 'MultiStrings', 'CustomStrings', 'PolyStrings', 'Strings', 'CubeWidth', 'CubeHeight', 'CubeDepth', 'CustomWidth', 'CustomHeight']) counts[k] = '2';
    for (const k of ['NodesPerString', 'NodesPerArch', 'NodesPerCane', 'NodesPerArm', 'NumChannels', 'StarPoints', 'TopNodes', 'SideNodes', 'BottomNodes', 'Seg1', 'Seg2']) counts[k] = '6';
    let tried = 0;
    for (const type of Object.keys(BUILDERS)) for (const StringType of ['RGB Nodes', 'Single Color Red']) for (const more of [{ parm1: '2', parm2: '6', parm3: '1' }, counts, { ...counts, Advanced: '1', String1: '1' }]) {
      const base = { name: 'Eaves', DisplayAs: type, LayoutGroup: 'Default', StringType, StartChannel: '1', X2: '10', CustomModel: '1,2;3,4', PointData: '0,0,0,1,1,0,2,0,0', NumPoints: '3', DmxChannelCount: '7', ...more };
      names.clear();
      load(base);
      for (const k of [...names]) for (const v of ['1999999999', '-2294967296', '3,1999999999']) {
        fs.writeSync(1, type + ' ' + StringType + ' ' + k + '=' + v + '\\n');
        const from = process.threadCpuUsage();
        load({ ...base, [k]: v });
        const { user, system } = process.threadCpuUsage(from);
        if (user + system > 1e6) throw new Error('over a second of work');
        tried++;
      }
    }
    fs.writeSync(1, 'tried ' + tried);
  `;
  const run = spawnSync(process.execPath, ['--max-old-space-size=1000', '--input-type=module', '-e', code], { encoding: 'utf8', timeout: 120_000, maxBuffer: 1e8 });
  const last = run.stdout.split('\n').at(-1) || run.stdout.split('\n').at(-2);
  assert.equal(run.status, 0, `${last}: ${run.signal ?? ''} ${run.stderr.slice(0, 600)}`);
  assert.ok(Number(/^tried (\d+)$/.exec(last ?? '')?.[1]) > 5000, last);
});

test('the limits themselves: a model as large as one may be is drawn, and the layout as a whole has one too', () => {
  // few lights in a deep grid, as of a prop measured in 3D
  assert.equal(show(model('Shrub', 'Custom', 'CustomModelCompressed="1,0,0,0;2,249,249,399"')).models[0].built.nodes.length, 2);
  const wide = (name: string): string => model(name, 'Horiz Matrix', `NumStrings="512" NodesPerString="${MAX_MODEL_LIGHTS / 512}" StrandsPerString="1"`);
  assert.equal(MAX_LAYOUT_LIGHTS, 2 * MAX_MODEL_LIGHTS);
  const l = show(wide('Wall east'), wide('Wall west'), PORCH);
  // xLights' order is by name: Porch is built first, so the second wall is too much.
  assert.deepEqual(l.models.map((m) => m.name).sort(), ['Porch', 'Wall east']);
  assert.deepEqual(l.skipped.map((s) => [s.name, s.reason]), [['Wall west',`unsupported: with its ${MAX_MODEL_LIGHTS} lights the layout would be over the viewer's limit of ${MAX_LAYOUT_LIGHTS}`]]);
});

test('a long reason is quoted in part by the models that depend on it', () => {
  const followers = Array.from({ length: 300 }, (_, i) => PORCH.replace('"Porch"', `"Link${i}"`).replace('StartChannel="1"', `StartChannel="&gt;${i === 0 ? 'Flake' : `Link${i - 1}`}:1"`));
  // a type the viewer does not know is named in the reason
  const l = show(model('Flake', 'Snow'.repeat(9999), ''), ...followers);
  assert.ok(l.skipped[0].reason.length > 39_000);
  assert.equal(l.skipped.length, 301);
  for (const s of l.skipped.slice(1)) assert.ok(s.reason.length < 1000, `${s.name}: ${s.reason.length}`);
});

test('a second ControllerConnection with Port="-999" keeps the port of the first', () => {
  const on = (...ports: number[]): string => model('Eaves', 'Single Line', 'NumStrings="1" NodesPerString="12" LightsPerNode="1" Controller="Garage"', ports.map((p) => `<ControllerConnection Port="${p}" Protocol="ws2811"/>`).join(''));
  const networks = '<Networks><Controller Name="Attic" Type="Ethernet" IP="192.0.2.10" Protocol="DDP"><network NetworkType="DDP" MaxChannels="90"/></Controller><Controller Name="Garage" Type="Ethernet" IP="192.0.2.11" Protocol="DDP" AutoLayout="1" AutoSize="1"><network NetworkType="DDP" MaxChannels="60"/></Controller></Networks>';
  const start = (...ports: number[]): number => loadShowLayout(`<xrgb><models>${on(...ports)}</models></xrgb>`, networks).models[0].startChannel;
  // on port 3, the controller's layout puts it at the controller's first channel
  assert.equal(start(3), 90);
  assert.equal(start(3, -999), start(3));
  assert.notEqual(start(-999), start(3));
});

test('a negative string count with Advanced="1" has xLights leave the model out, and what starts from it', () => {
  const l = show(model('Eaves', 'Single Line', 'NumStrings="-3" NodesPerString="12" LightsPerNode="1" Advanced="1" String1="1"'), PORCH, PORCH.replace('"Porch"', '"Rail"').replace('StartChannel="1"', 'StartChannel="&gt;Eaves:1"'));
  assert.deepEqual(l.models.map((m) => m.name), ['Porch']);
  assert.deepEqual(l.skipped.map((s) => [s.name, s.reason]), [
    ['Eaves', 'Advanced="1" with -3 strings, which xLights does not load'],
    ['Rail', 'start channel ">Eaves:1" depends on skipped model "Eaves" (Advanced="1" with -3 strings, which xLights does not load)'],
  ]);
  // Three types have a count of their own, read after the common one.
  for (const [type, count, rest] of [['Custom', 'CustomStrings', 'CustomModel="1,2;3,4"'], ['MultiPoint', 'MultiStrings', 'NumPoints="2" PointData="0,0,0,1,1,0"'], ['Poly Line', 'PolyStrings', 'NumPoints="2" PointData="0,0,0,1,1,0" Seg1="5"']]) {
    const own = show(model('Eaves', type, `${count}="-2" ${rest} Advanced="1" String1="1"`), PORCH);
    assert.deepEqual(own.skipped.map((s) => s.reason), ['Advanced="1" with -2 strings, which xLights does not load'], type);
  }
  // Without it the count is read as 1.
  assert.equal(show(model('Eaves', 'Single Line', 'NumStrings="-3" NodesPerString="12" LightsPerNode="1"')).models[0].built.nodes.length, 12);
});
