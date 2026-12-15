// fzstd (src/web/zstd.ts) against node:zlib's native zstd: synthetic frames of
// every shape a block can take, then, when XLWV_SHOW names a show folder, the
// first, middle and last block of every sequence and every embedded XR/XN/XS
// blob. Sequences are numbered in path order; no names are printed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { decompress } from 'fzstd';
import { decodeZstdBlock, declaredContentSize, decompressEmbedded, zstdBlockDecoder } from '../src/web/zstd.ts';
import { nodeDecoder } from '../src/node/decoder.ts';
import { openFseq } from '../src/core/fseq.ts';
import { openFileAccess } from '../src/node/file.ts';

// Deterministic bytes with enough repeats for zstd to find matches.
function sample(n: number, seed: number): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed >>> 0;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out[i] = i % 7 < 3 ? x >>> 24 : out[Math.max(0, i - 300)];
  }
  return out;
}

function same(a: Uint8Array, b: Uint8Array, msg: string): void {
  assert.equal(a.length, b.length, `${msg}: length`);
  assert.ok(Buffer.from(a.buffer, a.byteOffset, a.length).equals(Buffer.from(b.buffer, b.byteOffset, b.length)), `${msg}: bytes`);
}

const A = sample(300_000, 1);
const B = sample(200_000, 2);
const ZA = zlib.zstdCompressSync(A);
const ZB = zlib.zstdCompressSync(B);
const ZA_NO_SIZE = zlib.zstdCompressSync(A, { params: { [zlib.constants.ZSTD_c_contentSizeFlag]: 0 } });

test('declaredContentSize reads every frame-header size width', () => {
  assert.equal(declaredContentSize(ZA), A.length);
  assert.equal(declaredContentSize(ZA_NO_SIZE), undefined);
  assert.equal(declaredContentSize(new Uint8Array([1, 2, 3, 4, 5, 6])), undefined, 'not zstd');
  assert.equal(declaredContentSize(new Uint8Array(3)), undefined, 'too short');
  for (const n of [0, 1, 255, 256, 300, 65_791, 65_792, 1 << 20]) {
    const z = zlib.zstdCompressSync(sample(n, n + 7));
    assert.equal(declaredContentSize(z), n, `size ${n}`);
  }
  // Hand-built headers: 8-byte size, and a 4-byte dictionary id before a 4-byte size.
  const h8 = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0xc0, 0x50, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x00, 0x00]);
  assert.equal(declaredContentSize(h8), 0x060504030201);
  const hDict = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x83, 0x50, 9, 9, 9, 9, 0x10, 0x27, 0x00, 0x00]);
  assert.equal(declaredContentSize(hDict), 10_000);
});

test('one frame of exactly the raw size decodes to it', () => {
  same(decodeZstdBlock(ZA, A.length), A, 'decodeZstdBlock');
  same(decompress(ZA, new Uint8Array(A.length)), A, 'fzstd with buffer');
});

// decodeZstdBlock as it was before it stopped handing fzstd an output buffer:
// the frames it decodes must not change.
function decodeZstdBlockBefore(compressed: Uint8Array, rawSize: number): Uint8Array {
  if (rawSize === 0) return new Uint8Array(0);
  const fit = (d: Uint8Array): Uint8Array => {
    if (d.length === rawSize) return d;
    if (d.length > rawSize) return d.subarray(0, rawSize);
    const o = new Uint8Array(rawSize);
    o.set(d);
    return o;
  };
  if (declaredContentSize(compressed) === rawSize) {
    try {
      const out = new Uint8Array(rawSize);
      const got = decompress(compressed, out);
      if (got === out) return out;
    } catch {
      // more than one frame
    }
  }
  return fit(decompress(compressed));
}

test('declared-size, undeclared-size and multi-frame blocks decode byte for byte as before', () => {
  const C = sample(3 * 1024 * 1024, 3); // the size of a 500k-light block
  const ZC = zlib.zstdCompressSync(C);
  const ZC_NO_SIZE = zlib.zstdCompressSync(C, { params: { [zlib.constants.ZSTD_c_contentSizeFlag]: 0 } });
  assert.equal(declaredContentSize(ZC), C.length, 'declares its size');
  assert.equal(declaredContentSize(ZC_NO_SIZE), undefined, 'does not');
  const shapes: [string, Uint8Array, number][] = [
    ['declared size, exact', ZC, C.length],
    ['declared size, exact, small', ZA, A.length],
    ['declared size, raw size shorter', ZC, C.length - 999],
    ['declared size, raw size longer', ZC, C.length + 999],
    ['undeclared size, exact', ZC_NO_SIZE, C.length],
    ['undeclared size, raw size shorter', ZA_NO_SIZE, A.length - 1],
    ['undeclared size, raw size longer', ZA_NO_SIZE, A.length + 5],
    ['two frames, exact', Buffer.concat([ZA, ZB]), A.length + B.length],
    ['two frames, first declares the raw size', Buffer.concat([ZA, ZB]), A.length],
    ['two frames, ends inside the second', Buffer.concat([ZA, ZB]), A.length + 1000],
    ['two frames, one undeclared', Buffer.concat([ZA_NO_SIZE, ZB]), A.length + B.length],
    ['three frames', Buffer.concat([ZB, ZA, ZB]), 2 * B.length + A.length],
  ];
  for (const [name, comp, raw] of shapes) {
    same(decodeZstdBlock(comp, raw), decodeZstdBlockBefore(comp, raw), name);
  }
});

test('every block shape decodes the same as nodeDecoder', async () => {
  const shapes: [string, Uint8Array, number][] = [
    ['one frame, exact', ZA, A.length],
    ['two concatenated frames', Buffer.concat([ZA, ZB]), A.length + B.length],
    ['two frames, raw size ends inside the second', Buffer.concat([ZA, ZB]), A.length + 1000],
    ['decodes to more than the raw size', ZA, 250_000],
    ['decodes to less than the raw size', ZA, 350_000],
    ['no declared size, exact', ZA_NO_SIZE, A.length],
    ['no declared size, more than the raw size', ZA_NO_SIZE, 250_000],
    ['raw size 0', ZA, 0],
  ];
  for (const [name, comp, raw] of shapes) {
    const want = await nodeDecoder(comp, raw, 'zstd');
    const got = await zstdBlockDecoder(comp, raw, 'zstd');
    same(got, want, name);
  }
});

test('zlib blocks go to the DecompressionStream decoder', async () => {
  const z = zlib.deflateSync(B);
  same(await zstdBlockDecoder(z, B.length, 'zlib'), B, 'zlib');
});

// fzstd checks no content checksum, so flipped bytes can decode to wrong bytes
// without an error; a block cut short does throw.
test('a truncated zstd block throws', () => {
  assert.throws(() => decodeZstdBlock(ZA.subarray(0, ZA.length >> 1), A.length));
  assert.throws(() => decodeZstdBlock(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), 8), 'not zstd');
});

test('decompressEmbedded sizes the output itself', () => {
  same(decompressEmbedded(ZA), A, 'with size');
  same(decompressEmbedded(ZA_NO_SIZE), A, 'without size');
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

interface RawBlock {
  offset: number;
  length: number;
  rawSize: number;
}

// The compressed blocks straight from the v2 header bytes: zero-length entries
// skipped, offsets summed from the channel data offset, each block's raw size
// its frames (up to the next block's first frame, or the frame count) x channels.
function blockTable(header: Buffer): RawBlock[] {
  const dataOffset = header.readUInt16LE(4);
  const cc = header.readUInt32LE(10);
  const frames = header.readUInt32LE(14);
  const numBlocks = ((header[20] & 0xf0) << 4) | header[21];
  const entries: { first: number; offset: number; length: number }[] = [];
  let off = dataOffset;
  for (let i = 0; i < numBlocks; i++) {
    const first = header.readUInt32LE(32 + i * 8);
    const length = header.readUInt32LE(36 + i * 8);
    if (length === 0) continue;
    entries.push({ first, offset: off, length });
    off += length;
  }
  return entries.map((e, i) => {
    const end = i + 1 < entries.length ? entries[i + 1].first : frames;
    return { offset: e.offset, length: e.length, rawSize: (end - e.first) * cc };
  });
}

function readAt(fd: number, offset: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const n = fs.readSync(fd, buf, got, length - got, offset + got);
    if (n === 0) break;
    got += n;
  }
  assert.equal(got, length, 'short read');
  return buf;
}

// Best of `runs` timings (the early ones warm the JIT), in MB/s of decoded output.
function speed(run: () => Uint8Array, bytes: number, runs: number): number {
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    run();
    best = Math.min(best, performance.now() - t0);
  }
  return bytes / 1e6 / (best / 1000);
}

test('real show: fzstd matches native zstd on the first, middle and last block of every sequence and every embedded blob', async (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  const files = listSequences(path.join(show, 'Sequences'));
  assert.ok(files.length > 0, 'found sequences');
  let zstdFiles = 0;
  let blocks = 0;
  let blobs = 0;
  let bytes = 0;
  let largest: { file: number; block: RawBlock } | undefined;
  for (let fi = 0; fi < files.length; fi++) {
    const label = `sequence #${fi + 1}`;
    const fd = fs.openSync(files[fi], 'r');
    try {
      const head = readAt(fd, 0, 32);
      const header = readAt(fd, 0, head.readUInt16LE(4));
      if ((header[20] & 0xf) !== 1) continue;
      zstdFiles++;
      const table = blockTable(header);
      assert.ok(table.length > 0, `${label}: has blocks`);
      for (const blk of table) {
        if (!largest || blk.rawSize > largest.block.rawSize) largest = { file: fi, block: blk };
      }
      const picks = [...new Set([0, Math.floor(table.length / 2), table.length - 1])];
      for (const b of picks) {
        const blk = table[b];
        const comp = readAt(fd, blk.offset, blk.length);
        const native = zlib.zstdDecompressSync(comp);
        assert.equal(native.length, blk.rawSize, `${label} block ${b}: native size`);
        const exact = decompress(comp, new Uint8Array(blk.rawSize));
        same(exact, native, `${label} block ${b}: fzstd into an exact-size buffer`);
        same(decodeZstdBlock(comp, blk.rawSize), native, `${label} block ${b}: decodeZstdBlock`);
        blocks++;
        bytes += native.length;
      }
    } finally {
      fs.closeSync(fd);
    }
    const acc = await openFileAccess(files[fi]);
    try {
      const f = await openFseq(acc, zstdBlockDecoder);
      for (const code of ['XR', 'XN', 'XS']) {
        const blob = await f.readEmbedded(code);
        if (!blob) continue;
        const native = zlib.zstdDecompressSync(blob);
        same(decompressEmbedded(blob), native, `${label} ${code}`);
        blobs++;
        bytes += native.length;
      }
    } finally {
      await acc.close();
    }
  }
  assert.ok(zstdFiles > 0, 'found zstd sequences');
  assert.ok(largest, 'found a block');
  const fd = fs.openSync(files[largest.file], 'r');
  let comp: Buffer;
  try {
    comp = readAt(fd, largest.block.offset, largest.block.length);
  } finally {
    fs.closeSync(fd);
  }
  const raw = largest.block.rawSize;
  same(decodeZstdBlock(comp, raw), zlib.zstdDecompressSync(comp), 'largest block');
  const fz = speed(() => decompress(comp, new Uint8Array(raw)), raw, 200);
  const nat = speed(() => zlib.zstdDecompressSync(comp), raw, 200);
  t.diagnostic(
    `${files.length} sequences, ${zstdFiles} zstd; ${blocks} blocks and ${blobs} embedded blobs identical; ${bytes} bytes compared`,
  );
  t.diagnostic(
    `largest block ${raw} bytes (${comp.length} compressed): fzstd ${fz.toFixed(0)} MB/s, native ${nat.toFixed(0)} MB/s`,
  );
});
