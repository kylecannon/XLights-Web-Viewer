// The demo show, made up in the browser when a visitor asks for it: a modern
// house, about 60,000 lights, a 56 s song synthesised in code and the
// sequence that follows it. Loaded only on that click (app.tsx imports it
// lazily), and opened through the viewer's normal loader as a folder of files
// in memory.
//
//   demoFiles(o)   the show folder's files, by path
//   demoFolder(o)  those files as a ShowFolder (sources/folder.ts
//                  memoryFolder), made anew at each call. Nothing here keeps
//                  it: once another show opens, the page lets go of it and
//                  its memory (about 25 MB: 20 MB of compressed fseq, a
//                  5 MB song and the house) can be freed.
//
// The sequence and the song are made in a few web workers (worker.ts), a
// block of frames at a time (build.ts), so the page stays responsive and
// never holds the uncompressed sequence. With workers: 0 they are made in
// this thread instead (Node, the tests). Aborting the signal stops the
// workers at once.
//
// Nothing is fetched and nothing comes from anyone's real show.

import { xsqText } from '../../core/show-writer.ts';
import { memoryFolder } from '../sources/folder.ts';
import type { ShowFolder } from '../sources/folder.ts';
import { blockRenderer, deflate, FSEQ_PLAN, fseqHeader, SONG_FILE } from './build.ts';
import { beatMarks, FRAMES, sectionMarks, STEP_MS } from './score.ts';
import { songWav, synthSong } from './song.ts';
import { HOUSE_FILE, HOUSE_MTL, PROPS, yardFiles } from './yard.ts';
import type { YardFiles } from './yard.ts';
import type { WorkerJob, WorkerReply } from './worker.ts';

export { SONG_FILE };
export const DEMO_TITLE = 'Demo show';

export interface DemoOptions {
  aspect: number; // the window's width / height, which picks the camera
  // Web workers to make the sequence in: 0 for none (this thread), and by
  // default one fewer than the cores, from 1 to 6.
  workers?: number;
  onProgress?(fraction: number): void; // 0..1, as the blocks come in
  signal?: AbortSignal;
}

// Blocks a worker is given at a time: small enough that the workers finish
// together, large enough that the messages cost nothing.
const JOB_BLOCKS = 24;
// The song's share of the work, in blocks' worth.
const SONG_BLOCKS = 40;

function defaultWorkers(): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  return Math.max(1, Math.min(6, cores - 1));
}

function aborted(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error ? signal.reason : new DOMException('The demo show was not made: another open began.', 'AbortError');
}

interface Made {
  blocks: Uint8Array<ArrayBuffer>[];
  song: Blob;
  yard: YardFiles;
}

// In this thread, block after block.
async function makeHere(o: DemoOptions, progress: (n: number) => void): Promise<Made> {
  const render = blockRenderer();
  const blocks: Uint8Array<ArrayBuffer>[] = [];
  for (let k = 0; k < FSEQ_PLAN.blocks.length; k++) {
    if (o.signal?.aborted) throw aborted(o.signal);
    blocks.push(await deflate(render(k) as Uint8Array<ArrayBuffer>));
    progress(1);
  }
  const song = songWav(await synthSong());
  progress(SONG_BLOCKS);
  return { blocks, song, yard: yardFiles(o.aspect) };
}

// In a pool of web workers, each taking the next job as it finishes one.
function makeInWorkers(o: DemoOptions, count: number, progress: (n: number) => void): Promise<Made> {
  return new Promise<Made>((resolve, reject) => {
    const total = FSEQ_PLAN.blocks.length;
    const jobs: WorkerJob[] = [{ type: 'song' }, { type: 'yard', aspect: o.aspect }];
    for (let k = 0; k < total; k += JOB_BLOCKS) jobs.push({ type: 'blocks', from: k, to: Math.min(total, k + JOB_BLOCKS) });
    const blocks = new Array<Uint8Array<ArrayBuffer>>(total);
    let got = 0;
    let song: Blob | undefined;
    let yard: YardFiles | undefined;
    const workers: Worker[] = [];
    let over = false;
    const finish = (err?: Error): void => {
      if (over) return;
      over = true;
      for (const w of workers) w.terminate();
      o.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve({ blocks, song: song!, yard: yard! });
    };
    const onAbort = (): void => finish(aborted(o.signal));
    o.signal?.addEventListener('abort', onAbort);
    const next = (w: Worker): void => {
      const job = jobs.shift();
      if (job) w.postMessage(job);
      else if (got === total && song && yard) finish();
    };
    for (let k = 0; k < Math.min(count, jobs.length); k++) {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'demo show' });
      workers.push(w);
      w.onmessage = (e: MessageEvent<WorkerReply>) => {
        const r = e.data;
        if (over) return;
        if (r.type === 'block') {
          blocks[r.index] = r.bytes;
          got++;
          progress(1);
        } else if (r.type === 'song') {
          song = r.wav;
          progress(SONG_BLOCKS);
          next(w);
        } else if (r.type === 'yard') {
          yard = r.files;
          next(w);
        } else if (r.type === 'done') next(w);
        else finish(new Error(r.message));
      };
      w.onerror = (e) => {
        e.preventDefault();
        finish(new Error(e.message || 'a worker making the demo show failed to start'));
      };
      next(w);
    }
  });
}

export async function demoFiles(o: DemoOptions): Promise<Map<string, Blob>> {
  if (o.signal?.aborted) throw aborted(o.signal);
  const all = FSEQ_PLAN.blocks.length + SONG_BLOCKS;
  let done = 0;
  const progress = (n: number): void => {
    done += n;
    o.onProgress?.(done / all);
  };
  const workers = o.workers ?? defaultWorkers();
  const made = workers > 0 ? await makeInWorkers(o, workers, progress) : await makeHere(o, progress);
  const fseq = new Blob([fseqHeader(made.blocks.map((b) => b.length)), ...made.blocks], { type: 'application/octet-stream' });
  const { song, yard } = made;

  const xsq = xsqText({
    title: DEMO_TITLE,
    author: 'xlights-web-viewer',
    comment: 'The demo show: made up, with a song synthesised in code.',
    sequenceType: 'Media',
    mediaFile: SONG_FILE,
    stepMs: STEP_MS,
    frames: FRAMES,
    tracks: [
      { name: 'Sections', active: true, marks: sectionMarks() },
      { name: 'Beats', active: false, marks: beatMarks() },
    ],
    models: PROPS.map((p) => p.name),
  });

  const text = (s: string, type: string): Blob => new Blob([s], { type });
  return new Map<string, Blob>([
    ['xlights_rgbeffects.xml', text(yard.rgbeffects, 'application/xml')],
    ['xlights_networks.xml', text(yard.networks, 'application/xml')],
    [`${DEMO_TITLE}.fseq`, fseq],
    [`${DEMO_TITLE}.xsq`, text(xsq, 'application/xml')],
    [SONG_FILE, song],
    [HOUSE_FILE, text(yard.obj, 'text/plain')],
    [HOUSE_MTL, text(yard.mtl, 'text/plain')],
    ['xlights-web-viewer.json', text(yard.settings, 'application/json')],
  ]);
}

// The camera is fitted to this call's aspect.
export async function demoFolder(o: DemoOptions): Promise<ShowFolder> {
  return memoryFolder(DEMO_TITLE, await demoFiles(o));
}
