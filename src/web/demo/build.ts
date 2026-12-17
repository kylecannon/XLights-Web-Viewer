// The demo show's sequence, block by block: an fseq 2.2 with zlib blocks laid
// out as xLights' writer lays them (show-writer.ts fseqBlockPlan), each block
// rendered and compressed on its own, so the whole sequence (about 400 MB
// uncompressed) is never held at once. Compressed with the browser's own
// CompressionStream('deflate'), the zlib-wrapped stream xLights writes and
// core/fseq.ts reads back through DecompressionStream.
//
// Pure: no DOM and no Worker. worker.ts runs jobRunner() in web workers,
// index.ts runs the rest in the page's own thread when asked (Node, the
// tests).
//
//   FSEQ_PLAN          the blocks, as [first frame, frames]
//   blockRenderer()    block k's raw channels; builds the layout once
//   deflate(raw)       zlib, as xLights writes a block
//   fseqHeader(sizes)  the header with its block table filled in
//   jobRunner()        one worker's work: a job in, its replies out

import { loadShowLayout } from '../../core/show.ts';
import { FSEQ_V2_BLOCK_ENTRY, FSEQ_V2_FIXED_HEADER, fseqBlockPlan, fseqV2Header } from '../../core/show-writer.ts';
import { demoEffects } from './effects.ts';
import { FRAMES, STEP_MS } from './score.ts';
import { songWav, synthSong } from './song.ts';
import { CHANNEL_COUNT, yardExtents, yardFiles, yardLayoutText } from './yard.ts';
import type { YardFiles } from './yard.ts';

export const SONG_FILE = 'demo-beat.wav';
const SOURCE = 'xlights-web-viewer demo show';
const UNIQUE_ID = 1765000000000124n;

export const FSEQ_PLAN = fseqBlockPlan(CHANNEL_COUNT, FRAMES);

// A function giving block k's channels, frame after frame. Each call returns
// a fresh array, which the caller may keep.
export function blockRenderer(): (block: number) => Uint8Array {
  const layout = loadShowLayout(yardLayoutText());
  if (layout.skipped.length > 0) throw new Error(`the demo layout skips ${layout.skipped.map((s) => s.name).join(', ')}`);
  const render = demoEffects(layout);
  return (k: number): Uint8Array => {
    const [first, count] = FSEQ_PLAN.blocks[k];
    const raw = new Uint8Array(count * CHANNEL_COUNT);
    for (let j = 0; j < count; j++) render(first + j, raw.subarray(j * CHANNEL_COUNT, (j + 1) * CHANNEL_COUNT));
    return raw;
  };
}

export async function deflate(raw: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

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
//        { type: 'song' }
//        { type: 'yard', aspect }
//   out  { type: 'block', index, bytes }  each block, compressed (its buffer
//                                         listed to transfer)
//        { type: 'done' }                 the blocks asked for are all sent
//        { type: 'song', wav }            the song as a WAV
//        { type: 'yard', files, extents } the yard's files, the camera fitted
//                                         to aspect, and yardExtents()
//        { type: 'error', message }

export type WorkerJob = { type: 'blocks'; from: number; to: number } | { type: 'song' } | { type: 'yard'; aspect: number };
export type WorkerReply =
  | { type: 'block'; index: number; bytes: Uint8Array<ArrayBuffer> }
  | { type: 'done' }
  | { type: 'song'; wav: Blob }
  | { type: 'yard'; files: YardFiles; extents: number[][] }
  | { type: 'error'; message: string };
export type PostReply = (reply: WorkerReply, transfer?: Transferable[]) => void;

// One worker's handler, keeping its renderer from job to job. Every job ends
// in a reply: 'done', 'song', 'yard' or 'error'.
export function jobRunner(): (job: WorkerJob, post: PostReply) => Promise<void> {
  let render: ((block: number) => Uint8Array) | undefined;
  return async (job, post) => {
    try {
      if (job.type === 'song') {
        post({ type: 'song', wav: songWav(await synthSong()) });
        return;
      }
      if (job.type === 'yard') {
        post({ type: 'yard', files: yardFiles(job.aspect), extents: yardExtents() });
        return;
      }
      render ??= blockRenderer();
      for (let k = job.from; k < job.to; k++) {
        const bytes = await deflate(render(k) as Uint8Array<ArrayBuffer>);
        post({ type: 'block', index: k, bytes }, [bytes.buffer]);
      }
      post({ type: 'done' });
    } catch (err) {
      post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  };
}
