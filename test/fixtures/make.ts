// A small .fseq writer for building synthetic test files in memory. It follows
// the layout xLights writes (FSEQFile.cpp writeHeader/addFrame/finalize) but
// lets a test set every field directly, including the broken ones.
import zlib from 'node:zlib';
import type { RandomAccess, SparseRange } from '../../src/core/fseq.ts';

export interface VarHeaderSpec {
  code: string;
  data: Uint8Array;
  extended?: boolean; // write as an 'ED' pointer with the data after the channel data
}

export interface TableEntry {
  firstFrame: number;
  length: number; // 0 for an empty entry the reader must skip
}

export interface V2Spec {
  minor?: number;
  channelCount: number; // bytes per stored frame
  frames: Uint8Array[];
  stepMs?: number;
  compression?: 'none' | 'zstd' | 'zlib';
  blockFrames?: number[]; // frames per compressed block, in order; must sum to frames.length
  // Zero-length table entries: inserted before real block `beforeBlock` (or at the end when
  // beforeBlock >= the number of blocks), with the given firstFrame.
  emptyEntries?: { beforeBlock: number; firstFrame: number }[];
  ranges?: SparseRange[]; // the header's range table
  rangeCountByte?: number; // header[22]; defaults to ranges.length & 0xff
  headerLengthField?: number; // bytes 8-9; defaults to the real table end
  frameCountField?: number; // bytes 14-17; defaults to frames.length
  variableHeaders?: VarHeaderSpec[];
  uniqueId?: bigint;
}

export interface Built {
  bytes: Uint8Array;
  blockLengths: number[]; // compressed length of each real block
  dataOffset: number;
  dataEnd: number;
}

function w2(b: Uint8Array, i: number, v: number): void {
  b[i] = v & 0xff;
  b[i + 1] = (v >>> 8) & 0xff;
}
function w3(b: Uint8Array, i: number, v: number): void {
  b[i] = v & 0xff;
  b[i + 1] = (v >>> 8) & 0xff;
  b[i + 2] = (v >>> 16) & 0xff;
}
function w4(b: Uint8Array, i: number, v: number): void {
  b[i] = v & 0xff;
  b[i + 1] = (v >>> 8) & 0xff;
  b[i + 2] = (v >>> 16) & 0xff;
  b[i + 3] = (v >>> 24) & 0xff;
}
function roundTo4(i: number): number {
  return i % 4 === 0 ? i : i + 4 - (i % 4);
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

export function text(s: string, nul = true): Uint8Array {
  const b = new TextEncoder().encode(s);
  return nul ? concat([b, new Uint8Array(1)]) : b;
}

export function encodeRanges(ranges: SparseRange[]): Uint8Array {
  const out = new Uint8Array(ranges.length * 6);
  ranges.forEach((r, i) => {
    w3(out, i * 6, r.start);
    w3(out, i * 6 + 3, r.count);
  });
  return out;
}

// Deterministic frame content: every byte differs by frame and channel.
export function makeFrames(count: number, channels: number, seed = 1): Uint8Array[] {
  const frames: Uint8Array[] = [];
  for (let f = 0; f < count; f++) {
    const fr = new Uint8Array(channels);
    for (let c = 0; c < channels; c++) {
      fr[c] = (seed * 31 + f * 7 + c * 13 + ((f * c) % 5)) & 0xff;
    }
    frames.push(fr);
  }
  return frames;
}

function compressBlock(raw: Uint8Array, kind: 'zstd' | 'zlib'): Uint8Array {
  return kind === 'zstd' ? zlib.zstdCompressSync(raw) : zlib.deflateSync(raw);
}

export function buildV2(spec: V2Spec): Built {
  const minor = spec.minor ?? 0;
  const compression = spec.compression ?? 'none';
  const ranges = spec.ranges ?? [];
  const vhs = spec.variableHeaders ?? [];
  const cc = spec.channelCount;

  // channel data and the block table
  const dataParts: Uint8Array[] = [];
  const table: TableEntry[] = [];
  const blockLengths: number[] = [];
  if (compression === 'none') {
    for (const f of spec.frames) dataParts.push(f);
  } else {
    const blocks = spec.blockFrames ?? [spec.frames.length];
    const empties = spec.emptyEntries ?? [];
    let frame = 0;
    blocks.forEach((n, bi) => {
      for (const e of empties) if (e.beforeBlock === bi) table.push({ firstFrame: e.firstFrame, length: 0 });
      const raw = concat(spec.frames.slice(frame, frame + n));
      const comp = compressBlock(raw, compression);
      table.push({ firstFrame: frame, length: comp.length });
      blockLengths.push(comp.length);
      dataParts.push(comp);
      frame += n;
    });
    for (const e of empties) if (e.beforeBlock >= blocks.length) table.push({ firstFrame: e.firstFrame, length: 0 });
  }
  const channelData = concat(dataParts);

  const tableEnd = 32 + table.length * 8 + ranges.length * 6;
  let varSize = 0;
  for (const v of vhs) varSize += v.extended ? 18 : 4 + v.data.length;
  const dataOffset = roundTo4(tableEnd + varSize);
  const header = new Uint8Array(dataOffset);
  header.set([0x50, 0x53, 0x45, 0x51]);
  w2(header, 4, dataOffset);
  header[6] = minor;
  header[7] = 2;
  w2(header, 8, spec.headerLengthField ?? tableEnd);
  w4(header, 10, cc);
  w4(header, 14, spec.frameCountField ?? spec.frames.length);
  header[18] = spec.stepMs ?? 50;
  const compCode = compression === 'none' ? 0 : compression === 'zstd' ? 1 : 2;
  header[20] = ((table.length >> 4) & 0xf0) | compCode;
  header[21] = table.length & 0xff;
  header[22] = spec.rangeCountByte ?? ranges.length & 0xff;
  new DataView(header.buffer).setBigUint64(24, spec.uniqueId ?? 0x0102030405060708n, true);
  let pos = 32;
  for (const t of table) {
    w4(header, pos, t.firstFrame);
    w4(header, pos + 4, t.length);
    pos += 8;
  }
  header.set(encodeRanges(ranges), pos);
  pos += ranges.length * 6;

  const dataEnd = dataOffset + channelData.length;
  let extPos = dataEnd;
  const extParts: Uint8Array[] = [];
  for (const v of vhs) {
    if (v.extended) {
      w2(header, pos, 18);
      header[pos + 2] = 0x45; // 'E'
      header[pos + 3] = 0x44; // 'D'
      header[pos + 4] = v.code.charCodeAt(0);
      header[pos + 5] = v.code.charCodeAt(1);
      new DataView(header.buffer).setBigUint64(pos + 6, BigInt(extPos), true);
      w4(header, pos + 14, v.data.length);
      pos += 18;
      extParts.push(v.data);
      extPos += v.data.length;
    } else {
      w2(header, pos, 4 + v.data.length);
      header[pos + 2] = v.code.charCodeAt(0);
      header[pos + 3] = v.code.charCodeAt(1);
      header.set(v.data, pos + 4);
      pos += 4 + v.data.length;
    }
  }
  return { bytes: concat([header, channelData, ...extParts]), blockLengths, dataOffset, dataEnd };
}

// FSEQFile.cpp V1FSEQFile::writeHeader: 28-byte fixed header, variable headers, frames.
export function buildV1(channelCount: number, frames: Uint8Array[], vhs: VarHeaderSpec[] = [], stepMs = 50): Uint8Array {
  let size = 28;
  for (const v of vhs) size += 4 + v.data.length;
  const dataOffset = roundTo4(size);
  const header = new Uint8Array(dataOffset);
  header.set([0x50, 0x53, 0x45, 0x51]);
  w2(header, 4, dataOffset);
  header[6] = 0;
  header[7] = 1;
  w2(header, 8, 28);
  w4(header, 10, channelCount);
  w4(header, 14, frames.length);
  header[18] = stepMs;
  header[24] = 1;
  header[25] = 2;
  let pos = 28;
  for (const v of vhs) {
    w2(header, pos, 4 + v.data.length);
    header[pos + 2] = v.code.charCodeAt(0);
    header[pos + 3] = v.code.charCodeAt(1);
    header.set(v.data, pos + 4);
    pos += 4 + v.data.length;
  }
  return concat([header, ...frames]);
}

// ESEQ effect file: 20-byte header ('ESEQ', model count, channels per frame,
// 1-based model start, model length) then frames.
export function buildEseq(channelCount: number, modelStart1: number, frames: Uint8Array[]): Uint8Array {
  const header = new Uint8Array(20);
  header.set([0x45, 0x53, 0x45, 0x51]);
  header[4] = 1;
  w4(header, 8, channelCount);
  w4(header, 12, modelStart1);
  w4(header, 16, channelCount);
  return concat([header, ...frames]);
}

export interface MemoryAccess extends RandomAccess {
  reads: { offset: number; length: number }[];
}

// A RandomAccess over bytes in memory that records every read.
export function memoryAccess(bytes: Uint8Array): MemoryAccess {
  const reads: { offset: number; length: number }[] = [];
  return {
    size: bytes.length,
    reads,
    async read(offset: number, length: number): Promise<Uint8Array> {
      reads.push({ offset, length });
      return bytes.slice(offset, Math.min(bytes.length, offset + length));
    },
  };
}
