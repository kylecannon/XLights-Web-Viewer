// A sequence's compressed blocks decoded in a web worker (block-worker.ts), off
// the page's own thread. A block of 200,000 pixels is 6 ms of work with two
// frames in it and 120 ms with 38, which files with the old 255-block table
// have; in the page's thread that is 60 frames late in every 500.
//
// Part of the script the page loads once it is idle (site-parts.ts), which
// sets it to work for every file the page has open or opens later. Until the
// worker is up, for a small block, where no worker can start and once one has
// died, the page decodes for itself as it does without this.

import { elsewhere } from '../core/fseq.ts';
import type { FarDecoder, KeepRead } from '../core/fseq.ts';
import { zstdBlockDecoder } from './zstd.ts';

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

interface Waiting {
  job: BlockJob;
  wanted: KeepRead;
  resolve(bytes: Uint8Array | undefined | Promise<Uint8Array | undefined>): void;
  reject(err: Error): void;
}

export class BlockQueue {
  state: 'new' | 'starting' | 'up' | 'none' = 'new';
  private readonly make: () => Worker;
  private worker: Worker | null = null;
  private atWork: Waiting | null = null;
  private readonly line: Waiting[] = [];

  constructor(make: () => Worker) {
    this.make = make;
  }

  readonly decode: FarDecoder = async (compressed, rawSize, kind, wanted) => {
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

  // One block is at the worker at a time, and the others wait here, where a
  // seek can still leave them behind.
  private next(): void {
    while (!this.atWork) {
      const w = this.line.shift();
      if (!w) return;
      if (w.wanted()) {
        this.atWork = w;
        this.worker?.postMessage(w.job);
      } else w.resolve(undefined);
    }
  }

  private start(): void {
    this.state = 'starting';
    try {
      const w = (this.worker = this.make());
      w.onmessage = (e: MessageEvent<BlockReply>): void => {
        const r = e.data;
        const done = this.atWork;
        this.atWork = null;
        if (r === 'ready') this.state = 'up';
        else if ('bytes' in r) done?.resolve(r.bytes);
        else done?.reject(new Error(r.error));
        this.next();
      };
      w.onerror = (e): void => {
        e.preventDefault();
        this.fail();
      };
    } catch {
      this.fail();
    }
  }

  // No worker from here on: the page decodes what this one had, and what waited.
  private fail(): void {
    this.state = 'none';
    this.worker?.terminate();
    this.worker = null;
    const { atWork } = this;
    this.atWork = null;
    atWork?.resolve(this.here(atWork.job, () => true));
    for (const w of this.line.splice(0)) w.resolve(this.here(w.job, w.wanted));
  }
}

// Has the page's sequences decoded in a worker from the next block on. One
// worker serves every file, started by the first block worth it, for as long
// as the page is open.
export function decodeInWorker(): void {
  if (typeof Worker === 'undefined') return;
  elsewhere.decode ??= new BlockQueue(() => new Worker(new URL('./block-worker.ts', import.meta.url), { type: 'module', name: 'sequence' })).decode;
}
