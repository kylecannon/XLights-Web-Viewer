// How much a compressed block or embedded file in an .fseq may decode to. A
// zstd frame header can declare gigabytes in a few bytes, and a frame without a
// declared size can repeat one byte for as long as it likes; every decoder
// (src/web/zstd.ts, src/node/decoder.ts, tools/live-engine.ts) refuses past
// these, so a crafted file is a read error rather than an allocation.
//
// Measured on 287,932 blocks (the owner's show and the fake shows, December
// 2026): every block is one frame that declares exactly its raw size, as
// xLights' and FPP's writer (FSEQFile.cpp) compresses each block's frames and
// nothing else, so the margin is for writers not seen. xLights decodes into a
// buffer of the raw size and drops anything past it; up to 1 MiB past the raw
// size is still read here and cut the same way.

import { frameHeaders } from './zstd-frames.ts';

const MiB = 1024 * 1024;

// The raw size a block may have, and the channel count a frame may have, both
// from the .fseq header (fseq.ts openFseq refuses a file past either). The
// limits below scale with the raw size, so without this a header claiming 50
// million channels lets a few KB of zstd decode to gigabytes. The largest
// block measured is 4.3 MiB (the 750k-light fake show), the owner's 70 KiB.
// xLights since 2.1 splits a sequence into up to 4095 blocks (64 KiB each, or
// 10 frames for the first and at least 2 after), so a block passes 128 MiB
// only past 500 GB of sequence. A 2.0 file has at most 255: one of the fake
// show's 2.27 million channels passes it after about 15,000 frames (6 minutes
// at 25 ms), and is refused.
export const MAX_BLOCK_BYTES = 128 * MiB;

// The channel count a frame may have, from the same header. Each frame read
// is a fresh array of it, and the page keeps 24 read ahead (src/web/frames.ts
// FrameCache), so frames of MAX_BLOCK_BYTES would hold 3 GiB. 4 Mi channels
// is 1.4 million RGB lights, 1.8 times the largest measured (2,268,752, the
// 750k-light fake show); 24 frames of it are 96 MiB.
export const MAX_CHANNELS = 4 * MiB;

// A block's raw size is its frames x the stored channel count.
export function blockLimit(rawSize: number): number {
  return rawSize + MiB;
}

// XR, XN and XS (the layout, networks and .xsq xLights embeds). The largest
// seen is 1.35 MB; the 750k-light fake show's xlights_rgbeffects.xml is 1.8 MB.
export const EMBEDDED_LIMIT = 64 * MiB;

// The largest window, as the log2 that native zstd's ZSTD_d_windowLogMax
// takes, that a block of this limit may ask for. A frame without a declared
// size gets its window from the compression level, not the data: 2 MiB at
// level 3, 8 MiB up to 19, then 32, 64 and 128 MiB at levels 20 to 22, which
// xLights' serial writer (FSEQFile.cpp ZSTD_initCStream, no size given)
// writes for a block of any size. 2^27 is zstd's own default limit
// (ZSTD_WINDOWLOG_LIMIT_DEFAULT); a block whose limit is larger may have a
// window that large, rounded up to a power of two. 31 is native zstd's most on
// a 64-bit build.
export function windowLogMax(limit: number): number {
  return Math.min(31, Math.max(27, Math.ceil(Math.log2(limit))));
}

// The same, in bytes: a power of two, so the page and native zstd refuse the
// same windows.
export function windowLimit(limit: number): number {
  return 2 ** windowLogMax(limit);
}

// The most zstd frames one block or embedded file may hold. xLights writes
// one per block. fzstd reads each frame of a stream in a nested call and sets
// aside each one's window, so thousands of tiny frames overflow the page's
// stack or cost seconds where native zstd takes a millisecond.
export const MAX_FRAMES = 64;

export function tooLarge(what: string, limit: number): string {
  return `${what} decodes to more than the ${limit} bytes allowed for it: the .fseq is damaged or was not written by xLights`;
}

// Checks zstd data against a limit from its frame headers alone, before any
// decoder allocates: at most MAX_FRAMES frames, the sizes they declare adding
// up to no more than the limit, no window over windowLimit, and the windows of
// the frames that declare no size (or 0, which fzstd reads the same way)
// adding up to no more than windowLimit either, since fzstd sets each one
// aside. Throws with the reason; returns whether any frame left its size out,
// as fzstd then keeps every block it decodes and the output is counted as it
// comes. Every zstd decoder here runs it, so the page and the lights' sender
// refuse the same blocks.
export function checkZstdFrames(data: Uint8Array, limit: number, what: string): { unsized: boolean } {
  const frames = frameHeaders(data);
  if (frames.length > MAX_FRAMES) {
    throw new Error(`${what} holds ${frames.length} zstd frames, more than the ${MAX_FRAMES} allowed: the .fseq is damaged or was not written by xLights`);
  }
  const maxWindow = windowLimit(limit);
  let declared = 0;
  let windows = 0;
  let unsized = false;
  for (const h of frames) {
    if (h.declared) declared += h.declared;
    else {
      unsized = true;
      windows += h.window;
    }
    if (declared > limit || h.window > maxWindow || windows > maxWindow) throw new Error(tooLarge(what, limit));
  }
  return { unsized };
}
