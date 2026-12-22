// The demo show, made up in the browser when a visitor asks for it: a modern
// house, about 60,000 lights, Kevin MacLeod's "Jingle Bells" (102 s, CC BY
// 4.0) and the sequence that follows it (song.ts holds the song's timing
// map). Loaded only on that click (app.tsx imports it lazily), and opened
// through the viewer's normal loader as a folder of files in memory.
//
//   demoFiles(o)   the show folder's files, by path, the song whole
//   demoShow(o)    those files as a ShowFolder (sources/folder.ts
//                  memoryFolder), made anew at each call, with as much of the
//                  song as the show can start on (song-feed.ts) and the feed
//                  that brings the rest, and the saved camera ("Yard") fitted
//                  to any aspect, for the page to fit again when the window
//                  changes shape. Nothing here keeps them: once another show
//                  opens, the page lets go of them and their memory (about
//                  35 MB: 33 MB of compressed fseq, the 2 MB song and the
//                  house) can be freed.
//   demoProgress() how far the making has got, in words and as a fraction
//   SONG_CREDIT    the song's credit, which the page shows while the demo is
//                  on screen
//
// The sequence is made in a few web workers (worker.ts running build.ts
// jobRunner), a block of frames at a time, so the page stays responsive and
// never holds the uncompressed sequence. With workers: 0 it is made in this
// thread instead (Node, the tests). Meanwhile the song is fetched from the
// site (jingle-bells.mp3, a build asset of its own, asked for only now; the
// page's policy allows connect-src 'self'), and beside it the site's meshes
// and fonts the yard's first frame needs (yard.ts YARD_ASSETS). Aborting the
// signal stops the workers and the song at once, until the show is made: from
// then on the song is the caller's to cancel.
//
// Nothing comes from anyone's real show.

import { xsqText } from '../../core/show-writer.ts';
import { memoryFolder } from '../sources/folder.ts';
import type { ShowFolder } from '../sources/folder.ts';
import { blockRenderer, deflate, FSEQ_PLAN, fseqHeader } from './build.ts';
import type { WorkerJob, WorkerReply } from './build.ts';
import { beatMarks, FRAMES, sectionMarks, SONG_BYTES, SONG_FILE, SONG_SECONDS, STEP_MS } from './song.ts';
import { SongDownload } from './song-feed.ts';
import type { SongFeed } from '../types.ts';
import { cameraFor, HOUSE_FILE, HOUSE_MTL, PROPS, YARD_ASSETS, yardExtents, yardFiles } from './yard.ts';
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
  onProgress?(p: DemoProgress): void; // at each block made and each piece of the song
  signal?: AbortSignal;
  // Gives the whole song in place of the download. The tests read the file.
  readSong?(url: URL, signal: AbortSignal): Promise<Blob>;
}

export interface DemoProgress {
  blocks: number; // of the sequence, made so far
  allBlocks: number;
  song: number; // its bytes, come so far
  songNeeded: number; // bytes to start the show on; changes as the connection does
}

export interface DemoShow {
  folder: ShowFolder;
  // The saved camera's fields for a window of this aspect, null for none.
  camera(aspect: number): DemoCamera | null;
  // The song, which may still be coming: the folder's file is as much of it
  // as there was, and all of it from when it is here. For the player
  // (ShowInputs.songFeed), which cancels it when it is done with the show;
  // whoever does not load the show cancels it. Absent with readSong.
  song?: SongFeed;
}

// What the open screen says while the show is made, and how full its bar is:
// half for the sequence, half for the song it can start on.
export function demoProgress(p: DemoProgress): { text: string; fraction: number } {
  const built = p.allBlocks > 0 ? p.blocks / p.allBlocks : 0;
  const heard = p.songNeeded > 0 ? Math.min(1, p.song / p.songNeeded) : 0;
  const mb = (bytes: number): string => (bytes / 1e6).toFixed(1);
  // In tenths: the text is a live region, read out at each change.
  const text = built < 1 || heard >= 1 ? `Building the demo show… ${Math.floor(built * 10) * 10}%` : `Getting the song… ${mb(p.song)} of ${mb(p.songNeeded)} MB`;
  return { text, fraction: (built + heard) / 2 };
}

// Blocks a worker is given at a time: small enough that the workers finish
// together, large enough that the messages cost nothing.
const JOB_BLOCKS = 24;

function defaultWorkers(): number {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  return Math.max(1, Math.min(6, cores - 1));
}

function aborted(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error ? signal.reason : new DOMException('The demo show was not made: another open began.', 'AbortError');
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

// The site's own meshes and fonts the first frame needs, asked for beside the
// song and not after it: a request each, one after another, is seconds on a
// slow connection. One that fails is asked for again when the show opens.
function prefetchYard(): void {
  const { meshes, labelSizes } = YARD_ASSETS;
  if (meshes.length + labelSizes.length === 0) return;
  import('../site-parts.ts').then(
    (parts) => {
      parts.prefetchBuiltins(meshes);
      parts.prefetchLabelFonts(labelSizes);
    },
    () => undefined,
  );
}

// whole: the show is not made before all of the song is here.
async function make(o: DemoOptions, whole: boolean): Promise<{ files: Map<string, Blob>; extents: number[][]; song?: SongDownload }> {
  if (o.signal?.aborted) throw aborted(o.signal);
  const at: DemoProgress = { blocks: 0, allBlocks: FSEQ_PLAN.blocks.length, song: 0, songNeeded: SONG_BYTES };
  const progress = (changes: Partial<DemoProgress>): void => {
    Object.assign(at, changes);
    o.onProgress?.({ ...at });
  };
  const block = (n: number): void => progress({ blocks: at.blocks + n });
  // One signal for the workers and the song: the caller's abort, or the
  // first of them to fail, stops the other.
  const stop = new AbortController();
  const onAbort = (): void => stop.abort(o.signal?.reason);
  o.signal?.addEventListener('abort', onAbort);
  prefetchYard();
  const feed = o.readSong ? undefined : new SongDownload(SONG_URL, { bytes: SONG_BYTES, seconds: SONG_SECONDS });
  stop.signal.addEventListener('abort', () => feed?.cancel());
  const unheard = feed?.subscribe(() => progress({ song: feed.got, songNeeded: feed.needed }));
  const readSong = async (): Promise<Blob> => {
    if (feed) {
      await (whole ? feed.finished() : feed.ready());
      return feed.blob();
    }
    const b = await o.readSong!(SONG_URL, stop.signal);
    progress({ song: SONG_BYTES });
    return b;
  };
  const workers = o.workers ?? defaultWorkers();
  let made: Made;
  let song: Blob;
  try {
    [made, song] = await Promise.all([
      workers > 0 ? makeInWorkers(o, workers, stop.signal, block) : makeHere(o, stop.signal, block),
      readSong(),
    ]);
  } catch (err) {
    stop.abort(err);
    if (o.signal?.aborted) throw aborted(o.signal);
    throw err;
  } finally {
    // From here on the caller's abort is about something else: a newer open
    // that fails must not cut the song of the show it leaves on screen.
    o.signal?.removeEventListener('abort', onAbort);
    unheard?.();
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
  return { files, extents: made.extents, song: feed };
}

export async function demoFiles(o: DemoOptions): Promise<Map<string, Blob>> {
  return (await make(o, true)).files;
}

// The folder's saved camera is fitted to o.aspect; camera() fits it to any.
export async function demoShow(o: DemoOptions): Promise<DemoShow> {
  const { files, extents, song } = await make(o, false);
  // Opened again from the Sequences list, the show has all of its song.
  const fill = (): void => {
    if (song?.state !== 'done') return;
    files.set(SONG_FILE, song.blob());
    off?.();
  };
  const off = song?.subscribe(fill);
  fill();
  return { folder: memoryFolder(DEMO_TITLE, files), camera: (aspect) => cameraFor(aspect, extents), song };
}
