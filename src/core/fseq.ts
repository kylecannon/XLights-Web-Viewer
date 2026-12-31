// Reader for the .fseq files xLights renders. Browser-safe: no node: imports and
// no Node globals. Ported from xLights src-core/render/FSEQFile.cpp (read side).

import { blockLimit, EMBEDDED_LIMIT, MAX_BLOCK_BYTES, MAX_CHANNELS } from './decode-limit.ts';

export interface RandomAccess {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export type BlockDecoder = (
  compressed: Uint8Array,
  rawSize: number,
  kind: 'zstd' | 'zlib',
) => Uint8Array | Promise<Uint8Array>;

export interface SparseRange {
  start: number; // 0-based absolute start channel
  count: number; // channel count
}

export interface FseqInfo {
  version: string;
  channelCount: number; // bytes per stored frame
  frameCount: number;
  stepMs: number;
  compression: 'none' | 'zstd' | 'zlib';
  sparseRanges: SparseRange[];
  mediaFile?: string;
  source?: string;
  framesPerBlock: number[];
  embedded: { code: string; offset: number; length: number }[];
}

// Asked once a compressed block's bytes are read and before they are decoded:
// false when the caller no longer needs the frame. Decoding is the costly part
// of a read (a 3 MB block takes ~12 ms on the page's main thread), so a read a
// seek has left behind is dropped there.
export type KeepRead = () => boolean;

// The rejection of a read abandoned before its decode: every reader waiting on
// that block answered false to its KeepRead. It is not a read failure.
export class ReadAbandoned extends Error {}

// A decoder that can keep a block waiting, as the page's workers do with one
// block at a time each (src/web/block-queue.ts). It asks wanted itself, each
// time a turn comes while the block waits, and answers undefined at the first
// no. decode is looked up for every block, so replacing it is felt by a file
// that is already open.
export interface QueuedDecoder {
  decode(compressed: Uint8Array, rawSize: number, kind: 'zstd' | 'zlib', wanted: KeepRead): Promise<Uint8Array | undefined>;
}

export interface FseqFile {
  info: FseqInfo;
  // keep: see KeepRead. Without it the read always completes. Uncompressed
  // sequences have nothing to decode and never ask.
  readFrame(n: number, keep?: KeepRead): Promise<Uint8Array>;
  storedOffset(absChannel: number): number; // index into a frame, -1 when not stored
  readEmbedded(code: string): Promise<Uint8Array | undefined>; // raw (still compressed) ED blob bytes
}

export interface OpenFseqOptions {
  // Upper bound on decoded compressed blocks kept in memory, in bytes.
  // The block most recently decoded is always kept, even when it alone is larger.
  cacheBytes?: number;
}

// The default bound holds CACHE_SECONDS of frames, and never less than
// CACHE_MIN_BYTES or more than CACHE_MAX_BYTES. A back seek of half a second
// goes to a block decoded before the read-ahead from two seek points (24
// frames each) touched about 45 more frames, so a bound in bytes alone (64 MB is
// 1.05 s at 1.5 M channels) evicts it and the seek decodes it again.
const CACHE_MIN_BYTES = 64 * 1024 * 1024;
const CACHE_MAX_BYTES = 256 * 1024 * 1024;
const CACHE_SECONDS = 2;

export function defaultCacheBytes(channelCount: number, stepMs: number): number {
  const frames = Math.ceil((CACHE_SECONDS * 1000) / (stepMs || 50));
  return Math.min(CACHE_MAX_BYTES, Math.max(CACHE_MIN_BYTES, frames * channelCount));
}

const V1FSEQ_MAJOR_VERSION = 1;
const V2FSEQ_MAJOR_VERSION = 2;
const V1ESEQ_MINOR_VERSION = 0;
const V1ESEQ_MAJOR_VERSION = 2;
const V1ESEQ_HEADER_IDENTIFIER = 0x45; // 'E'
const V1ESEQ_CHANNEL_DATA_OFFSET = 20;
const V1ESEQ_STEP_TIME = 50;
const FSEQ_DEFAULT_STEP_TIME = 50;
const FSEQ_VARIABLE_HEADER_SIZE = 4;
const V1FSEQ_HEADER_SIZE = 28;
const V2FSEQ_HEADER_SIZE = 32;
const V2FSEQ_SPARSE_RANGE_SIZE = 6;
const V2FSEQ_COMPRESSION_BLOCK_SIZE = 8;

// port of src-core/render/FSEQFile.cpp:203 read4ByteUInt
function read4(b: Uint8Array, i: number): number {
  return b[i] + b[i + 1] * 0x100 + b[i + 2] * 0x10000 + b[i + 3] * 0x1000000;
}
// port of src-core/render/FSEQFile.cpp:207 read3ByteUInt
function read3(b: Uint8Array, i: number): number {
  return b[i] + b[i + 1] * 0x100 + b[i + 2] * 0x10000;
}
// port of src-core/render/FSEQFile.cpp:211 read2ByteUInt
function read2(b: Uint8Array, i: number): number {
  return b[i] + b[i + 1] * 0x100;
}
// Little-endian u64 as a Number (exact below 2^53, which covers any real file).
function read8(b: Uint8Array, i: number): number {
  return read4(b, i) + read4(b, i + 4) * 0x100000000;
}

function codeOf(a: number, b: number): string {
  return String.fromCharCode(a, b);
}

// Reads exactly `length` bytes, zero-filling whatever lies past the end of the
// source (xLights hands out calloc'd buffers, so a short read reads as black).
async function readFully(src: RandomAccess, offset: number, length: number): Promise<Uint8Array> {
  const out = new Uint8Array(length);
  if (length <= 0 || offset >= src.size) {
    return out;
  }
  const avail = Math.min(length, src.size - offset);
  const got = await src.read(offset, avail);
  out.set(got.subarray(0, Math.min(got.length, avail)), 0);
  return out;
}

interface VariableHeader {
  code: string;
  data?: Uint8Array; // inline data
  extOffset?: number; // ED: data elsewhere in the file
  extLength?: number; // ED: clamped to the file size, as xLights does
}

// port of src-core/render/FSEQFile.cpp:549 FSEQFile::parseVariableHeaders
// The ED data itself is not read here; its offset and length (clamped to the
// file the way xLights clamps toRead) are recorded and read on demand.
function parseVariableHeaders(header: Uint8Array, start: number, fileSize: number): VariableHeader[] {
  const out: VariableHeader[] = [];
  let readIndex = start;
  while (readIndex + FSEQ_VARIABLE_HEADER_SIZE < header.length) {
    let dataLength = read2(header, readIndex);
    readIndex += 2;
    let code0 = header[readIndex];
    let code1 = header[readIndex + 1];
    readIndex += 2;
    const vh: VariableHeader = { code: codeOf(code0, code1) };
    if (dataLength <= FSEQ_VARIABLE_HEADER_SIZE) {
      // empty data: only the length and code were consumed
    } else if (code0 === 0x45 && code1 === 0x44) {
      // 'ED': the data is elsewhere in the file
      if (readIndex + 14 > header.length) {
        return out;
      }
      code0 = header[readIndex];
      code1 = header[readIndex + 1];
      readIndex += 2;
      vh.code = codeOf(code0, code1);
      const offset = read8(header, readIndex);
      const len = read4(header, readIndex + 8);
      readIndex += 12;
      if (offset >= fileSize) {
        vh.extOffset = offset;
        vh.extLength = 0;
        out.push(vh);
        continue;
      }
      vh.extOffset = offset;
      vh.extLength = Math.min(len, fileSize - offset);
    } else if (readIndex + (dataLength - FSEQ_VARIABLE_HEADER_SIZE) > header.length) {
      // out of bounds data length: xLights stops parsing here
      return out;
    } else {
      dataLength -= FSEQ_VARIABLE_HEADER_SIZE;
      vh.data = header.slice(readIndex, readIndex + dataLength);
      readIndex += dataLength;
    }
    out.push(vh);
  }
  return out;
}

async function variableHeaderData(src: RandomAccess, vh: VariableHeader): Promise<Uint8Array> {
  if (vh.data) {
    return vh.data;
  }
  if (vh.extOffset !== undefined && vh.extLength) {
    return readFully(src, vh.extOffset, vh.extLength);
  }
  return new Uint8Array(0);
}

// port of src-core/render/FSEQFile.cpp:374 FSEQFile::getMediaFilename
// (the same rule is used for 'sp'): the first header with that code whose data
// is non-empty up to its first NUL.
async function stringHeader(src: RandomAccess, headers: VariableHeader[], code: string): Promise<string | undefined> {
  for (const vh of headers) {
    if (vh.code !== code) {
      continue;
    }
    const d = await variableHeaderData(src, vh);
    let len = d.indexOf(0);
    if (len < 0) {
      len = d.length;
    }
    if (len === 0) {
      continue;
    }
    return new TextDecoder('utf-8').decode(d.subarray(0, len));
  }
  return undefined;
}

interface BlockEntry {
  firstFrame: number;
  offset: number;
}

// port of src-core/render/FSEQFile.cpp:243 FSEQFile::openFSEQFile
// with the reader constructors FSEQFile.cpp:442 FSEQFile::FSEQFile,
// FSEQFile.cpp:752 V1FSEQFile::V1FSEQFile and FSEQFile.cpp:2337 V2FSEQFile::V2FSEQFile.
export async function openFseq(
  src: RandomAccess,
  decoder: BlockDecoder | QueuedDecoder = browserDecoder,
  options: OpenFseqOptions = {},
): Promise<FseqFile> {
  const fileSize = src.size;
  const initialReadLen = 8;
  const peek = await src.read(0, Math.min(initialReadLen, fileSize));
  if (peek.length < initialReadLen) {
    throw new Error(`not an fseq file: header needs ${initialReadLen} bytes, got ${peek.length}`);
  }
  if (
    (peek[0] !== 0x50 && peek[0] !== 0x46 && peek[0] !== V1ESEQ_HEADER_IDENTIFIER) ||
    peek[1] !== 0x53 ||
    peek[2] !== 0x45 ||
    peek[3] !== 0x51
  ) {
    throw new Error('not an fseq file: bad identifier');
  }
  const isEseq = peek[0] === V1ESEQ_HEADER_IDENTIFIER;
  let chanDataOffset = read2(peek, 4);
  let versionMinor = peek[6];
  let versionMajor = peek[7];
  if (isEseq) {
    chanDataOffset = V1ESEQ_CHANNEL_DATA_OFFSET;
    versionMajor = V1ESEQ_MAJOR_VERSION;
    versionMinor = V1ESEQ_MINOR_VERSION;
  }
  if (chanDataOffset < initialReadLen) {
    throw new Error(`fseq channel data offset ${chanDataOffset} too small`);
  }
  let minHeaderSize = 19;
  if (isEseq) {
    minHeaderSize = 20;
  } else if (versionMajor === V2FSEQ_MAJOR_VERSION) {
    minHeaderSize = 32;
  }
  if (chanDataOffset < minHeaderSize) {
    throw new Error(`fseq channel data offset ${chanDataOffset} is below the ${minHeaderSize}-byte minimum, file is truncated`);
  }
  const header = await src.read(0, chanDataOffset);
  if (header.length !== chanDataOffset) {
    throw new Error(`fseq header is ${chanDataOffset} bytes but only ${header.length} could be read`);
  }
  if (versionMajor !== V1FSEQ_MAJOR_VERSION && versionMajor !== V2FSEQ_MAJOR_VERSION) {
    throw new Error(`unknown fseq version ${versionMajor}.${versionMinor}`);
  }

  // FSEQFile::FSEQFile (read constructor)
  let channelCount: number;
  let frameCount: number;
  let stepMs: number;
  if (isEseq) {
    channelCount = read4(header, 8);
    stepMs = V1ESEQ_STEP_TIME;
    if (channelCount === 0 || fileSize < V1ESEQ_CHANNEL_DATA_OFFSET) {
      frameCount = 0;
    } else {
      frameCount = Math.floor((fileSize - V1ESEQ_CHANNEL_DATA_OFFSET) / channelCount);
    }
  } else {
    channelCount = read4(header, 10);
    frameCount = read4(header, 14);
    stepMs = header[18];
    if (stepMs <= 0) {
      stepMs = FSEQ_DEFAULT_STEP_TIME;
    }
  }

  let compression: 'none' | 'zstd' | 'zlib' = 'none';
  let sparse: SparseRange[] = [];
  let headers: VariableHeader[] = [];
  const frameOffsets: BlockEntry[] = [];

  if (versionMajor === V1FSEQ_MAJOR_VERSION) {
    headers = parseVariableHeaders(header, V1FSEQ_HEADER_SIZE, fileSize);
  } else if (isEseq) {
    const modelStart = read4(header, 12);
    const modelLen = read4(header, 16);
    // ESEQ files use 1-based start channels
    sparse.push({ start: modelStart ? modelStart - 1 : modelStart, count: modelLen });
  } else {
    switch (header[20] & 0xf) {
      case 0:
        compression = 'none';
        break;
      case 1:
        compression = 'zstd';
        break;
      case 2:
        compression = 'zlib';
        break;
      default:
        // xLights logs and keeps the default, no compression
        compression = 'none';
    }
    let readPos = V2FSEQ_HEADER_SIZE;
    let lastBlockOffset = chanDataOffset;
    let numBlocks = ((header[20] & 0xf0) << 4) | header[21];
    if (readPos + numBlocks * V2FSEQ_COMPRESSION_BLOCK_SIZE > header.length) {
      numBlocks = Math.floor((header.length - readPos) / V2FSEQ_COMPRESSION_BLOCK_SIZE);
    }
    let lastFirstFrame = 0;
    for (let i = 0; i < numBlocks; i++) {
      let firstFrame = read4(header, readPos);
      const length = read4(header, readPos + 4);
      if (length > 0) {
        if (firstFrame < lastFirstFrame || (frameOffsets.length === 0 && firstFrame !== 0)) {
          firstFrame = lastFirstFrame;
        }
        frameOffsets.push({ firstFrame, offset: lastBlockOffset });
        lastFirstFrame = firstFrame;
        lastBlockOffset += length;
      }
      readPos += V2FSEQ_COMPRESSION_BLOCK_SIZE;
    }
    const haveBlocks = frameOffsets.length > 0;
    let chanDataEnd = lastBlockOffset;
    if (compression === 'none') {
      frameOffsets.push({ firstFrame: 0, offset: chanDataOffset });
    } else if (frameOffsets.length === 0) {
      // compressed but no block table: read all channel data as one block
      frameOffsets.push({ firstFrame: 0, offset: chanDataOffset });
    }
    if (!haveBlocks || chanDataEnd > fileSize || chanDataEnd <= chanDataOffset) {
      chanDataEnd = fileSize;
    }
    for (const fo of frameOffsets) {
      if (fo.offset > chanDataEnd) {
        fo.offset = chanDataEnd;
      }
    }
    frameOffsets.push({ firstFrame: frameCount + 2, offset: chanDataEnd });

    let numRanges = header[22];
    // Writers before 2.3 stored more than 255 ranges with only the low byte of
    // the count. Take the count the header length (bytes 8-9) implies when its
    // low byte matches, the table fits, and the ranges add up to the channel count.
    const tableEnd = read2(header, 8);
    if (
      tableEnd > readPos + numRanges * V2FSEQ_SPARSE_RANGE_SIZE &&
      tableEnd <= header.length &&
      (tableEnd - readPos) % V2FSEQ_SPARSE_RANGE_SIZE === 0
    ) {
      const fullRanges = (tableEnd - readPos) / V2FSEQ_SPARSE_RANGE_SIZE;
      let total = 0;
      for (let i = 0; i < fullRanges; i++) {
        total += read3(header, readPos + i * V2FSEQ_SPARSE_RANGE_SIZE + 3);
      }
      if ((fullRanges & 0xff) === numRanges && total === channelCount) {
        numRanges = fullRanges;
      }
    }
    if (readPos + numRanges * V2FSEQ_SPARSE_RANGE_SIZE > header.length) {
      numRanges = Math.floor((header.length - readPos) / V2FSEQ_SPARSE_RANGE_SIZE);
    }
    for (let i = 0; i < numRanges; i++) {
      sparse.push({ start: read3(header, readPos), count: read3(header, readPos + 3) });
      readPos += V2FSEQ_SPARSE_RANGE_SIZE;
    }

    headers = parseVariableHeaders(header, readPos, fileSize);

    // 2.3+: the whole range table when it is longer than the 255 the header can
    // count. Only taken when it extends the header's table and covers the
    // channel count, so a stale copy carried by an older writer is ignored.
    const srIndex = headers.findIndex((vh) => vh.code === 'SR');
    if (srIndex >= 0) {
      const data = await variableHeaderData(src, headers[srIndex]);
      const ranges: SparseRange[] = [];
      let total = 0;
      for (let pos = 0; pos + V2FSEQ_SPARSE_RANGE_SIZE <= data.length; pos += V2FSEQ_SPARSE_RANGE_SIZE) {
        ranges.push({ start: read3(data, pos), count: read3(data, pos + 3) });
        total += ranges[ranges.length - 1].count;
      }
      if (
        data.length % V2FSEQ_SPARSE_RANGE_SIZE === 0 &&
        ranges.length > 255 &&
        sparse.length === 255 &&
        sparse.every((r, i) => r.start === ranges[i].start && r.count === ranges[i].count) &&
        total === channelCount
      ) {
        sparse = ranges;
      }
      headers.splice(srIndex, 1);
    }
  }

  const mediaFile = await stringHeader(src, headers, 'mf');
  const source = await stringHeader(src, headers, 'sp');

  const embedded: { code: string; offset: number; length: number }[] = [];
  for (const vh of headers) {
    if (vh.extOffset !== undefined) {
      embedded.push({ code: vh.code, offset: vh.extOffset, length: vh.extLength ?? 0 });
    }
  }

  // Frames each real block decodes to (the table minus its sentinel).
  const blockFrames: number[] = [];
  if (compression !== 'none') {
    for (let b = 0; b + 1 < frameOffsets.length; b++) {
      const start = frameOffsets[b].firstFrame;
      const end = Math.min(frameOffsets[b + 1].firstFrame, frameCount);
      blockFrames.push(end > start ? end - start : 0);
    }
  }
  // Every frame read allocates the channel count and every block its frames x
  // that, both taken from the header: past MAX_CHANNELS or MAX_BLOCK_BYTES
  // the file is refused here, before any of it is read (decode-limit.ts).
  if (channelCount > MAX_CHANNELS) {
    throw new Error(`fseq header asks for ${channelCount} channels, more than the ${MAX_CHANNELS} this viewer reads: the .fseq is damaged or was not written by xLights`);
  }
  const largest = Math.max(0, ...blockFrames.map((n) => n * channelCount));
  if (largest > MAX_BLOCK_BYTES) {
    throw new Error(`fseq header asks for ${largest}-byte blocks, more than the ${MAX_BLOCK_BYTES} this viewer reads: the .fseq is damaged or was not written by xLights`);
  }

  const info: FseqInfo = {
    version: `${versionMajor}.${versionMinor}`,
    channelCount,
    frameCount,
    stepMs,
    compression,
    sparseRanges: sparse,
    framesPerBlock: blockFrames,
    embedded,
  };
  if (mediaFile !== undefined) {
    info.mediaFile = mediaFile;
  }
  if (source !== undefined) {
    info.source = source;
  }

  const storedIndex = buildStoredIndex(sparse, channelCount);
  const cacheBytes = options.cacheBytes ?? defaultCacheBytes(channelCount, stepMs);
  const cache = new BlockCache(cacheBytes);

  // port of src-core/render/FSEQFile.cpp:1045 V2CompressedHandler::findBlockForFrame
  function findBlockForFrame(frame: number): number {
    let block = 0;
    while (block + 2 < frameOffsets.length && frame >= frameOffsets[block + 1].firstFrame) {
      block++;
    }
    return block;
  }

  // port of src-core/render/FSEQFile.cpp:1059 V2CompressedHandler::blockLength
  function blockLength(block: number): number {
    if (block + 1 >= frameOffsets.length) {
      return 0;
    }
    return frameOffsets[block + 1].offset - frameOffsets[block].offset;
  }

  async function decodeBlock(block: number, rawSize: number, wanted: KeepRead): Promise<Uint8Array> {
    const len = blockLength(block);
    if (rawSize === 0) {
      return new Uint8Array(0);
    }
    if (len === 0) {
      return new Uint8Array(rawSize);
    }
    // Neither zstd nor zlib makes data 1% longer, and a file with no block
    // table is one block up to its end, what is embedded there included.
    const most = blockLimit(rawSize) + EMBEDDED_LIMIT;
    if (len > most) {
      throw new Error(`A ${rawSize}-byte block takes ${len} bytes, more than the ${most} allowed for it: the .fseq is damaged or was not written by xLights`);
    }
    const compressed = await readFully(src, frameOffsets[block].offset, len);
    const kind = compression as 'zstd' | 'zlib';
    const decoded = await (typeof decoder !== 'function' ? decoder.decode(compressed, rawSize, kind, wanted) : wanted() ? decoder(compressed, rawSize, kind) : undefined);
    if (!decoded) {
      throw new ReadAbandoned();
    }
    return fitToSize(decoded, rawSize);
  }

  // port of src-core/render/FSEQFile.cpp:1470 V2ZSTDCompressionHandler::getFrame
  // and FSEQFile.cpp:1873 V2ZLIBCompressionHandler::getFrame (streaming path):
  // the block's exact decoded size is frames-in-block x stored channel count,
  // and a frame the block table puts outside its block reads as black.
  async function readCompressedFrame(frame: number, keep: KeepRead | undefined): Promise<Uint8Array> {
    const block = findBlockForFrame(frame);
    const blockStart = frameOffsets[block].firstFrame;
    const blockEnd = Math.min(frameOffsets[block + 1].firstFrame, frameCount);
    const framesInBlock = blockEnd > blockStart ? blockEnd - blockStart : 0;
    const capacity = framesInBlock * channelCount;
    const out = new Uint8Array(channelCount);
    const frameEnd = frame < blockStart ? 0 : (frame - blockStart + 1) * channelCount;
    if (frame < blockStart || frameEnd > capacity) {
      return out;
    }
    let data: Uint8Array;
    try {
      data = await cache.get(block, (wanted) => decodeBlock(block, capacity, wanted), keep);
    } catch (err) {
      // A reader with no keep joined the block in the moment between its
      // abandon and the cache dropping it: read it again, as it asked.
      if (err instanceof ReadAbandoned && !keep) {
        return readCompressedFrame(frame, keep);
      }
      throw err;
    }
    const fidx = (frame - blockStart) * channelCount;
    out.set(data.subarray(fidx, fidx + channelCount));
    return out;
  }

  // port of src-core/render/FSEQFile.cpp:847 V1FSEQFile::getFrame
  // and FSEQFile.cpp:981 V2NoneCompressionHandler::getFrame: one frame read
  // straight from channelCount x frame + data offset.
  async function readUncompressedFrame(frame: number): Promise<Uint8Array> {
    return readFully(src, chanDataOffset + channelCount * frame, channelCount);
  }

  async function readFrame(n: number, keep?: KeepRead): Promise<Uint8Array> {
    if (!Number.isInteger(n) || n < 0 || n >= frameCount) {
      throw new RangeError(`frame ${n} is outside 0..${frameCount - 1}`);
    }
    if (compression === 'none') {
      return readUncompressedFrame(n);
    }
    return readCompressedFrame(n, keep);
  }

  function storedOffset(absChannel: number): number {
    if (!Number.isInteger(absChannel) || absChannel < 0) {
      return -1;
    }
    return storedIndex(absChannel);
  }

  async function readEmbedded(code: string): Promise<Uint8Array | undefined> {
    const e = embedded.find((x) => x.code === code);
    if (!e) {
      return undefined;
    }
    return readFully(src, e.offset, e.length);
  }

  return { info, readFrame, storedOffset, readEmbedded };
}

// Where an absolute channel sits in a stored frame.
// port of src-core/render/FSEQFile.cpp:782 UncompressedFrameData::readFrame:
// ranges are laid out in order; a range that would run past the stored frame
// stops the copy (that and every later range is not delivered), and where
// ranges overlap the later one wins because it is copied last.
function buildStoredIndex(ranges: SparseRange[], channelCount: number): (abs: number) => number {
  if (ranges.length === 0) {
    return (abs) => (abs < channelCount ? abs : -1);
  }
  const usable: { start: number; count: number; offset: number }[] = [];
  let offset = 0;
  for (const r of ranges) {
    if (offset + r.count > channelCount) {
      break;
    }
    usable.push({ start: r.start, count: r.count, offset });
    offset += r.count;
  }
  return (abs) => {
    for (let i = usable.length - 1; i >= 0; i--) {
      const u = usable[i];
      if (abs >= u.start && abs < u.start + u.count) {
        return u.offset + (abs - u.start);
      }
    }
    return -1;
  };
}

// xLights decodes into a buffer of exactly the block's raw size: anything a
// block holds beyond it is dropped and anything missing stays zero.
// A long one is copied rather than viewed: the block cache counts a block as
// its raw size, and a view would keep the whole decode alive behind it.
export function fitToSize(decoded: Uint8Array, rawSize: number): Uint8Array {
  if (decoded.length === rawSize) return decoded;
  const out = new Uint8Array(rawSize);
  out.set(decoded.subarray(0, rawSize));
  return out;
}

interface CachedBlock {
  size: number;
  data: Promise<Uint8Array>;
  // While the block loads: the KeepRead of every reader waiting on it, and
  // whether one of them came without one (always kept). Cleared once it settles.
  loading: boolean;
  keeps: KeepRead[];
  always: boolean;
  // Abandoned: in the map until its rejection lands, but no longer served.
  dead: boolean;
}

// Decoded blocks, least recently used first out, bounded by total bytes.
// A decode that fails or is abandoned is not kept, so the next read tries again.
// Readers of one block share its load, and it is abandoned only when every one
// of them says it no longer needs it.
class BlockCache {
  limit: number;
  bytes = 0;
  entries = new Map<number, CachedBlock>();

  constructor(limit: number) {
    this.limit = limit;
  }

  get(block: number, load: (wanted: KeepRead) => Promise<Uint8Array>, keep?: KeepRead): Promise<Uint8Array> {
    const hit = this.entries.get(block);
    if (hit && !hit.dead) {
      if (hit.loading) {
        if (keep) {
          hit.keeps.push(keep);
        } else {
          hit.always = true;
        }
      }
      this.entries.delete(block);
      this.entries.set(block, hit);
      return hit.data;
    }
    const entry: CachedBlock = { size: 0, data: Promise.resolve(new Uint8Array(0)), loading: true, keeps: keep ? [keep] : [], always: !keep, dead: false };
    const wanted = (): boolean => {
      if (entry.always || entry.keeps.some((k) => k())) {
        return true;
      }
      entry.dead = true;
      return false;
    };
    entry.data = load(wanted);
    this.entries.set(block, entry);
    const settled = (): void => {
      entry.loading = false;
      entry.keeps = [];
    };
    entry.data.then(
      (d) => {
        settled();
        if (this.entries.get(block) !== entry) {
          return;
        }
        entry.size = d.length;
        this.bytes += d.length;
        this.evict(block);
      },
      () => {
        settled();
        if (this.entries.get(block) === entry) {
          this.entries.delete(block);
        }
      },
    );
    return entry.data;
  }

  evict(keep: number): void {
    for (const [key, e] of this.entries) {
      if (this.bytes <= this.limit) {
        return;
      }
      if (key === keep || e.size === 0) {
        continue;
      }
      this.entries.delete(key);
      this.bytes -= e.size;
    }
  }
}

// A RandomAccess over a browser File or Blob.
export function browserFileAccess(file: Blob): RandomAccess {
  return {
    size: file.size,
    async read(offset: number, length: number): Promise<Uint8Array> {
      const buf = await file.slice(offset, offset + length).arrayBuffer();
      return new Uint8Array(buf);
    },
  };
}

// Browser block decoder: zlib through DecompressionStream('deflate'), which is
// the zlib-wrapped format xLights writes (deflateInit/inflateInit). The output
// stops at rawSize, as xLights' inflate into a rawSize buffer does.
export const browserDecoder: BlockDecoder = async (compressed, rawSize, kind) => {
  if (kind === 'zstd') {
    throw new Error('this sequence is zstd-compressed and this decoder reads only zlib; pass a zstd decoder (zstdBlockDecoder)');
  }
  const out = new Uint8Array(rawSize);
  if (rawSize === 0) {
    return out;
  }
  const copy = new Uint8Array(compressed.length);
  copy.set(compressed);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  let pos = 0;
  try {
    while (pos < rawSize) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const take = Math.min(value.length, rawSize - pos);
      out.set(value.subarray(0, take), pos);
      pos += take;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return out;
};
