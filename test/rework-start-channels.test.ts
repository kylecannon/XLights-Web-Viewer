// ModelManager::ReworkStartChannel as the viewer ports it (src/core/layout.ts
// reworkStartChannel). test/xlights-oracle.test.ts checks the same pass against
// xLights' own output on layouts/rework-*.xml; these cases pin each rule on a
// layout small enough to read, with start channels worked out by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mat4Identity } from '../src/core/math.ts';
import { parseXml } from '../src/core/xml.ts';
import type { BuiltModel, BuildContext, ModelBuilder } from '../src/core/geometry/types.ts';
import { UnsupportedModelError } from '../src/core/geometry/types.ts';
import { loadLayout } from '../src/core/layout.ts';
import { resolveControllerVendor } from '../src/core/controller-caps.ts';
import { planOutputs } from '../src/core/ddp.ts';
import { loadShowLayout, showControllers } from '../src/core/show.ts';
import type { Layout } from '../src/core/layout.ts';

// TestNodes nodes, three channels each (RGB Nodes). TestFail="1" is a model the
// viewer cannot build (as an exportFirstStrand tree or Advanced="1" model).
const fake: ModelBuilder = (el, ctx: BuildContext): BuiltModel => {
  if (el.attrs.TestFail === '1') throw new UnsupportedModelError('TestFail="1" is not supported');
  const n = Number(el.attrs.TestNodes ?? '1');
  const nodes = [];
  for (let i = 0; i < n; i++) nodes.push({ offset: i * ctx.channelsPerNode, coords: [[i, 0, 0] as [number, number, number]] });
  return { nodes, channelCount: n * ctx.channelsPerNode, warnings: [], placement: { matrix: mat4Identity(), centre: [0, 0, 0], span: 2 } };
};

// <model> with its ControllerConnection; sc is the StartChannel as the file has it.
function model(
  name: string,
  attrs: { controller?: string; sc: string; nodes: number; chain?: string; port?: number; protocol?: string; extra?: string; fail?: boolean; displayAs?: string },
): string {
  const cc = attrs.port === undefined ? '' : `<ControllerConnection Port="${attrs.port}" Protocol="${attrs.protocol ?? 'ws2811'}" ${attrs.extra ?? ''}/>`;
  return (
    `<model name="${name}" DisplayAs="${attrs.displayAs ?? 'Single Line'}" LayoutGroup="Default" StringType="RGB Nodes" ` +
    `${attrs.controller === undefined ? '' : `Controller="${attrs.controller}" `}StartChannel="${attrs.sc}" ` +
    `${attrs.chain === undefined ? '' : `ModelChain="${attrs.chain}" `}${attrs.fail === true ? 'TestFail="1" ' : ''}TestNodes="${attrs.nodes}">${cc}</model>`
  );
}

function load(models: string[], networks: string): Layout {
  return loadLayout(parseXml(`<xrgb><models>${models.join('')}</models></xrgb>`), parseXml(networks), { 'Single Line': fake });
}

// the 1-based start channel of each model, by name
function starts(layout: Layout): Record<string, number> {
  return Object.fromEntries(layout.models.map((m) => [m.name, m.startChannel + 1]));
}

const E131 = (name: string, ip: string, firstUniverse: number, universes: number, extra = '', type = 'E131', channels = 510): string =>
  `<Controller Name="${name}" Type="Ethernet" IP="${ip}" Protocol="${type}" ${extra}>` +
  Array.from({ length: universes }, (_, i) => `<network NetworkType="${type}" ComPort="${ip}" BaudRate="${firstUniverse + i}" MaxChannels="${channels}"/>`).join('') +
  '</Controller>';
const DDP = (name: string, ip: string, channels: number, extra = ''): string =>
  `<Controller Name="${name}" Type="Ethernet" IP="${ip}" Protocol="DDP" ${extra}><network NetworkType="DDP" ComPort="${ip}" MaxChannels="${channels}"/></Controller>`;
const networks = (...controllers: string[]): string => `<Networks>${controllers.join('')}</Networks>`;

test('models on a port are laid end to end in chain order, whatever their start channels say', () => {
  const layout = load(
    [
      model('Third', { controller: 'C', sc: '5', nodes: 2, chain: '>Second', port: 1 }),
      model('First', { controller: 'C', sc: '900', nodes: 10, port: 1 }),
      model('Second', { controller: 'C', sc: '7', nodes: 5, chain: 'First', port: 1 }),
    ],
    networks(E131('C', '192.0.2.60', 1, 2)),
  );
  // First 30 channels, Second 15, then Third
  assert.deepEqual(starts(layout), { First: 1, Second: 31, Third: 46 });
});

test('a port starts after the ports before it, and the next controller starts where its outputs do', () => {
  const layout = load(
    [
      model('B1', { controller: 'C', sc: '1', nodes: 4, port: 2 }),
      model('A1', { controller: 'C', sc: '1', nodes: 3, port: 1 }),
      model('D1', { controller: 'D', sc: '1', nodes: 1, port: 1 }),
    ],
    networks(E131('C', '192.0.2.60', 1, 1), E131('D', '192.0.2.61', 2, 1)),
  );
  // ws2811:01:200 then ws2811:02:200 on C (channels 1-510); D starts at 511
  assert.deepEqual(starts(layout), { A1: 1, B1: 10, D1: 511 });
});

test('a model chained to one that is not on its port goes to the start of the port', () => {
  const layout = load(
    [
      model('Lost', { controller: 'C', sc: '99', nodes: 2, chain: '>Nowhere', port: 1 }),
      model('Other', { controller: 'C', sc: '98', nodes: 2, port: 2 }),
      model('Chained', { controller: 'C', sc: '97', nodes: 2, chain: '>Other', port: 1 }),
    ],
    networks(E131('C', '192.0.2.60', 1, 1)),
  );
  // Lost and Chained are on port 1: Lost is the beginning, Chained's chain is on port 2
  assert.deepEqual(starts(layout), { Lost: 1, Chained: 1, Other: 7 });
});

test('a model with a port but no protocol, or a protocol but no port, is left alone', () => {
  const layout = load(
    [
      model('Port Only', { controller: 'C', sc: '300', nodes: 1, port: 3, protocol: '' }),
      model('Protocol Only', { controller: 'C', sc: '400', nodes: 1, port: 0 }),
      model('On Port', { controller: 'C', sc: '500', nodes: 1, port: 1 }),
    ],
    networks(E131('C', '192.0.2.60', 1, 1)),
  );
  assert.deepEqual(starts(layout), { 'On Port': 1, 'Port Only': 300, 'Protocol Only': 400 });
});

test('a protocol in capitals shares its port with the same one in lower case', () => {
  const layout = load(
    [model('Upper', { controller: 'C', sc: '1', nodes: 2, port: 1, protocol: 'WS2812B' }), model('Lower', { controller: 'C', sc: '1', nodes: 2, chain: '>Upper', port: 1, protocol: 'ws2812b' })],
    networks(E131('C', '192.0.2.60', 1, 1)),
  );
  assert.deepEqual(starts(layout), { Upper: 1, Lower: 7 });
});

test('two models at the start of a port both take its first channel', () => {
  const layout = load(
    [model('E1', { controller: 'C', sc: '1', nodes: 3, port: 1 }), model('E2', { controller: 'C', sc: '50', nodes: 3, port: 1 })],
    networks(E131('C', '192.0.2.60', 1, 1)),
  );
  assert.deepEqual(starts(layout), { E1: 1, E2: 1 });
});

test('DMX models start at their own channel, after nothing else on the port', () => {
  const layout = load(
    [
      model('Late', { controller: 'C', sc: '1', nodes: 2, port: 1, protocol: 'DMX', extra: 'channel="20"' }),
      model('Early', { controller: 'C', sc: '1', nodes: 2, port: 1, protocol: 'DMX', extra: 'channel="1"' }),
      model('Under', { controller: 'C', sc: '1', nodes: 1, chain: '>Early', port: 1, protocol: 'DMX', extra: 'channel="0"' }),
    ],
    networks(E131('C', '192.0.2.60', 1, 1)),
  );
  // a channel under 1 is 1, so Under shares Early's start
  assert.deepEqual(starts(layout), { Early: 1, Under: 1, Late: 20 });
});

test('a controller with DMXAfterPixels puts its DMX port after its pixel ports', () => {
  const dmx = model('Dmx', { controller: 'H', sc: '1', nodes: 2, port: 1, protocol: 'DMX' });
  const pixel = model('Pixel', { controller: 'H', sc: '1', nodes: 5, port: 4 });
  const hinks = networks(E131('H', '192.0.2.62', 1, 1, 'Vendor="HinksPix" Model="EasyLights Pix16" Variant=""'));
  const plain = networks(E131('H', '192.0.2.62', 1, 1));
  assert.deepEqual(starts(load([dmx, pixel], hinks)), { Pixel: 1, Dmx: 16 });
  assert.deepEqual(starts(load([dmx, pixel], plain)), { Dmx: 1, Pixel: 7 });
});

test('a controller that needs a whole universe for serial pads the DMX port to one', () => {
  const layout = load(
    [model('Dmx', { controller: 'H', sc: '1', nodes: 2, port: 1, protocol: 'DMX', extra: 'channel="5"' }), model('Pixel', { controller: 'H', sc: '1', nodes: 5, port: 1 })],
    networks(E131('H', '192.0.2.62', 1, 2, 'Vendor="HolidayCoro" Model="AlphaPix 4" Variant=""')),
  );
  // Dmx: the first model starts at channel 5 and its universe is padded, so Pixel starts in the next
  assert.deepEqual(starts(layout), { Dmx: 5, Pixel: 511 });
});

test('a second model on an LED panel port is moved to No Controller', () => {
  const layout = load(
    [
      model('Panel', { controller: 'C', sc: '1', nodes: 4, port: 1, protocol: 'LED Panel Matrix' }),
      model('Second', { controller: 'C', sc: '1', nodes: 2, chain: '>Panel', port: 1, protocol: 'LED Panel Matrix' }),
    ],
    networks(E131('C', '192.0.2.60', 1, 1)),
  );
  // Panel is on the controller; Second follows the last channel in use (the controller's 510)
  assert.deepEqual(starts(layout), { Panel: 1, Second: 511 });
});

test('an AutoSize controller grows to hold its models and the controller after it moves', () => {
  const models = [
    model('Big', { controller: 'A', sc: '1', nodes: 300, port: 1 }), // 900 channels
    model('After', { controller: 'B', sc: '1', nodes: 1, port: 1 }),
    model('Direct', { controller: 'B', sc: '!B:10', nodes: 1 }),
  ];
  const grown = load(models, networks(E131('A', '192.0.2.60', 1, 1, 'AutoSize="1"'), E131('B', '192.0.2.61', 5, 1)));
  // A needs two universes, so B starts at 1021
  assert.deepEqual(starts(grown), { Big: 1, After: 1021, Direct: 1030 });
  const fixed = load(models, networks(E131('A', '192.0.2.60', 1, 1), E131('B', '192.0.2.61', 5, 1)));
  assert.deepEqual(starts(fixed), { Big: 1, After: 511, Direct: 520 });
});

test('an AutoSize controller with more universes than it needs loses the last ones', () => {
  const layout = load(
    [model('Small', { controller: 'A', sc: '1', nodes: 10, port: 1 }), model('After', { controller: 'B', sc: '1', nodes: 1, port: 1 })],
    networks(E131('A', '192.0.2.60', 1, 3, 'AutoSize="1"'), E131('B', '192.0.2.61', 5, 1)),
  );
  assert.deepEqual(starts(layout), { Small: 1, After: 511 });
});

test('a DDP controller takes its whole size on its one output', () => {
  const layout = load(
    [model('Big', { controller: 'A', sc: '1', nodes: 400, port: 1 }), model('After', { controller: 'B', sc: '1', nodes: 1, port: 1 })],
    networks(E131('A', '192.0.2.60', 1, 1, 'AutoSize="1"', 'DDP', 512), E131('B', '192.0.2.61', 5, 1)),
  );
  assert.deepEqual(starts(layout), { Big: 1, After: 1201 });
});

test('AutoSize does nothing when AutoLayout is off', () => {
  const layout = load(
    [model('Big', { controller: 'A', sc: '1', nodes: 300, port: 1 }), model('After', { controller: 'B', sc: '1', nodes: 1, port: 1 })],
    networks(E131('A', '192.0.2.60', 1, 1, 'AutoSize="1" AutoLayout="0"'), E131('B', '192.0.2.61', 5, 1)),
  );
  assert.deepEqual(starts(layout), { Big: 1, After: 511 });
});

test('models on No Controller are placed after everything else, in name order', () => {
  const layout = load(
    [
      model('Zed', { controller: 'No Controller', sc: '1', nodes: 2 }),
      model('Alpha', { controller: 'No Controller', sc: '4000', nodes: 3 }),
      model('Loose From', { sc: '@Alpha:3', nodes: 1 }),
      model('Fixed', { sc: '700', nodes: 5 }), // channels 700-714
    ],
    networks(E131('C', '192.0.2.60', 1, 1)),
  );
  // the last channel in use is Fixed's 714 (the controller's is 510): Alpha 715-723, Zed 724-729,
  // and Loose From, which starts from Alpha, is not counted in it
  assert.deepEqual(starts(layout), { Alpha: 715, Zed: 724, 'Loose From': 717, Fixed: 700 });
});

test('a model whose start channel is a model on No Controller can only start from it', () => {
  const layout = load(
    [model('Loose', { controller: 'No Controller', sc: '1', nodes: 2 }), model('After', { sc: '>Loose:1', nodes: 1 }), model('Plain', { sc: '20', nodes: 2 })],
    '<Networks/>',
  );
  // xLights does not chain after a model on No Controller: After gets its fallback channel 1.
  // Plain ends at channel 25, so Loose starts at 26.
  assert.deepEqual(starts(layout), { After: 1, Loose: 26, Plain: 20 });
});

test('a controller with a model the viewer cannot build is left as the file has it', () => {
  const layout = load(
    [
      model('A Matrix', { controller: 'C', sc: '!C:1', nodes: 100, port: 1, fail: true }),
      model('B Next', { controller: 'C', sc: '!C:301', nodes: 10, chain: '>A Matrix', port: 1 }),
      model('C Port2', { controller: 'C', sc: '!C:331', nodes: 10, port: 2 }),
      model('D Other', { controller: 'D', sc: '!D:1', nodes: 10, port: 1 }),
    ],
    networks(DDP('C', '192.0.2.60', 360, 'AutoSize="1"'), DDP('D', '192.0.2.61', 30, 'AutoSize="1"')),
  );
  // xLights counts A Matrix's 300 channels: B Next 301, C Port2 331, and C stays 360 channels
  assert.deepEqual(starts(layout), { 'B Next': 301, 'C Port2': 331, 'D Other': 361 });
  assert.ok(
    layout.notes.some((n) => n.includes('"C"') && n.includes('A Matrix')),
    `notes: ${layout.notes.join(' | ')}`,
  );
  assert.ok(!layout.notes.some((n) => n.includes('"D"')));
});

test('a model of an unknown type does not stop the pass: xLights does not load it either', () => {
  const layout = load(
    [
      model('Bogus', { controller: 'C', sc: '!C:1', nodes: 5, port: 1, displayAs: 'Not A Type' }),
      model('Real', { controller: 'C', sc: '!C:99', nodes: 10, port: 1 }),
      model('After', { controller: 'D', sc: '!D:1', nodes: 1, port: 1 }),
    ],
    networks(DDP('C', '192.0.2.60', 360, 'AutoSize="1"'), DDP('D', '192.0.2.61', 30)),
  );
  assert.deepEqual(starts(layout), { Real: 1, After: 31 });
  // nothing is left as the file has it; only the moves are noted
  assert.deepEqual(layout.notes, [
    'Laid out as xLights lays out controller ports (ReworkStartChannel): 2 models moved from the start channels the file gives: After 361 -> 31, Real 99 -> 1.',
  ]);
});

test('a controller with a LOR Enhanced model is left as the file has it', () => {
  const layout = load(
    [
      model('A Lor', { controller: 'C', sc: '!C:1', nodes: 100, port: 1, protocol: 'LOR Enhanced', extra: 'channel="1"' }),
      model('B Pix', { controller: 'C', sc: '!C:661', nodes: 10, port: 1 }),
    ],
    networks(DDP('C', '192.0.2.60', 2000)),
  );
  // xLights spans A Lor's two strings over two unit IDs, 660 channels; the viewer does not know its strings
  assert.deepEqual(starts(layout), { 'A Lor': 1, 'B Pix': 661 });
  assert.ok(layout.notes.some((n) => n.includes('"C"') && n.includes('LOR Enhanced')), `notes: ${layout.notes.join(' | ')}`);
});

test('a model the viewer cannot build leaves the models on No Controller where the file has them', () => {
  const layout = load(
    [
      model('Unbuilt', { sc: '1', nodes: 600, fail: true }),
      model('Loose', { controller: 'No Controller', sc: '50', nodes: 2 }),
      model('Fixed', { sc: '20', nodes: 2 }),
    ],
    networks(DDP('C', '192.0.2.60', 30)),
  );
  assert.deepEqual(starts(layout), { Loose: 50, Fixed: 20 });
  assert.ok(layout.notes.some((n) => n.includes('No Controller') && n.includes('Unbuilt')), `notes: ${layout.notes.join(' | ')}`);
});

test('a networks file in the legacy form leaves the models on No Controller where the file has them', () => {
  // xLights turns the two bare universes into a controller of 1020 channels
  // (OutputManager::LoadImpl); the viewer does not, so it knows no controller
  const layout = load(
    [
      model('A', { sc: '1', nodes: 10 }),
      model('L1', { controller: 'No Controller', sc: '1021', nodes: 10 }),
      model('L2', { controller: 'No Controller', sc: '1051', nodes: 4 }),
    ],
    '<Networks><network NetworkType="E131" ComPort="192.0.2.70" BaudRate="1" MaxChannels="510"/><network NetworkType="E131" ComPort="192.0.2.70" BaudRate="2" MaxChannels="510"/></Networks>',
  );
  assert.deepEqual(starts(layout), { A: 1, L1: 1021, L2: 1051 });
  assert.deepEqual(layout.notes, [
    'The models on No Controller keep the start channels the file gives them, where xLights places them after every other channel in use: xlights_networks.xml is in the legacy form, which the viewer does not convert, so the controllers and their channels are not known.',
  ]);
});

test('a model moved off an LED panel port keeps its file channel when No Controller is not placed', () => {
  const layout = load(
    [
      model('Panel', { controller: 'C', sc: '1', nodes: 4, port: 1, protocol: 'LED Panel Matrix' }),
      model('Second', { controller: 'C', sc: '40', nodes: 2, chain: '>Panel', port: 1, protocol: 'LED Panel Matrix' }),
      model('Unbuilt', { sc: '900', nodes: 1, fail: true }),
    ],
    networks(E131('C', '192.0.2.60', 1, 1)),
  );
  assert.deepEqual(starts(layout), { Panel: 1, Second: 40 });
  assert.deepEqual(layout.models.find((m) => m.name === 'Second')?.built.warnings, []);
});

test('a controller saved under an old model name gets the capabilities xLights finds for it', () => {
  // HinksPix "PRO" is an old name of the PRO V1/V2 (DMXAfterPixels)
  const layout = load(
    [
      model('Pix', { controller: 'H', sc: '1', nodes: 50, port: 1 }),
      model('Dmx', { controller: 'H', sc: '1', nodes: 4, port: 1, protocol: 'DMX', extra: 'channel="1"' }),
    ],
    networks(E131('H', '192.0.2.62', 1, 1, 'Vendor="HinksPix" Model="PRO" Variant=""')),
  );
  assert.deepEqual(starts(layout), { Pix: 1, Dmx: 151 });
});

test('a controller saved under an old vendor name gets the capabilities xLights finds for it', () => {
  // "Holiday Coro" is not a vendor; the AlphaPix 16 is HolidayCoro's (NeedsFullUniverseForSerial)
  const layout = load(
    [
      model('Dmx', { controller: 'H', sc: '1', nodes: 2, port: 1, protocol: 'DMX', extra: 'channel="5"' }),
      model('Pix', { controller: 'H', sc: '1', nodes: 9, port: 1 }),
    ],
    networks(E131('H', '192.0.2.62', 1, 2, 'Vendor="Holiday Coro" Model="AlphaPix 16" Variant=""')),
  );
  assert.deepEqual(starts(layout), { Dmx: 5, Pix: 511 });
});

test('a controller with no Name is named as xLights names it, and takes no model by accident', () => {
  // OutputManager::UniqueName("Controller_"): "Controller_", then "Controller_1", ...
  const layout = load(
    [
      model('Loose', { sc: '700', nodes: 2, port: 1 }),
      model('On Second', { controller: 'Controller_1', sc: '1', nodes: 2, port: 1 }),
    ],
    '<Networks>' +
      '<Controller Type="Ethernet" IP="192.0.2.80" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.80" MaxChannels="30"/></Controller>' +
      '<Controller Type="Ethernet" IP="192.0.2.81" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.81" MaxChannels="30"/></Controller>' +
      '<Controller Name="Controller_2" Type="Ethernet" IP="192.0.2.82" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.82" MaxChannels="30"/></Controller>' +
      '<Controller Type="Ethernet" IP="192.0.2.83" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.83" MaxChannels="30"/></Controller>' +
      '</Networks>',
  );
  assert.deepEqual(layout.controllerNames, ['Controller_', 'Controller_1', 'Controller_2', 'Controller_3']);
  // Loose names no controller, so the pass leaves it alone (an unnamed
  // controller named '' would have taken it to channel 1)
  assert.deepEqual(starts(layout), { Loose: 700, 'On Second': 31 });
});

test('a model the pass moves is noted, with where the file had it', () => {
  const layout = load(
    [
      model('Arch', { controller: 'C', sc: '!C:1', nodes: 150, port: 1 }),
      model('Flood', { controller: 'C', sc: '!C:1', nodes: 2, port: 2 }),
      model('Kept', { controller: 'C', sc: '!C:457', nodes: 1, port: 3 }),
    ],
    networks(E131('C', '192.0.2.60', 1, 1)),
  );
  assert.deepEqual(starts(layout), { Arch: 1, Flood: 451, Kept: 457 });
  assert.deepEqual(layout.notes, [
    'Laid out as xLights lays out controller ports (ReworkStartChannel): 1 model moved from the start channels the file gives: Flood 1 -> 451.',
  ]);
});

test('many moved models: the count, the first five by name, and how many more', () => {
  const layout = load(
    Array.from({ length: 7 }, (_, i) => model(`M${i + 1}`, { controller: 'C', sc: '!C:1', nodes: 1, port: i + 1 })),
    networks(DDP('C', '192.0.2.60', 33)),
  );
  assert.deepEqual(layout.notes, [
    'Laid out as xLights lays out controller ports (ReworkStartChannel): 6 models moved from the start channels the file gives: M2 1 -> 4, M3 1 -> 7, M4 1 -> 10, M5 1 -> 13, M6 1 -> 16, and 1 more.',
  ]);
});

test('a controller xLights\' controller list does not have is laid out, and noted', () => {
  const layout = load(
    [
      model('A', { controller: 'X', sc: '!X:1', nodes: 3, port: 1 }),
      model('B', { controller: 'X', sc: '!X:9', nodes: 1, port: 2 }),
    ],
    networks(
      E131('X', '192.0.2.60', 1, 1, 'Vendor="Made Up Vendor" Model="Nothing" Variant="Big"'),
      // listed, with none of the capabilities the pass reads: nothing to note
      DDP('F', '192.0.2.61', 30, 'Vendor="Falcon" Model="F16V5" Variant=""'),
      // no vendor or model: nothing to look up
      DDP('N', '192.0.2.62', 30, 'Vendor="" Model=""'),
    ),
  );
  assert.deepEqual(starts(layout), { A: 1, B: 10 });
  assert.deepEqual(layout.notes, [
    'Controller "X" is laid out as one with no special capabilities: the controller list of the xLights the viewer follows has no Vendor "Made Up Vendor", Model "Nothing", Variant "Big".',
    'Laid out as xLights lays out controller ports (ReworkStartChannel): 1 model moved from the start channels the file gives: B 9 -> 10.',
  ]);
});

// A layered Arch and a Star as xLights saves them with nodes no layer
// reaches: those nodes stay on the show's first channel, so the model counts
// every channel before it too (test/xlights-oracle.test.ts,
// rework-short-layers, has xLights' own numbers for such models).
for (const [what, prop, next, size] of [
  [
    'a layered Arch whose LayerSizes add up to less than NodesPerArch',
    '<model name="M Prop" DisplayAs="Arches" LayoutGroup="Default" StringType="RGB Nodes" Controller="Roof" StartChannel="!Roof:31" NumArches="1" NodesPerArch="50" LayerSizes="25,20" X2="50" Height="1">',
    196,
    225,
  ],
  [
    'a single-node Star of two strings and one layer',
    '<model name="M Prop" DisplayAs="Star" LayoutGroup="Default" StringType="3 Channel RGB" Controller="Roof" StartChannel="!Roof:31" NumStrings="2" NodesPerString="25" StarPoints="5">',
    64,
    93,
  ],
] as const) {
  test(`${what} moves nothing after it, and the next controller is sent its own channels`, () => {
    const line = (name: string, controller: string, sc: string, port: number): string =>
      `<model name="${name}" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" Controller="${controller}" StartChannel="${sc}" NumStrings="1" NodesPerString="10" X2="30">` +
      `<ControllerConnection Port="${port}" Protocol="ws2811"/></model>`;
    const rgb =
      '<xrgb><settings><LayoutMode3D value="1"/></settings><models>' +
      `${line('A Line', 'Roof', '!Roof:1', 1)}${prop}<ControllerConnection Port="2" Protocol="ws2811"/></model>` +
      `${line('Z Line', 'Roof', `!Roof:${next}`, 3)}${line('Fence', 'Shed', '!Shed:1', 1)}</models></xrgb>`;
    const net = networks(DDP('Roof', '192.0.2.60', size, 'AutoSize="1"'), DDP('Shed', '192.0.2.61', 30, 'AutoSize="1"'));
    const layout = loadShowLayout(rgb, net);
    assert.deepEqual(starts(layout), { 'A Line': 1, 'M Prop': 31, 'Z Line': next, Fence: size + 1 });
    assert.deepEqual(layout.notes, []);
    assert.deepEqual(
      planOutputs(showControllers(rgb, net)).targets.map((t) => [t.controller, t.start1, t.channels]),
      [
        ['Roof', 1, size],
        ['Shed', size + 1, 30],
      ],
    );
  });
}

test('the vendor, model and variant xLights resolves an old name to', () => {
  assert.deepEqual(resolveControllerVendor('Holiday Coro', 'AlphaPix 16', ''), ['HolidayCoro', 'AlphaPix 16', '']);
  assert.deepEqual(resolveControllerVendor('HinksPix', 'PRO', ''), ['HinksPix', 'PRO V1/V2', '']);
  assert.deepEqual(resolveControllerVendor('Made Up Vendor', 'Nothing', ''), ['Made Up Vendor', 'Nothing', '']);
});
