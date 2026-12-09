// zstd for the browser, on fzstd (pure JavaScript). Imports only fzstd and our
// own files, so Node runs it in tests as it is.

import { decompress } from 'fzstd';
import { browserDecoder } from '../core/fseq.ts';
import type { BlockDecoder } from '../core/fseq.ts';

const ZSTD_MAGIC = 0xfd2fb528;

// The Frame_Content_Size a zstd frame header declares, or undefined when the
// data does not start with a zstd frame or the header leaves the size out.
// RFC 8878 section 3.1.1.1 (frame header): descriptor bits 7-6 give the size
// field's width (0, 2, 4 or 8 bytes; 0 means 1 byte when single-segment),
// bit 5 is single-segment (no window descriptor), bits 1-0 the dictionary id
// width (0, 1, 2 or 4 bytes). A 2-byte size is stored minus 256.
export function declaredContentSize(d: Uint8Array): number | undefined {
  if (d.length < 6) return undefined;
  const magic = (d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24)) >>> 0;
  if (magic !== ZSTD_MAGIC) return undefined;
  const fhd = d[4];
  const fcsFlag = fhd >> 6;
  const singleSegment = (fhd >> 5) & 1;
  const didFlag = fhd & 3;
  const fcsBytes = fcsFlag === 0 ? singleSegment : 1 << fcsFlag;
  if (fcsBytes === 0) return undefined;
  const at = 5 + (singleSegment ? 0 : 1) + [0, 1, 2, 4][didFlag];
  if (at + fcsBytes > d.length) return undefined;
  let size = 0;
  for (let i = fcsBytes - 1; i >= 0; i--) size = size * 256 + d[at + i];
  return fcsBytes === 2 ? size + 256 : size;
}

// xLights decodes a block into a buffer of exactly its raw size: anything the
// block holds beyond it is dropped and anything missing stays zero.
function fitToSize(decoded: Uint8Array, rawSize: number): Uint8Array {
  if (decoded.length === rawSize) return decoded;
  if (decoded.length > rawSize) return decoded.subarray(0, rawSize);
  const out = new Uint8Array(rawSize);
  out.set(decoded);
  return out;
}

// Decodes one zstd block to exactly rawSize bytes, as xLights' bulkWorker does
// (port of src-core/render/FSEQFile.cpp:1283 bulkWorker: frames decode in turn
// until rawSize bytes are out; a short block is zero-padded).
//
// fzstd 0.1.1 decodes straight into a caller's buffer only when that buffer is
// exactly the size of a single frame: a second concatenated frame or a frame
// larger than the buffer makes it throw, and a frame with no declared size
// cannot be checked to fit. So the exact-size buffer is used only when the first frame says
// it holds rawSize bytes, and anything else (or a throw there) is decoded with
// fzstd sizing the output itself, then cut or padded to rawSize.
export function decodeZstdBlock(compressed: Uint8Array, rawSize: number): Uint8Array {
  if (rawSize === 0) return new Uint8Array(0);
  if (declaredContentSize(compressed) === rawSize) {
    try {
      const out = new Uint8Array(rawSize);
      const got = decompress(compressed, out);
      if (got === out) return out;
    } catch {
      // more than one frame in the block: decode below without a buffer
    }
  }
  return fitToSize(decompress(compressed), rawSize);
}

// BlockDecoder for openFseq in the browser: zstd through fzstd, zlib through
// the DecompressionStream decoder in core/fseq.ts.
export const zstdBlockDecoder: BlockDecoder = (compressed, rawSize, kind) => {
  if (kind === 'zlib') return browserDecoder(compressed, rawSize, kind);
  return decodeZstdBlock(compressed, rawSize);
};

// Decompresses a whole embedded ED blob (XR, XN, XS). FSEQFileIO.cpp
// zstdCompress writes each as one zstd frame at level 3; fzstd sizes the output.
export function decompressEmbedded(bytes: Uint8Array): Uint8Array {
  return decompress(bytes);
}
