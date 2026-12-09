// Playback clocks. The sequence frame shown is chosen from clock.time, so the
// clock must report what is audible now, not what was last scheduled.
//
// AudioClock decodes the whole track up front (xLights' AudioManager also
// decodes the full file into memory) and plays it with an AudioBufferSourceNode
// that is recreated on every play and seek. The time comes from the
// AudioContext, corrected for output latency with getOutputTimestamp().
// HTMLMediaElement.currentTime is never used as the clock.
//
// The page has one AudioContext for its lifetime (sharedAudioContext); each
// AudioClock adds a gain node to it and removes it in dispose().
//
// TailClock runs a sequence that is longer than its song: the song's clock up to
// the song's end, then a timer to the end of the sequence.

export interface Clock {
  load(file: Blob): Promise<void>;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  readonly time: number;
  readonly duration: number;
  readonly playing: boolean;
}

function clamp(t: number, lo: number, hi: number): number {
  return t < lo ? lo : t > hi ? hi : t;
}

let sharedContext: AudioContext | null = null;

// The page's one AudioContext, created on first use. Browsers cap the number
// of live contexts, so loads reuse this one rather than making their own.
export function sharedAudioContext(): AudioContext {
  // 'interactive' keeps the output latency (measured ~0.22 s with 'playback'
  // in Chromium) short, so a seek or pause shows up quickly. Sync does not
  // depend on it: time is latency-corrected either way.
  if (!sharedContext || sharedContext.state === 'closed') sharedContext = new AudioContext({ latencyHint: 'interactive' });
  return sharedContext;
}

// How long a getOutputTimestamp() reading is reused. The reading maps context
// time to performance time, and both clocks run at the same rate, so
// extrapolating from a reading this old is as good as a fresh one; it saves an
// object per call.
const TIMESTAMP_REUSE_MS = 50;

export class AudioClock implements Clock {
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private gain: GainNode | null = null;
  private isPlaying = false;
  private offset = 0; // song position (s) at startCtxTime, or the paused position
  private startCtxTime = 0; // context time the current source started
  private lastReported = 0; // keeps time monotonic within one play run
  private generation = 0; // guards onended of sources stopped by pause/seek
  private disposed = false;
  // Last usable getOutputTimestamp() reading and when it was taken.
  private tsContext = 0;
  private tsPerf = 0;
  private tsTakenAt = -Infinity;

  private context(): AudioContext {
    return sharedAudioContext();
  }

  async load(file: Blob): Promise<void> {
    this.stopSource();
    this.isPlaying = false;
    this.offset = 0;
    this.lastReported = 0;
    const ctx = this.context();
    const data = await file.arrayBuffer();
    this.buffer = await ctx.decodeAudioData(data);
  }

  // Must run from a user gesture the first time (autoplay policy).
  play(): void {
    if (this.isPlaying || !this.buffer || this.disposed) return;
    const ctx = this.context();
    if (ctx.state !== 'running') void ctx.resume();
    // A resumed context maps to performance time differently: read it again.
    this.tsTakenAt = -Infinity;
    if (this.offset >= this.buffer.duration) this.offset = 0;
    this.startSource();
  }

  // Stops playback and leaves the shared context. The clock is unusable after.
  dispose(): void {
    this.stopSource();
    this.isPlaying = false;
    this.disposed = true;
    if (this.gain) {
      this.gain.disconnect();
      this.gain = null;
    }
    this.buffer = null;
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.offset = this.time;
    this.stopSource();
    this.isPlaying = false;
  }

  seek(seconds: number): void {
    const d = this.duration;
    const t = clamp(Number.isFinite(seconds) ? seconds : 0, 0, Number.isFinite(d) ? d : 0);
    if (this.isPlaying) {
      this.stopSource();
      this.offset = t;
      this.startSource();
    } else {
      this.offset = t;
      this.lastReported = t;
    }
  }

  // Song seconds audible at this instant.
  get time(): number {
    if (!this.isPlaying || !this.buffer) return this.offset;
    const ctx = this.context();
    let audibleCtxTime: number;
    const now = performance.now();
    if (now - this.tsTakenAt > TIMESTAMP_REUSE_MS) {
      const ts = ctx.getOutputTimestamp();
      if (ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) {
        this.tsContext = ts.contextTime;
        this.tsPerf = ts.performanceTime;
        this.tsTakenAt = now;
      }
    }
    if (this.tsTakenAt > -Infinity) {
      // tsContext was audible at tsPerf; extrapolate to now.
      audibleCtxTime = this.tsContext + (now - this.tsPerf) / 1000;
    } else {
      // No timestamp yet: subtract the reported output latency.
      const lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
      audibleCtxTime = ctx.currentTime - lat;
    }
    let t = this.offset + (audibleCtxTime - this.startCtxTime);
    t = clamp(t, this.offset, this.buffer.duration);
    if (t < this.lastReported) t = this.lastReported;
    this.lastReported = t;
    return t;
  }

  get duration(): number {
    return this.buffer ? this.buffer.duration : 0;
  }

  get playing(): boolean {
    return this.isPlaying;
  }

  private startSource(): void {
    const ctx = this.context();
    const buffer = this.buffer;
    if (!buffer) return;
    if (!this.gain) {
      this.gain = ctx.createGain();
      this.gain.connect(ctx.destination);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gain);
    const gen = ++this.generation;
    src.onended = (): void => {
      if (gen !== this.generation) return; // stopped by pause or seek
      this.offset = buffer.duration;
      this.lastReported = buffer.duration;
      this.isPlaying = false;
      this.source = null;
    };
    this.startCtxTime = ctx.currentTime;
    this.lastReported = this.offset;
    src.start(this.startCtxTime, this.offset);
    this.source = src;
    this.isPlaying = true;
  }

  private stopSource(): void {
    this.generation++;
    const src = this.source;
    this.source = null;
    if (src) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // already stopped
      }
      src.disconnect();
    }
  }
}

// The same surface for a sequence with no audio, driven by performance.now().
// duration is the sequence length; load() is accepted and ignored.
export class TimerClock implements Clock {
  private durationS: number;
  private isPlaying = false;
  private offset = 0;
  private startMs = 0;

  constructor(durationSeconds = Infinity) {
    this.durationS = durationSeconds;
  }

  setDuration(seconds: number): void {
    this.durationS = seconds;
  }

  async load(_file: Blob): Promise<void> {
    // nothing to decode
  }

  play(): void {
    if (this.isPlaying) return;
    if (this.offset >= this.durationS) this.offset = 0;
    this.startMs = performance.now();
    this.isPlaying = true;
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.offset = this.time;
    this.isPlaying = false;
  }

  seek(seconds: number): void {
    const t = clamp(Number.isFinite(seconds) ? seconds : 0, 0, this.durationS);
    this.offset = t;
    this.startMs = performance.now();
  }

  get time(): number {
    if (!this.isPlaying) return this.offset;
    const t = this.offset + (performance.now() - this.startMs) / 1000;
    if (t >= this.durationS) {
      this.isPlaying = false;
      this.offset = this.durationS;
      return this.durationS;
    }
    return t;
  }

  get duration(): number {
    return this.durationS;
  }

  get playing(): boolean {
    // Reading time ends a run that has passed the duration.
    if (this.isPlaying) void this.time;
    return this.isPlaying;
  }
}

// A song clock extended by a timer to `total` seconds, for a sequence that runs
// past the end of its song. Up to the song's end the song is the clock; from
// there (reached by playing or by seeking) a timer counts on to `total`. The
// song clock is never played or seeked in the tail, so its own rewind-at-end
// and seek clamp never act there.
export class TailClock implements Clock {
  private readonly song: Clock;
  private readonly total: number;
  private readonly now: () => number;
  private isPlaying = false;
  private inTail = false; // the position is at or past the song's end
  private tailOffset = 0; // tail position (s) at tailStartMs, or the paused tail position
  private tailStartMs = 0;

  constructor(song: Clock, totalSeconds: number, now: () => number = () => performance.now()) {
    this.song = song;
    this.total = Math.max(totalSeconds, song.duration);
    this.now = now;
  }

  async load(file: Blob): Promise<void> {
    await this.song.load(file);
  }

  get duration(): number {
    return this.total;
  }

  get playing(): boolean {
    if (this.isPlaying) void this.time;
    return this.isPlaying;
  }

  get time(): number {
    const songEnd = this.song.duration;
    if (!this.inTail) {
      const t = this.song.time;
      if (this.isPlaying && (t >= songEnd || !this.song.playing)) {
        // The song ran out while playing: the timer takes over from its end.
        if (songEnd >= this.total) {
          this.isPlaying = false;
          return songEnd;
        }
        this.enterTail(songEnd);
        return songEnd;
      }
      return t;
    }
    if (!this.isPlaying) return this.tailOffset;
    const t = this.tailOffset + (this.now() - this.tailStartMs) / 1000;
    if (t >= this.total) {
      this.isPlaying = false;
      this.tailOffset = this.total;
      return this.total;
    }
    return t;
  }

  play(): void {
    if (this.isPlaying) return;
    let pos = this.time;
    if (pos >= this.total) pos = 0;
    this.isPlaying = true;
    this.moveTo(pos);
  }

  pause(): void {
    if (!this.isPlaying) return;
    const t = this.time; // may end the run
    if (!this.isPlaying) return;
    if (this.inTail) this.tailOffset = t;
    else this.song.pause();
    this.isPlaying = false;
  }

  seek(seconds: number): void {
    const t = clamp(Number.isFinite(seconds) ? seconds : 0, 0, this.total);
    this.moveTo(t);
  }

  private enterTail(at: number): void {
    this.inTail = true;
    this.tailOffset = at;
    this.tailStartMs = this.now();
  }

  // Puts the position at t, keeping the play state.
  private moveTo(t: number): void {
    if (t < this.song.duration) {
      const wasTail = this.inTail;
      this.inTail = false;
      this.song.seek(t);
      if (this.isPlaying && (wasTail || !this.song.playing)) this.song.play();
    } else {
      if (!this.inTail) this.song.pause();
      this.enterTail(t);
    }
  }
}
