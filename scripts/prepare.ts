// Makes a browser-playable copy of an xLights sequence: an uncompressed v2.0
// .fseq with the same sparse ranges and the 'mf'/'sp' headers (no ED blobs),
// plus the show XML the sequence embeds, decompressed.
//
//   node scripts/prepare.ts <input.fseq> <outDir>
//
// Writes, inside <outDir> only:
//   sequence.fseq             always
//   xlights_rgbeffects.xml    from the 'XR' blob, when present
//   xlights_networks.xml      from the 'XN' blob, when present
//   sequence.xsq              from the 'XS' blob, when present

import fs from 'node:fs';
import path from 'node:path';
import { openFseq } from '../src/core/fseq.ts';
import type { FseqFile } from '../src/core/fseq.ts';
import { openFileAccess } from '../src/node/file.ts';
import { nodeDecoder, decompressEmbedded } from '../src/node/decoder.ts';

export interface PreparedFile {
  path: string;
  bytes: number;
  what: string;
}

export interface PrepareResult {
  files: PreparedFile[];
  mediaFile?: string;
}

const V2FSEQ_HEADER_SIZE = 32;
const V2FSEQ_SPARSE_RANGE_SIZE = 6;
const FSEQ_VARIABLE_HEADER_SIZE = 4;

const EMBEDDED_OUTPUTS: { code: string; name: string; what: string }[] = [
  { code: 'XR', name: 'xlights_rgbeffects.xml', what: 'layout (XR)' },
  { code: 'XN', name: 'xlights_networks.xml', what: 'networks (XN)' },
  { code: 'XS', name: 'sequence.xsq', what: 'sequence XML (XS)' },
];

// port of src-core/render/FSEQFile.cpp:195 roundTo4Internal
function roundTo4(i: number): number {
  const r = i % 4;
  return r === 0 ? i : i + 4 - r;
}

// port of src-core/render/FSEQFile.cpp:215 write2ByteUInt
function write2(b: Uint8Array, i: number, v: number): void {
  b[i] = v & 0xff;
  b[i + 1] = (v >>> 8) & 0xff;
}
// port of src-core/render/FSEQFile.cpp:219 write3ByteUInt
function write3(b: Uint8Array, i: number, v: number): void {
  b[i] = v & 0xff;
  b[i + 1] = (v >>> 8) & 0xff;
  b[i + 2] = (v >>> 16) & 0xff;
}
// port of src-core/render/FSEQFile.cpp:224 write4ByteUInt
function write4(b: Uint8Array, i: number, v: number): void {
  b[i] = v & 0xff;
  b[i + 1] = (v >>> 8) & 0xff;
  b[i + 2] = (v >>> 16) & 0xff;
  b[i + 3] = (v >>> 24) & 0xff;
}

interface HeaderInput {
  channelCount: number;
  frameCount: number;
  stepMs: number;
  ranges: { start: number; count: number }[];
  uniqueId: Uint8Array; // 8 bytes
  variableHeaders: { code: string; data: Uint8Array }[];
}

// port of src-core/render/FSEQFile.cpp:2138 V2FSEQFile::writeHeader
// for what this script writes: minor version 0, no compression (so no block
// table), at most 255 sparse ranges, every variable header inline.
export function buildV2UncompressedHeader(h: HeaderInput): Uint8Array {
  if (h.ranges.length > 255) {
    throw new Error(`a v2.0 header holds at most 255 sparse ranges, this sequence has ${h.ranges.length}`);
  }
  const headerSize = V2FSEQ_HEADER_SIZE + h.ranges.length * V2FSEQ_SPARSE_RANGE_SIZE;
  let dataOffset = headerSize;
  for (const v of h.variableHeaders) {
    dataOffset += FSEQ_VARIABLE_HEADER_SIZE + v.data.length;
  }
  dataOffset = roundTo4(dataOffset);
  if (dataOffset > 0xffff) {
    throw new Error(`header of ${dataOffset} bytes does not fit the 16-bit channel data offset`);
  }
  const header = new Uint8Array(dataOffset);
  header[0] = 0x50; // 'P'
  header[1] = 0x53; // 'S'
  header[2] = 0x45; // 'E'
  header[3] = 0x51; // 'Q'
  write2(header, 4, dataOffset);
  header[6] = 0; // minor
  header[7] = 2; // major
  write2(header, 8, headerSize);
  write4(header, 10, h.channelCount);
  write4(header, 14, h.frameCount);
  header[18] = h.stepMs;
  header[19] = 0;
  header[20] = 0; // compression none, no blocks
  header[21] = 0;
  header[22] = h.ranges.length;
  header[23] = 0;
  header.set(h.uniqueId.subarray(0, 8), 24);
  let pos = V2FSEQ_HEADER_SIZE;
  for (const r of h.ranges) {
    write3(header, pos, r.start);
    write3(header, pos + 3, r.count);
    pos += V2FSEQ_SPARSE_RANGE_SIZE;
  }
  for (const v of h.variableHeaders) {
    write2(header, pos, FSEQ_VARIABLE_HEADER_SIZE + v.data.length);
    header[pos + 2] = v.code.charCodeAt(0);
    header[pos + 3] = v.code.charCodeAt(1);
    header.set(v.data, pos + 4);
    pos += FSEQ_VARIABLE_HEADER_SIZE + v.data.length;
  }
  return header;
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// Resolves an output file name inside outDir, refusing anything that would
// land outside it: a name that escapes, or an existing symlink at the target.
function safeTarget(outDir: string, name: string, inputReal: string): string {
  const target = path.join(outDir, name);
  if (!isInside(target, outDir)) {
    throw new Error(`refusing to write ${target}: it is outside ${outDir}`);
  }
  let st: fs.Stats | undefined;
  try {
    st = fs.lstatSync(target);
  } catch {
    st = undefined;
  }
  if (st) {
    if (st.isSymbolicLink()) {
      throw new Error(`refusing to write ${target}: it is a symbolic link`);
    }
    if (!st.isFile()) {
      throw new Error(`refusing to write ${target}: it exists and is not a regular file`);
    }
    if (fs.realpathSync(target) === inputReal) {
      throw new Error(`refusing to write ${target}: it is the input file`);
    }
  }
  return target;
}

function nulTerminated(s: string): Uint8Array {
  const bytes = new TextEncoder().encode(s);
  const out = new Uint8Array(bytes.length + 1);
  out.set(bytes);
  return out;
}

async function writeFrames(fseq: FseqFile, fd: number, header: Uint8Array): Promise<number> {
  fs.writeSync(fd, header);
  let written = header.length;
  const cc = fseq.info.channelCount;
  const framesPerChunk = Math.max(1, Math.floor((4 * 1024 * 1024) / Math.max(cc, 1)));
  const chunk = new Uint8Array(framesPerChunk * cc);
  let inChunk = 0;
  for (let f = 0; f < fseq.info.frameCount; f++) {
    chunk.set(await fseq.readFrame(f), inChunk * cc);
    inChunk++;
    if (inChunk === framesPerChunk) {
      fs.writeSync(fd, chunk);
      written += chunk.length;
      inChunk = 0;
    }
  }
  if (inChunk > 0) {
    fs.writeSync(fd, chunk, 0, inChunk * cc);
    written += inChunk * cc;
  }
  return written;
}

export async function prepare(input: string, outDirArg: string): Promise<PrepareResult> {
  const inputReal = fs.realpathSync(path.resolve(input));
  fs.mkdirSync(path.resolve(outDirArg), { recursive: true });
  const outDir = fs.realpathSync(path.resolve(outDirArg));
  if (!fs.statSync(outDir).isDirectory()) {
    throw new Error(`${outDir} is not a directory`);
  }

  const src = await openFileAccess(inputReal);
  try {
    const fseq = await openFseq(src, nodeDecoder);
    const info = fseq.info;
    const ranges = info.sparseRanges;
    if (ranges.length > 255) {
      throw new Error(
        `${input} has ${ranges.length} sparse ranges; a v2.0 header holds 255 and this script does not merge them`,
      );
    }
    if (ranges.length > 0) {
      const total = ranges.reduce((s, r) => s + r.count, 0);
      if (total !== info.channelCount) {
        throw new Error(`${input}: sparse ranges cover ${total} channels but frames store ${info.channelCount}`);
      }
    }

    // Keep the source's unique id (initializeFromFSEQ copies it); v1 and ESEQ
    // have none, so use a time-based one as writeHeader does.
    const uniqueId = new Uint8Array(8);
    const magic = await src.read(0, 8);
    if (magic[0] !== 0x45 && magic[7] === 2 && src.size >= 32) {
      uniqueId.set(await src.read(24, 8));
    } else {
      new DataView(uniqueId.buffer).setBigUint64(0, BigInt(Date.now()) * 1000n, true);
    }

    const variableHeaders: { code: string; data: Uint8Array }[] = [];
    if (info.mediaFile !== undefined) {
      variableHeaders.push({ code: 'mf', data: nulTerminated(info.mediaFile) });
    }
    if (info.source !== undefined) {
      variableHeaders.push({ code: 'sp', data: nulTerminated(info.source) });
    }
    const header = buildV2UncompressedHeader({
      channelCount: info.channelCount,
      frameCount: info.frameCount,
      stepMs: info.stepMs,
      ranges,
      uniqueId,
      variableHeaders,
    });

    // Resolve every target before writing anything.
    const seqTarget = safeTarget(outDir, 'sequence.fseq', inputReal);
    const blobTargets = EMBEDDED_OUTPUTS.map((e) => ({ ...e, target: safeTarget(outDir, e.name, inputReal) }));

    const files: PreparedFile[] = [];
    const fd = fs.openSync(seqTarget, 'w');
    try {
      const bytes = await writeFrames(fseq, fd, header);
      files.push({
        path: seqTarget,
        bytes,
        what: `uncompressed v2.0 fseq, ${info.frameCount} frames x ${info.channelCount} channels, ${ranges.length} sparse ranges`,
      });
    } finally {
      fs.closeSync(fd);
    }

    for (const b of blobTargets) {
      const blob = await fseq.readEmbedded(b.code);
      if (!blob || blob.length === 0) {
        continue;
      }
      const xml = decompressEmbedded(blob);
      fs.writeFileSync(b.target, xml);
      files.push({ path: b.target, bytes: xml.length, what: b.what });
    }

    const result: PrepareResult = { files };
    if (info.mediaFile !== undefined) {
      result.mediaFile = info.mediaFile;
    }
    return result;
  } finally {
    await src.close();
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 2) {
    console.error('usage: node scripts/prepare.ts <input.fseq> <outDir>');
    process.exit(2);
  }
  try {
    const result = await prepare(args[0], args[1]);
    for (const f of result.files) {
      console.log(`wrote ${f.path} (${f.bytes} bytes): ${f.what}`);
    }
    if (result.mediaFile !== undefined) {
      console.log(`media file named in the sequence: ${result.mediaFile} (not copied)`);
    }
  } catch (err) {
    console.error(`prepare failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
