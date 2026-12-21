// Controller brightness and gamma for the cinematic look
// (src/core/controller-output.ts): where each model's values come from, the
// light a pixel gives, the output table the renderer reads, and the switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mat4Identity } from '../src/core/math.ts';
import { parseXml } from '../src/core/xml.ts';
import type { XmlElement } from '../src/core/xml.ts';
import type { BuildContext, ModelBuilder } from '../src/core/geometry/types.ts';
import { buildMultiPoint } from '../src/core/geometry/multipoint.ts';
import { buildStar } from '../src/core/geometry/star.ts';
import { loadLayout } from '../src/core/layout.ts';
import type { Layout } from '../src/core/layout.ts';
import { buildShow } from '../src/core/show.ts';
import { buildReverseCurve, makeNodeDecoder } from '../src/core/color.ts';
import { controllerLevel, outputSummary, outputTableRow, resolveControllerOutput, srgbByteToLinear } from '../src/core/controller-output.ts';
import type { OutputSource } from '../src/core/controller-output.ts';
import { buildClusters, clusterColours } from '../src/web/render/bulbs.ts';

const fake: ModelBuilder = (el, ctx: BuildContext) => {
  const n = Number(el.attrs.TestNodes ?? '1');
  const nodes = [];
  for (let i = 0; i < n; i++) nodes.push({ offset: i * ctx.channelsPerNode, coords: [[i, 0, 0] as [number, number, number]] });
  return { nodes, channelCount: n * ctx.channelsPerNode, warnings: [], placement: { matrix: mat4Identity(), centre: [0, 0, 0], span: 2 } };
};
const builders: Record<string, ModelBuilder> = { 'Single Line': fake };

// Ctrl-A: channels 1-1020 (two universes of 510), defaults 40% and gamma 2.2.
// Ctrl-B: channels 1021-1530, no defaults set (100% and 1.0).
const NETWORKS = `<Networks>
  <Controller Name="Ctrl-A" Type="Ethernet" IP="10.0.0.1" Protocol="E131" DefaultBrightnessUnderFullControl="40" DefaultGammaUnderFullControl="2.2">
    <network NetworkType="E131" ComPort="10.0.0.1" BaudRate="1" MaxChannels="510"/>
    <network NetworkType="E131" ComPort="10.0.0.1" BaudRate="2" MaxChannels="510"/>
  </Controller>
  <Controller Name="Ctrl-B" Type="Ethernet" IP="10.0.0.2" Protocol="E131">
    <network NetworkType="E131" ComPort="10.0.0.2" BaudRate="3" MaxChannels="510"/>
  </Controller>
</Networks>`;

// Each model has its own pixel port unless inner says otherwise.
let nextPort = 1;
function model(name: string, start: string, inner?: string, attrs = ''): string {
  const cc = inner ?? `<ControllerConnection Port="${nextPort++}" Protocol="ws2811"/>`;
  return `<model name="${name}" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="${start}" TestNodes="2" ${attrs}>${cc}</model>`;
}

// networks null: no xlights_networks.xml at all.
function layoutOf(models: string, networks: string | null = NETWORKS): Layout {
  const rgb: XmlElement = parseXml(`<xrgb><models type="rgb_effects">${models}</models></xrgb>`);
  return loadLayout(rgb, networks === null ? undefined : parseXml(networks), builders);
}

function outputOf(layout: Layout, name: string) {
  const m = layout.models.find((x) => x.name === name);
  assert.ok(m, `${name} is drawn`);
  return m.output;
}

test("a model's own Brightness and gamma win over its controller's defaults", () => {
  const l = layoutOf(model('Prop-1', '1', '<ControllerConnection Port="1" Brightness="30" gamma="2.5"/>'));
  assert.deepEqual(outputOf(l, 'Prop-1'), { brightness: 30, gamma: 2.5, brightnessFrom: 'model', gammaFrom: 'model', controller: 'Ctrl-A' });
});

test('a model that sets neither falls back to the controller its start channel lands on', () => {
  const l = layoutOf(
    model('Last-A', '1019') + // channels 1019-1024 start on Ctrl-A's last universe
      model('First-B', '1021') +
      model('Last-B', '1530'),
  );
  assert.deepEqual(outputOf(l, 'Last-A'), { brightness: 40, gamma: 2.2, brightnessFrom: 'controller', gammaFrom: 'controller', controller: 'Ctrl-A' });
  assert.deepEqual(outputOf(l, 'First-B'), { brightness: 100, gamma: 1, brightnessFrom: 'controller', gammaFrom: 'controller', controller: 'Ctrl-B' });
  assert.equal(outputOf(l, 'Last-B').controller, 'Ctrl-B');
  // channel 1020 is Ctrl-A's last
  assert.equal(outputOf(layoutOf(model('Edge', '1020')), 'Edge').controller, 'Ctrl-A');
});

test('a model on no controller gets 100% and gamma 1.0', () => {
  const past = layoutOf(model('Far', '5000'));
  assert.deepEqual(outputOf(past, 'Far'), { brightness: 100, gamma: 1, brightnessFrom: 'default', gammaFrom: 'default', controller: '' });
  // no networks file at all
  assert.equal(outputOf(layoutOf(model('Alone', '1'), null), 'Alone').brightnessFrom, 'default');
  // a start channel that could not be computed sits on xLights' fallback
  // channel 1, which is not taken to be on Ctrl-A
  const chained = layoutOf(model('NC', '50', '', 'Controller="No Controller"') + model('After', '>NC:1'));
  assert.equal(outputOf(chained, 'After').controller, '');
  assert.equal(outputOf(chained, 'After').brightnessFrom, 'default');
  // its own setting does not count: no controller receives it
  const own = layoutOf(model('NC', '50', '', 'Controller="No Controller"') + model('After', '>NC:1', '<ControllerConnection Port="1" Brightness="25"/>'));
  assert.equal(outputOf(own, 'After').brightness, 100);
  assert.equal(outputOf(own, 'After').brightnessFrom, 'default');
});

test('only a pixel port applies brightness and gamma: DMX, serial, matrix, PWM and no port pass the bytes through', () => {
  const pass = { brightness: 100, gamma: 1, brightnessFrom: 'default', gammaFrom: 'default', controller: 'Ctrl-A' };
  const l = layoutOf(
    model('Flood', '1', '<ControllerConnection Protocol="DMX" Port="1" Brightness="30"/>') +
      model('Serial', '10', '<ControllerConnection Protocol="renard" Port="2"/>') +
      model('Panel', '20', '<ControllerConnection Protocol="LED Panel Matrix" Port="1"/>') +
      model('Dimmer', '30', '<ControllerConnection Protocol="PWM" Port="1"/>') +
      model('NoPort', '40', '<ControllerConnection Protocol="ws2811" gamma="2"/>') +
      model('Bare', '50', '') +
      model('Pixels', '60', '<ControllerConnection Protocol="ws2811" Port="3"/>') +
      // an empty protocol on a port counts as pixel, as in xLights
      model('Unnamed', '70', '<ControllerConnection Port="4"/>'),
  );
  for (const name of ['Flood', 'Serial', 'Panel', 'Dimmer', 'NoPort', 'Bare']) assert.deepEqual(outputOf(l, name), pass, name);
  assert.equal(outputOf(l, 'Pixels').brightness, 40);
  assert.equal(outputOf(l, 'Unnamed').brightnessFrom, 'controller');
  // the reviewer's case: a DMX flood at byte 255 and 128 gives the byte itself
  const flood = outputOf(l, 'Flood');
  assert.equal(controllerLevel(255, flood.brightness, flood.gamma), 1);
  assert.equal(controllerLevel(128, flood.brightness, flood.gamma), 128 / 255);
});

test('the legacy lowercase brightness is read when Brightness is absent', () => {
  const l = layoutOf(
    model('Old', '10', '<ControllerConnection Port="1" brightness="55"/>') + model('Both', '20', '<ControllerConnection Port="2" Brightness="70" brightness="20"/>'),
  );
  assert.equal(outputOf(l, 'Old').brightness, 55);
  assert.equal(outputOf(l, 'Old').brightnessFrom, 'model');
  assert.equal(outputOf(l, 'Old').gammaFrom, 'controller');
  assert.equal(outputOf(l, 'Both').brightness, 70);
});

test('gamma alone set keeps the controller brightness', () => {
  const l = layoutOf(model('Gamma', '30', '<ControllerConnection Port="1" gamma="1.8"/>'));
  assert.deepEqual(outputOf(l, 'Gamma'), { brightness: 40, gamma: 1.8, brightnessFrom: 'controller', gammaFrom: 'model', controller: 'Ctrl-A' });
});

test('the last ControllerConnection child wins, and only present attributes count', () => {
  const l = layoutOf(model('Twice', '40', '<ControllerConnection Brightness="10" gamma="3"/><ControllerConnection Port="2"/>'));
  assert.equal(outputOf(l, 'Twice').brightnessFrom, 'controller');
  assert.equal(outputOf(l, 'Twice').gammaFrom, 'controller');
});

test('out-of-range values are cleaned: brightness 0-100, a gamma that is not positive is 1.0', () => {
  const r = resolveControllerOutput({ brightness: 150, gamma: 0 }, undefined);
  assert.equal(r.brightness, 100);
  assert.equal(r.gamma, 1);
  assert.equal(resolveControllerOutput({ brightness: -5, gamma: Number.NaN }, undefined).brightness, 0);
  assert.equal(resolveControllerOutput({}, { name: 'C', brightness: 30, gamma: -2 }).gamma, 1);
  // an unparsable gamma reads as 0 (pugixml) and so becomes 1.0
  assert.equal(outputOf(layoutOf(model('Bad', '1', '<ControllerConnection Port="1" gamma="x"/>')), 'Bad').gamma, 1);
});

test('the light at 30% and gamma 2.2: 0.3 * (byte/255)^2.2', () => {
  const cases: [number, number][] = [
    [0, 0],
    [1, 0.0000015231155701985278],
    [64, 0.014332726066851192],
    [128, 0.06585591542246036],
    [200, 0.1757918951848984],
    [255, 0.3],
  ];
  for (const [b, want] of cases) assert.ok(Math.abs(controllerLevel(b, 30, 2.2) - want) < 1e-12, `byte ${b}`);
  // 100% and 1.0 is the byte itself, linear
  assert.equal(controllerLevel(128, 100, 1), 128 / 255);
  assert.equal(controllerLevel(255, 100, 1), 1);
  // byte 0 is dark whatever the gamma
  assert.equal(controllerLevel(0, 100, 0.0001), 0);
});

test('an output table row holds the light per byte and channel', () => {
  const t = new Float32Array(2 * 1024);
  outputTableRow(t, 1, { brightness: 30, gamma: 2.2 }, null);
  for (const v of [0, 64, 128, 255]) {
    for (let k = 0; k < 3; k++) assert.equal(t[1024 + v * 4 + k], Math.fround(controllerLevel(v, 30, 2.2)));
    assert.equal(t[1024 + v * 4 + 3], 0);
  }
  for (let i = 0; i < 1024; i++) assert.equal(t[i], 0, 'row 0 untouched');
});

test('with a dimming curve the table goes back to the byte the controller receives', () => {
  // brightness -50: the .fseq holds about half the effect value; the preview shows it reversed
  const curve = buildReverseCurve(parseXml('<dimmingCurve><all brightness="-50" gamma="1.0"/></dimmingCurve>'), undefined);
  assert.ok(curve);
  // forward[reverse[v]] is v for every byte the curve writes
  for (let x = 0; x < 256; x++) {
    const v = curve.forward.r[x];
    assert.equal(curve.forward.r[curve.r[v]], v, `byte ${v}`);
  }
  const t = new Float32Array(1024);
  outputTableRow(t, 0, { brightness: 100, gamma: 1 }, curve);
  // a full-on effect is stored as 127 and shown as 255; the pixel gives 127/255
  const stored = curve.forward.r[255];
  assert.equal(stored, 127);
  assert.equal(t[255 * 4], Math.fround(127 / 255));
  // a composite curve on red leaves green and blue alone
  const red = buildReverseCurve(parseXml('<dimmingCurve><red brightness="-50" gamma="1.0"/></dimmingCurve>'), undefined);
  assert.ok(red);
  outputTableRow(t, 0, { brightness: 100, gamma: 1 }, red);
  assert.equal(t[255 * 4], Math.fround(127 / 255));
  assert.equal(t[255 * 4 + 1], 1);
  assert.equal(t[255 * 4 + 2], 1);
});

test('buildShow gives every light its row, shared by models with the same settings', () => {
  const l = layoutOf(
    model('Prop-1', '1', '<ControllerConnection Port="1" Brightness="30" gamma="2.2"/>') +
      model('Prop-2', '7', '<ControllerConnection Port="2" Brightness="30" gamma="2.2"/>') +
      model('Prop-3', '1021') +
      model('Prop-4', '13'),
  );
  const show = buildShow(l, { storedOffset: (c) => c });
  const { outputRow, outputTable, modelStart } = show.pixels;
  const rowOf = (name: string): number => {
    const mi = show.models.findIndex((m) => m.name === name);
    return outputRow[modelStart[mi]];
  };
  assert.equal(rowOf('Prop-1'), rowOf('Prop-2'));
  assert.notEqual(rowOf('Prop-1'), rowOf('Prop-3'));
  assert.notEqual(rowOf('Prop-4'), rowOf('Prop-1')); // Ctrl-A's 40% / 2.2
  assert.equal(outputTable.length, 3 * 1024);
  const r = rowOf('Prop-1');
  assert.equal(outputTable[r * 1024 + 255 * 4], Math.fround(0.3));
  const b = rowOf('Prop-3');
  assert.equal(outputTable[b * 1024 + 128 * 4], Math.fround(128 / 255));
  for (let i = 0; i < outputRow.length; i++) assert.ok(outputRow[i] < 3);
  assert.equal(outputSummary(show.models.map((m) => m.output)), "Controller brightness: its own on 2 models, the controller's default on 2 models");
});

test('the status line counts own, port, controller and pass-through models', () => {
  const o = (from: OutputSource) => ({ brightness: 100, gamma: 1, brightnessFrom: from, gammaFrom: from, controller: '' });
  assert.equal(
    outputSummary([o('model'), o('controller'), o('controller'), o('default')]),
    "Controller brightness: its own on 1 model, the controller's default on 2 models, 100% on 1 model not on a controller's pixel port",
  );
  assert.equal(
    outputSummary([o('model'), o('port'), o('port'), o('controller')]),
    "Controller brightness: its own on 1 model, its port's on 2 models, the controller's default on 1 model",
  );
  assert.equal(outputSummary([]), "Controller brightness: its own on 0 models, the controller's default on 0 models");
});

// Ctrl-F, a Falcon on channels 1-510 with defaults 100% and 1.0; Ctrl-H, a
// HinksPix on 511-1020 with 60% and 1.5; Ctrl-P, an Advatek PixLite on 1021-1530 with 50%.
const VENDORS = `<Networks>
  <Controller Name="Ctrl-F" Type="Ethernet" IP="10.0.0.1" Protocol="E131" Vendor="Falcon" Model="F16V4">
    <network NetworkType="E131" ComPort="10.0.0.1" BaudRate="1" MaxChannels="510"/>
  </Controller>
  <Controller Name="Ctrl-H" Type="Ethernet" IP="10.0.0.2" Protocol="E131" Vendor="HinksPix" DefaultBrightnessUnderFullControl="60" DefaultGammaUnderFullControl="1.5">
    <network NetworkType="E131" ComPort="10.0.0.2" BaudRate="2" MaxChannels="510"/>
  </Controller>
  <Controller Name="Ctrl-P" Type="Ethernet" IP="10.0.0.3" Protocol="E131" Vendor="Advatek" DefaultBrightnessUnderFullControl="50">
    <network NetworkType="E131" ComPort="10.0.0.3" BaudRate="3" MaxChannels="510"/>
  </Controller>
</Networks>`;

test('Falcon: a model that sets nothing and directly follows another on its port runs at that model\'s values', () => {
  // each model is 2 nodes, 6 channels
  const cc = (port: number, extra = '') => `<ControllerConnection Port="${port}" Protocol="ws2811" ${extra}/>`;
  const l = layoutOf(
    model('Arch-1', '1', cc(1, 'Brightness="30" gamma="2.2"')) +
      model('Arch-2', '>Arch-1:1', cc(1)) + // channels 7-12, joins Arch-1's string
      model('Arch-3', '>Arch-2:1', cc(1, 'Brightness="30"')) + // same brightness: still joins
      model('Arch-4', '19', cc(1, 'Reverse="1"')) + // a set direction starts a new string
      model('Gap', '40', cc(1)) + // not contiguous: a new string
      model('Other', '25', cc(2)) + // directly after Arch-4, but on another port
      model('Remote', '46', cc(1, 'SmartRemote="1"')), // directly after Gap, on a smart remote
    VENDORS,
  );
  assert.deepEqual(outputOf(l, 'Arch-1'), { brightness: 30, gamma: 2.2, brightnessFrom: 'model', gammaFrom: 'model', controller: 'Ctrl-F' });
  assert.deepEqual(outputOf(l, 'Arch-2'), { brightness: 30, gamma: 2.2, brightnessFrom: 'port', gammaFrom: 'port', controller: 'Ctrl-F' });
  assert.deepEqual(outputOf(l, 'Arch-3'), { brightness: 30, gamma: 2.2, brightnessFrom: 'model', gammaFrom: 'port', controller: 'Ctrl-F' });
  for (const name of ['Arch-4', 'Gap', 'Other', 'Remote']) {
    assert.deepEqual(outputOf(l, name), { brightness: 100, gamma: 1, brightnessFrom: 'controller', gammaFrom: 'controller', controller: 'Ctrl-F' }, name);
  }
  // a different brightness starts its own string
  const own = layoutOf(model('Arch-1', '1', cc(1, 'Brightness="30"')) + model('Arch-2', '7', cc(1, 'Brightness="80"')), VENDORS);
  assert.equal(outputOf(own, 'Arch-2').brightness, 80);
  assert.equal(outputOf(own, 'Arch-2').brightnessFrom, 'model');
  // a hidden model still starts the string
  const lead = model('Lead', '1', cc(1, 'Brightness="20"')).replace('LayoutGroup="Default"', 'LayoutGroup="Unused"');
  const hidden = layoutOf(lead + model('Next', '7', cc(1)), VENDORS);
  assert.ok(!hidden.models.some((m) => m.name === 'Lead'), 'Lead is not drawn');
  assert.equal(outputOf(hidden, 'Next').brightness, 20);
  // the status line counts the joined model as its port's
  const show = buildShow(l, { storedOffset: (c) => c });
  assert.equal(
    outputSummary(show.models.map((m) => m.output)),
    "Controller brightness: its own on 2 models, its port's on 1 model, the controller's default on 4 models",
  );
});

test('Falcon: a reversed MultiPoint ends where xLights GetChanCount puts it, past its lowest node', () => {
  // 3 RGB points at StartChannel 7, Dir="R": nodes at 0-based 6, 3 and 0.
  // ControllerUploadData.cpp:77 ends it at 7 + GetChanCount() - 1 = 7 + 9 - 1 = 15,
  // so a model starting at 16 continues its string and runs at its brightness.
  const points =
    '<model name="Points" DisplayAs="MultiPoint" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="7" Dir="R" ' +
    'NumPoints="3" PointData="0,0,0,10,5,0,20,0,0"><ControllerConnection Port="1" Protocol="ws2811" Brightness="30"/></model>';
  const next = (start: string) => model('Next', start, '<ControllerConnection Port="1" Protocol="ws2811"/>');
  const load = (models: string) =>
    loadLayout(parseXml(`<xrgb><models type="rgb_effects">${models}</models></xrgb>`), parseXml(VENDORS), {
      ...builders,
      MultiPoint: buildMultiPoint,
    });
  assert.deepEqual(outputOf(load(points + next('16')), 'Next'), {
    brightness: 30,
    gamma: 1,
    brightnessFrom: 'port',
    gammaFrom: 'controller',
    controller: 'Ctrl-F',
  });
  assert.equal(outputOf(load(points + next('10')), 'Next').brightnessFrom, 'controller');
});

test('Falcon: a Star with a string xLights leaves on channel 1 counts its channels from there', () => {
  // Two single-node strings and one layer at StartChannel 31: 0-based nodes 30
  // and 0, so GetChanCount (Model.cpp:2576) is 33 - 0, and the model after it
  // on the port starts at 31 + 33 = 64, where xLights itself puts it.
  const star =
    '<model name="Star" DisplayAs="Star" LayoutGroup="Default" StringType="3 Channel RGB" StartChannel="31" NumStrings="2" NodesPerString="25" ' +
    'StarPoints="5" StarStartLocation="Bottom Ctr-CW"><ControllerConnection Port="1" Protocol="ws2811" Brightness="30"/></model>';
  const next = (start: string) => model('Next', start, '<ControllerConnection Port="1" Protocol="ws2811"/>');
  const load = (models: string) =>
    loadLayout(parseXml(`<xrgb><models type="rgb_effects">${models}</models></xrgb>`), parseXml(VENDORS), { ...builders, Star: buildStar });
  assert.equal(outputOf(load(star + next('64')), 'Next').brightnessFrom, 'port');
  assert.equal(outputOf(load(star + next('34')), 'Next').brightnessFrom, 'controller');
});

test("HinksPix and PixLite: the whole port takes its first model's brightness", () => {
  const cc = (port: number, extra = '') => `<ControllerConnection Port="${port}" Protocol="ws2811" ${extra}/>`;
  const l = layoutOf(
    model('Lead', '511', cc(1, 'Brightness="25" gamma="2"')) +
      model('Later', '600', cc(1, 'Brightness="90"')) + // not contiguous, own value: still the port's
      model('Alone', '700', cc(2, 'Brightness="90"')) +
      model('Unset', '800', cc(3)) +
      model('P-Lead', '1021', cc(1)) +
      model('P-Next', '1100', cc(1, 'Brightness="70" gamma="2"')),
    VENDORS,
  );
  assert.deepEqual(outputOf(l, 'Lead'), { brightness: 25, gamma: 2, brightnessFrom: 'model', gammaFrom: 'model', controller: 'Ctrl-H' });
  assert.deepEqual(outputOf(l, 'Later'), { brightness: 25, gamma: 2, brightnessFrom: 'port', gammaFrom: 'port', controller: 'Ctrl-H' });
  assert.equal(outputOf(l, 'Alone').brightness, 90);
  assert.deepEqual(outputOf(l, 'Unset'), { brightness: 60, gamma: 1.5, brightnessFrom: 'controller', gammaFrom: 'controller', controller: 'Ctrl-H' });
  // Pixlite16.cpp:1796 firstModel->GetBrightness(100); gamma keeps the per-model rule
  assert.deepEqual(outputOf(l, 'P-Lead'), { brightness: 100, gamma: 1, brightnessFrom: 'port', gammaFrom: 'controller', controller: 'Ctrl-P' });
  assert.deepEqual(outputOf(l, 'P-Next'), { brightness: 100, gamma: 2, brightnessFrom: 'port', gammaFrom: 'model', controller: 'Ctrl-P' });

  // a first model that sets nothing: a later model's own value is not uploaded
  // either, so the port shows the controller's default; HinksPix keeps the gamma as an int
  const unsetFirst = layoutOf(model('Plain', '511', cc(1)) + model('Bright', '600', cc(1, 'Brightness="90"')) + model('G', '700', cc(2, 'gamma="2.5"')), VENDORS);
  assert.deepEqual(outputOf(unsetFirst, 'Bright'), { brightness: 60, gamma: 1.5, brightnessFrom: 'controller', gammaFrom: 'controller', controller: 'Ctrl-H' });
  assert.equal(outputOf(unsetFirst, 'G').gamma, 2);
});

test('a custom-colour bulb keeps its hue: the controller scales its one byte, not the colour', () => {
  // #FFA500 at 100% and 1.0, as the reviewer checked it
  const bulb = makeNodeDecoder({ stringType: 'Single Color Custom', rgbwHandling: '', customColor: '#FFA500', superStringColours: [] }).bulbColour;
  assert.ok(bulb);
  assert.deepEqual(Array.from(bulb), [255, 165, 0]);
  const t = new Float32Array(1024);
  outputTableRow(t, 0, { brightness: 100, gamma: 1 }, null, bulb);
  const light = (rgb: number[]) => [t[rgb[0] * 4], t[rgb[1] * 4 + 1], t[rgb[2] * 4 + 2]];
  const decoded = (byte: number) => {
    const out = new Uint8Array(3);
    makeNodeDecoder({ stringType: 'Single Color Custom', rgbwHandling: '', customColor: '#FFA500', superStringColours: [] }).decode(Uint8Array.of(byte), 0, out);
    return Array.from(out);
  };
  const full = light(decoded(255));
  assert.ok(Math.abs(full[0] - 1) < 1e-6);
  assert.ok(Math.abs(full[1] - srgbByteToLinear(165)) < 1e-6, 'G at full is the sRGB colour, as with the switch off');
  assert.equal(full[2], 0);
  // at byte 128 the light halves and G/R stays the bulb's
  const half = light(decoded(128));
  assert.ok(Math.abs(half[0] - 128 / 255) < 1e-6);
  assert.ok(Math.abs(half[1] / half[0] - srgbByteToLinear(165)) < 1e-6);
  // at 30% and gamma 2.2 the hue still holds
  outputTableRow(t, 0, { brightness: 30, gamma: 2.2 }, null, bulb);
  const dim = light(decoded(128));
  assert.ok(Math.abs(dim[0] - controllerLevel(128, 30, 2.2)) < 1e-6);
  assert.ok(Math.abs(dim[1] / dim[0] - srgbByteToLinear(165)) < 1e-6);
});

test('superstring bulbs: full scale is the per-component maximum of the colours', () => {
  const spec = (colours: string[]) => ({ stringType: 'Superstring', rgbwHandling: '', customColor: '', superStringColours: colours });
  assert.deepEqual(Array.from(makeNodeDecoder(spec(['#FF0000', '#00FF00', '#0000FF'])).bulbColour ?? []), [255, 255, 255]);
  assert.deepEqual(Array.from(makeNodeDecoder(spec(['#FFC896'])).bulbColour ?? []), [255, 200, 150]);
  // RGB, white and RGBW nodes keep the per-channel reading
  assert.equal(makeNodeDecoder({ ...spec([]), stringType: 'RGB Nodes' }).bulbColour, null);
  assert.equal(makeNodeDecoder({ ...spec([]), stringType: 'Single Color White' }).bulbColour, null);
  assert.equal(makeNodeDecoder({ ...spec([]), stringType: 'RGBW Nodes' }).bulbColour, null);
  // a red, green and blue superstring reads exactly as the per-channel table
  const a = new Float32Array(1024);
  const b = new Float32Array(1024);
  outputTableRow(a, 0, { brightness: 40, gamma: 2.2 }, null, Uint8Array.of(255, 255, 255));
  outputTableRow(b, 0, { brightness: 40, gamma: 2.2 }, null);
  assert.deepEqual(a, b);
});

test('buildShow gives a custom-colour model its own row', () => {
  const l = layoutOf(
    model('Rgb', '1', '<ControllerConnection Port="1" Brightness="30"/>') +
      model('Orange', '7', '<ControllerConnection Port="2" Brightness="30"/>', 'StringType="Single Color Custom" CustomColor="#FFA500"'),
  );
  const show = buildShow(l, { storedOffset: (c) => c });
  const { outputRow, modelStart } = show.pixels;
  assert.notEqual(outputRow[modelStart[0]], outputRow[modelStart[1]]);
});

test('the house light follows the switch: off reads colours as sRGB, on through the table', () => {
  // two lights, one model each, far enough apart to stay one cluster each
  const positions = new Float32Array([0, 0, 0, 1000, 0, 0]);
  const nodeIndex = Uint32Array.of(0, 1);
  const modelStart = Uint32Array.of(0, 1);
  const cl = buildClusters(positions, 2, modelStart, 4);
  assert.equal(cl.count, 2);
  const colours = Uint8Array.of(128, 0, 255, 255, 255, 64, 0, 255);
  const srgb = (b: number): number => {
    const c = b / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const off = new Float32Array(8);
  clusterColours(cl, nodeIndex, colours, off);
  assert.deepEqual(Array.from(off), Array.from(Float32Array.of(srgb(128), 0, srgb(255), 1, srgb(255), srgb(64), 0, 1)));

  const table = new Float32Array(2 * 1024);
  outputTableRow(table, 0, { brightness: 100, gamma: 1 }, null);
  outputTableRow(table, 1, { brightness: 30, gamma: 2.2 }, null);
  const on = new Float32Array(8);
  clusterColours(cl, nodeIndex, colours, on, undefined, { row: Uint32Array.of(0, 1), table });
  const f = Math.fround;
  assert.deepEqual(
    Array.from(on),
    Array.from(Float32Array.of(f(128 / 255), 0, 1, 1, f(0.3), f(controllerLevel(64, 30, 2.2)), 0, 1)),
  );
});
