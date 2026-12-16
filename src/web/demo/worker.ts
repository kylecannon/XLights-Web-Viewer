// A web worker making part of the demo show (index.ts starts a few of them):
// blocks of the sequence, rendered and compressed (build.ts), the song
// (song.ts), or the yard's files with the camera fitted (yard.ts), which
// takes the page's thread about 300 ms. Same origin, so the page's
// script-src 'self' covers it (with no worker-src the policy falls back to
// script-src).
//
//   in   { type: 'blocks', from, to }   blocks from..to-1
//        { type: 'song' }
//        { type: 'yard', aspect }
//   out  { type: 'block', index, bytes }  each block, compressed (transferred)
//        { type: 'done' }                 the blocks asked for are all sent
//        { type: 'song', wav }            the song as a WAV
//        { type: 'yard', files }
//        { type: 'error', message }

import { blockRenderer, deflate } from './build.ts';
import { songWav, synthSong } from './song.ts';
import { yardFiles } from './yard.ts';
import type { YardFiles } from './yard.ts';

export type WorkerJob = { type: 'blocks'; from: number; to: number } | { type: 'song' } | { type: 'yard'; aspect: number };
export type WorkerReply =
  | { type: 'block'; index: number; bytes: Uint8Array<ArrayBuffer> }
  | { type: 'done' }
  | { type: 'song'; wav: Blob }
  | { type: 'yard'; files: YardFiles }
  | { type: 'error'; message: string };

// The worker's global scope, as much of it as is used here (the project's
// types are the page's, which give self a window's postMessage).
interface Scope {
  onmessage: ((e: MessageEvent<WorkerJob>) => void) | null;
  postMessage(reply: WorkerReply, transfer?: Transferable[]): void;
}
const scope = self as unknown as Scope;

let render: ((block: number) => Uint8Array) | undefined;

scope.onmessage = (e) => {
  void (async () => {
    const job = e.data;
    try {
      if (job.type === 'song') {
        scope.postMessage({ type: 'song', wav: songWav(await synthSong()) });
        return;
      }
      if (job.type === 'yard') {
        scope.postMessage({ type: 'yard', files: yardFiles(job.aspect) });
        return;
      }
      render ??= blockRenderer();
      for (let k = job.from; k < job.to; k++) {
        const bytes = await deflate(render(k) as Uint8Array<ArrayBuffer>);
        scope.postMessage({ type: 'block', index: k, bytes }, [bytes.buffer]);
      }
      scope.postMessage({ type: 'done' });
    } catch (err) {
      scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  })();
};
