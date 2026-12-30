// A crafted .fseq block or embedded file that decodes to far more than its
// size allows is refused by every decoder, before or while it is decoded, and
// memory stays near the limit. The frames are built by hand (RFC 8878 3.1.1):
// a few bytes of header declaring hundreds of MiB, or RLE blocks (Block_Type 1)
// that each repeat one byte 128 KiB times from 4 bytes of input.
//
// The memory checks read the process's peak resident size, so they run first
// and nothing here allocates much before them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { once } from 'node:events';
import v8 from 'node:v8';
import vm from 'node:vm';
import { Worker } from 'node:worker_threads';
import { decodeZstdBlock, decompressEmbedded, zstdBlockDecoder } from '../src/web/zstd.ts';
import { decompressEmbedded as nodeDecompressEmbedded, nodeDecoder } from '../src/node/decoder.ts';
import { blockLimit, EMBEDDED_LIMIT, MAX_BLOCK_BYTES, MAX_CHANNELS, MAX_FRAMES } from '../src/core/decode-limit.ts';
import { openFseq } from '../src/core/fseq.ts';
import { memoryAccess } from './fixtures/make.ts';
import { asyncDecoder } from '../tools/live-engine.ts';
import type { EngineIn, EngineOut } from '../tools/live-engine.ts';

const KiB = 1024;
const MiB = 1024 * KiB;
const VALUE = 0x5a;

function le(n: number, bytes: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < bytes; i++) out.push(Math.floor(n / 2 ** (8 * i)) & 255);
  return out;
}

// One zstd frame of RLE blocks repeating VALUE `total` times. With `declared`,
// a single-segment header whose 4-byte Frame_Content_Size says so; without, a
// window of 2^windowLog and no size, as a streaming writer leaves it. With
// `declaredZero`, a windowed header that declares 0 (which fzstd reads as
// "unknown"). blockMax 128 KiB is the most native zstd takes per block.
function rleFrame(o: { total: number; declared?: number; declaredZero?: boolean; windowLog?: number; blockMax?: number }): Uint8Array {
  const out: number[] = [0x28, 0xb5, 0x2f, 0xfd];
  if (o.declared !== undefined) out.push(0xa0, ...le(o.declared, 4));
  else if (o.declaredZero) out.push(0x80, ((o.windowLog ?? 20) - 10) << 3, 0, 0, 0, 0);
  else out.push(0x00, ((o.windowLog ?? 20) - 10) << 3);
  const max = o.blockMax ?? 128 * KiB;
  let left = o.total;
  do {
    const n = Math.min(left, max);
    left -= n;
    const h = (left === 0 ? 1 : 0) | (1 << 1) | (n << 3);
    out.push(h & 255, (h >> 8) & 255, (h >> 16) & 255, VALUE);
  } while (left > 0);
  return Uint8Array.from(out);
}

// Growth of the process's peak resident size across fn, in MiB.
async function peakGrowth(fn: () => unknown): Promise<number> {
  const before = process.resourceUsage().maxRSS;
  await fn();
  return (process.resourceUsage().maxRSS - before) / 1024;
}

// A v2 zstd .fseq of `channels` channels, one frame per block, at 25 ms.
function fseqOf(channels: number, blocks: Uint8Array[]): Buffer {
  const headerLen = 32 + blocks.length * 8;
  const h = Buffer.alloc(headerLen);
  h.write('PSEQ', 0, 'latin1');
  h.writeUInt16LE(headerLen, 4);
  h[6] = 2;
  h[7] = 2;
  h.writeUInt16LE(headerLen, 8);
  h.writeUInt32LE(channels, 10);
  h.writeUInt32LE(blocks.length, 14);
  h[18] = 25;
  h[20] = 1 | ((blocks.length >> 4) & 0xf0);
  h[21] = blocks.length & 0xff;
  blocks.forEach((b, i) => {
    h.writeUInt32LE(i, 32 + i * 8);
    h.writeUInt32LE(b.length, 36 + i * 8);
  });
  return Buffer.concat([h, ...blocks]);
}

// A v2 zstd .fseq with the header's channel and frame counts as given and
// one block of `framesInBlock` frames holding `block`.
function claimOf(channels: number, frames: number, framesInBlock: number, block: Uint8Array): Buffer {
  const headerLen = 32 + 2 * 8;
  const h = Buffer.alloc(headerLen);
  h.write('PSEQ', 0, 'latin1');
  h.writeUInt16LE(headerLen, 4);
  h[6] = 2;
  h[7] = 2;
  h.writeUInt16LE(headerLen, 8);
  h.writeUInt32LE(channels, 10);
  h.writeUInt32LE(frames, 14);
  h[18] = 25;
  h[20] = 1;
  h[21] = 2;
  h.writeUInt32LE(0, 32);
  h.writeUInt32LE(block.length, 36);
  h.writeUInt32LE(framesInBlock, 40);
  h.writeUInt32LE(0, 44);
  return Buffer.concat([h, block]);
}

const BOMB = rleFrame({ total: 256 * MiB }); // 8 KiB in, 256 MiB out, no declared size

// The limits scale with the block's raw size, which comes from the header:
// one that claims a huge channel count, or blocks of many frames of a large
// one, is refused when the file opens, by every decoder, before a block is
// read. The reviewer's two cases: 75 million channels in a 20-frame block
// declaring 1.5e9 bytes, and 50 million in a 40-frame block of 2 GiB with no
// declared size; and 40 frames of MAX_CHANNELS in one block.
test('a header claiming more than MAX_CHANNELS, or blocks past MAX_BLOCK_BYTES, is refused at open, by every decoder', async (t) => {
  const files: [string, Buffer, RegExp][] = [
    ['declared 1.5e9', claimOf(75_000_000, 20, 20, rleFrame({ total: 2 * MiB, declared: 1_500_000_000 })), new RegExp(`75000000 channels, more than the ${MAX_CHANNELS} this viewer reads`)],
    ['2 GiB undeclared', claimOf(50_000_000, 40, 40, rleFrame({ total: 2 * 1024 * MiB })), new RegExp(`50000000 channels, more than the ${MAX_CHANNELS}`)],
    ['40 frames of MAX_CHANNELS', claimOf(MAX_CHANNELS, 40, 40, rleFrame({ total: 2 * 1024 * MiB })), new RegExp(`${40 * MAX_CHANNELS}-byte blocks, more than the ${MAX_BLOCK_BYTES}`)],
  ];
  for (const [name, file, why] of files) {
    for (const [dname, decoder] of [
      ['page', zstdBlockDecoder],
      ['node', nodeDecoder],
      ['engine', asyncDecoder],
    ] as const) {
      const grew = await peakGrowth(async () => {
        await assert.rejects(
          async () => {
            const f = await openFseq(memoryAccess(file), decoder);
            await f.readFrame(0);
          },
          why,
          `${name}, ${dname}`,
        );
      });
      t.diagnostic(`${name}, ${dname}: peak grew ${grew.toFixed(1)} MiB`);
      assert.ok(grew < 48, `${name}, ${dname}: peak grew ${grew.toFixed(0)} MiB`);
    }
  }
  // Too many channels in an uncompressed file too; a block right at the cap opens.
  const plain = claimOf(MAX_CHANNELS + 1, 1, 1, new Uint8Array(0));
  plain[20] = 0;
  plain[21] = 0;
  await assert.rejects(() => openFseq(memoryAccess(plain), nodeDecoder), /channels, more than/);
  const at = await openFseq(memoryAccess(claimOf(MAX_CHANNELS, 32, 32, rleFrame({ total: 10 }))), nodeDecoder);
  assert.deepEqual(at.info.framesPerBlock, [32]);
});

test('a block with no declared size that runs on is cut off at its limit: fzstd', async (t) => {
  for (const [name, frame] of [
    ['no size', BOMB],
    ['declares 0', rleFrame({ total: 256 * MiB, declaredZero: true })],
  ] as const) {
    const grew = await peakGrowth(() => assert.throws(() => decodeZstdBlock(frame, 1000), /more than/, name));
    t.diagnostic(`${name}: peak grew ${grew.toFixed(1)} MiB`);
    assert.ok(grew < 48, `${name}: peak grew ${grew.toFixed(0)} MiB`);
  }
});

test('the same block is cut off by native zstd', async (t) => {
  const grew = await peakGrowth(() => assert.throws(() => nodeDecoder(BOMB, 1000, 'zstd'), /more than/));
  t.diagnostic(`peak grew ${grew.toFixed(1)} MiB`);
  assert.ok(grew < 48, `peak grew ${grew.toFixed(0)} MiB`);
});

test('the engine refuses it in its worker, says why, and sends none of it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-limit-'));
  const file = path.join(dir, 'Crafted.fseq');
  // One frame of 1000 channels in one block: the block's raw size is 1000.
  fs.writeFileSync(file, fseqOf(1000, [BOMB]));
  const sock = dgram.createSocket('udp4');
  const got: Buffer[] = [];
  sock.on('message', (m) => got.push(m));
  await new Promise<void>((r) => sock.bind({ address: '127.0.0.1', port: 0 }, () => r()));
  const worker = new Worker(new URL('../tools/live-engine.ts', import.meta.url));
  const out: EngineOut[] = [];
  worker.on('message', (m: EngineOut) => out.push(m));
  const post = (m: EngineIn): void => worker.postMessage(m);
  const now = (): number => Number(process.hrtime.bigint()) / 1e6;
  try {
    const grew = await peakGrowth(async () => {
      post({
        type: 'config',
        targets: [{ controller: 'Tree DDP', ip: '192.0.2.10', start1: 1, channels: 1000, offset: 0, channelsPerPacket: 1000 }],
        override: { host: '127.0.0.1', port: sock.address().port },
        watchdogMs: 2000,
      });
      post({ type: 'sequence', file, load: 1 });
      post({ type: 'start' });
      for (let i = 0; i < 20 && !out.some((m) => m.type === 'sequence' && m.problem); i++) {
        post({ type: 'sample', epoch: 1, playing: false, rate: 1, t: 0, at: i * 100, recvAt: now(), offsetMs: 0 });
        await new Promise((r) => setTimeout(r, 100));
      }
    });
    const problem = out.find((m) => m.type === 'sequence' && m.problem);
    assert.ok(problem && problem.type === 'sequence', `a problem was posted: ${JSON.stringify(out.map((m) => m.type))}`);
    assert.match(problem.problem ?? '', /^Reading the sequence failed: .*more than/);
    assert.ok(!got.some((p) => p.subarray(10).includes(VALUE)), 'no byte of the crafted block reached the receiver');
    t.diagnostic(`${got.length} packets, peak grew ${grew.toFixed(1)} MiB`);
    assert.ok(grew < 48, `peak grew ${grew.toFixed(0)} MiB`);
  } finally {
    await worker.terminate();
    sock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a frame declaring far more than its block is refused: fzstd', () => {
  const frame = rleFrame({ total: 1000, declared: 512 * MiB });
  const held = process.memoryUsage().arrayBuffers;
  let result: Uint8Array | undefined;
  assert.throws(() => {
    result = decodeZstdBlock(frame, 1000);
  }, /more than/);
  assert.equal(result, undefined);
  assert.ok(process.memoryUsage().arrayBuffers - held < 16 * MiB, 'nothing large is held');
});

test('frames that each declare a little are refused on their sum: fzstd', () => {
  const one = rleFrame({ total: 1000, declared: MiB });
  const many = new Uint8Array(one.length * 200);
  for (let i = 0; i < 200; i++) many.set(one, i * one.length);
  assert.throws(() => decodeZstdBlock(many, MiB), /more than/);
});

test('a window larger than the limit allows is refused: fzstd and native', () => {
  const frame = rleFrame({ total: 1000, windowLog: 30 });
  assert.throws(() => decodeZstdBlock(frame, 1000), /more than/);
  assert.throws(() => nodeDecoder(frame, 1000, 'zstd'), /more than/);
});

test('up to the limit decodes and is cut to the raw size; one byte past is refused', async () => {
  const raw = 1000;
  const limit = blockLimit(raw);
  const want = Buffer.alloc(raw, VALUE);
  const shapes: [string, (n: number) => Uint8Array, (c: Uint8Array) => Uint8Array | Promise<Uint8Array>][] = [
    ['fzstd, declared', (n) => rleFrame({ total: n, declared: n, blockMax: (1 << 21) - 1 }), (c) => decodeZstdBlock(c, raw)],
    ['fzstd, undeclared', (n) => rleFrame({ total: n }), (c) => decodeZstdBlock(c, raw)],
    ['native', (n) => rleFrame({ total: n }), (c) => nodeDecoder(c, raw, 'zstd')],
    ['page decoder', (n) => rleFrame({ total: n }), (c) => zstdBlockDecoder(c, raw, 'zstd')],
  ];
  for (const [name, make, decode] of shapes) {
    assert.ok(Buffer.from(await decode(make(limit))).equals(want), `${name}: at the limit`);
    await assert.rejects(async () => decode(make(limit + 1)), /more than/, `${name}: one past`);
  }
});

test('embedded files stop at their own limit', () => {
  const over = rleFrame({ total: EMBEDDED_LIMIT + 1 });
  assert.throws(() => decompressEmbedded(over), /more than/, 'fzstd, undeclared');
  assert.throws(() => decompressEmbedded(rleFrame({ total: 10, declared: EMBEDDED_LIMIT + 1 })), /more than/, 'fzstd, declared');
  assert.throws(() => nodeDecompressEmbedded(over), /more than/, 'native');
  const at = rleFrame({ total: 1000 });
  assert.equal(decompressEmbedded(at).length, 1000);
  assert.equal(nodeDecompressEmbedded(at).length, 1000);
});

test('a zlib block that runs on is cut off by native zlib', async () => {
  const d = zlib.createDeflate();
  const parts: Buffer[] = [];
  d.on('data', (c: Buffer) => parts.push(c));
  const chunk = Buffer.alloc(MiB);
  for (let i = 0; i < 64; i++) d.write(chunk);
  d.end();
  await once(d, 'end');
  const bomb = Buffer.concat(parts);
  assert.throws(() => nodeDecoder(bomb, 1000, 'zlib'), /more than/);
  const fine = zlib.deflateSync(Buffer.alloc(1000, VALUE));
  assert.ok(Buffer.from(await nodeDecoder(fine, 1000, 'zlib')).equals(Buffer.alloc(1000, VALUE)));
});

// The block cache counts a block as its raw size, so a block that decodes long
// must not keep the whole decode alive behind a view of its first rawSize bytes.
test('blocks that decode long, all held in the block cache, hold only their raw size', async (t) => {
  v8.setFlagsFromString('--expose-gc');
  const collect = vm.runInNewContext('gc') as () => void;
  // V8 frees an ArrayBuffer's memory on a sweeper thread after the collection
  // finds it dead; a few turns let that finish before the count is read.
  const gc = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) {
      collect();
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const channels = 16;
  const block = rleFrame({ total: blockLimit(channels), declared: blockLimit(channels) });
  const file = fseqOf(channels, Array.from({ length: 300 }, () => block));
  for (const [name, decoder] of [
    ['page', zstdBlockDecoder],
    ['node', nodeDecoder],
    ['engine', asyncDecoder],
  ] as const) {
    await gc();
    const before = process.memoryUsage().arrayBuffers;
    const f = await openFseq(memoryAccess(file), decoder);
    for (let k = 0; k < f.info.frameCount; k++) assert.ok(Buffer.from(await f.readFrame(k)).equals(Buffer.alloc(channels, VALUE)));
    await gc();
    const held = (process.memoryUsage().arrayBuffers - before) / MiB;
    t.diagnostic(`${name}: 300 blocks of ${blockLimit(channels)} bytes read, ${held.toFixed(1)} MiB held`);
    assert.ok(held < 16, `${name}: ${held.toFixed(0)} MiB held`);
    assert.equal(f.info.frameCount, 300);
  }
});

// The three below allocate hundreds of MiB (a level 22 compressor, 128 MiB of
// windows, blocks of 66 MiB in the file), so they come after every peak-memory
// check.

// xLights' serial writer (FSEQFile.cpp ZSTD_initCStream) gives no size, so a
// level 20-22 block carries the level's 32-128 MiB window however small it is.
test('a small block from a streaming writer at level 22 (a 128 MiB window) decodes: fzstd and native', async () => {
  const raw = Buffer.alloc(77_010);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7) & 255;
  const z = zlib.createZstdCompress({ params: { [zlib.constants.ZSTD_c_compressionLevel]: 22 } });
  const parts: Buffer[] = [];
  z.on('data', (c: Buffer) => parts.push(c));
  z.end(raw);
  await once(z, 'end');
  const block = new Uint8Array(Buffer.concat(parts));
  assert.equal(block[4] >> 5, 0, 'no size, not single-segment');
  assert.equal(10 + (block[5] >> 3), 27, 'a 2^27 window');
  assert.ok(Buffer.from(decodeZstdBlock(block, raw.length)).equals(raw), 'fzstd');
  assert.ok(Buffer.from(nodeDecoder(block, raw.length, 'zstd') as Uint8Array).equals(raw), 'native');
  assert.ok(Buffer.from(await asyncDecoder(block, raw.length, 'zstd')).equals(raw), 'engine');
});

// fzstd reads each frame of a stream in a nested call: thousands of empty
// frames with no size overflowed the page's stack, where native zstd read
// them in a millisecond. Both now refuse past MAX_FRAMES, alike.
test('a block of thousands of tiny frames is refused alike by fzstd and native; MAX_FRAMES of them decode', async () => {
  const one = Uint8Array.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 13 << 3, 0x01, 0x00, 0x00]); // 8 MiB window, one empty last raw block
  const frames = (n: number): Uint8Array => {
    const out = new Uint8Array(one.length * n);
    for (let i = 0; i < n; i++) out.set(one, i * one.length);
    return out;
  };
  const many = frames(8192);
  assert.throws(() => decodeZstdBlock(many, 100_000), /8192 zstd frames, more than the 64 allowed/, 'fzstd');
  assert.throws(() => nodeDecoder(many, 100_000, 'zstd'), /8192 zstd frames/, 'native');
  await assert.rejects(async () => asyncDecoder(many, 100_000, 'zstd'), /8192 zstd frames/, 'engine');
  // 64 such frames have windows adding up to 512 MiB, past the 128 MiB allowed.
  assert.throws(() => decodeZstdBlock(frames(MAX_FRAMES), 100_000), /more than/, 'windows add up');
  assert.throws(() => nodeDecoder(frames(MAX_FRAMES), 100_000, 'zstd'), /more than/, 'windows add up, native');
  // 16 of them come to 128 MiB: read as empty, as before, by both.
  assert.equal(decodeZstdBlock(frames(16), 1000).length, 1000);
  assert.equal((nodeDecoder(frames(16), 1000, 'zstd') as Uint8Array).length, 1000);
});

// What the header claims of a block's length in the file: 1.5 GB for one of
// 600 KB would be read, then copied to the page's worker.
test('a block far longer in the file than its frames could need is refused before it is read', async () => {
  const [channels, frames] = [300_000, 2];
  const block = rleFrame({ total: channels * frames });
  const longFile = async (length: number, table = true): Promise<{ read: number[]; frame: Promise<Uint8Array> }> => {
    const file = claimOf(channels, frames, frames, block);
    file.writeUInt32LE(length, 36);
    if (!table) file[21] = 0;
    const read: number[] = [];
    const access = {
      size: 48 + length,
      read: async (offset: number, n: number): Promise<Uint8Array> => {
        if (offset === 0) return file.subarray(0, n);
        read.push(n);
        return new Uint8Array(n);
      },
    };
    const f = await openFseq(access, (_, rawSize) => new Uint8Array(rawSize).fill(VALUE));
    return { read, frame: f.readFrame(0) };
  };
  const most = blockLimit(channels * frames) + EMBEDDED_LIMIT;
  for (const length of [1_500_000_000, most + 1]) {
    const { read, frame } = await longFile(length);
    await assert.rejects(frame, new RegExp(`600000-byte block takes ${length} bytes, more than the ${most} allowed for it: the .fseq is damaged`));
    assert.deepEqual(read, []);
  }
  // A file with no block table is one block up to its end, with whatever is
  // embedded there.
  for (const table of [true, false]) {
    const { read, frame } = await longFile(most, table);
    assert.equal((await frame)[0], VALUE);
    assert.deepEqual(read, [most]);
  }
});
