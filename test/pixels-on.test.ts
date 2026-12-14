// The pixels-on readout: Show.countOn (a node is on when any of its channels in
// the stored frame is above 0, read raw) and its text (src/web/ui/format.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { openFseq } from '../src/core/fseq.ts';
import { nodeDecoder } from '../src/node/decoder.ts';
import { pixelsPercent, pixelsText } from '../src/web/ui/format.ts';
import { buildV2, memoryAccess } from './fixtures/make.ts';

function line(name: string, start: number, nodes: number, x: number, extra = '', body = ''): string {
  return (
    `<model name="${name}" DisplayAs="Single Line" StringType="RGB Nodes" SourceVersion="2026.21" LayoutGroup="Default" ` +
    `StartChannel="${start}" NumStrings="1" NodesPerString="${nodes}" Dir="L" WorldPosX="${x}" X2="30" PixelSize="3" Antialias="1" ${extra}>${body}</model>`
  );
}

// A: channels 1..12 (4 nodes), B: 13..18 (2 nodes, gamma curve), C: 19..24
// (inactive), D: 25..30 (2 nodes, not stored), E: 31..38 (2 RGBW nodes).
const LAYOUT = `<xrgb><settings><LayoutMode3D value="1"/></settings><models type="rgb_effects">
${line('A', 1, 4, 0)}
${line('B', 13, 2, 100, '', '<dimmingCurve><all brightness="0" gamma="2.2"/></dimmingCurve>')}
${line('C', 19, 2, 200, 'Active="0"')}
${line('D', 25, 2, 300)}
${line('E', 31, 2, 400).replace('StringType="RGB Nodes"', 'StringType="RGBW Nodes"')}
</models></xrgb>`;

// Stored: channels 0..6, 8..17 (so channel 7 is a hole inside A's third node)
// and 30..37 (E). Stored offsets: 0..6, 7..16, 17..24.
const RANGES = [
  { start: 0, count: 7 },
  { start: 8, count: 10 },
  { start: 30, count: 8 },
];
const STORED = 25;

async function show() {
  const built = buildV2({ channelCount: STORED, frames: [new Uint8Array(STORED)], stepMs: 25, ranges: RANGES });
  const fseq = await openFseq(memoryAccess(built.bytes), nodeDecoder);
  return buildShow(loadShowLayout(LAYOUT), fseq);
}

function frameWith(set: Record<number, number>): Uint8Array {
  const f = new Uint8Array(STORED);
  for (const [i, v] of Object.entries(set)) f[Number(i)] = v;
  return f;
}

test('countOn: dark is 0, and the total leaves out the inactive model', async () => {
  const s = await show();
  assert.equal(s.nodeCount, 10, 'A 4 + B 2 + D 2 + E 2, not C');
  assert.equal(s.countOn(new Uint8Array(STORED)), 0);
});

test('countOn: any channel of a node above 0 turns it on, once per node', async () => {
  const s = await show();
  // One node of A (channel 4), the same node's other channels too: still one.
  assert.equal(s.countOn(frameWith({ 3: 9 })), 1);
  assert.equal(s.countOn(frameWith({ 3: 9, 4: 200, 5: 255 })), 1);
  // Two nodes of A.
  assert.equal(s.countOn(frameWith({ 0: 1, 8: 1 })), 2);
});

test('countOn: reads the raw byte, before the dimming curve', async () => {
  const s = await show();
  // B's gamma curve can draw a value of 1 as black; the sequence still sends it.
  assert.equal(s.countOn(frameWith({ 11: 1 })), 1);
  assert.equal(s.countOn(frameWith({ 14: 1, 16: 2 })), 1, 'both channels of one B node');
});

test('countOn: a node over a hole in the stored channels still counts its stored channels', async () => {
  const s = await show();
  // A's third node is channels 6, 7, 8 -> stored 6, not stored, stored 7.
  assert.equal(s.countOn(frameWith({ 6: 1 })), 1);
  assert.equal(s.countOn(frameWith({ 7: 1 })), 1);
  assert.equal(s.countOn(frameWith({})), 0);
});

test('countOn: RGBW nodes count the white channel, and unstored models are never on', async () => {
  const s = await show();
  // E's first node: channels 30..33 -> stored 17..20; the white one is the last.
  assert.equal(s.countOn(frameWith({ 20: 40 })), 1);
  assert.equal(s.countOn(frameWith({ 17: 40, 24: 40 })), 2);
  // Everything stored on: D has nothing stored, so 8 of the 10.
  assert.equal(s.countOn(new Uint8Array(STORED).fill(255)), 8);
});

test('countOn: a frame shorter than the stored channels does not read past its end', async () => {
  const s = await show();
  assert.equal(s.countOn(new Uint8Array(0)), 0);
  assert.equal(s.countOn(new Uint8Array(3).fill(1)), 1);
});

test('pixelsPercent: whole percent, under half a percent is <1%, 100% only when all are on', () => {
  assert.equal(pixelsPercent(0, 1000), '0%');
  assert.equal(pixelsPercent(0, 0), '0%');
  assert.equal(pixelsPercent(1, 1000), '<1%');
  assert.equal(pixelsPercent(4, 1000), '<1%'); // 0.4%
  assert.equal(pixelsPercent(5, 1000), '1%'); // 0.5%
  assert.equal(pixelsPercent(14, 1000), '1%');
  assert.equal(pixelsPercent(15, 1000), '2%');
  assert.equal(pixelsPercent(1234, 5678), '22%');
  assert.equal(pixelsPercent(500, 1000), '50%');
  assert.equal(pixelsPercent(29, 200), '15%', 'exact 14.5% rounds up');
  assert.equal(pixelsPercent(57, 200), '29%', 'exact 28.5% rounds up');
  assert.equal(pixelsPercent(23, 40), '58%', 'exact 57.5% rounds up');
  assert.equal(pixelsPercent(996, 1000), '99%', '99.6% is not 100');
  assert.equal(pixelsPercent(9999, 10000), '99%');
  assert.equal(pixelsPercent(1000, 1000), '100%');
  assert.equal(pixelsPercent(1, 1), '100%');
});

test('pixelsText: grouped counts then the percent', () => {
  assert.equal(pixelsText(1234, 5678, 0.5), '1,234 of 5,678 pixels on · 22% · light 50%');
  assert.equal(pixelsText(0, 5678, 0), '0 of 5,678 pixels on · 0% · light 0%');
  assert.equal(pixelsText(5678, 5678, 1), '5,678 of 5,678 pixels on · 100% · light 100%');
});
