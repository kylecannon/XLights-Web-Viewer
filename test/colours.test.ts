// show.fillColours against the plain way of saying what it does: every node on
// its own, its bytes looked up channel by channel, decoded, taken back through
// the dimming curve, an unlit strobe blacked out, then the transparency, with
// the ported functions of src/core/color.ts. fillColours reads most nodes
// through tables made from those functions (makeNodeColourPipeline), so every
// colour must come out byte for byte the same: here for every string type with
// every RGBW handling, curve and transparency, for every gallery and drawing
// show the browser tests use, for the demo show and for a big made-up one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyTransparency, buildReverseCurve, makeNodeDecoder, reverseInPlace, strobeLitStandIn } from '../src/core/color.ts';
import { openFseq } from '../src/core/fseq.ts';
import { nodeChannel } from '../src/core/geometry/types.ts';
import type { Layout } from '../src/core/layout.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { nodeDecoder } from '../src/node/decoder.ts';
import { blockRenderer } from '../src/web/demo/build.ts';
import { CHANNEL_COUNT, FSEQ_PLAN } from '../src/web/demo/plan.ts';
import { yardLayoutText } from '../src/web/demo/yard.ts';
import { planShow } from '../tools/fake-show.ts';
import { SCENES } from '../e2e/drawing.ts';
import { GALLERY } from '../e2e/gallery.ts';
import { writeGalleryShow, writeSceneShow } from '../e2e/shows.ts';
import { makeFrames, memoryAccess } from './fixtures/make.ts';

type Stored = (channel: number) => number;

// What fillColours must write, made one node at a time.
function plainColours(layout: Layout, storedOffset: Stored): (frame: Uint8Array, frameIndex: number) => Uint8Array {
  const parts = layout.models
    .filter((m) => m.active || m.built.surface !== undefined)
    .map((m) => {
      const picture = m.built.surface !== undefined;
      const curve = picture ? null : buildReverseCurve(m.dimmingCurve, m.modelBrightness);
      const nodes = m.built.nodes.map((n, k) => {
        const decoder = makeNodeDecoder({
          stringType: m.stringType,
          rgbwHandling: m.rgbwHandling,
          customColor: m.nodeColours?.[k] ?? m.customColor,
          superStringColours: m.superStringColours,
        });
        const first = nodeChannel(m.startChannel, n);
        return { decoder, at: Array.from({ length: decoder.readSpan }, (_, j) => storedOffset(first + j)) };
      });
      return { nodes, curve, picture, transparency: picture ? 0 : m.transparency, black: picture ? 0 : m.blackTransparency };
    });
  const count = parts.reduce((s, p) => s + p.nodes.length, 0);
  return (frame, frameIndex) => {
    const out = new Uint8Array(count * 4);
    const rgb = new Uint8Array(3);
    let n = 0;
    for (const p of parts) {
      for (const { decoder, at } of p.nodes) {
        decoder.decode(Uint8Array.from(at, (o) => (o >= 0 && o < frame.length ? frame[o] : 0)), 0, rgb);
        reverseInPlace(p.curve, rgb);
        if (decoder.strobe && !p.picture && !strobeLitStandIn(frameIndex, n)) rgb.fill(0);
        applyTransparency(rgb, p.transparency, p.black, out, n * 4);
        n++;
      }
    }
    return out;
  };
}

// The layout and one filling of it, checked frame by frame. Returns the colours
// that were neither black nor opaque white, so a test can tell it saw some.
function checker(layout: Layout, storedOffset: Stored): (frame: Uint8Array, frameIndex: number, about: string) => number {
  const show = buildShow(layout, { storedOffset });
  const plain = plainColours(layout, storedOffset);
  // Never cleared: a node left out keeps this and is caught.
  const got = new Uint8Array(show.nodeCount * 4);
  return (frame, frameIndex, about) => {
    got.fill(0xa5);
    show.fillColours(frame, frameIndex, got);
    const want = plain(frame, frameIndex);
    assert.equal(got.length, want.length, about);
    if (Buffer.compare(got, want) !== 0) {
      const at = got.findIndex((v, i) => v !== want[i]) >> 2;
      const m = show.models.find((x) => at >= x.firstNode && at < x.firstNode + x.nodeCount);
      assert.deepEqual([...got.subarray(at * 4, at * 4 + 4)], [...want.subarray(at * 4, at * 4 + 4)], `${about}: node ${at}, ${m?.name}`);
    }
    let coloured = 0;
    for (let i = 0; i < want.length; i += 4) if (want[i] !== want[i + 1] || want[i + 1] !== want[i + 2]) coloured++;
    return coloured;
  };
}

// Every string type xLights offers, the bare 'Single Color' it does not name,
// and two whose colour order lacks letters.
const ORDERS = ['RGB', 'RBG', 'GBR', 'GRB', 'BRG', 'BGR'];
const STRING_TYPES = [
  ...ORDERS.map((o) => `${o} Nodes`),
  ...ORDERS.flatMap((o) => [`${o}W Nodes`, `W${o} Nodes`]),
  ...['Red', 'Green', 'Blue', 'White', 'Custom', 'Intensity'].map((c) => `Single Color ${c}`),
  ...['Single Color', '3 Channel RGB', '4 Channel RGBW', '4 Channel WRGB', 'Strobes', 'Strobes White 3fps', 'RGBWW Nodes', 'Node Single Color', 'Superstring', 'RGX Nodes', 'XYZW Nodes'],
];
const HANDLINGS = ['', 'R=G=B -> W', 'RGB Only', 'White Only', 'Advanced', 'White On All'];
const CURVES = [
  '',
  '<dimmingCurve><all brightness="-20" gamma="2.2"/></dimmingCurve>',
  '<dimmingCurve><red brightness="0" gamma="1.7"/><blue brightness="30" gamma="1.0"/></dimmingCurve>',
];
const TRANSPARENCIES = [
  [0, 0],
  [35, 0],
  [0, 60],
  [70, 90],
];

const COLOURS = 'CustomColor="#FF9A3C" SuperStringColour0="#FF0000" SuperStringColour1="#40FF10" SuperStringColour2="#C8C8FF"';

function everyKind(): string {
  let channel = 1;
  const models: string[] = [];
  for (const type of STRING_TYPES) {
    for (const handling of /W/.test(type) ? HANDLINGS : ['']) {
      for (const curve of CURVES) {
        for (const [t, b] of TRANSPARENCIES) {
          models.push(
            `<model name="Kind ${models.length + 1}" DisplayAs="Single Line" StringType="${type}" RGBWHandling="${handling}" ${COLOURS} ` +
              `Transparency="${t}" BlackTransparency="${b}" SourceVersion="2026.21" LayoutGroup="Default" StartChannel="${channel}" ` +
              `NumStrings="1" NodesPerString="7" Dir="L" X2="30" PixelSize="2" Antialias="1">${curve}</model>`,
          );
          channel += 7 * 5;
        }
      }
    }
  }
  // A picture's node takes no curve, no strobe and no transparency, even
  // beside a line that has everything else like it.
  for (const type of ['Strobes', 'Single Color Custom', 'RGB Nodes', 'RGBW Nodes']) {
    models.push(
      `<model name="Picture ${type}" DisplayAs="Image" StringType="${type}" ${COLOURS} Transparency="70" BlackTransparency="90" ` +
        `LayoutGroup="Default" StartChannel="${channel}" parm1="1" parm2="1" parm3="1" ScaleX="1" ScaleY="1">${CURVES[1]}</model>`,
    );
    channel += 5;
  }
  return `<xrgb><models type="rgb_effects">${models.join('\n')}</models></xrgb>`;
}

test('fillColours: every string type, RGBW handling, dimming curve and transparency, to the byte', () => {
  const layout = loadShowLayout(everyKind());
  assert.deepEqual(layout.skipped, []);
  const channels = 1 + Math.max(...layout.models.flatMap((m) => m.built.nodes.map((n) => nodeChannel(m.startChannel, n) + 5)));
  // The channels as they come, then with one in eleven not stored and the
  // rest closed up, so that some nodes have no run of bytes of their own.
  const holes = Int32Array.from({ length: channels }, () => -1);
  let stored = 0;
  for (let c = 0; c < channels; c++) if (c % 11 !== 4) holes[c] = stored++;
  const ways: [string, Stored, number][] = [
    ['all stored', (c) => (c < channels ? c : -1), channels],
    ['with holes', (c) => holes[c] ?? -1, stored],
  ];
  for (const [about, storedOffset, length] of ways) {
    const check = checker(layout, storedOffset);
    let coloured = 0;
    // Any bytes, then the dark ones transparency treats apart, then flat frames.
    const frames = makeFrames(12, length, 77);
    for (const dim of makeFrames(12, length, 5)) frames.push(dim.map((v) => (v % 3 === 0 ? 0 : v >> 2)));
    for (const v of [0, 1, 63, 64, 255]) frames.push(new Uint8Array(length).fill(v));
    for (const [f, frame] of frames.entries()) coloured += check(frame, f * 7, `${about}, frame ${f}`);
    assert.ok(coloured > 1000, `${coloured} coloured nodes`);
    // A frame cut short, anywhere in a model, reads as black past its end.
    for (let cut = 0; cut < 7 * 5; cut++) check(frames[0].subarray(0, (length >> 1) + cut), 3, `${about}, cut at ${(length >> 1) + cut}`);
    check(new Uint8Array(0), 4, `${about}, empty`);
  }
});

test('fillColours: every gallery and drawing show, to the byte', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'colours-'));
  try {
    const shows: [string, (dir: string) => unknown][] = [
      ...GALLERY.map((g) => [g.type, (dir: string) => writeGalleryShow(g.type, dir)] as [string, (dir: string) => unknown]),
      ...SCENES.map((s) => [s.name, (dir: string) => writeSceneShow(s.name, dir)] as [string, (dir: string) => unknown]),
    ];
    for (const [i, [name, write]] of shows.entries()) {
      const dir = path.join(root, String(i));
      write(dir);
      const seq = fs.readdirSync(dir).find((f) => f.endsWith('.fseq'));
      assert.ok(seq, name);
      const fseq = await openFseq(memoryAccess(new Uint8Array(fs.readFileSync(path.join(dir, seq)))), nodeDecoder);
      const layout = loadShowLayout(fs.readFileSync(path.join(dir, 'xlights_rgbeffects.xml'), 'utf8'), fs.readFileSync(path.join(dir, 'xlights_networks.xml'), 'utf8'));
      const check = checker(layout, fseq.storedOffset);
      check(await fseq.readFrame(0), 0, name);
      for (const [k, frame] of makeFrames(3, fseq.info.channelCount, i + 1).entries()) check(frame, k, `${name}, any bytes`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fillColours: the demo show, blocks from its start to its end, to the byte', () => {
  const check = checker(loadShowLayout(yardLayoutText()), (c) => (c < CHANNEL_COUNT ? c : -1));
  const render = blockRenderer();
  const blocks = FSEQ_PLAN.blocks.length;
  let coloured = 0;
  for (let k = 0; k < 12; k++) {
    const block = Math.round((k * (blocks - 1)) / 11);
    const [first, count] = FSEQ_PLAN.blocks[block];
    const raw = render(block);
    for (const j of new Set([0, count >> 1, count - 1])) coloured += check(raw.subarray(j * CHANNEL_COUNT, (j + 1) * CHANNEL_COUNT), first + j, `frame ${first + j}`);
  }
  assert.ok(coloured > 100_000, `${coloured} coloured nodes`);
});

test('fillColours: a big made-up show with everything in it, to the byte', () => {
  const plan = planShow({ pixels: 61_003, seconds: 4.1, seed: 5, allFeatures: true });
  const check = checker(plan.layout, (c) => (c < plan.channelCount ? c : -1));
  const frame = new Uint8Array(plan.channelCount);
  let coloured = 0;
  for (let f = 0; f < plan.frameCount; f += 9) {
    plan.render(f, frame);
    coloured += check(frame, f, `frame ${f}`);
  }
  assert.ok(coloured > 100_000, `${coloured} coloured nodes`);
});
