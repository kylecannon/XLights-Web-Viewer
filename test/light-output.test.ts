// The light readout: Show.lightOutput (the share of full light the displayed
// colours give through each model's dimming curve and controller brightness
// and gamma) and its text (src/web/ui/format.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { openFseq } from '../src/core/fseq.ts';
import { nodeDecoder } from '../src/node/decoder.ts';
import { controllerLevel, outputLightRow } from '../src/core/controller-output.ts';
import { lightPercent, pixelsText } from '../src/web/ui/format.ts';
import { buildV2, memoryAccess } from './fixtures/make.ts';

// One controller over the test channels, so a model's own Brightness and gamma apply.
const NETWORKS = `<Networks>
  <Controller Name="Ctrl" Type="Ethernet" IP="10.0.0.1" Protocol="E131">
    <network NetworkType="E131" ComPort="10.0.0.1" BaudRate="1" MaxChannels="510"/>
  </Controller>
</Networks>`;

function model(name: string, start: number, x: number, body = '', extra = ''): string {
  return (
    `<model name="${name}" DisplayAs="Single Line" StringType="RGB Nodes" SourceVersion="2026.21" LayoutGroup="Default" ` +
    `StartChannel="${start}" NumStrings="1" NodesPerString="1" Dir="L" WorldPosX="${x}" X2="30" PixelSize="3" Antialias="1" ${extra}>${body}</model>`
  );
}

async function showOf(models: string, channels: number) {
  const layout = `<xrgb><settings><LayoutMode3D value="1"/></settings><models type="rgb_effects">${models}</models></xrgb>`;
  const built = buildV2({ channelCount: channels, frames: [new Uint8Array(channels)], stepMs: 25 });
  const fseq = await openFseq(memoryAccess(built.bytes), nodeDecoder);
  return buildShow(loadShowLayout(layout, NETWORKS), fseq);
}

// The colour buffer is r, g, b, alpha per node.
function colours(...nodes: [number, number, number][]): Uint8Array {
  const out = new Uint8Array(nodes.length * 4);
  nodes.forEach(([r, g, b], i) => out.set([r, g, b, 255], i * 4));
  return out;
}

const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

test('lightOutput: dark is 0, full white on a 100% gamma 1 output is 1, pure red is a third', async () => {
  const s = await showOf(model('A', 1, 0), 3);
  assert.equal(s.lightOutput(colours([0, 0, 0])), 0);
  assert.equal(s.lightOutput(colours([255, 255, 255])), 1);
  near(s.lightOutput(colours([255, 0, 0])), 1 / 3);
  near(s.lightOutput(colours([128, 128, 128])), 128 / 255);
});

test('lightOutput: a 30% gamma 2 controller at byte 128 gives 0.3 * (128/255)^2 per channel', async () => {
  const cc = '<ControllerConnection Port="1" Protocol="ws2811" Brightness="30" gamma="2"/>';
  const s = await showOf(model('A', 1, 0, cc), 3);
  const want = 0.3 * (128 / 255) ** 2;
  near(s.lightOutput(colours([128, 128, 128])), want);
  near(s.lightOutput(colours([255, 255, 255])), 0.3);
  near(controllerLevel(128, 30, 2), want);
});

test('lightOutput: the mean is over every drawn node, models on different outputs apart', async () => {
  const cc = '<ControllerConnection Port="1" Protocol="ws2811" Brightness="50"/>';
  const s = await showOf(model('A', 1, 0) + model('B', 4, 100, cc), 6);
  near(s.lightOutput(colours([255, 255, 255], [255, 255, 255])), (1 + 0.5) / 2);
  near(s.lightOutput(colours([255, 255, 255], [0, 0, 0])), 0.5);
});

test('lightOutput: an inactive model is left out of the total', async () => {
  const s = await showOf(model('A', 1, 0) + model('C', 4, 100, '', 'Active="0"'), 6);
  assert.equal(s.nodeCount, 1);
  assert.equal(s.lightOutput(colours([255, 255, 255])), 1);
});

test('lightOutput: a displayed byte goes back through the dimming curve before the controller', async () => {
  const curve = '<dimmingCurve><all brightness="0" gamma="2.2"/></dimmingCurve>';
  const plain = await showOf(model('A', 1, 0), 3);
  const dimmed = await showOf(model('A', 1, 0, curve), 3);
  // Endpoints stay put; in between the sent byte differs from the displayed one.
  assert.equal(dimmed.lightOutput(colours([255, 255, 255])), 1);
  assert.equal(dimmed.lightOutput(colours([0, 0, 0])), 0);
  const a = plain.lightOutput(colours([100, 100, 100]));
  const b = dimmed.lightOutput(colours([100, 100, 100]));
  assert.ok(Math.abs(a - b) > 0.01, `curve changes the light: ${a} vs ${b}`);
});

test('lightOutput: a show with no nodes reads 0', async () => {
  const s = await showOf(model('C', 1, 0, '', 'Active="0"'), 3);
  assert.equal(s.lightOutput(new Uint8Array(0)), 0);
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

test('outputLightRow: a custom bulb counts each component by its byte share, not as full', () => {
  const o = { brightness: 100, gamma: 1 };
  const pureRed = outputLightRow(o, null, [255, 0, 0]);
  const nearRed = outputLightRow(o, null, [255, 10, 0]);
  const grey = outputLightRow(o, null, [40, 40, 40]);
  near(pureRed[255] + pureRed[256 + 255] + pureRed[512 + 255], 1);
  near(nearRed[255] + nearRed[256 + 255] + nearRed[512 + 255], 1 + 10 / 255);
  near(grey[255] + grey[256 + 255] + grey[512 + 255], (3 * 40) / 255);
});
