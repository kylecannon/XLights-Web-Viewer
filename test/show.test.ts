import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { buildShow, embeddedText, frameAt, loadShowLayout } from '../src/core/show.ts';
import { BUILDERS } from '../src/core/geometry/index.ts';
import { openFseq } from '../src/core/fseq.ts';
import { applyTransparency, buildReverseCurve, reverseInPlace } from '../src/core/color.ts';
import { parseXml } from '../src/core/xml.ts';
import { nodeDecoder, decompressEmbedded } from '../src/node/decoder.ts';
import { buildV2, memoryAccess, text } from './fixtures/make.ts';

function line(name: string, start: number, nodes: number, x: number, extra = '', body = ''): string {
  return (
    `<model name="${name}" DisplayAs="Single Line" StringType="RGB Nodes" SourceVersion="2026.21" LayoutGroup="Default" ` +
    `StartChannel="${start}" NumStrings="1" NodesPerString="${nodes}" Dir="L" WorldPosX="${x}" X2="30" PixelSize="3" Antialias="1" ${extra}>${body}</model>`
  );
}

// A: channels 0..11, B: 12..17 (gamma curve, 50% transparency), C: 18..23 (inactive), D: 24..29 (GRB).
const LAYOUT = `<xrgb><settings><LayoutMode3D value="1"/></settings><models type="rgb_effects">
${line('A', 1, 4, 0)}
${line('B', 13, 2, 100, 'Transparency="50"', '<dimmingCurve><all brightness="0" gamma="2.2"/></dimmingCurve>')}
${line('C', 19, 2, 200, 'Active="0"')}
${line('D', 25, 2, 300, 'StringType="GRB Nodes"')}
</models></xrgb>`;

// Stored: channels 0..6 and 8..17. Channel 7 (inside A's third node) and 18.. are not stored.
const RANGES = [
  { start: 0, count: 7 },
  { start: 8, count: 10 },
];
const STORED = 17;

function frameBytes(seed: number): Uint8Array {
  const f = new Uint8Array(STORED);
  for (let i = 0; i < STORED; i++) f[i] = (i * 10 + seed) & 0xff;
  return f;
}

test('registry covers the slice 1 model types and their xLights variants', () => {
  for (const k of ['Custom', 'Window Frame', 'Matrix', 'Horiz Matrix', 'Vert Matrix', 'Tree', 'Tree 360', 'Tree Flat', 'Tree Ribbon', 'Single Line', 'Arches', 'Poly Line']) {
    assert.equal(typeof BUILDERS[k], 'function', k);
  }
  // Image and Label draw a picture and text, not lights: test/image-label.test.ts.
  for (const k of ['Image', 'Label']) assert.equal(typeof BUILDERS[k], 'function', k);
});

test('show: light batch, stored-channel report and per-node colours in xLights order', async () => {
  const layout = loadShowLayout(LAYOUT);
  assert.deepEqual(layout.skipped, []);
  const built = buildV2({ channelCount: STORED, frames: [frameBytes(1), frameBytes(5)], stepMs: 25, ranges: RANGES });
  const fseq = await openFseq(memoryAccess(built.bytes), nodeDecoder);
  const show = buildShow(layout, fseq);

  assert.deepEqual(show.inactive, ['C']);
  assert.deepEqual(
    show.models.map((m) => [m.name, m.firstNode, m.nodeCount, m.firstLight, m.lightCount, m.channels, m.unstoredChannels]),
    [
      ['A', 0, 4, 0, 4, 12, 1],
      ['B', 4, 2, 4, 2, 6, 0],
      ['D', 6, 2, 6, 2, 6, 6],
    ],
  );
  assert.deepEqual(show.notStored.map((m) => m.name), ['D']);
  assert.deepEqual(show.partlyStored.map((m) => m.name), ['A']);
  assert.equal(show.nodeCount, 8);
  assert.deepEqual([...show.pixels.modelStart], [0, 4, 6]);
  assert.deepEqual([...show.pixels.nodeIndex], [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([...show.pixels.sizePx], new Array(8).fill(3));
  assert.deepEqual([...show.pixels.style], new Array(8).fill(1));
  // A runs from x=0 to x=30 with 4 nodes: 10 units apart; B starts at x=100.
  assert.ok(Math.abs(show.pixels.positions[3] - 10) < 1e-4);
  assert.ok(Math.abs(show.pixels.positions[4 * 3] - 100) < 1e-4);
  assert.deepEqual(show.warnings, []);

  const frame = await fseq.readFrame(1);
  const out = new Uint8Array(show.nodeCount * 4).fill(0xee);
  show.fillColours(frame, 1, out);
  const px = (n: number) => [...out.subarray(n * 4, n * 4 + 4)];

  // A node 0: channels 0,1,2 stored at 0,1,2.
  assert.deepEqual(px(0), [frame[0], frame[1], frame[2], 255]);
  // A node 2: channels 6,7,8 -> stored 6, not stored, stored 7.
  assert.deepEqual(px(2), [frame[6], 0, frame[7], 255]);
  // A node 3: channels 9,10,11 -> stored 8,9,10.
  assert.deepEqual(px(3), [frame[8], frame[9], frame[10], 255]);

  // B node 0: channels 12..14 -> stored 11..13, then the reverse curve, then transparency.
  const curve = buildReverseCurve(parseXml('<dimmingCurve><all brightness="0" gamma="2.2"/></dimmingCurve>'), undefined);
  const rgb = new Uint8Array([frame[11], frame[12], frame[13]]);
  reverseInPlace(curve, rgb);
  const want = new Uint8Array(4);
  applyTransparency(rgb, 50, 0, want, 0);
  assert.deepEqual(px(4), [...want]);
  assert.notDeepEqual([...rgb], [frame[11], frame[12], frame[13]], 'the curve changes the colour');
  assert.equal(want[3], 127);

  // D is not stored: black, opaque (no black transparency).
  assert.deepEqual(px(6), [0, 0, 0, 255]);
  assert.deepEqual(px(7), [0, 0, 0, 255]);
});

test('frameAt: floor(time * 1000 / stepMs), clamped', () => {
  assert.equal(frameAt(0, 25, 100), 0);
  assert.equal(frameAt(0.0249, 25, 100), 0);
  assert.equal(frameAt(0.025, 25, 100), 1);
  assert.equal(frameAt(180, 25, 10000), 7200);
  assert.equal(frameAt(1e9, 25, 10000), 9999);
  assert.equal(frameAt(-3, 25, 10000), 0);
  assert.equal(frameAt(Number.NaN, 25, 10000), 0);
  assert.equal(frameAt(5, 25, 0), 0);
});

test('frameAt: a time that came from integer ms lands on its own frame', () => {
  // 8.075 * 1000 is 8074.999999999999 in float64; floor of that over 25 is 322.
  assert.equal(frameAt(8.075, 25, 1000), 323);
  assert.equal(frameAt(129.325, 25, 10000), 5173);
  for (const step of [25, 50]) {
    for (let ms = 0; ms <= 600_000; ms += step) {
      assert.equal(frameAt(ms / 1000, step, 1e6), ms / step, `${ms} ms at ${step} ms`);
    }
  }
});

test('embeddedText: plain, zstd with and without a decompressor, absent', async () => {
  const xml = '<xrgb><models/></xrgb>';
  const plain = buildV2({ channelCount: 3, frames: [new Uint8Array(3)], variableHeaders: [{ code: 'XR', data: text(xml, false), extended: true }] });
  const f1 = await openFseq(memoryAccess(plain.bytes), nodeDecoder);
  assert.deepEqual(await embeddedText(f1, 'XR'), { kind: 'text', text: xml });
  assert.deepEqual(await embeddedText(f1, 'XN'), { kind: 'absent' });

  const z = new Uint8Array(zlib.zstdCompressSync(Buffer.from(xml)));
  const packed = buildV2({ channelCount: 3, frames: [new Uint8Array(3)], variableHeaders: [{ code: 'XR', data: z, extended: true }] });
  const f2 = await openFseq(memoryAccess(packed.bytes), nodeDecoder);
  assert.deepEqual(await embeddedText(f2, 'XR'), { kind: 'compressed' });
  assert.deepEqual(await embeddedText(f2, 'XR', decompressEmbedded), { kind: 'text', text: xml });
});
