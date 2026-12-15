import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { openFseq, browserDecoder, browserFileAccess, defaultCacheBytes, ReadAbandoned } from '../src/core/fseq.ts';
import type { BlockDecoder, FseqFile, SparseRange } from '../src/core/fseq.ts';
import { nodeDecoder, decompressEmbedded } from '../src/node/decoder.ts';
import { openFileAccess } from '../src/node/file.ts';
import { parseXml } from '../src/core/xml.ts';
import { prepare } from '../scripts/prepare.ts';
import {
  buildV2,
  buildV1,
  buildEseq,
  makeFrames,
  memoryAccess,
  text,
  encodeRanges,
  concat,
} from './fixtures/make.ts';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');

function same(a: Uint8Array, b: Uint8Array, msg?: string): void {
  assert.ok(Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength)), msg);
}

interface Call {
  compressedLength: number;
  rawSize: number;
  kind: string;
}

function spy(inner: BlockDecoder): { decoder: BlockDecoder; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    decoder: (c, raw, kind) => {
      calls.push({ compressedLength: c.length, rawSize: raw, kind });
      return inner(c, raw, kind);
    },
  };
}

async function readAll(f: FseqFile): Promise<Uint8Array[]> {
  const out: Uint8Array[] = [];
  for (let i = 0; i < f.info.frameCount; i++) out.push(await f.readFrame(i));
  return out;
}

test('uncompressed v2.0: header fields, variable headers and frames', async () => {
  const frames = makeFrames(5, 12);
  const built = buildV2({
    channelCount: 12,
    frames,
    stepMs: 25,
    variableHeaders: [
      { code: 'mf', data: text('/show/song.mp3') },
      { code: 'sp', data: text('xLights test') },
    ],
  });
  const f = await openFseq(memoryAccess(built.bytes), nodeDecoder);
  assert.equal(f.info.version, '2.0');
  assert.equal(f.info.channelCount, 12);
  assert.equal(f.info.frameCount, 5);
  assert.equal(f.info.stepMs, 25);
  assert.equal(f.info.compression, 'none');
  assert.deepEqual(f.info.sparseRanges, []);
  assert.equal(f.info.mediaFile, '/show/song.mp3');
  assert.equal(f.info.source, 'xLights test');
  assert.deepEqual(f.info.framesPerBlock, []);
  assert.deepEqual(f.info.embedded, []);
  const got = await readAll(f);
  got.forEach((g, i) => same(g, frames[i], `frame ${i}`));
  assert.equal(f.storedOffset(0), 0);
  assert.equal(f.storedOffset(11), 11);
  assert.equal(f.storedOffset(12), -1);
  assert.equal(f.storedOffset(-1), -1);
  await assert.rejects(f.readFrame(5), RangeError);
  await assert.rejects(f.readFrame(-1), RangeError);
  assert.equal(await f.readEmbedded('XR'), undefined);
});

test('zstd: 10-frame first block, zero-length table entries, exact raw sizes, last block', async () => {
  const cc = 9;
  const frames = makeFrames(37, cc, 3);
  const xr = zlib.zstdCompressSync(Buffer.from('<xrgb><models/></xrgb>'));
  const built = buildV2({
    minor: 2,
    channelCount: cc,
    frames,
    compression: 'zstd',
    blockFrames: [10, 8, 8, 8, 3],
    // one empty entry in the middle (skipped) and three unfilled ones at the end, as
    // xLights leaves reserved entries (firstFrame 0, length 0)
    emptyEntries: [
      { beforeBlock: 2, firstFrame: 18 },
      { beforeBlock: 5, firstFrame: 0 },
      { beforeBlock: 5, firstFrame: 0 },
      { beforeBlock: 5, firstFrame: 0 },
    ],
    variableHeaders: [
      { code: 'sp', data: text('xLights') },
      { code: 'XR', data: xr, extended: true },
    ],
  });
  const s = spy(nodeDecoder);
  const f = await openFseq(memoryAccess(built.bytes), s.decoder);
  assert.equal(f.info.version, '2.2');
  assert.equal(f.info.compression, 'zstd');
  assert.deepEqual(f.info.framesPerBlock, [10, 8, 8, 8, 3]);
  assert.deepEqual(f.info.embedded, [{ code: 'XR', offset: built.dataEnd, length: xr.length }]);
  // a frame from the last block first, so that block is decoded on its own
  same(await f.readFrame(36), frames[36]);
  assert.deepEqual(s.calls[0], { compressedLength: built.blockLengths[4], rawSize: 3 * cc, kind: 'zstd' });
  const got = await readAll(f);
  got.forEach((g, i) => same(g, frames[i], `frame ${i}`));
  assert.deepEqual(
    s.calls.map((c) => c.rawSize),
    [3, 10, 8, 8, 8].map((n) => n * cc),
  );
  assert.deepEqual(
    s.calls.map((c) => c.compressedLength),
    [4, 0, 1, 2, 3].map((b) => built.blockLengths[b]),
  );
  same((await f.readEmbedded('XR'))!, xr);
  same(decompressEmbedded((await f.readEmbedded('XR'))!), text('<xrgb><models/></xrgb>', false));
});

test('zstd: more than 255 blocks uses the 12-bit block count', async () => {
  const frames = makeFrames(300, 3, 5);
  const built = buildV2({ minor: 1, channelCount: 3, frames, compression: 'zstd', blockFrames: new Array(300).fill(1) });
  assert.equal(built.bytes[20] & 0xf0, 0x10);
  const f = await openFseq(memoryAccess(built.bytes), nodeDecoder);
  assert.equal(f.info.framesPerBlock.length, 300);
  same(await f.readFrame(299), frames[299]);
  same(await f.readFrame(150), frames[150]);
});

test('zlib: node and browser decoders agree with the source', async () => {
  const cc = 15;
  const frames = makeFrames(25, cc, 9);
  const built = buildV2({ minor: 2, channelCount: cc, frames, compression: 'zlib', blockFrames: [10, 15] });
  for (const decoder of [nodeDecoder, browserDecoder]) {
    const s = spy(decoder);
    const f = await openFseq(memoryAccess(built.bytes), s.decoder);
    assert.equal(f.info.compression, 'zlib');
    assert.deepEqual(f.info.framesPerBlock, [10, 15]);
    const got = await readAll(f);
    got.forEach((g, i) => same(g, frames[i], `frame ${i}`));
    assert.deepEqual(
      s.calls.map((c) => [c.rawSize, c.kind]),
      [
        [10 * cc, 'zlib'],
        [15 * cc, 'zlib'],
      ],
    );
  }
});

test('browserDecoder refuses zstd with a message naming zstd', async () => {
  await assert.rejects(async () => browserDecoder(new Uint8Array(4), 10, 'zstd'), /this decoder reads only zlib/);
});

test('browserFileAccess reads through Blob.slice', async () => {
  const frames = makeFrames(4, 6);
  const built = buildV2({ channelCount: 6, frames });
  const f = await openFseq(browserFileAccess(new Blob([built.bytes])), browserDecoder);
  same(await f.readFrame(3), frames[3]);
});

test('v1: 28-byte header, variable headers, frames', async () => {
  const frames = makeFrames(4, 6, 2);
  const bytes = buildV1(6, frames, [{ code: 'mf', data: text('a.mp3') }], 40);
  const f = await openFseq(memoryAccess(bytes), nodeDecoder);
  assert.equal(f.info.version, '1.0');
  assert.equal(f.info.channelCount, 6);
  assert.equal(f.info.frameCount, 4);
  assert.equal(f.info.stepMs, 40);
  assert.equal(f.info.compression, 'none');
  assert.equal(f.info.mediaFile, 'a.mp3');
  const got = await readAll(f);
  got.forEach((g, i) => same(g, frames[i]));
});

test('ESEQ: one range from the 1-based model start, frame count from the file size', async () => {
  const frames = makeFrames(7, 6, 4);
  const f = await openFseq(memoryAccess(buildEseq(6, 11, frames)), nodeDecoder);
  assert.equal(f.info.version, '2.0');
  assert.equal(f.info.stepMs, 50);
  assert.equal(f.info.frameCount, 7);
  assert.deepEqual(f.info.sparseRanges, [{ start: 10, count: 6 }]);
  same(await f.readFrame(6), frames[6]);
  assert.equal(f.storedOffset(10), 0);
  assert.equal(f.storedOffset(15), 5);
  assert.equal(f.storedOffset(9), -1);
  assert.equal(f.storedOffset(16), -1);
});

test('step time 0 is clamped to 50 ms', async () => {
  const built = buildV2({ channelCount: 3, frames: makeFrames(2, 3), stepMs: 0 });
  const f = await openFseq(memoryAccess(built.bytes), nodeDecoder);
  assert.equal(f.info.stepMs, 50);
});

test('sparse with 3 ranges: frames are packed in range order, storedOffset maps absolute channels', async () => {
  const ranges: SparseRange[] = [
    { start: 0, count: 4 },
    { start: 10, count: 3 },
    { start: 20, count: 5 },
  ];
  const frames = makeFrames(6, 12, 8);
  for (const compression of ['none', 'zstd'] as const) {
    const built = buildV2({ minor: 2, channelCount: 12, frames, ranges, compression, blockFrames: [6] });
    const f = await openFseq(memoryAccess(built.bytes), nodeDecoder);
    assert.deepEqual(f.info.sparseRanges, ranges);
    same(await f.readFrame(5), frames[5]);
    const expect: [number, number][] = [
      [0, 0], [3, 3], [4, -1], [9, -1], [10, 4], [12, 6], [13, -1], [19, -1], [20, 7], [24, 11], [25, -1],
    ];
    for (const [abs, idx] of expect) assert.equal(f.storedOffset(abs), idx, `${compression} channel ${abs}`);
  }
});

function manyRanges(n: number): SparseRange[] {
  const r: SparseRange[] = [];
  for (let i = 0; i < n; i++) r.push({ start: i * 10, count: 2 });
  return r;
}

test("more than 255 ranges through the 2.3 'SR' block", async () => {
  const ranges = manyRanges(300);
  const cc = 600;
  const frames = makeFrames(3, cc, 6);
  const built = buildV2({
    minor: 3,
    channelCount: cc,
    frames,
    ranges: ranges.slice(0, 255),
    variableHeaders: [
      { code: 'mf', data: text('song.mp3') },
      { code: 'SR', data: encodeRanges(ranges), extended: true },
    ],
  });
  const f = await openFseq(memoryAccess(built.bytes), nodeDecoder);
  assert.equal(f.info.version, '2.3');
  assert.equal(f.info.sparseRanges.length, 300);
  assert.deepEqual(f.info.sparseRanges, ranges);
  assert.deepEqual(f.info.embedded, [], 'SR is not an embedded blob');
  assert.equal(f.info.mediaFile, 'song.mp3');
  assert.equal(f.storedOffset(2990), 598);
  assert.equal(f.storedOffset(2991), 599);
  assert.equal(f.storedOffset(2992), -1);
  same(await f.readFrame(2), frames[2]);

  // An SR table that does not add up to the channel count is ignored.
  const bad = ranges.slice();
  bad[299] = { start: 2990, count: 3 };
  const built2 = buildV2({
    minor: 3,
    channelCount: cc,
    frames,
    ranges: ranges.slice(0, 255),
    variableHeaders: [{ code: 'SR', data: encodeRanges(bad), extended: true }],
  });
  const f2 = await openFseq(memoryAccess(built2.bytes), nodeDecoder);
  assert.equal(f2.info.sparseRanges.length, 255);
  assert.equal(f2.storedOffset(2990), -1);
});

test('wrapped one-byte range count is recovered from the header length field', async () => {
  const ranges = manyRanges(300);
  const cc = 600;
  const frames = makeFrames(2, cc, 7);
  for (const compression of ['none', 'zstd'] as const) {
    const built = buildV2({ minor: 2, channelCount: cc, frames, ranges, compression, blockFrames: [2] });
    assert.equal(built.bytes[22], 300 & 0xff);
    const f = await openFseq(memoryAccess(built.bytes), nodeDecoder);
    assert.equal(f.info.sparseRanges.length, 300, compression);
    assert.equal(f.storedOffset(2991), 599);
    same(await f.readFrame(1), frames[1]);
  }
  // Not taken when the ranges do not add up to the channel count.
  const built = buildV2({ minor: 2, channelCount: cc + 1, frames: makeFrames(2, cc + 1), ranges });
  const f = await openFseq(memoryAccess(built.bytes), nodeDecoder);
  assert.equal(f.info.sparseRanges.length, 300 & 0xff);
});

test('decoded blocks are cached by bytes, and a block over the budget is still served', async () => {
  const cc = 100;
  const frames = makeFrames(40, cc, 11);
  const built = buildV2({ minor: 2, channelCount: cc, frames, compression: 'zstd', blockFrames: [10, 10, 10, 10] });
  const block = 10 * cc;

  const big = spy(nodeDecoder);
  const f1 = await openFseq(memoryAccess(built.bytes), big.decoder);
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < 40; i++) await f1.readFrame(i);
  assert.equal(big.calls.length, 4, 'default budget holds all four blocks');

  const small = spy(nodeDecoder);
  const f2 = await openFseq(memoryAccess(built.bytes), small.decoder, { cacheBytes: 2 * block });
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < 40; i++) await f2.readFrame(i);
  assert.equal(small.calls.length, 8, 'a two-block budget re-decodes on the second pass');

  const tiny = spy(nodeDecoder);
  const f3 = await openFseq(memoryAccess(built.bytes), tiny.decoder, { cacheBytes: 1 });
  for (let i = 0; i < 10; i++) same(await f3.readFrame(i), frames[i]);
  assert.equal(tiny.calls.length, 1, 'the block just decoded is kept even when over budget');

  // concurrent reads of one block share a single decode
  const conc = spy(nodeDecoder);
  const f4 = await openFseq(memoryAccess(built.bytes), conc.decoder);
  await Promise.all([20, 21, 22, 23].map((i) => f4.readFrame(i)));
  assert.equal(conc.calls.length, 1);
});

test('the default block budget holds 2 s of frames, within 64 MB to 256 MB', () => {
  const MB = 1024 * 1024;
  assert.equal(defaultCacheBytes(10_000, 25), 64 * MB, 'a small show: the 64 MB floor');
  // The 500k fake show: 1,512,700 channels a frame, 80 frames in 2 s.
  assert.equal(defaultCacheBytes(1_512_700, 25), 80 * 1_512_700);
  assert.equal(defaultCacheBytes(1_512_700, 50), 64 * MB, '40 frames of it fit under the floor');
  assert.equal(defaultCacheBytes(4_000_000, 25), 256 * MB, 'the ceiling');
  assert.equal(defaultCacheBytes(1_000_000, 0), 64 * MB, 'no step time reads as 50 ms');
});

test('a read its keep gives up on is abandoned after its bytes are read and before its block is decoded', async () => {
  const cc = 100;
  const frames = makeFrames(40, cc, 5);
  const built = buildV2({ minor: 2, channelCount: cc, frames, compression: 'zstd', blockFrames: [10, 10, 10, 10] });
  const s = spy(nodeDecoder);
  const acc = memoryAccess(built.bytes);
  const f = await openFseq(acc, s.decoder);
  const readsBefore = acc.reads.length;
  let asked = 0;
  await assert.rejects(
    f.readFrame(15, () => {
      asked++;
      assert.equal(acc.reads.length, readsBefore + 1, 'asked once the block is read');
      return false;
    }),
    ReadAbandoned,
  );
  assert.equal(asked, 1);
  assert.equal(s.calls.length, 0, 'never decoded');
  // Not cached as failed: the next read decodes it.
  same(await f.readFrame(15), frames[15]);
  assert.equal(s.calls.length, 1);
  // Kept: decoded as usual, and a cached block is not asked again.
  same(await f.readFrame(25, () => true), frames[25]);
  asked = 0;
  same(
    await f.readFrame(26, () => {
      asked++;
      return false;
    }),
    frames[26],
  );
  assert.equal(asked, 0, 'a cached block has nothing to decode');
  assert.equal(s.calls.length, 2);
});

test('a block two reads share is abandoned only when neither needs it', async () => {
  const cc = 50;
  const frames = makeFrames(20, cc, 9);
  const built = buildV2({ minor: 2, channelCount: cc, frames, compression: 'zstd', blockFrames: [10, 10] });
  const s = spy(nodeDecoder);
  const f = await openFseq(memoryAccess(built.bytes), s.decoder);
  // One stale, one live: decoded once, and both get their frame.
  const [a, b] = await Promise.all([f.readFrame(12, () => false), f.readFrame(13, () => true)]);
  same(a, frames[12]);
  same(b, frames[13]);
  assert.equal(s.calls.length, 1);
  // One stale, one with no keep (always kept).
  const f2 = await openFseq(memoryAccess(built.bytes), s.decoder);
  const [c, d] = await Promise.all([f2.readFrame(2, () => false), f2.readFrame(3)]);
  same(c, frames[2]);
  same(d, frames[3]);
  // Both stale: neither decoded.
  const f3 = await openFseq(memoryAccess(built.bytes), s.decoder);
  const calls = s.calls.length;
  const both = await Promise.allSettled([f3.readFrame(2, () => false), f3.readFrame(3, () => false)]);
  assert.ok(both.every((r) => r.status === 'rejected' && r.reason instanceof ReadAbandoned));
  assert.equal(s.calls.length, calls);
});

test('an uncompressed sequence never asks keep: there is nothing to decode', async () => {
  const frames = makeFrames(4, 6);
  const f = await openFseq(memoryAccess(buildV2({ channelCount: 6, frames }).bytes), nodeDecoder);
  same(await f.readFrame(2, () => false), frames[2]);
});

test('a decoder that fails is not cached and the error reaches the caller', async () => {
  const frames = makeFrames(12, 4);
  const built = buildV2({ minor: 2, channelCount: 4, frames, compression: 'zstd', blockFrames: [10, 2] });
  let fail = true;
  const f = await openFseq(memoryAccess(built.bytes), (c, raw, kind) => {
    if (fail) throw new Error('boom');
    return nodeDecoder(c, raw, kind);
  });
  await assert.rejects(f.readFrame(0), /boom/);
  fail = false;
  same(await f.readFrame(0), frames[0]);
});

test('a decoder returning the wrong size is cut or zero-padded to the raw size', async () => {
  const frames = makeFrames(10, 4);
  const built = buildV2({ minor: 2, channelCount: 4, frames, compression: 'zstd', blockFrames: [10] });
  const short = await openFseq(memoryAccess(built.bytes), (c, raw, kind) => (nodeDecoder(c, raw, kind) as Uint8Array).slice(0, 8));
  same(await short.readFrame(1), frames[1]);
  same(await short.readFrame(2), new Uint8Array(4));
  const long = await openFseq(memoryAccess(built.bytes), (c, raw, kind) => concat([nodeDecoder(c, raw, kind) as Uint8Array, new Uint8Array(50).fill(9)]));
  same(await long.readFrame(9), frames[9]);
});

test('rejects files that are not fseq', async () => {
  await assert.rejects(openFseq(memoryAccess(new Uint8Array(4)), nodeDecoder), /header needs 8 bytes/);
  await assert.rejects(openFseq(memoryAccess(text('XSEQ0000000000000000000000000000')), nodeDecoder), /bad identifier/);
  const v3 = buildV2({ channelCount: 3, frames: makeFrames(1, 3) }).bytes.slice();
  v3[7] = 3;
  await assert.rejects(openFseq(memoryAccess(v3), nodeDecoder), /unknown fseq version 3/);
});

test('openFileAccess and prepare on a synthetic zstd sequence', async (t) => {
  const tmp = path.join(PROJECT_ROOT, 'local', `.fseq-test-${process.pid}`);
  fs.mkdirSync(tmp, { recursive: true });
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cc = 12;
  const frames = makeFrames(23, cc, 13);
  const ranges: SparseRange[] = [
    { start: 0, count: 6 },
    { start: 9, count: 6 },
  ];
  const blobs = {
    XR: '<?xml version="1.0"?><xrgb><models><model name="a"/></models></xrgb>',
    XN: '<Networks><Controller Name="c"/></Networks>',
    XS: '<xsequence><head/></xsequence>',
  };
  const built = buildV2({
    minor: 2,
    channelCount: cc,
    frames,
    ranges,
    compression: 'zstd',
    blockFrames: [10, 13],
    variableHeaders: [
      { code: 'mf', data: text('/x/song.mp3') },
      { code: 'sp', data: text('xLights test') },
      { code: 'XR', data: zlib.zstdCompressSync(Buffer.from(blobs.XR)), extended: true },
      { code: 'XN', data: zlib.zstdCompressSync(Buffer.from(blobs.XN)), extended: true },
      { code: 'XS', data: zlib.zstdCompressSync(Buffer.from(blobs.XS)), extended: true },
    ],
  });
  const input = path.join(tmp, 'in.fseq');
  fs.writeFileSync(input, built.bytes);
  const out = path.join(tmp, 'out');
  const result = await prepare(input, out);
  assert.deepEqual(
    result.files.map((f) => path.basename(f.path)),
    ['sequence.fseq', 'xlights_rgbeffects.xml', 'xlights_networks.xml', 'sequence.xsq'],
  );
  assert.equal(fs.readFileSync(path.join(out, 'xlights_rgbeffects.xml'), 'utf8'), blobs.XR);
  assert.equal(fs.readFileSync(path.join(out, 'xlights_networks.xml'), 'utf8'), blobs.XN);
  assert.equal(fs.readFileSync(path.join(out, 'sequence.xsq'), 'utf8'), blobs.XS);

  const acc = await openFileAccess(path.join(out, 'sequence.fseq'));
  try {
    const copy = await openFseq(acc, nodeDecoder);
    assert.equal(copy.info.version, '2.0');
    assert.equal(copy.info.compression, 'none');
    assert.deepEqual(copy.info.sparseRanges, ranges);
    assert.equal(copy.info.mediaFile, '/x/song.mp3');
    assert.equal(copy.info.source, 'xLights test');
    assert.deepEqual(copy.info.embedded, []);
    // 32 + 2 ranges x 6 + 'mf' (4 + 12) + 'sp' (4 + 13) = 77, rounded up to 80
    assert.equal(acc.size, 80 + copy.info.frameCount * cc);
    const got = await readAll(copy);
    got.forEach((g, i) => same(g, frames[i], `frame ${i}`));
    const raw = fs.readFileSync(path.join(out, 'sequence.fseq'));
    assert.equal(raw.readBigUInt64LE(24), 0x0102030405060708n, 'unique id carried over');
  } finally {
    await acc.close();
  }

  // a symlink in place of an output is refused, and nothing is written through it
  const out2 = path.join(tmp, 'out2');
  fs.mkdirSync(out2);
  const victim = path.join(tmp, 'victim.txt');
  fs.writeFileSync(victim, 'keep');
  fs.symlinkSync(victim, path.join(out2, 'sequence.xsq'));
  await assert.rejects(prepare(input, out2), /symbolic link/);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'keep');
  assert.equal(fs.existsSync(path.join(out2, 'sequence.fseq')), false);

  // the input itself is never an output
  const selfDir = path.join(tmp, 'self');
  fs.mkdirSync(selfDir);
  fs.copyFileSync(input, path.join(selfDir, 'sequence.fseq'));
  await assert.rejects(prepare(path.join(selfDir, 'sequence.fseq'), selfDir), /it is the input file/);

  // more than 255 ranges cannot go in a v2.0 header
  const many = manyRanges(300);
  const manyIn = path.join(tmp, 'many.fseq');
  fs.writeFileSync(manyIn, buildV2({ minor: 2, channelCount: 600, frames: makeFrames(2, 600), ranges: many }).bytes);
  await assert.rejects(prepare(manyIn, path.join(tmp, 'out3')), /300 sparse ranges/);
});

// ---- the owner's show, when XLWV_SHOW names it ----

function listSequences(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'Backup' || e.name === 'RenderCache') continue;
      out.push(...listSequences(p));
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.fseq')) {
      out.push(p);
    }
  }
  return out.sort();
}

// An independent reading of the block table straight from the header bytes:
// skip zero-length entries, sum lengths from the data offset, and decode the
// whole block with node:zlib.
function directFrame(bytes: Buffer, frame: number): Buffer {
  const dataOffset = bytes.readUInt16LE(4);
  const cc = bytes.readUInt32LE(10);
  const frames = bytes.readUInt32LE(14);
  const comp = bytes[20] & 0xf;
  if (comp === 0) return bytes.subarray(dataOffset + frame * cc, dataOffset + (frame + 1) * cc);
  const numBlocks = ((bytes[20] & 0xf0) << 4) | bytes[21];
  const blocks: { first: number; offset: number; length: number }[] = [];
  let off = dataOffset;
  for (let i = 0; i < numBlocks; i++) {
    const first = bytes.readUInt32LE(32 + i * 8);
    const length = bytes.readUInt32LE(36 + i * 8);
    if (length === 0) continue;
    blocks.push({ first, offset: off, length });
    off += length;
  }
  let b = blocks.length - 1;
  while (blocks[b].first > frame) b--;
  const blk = blocks[b];
  const end = b + 1 < blocks.length ? blocks[b + 1].first : frames;
  const data = bytes.subarray(blk.offset, blk.offset + blk.length);
  const raw = comp === 1 ? zlib.zstdDecompressSync(data) : zlib.inflateSync(data);
  assert.equal(raw.length, (end - blk.first) * cc, 'block decodes to frames x channels');
  return raw.subarray((frame - blk.first) * cc, (frame - blk.first + 1) * cc);
}

test('real show: every sequence opens, frames match a direct decode, embedded XML parses', async (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  const files = listSequences(path.join(show, 'Sequences'));
  assert.ok(files.length > 0, 'found sequences');
  let withXml = 0;
  for (const file of files) {
    const name = path.relative(show, file);
    const bytes = fs.readFileSync(file);
    const acc = await openFileAccess(file);
    try {
      const f = await openFseq(acc, nodeDecoder);
      const i = f.info;
      assert.match(i.version, /^2\.[0-3]$/, name);
      assert.ok(i.channelCount > 0 && i.channelCount < 1 << 24, `${name} channels ${i.channelCount}`);
      assert.ok(i.frameCount > 0, `${name} frames`);
      assert.ok(i.stepMs > 0 && i.stepMs <= 255, `${name} step`);
      if (i.sparseRanges.length) {
        assert.equal(i.sparseRanges.reduce((s, r) => s + r.count, 0), i.channelCount, `${name} ranges add up`);
      }
      if (i.compression !== 'none') {
        assert.equal(i.framesPerBlock.reduce((s, n) => s + n, 0), i.frameCount, `${name} blocks cover every frame`);
      }
      for (const n of [0, Math.floor(i.frameCount / 2), i.frameCount - 1]) {
        same(await f.readFrame(n), directFrame(bytes, n), `${name} frame ${n}`);
      }
      const codes = ['XR', 'XN', 'XS'];
      const roots = { XR: 'xrgb', XN: 'Networks', XS: 'xsequence' } as Record<string, string>;
      let found = 0;
      for (const code of codes) {
        const blob = await f.readEmbedded(code);
        if (!blob) continue;
        found++;
        const xml = new TextDecoder().decode(decompressEmbedded(blob));
        assert.equal(parseXml(xml).name, roots[code], `${name} ${code} root`);
      }
      if (found === 3) withXml++;
    } finally {
      await acc.close();
    }
  }
  t.diagnostic(`${files.length} sequences checked, ${withXml} with XR, XN and XS`);
});

// An independent reading of a v2 header straight from the bytes (fewer than
// 256 sparse ranges): version, counts, the whole block table and the ranges.
function directHeader(bytes: Buffer): {
  version: string;
  channelCount: number;
  frameCount: number;
  stepMs: number;
  comp: number;
  table: { first: number; length: number }[];
  ranges: SparseRange[];
} {
  const numBlocks = ((bytes[20] & 0xf0) << 4) | bytes[21];
  const table: { first: number; length: number }[] = [];
  for (let i = 0; i < numBlocks; i++) table.push({ first: bytes.readUInt32LE(32 + i * 8), length: bytes.readUInt32LE(36 + i * 8) });
  const ranges: SparseRange[] = [];
  const at = 32 + numBlocks * 8;
  for (let i = 0; i < bytes[22]; i++) {
    ranges.push({ start: bytes.readUIntLE(at + i * 6, 3), count: bytes.readUIntLE(at + i * 6 + 3, 3) });
  }
  return {
    version: `${bytes[7]}.${bytes[6]}`,
    channelCount: bytes.readUInt32LE(10),
    frameCount: bytes.readUInt32LE(14),
    stepMs: bytes[18],
    comp: bytes[20] & 0xf,
    table,
    ranges,
  };
}

// The first sequence (in path order) that is zstd-compressed, stores more than
// one channel range and carries the three embedded layout files: prepare's full path.
async function prepareCandidate(show: string): Promise<string | undefined> {
  for (const file of listSequences(path.join(show, 'Sequences'))) {
    const h = directHeader(fs.readFileSync(file).subarray(0, 64 * 1024));
    if (h.comp !== 1 || h.ranges.length < 2) continue;
    const acc = await openFileAccess(file);
    try {
      const codes = (await openFseq(acc, nodeDecoder)).info.embedded.map((e) => e.code);
      if (['XR', 'XN', 'XS'].every((c) => codes.includes(c))) return file;
    } finally {
      await acc.close();
    }
  }
  return undefined;
}

test('real show: prepare a sequence and compare the copy', async (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  const input = await prepareCandidate(show);
  assert.ok(input, 'a zstd sequence with sparse ranges and an embedded layout');
  const outDir = path.join(PROJECT_ROOT, 'local', 'prepare-check');
  const result = await prepare(input, outDir);
  for (const f of result.files) t.diagnostic(`wrote ${path.relative(PROJECT_ROOT, f.path)} (${f.bytes} bytes)`);
  assert.deepEqual(
    result.files.map((f) => path.basename(f.path)),
    ['sequence.fseq', 'xlights_rgbeffects.xml', 'xlights_networks.xml', 'sequence.xsq'],
  );

  const a = await openFileAccess(input);
  const b = await openFileAccess(path.join(outDir, 'sequence.fseq'));
  try {
    const orig = await openFseq(a, nodeDecoder);
    const copy = await openFseq(b, nodeDecoder);
    // the header as read straight from the original's bytes
    const h = directHeader(fs.readFileSync(input));
    t.diagnostic(`v${h.version}, ${h.channelCount} channels, ${h.frameCount} frames, ${h.stepMs} ms, ${h.table.length} table entries, ${h.ranges.length} ranges`);
    assert.equal(orig.info.version, h.version);
    assert.equal(orig.info.channelCount, h.channelCount);
    assert.equal(orig.info.frameCount, h.frameCount);
    assert.equal(orig.info.stepMs, h.stepMs);
    assert.equal(orig.info.compression, 'zstd');
    // unfilled table entries (length 0) are skipped; each block runs to the next one's first frame
    const filled = h.table.filter((e) => e.length > 0);
    assert.deepEqual(
      orig.info.framesPerBlock,
      filled.map((e, i) => (i + 1 < filled.length ? filled[i + 1].first : h.frameCount) - e.first),
    );
    assert.deepEqual(orig.info.sparseRanges, h.ranges);
    assert.equal(h.ranges.reduce((s, r) => s + r.count, 0), h.channelCount, 'the ranges add up to the channel count');
    assert.equal(copy.info.version, '2.0');
    assert.equal(copy.info.compression, 'none');
    assert.deepEqual(copy.info.sparseRanges, orig.info.sparseRanges);
    assert.equal(copy.info.channelCount, orig.info.channelCount);
    assert.equal(copy.info.frameCount, orig.info.frameCount);
    assert.equal(copy.info.stepMs, orig.info.stepMs);
    assert.equal(copy.info.mediaFile, orig.info.mediaFile);
    assert.equal(copy.info.source, orig.info.source);
    assert.deepEqual(copy.info.embedded, []);
    // Each range's first and last channel map to consecutive stored offsets; the
    // channel before and after a range is unstored unless another range holds it.
    const checks: [number, number][] = [];
    const inRange = (c: number): boolean => h.ranges.some((r) => c >= r.start && c < r.start + r.count);
    let stored = 0;
    for (const r of h.ranges) {
      checks.push([r.start, stored], [r.start + r.count - 1, stored + r.count - 1]);
      if (r.start > 0 && !inRange(r.start - 1)) checks.push([r.start - 1, -1]);
      if (!inRange(r.start + r.count)) checks.push([r.start + r.count, -1]);
      stored += r.count;
    }
    for (const [abs, idx] of checks) {
      assert.equal(orig.storedOffset(abs), idx, `storedOffset(${abs})`);
      assert.equal(copy.storedOffset(abs), idx, `copy storedOffset(${abs})`);
    }
    const last = h.frameCount - 1;
    for (const n of [0, Math.floor(h.frameCount / 2), last]) {
      same(await copy.readFrame(n), await orig.readFrame(n), `frame ${n}`);
    }
    // and through the browser path: an uncompressed copy needs no decoder at all
    const viaBlob = await openFseq(browserFileAccess(new Blob([fs.readFileSync(path.join(outDir, 'sequence.fseq'))])), browserDecoder);
    same(await viaBlob.readFrame(last), await orig.readFrame(last));
    // and the original's frames match a decode that does not use src/core/fseq.ts
    same(await orig.readFrame(last), directFrame(fs.readFileSync(input), last), 'last frame, direct decode');
  } finally {
    await a.close();
    await b.close();
  }
  for (const name of ['xlights_rgbeffects.xml', 'xlights_networks.xml', 'sequence.xsq']) {
    parseXml(fs.readFileSync(path.join(outDir, name), 'utf8'));
  }
});
