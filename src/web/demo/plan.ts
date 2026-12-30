// What the page knows of the demo show before its workers have made any of it:
// the sequence's size and blocks, the header that goes before them, and the
// site's files its first frame draws. Apart from yard.ts, which these come
// from, so the page does not download the yard's own code: only the workers
// use it, and on a slow connection it is time before the first frame.
//
//   FSEQ_PLAN          the blocks, as [first frame, frames]
//   fseqHeader(sizes)  the header with its block table filled in
//   WorkerJob, WorkerReply
//                      what the page and a worker say to each other

import { FSEQ_V2_BLOCK_ENTRY, FSEQ_V2_FIXED_HEADER, fseqBlockPlan, fseqV2Header } from '../../core/show-writer.ts';
import { FRAMES, SONG_FILE, STEP_MS } from './song.ts';
import type { YardFiles } from './yard.ts';

export const DEMO_TITLE = 'Demo show';

// Channels stored per frame: every prop's, rounded up to a multiple of 4. The
// test "demo layout" (test/demo.test.ts) keeps this what the yard has.
export const CHANNEL_COUNT = 168_820;

// xLights' small meshes (by path under meshobjects/) and the Label fonts' sizes
// (the sign's words and the controller's name). index.ts asks for them while
// the workers build, so they do not wait for the show to open. The singer's are
// not among them, as a Skull's meshes come after the first frame
// (../builtin-meshes.ts). The test "demo assets" (test/demo.test.ts) keeps this
// what the yard draws.
export const YARD_ASSETS: { readonly meshes: readonly string[]; readonly labelSizes: readonly number[] } = {
  meshes: ['SimpleMovingHead/MovingHeadBase.obj', 'SimpleMovingHead/MovingHeadYoke.obj', 'SimpleMovingHead/MovingHead.obj', 'controller/controller.obj'],
  labelSizes: [20, 40],
};

// ------------------------------------------------------------------ the sequence

const SOURCE = 'xlights-web-viewer demo show';
const UNIQUE_ID = 1765000000000124n;

export const FSEQ_PLAN = fseqBlockPlan(CHANNEL_COUNT, FRAMES);

// The header for blocks of these compressed sizes, in FSEQ_PLAN's order.
export function fseqHeader(sizes: readonly number[]): Uint8Array<ArrayBuffer> {
  const head = fseqV2Header(
    { channelCount: CHANNEL_COUNT, frameCount: FRAMES, stepMs: STEP_MS, uniqueId: UNIQUE_ID, mediaFile: SONG_FILE, source: SOURCE },
    // 2.2, as xLights' writer marks a file that asked for 2.3 features and
    // needed none (tools/fake-show.ts writeFseq).
    { minor: 2, maxBlocks: FSEQ_PLAN.maxBlocks, compression: 'zlib' },
  );
  const dv = new DataView(head.buffer);
  FSEQ_PLAN.blocks.forEach(([first], k) => {
    dv.setUint32(FSEQ_V2_FIXED_HEADER + k * FSEQ_V2_BLOCK_ENTRY, first, true);
    dv.setUint32(FSEQ_V2_FIXED_HEADER + k * FSEQ_V2_BLOCK_ENTRY + 4, sizes[k], true);
  });
  return head as Uint8Array<ArrayBuffer>;
}

// ------------------------------------------------------------------ a worker's jobs
//
//   in   { type: 'blocks', from, to }   blocks from..to-1
//        { type: 'yard', aspect }
//        { type: 'pictures' }
//   out  { type: 'block', index, bytes }  each block, compressed (its buffer
//                                         listed to transfer)
//        { type: 'done' }                 the blocks asked for are all sent
//        { type: 'yard', files, extents } the yard's files, the cameras fitted
//                                         to aspect, and yardExtents()
//        { type: 'pictures', files }      build.ts pictureFiles()
//        { type: 'error', message }

export type WorkerJob = { type: 'blocks'; from: number; to: number } | { type: 'yard'; aspect: number } | { type: 'pictures' };
export type WorkerReply =
  | { type: 'block'; index: number; bytes: Uint8Array<ArrayBuffer> }
  | { type: 'done' }
  | { type: 'yard'; files: YardFiles; extents: number[][] }
  | { type: 'pictures'; files: [string, Uint8Array<ArrayBuffer>][] }
  | { type: 'error'; message: string };
export type PostReply = (reply: WorkerReply, transfer?: Transferable[]) => void;

// The whole show but for its song.
export interface Made {
  blocks: Uint8Array<ArrayBuffer>[]; // in FSEQ_PLAN's order
  yard: YardFiles;
  extents: number[][]; // yardExtents()
  pictures: [string, Uint8Array<ArrayBuffer>][];
}
