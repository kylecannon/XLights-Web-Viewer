// A sequence's compressed blocks decoded in a web worker (block-worker.ts), off
// the page's own thread. A block of 200,000 pixels is 6 ms of work with two
// frames in it and 120 ms with 38, which files with the old 255-block table
// have; in the page's thread that is 60 frames late in every 500. A second
// worker starts when a block that long has to wait: a drag through the timeline
// asks for the block under the pointer while the first is still busy with one
// it has passed.
//
// Part of the script the page loads once it is idle (site-parts.ts), which
// sets it to work for every file the page has open or opens later. Until a
// worker is up, for a small block, where no worker can start and once each has
// died or lost a block on the way, the page decodes for itself as it does
// without this.

import type { KeepRead, QueuedDecoder } from '../core/fseq.ts';
import { pageDecoder, zstdBlockDecoder } from './zstd.ts';

// What block-worker.ts is sent, one at a time, and answers. The first thing it
// says is that it is ready.
export interface BlockJob {
  compressed: Uint8Array;
  rawSize: number;
  kind: 'zstd' | 'zlib';
}
export type BlockReply = 'ready' | { bytes: Uint8Array } | { error: string };

// The least a block decodes to for the worker to have it, in bytes: under it
// the page is done in about a millisecond, and a small show starts no worker.
export const WORTH_SENDING = 256 * 1024;

// The least a block decodes to for a second worker to be started when it has to
// wait, in bytes: 20 ms of work, and 7 frames of 200,000 pixels.
export const LONG = 4 * 1024 * 1024;

interface Waiting {
  job: BlockJob;
  wanted: KeepRead;
  resolve(bytes: Uint8Array | undefined | Promise<Uint8Array | undefined>): void;
  reject(err: Error): void;
}

// A worker, and the block it has.
interface Hand {
  worker: Worker;
  up: boolean;
  atWork: Waiting | null;
}

export class BlockQueue implements QueuedDecoder {
  private readonly make: () => Worker;
  private readonly long: number;
  private readonly hands: Hand[] = [];
  private started = 0;
  private readonly line: Waiting[] = [];

  constructor(make: () => Worker, long = LONG) {
    this.make = make;
    this.long = long;
  }

  get state(): 'new' | 'starting' | 'up' | 'none' {
    if (this.started === 0) return 'new';
    if (this.hands.some((h) => h.up)) return 'up';
    return this.hands.length > 0 ? 'starting' : 'none';
  }

  readonly decode: QueuedDecoder['decode'] = async (compressed, rawSize, kind, wanted) => {
    const job = { compressed, rawSize, kind };
    if (rawSize < WORTH_SENDING) return this.here(job, wanted);
    if (this.state === 'new') this.start();
    if (this.state !== 'up') return this.here(job, wanted);
    return new Promise((resolve, reject) => {
      this.line.push({ job, wanted, resolve, reject });
      this.next();
    });
  };

  private async here({ compressed, rawSize, kind }: BlockJob, wanted: KeepRead): Promise<Uint8Array | undefined> {
    return wanted() ? zstdBlockDecoder(compressed, rawSize, kind) : undefined;
  }

  // One block is at a worker at a time, and the others wait here, where a
  // seek can still leave them behind. All of them are asked at each turn, the
  // newest first: a drag's reader lets one it has moved away from through
  // every 100 ms (frames.ts keep) unless a newer one just was, so asked oldest
  // first it would have a slow worker decode every block it passed. Of those
  // still wanted the oldest goes, the order they are played in.
  private next(): void {
    const free = this.hands.find((h) => h.up && !h.atWork);
    if (!free) {
      if (this.started === 1 && this.line.some((w) => w.job.rawSize >= this.long)) this.start();
      return;
    }
    for (const w of this.line.splice(0).reverse()) {
      if (w.wanted()) this.line.unshift(w);
      else w.resolve(undefined);
    }
    free.atWork = this.line.shift() ?? null;
    if (!free.atWork) return;
    try {
      free.worker.postMessage(free.atWork.job);
    } catch {
      // No memory for the copy it is sent as.
      this.lose(free);
    }
    if (this.line.length > 0) this.next();
  }

  private start(): void {
    this.started++;
    let hand: Hand;
    try {
      hand = { worker: this.make(), up: false, atWork: null };
    } catch {
      return; // no worker here
    }
    this.hands.push(hand);
    hand.worker.onmessage = (e: MessageEvent<BlockReply>): void => {
      const r = e.data;
      const done = hand.atWork;
      hand.atWork = null;
      if (r === 'ready') hand.up = true;
      else if ('bytes' in r) done?.resolve(r.bytes);
      else done?.reject(new Error(r.error));
      this.next();
    };
    // It died, or gave an answer the page cannot read.
    hand.worker.onerror = hand.worker.onmessageerror = (e: Event): void => {
      e.preventDefault();
      this.lose(hand);
    };
  }

  // Does without this worker from here on. The page decodes the block it had
  // and, with no other up, what waited.
  private lose(hand: Hand): void {
    const at = this.hands.indexOf(hand);
    if (at < 0) return;
    this.hands.splice(at, 1);
    hand.worker.terminate();
    hand.atWork?.resolve(this.here(hand.atWork.job, () => true));
    if (this.state !== 'up') for (const w of this.line.splice(0)) w.resolve(this.here(w.job, w.wanted));
  }
}

let queue: BlockQueue | undefined;

// Has every sequence opened with pageDecoder decoded in a worker from its next
// block on. The same one or two serve them all, started by the first block
// worth it, for as long as the page is open.
export function decodeInWorker(): void {
  if (typeof Worker === 'undefined') return;
  queue ??= new BlockQueue(() => new Worker(new URL('./block-worker.ts', import.meta.url), { type: 'module', name: 'sequence' }));
  pageDecoder.decode = queue.decode;
}
