// The zstd frame headers in a block, read without decoding it (RFC 8878
// section 3.1.1), so every decoder can check a block against its limits
// (decode-limit.ts checkZstdFrames) before it allocates anything. Imports
// nothing, so the page, Node and the lights' sender share it.

const ZSTD_MAGIC = 0xfd2fb528;

function u32(d: Uint8Array, at: number): number {
  return (d[at] | (d[at + 1] << 8) | (d[at + 2] << 16) | (d[at + 3] << 24)) >>> 0;
}

export interface FrameHeader {
  declared: number | undefined; // Frame_Content_Size, when the header has one
  window: number; // the window the decoder sets aside
  end: number; // where the first block header starts
  checksum: boolean;
  reserved: boolean;
}

// The zstd frame header at `at`, or undefined when there is none there or it
// is cut short. RFC 8878 section 3.1.1.1: descriptor bits 7-6 give the size
// field's width (0, 2, 4 or 8 bytes; 0 means 1 byte when single-segment),
// bit 5 is single-segment (no window descriptor; the window is the content
// size), bit 3 is reserved, bit 2 a 4-byte checksum after the last block,
// bits 1-0 the dictionary id width (0, 1, 2 or 4 bytes). A 2-byte size is
// stored minus 256. The window descriptor is 2^(10 + exponent) plus eighths.
function frameHeader(d: Uint8Array, at: number): FrameHeader | undefined {
  if (at + 6 > d.length || u32(d, at) !== ZSTD_MAGIC) return undefined;
  const fhd = d[at + 4];
  const fcsFlag = fhd >> 6;
  const singleSegment = (fhd >> 5) & 1;
  const fcsBytes = fcsFlag === 0 ? singleSegment : 1 << fcsFlag;
  let p = at + 5;
  let window = 0;
  if (!singleSegment) {
    const wd = d[p++];
    const base = 2 ** (10 + (wd >> 3));
    window = base + (base / 8) * (wd & 7);
  }
  p += [0, 1, 2, 4][fhd & 3];
  if (p + fcsBytes > d.length) return undefined;
  let declared: number | undefined;
  if (fcsBytes > 0) {
    let size = 0;
    for (let i = fcsBytes - 1; i >= 0; i--) size = size * 256 + d[p + i];
    declared = fcsBytes === 2 ? size + 256 : size;
  }
  if (singleSegment) window = declared ?? 0;
  return { declared, window, end: p + fcsBytes, checksum: (fhd & 4) !== 0, reserved: (fhd & 8) !== 0 };
}

// The Frame_Content_Size a zstd frame header declares, or undefined when the
// data does not start with a zstd frame or the header leaves the size out.
export function declaredContentSize(d: Uint8Array): number | undefined {
  return frameHeader(d, 0)?.declared;
}

// Every zstd frame header in the data, found by walking block headers the way
// fzstd 0.1.1 decompress does (skippable frames skipped, a checksum stepped
// over). Throws where fzstd would: data that is not zstd, a reserved bit or
// block type, a block running past the end.
export function frameHeaders(d: Uint8Array): FrameHeader[] {
  const out: FrameHeader[] = [];
  let p = 0;
  while (p < d.length) {
    if (p + 8 <= d.length && (u32(d, p) & 0xfffffff0) === 0x184d2a50) {
      p += 8 + u32(d, p + 4);
      continue;
    }
    const h = frameHeader(d, p);
    if (!h || h.reserved) throw new Error('not zstd data');
    let q = h.end;
    for (;;) {
      if (q + 3 > d.length) throw new Error('zstd data cut short');
      const bh = d[q] | (d[q + 1] << 8) | (d[q + 2] << 16);
      const type = (bh >> 1) & 3;
      if (type === 3) throw new Error('zstd block of the reserved type');
      q += 3 + (type === 1 ? 1 : bh >>> 3);
      if (q > d.length) throw new Error('zstd data cut short');
      if (bh & 1) break;
    }
    out.push(h);
    p = q + (h.checksum ? 4 : 0);
  }
  return out;
}
