// tools/fake-show.ts on tiny shows: the .fseq it writes reads back through the
// repo's own reader, frame for frame, with both block decoders (node:zlib and
// the browser's fzstd); the layout it writes loads against that .fseq with
// nothing skipped, unstored or warned about; and a second run writes the same
// bytes. With --all-features it has one of everything the demo show's yard has,
// each changing on every frame; without it, the bytes it always wrote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openFseq } from '../src/core/fseq.ts';
import type { BlockDecoder } from '../src/core/fseq.ts';
import { buildShow, loadShowLayout, showControllers } from '../src/core/show.ts';
import { networkControllers } from '../src/core/layout.ts';
import type { ControllerInfo, Layout } from '../src/core/layout.ts';
import { nodeChannel } from '../src/core/geometry/types.ts';
import { parseXml } from '../src/core/xml.ts';
import { nodeDecoder } from '../src/node/decoder.ts';
import { openFileAccess } from '../src/node/file.ts';
import { yardLayoutText } from '../src/web/demo/yard.ts';
import { MAX_FLOODS } from '../src/web/render/floods.ts';
import { zstdBlockDecoder } from '../src/web/zstd.ts';
import { fseqBlockLayout, generateShow, planShow, STEP_MS, writeFseq } from '../tools/fake-show.ts';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fake-show-'));
}

function filesOf(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.set(path.relative(dir, p), fs.readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

// 37 frames: a 10-frame first block, then one ragged block. 100 frames of a
// wider show: several full blocks after the first. Both have under 256 block
// table entries; the 2-frame layout of the real sizes is tested below.
const CASES = [
  { pixels: 300, frames: 37 },
  { pixels: 2000, frames: 100 },
];

for (const { pixels, frames } of CASES) {
  test(`fake show of ${pixels} nodes, ${frames} frames: the .fseq round-trips through the reader`, async () => {
    const dir = tempDir();
    try {
      const r = generateShow({ pixels, seconds: (frames * STEP_MS) / 1000, seed: 3 }, dir);
      const plan = r.plan;
      assert.equal(plan.frameCount, frames);
      assert.equal(plan.nodeCount, pixels);
      assert.deepEqual(fs.readdirSync(path.join(dir, 'Sequences')).sort(), [`${plan.name}.fseq`, `${plan.name}.xsq`]);

      const expected: Uint8Array[] = [];
      for (let f = 0; f < frames; f++) {
        const buf = new Uint8Array(plan.channelCount);
        plan.render(f, buf);
        expected.push(buf);
      }
      assert.ok(expected.some((b) => b.some((v) => v > 0)), 'some frame lights something');

      const decoders: [string, BlockDecoder][] = [
        ['node:zlib', nodeDecoder],
        ['fzstd', zstdBlockDecoder],
      ];
      for (const [label, decoder] of decoders) {
        const acc = await openFileAccess(r.fseqPath);
        try {
          const f = await openFseq(acc, decoder);
          assert.equal(f.info.version, '2.2');
          assert.equal(f.info.compression, 'zstd');
          assert.equal(f.info.stepMs, STEP_MS);
          assert.equal(f.info.frameCount, frames);
          assert.equal(f.info.channelCount, plan.channelCount);
          assert.deepEqual(f.info.sparseRanges, []);
          assert.equal(f.info.mediaFile, undefined, 'no song');
          assert.equal(f.info.framesPerBlock.reduce((a, b) => a + b, 0), frames);
          assert.equal(f.info.framesPerBlock[0], Math.min(10, fseqBlockLayout(plan.channelCount, frames).framesPerBlock, frames));
          assert.equal(f.info.framesPerBlock.length, r.fseq.blocks);
          assert.ok(r.fseq.blocks <= fseqBlockLayout(plan.channelCount, frames).maxBlocks);
          for (let i = 0; i < frames; i++) {
            const got = await f.readFrame(i);
            assert.ok(Buffer.from(got).equals(Buffer.from(expected[i])), `${label}: frame ${i} differs`);
          }

          // The written layout against the written sequence, as the viewer loads it.
          const layout = loadShowLayout(
            fs.readFileSync(path.join(dir, 'xlights_rgbeffects.xml'), 'utf8'),
            fs.readFileSync(path.join(dir, 'xlights_networks.xml'), 'utf8'),
          );
          assert.deepEqual(layout.skipped, []);
          const show = buildShow(layout, f);
          assert.equal(show.nodeCount, pixels);
          assert.deepEqual(show.warnings, []);
          assert.deepEqual(show.notStored, []);
          assert.deepEqual(show.partlyStored, []);
        } finally {
          await acc.close();
        }
      }

      // Same arguments, same bytes.
      const again = tempDir();
      try {
        generateShow({ pixels, seconds: (frames * STEP_MS) / 1000, seed: 3 }, again);
        const a = filesOf(dir);
        const b = filesOf(again);
        assert.deepEqual([...a.keys()].sort(), [...b.keys()].sort());
        for (const [k, v] of a) assert.ok(v.equals(b.get(k)!), `${k} differs between runs`);
      } finally {
        fs.rmSync(again, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

// The layout the tool writes as xLights lays it out on opening the show
// (ReworkStartChannel): every model on its own channels, where the
// generator planned it, and the controllers the size AutoSize leaves them.
test('fake show: no two models share a channel, each starts where it was planned, AutoSize changes nothing', () => {
  for (const [pixels, seed] of [
    [300, 1],
    [2000, 1],
    [2000, 7],
    [12000, 2],
    // 11 controllers: a second of each kind, the second HinksPix included
    [261003, 1],
  ]) {
    const label = `${pixels} nodes, seed ${seed}`;
    const plan = planShow({ pixels, seconds: 1, seed });
    const layout = loadShowLayout(plan.rgbeffects, plan.networks);
    assert.deepEqual(layout.notes, [], label);
    const spans = layout.models.map((m) => {
      let first = Infinity;
      let end = -Infinity;
      for (const n of m.built.nodes) {
        const c = nodeChannel(m.startChannel, n);
        first = Math.min(first, c);
        end = Math.max(end, c + m.channelsPerNode);
      }
      return { name: m.name, first, end };
    });
    spans.sort((a, b) => a.first - b.first);
    for (let i = 1; i < spans.length; i++) {
      const [a, b] = [spans[i - 1], spans[i]];
      assert.ok(b.first >= a.end, `${label}: ${b.name} (${b.first}..${b.end - 1}) overlaps ${a.name} (${a.first}..${a.end - 1})`);
    }
    assert.deepEqual(Object.fromEntries(layout.models.map((m) => [m.name, m.startChannel])), plan.startChannels, label);

    // The outputs as the file has them and as xLights leaves them once open.
    const outputs = (cs: ControllerInfo[]): string[] => cs.flatMap((c) => c.outputs.map((o) => `${c.name} ${o.type} u${o.universe} ${o.start1}+${o.channels}`));
    assert.deepEqual(outputs(showControllers(plan.rgbeffects, plan.networks)), outputs(networkControllers(parseXml(plan.networks))), label);
  }
});

test('block layout at the generated sizes: 2-frame blocks, 1203 table entries', () => {
  // 100k and 500k shows, 60 s at 25 ms.
  assert.deepEqual(fseqBlockLayout(302916, 2400), { maxBlocks: 1203, framesPerBlock: 2 });
  assert.deepEqual(fseqBlockLayout(1512700, 2400), { maxBlocks: 1203, framesPerBlock: 2 });
});

test('writeFseq past 255 blocks: the block count high bits and 2-frame blocks read back', async () => {
  const dir = tempDir();
  try {
    const channelCount = 40000;
    const frameCount = 600;
    const layout = fseqBlockLayout(channelCount, frameCount);
    assert.deepEqual(layout, { maxBlocks: 303, framesPerBlock: 2 });
    const render = (f: number, out: Uint8Array): void => {
      for (let j = 0; j < channelCount; j++) out[j] = (f * 7 + ((j * 13) >> 3)) & 0xff;
    };
    const file = path.join(dir, 'wide.fseq');
    const w = writeFseq(file, { channelCount, frameCount, stepMs: STEP_MS, uniqueId: 1n, source: 'test' }, render);
    assert.equal(w.blocks, 300);
    const head = fs.readFileSync(file).subarray(0, 32);
    assert.equal(head[20], 0x11, 'zstd in the low nibble, block count bits 8-11 in the high');
    assert.equal(head[21], 303 & 0xff);
    const decoders: [string, BlockDecoder, number][] = [
      ['node:zlib', nodeDecoder, 1],
      ['fzstd', zstdBlockDecoder, 37],
    ];
    for (const [label, decoder, stride] of decoders) {
      const acc = await openFileAccess(file);
      try {
        const f = await openFseq(acc, decoder);
        assert.equal(f.info.framesPerBlock.length, 300);
        assert.ok(f.info.framesPerBlock.every((n) => n === 2), 'every block, the first included, is 2 frames');
        const want = new Uint8Array(channelCount);
        for (let i = 0; i < frameCount; i += stride) {
          render(i, want);
          const got = await f.readFrame(i);
          assert.ok(Buffer.from(got).equals(Buffer.from(want)), `${label}: frame ${i} differs`);
        }
      } finally {
        await acc.close();
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// What the tool wrote before it had --all-features, so shows measured then can
// be made again. The compressed file is left out: its bytes are the zstd
// library's.
test('fake show without --all-features: the layout, the tracks and every frame are the bytes they always were', () => {
  for (const [pixels, seconds, seed, sha] of [
    [2003, 3, 3, '92cfc68a2472ef2e943efefc4cf883dd29cb4385dd4552f9441310b876a0e03f'],
    [31007, 1, 2, '49146e67d73a10110dbac9f76301da0c0a44534f41fe4bf0c3dc25e5bd47f10a'],
  ] as const) {
    const plan = planShow({ pixels, seconds, seed });
    const h = crypto.createHash('sha256');
    for (const text of [plan.rgbeffects, plan.networks, plan.xsq]) h.update(text);
    const frame = new Uint8Array(plan.channelCount);
    for (let f = 0; f < plan.frameCount; f++) {
      plan.render(f, frame);
      h.update(frame);
    }
    assert.equal(h.digest('hex'), sha, `${pixels} nodes`);
    assert.equal(plan.files.size, 0);
  }
});

test('fake show with --all-features: everything the demo yard has, all of it changing on every frame, to the pixel asked for', () => {
  const pixels = 61_003;
  // 4.1 s: a few frames of every section, the dark one too.
  const plan = planShow({ pixels, seconds: 4.1, seed: 5, allFeatures: true });
  const layout = loadShowLayout(plan.rgbeffects, plan.networks);
  assert.deepEqual([layout.skipped, layout.notes], [[], []]);
  const show = buildShow(layout, { storedOffset: (c) => (c < plan.channelCount ? c : -1) });
  assert.deepEqual([show.warnings, show.notStored, show.partlyStored], [[], [], []]);

  // One of everything the demo yard has (test/demo-yard.test.ts: everything
  // the viewer draws).
  const demo = loadShowLayout(yardLayoutText());
  const kinds = (of: readonly { displayAs: string }[]): string[] => [...new Set(of.map((x) => x.displayAs))].sort();
  const missing = kinds(demo.models).filter((k) => !kinds(layout.models).includes(k));
  assert.deepEqual(missing, []);
  assert.deepEqual(kinds(layout.viewObjects), kinds(demo.viewObjects));
  const followers = (l: Layout): number => l.models.filter((m) => m.motionParent !== '').length;
  assert.equal(followers(layout), followers(demo));
  assert.equal(show.motion?.models.length, followers(demo));
  // As a big show has them: a few machines among many matrices, trees and stars.
  const machines = layout.models.filter((m) => m.displayAs.startsWith('Dmx'));
  assert.ok(machines.length >= 10 && machines.length <= 30, `${machines.length} DMX fixtures`);
  for (const m of [...layout.models, ...layout.viewObjects.map((v) => ({ name: v.element.attrs.name }))]) assert.match(m.name, /^(Controller: )?FS /);

  // --pixels is the lights; a machine's, a picture's or a text's channels come on top.
  const added = layout.models.filter((m) => m.name.startsWith('FS Yard '));
  assert.equal(added.length, demo.models.length);
  const extra = added.filter((m) => m.channelsPerNode === 1).reduce((s, m) => s + m.built.nodes.length, 0);
  assert.equal(plan.nodeCount, pixels + extra);

  // Every added model changes on every frame.
  const spans = added.map((m) => {
    const chans = m.built.nodes.map((n) => nodeChannel(m.startChannel, n));
    return { name: `${m.name} (${m.displayAs})`, first: Math.min(...chans), end: Math.max(...chans) + m.channelsPerNode };
  });
  let last = new Uint8Array(plan.channelCount);
  let frame = new Uint8Array(plan.channelCount);
  plan.render(0, last);
  for (let f = 1; f < plan.frameCount; f++) {
    plan.render(f, frame);
    const still = spans.filter((s) => Buffer.compare(frame.subarray(s.first, s.end), last.subarray(s.first, s.end)) === 0);
    assert.deepEqual(still.map((s) => s.name), [], `frame ${f}`);
    [last, frame] = [frame, last];
  }

  assert.throws(() => planShow({ pixels: 50_003, seconds: 1, allFeatures: true }), /--all-features needs --pixels of at least/);
});

test('fake show with --all-features: its folder has the pictures, meshes and flood lamps the layout names, and the same bytes each time', () => {
  const dirs = [tempDir(), tempDir()];
  try {
    const opts = { pixels: 57_001, seconds: 0.1, seed: 2, allFeatures: true };
    const [r] = dirs.map((dir) => generateShow(opts, dir));
    const [a, b] = dirs.map(filesOf);
    assert.deepEqual([...a.keys()].sort(), [...b.keys()].sort());
    for (const [k, v] of a) assert.ok(v.equals(b.get(k)!), `${k} differs between runs`);

    const { layout } = r.plan;
    const show = buildShow(layout, { storedOffset: (c) => c });
    const named = [...layout.models.map((m) => m.element), ...layout.viewObjects.map((v) => v.element)].flatMap((e) => ['Image', 'CustomBkgImage', 'ObjFile'].flatMap((k) => (e.attrs[k] ? [e.attrs[k]] : [])));
    for (const file of new Set([...named, ...show.dmxImages, ...show.dmxMeshes.filter((f) => f.startsWith('demo-'))])) assert.ok(a.has(file), `${file} is in the folder`);

    const settings = JSON.parse(a.get('xlights-web-viewer.json')!.toString('utf8')) as { version: number; props: Record<string, { name: string; lamp: string; aim: number[][] }> };
    assert.equal(settings.version, 1);
    const lamps = Object.entries(settings.props);
    assert.equal(lamps.reduce((s, [, p]) => s + p.aim.length, 0), MAX_FLOODS);
    for (const [id, p] of lamps) {
      const m = layout.models.find((x) => x.name === p.name);
      assert.equal(m?.xlId, id);
      assert.equal(m?.built.nodes.length, p.aim.length);
    }
  } finally {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the output folder guard: a folder that is not a fake show is refused, untouched', () => {
  const dir = tempDir();
  try {
    fs.writeFileSync(path.join(dir, 'xlights_networks.xml'), '<Networks computer="someone"/>');
    assert.throws(() => generateShow({ pixels: 300, seconds: 1 }, dir), /not empty and is not a fake show/);
    assert.deepEqual(fs.readdirSync(dir), ['xlights_networks.xml']);
    assert.equal(fs.readFileSync(path.join(dir, 'xlights_networks.xml'), 'utf8'), '<Networks computer="someone"/>');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rewriting a fake show replaces its sequence; a path in --name and a bad seed are refused', () => {
  const dir = tempDir();
  try {
    const out = path.join(dir, 'show');
    generateShow({ pixels: 300, seconds: 1 }, out);
    const second = generateShow({ pixels: 400, seconds: 1 }, out);
    assert.deepEqual(fs.readdirSync(path.join(out, 'Sequences')).sort(), [`${second.plan.name}.fseq`, `${second.plan.name}.xsq`]);
    assert.throws(() => generateShow({ pixels: 300, seconds: 1, name: '../../escaped' }, out), /--name/);
    assert.throws(() => generateShow({ pixels: 300, seconds: 1, name: 'a/b' }, out), /--name/);
    assert.deepEqual(fs.readdirSync(dir), ['show']);
    assert.throws(() => planShow({ pixels: 300, seconds: 1, seed: Number('abc') }), /--seed/);
    assert.throws(() => planShow({ pixels: 300, seconds: 1, seed: 1.5 }), /--seed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
