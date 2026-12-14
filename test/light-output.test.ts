// The light readout: Show.lightOutput (the light the displayed colours give
// through each model's dimming curve and controller brightness and gamma, as a
// share of the display's full light), Show.lightCeiling, and their text
// (src/web/ui/format.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { openFseq } from '../src/core/fseq.ts';
import { nodeDecoder } from '../src/node/decoder.ts';
import { controllerLevel, LUMA, outputLightRow, outputTableRow, srgbByteToLinear } from '../src/core/controller-output.ts';
import { buildReverseCurve } from '../src/core/color.ts';
import { parseXml } from '../src/core/xml.ts';
import { lightPercent, pixelsText, pixelsTitle } from '../src/web/ui/format.ts';
import { buildV2, memoryAccess } from './fixtures/make.ts';

// One controller over the test channels, so a model's own Brightness and gamma apply.
const NETWORKS = `<Networks>
  <Controller Name="Ctrl" Type="Ethernet" IP="10.0.0.1" Protocol="E131">
    <network NetworkType="E131" ComPort="10.0.0.1" BaudRate="1" MaxChannels="510"/>
  </Controller>
</Networks>`;

function model(name: string, start: number, x: number, body = '', extra = '', stringType = 'RGB Nodes'): string {
  return (
    `<model name="${name}" DisplayAs="Single Line" StringType="${stringType}" SourceVersion="2026.21" LayoutGroup="Default" ` +
    `StartChannel="${start}" NumStrings="1" NodesPerString="1" Dir="L" WorldPosX="${x}" X2="30" PixelSize="3" Antialias="1" ${extra}>${body}</model>`
  );
}

async function showWith(models: string, frame: Uint8Array) {
  const layout = `<xrgb><settings><LayoutMode3D value="1"/></settings><models type="rgb_effects">${models}</models></xrgb>`;
  const built = buildV2({ channelCount: frame.length, frames: [frame], stepMs: 25 });
  const fseq = await openFseq(memoryAccess(built.bytes), nodeDecoder);
  const show = buildShow(loadShowLayout(layout, NETWORKS), fseq);
  return { show, stored: await fseq.readFrame(0) };
}

async function showOf(models: string, channels: number) {
  return (await showWith(models, new Uint8Array(channels))).show;
}

// The colour buffer is r, g, b, alpha per node.
function colours(...nodes: [number, number, number][]): Uint8Array {
  const out = new Uint8Array(nodes.length * 4);
  nodes.forEach(([r, g, b], i) => out.set([r, g, b, 255], i * 4));
  return out;
}

const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

test('lightOutput: dark is 0, full white is 1, a colour counts by its luminance', async () => {
  const s = await showOf(model('A', 1, 0), 3);
  assert.equal(s.lightOutput(colours([0, 0, 0])), 0);
  near(s.lightOutput(colours([255, 255, 255])), 1);
  near(s.lightOutput(colours([255, 0, 0])), 0.2126);
  near(s.lightOutput(colours([0, 255, 0])), 0.7152);
  near(s.lightOutput(colours([0, 0, 255])), 0.0722);
  near(s.lightOutput(colours([128, 128, 128])), 128 / 255);
  assert.equal(s.lightCeiling, 1);
});

test('lightOutput: 100% is full white through the controller; the ceiling is its brightness', async () => {
  const cc = '<ControllerConnection Port="1" Protocol="ws2811" Brightness="30" gamma="2"/>';
  const s = await showOf(model('A', 1, 0, cc), 3);
  near(s.lightOutput(colours([255, 255, 255])), 1);
  // 0.3 * (128/255)^2 of the pixel's own full light, against 0.3 at full.
  near(s.lightOutput(colours([128, 128, 128])), controllerLevel(128, 30, 2) / 0.3);
  near(s.lightOutput(colours([128, 128, 128])), (128 / 255) ** 2);
  near(s.lightCeiling, 0.3);
});

test('lightOutput: the total is over every drawn node, models on different outputs apart', async () => {
  const cc = '<ControllerConnection Port="1" Protocol="ws2811" Brightness="50"/>';
  const s = await showOf(model('A', 1, 0) + model('B', 4, 100, cc), 6);
  near(s.lightOutput(colours([255, 255, 255], [255, 255, 255])), 1);
  near(s.lightOutput(colours([255, 255, 255], [0, 0, 0])), 1 / 1.5);
  near(s.lightOutput(colours([0, 0, 0], [255, 255, 255])), 0.5 / 1.5);
  near(s.lightCeiling, 1.5 / 2);
});

test('lightOutput: an inactive model is left out of the total', async () => {
  const s = await showOf(model('A', 1, 0) + model('C', 4, 100, '', 'Active="0"'), 6);
  assert.equal(s.nodeCount, 1);
  near(s.lightOutput(colours([255, 255, 255])), 1);
});

test('lightOutput: a displayed byte goes back through the dimming curve before the controller', async () => {
  const curve = '<dimmingCurve><all brightness="0" gamma="2.2"/></dimmingCurve>';
  const plain = await showOf(model('A', 1, 0), 3);
  const dimmed = await showOf(model('A', 1, 0, curve), 3);
  // Endpoints stay put; in between the sent byte differs from the displayed one.
  near(dimmed.lightOutput(colours([255, 255, 255])), 1);
  assert.equal(dimmed.lightOutput(colours([0, 0, 0])), 0);
  const a = plain.lightOutput(colours([100, 100, 100]));
  const b = dimmed.lightOutput(colours([100, 100, 100]));
  assert.ok(Math.abs(a - b) > 0.01, `curve changes the light: ${a} vs ${b}`);
});

test('lightOutput: a model drawn with Transparency gives the light it is drawn with', async () => {
  // A opaque, B at Transparency 50; the sequence sends B white and A dark.
  const frame = new Uint8Array([0, 0, 0, 255, 255, 255]);
  const { show: s, stored } = await showWith(model('A', 1, 0) + model('B', 4, 100, '', 'Transparency="50"'), frame);
  const c = new Uint8Array(8);
  s.fillColours(stored, 0, c);
  const alpha = c[7] / 255;
  assert.ok(alpha > 0.4 && alpha < 0.6, `B is drawn half transparent: ${alpha}`);
  near(s.lightOutput(c), alpha / (1 + alpha));
  // Every channel at 255 is still 100%.
  s.fillColours(new Uint8Array([255, 255, 255, 255, 255, 255]), 0, c);
  near(s.lightOutput(c), 1);
});

test('lightOutput: a single-colour node at full is 100%, its colour being its full', async () => {
  const frame = new Uint8Array([255]);
  const { show: s, stored } = await showWith(model('R', 1, 0, '', '', 'Single Color Red'), frame);
  const c = new Uint8Array(4);
  s.fillColours(stored, 0, c);
  assert.deepEqual([...c], [255, 0, 0, 255]);
  near(s.lightOutput(c), 1);
  s.fillColours(new Uint8Array([128]), 0, c);
  near(s.lightOutput(c), 128 / 255);
});

test('lightOutput: a model the sequence does not store is left out of the 100%', async () => {
  // Three channels stored: B's never are, so it can never light.
  const s = await showOf(model('A', 1, 0) + model('B', 4, 100), 3);
  assert.equal(s.nodeCount, 2);
  near(s.lightOutput(colours([255, 255, 255], [0, 0, 0])), 1);
});

test('lightOutput: a show with no nodes reads 0', async () => {
  const s = await showOf(model('C', 1, 0, '', 'Active="0"'), 3);
  assert.equal(s.lightOutput(new Uint8Array(0)), 0);
  assert.equal(s.lightCeiling, 1);
});

test('outputLightRow: the cinematic table weighted by LUMA, curve and custom bulb included', () => {
  const curve = buildReverseCurve(parseXml('<dimmingCurve><all brightness="0" gamma="2.2"/></dimmingCurve>'), undefined);
  assert.ok(curve);
  for (const bulb of [null, [255, 165, 0], [40, 40, 40]]) {
    const o = { brightness: 30, gamma: 2 };
    const row = outputLightRow(o, curve, bulb);
    const table = new Float64Array(1024);
    outputTableRow(table, 0, o, curve, bulb);
    for (let k = 0; k < 3; k++) for (let v = 0; v < 256; v++) near(row[k * 256 + v], LUMA[k] * table[v * 4 + k]);
  }
  // An orange bulb at full on a 100% gamma 1 output counts as the cinematic look draws it.
  const orange = outputLightRow({ brightness: 100, gamma: 1 }, null, [255, 165, 0]);
  near(orange[255] + orange[256 + 165] + orange[512], LUMA[0] + LUMA[1] * srgbByteToLinear(165));
});

test('lightPercent: whole percent, <1% when some light is under half a percent, 0% when none', () => {
  assert.equal(lightPercent(0), '0%');
  assert.equal(lightPercent(NaN), '0%');
  assert.equal(lightPercent(0.0001), '<1%');
  assert.equal(lightPercent(0.0049), '<1%');
  assert.equal(lightPercent(0.005), '1%');
  assert.equal(lightPercent(0.1), '10%');
  assert.equal(lightPercent(0.1736), '17%');
  assert.equal(lightPercent(0.996), '99%');
  assert.equal(lightPercent(1), '100%');
});

test('pixelsText: the light share follows the pixels', () => {
  assert.equal(pixelsText(2372, 2717, 0.11), '2,372 of 2,717 pixels on · 87% · light 11%');
  assert.equal(pixelsText(0, 2717, 0), '0 of 2,717 pixels on · 0% · light 0%');
  assert.equal(pixelsText(2717, 2717, 1), '2,717 of 2,717 pixels on · 100% · light 100%');
});

test('pixelsTitle: says what 100% is, the ceiling under it, and when the picture leaves controllers out', () => {
  const plain = pixelsTitle(1, 'cinematic', true);
  assert.match(plain, /every pixel at full through its controller \(100%\)/);
  assert.doesNotMatch(plain, /holds this display/);
  assert.doesNotMatch(plain, /brighter than this/);
  assert.match(pixelsTitle(0.3794, 'cinematic', true), /holds this display to 38% of the light its pixels give at 100%/);
  assert.match(pixelsTitle(1, 'faithful', true), /xLights look draws each pixel without/);
  assert.match(pixelsTitle(1, 'cinematic', false), /Use controller brightness is off/);
});
