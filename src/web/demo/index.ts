// The demo show, made up in the browser when a visitor asks for it: a modern
// house, about 60,000 lights, Kevin MacLeod's "Jingle Bells" (102 s, CC BY
// 4.0) and the sequence that follows it (song.ts holds the song's timing
// map). Loaded only on that click (app.tsx imports it lazily), and opened
// through the viewer's normal loader as a folder of files in memory.
//
//   demoFiles(o)   the show folder's files, by path
//   demoShow(o)    those files as a ShowFolder (sources/folder.ts
//                  memoryFolder), made anew at each call, and the saved
//                  camera ("Yard") fitted to any aspect, for the page to fit
//                  again when the window changes shape. Nothing here keeps
//                  them: once another show opens, the page lets go of them
//                  and their memory (about 35 MB: 33 MB of compressed fseq,
//                  the 2 MB song and the house) can be freed.
//   SONG_CREDIT    the song's credit, which the page shows while the demo is
//                  on screen
//
// The sequence is made in a few web workers (worker.ts running build.ts
// jobRunner), a block of frames at a time, so the page stays responsive and
// never holds the uncompressed sequence. With workers: 0 it is made in this
// thread instead (Node, the tests). Meanwhile the song is fetched from the
// site (jingle-bells.mp3, a build asset of its own, asked for only now; the
// page's policy allows connect-src 'self'). Aborting the signal stops the
// workers and the fetch at once.
//
// Nothing comes from anyone's real show.

import { xsqText } from '../../core/show-writer.ts';
import { memoryFolder } from '../sources/folder.ts';
import type { ShowFolder } from '../sources/folder.ts';
import { blockRenderer, deflate, FSEQ_PLAN, fseqHeader } from './build.ts';
import type { WorkerJob, WorkerReply } from './build.ts';
import { beatMarks, FRAMES, sectionMarks, SONG_FILE, STEP_MS } from './song.ts';
import { cameraFor, HOUSE_FILE, HOUSE_MTL, PROPS, yardExtents, yardFiles } from './yard.ts';
import type { DemoCamera, YardFiles } from './yard.ts';

export { SONG_CREDIT, SONG_FILE } from './song.ts';
export type { CreditPart } from './song.ts';
export { DEMO_CAMERA } from './yard.ts';
export type { DemoCamera } from './yard.ts';
export const DEMO_TITLE = 'Demo show';

// The song as the site serves it: Vite gives it a hashed name in the build.
export const SONG_URL = new URL('./jingle-bells.mp3', import.meta.url);

export interface DemoOptions {
  aspect: number; // the window's width / height, which picks the camera
  // Web workers to make the sequence in: 0 for none (this thread), and by
  // default one fewer than the cores, from 1 to 6.
  workers?: number;
  onProgress?(fraction: number): void; // 0..1, as the blocks come in
  signal?: AbortSignal;
  // Reads the song at SONG_URL; by default fetch(). The tests read the file.
  readSong?(url: URL, signal: AbortSignal): Promise<Blob>;
}

export interface DemoShow {
  folder: ShowFolder;
  // The saved camera's fields for a window of this aspect, null for none.
  camera(aspect: number): DemoCamera | null;
}

// Blocks a worker is given at a time: small enough that the workers finish
// together, large enough that the messages cost nothing.
const JOB_BLOCKS = 24;
// The song's share of the progress, in blocks' worth.
const SONG_BLOCKS = 20;

function defaultWorkers(): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  return Math.max(1, Math.min(6, cores - 1));
}

function aborted(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error ? signal.reason : new DOMException('The demo show was not made: another open began.', 'AbortError');
}

async function fetchSong(url: URL, signal: AbortSignal): Promise<Blob> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`its song did not load (HTTP ${res.status})`);
  return new Blob([await res.arrayBuffer()], { type: 'audio/mpeg' });
}

interface Made {
  blocks: Uint8Array<ArrayBuffer>[];
  yard: YardFiles;
  extents: number[][];
}

// In this thread, block after block.
async function makeHere(o: DemoOptions, signal: AbortSignal, progress: (n: number) => void): Promise<Made> {
  const render = blockRenderer();
  const blocks: Uint8Array<ArrayBuffer>[] = [];
  for (let k = 0; k < FSEQ_PLAN.blocks.length; k++) {
    if (signal.aborted) throw aborted(signal);
    blocks.push(await deflate(render(k) as Uint8Array<ArrayBuffer>));
    progress(1);
  }
  return { blocks, yard: yardFiles(o.aspect), extents: yardExtents() };
}

// In a pool of web workers, each taking the next job as it finishes one.
// Done once every block and the yard are in, whichever worker brings the
// last of them.
function makeInWorkers(o: DemoOptions, count: number, signal: AbortSignal, progress: (n: number) => void): Promise<Made> {
  return new Promise<Made>((resolve, reject) => {
    const total = FSEQ_PLAN.blocks.length;
    const jobs: WorkerJob[] = [{ type: 'yard', aspect: o.aspect }];
    for (let k = 0; k < total; k += JOB_BLOCKS) jobs.push({ type: 'blocks', from: k, to: Math.min(total, k + JOB_BLOCKS) });
    const blocks = new Array<Uint8Array<ArrayBuffer>>(total);
    let got = 0;
    let yard: { files: YardFiles; extents: number[][] } | undefined;
    const workers: Worker[] = [];
    let over = false;
    const finish = (err?: Error): void => {
      if (over) return;
      over = true;
      for (const w of workers) w.terminate();
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve({ blocks, yard: yard!.files, extents: yard!.extents });
    };
    const onAbort = (): void => finish(aborted(signal));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort);
    const next = (w: Worker): void => {
      const job = jobs.shift();
      if (job) w.postMessage(job);
      else if (got === total && yard) finish();
    };
    for (let k = 0; k < Math.min(count, jobs.length); k++) {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'demo show' });
      workers.push(w);
      w.onmessage = (e: MessageEvent<WorkerReply>) => {
        const r = e.data;
        if (over) return;
        if (r.type === 'block') {
          if (blocks[r.index] === undefined) got++;
          blocks[r.index] = r.bytes;
          progress(1);
        } else if (r.type === 'yard') {
          yard = { files: r.files, extents: r.extents };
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

async function make(o: DemoOptions): Promise<{ files: Map<string, Blob>; extents: number[][] }> {
  if (o.signal?.aborted) throw aborted(o.signal);
  const all = FSEQ_PLAN.blocks.length + SONG_BLOCKS;
  let done = 0;
  const progress = (n: number): void => {
    done += n;
    o.onProgress?.(done / all);
  };
  // One signal for the workers and the fetch: the caller's abort, or the
  // first of them to fail, stops the other.
  const stop = new AbortController();
  const onAbort = (): void => stop.abort(o.signal?.reason);
  o.signal?.addEventListener('abort', onAbort);
  const workers = o.workers ?? defaultWorkers();
  let made: Made;
  let song: Blob;
  try {
    [made, song] = await Promise.all([
      workers > 0 ? makeInWorkers(o, workers, stop.signal, progress) : makeHere(o, stop.signal, progress),
      (o.readSong ?? fetchSong)(SONG_URL, stop.signal).then((b) => {
        progress(SONG_BLOCKS);
        return b;
      }),
    ]);
  } catch (err) {
    stop.abort(err);
    if (o.signal?.aborted) throw aborted(o.signal);
    throw err;
  } finally {
    o.signal?.removeEventListener('abort', onAbort);
  }
  const fseq = new Blob([fseqHeader(made.blocks.map((b) => b.length)), ...made.blocks], { type: 'application/octet-stream' });
  const { yard } = made;

  const xsq = xsqText({
    title: DEMO_TITLE,
    author: 'xlights-web-viewer',
    comment: 'The demo show: made up, to "Jingle Bells" by Kevin MacLeod (incompetech.com), CC BY 4.0.',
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
  const files = new Map<string, Blob>([
    ['xlights_rgbeffects.xml', text(yard.rgbeffects, 'application/xml')],
    ['xlights_networks.xml', text(yard.networks, 'application/xml')],
    [`${DEMO_TITLE}.fseq`, fseq],
    [`${DEMO_TITLE}.xsq`, text(xsq, 'application/xml')],
    [SONG_FILE, song],
    [HOUSE_FILE, text(yard.obj, 'text/plain')],
    [HOUSE_MTL, text(yard.mtl, 'text/plain')],
    ['xlights-web-viewer.json', text(yard.settings, 'application/json')],
  ]);
  return { files, extents: made.extents };
}

export async function demoFiles(o: DemoOptions): Promise<Map<string, Blob>> {
  return (await make(o)).files;
}

// The folder's saved camera is fitted to o.aspect; camera() fits it to any.
export async function demoShow(o: DemoOptions): Promise<DemoShow> {
  const { files, extents } = await make(o);
  return { folder: memoryFolder(DEMO_TITLE, files), camera: (aspect) => cameraFor(aspect, extents) };
}
