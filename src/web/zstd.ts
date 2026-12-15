// zstd for the browser, on fzstd (pure JavaScript). Imports only fzstd and our
// own files, so Node runs it in tests as it is.

import { decompress, Decompress } from 'fzstd';
import { browserDecoder } from '../core/fseq.ts';
import type { BlockDecoder } from '../core/fseq.ts';
import { blockLimit, checkZstdFrames, EMBEDDED_LIMIT, tooLarge } from '../core/decode-limit.ts';

export { declaredContentSize } from '../core/zstd-frames.ts';

// Decodes zstd data that may not decode to more than `limit` bytes, refusing
// it before fzstd allocates anything larger. fzstd sets aside a frame's
// declared size, or when it declares none (or 0) its window, then for such a
// frame keeps every block it decodes. So the frame headers are checked first
// (checkZstdFrames), and when a frame declares no size the data is decoded a
// block at a time with a running total. When every frame declares its size
// (all of the 287,932 blocks measured), fzstd's own decompress runs as before.
// With `size` (a block's raw size), what a frame with no size gives is copied
// into a buffer of that size as it comes, so nothing past it is held, and the
// result is that buffer: cut to size, or zero-padded.
function decodeLimited(data: Uint8Array, limit: number, what: string, size?: number): Uint8Array {
  if (!checkZstdFrames(data, limit, what).unsized) return decompress(data);
  const sized = size === undefined ? undefined : new Uint8Array(size);
  const parts: Uint8Array[] = [];
  let total = 0;
  const stream = new Decompress((chunk) => {
    if (total + chunk.length > limit) throw new Error(tooLarge(what, limit));
    if (sized) {
      if (total < sized.length) sized.set(chunk.subarray(0, sized.length - total), total);
    } else parts.push(chunk);
    total += chunk.length;
  });
  stream.push(data, true);
  if (sized) return sized;
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// xLights decodes a block into a buffer of exactly its raw size: anything the
// block holds beyond it is dropped and anything missing stays zero.
// A long one is copied rather than viewed: the block cache counts a block as
// its raw size, and a view would keep the whole decode alive behind it.
function fitToSize(decoded: Uint8Array, rawSize: number): Uint8Array {
  if (decoded.length === rawSize) return decoded;
  const out = new Uint8Array(rawSize);
  out.set(decoded.subarray(0, rawSize));
  return out;
}

// Decodes one zstd block to exactly rawSize bytes, as xLights' bulkWorker does
// (port of src-core/render/FSEQFile.cpp:1283 bulkWorker: frames decode in turn
// until rawSize bytes are out; a short block is zero-padded).
//
// fzstd is never handed an output buffer. Its frame-header reader (rzfh in
// fzstd 0.1.1) compares that argument with the number 1, and a Uint8Array
// compared with a number is turned into a string of every byte first: a
// 2.9 MB block took 46 ms that way and 12 ms without (Node 26, fzstd 0.1.1).
// Without a buffer, a frame that declares its size
// (as current xLights writes them) is decoded straight into an array of that
// size, which is returned as it is when it is the only frame.
//
// A block that would decode to more than blockLimit(rawSize) throws.
export function decodeZstdBlock(compressed: Uint8Array, rawSize: number): Uint8Array {
  if (rawSize === 0) return new Uint8Array(0);
  return fitToSize(decodeLimited(compressed, blockLimit(rawSize), `A ${rawSize}-byte block`, rawSize), rawSize);
}

// BlockDecoder for openFseq in the browser: zstd through fzstd, zlib through
// the DecompressionStream decoder in core/fseq.ts.
export const zstdBlockDecoder: BlockDecoder = (compressed, rawSize, kind) => {
  if (kind === 'zlib') return browserDecoder(compressed, rawSize, kind);
  return decodeZstdBlock(compressed, rawSize);
};

// Decompresses a whole embedded ED blob (XR, XN, XS). FSEQFileIO.cpp
// zstdCompress writes each as one zstd frame at level 3; fzstd sizes the output.
// One that would decode to more than EMBEDDED_LIMIT throws.
export function decompressEmbedded(bytes: Uint8Array): Uint8Array {
  return decodeLimited(bytes, EMBEDDED_LIMIT, 'A file embedded in the .fseq');
}
