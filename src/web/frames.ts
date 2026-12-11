// Read-ahead cache of stored frames for the render loop.
//
// FseqFile.readFrame is async (a Blob read), so the loop never awaits it: it
// asks for the frame it wants, gets it when it is already here, and otherwise
// keeps showing the last frame while the read completes. Every call also keeps
// the next `ahead` frames loading, so during playback the wanted frame is
// normally waiting. Frames outside the window around the wanted frame are
// dropped, which bounds memory and discards reads that finish after a seek.

import type { FseqFile } from '../core/fseq.ts';

export class FrameCache {
  private readonly fseq: FseqFile;
  private readonly ahead: number;
  private readonly maxInFlight: number;
  private readonly frames = new Map<number, Uint8Array>();
  private readonly inFlight = new Set<number>();
  private want = 0;
  private failed: Error | null = null;

  // Called when a frame arrives, so a paused page can redraw after a seek.
  onArrive: ((frame: number) => void) | null = null;
  // Called once, on the first read error.
  onError: ((err: Error) => void) | null = null;

  constructor(fseq: FseqFile, ahead = 24, maxInFlight = 8) {
    this.fseq = fseq;
    this.ahead = ahead;
    this.maxInFlight = maxInFlight;
  }

  // The last read error, if any (a corrupt or truncated file).
  get error(): Error | null {
    return this.failed;
  }

  // Returns frame n when it is cached and keeps the window after it loading.
  get(n: number): Uint8Array | undefined {
    if (n !== this.want) {
      this.want = n;
      this.evict();
    }
    this.fill();
    return this.frames.get(n);
  }

  // Frame n when it is cached, reading nothing.
  peek(n: number): Uint8Array | undefined {
    return this.frames.get(n);
  }

  private inWindow(f: number): boolean {
    return f >= this.want - 2 && f <= this.want + this.ahead * 2;
  }

  private evict(): void {
    for (const f of this.frames.keys()) {
      if (!this.inWindow(f)) this.frames.delete(f);
    }
  }

  // After a read error nothing more is requested: the file is truncated, corrupt
  // or was replaced on disk, and the page shows the error instead of retrying.
  // The wanted frame loads first, then the one before it (so a step back one
  // frame finds it waiting), then the window after it.
  private fill(): void {
    if (this.failed) return;
    const count = this.fseq.info.frameCount;
    if (this.want < 0 || this.want >= count) return;
    const last = Math.min(this.want + this.ahead, count - 1);
    this.request(this.want);
    if (this.want > 0) this.request(this.want - 1);
    for (let f = this.want + 1; f <= last && this.inFlight.size < this.maxInFlight; f++) this.request(f);
  }

  private request(f: number): void {
    if (this.inFlight.size >= this.maxInFlight || this.frames.has(f) || this.inFlight.has(f)) return;
    this.load(f);
  }

  // One read per frame: readFrame's promise, the then() promise and the
  // arrival closure (it carries the frame number). The error handler is shared.
  private load(f: number): void {
    this.inFlight.add(f);
    this.fseq.readFrame(f).then((data) => this.arrived(f, data), this.readFailed);
  }

  private arrived(f: number, data: Uint8Array): void {
    this.inFlight.delete(f);
    if (this.inWindow(f)) {
      this.frames.set(f, data);
      if (this.onArrive) this.onArrive(f);
    }
    this.fill();
  }

  // A failed read leaves its frame in inFlight, which is harmless: nothing is
  // requested after a failure.
  private readonly readFailed = (err: unknown): void => {
    if (this.failed) return;
    this.failed = err instanceof Error ? err : new Error(String(err));
    if (this.onError) this.onError(this.failed);
  };
}
