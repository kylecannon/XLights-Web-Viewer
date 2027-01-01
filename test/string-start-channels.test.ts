// Strings with start channels of their own (Advanced="1", String1, String2,
// ...). test/xlights-oracle.test.ts checks every node against xLights' own
// output on layouts/own-starts*.xml, rework-own-starts.xml and
// string-starts.xml; these cases pin each rule on a layout small enough to
// read, with the channels worked out by hand, and what the viewer says of the
// models it cannot place.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { strtol } from '../src/core/attributes.ts';
import { BUILDERS } from '../src/core/geometry/index.ts';
import type { BuildContext } from '../src/core/geometry/types.ts';
import { nodeChannel } from '../src/core/geometry/types.ts';
import type { Layout } from '../src/core/layout.ts';
import { buildShow, formatChannels, loadShowLayout } from '../src/core/show.ts';
import { parseXml } from '../src/core/xml.ts';

const NETWORKS =
  '<Networks>' +
  '<Controller Name="Eave Box" Type="Ethernet" IP="192.0.2.41" Protocol="E131">' +
  '<network NetworkType="E131" ComPort="192.0.2.41" BaudRate="1" MaxChannels="510"/><network NetworkType="E131" ComPort="192.0.2.41" BaudRate="2" MaxChannels="510"/></Controller>' +
  '<Controller Name="Shed Box" Type="Ethernet" IP="192.0.2.42" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.42" MaxChannels="300"/></Controller>' +
  '</Networks>';

// A Single Line of RGB nodes. strings: the String<n> values; undefined for one
// that is not there. None at all, and the model has no Advanced="1".
function lines(name: string, sc: string, numStrings: number, nodes: number, strings?: (string | undefined)[], more = '', inside = ''): string {
  const own = strings === undefined ? '' : `Advanced="1" ${strings.map((s, i) => (s === undefined ? '' : `String${i + 1}="${s}"`)).join(' ')}`;
  return `<model name="${name}" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="${sc}" ${own} NumStrings="${numStrings}" NodesPerString="${nodes}" X2="10" ${more}>${inside}</model>`;
}

function load(models: string[], networks: string | undefined = NETWORKS): Layout {
  return loadShowLayout(`<xrgb><models>${models.join('')}</models></xrgb>`, networks);
}

// the 1-based channel of every node of a model
function channels(layout: Layout, name: string): number[] {
  const m = layout.models.find((x) => x.name === name);
  assert.ok(m, `${name} is drawn; skipped: ${JSON.stringify(layout.skipped)}`);
  return m.built.nodes.map((n) => nodeChannel(m.startChannel, n) + 1);
}

function warnings(layout: Layout, name: string): string[] {
  return layout.models.find((m) => m.name === name)?.built.warnings ?? [];
}

const reasons = (layout: Layout): Record<string, string> => Object.fromEntries(layout.skipped.map((s) => [s.name, s.reason]));

test('each string starts at its own start channel, whatever form that takes', () => {
  const layout = load([lines('Porch', '101', 6, 2, ['61', '!Shed Box:5', '#2:11', '#192.0.2.41:1:21', '2:31', '7'])]);
  // Eave Box holds 1 to 1020, universe 2 from 511; xLights reads only the channel of output:channel
  assert.deepEqual(channels(layout, 'Porch'), [61, 64, 1025, 1028, 521, 524, 21, 24, 31, 34, 7, 10]);
  assert.deepEqual(warnings(layout, 'Porch'), []);
});

// xLights reads one String<n> for each of PolyStrings, a number it does not check.
test('strings past the String<n> values xLights reads count from StartChannel', () => {
  const layout = load([
    '<model name="Eave" DisplayAs="Poly Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="101" Advanced="1" String1="7" PolyStrings="0" NodesPerString="3" NumPoints="2" PointData="0,0,0,10,0,0"/>',
  ]);
  assert.deepEqual(channels(layout, 'Eave'), [101, 104, 107]);
});

test('a string with no start channel, or one that is no channel, starts at channel 1 with a warning, as in xLights', () => {
  const layout = load([lines('Porch', '101', 5, 1, ['41', undefined, '', 'fuse', '0'])]);
  assert.deepEqual(channels(layout, 'Porch'), [41, 1, 1, 1, 1]);
  assert.deepEqual(warnings(layout, 'Porch'), [
    `the start channels of 4 of its strings could not be computed; using xLights' fallback channels: String2="" (channel 1), String3="" (channel 1), String4="fuse" (channel 1), String5="0" (channel 1)`,
  ]);
});

test('models chained to one with its strings apart: > follows its last channel, @ starts at its first', () => {
  const layout = load([
    lines('Porch', '1', 3, 4, ['301', '121', '211'], '', '<subModel name="Last" layout="horizontal" type="ranges" line0="12-9"/>'),
    lines('After', '>Porch:1', 1, 1),
    lines('From', '@Porch:4', 1, 1),
    lines('After Last', '>Porch/Last:1', 1, 1),
    lines('From Last', '@Porch/Last:2', 1, 1),
  ]);
  // string 1 is 301 to 312, string 2 121 to 132, string 3 211 to 222
  assert.deepEqual(channels(layout, 'After'), [313]);
  assert.deepEqual(channels(layout, 'From'), [124]);
  assert.deepEqual(channels(layout, 'After Last'), [223]);
  assert.deepEqual(channels(layout, 'From Last'), [212]);
});

test('a string follows the model it names, and moves with it', () => {
  const at = (start: string): Layout =>
    load([lines('Alder', start, 1, 5), lines('Porch', '1', 2, 2, ['>Alder:1', '@Alder:3']), lines('Yard', '>Porch:1', 1, 1)]);
  assert.deepEqual(channels(at('51'), 'Porch'), [66, 69, 53, 56]);
  assert.deepEqual(channels(at('51'), 'Yard'), [72]);
  assert.deepEqual(channels(at('81'), 'Porch'), [96, 99, 83, 86]);
  assert.deepEqual(channels(at('81'), 'Yard'), [102]);
});

test('a string that names a model xLights has not worked out yet takes the number after the colon, with a warning', () => {
  // Porch has a plain StartChannel, so it is worked out in name order, before
  // Yard. Ridge is chained, so it comes after both.
  const layout = load([lines('Porch', '1', 2, 1, ['41', '>Yard:25']), lines('Ridge', '>Porch:1', 2, 1, ['41', '>Yard:25']), lines('Yard', '501', 1, 2)]);
  assert.deepEqual(channels(layout, 'Porch'), [41, 25]);
  assert.deepEqual(warnings(layout, 'Porch'), [
    `the start channels of 1 of its strings could not be computed; using xLights' fallback channels: String2=">Yard:25" (channel 25)`,
  ]);
  // Porch could not be computed, so Ridge's StartChannel cannot be either; its strings can
  assert.deepEqual(channels(layout, 'Ridge'), [41, 531]);
});

test('strings that name each other, or a model that is not there, keep the model drawn on the fallback channel', () => {
  const layout = load([lines('Bench', '1', 2, 1, ['701', '@Chimney:8']), lines('Chimney', '1', 2, 1, ['>Bench:5', '751']), lines('Porch', '1', 1, 1, ['>Nobody:9'])]);
  assert.deepEqual(layout.skipped, []);
  assert.deepEqual(channels(layout, 'Bench'), [701, 8]);
  assert.deepEqual(channels(layout, 'Chimney'), [5, 751]);
  assert.deepEqual(channels(layout, 'Porch'), [9]);
});

test('a Tree counts its strands from the export one, wherever its strings start', () => {
  const tree = (strings: string): string =>
    `<model name="Fir" DisplayAs="Tree 360" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="501" ${strings} NumStrings="2" NodesPerString="6" StrandsPerString="2" exportFirstStrand="3"/>`;
  const tail = lines('Tail', '>Fir:1', 1, 1);
  // strands of 3 nodes; the third is the first of the second string, and the
  // first two go on 36 channels after where they are
  const plain = load([tree(''), tail]);
  assert.deepEqual(channels(plain, 'Fir'), [19, 22, 25, 28, 31, 34, 1, 4, 7, 10, 13, 16]);
  assert.deepEqual(channels(plain, 'Tail'), [37]);
  // a gap of 2 channels between the strings
  const spaced = load([tree('Advanced="1" String1="311" String2="331"'), tail]);
  assert.deepEqual(channels(spaced, 'Fir'), [17, 20, 23, 26, 29, 32, 1, 4, 7, 10, 13, 16]);
  assert.deepEqual(channels(spaced, 'Tail'), [35]);
  // the second string first, so nothing is before the export strand
  const swapped = load([tree('Advanced="1" String1="331" String2="311"'), tail]);
  assert.deepEqual(channels(swapped, 'Fir'), [21, 24, 27, 30, 33, 36, 1, 4, 7, 10, 13, 16]);
  assert.deepEqual(channels(swapped, 'Tail'), [39]);
});

test('a StartChannel that names no model costs a model nothing when every string has its own', () => {
  const layout = load([lines('Porch', '>Nobody:9', 2, 1, ['41', '61']), lines('Ridge', '>Nobody:9', 2, 1)]);
  assert.deepEqual(channels(layout, 'Porch'), [41, 61]);
  assert.deepEqual(warnings(layout, 'Porch'), [`start channel ">Nobody:9" could not be computed; using xLights' fallback channel 9`]);
  assert.deepEqual(reasons(layout), { Ridge: 'start channel ">Nobody:9" depends on model "Nobody", which does not exist' });
});

// A MultiPoint the viewer does not build.
const OAK = '<model name="Oak" DisplayAs="MultiPoint" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="1" MultiStrings="0" NumPoints="2" PointData="0,0,0,10,0,0"/>';

test('a string that starts from a model the viewer cannot place takes its model, and what hangs on it, off the preview', () => {
  const half = lines('Rail', '5', 1, 4, undefined, '', '<subModel name="Half" type="subbuffer" subBuffer="0x0x50x100"/>');
  const layout = load([OAK, half, lines('Porch', '1', 2, 1, ['41', '>Oak:1']), lines('Ridge', '@Porch:1', 1, 1), lines('Yard', '1', 2, 1, ['>Rail/Half:1', '9'])]);
  assert.deepEqual(layout.models.map((m) => m.name), ['Rail']);
  const oak = 'unsupported: MultiStrings="0" (no strings) is not supported';
  const porch = `String2=">Oak:1" depends on skipped model "Oak" (${oak})`;
  assert.deepEqual(reasons(layout), {
    Oak: oak,
    Porch: porch,
    Ridge: `start channel "@Porch:1" depends on skipped model "Porch" (${porch})`,
    Yard: 'String1=">Rail/Half:1" depends on "Rail/Half", a subbuffer submodel, which is not supported',
  });
});

test('a legacy networks file: a string that names an output takes its model off the preview, one that names a model does not', () => {
  const layout = load(
    [lines('Alder', '51', 1, 5), lines('Porch', '1', 2, 1, ['41', '2:1']), lines('Yard', '1', 2, 1, ['41', '>Alder:1'])],
    '<Networks><network NetworkType="E131" ComPort="192.0.2.9" BaudRate="1" MaxChannels="512"/></Networks>',
  );
  assert.deepEqual(reasons(layout), {
    Porch: `unsupported: a string's start channel "2:1" needs the legacy networks conversion (OutputManager::ConvertModelStartChannels), which is not ported`,
  });
  assert.deepEqual(channels(layout, 'Yard'), [41, 66]);
});

test('on a controller port the strings run end to end, and the next model starts past the gaps they had', () => {
  const port = (n: number, chain = '') => ['Controller="Eave Box" ' + chain, `<ControllerConnection Port="${n}" Protocol="ws2811"/>`] as const;
  const layout = load([
    lines('Porch', '1', 2, 2, ['100', '40'], ...port(1)),
    lines('Ridge', '1', 1, 1, undefined, ...port(1, 'ModelChain=">Porch"')),
    lines('Yard', '1', 2, 1, ['7013', '6017'], 'Controller="No Controller"'),
  ]);
  assert.deepEqual(channels(layout, 'Porch'), [1, 4, 7, 10]);
  assert.deepEqual(channels(layout, 'Ridge'), [67]); // 40 to 105 is 66 channels
  assert.deepEqual(channels(layout, 'Yard'), [1321, 1324]); // after Shed Box's last, 1320
  assert.deepEqual(layout.notes, [
    'Laid out as xLights lays out controller ports (ReworkStartChannel): 3 models moved from the start channels the file gives: Porch 40 -> 1 (strings end to end), Ridge 1 -> 67, Yard 6017 -> 1321 (strings end to end).',
  ]);
});

test('the note says a model runs end to end only when the port pass dropped its strings\' own start channels', () => {
  const port = ['Controller="Eave Box"', '<ControllerConnection Port="1" Protocol="ws2811"/>'] as const;
  const moved = (models: string[]): string => load(models).notes[0].replace(/^.* gives: /, '');
  // Porch starts where it did, and only its second string moves
  assert.equal(moved([lines('Porch', '1', 2, 2, ['1', '100'], ...port)]), 'Porch 1 -> 1 (strings end to end).');
  // Ridge is on no controller and follows Porch with strings of its own still
  const layout = [lines('Porch', '300', 1, 2, undefined, ...port), lines('Ridge', '1', 2, 1, ['>Porch:1', '700'])];
  assert.equal(moved(layout), 'Porch 300 -> 1, Ridge 306 -> 7.');
  assert.deepEqual(channels(load(layout), 'Ridge'), [7, 700]);
});

test('a port keeps what the file gives it when a model on it has a string the viewer cannot place', () => {
  const port = ['Controller="Eave Box"', '<ControllerConnection Port="1" Protocol="ws2811"/>'] as const;
  const layout = load([OAK, lines('Porch', '1', 2, 1, ['41', '>Oak:1'], ...port), lines('Ridge', '90', 1, 1, undefined, ...port)]);
  assert.deepEqual(channels(layout, 'Ridge'), [90]);
  assert.match(layout.notes.join('\n'), /Controller "Eave Box" keeps the start channels.*"Porch" has strings that could not be placed/);
});

test('a string that names a model xLights does not load either falls back as in xLights', () => {
  const layout = load(['<model name="Ghost" DisplayAs="" StartChannel="1"/>', lines('Porch', '1', 2, 1, ['41', '>Ghost:9'])]);
  assert.deepEqual(channels(layout, 'Porch'), [41, 9]);
});

test('strings past the String<n> values need StartChannel, so one that names no model skips the model', () => {
  const layout = load(['<model name="Porch" DisplayAs="Arches" LayoutGroup="Default" StringType="RGB Nodes" StartChannel=">Nobody:9" Advanced="1" String1="41" NumStrings="1" NumArches="3" NodesPerArch="2" X2="10" Height="1"/>']);
  assert.deepEqual(reasons(layout), { Porch: 'start channel ">Nobody:9" depends on model "Nobody", which does not exist' });
});

// port of src-core/controllers/ControllerUploadData.cpp:77: a model is on the
// controller its StartChannel is on, wherever its strings start.
test('the controller whose brightness a model takes is the one its StartChannel is on', () => {
  const layout = load([lines('Porch', '!Shed Box:1', 2, 1, ['41', '61'])]);
  assert.equal(layout.models[0].output.controller, 'Shed Box');
});

// xLights loads its models on several threads, so what it has here varies.
// The viewer takes each after the ones it names, so a run through submodels
// against the names is right however long it is.
for (const by of ['StartChannel', 'a string']) {
  test(`models that name a submodel of the next one down, by ${by}, all follow the last`, () => {
    const names = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Gum', 'Hazel'];
    const sub = '<subModel name="End" layout="horizontal" type="ranges" line0="2"/>';
    const layout = load(
      names.map((n, i) => {
        const start = i === names.length - 1 ? '500' : `>${names[i + 1]}/End:1`;
        return by === 'a string' ? lines(n, '1', 1, 2, [start], '', sub) : lines(n, start, 1, 2, undefined, '', sub);
      }),
    );
    assert.deepEqual(names.map((n) => channels(layout, n)[0]).reverse(), [500, 506, 512, 518, 524, 530, 536, 542]);
  });
}

// Two layouts xLights' own code was run on, for the channels here. A chain
// against the names is done one model a round.
const against = (n: number): string[] => Array.from({ length: n }, (_, i) => lines(`Link${i + 10}`, i === n - 1 ? '>Alder:1' : `>Link${i + 11}:1`, 1, 1));

test('a model whose strings are done one a round is worked out in every one of them', () => {
  const strings = Array.from({ length: 24 }, (_, i) => `>Link${i + 10}:101`);
  const layout = load([lines('Alder', '1', 1, 4), lines('Birch', '>Maple:1', 1, 1), lines('Cedar', '>Birch:1', 1, 1), ...against(24), lines('Maple', '>Alder:1', 24, 1, strings)]);
  assert.deepEqual([...channels(layout, 'Birch'), ...channels(layout, 'Cedar')], [188, 191]);
  assert.deepEqual(warnings(layout, 'Cedar'), []);
});

test('a submodel ends where its farthest range does, in whatever order and overlap they come', () => {
  const part = (name: string, line: string): string => `<subModel name="${name}" layout="horizontal" type="ranges" line0="${line}"/>`;
  const yard = lines('Yard', '101', 1, 9, undefined, '', part('Within', '3-4,2-7') + part('Apart', '6-5,2'));
  const layout = load([yard, ...['>Yard/Within:1', '@Yard/Within:1', '>Yard/Apart:1', '@Yard/Apart:1'].map((start, i) => lines(`Zinnia${'abcd'[i]}`, start, 1, 1))]);
  assert.deepEqual(['a', 'b', 'c', 'd'].map((c) => channels(layout, `Zinnia${c}`)[0]), [122, 104, 119, 104]);
});

test('a string follows a submodel whose model moves before it can be computed', () => {
  const end = '<subModel name="End" layout="horizontal" type="ranges" line0="1"/>';
  const layout = load([
    lines('Alder', '1', 1, 4),
    ...against(10),
    lines('Umber', '@Alder:1', 2, 1, ['>Link17:1', '>Link10:1'], '', end),
    lines('Viola', '@Alder:1', 2, 1, ['>Umber/End:1', '>Link10:1'], '', end),
    lines('Willow', '@Alder:1', 2, 1, ['>Viola/End:1', '>Link14:1']),
  ]);
  assert.deepEqual(channels(layout, 'Willow'), [28, 31]);
});

// Files under 1.2 MB, each made to take long: at most 1.7 s on an M1 Max, where
// the first takes 48 s without MAX_WORK and the second took 30 s.
test('models of many strings that all name others open at once', () => {
  const range = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));
  const links = (n: number): string[] => range(n, (i) => lines(`A${i + 1000}`, i === n - 1 ? '1' : `>A${i + 1001}:1`, 1, 1));
  const parts = range(300, (i) => `<subModel name="Part${i}" layout="horizontal" type="ranges" line0="1-999999"/>`).join('');
  const each = range(19, (i) => `>A${i + 1000}:1`);
  const shows: Record<string, string[]> = {
    'strings on a chain done one model a round': [...links(2000), ...range(20, (k) => lines(`Z${k}`, '>A2999:1', 2000, 1, range(2000, (i) => `>A${i + 1000}:1`)))],
    'parts of a large model that keeps moving': [...links(20), lines('P', '>A1019:1', 20, 5000, [...each, 'x'], '', parts), ...range(300, (i) => lines(`Z${i}`, '>A1019:1', 21, 1, [...each, `>P/Part${i}:1`, 'x']))],
    'strings that all name one large model': [lines('A', '1', 1, 100_000), lines('Z', '1', 12_000, 1, range(12_000, () => '>A:1'))],
  };
  const [cut, , whole] = Object.entries(shows).map(([what, models]) => {
    // the processor's time and not the clock's, which other programs take from
    const t0 = process.threadCpuUsage();
    const layout = load(models);
    const { user, system } = process.threadCpuUsage(t0);
    const ms = (user + system) / 1000;
    assert.equal(layout.models.length, models.length, what);
    assert.ok(ms < 10_000, `${what}: ${ms.toFixed(0)} ms of work to load`);
    return layout;
  });
  // the first is past MAX_WORK: the chain is still right, and a note says what may not be
  assert.deepEqual(channels(cut, 'A1000'), [5998]);
  assert.match(cut.notes.join('\n'), /take too long to work out/);
  assert.deepEqual(whole.notes, []);
});

test('a number past 32 bits keeps the low ones, and one past 64 the end of a long, as in xLights', () => {
  const cases = { '2147483647': 2147483647, '2147483648': -2147483648, ' 4294967337x': 41, '-4294967000': 296, '9300000000000000000': -1, '-9300000000000000000': 0, x: 0 };
  assert.deepEqual(Object.fromEntries(Object.keys(cases).map((s) => [s, strtol(s)])), cases);
  const layout = load([lines('Porch', '-4294967000', 2, 1, ['4294967290', '4294967337'])]);
  assert.deepEqual(channels(layout, 'Porch'), [1, 41]);
  assert.deepEqual(channels(load([lines('Porch', '-4294967000', 1, 1)]), 'Porch'), [296]);
});

test('the lights read the channels of their own string, and a model not in the sequence names the channels it is on', () => {
  const layout = load([lines('Porch', '1', 2, 2, ['31', '4'])]);
  const show = buildShow(layout, { storedOffset: (c) => c });
  const out = new Uint8Array(show.nodeCount * 4);
  show.fillColours(Uint8Array.from({ length: 40 }, (_, i) => i + 1), 0, out);
  assert.deepEqual([...out], [31, 32, 33, 255, 34, 35, 36, 255, 4, 5, 6, 255, 7, 8, 9, 255]);
  const [none] = buildShow(layout, { storedOffset: () => -1 }).notStored;
  assert.equal(formatChannels(none), '12 of channels 4–36');
  const [plain] = buildShow(load([lines('Porch', '7', 2, 2)]), { storedOffset: () => -1 }).notStored;
  assert.equal(formatChannels(plain), 'channels 7–18');
});

// A MultiPoint wired right to left counts down from its string's start.
// SequenceData gives a channel under 1 no value, and the node reads all of its
// channels from where it starts.
test('a node that starts under channel 1 is dark, whichever of its channels are above it', () => {
  const layout = load([
    '<model name="Points" DisplayAs="MultiPoint" LayoutGroup="Default" StringType="RGBW Nodes" StartChannel="90" Advanced="1" String1="6" Dir="R" NumPoints="3" PointData="0,0,0,10,0,0,20,10,0"/>',
  ]);
  assert.deepEqual(channels(layout, 'Points'), [6, 2, -2]);
  const show = buildShow(layout, { storedOffset: (c) => (c < 0 ? -1 : c) });
  const out = new Uint8Array(show.nodeCount * 4);
  show.fillColours(new Uint8Array(40).fill(200), 0, out);
  assert.deepEqual([...out.subarray(8)], [0, 0, 0, 255]);
});

// The model types whose strings each start where the layout puts them, two
// strings each. What a builder hands over is where its strings start without
// start channels of their own; it lays the nodes out from what it gets back.
const STRINGS: Record<string, string> = {
  'Single Line': 'NumStrings="2" NodesPerString="3" X2="10"',
  Arches: 'NumArches="2" NodesPerArch="3" X2="10" Height="1"',
  'Candy Canes': 'NumCanes="2" NodesPerCane="3" X2="10" Height="1"',
  Circle: 'NumStrings="2" NodesPerString="3"',
  Wreath: 'NumStrings="2" NodesPerString="3"',
  Star: 'NumStrings="2" NodesPerString="10" StarPoints="5"',
  Spinner: 'NumStrings="2" NodesPerArm="3" ArmsPerString="1"',
  Sphere: 'NumStrings="2" NodesPerString="3"',
  'Horiz Matrix': 'NumStrings="2" NodesPerString="3"',
  'Vert Matrix': 'NumStrings="2" NodesPerString="3"',
  'Tree 360': 'NumStrings="2" NodesPerString="3"',
  'Poly Line': 'PolyStrings="2" NodesPerString="6" NumPoints="2" PointData="0,0,0,10,0,0"',
};
const CTX: BuildContext = { channelsPerNode: 3, nodeChannels: 3, is3d: true, xlightsVersion: '2026.21' };

for (const [displayAs, size] of Object.entries(STRINGS)) {
  test(`${displayAs}: the builder lays each string out from the start it is given`, () => {
    const el = parseXml(`<model DisplayAs="${displayAs}" StringType="RGB Nodes" ${size}/>`);
    const plain = BUILDERS[displayAs](el, CTX);
    let given: number[] = [];
    const moved = BUILDERS[displayAs](el, {
      ...CTX,
      stringStarts: (starts) => {
        given = starts;
        return starts.map((s, i) => s + 1000 * (2 - i));
      },
    });
    assert.equal(given.length, 2);
    assert.deepEqual(
      moved.nodes.map((n) => n.offset),
      plain.nodes.map((n) => n.offset + (n.offset < given[1] ? 2000 : 1000)),
    );
    assert.deepEqual(
      moved.nodes.map((n) => n.coords),
      plain.nodes.map((n) => n.coords),
    );
  });
}
