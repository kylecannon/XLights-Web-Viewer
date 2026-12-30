// The making of the demo show: its sequence, block by block, an fseq 2.2 with
// zlib blocks laid out as xLights' writer lays them (show-writer.ts
// fseqBlockPlan), each block rendered and compressed on its own, so the whole
// sequence (about 680 MB uncompressed) is never held at once; and its pictures.
// Compressed with the browser's own CompressionStream('deflate'), the
// zlib-wrapped stream xLights writes and core/fseq.ts reads back through
// DecompressionStream.
//
// Pure: no DOM and no Worker. worker.ts runs jobRunner() in web workers; the
// tests run makeHere() in Node.
//
//   blockRenderer()    block k's raw channels: the lights (effects.ts), then
//                      everything else (machines.ts); builds the layout once
//   pictureFiles()     the pictures the yard names (pictures.ts), as PNGs
//   deflate(raw)       zlib, as xLights writes a block
//   jobRunner()        one worker's work: a job in, its replies out (plan.ts)
//   makeHere()         all of it in this thread

import { loadShowLayout } from '../../core/show.ts';
import { demoEffects } from './effects.ts';
import { demoMachines } from './machines.ts';
import { encodePng, PICTURES } from './pictures.ts';
import { CHANNEL_COUNT, FSEQ_PLAN } from './plan.ts';
import type { Made, PostReply, WorkerJob } from './plan.ts';
import { yardExtents, yardFiles, yardLayoutText } from './yard.ts';

// A function giving block k's channels, frame after frame. Each call returns
// a fresh array, which the caller may keep.
export function blockRenderer(): (block: number) => Uint8Array {
  const layout = loadShowLayout(yardLayoutText());
  if (layout.skipped.length > 0) throw new Error(`the demo layout skips ${layout.skipped.map((s) => s.name).join(', ')}`);
  const lights = demoEffects(layout);
  const machines = demoMachines(layout);
  return (k: number): Uint8Array => {
    const [first, count] = FSEQ_PLAN.blocks[k];
    const raw = new Uint8Array(count * CHANNEL_COUNT);
    for (let j = 0; j < count; j++) {
      const frame = raw.subarray(j * CHANNEL_COUNT, (j + 1) * CHANNEL_COUNT);
      lights(first + j, frame);
      machines(first + j, frame);
    }
    return raw;
  };
}

// By file name.
export function pictureFiles(): Promise<[string, Uint8Array<ArrayBuffer>][]> {
  return Promise.all(
    PICTURES.map(async (paint): Promise<[string, Uint8Array<ArrayBuffer>]> => {
      const p = paint();
      return [p.file, await encodePng(p, deflate)];
    }),
  );
}

export async function deflate(raw: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// One worker's handler, keeping its renderer from job to job. Every job ends
// in a reply: 'done', 'yard', 'pictures' or 'error'.
export function jobRunner(): (job: WorkerJob, post: PostReply) => Promise<void> {
  let render: ((block: number) => Uint8Array) | undefined;
  return async (job, post) => {
    try {
      if (job.type === 'yard') {
        post({ type: 'yard', files: yardFiles(job.aspect), extents: yardExtents() });
        return;
      }
      if (job.type === 'pictures') {
        const files = await pictureFiles();
        post({ type: 'pictures', files }, files.map(([, bytes]) => bytes.buffer));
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

// The whole show but for its song in this thread, block after block: onBlock
// at each. index.ts makes it in workers unless it is given this. Stops at the
// next block once the signal aborts, with its reason.
export async function makeHere(aspect: number, signal: AbortSignal, onBlock: () => void): Promise<Made> {
  const render = blockRenderer();
  const blocks: Uint8Array<ArrayBuffer>[] = [];
  for (let k = 0; k < FSEQ_PLAN.blocks.length; k++) {
    signal.throwIfAborted();
    blocks.push(await deflate(render(k) as Uint8Array<ArrayBuffer>));
    onBlock();
  }
  return { blocks, yard: yardFiles(aspect), extents: yardExtents(), pictures: await pictureFiles() };
}
