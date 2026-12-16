// The demo show's sequence, block by block: an fseq 2.2 with zlib blocks laid
// out as xLights' writer lays them (show-writer.ts fseqBlockPlan), each block
// rendered and compressed on its own, so the whole sequence (about 400 MB
// uncompressed) is never held at once. Compressed with the browser's own
// CompressionStream('deflate'), the zlib-wrapped stream xLights writes and
// core/fseq.ts reads back through DecompressionStream.
//
// Pure: no DOM and no Worker. worker.ts runs it in web workers, index.ts in
// the page's own thread when asked (Node, the tests).
//
//   FSEQ_PLAN          the blocks, as [first frame, frames]
//   blockRenderer()    block k's raw channels; builds the layout once
//   deflate(raw)       zlib, as xLights writes a block
//   fseqHeader(sizes)  the header with its block table filled in

import { loadShowLayout } from '../../core/show.ts';
import { FSEQ_V2_BLOCK_ENTRY, FSEQ_V2_FIXED_HEADER, fseqBlockPlan, fseqV2Header } from '../../core/show-writer.ts';
import { demoEffects } from './effects.ts';
import { FRAMES, STEP_MS } from './score.ts';
import { CHANNEL_COUNT, yardLayoutText } from './yard.ts';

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
