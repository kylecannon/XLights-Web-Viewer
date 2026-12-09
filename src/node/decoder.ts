// BlockDecoder for Node, on the zstd and zlib built into node:zlib.
import zlib from 'node:zlib';
import type { BlockDecoder } from '../core/fseq.ts';

// Decodes one block to exactly rawSize bytes. A block's byte range can hold
// more than one zstd frame (FSEQFile.cpp bulkWorker); zstdDecompressSync
// decodes concatenated frames in one call. zlib uses Z_SYNC_FLUSH as xLights'
// inflate(Z_SYNC_FLUSH) does, so a truncated block gives what it holds.
// The output is cut to, or zero-padded up to, rawSize; the size in the zstd
// frame header is never used.
export const nodeDecoder: BlockDecoder = (compressed, rawSize, kind) => {
  if (rawSize === 0) {
    return new Uint8Array(0);
  }
  const decoded: Uint8Array =
    kind === 'zstd'
      ? zlib.zstdDecompressSync(compressed)
      : zlib.inflateSync(compressed, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
  if (decoded.length === rawSize) {
    return decoded;
  }
  if (decoded.length > rawSize) {
    return decoded.subarray(0, rawSize);
  }
  const out = new Uint8Array(rawSize);
  out.set(decoded);
  return out;
};

// Decompresses a whole embedded ED blob (XR, XN, XS). FSEQFileIO.cpp
// zstdCompress writes these as zstd at level 3 with no size known up front.
export function decompressEmbedded(blob: Uint8Array): Uint8Array {
  return zlib.zstdDecompressSync(blob);
}
