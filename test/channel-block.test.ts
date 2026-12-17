// Channel Block: ChannelBlockModel::InitModel replaces the file's StringType
// with Single Color Custom and gives each node the colour of its
// ChannelProperties.ChannelColor<n>. The oracle test checks the channels and
// positions; this checks the string type, the channel span and the colours.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildShow, loadShowLayout } from '../src/core/show.ts';

const LAYOUT = join(import.meta.dirname, 'fixtures', 'xlights-oracle', 'layouts', 'channel-block.xml');

function layoutOf(models: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><xrgb><settings><LayoutMode3D value="1"/></settings><models>${models}</models></xrgb>`;
}

test('a channel block draws one channel per node whatever its StringType says', () => {
  const layout = loadShowLayout(readFileSync(LAYOUT, 'utf8'));
  assert.deepEqual(layout.skipped, []);
  const rgb = layout.models.find((m) => m.name === 'Block RGB Type');
  assert.ok(rgb);
  assert.equal(rgb.stringType, 'Single Color Custom');
  assert.equal(rgb.channelsPerNode, 1);
  assert.equal(rgb.built.channelCount, 5);
  assert.deepEqual(
    rgb.built.nodes.map((n) => n.offset),
    [0, 1, 2, 3, 4],
  );
  const after = layout.models.find((m) => m.name === 'Block After');
  assert.equal(after?.startChannel, rgb.startChannel + 5);
});

test('each channel block node lights in its own channel colour, white when none is given', () => {
  const layout = loadShowLayout(readFileSync(LAYOUT, 'utf8'));
  const show = buildShow(layout, { storedOffset: (c) => c });
  const sm = show.models.find((m) => m.name === 'Block Colours');
  assert.ok(sm);
  const frame = new Uint8Array(1024).fill(255);
  const out = new Uint8Array(show.nodeCount * 4);
  show.fillColours(frame, 0, out);
  const rgbOf = (i: number): number[] => Array.from(out.subarray((sm.firstNode + i) * 4, (sm.firstNode + i) * 4 + 3));
  assert.deepEqual(rgbOf(0), [255, 0, 0]);
  assert.deepEqual(rgbOf(1), [0, 255, 0]);
  assert.deepEqual(rgbOf(2), [0, 0, 255]);
  assert.deepEqual(rgbOf(3), [255, 255, 255]);

  // Half a channel's value is half the colour.
  frame.fill(128);
  show.fillColours(frame, 0, out);
  assert.deepEqual(rgbOf(0), [128, 0, 0]);
  assert.deepEqual(show.warnings, []);
});

test('a channel colour given by a name other than white is drawn white, with a warning', () => {
  const layout = loadShowLayout(
    layoutOf(
      '<model name="Named" DisplayAs="Channel Block" LayoutGroup="Default" StringType="Single Color White" StartChannel="1" NumChannels="2" ' +
        'ChannelProperties.ChannelColor1="WHITE" ChannelProperties.ChannelColor2="Red" WorldPosX="0" WorldPosY="0" WorldPosZ="0" X2="10" Y2="0" Z2="0"/>',
    ),
  );
  const m = layout.models[0];
  assert.deepEqual(m.nodeColours, ['#ffffff', '#ffffff']);
  assert.deepEqual(m.built.warnings, ['ChannelProperties.ChannelColor2="Red": colour names other than white are not read; drawn white']);
});

test('an empty channel colour is white, as InitChannelBlock makes it', () => {
  const layout = loadShowLayout(
    layoutOf(
      '<model name="Empty" DisplayAs="Channel Block" LayoutGroup="Default" StringType="Single Color White" StartChannel="1" NumChannels="2" ' +
        'ChannelProperties.ChannelColor1="" ChannelProperties.ChannelColor2="#00ff00" WorldPosX="0" WorldPosY="0" WorldPosZ="0" X2="10" Y2="0" Z2="0"/>',
    ),
  );
  const m = layout.models[0];
  assert.deepEqual(m.nodeColours, ['#ffffff', '#00ff00']);
  assert.deepEqual(m.built.warnings, []);
});
