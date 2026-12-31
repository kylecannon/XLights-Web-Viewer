// Read-ahead cache of stored frames for the render loop and the live output.
//
// FseqFile.readFrame is async (a Blob read and, for a compressed sequence, a
// block decode), so callers never await it: get(n) returns frame n when it is
// here and otherwise starts reading it, and the caller shows what it has.
//
// Reads go in two lanes:
//  - the wanted frame (the one get last asked for) is read at once whenever
//    it is neither here nor already being read, however many read-ahead reads
//    are in flight (during playback that has fallen behind, the frame the
//    clock is heading for instead, below);
//  - read-ahead: the frame before the wanted one unless playing (so a step
//    back finds it waiting) and the frames after it, at most maxInFlight at
//    a time. Unless playing, read-ahead waits until the wanted frame is here,
//    so after a seek its block is the only one decoding before it can be
//    shown.
//
// Every compressed read is asked again when its bytes are in and before
// its block is decoded (FseqFile.readFrame's keep): a read the wanted frame
// has moved away from, by a seek, a scrub or playback running past it, is
// abandoned there and its block is never decoded. Staleness is judged by
// where the wanted frame is then, not by whether it changed, because during
// playback it changes on every tick and the read-ahead is still needed.
//
// Playback that has fallen behind (the wanted frame moving on while reads are
// in flight) reads the frames the clock will want by the time a read lands,
// measured from how far the wanted frame moved during recent reads, and not
// the ones it is passing.

import { ReadAbandoned } from '../core/fseq.ts';
import type { FseqFile } from '../core/fseq.ts';
import { MIN_SPEED } from './speed.ts';

// While the wanted frame keeps moving (a scrub), the wanted read before the
// newest is still decoded when no wanted read has been let through for this
// long, so the screen keeps getting frames near the scrub however quickly it
// moves.
export const SCRUB_SHOW_MS = 100;

// How long the frame a wanted read brought stays on offer across jumps: a few
// SCRUB_SHOW_MS, so a scrub keeps it until the next one lands, and a seek made
// later does not dig up a frame from where the page was long ago.
export const WANTED_KEPT_MS = 3 * SCRUB_SHOW_MS;

interface Read {
  wanted: boolean; // read in the wanted lane
  seq: number; // wanted reads: the order they were started in
  wantAt: number; // the wanted frame when the read started
  epoch: number; // the jumps made before it started
}

export interface NearFrame {
  frame: number;
  data: Uint8Array;
}

export class FrameCache {
  private readonly fseq: FseqFile;
  private readonly ahead: number;
  private readonly maxInFlight: number;
  private readonly now: () => number;
  private readonly frames = new Map<number, Uint8Array>();
  private readonly inFlight = new Map<number, Read>();
  private aheadInFlight = 0;
  private want = 0;
  // The wanted frame moved forward by a small step last (playback), and when.
  private moving = false;
  private movedAt = 0;
  // Counts jumps (any change of the wanted frame other than a small step on).
  private epoch = 0;
  // How many frames the wanted frame moves while a read is in flight, smoothed.
  private drift = 0;
  private wantedSeq = 0;
  private lastKeptAt: number;
  // The frame that landed last, wherever it is: during a scrub the wanted
  // frame has often moved past it (out of the window) by the next tick, and it
  // is still the nearest thing to show. Not taken from a read-ahead read
  // started before a jump that lands after it (an uncompressed sequence never
  // abandons one). A jump puts back lastWanted, the frame a wanted read
  // brought last, when it landed within WANTED_KEPT_MS: what read-ahead
  // brought belongs to the place left, but in a scrub faster than `ahead`
  // frames a tick, or backwards, every tick is a jump, and the frame the scrub
  // asked for a moment ago is the only one near it. The player shows it only
  // when it is nearer than the frame on screen.
  private latest: NearFrame | null = null;
  private lastWanted: (NearFrame & { at: number }) | null = null;
  private failed: Error | null = null;

  // Called when a frame arrives, so a paused page can redraw after a seek.
  onArrive: ((frame: number) => void) | null = null;
  // Called once, on the first read error. An abandoned read is not an error.
  onError: ((err: Error) => void) | null = null;

  constructor(fseq: FseqFile, ahead = 24, maxInFlight = 8, now: () => number = () => performance.now()) {
    this.fseq = fseq;
    this.ahead = ahead;
    this.maxInFlight = maxInFlight;
    this.now = now;
    this.lastKeptAt = now();
  }

  // The last read error, if any (a corrupt or truncated file).
  get error(): Error | null {
    return this.failed;
  }

  // Returns frame n when it is cached and keeps the reads around it going.
  get(n: number): Uint8Array | undefined {
    if (n !== this.want) {
      // Moving on: a small step forward that follows the last change closely,
      // as playback (at least once every 4 frame steps at MIN_SPEED) and a
      // forward scrub do. A seek made while paused, a step by hand, a step
      // back or a long stall is a jump, so it teaches drift nothing.
      const step = n - this.want;
      const now = this.now();
      const stepMs = this.fseq.info.stepMs || 50;
      this.moving = step > 0 && step <= this.ahead && now - this.movedAt <= stepMs / MIN_SPEED;
      this.movedAt = now;
      // A jump (a seek, a step back) says nothing about how far playback runs
      // on during a read.
      if (!this.moving) {
        this.drift = 0;
        const w = this.lastWanted;
        this.latest = w && now - w.at <= WANTED_KEPT_MS ? { frame: w.frame, data: w.data } : null;
        this.epoch++;
      }
      this.want = n;
      this.evict();
    }
    this.fill();
    return this.frames.get(n);
  }

  // Frame n when it is cached, reading nothing.
  peek(n: number): Uint8Array | undefined {
    const f = this.frames.get(n);
    if (f) return f;
    return this.latest?.frame === n ? this.latest.data : undefined;
  }

  // The cached frame nearest n (the earlier of two as near), reading nothing;
  // with notAfter, only frames at or before n. For showing something close
  // while frame n itself is still being read.
  nearest(n: number, notAfter = false): NearFrame | undefined {
    let best = -1;
    let bestData: Uint8Array | undefined;
    const consider = (f: number, data: Uint8Array): void => {
      if (notAfter && f > n) return;
      const d = Math.abs(f - n);
      const bd = Math.abs(best - n);
      if (bestData === undefined || d < bd || (d === bd && f < best)) {
        best = f;
        bestData = data;
      }
    };
    for (const [f, data] of this.frames) consider(f, data);
    if (this.latest) consider(this.latest.frame, this.latest.data);
    return bestData === undefined ? undefined : { frame: best, data: bestData };
  }

  // Playing: the wanted frame moved on by a small step within the last two
  // frame steps. Once it holds still (a pause, the song's end, a step forward
  // by hand) the exact frame is read again, and the one before it.
  private get playing(): boolean {
    return this.moving && this.now() - this.movedAt <= 2 * (this.fseq.info.stepMs || 50);
  }

  // Frames the clock is expected to move on while a read is in flight, during
  // playback; 0 otherwise.
  private get lead(): number {
    return this.playing ? Math.round(this.drift) : 0;
  }

  private inWindow(f: number): boolean {
    return f >= this.want - 2 && f <= this.want + this.lead + this.ahead * 2;
  }

  private evict(): void {
    for (const f of this.frames.keys()) {
      if (!this.inWindow(f)) this.frames.delete(f);
    }
  }

  // After a read error nothing more is requested: the file is truncated, corrupt
  // or was replaced on disk, and the page shows the error instead of retrying.
  // The wanted frame first, in its own lane. Then, read-ahead: the frame before
  // it unless playing, and the frames after it from where the clock will be
  // when they land; unless playing, only once the wanted frame is here, so no
  // read-ahead decode runs between its read landing and the screen showing it.
  private fill(): void {
    if (this.failed) return;
    const count = this.fseq.info.frameCount;
    if (this.want < 0 || this.want >= count) return;
    const lead = this.lead;
    if (lead === 0) {
      this.requestWanted(this.want);
    } else {
      // Playing and behind: the wanted frame would land after the clock has
      // passed it, so the wanted lane reads the frame the clock is heading for,
      // unless a frame between the two is already here or on its way.
      const target = Math.min(this.want + lead, count - 1);
      let coming = false;
      for (let f = this.want; f <= target && !coming; f++) coming = this.has(f);
      if (!coming) this.requestWanted(target);
    }
    if (!this.playing) {
      if (!this.frames.has(this.want)) return;
      if (this.want > 0) this.requestAhead(this.want - 1);
    }
    const first = this.want + Math.max(1, lead);
    const last = Math.min(this.want + lead + this.ahead, count - 1);
    for (let f = first; f <= last && this.aheadInFlight < this.maxInFlight; f++) this.requestAhead(f);
  }

  private has(f: number): boolean {
    return this.frames.has(f) || this.inFlight.has(f);
  }

  private requestWanted(f: number): void {
    if (this.frames.has(f)) return;
    const r = this.inFlight.get(f);
    if (r) {
      // Already being read: it is the newest wanted read again, and a
      // read-ahead read moves to the wanted lane, freeing its slot.
      if (r.seq !== this.wantedSeq) r.seq = ++this.wantedSeq;
      if (!r.wanted) {
        r.wanted = true;
        this.aheadInFlight--;
      }
      return;
    }
    this.load(f, { wanted: true, seq: ++this.wantedSeq, wantAt: this.want, epoch: this.epoch });
  }

  private requestAhead(f: number): void {
    if (this.aheadInFlight >= this.maxInFlight || this.has(f)) return;
    this.aheadInFlight++;
    this.load(f, { wanted: false, seq: 0, wantAt: this.want, epoch: this.epoch });
  }

  // One read per frame: readFrame's promise, the then() promise and the
  // closures carrying the frame and its Read.
  private load(f: number, r: Read): void {
    this.inFlight.set(f, r);
    this.fseq.readFrame(f, () => this.keep(f, r)).then(
      (data) => this.arrived(f, r, data),
      (err: unknown) => (err instanceof ReadAbandoned ? this.abandoned(f, r) : this.readFailed(err)),
    );
  }

  // Asked when the read's bytes are in, before its block is decoded: at each
  // turn of the worker while the block waits for it, the newest read first
  // (block-queue.ts next). A frame in the window around the wanted one is
  // kept. Outside it, a read-ahead read is dropped; a wanted read is kept when
  // it is the newest (the frame asked for last, wherever that is now) or when
  // no wanted read has been let through for SCRUB_SHOW_MS (a scrub moving on
  // faster than reads land).
  private keep(f: number, r: Read): boolean {
    if (this.inWindow(f)) {
      if (r.wanted) this.lastKeptAt = this.now();
      return true;
    }
    if (!r.wanted) return false;
    const now = this.now();
    if (r.seq === this.wantedSeq || now - this.lastKeptAt >= SCRUB_SHOW_MS) {
      this.lastKeptAt = now;
      return true;
    }
    return false;
  }

  private finished(f: number, r: Read): void {
    if (this.inFlight.get(f) === r) this.inFlight.delete(f);
    if (!r.wanted) this.aheadInFlight--;
  }

  // How far the wanted frame moved during this read, while playing forward.
  // An abandoned read teaches it too: when the reads land behind the clock,
  // most are abandoned, and learning only from those kept would leave drift
  // too small to aim them ahead of it.
  private learnDrift(r: Read): void {
    const moved = this.want - r.wantAt;
    if (this.playing && r.epoch === this.epoch && moved >= 0 && moved <= this.ahead * 2) this.drift += (moved - this.drift) * 0.25;
  }

  private arrived(f: number, r: Read, data: Uint8Array): void {
    this.finished(f, r);
    this.learnDrift(r);
    const near = this.inWindow(f);
    if (near || r.wanted || r.epoch === this.epoch) this.latest = { frame: f, data };
    if (r.wanted) this.lastWanted = { frame: f, data, at: this.now() };
    if (near) this.frames.set(f, data);
    if (this.onArrive) this.onArrive(f);
    this.fill();
  }

  private abandoned(f: number, r: Read): void {
    this.finished(f, r);
    this.learnDrift(r);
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
