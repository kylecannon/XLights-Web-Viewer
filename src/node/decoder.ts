// BlockDecoder for Node, on the zstd and zlib built into node:zlib.
import zlib from 'node:zlib';
import type { BlockDecoder } from '../core/fseq.ts';
import { blockLimit, checkZstdFrames, EMBEDDED_LIMIT, tooLarge, windowLogMax } from '../core/decode-limit.ts';

// node:zlib options that stop decoding past `limit` bytes of output (an
// ERR_BUFFER_TOO_LARGE error) and refuse a zstd window larger than
// windowLimit(limit) (ZSTD_error_frameParameter_windowTooLarge) before it is
// allocated. zlib's window is 32 KiB at most and needs no limit. zstd data is
// also checked with checkZstdFrames first, as the page checks it, so both
// refuse the same blocks.
export function limitedOptions(kind: 'zstd' | 'zlib', limit: number): zlib.ZstdOptions & zlib.ZlibOptions {
  if (kind === 'zstd') return { maxOutputLength: limit, params: { [zlib.constants.ZSTD_d_windowLogMax]: windowLogMax(limit) } };
  return { maxOutputLength: limit, finishFlush: zlib.constants.Z_SYNC_FLUSH };
}

// The error a limited decode gives, said as the page decoder says it when the
// limit was what stopped it.
export function limitedError(err: Error, what: string, limit: number): Error {
  const code = (err as { code?: string }).code;
  if (code === 'ERR_BUFFER_TOO_LARGE' || code === 'ZSTD_error_frameParameter_windowTooLarge') return new Error(tooLarge(what, limit));
  return err;
}

// Decodes one block to exactly rawSize bytes. A block's byte range can hold
// more than one zstd frame (FSEQFile.cpp bulkWorker); zstdDecompressSync
// decodes concatenated frames in one call. zlib uses Z_SYNC_FLUSH as xLights'
// inflate(Z_SYNC_FLUSH) does, so a truncated block gives what it holds.
// The output is cut to, or zero-padded up to, rawSize, in a copy (a view of a
// long decode would keep all of it alive in the block cache); the size in the
// zstd frame header is never used. A block that would decode to more than
// blockLimit(rawSize) throws.
export const nodeDecoder: BlockDecoder = (compressed, rawSize, kind) => {
  if (rawSize === 0) {
    return new Uint8Array(0);
  }
  const limit = blockLimit(rawSize);
  const what = `A ${rawSize}-byte block`;
  let decoded: Uint8Array;
  if (kind === 'zstd') checkZstdFrames(compressed, limit, what);
  try {
    decoded =
      kind === 'zstd'
        ? zlib.zstdDecompressSync(compressed, limitedOptions(kind, limit))
        : zlib.inflateSync(compressed, limitedOptions(kind, limit));
  } catch (err) {
    throw err instanceof Error ? limitedError(err, what, limit) : err;
  }
  if (decoded.length === rawSize) {
    return decoded;
  }
  const out = new Uint8Array(rawSize);
  out.set(decoded.subarray(0, rawSize));
  return out;
};

// Decompresses a whole embedded ED blob (XR, XN, XS). FSEQFileIO.cpp
// zstdCompress writes these as zstd at level 3 with no size known up front.
// One that would decode to more than EMBEDDED_LIMIT throws.
export function decompressEmbedded(blob: Uint8Array): Uint8Array {
  checkZstdFrames(blob, EMBEDDED_LIMIT, 'A file embedded in the .fseq');
  try {
    return zlib.zstdDecompressSync(blob, limitedOptions('zstd', EMBEDDED_LIMIT));
  } catch (err) {
    throw err instanceof Error ? limitedError(err, 'A file embedded in the .fseq', EMBEDDED_LIMIT) : err;
  }
}
