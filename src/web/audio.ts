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
// Every AudioClock's gain feeds one song bus (songBus), and the bus feeds the
// speakers. A recording taps the bus (openSongTap), not a clock's own nodes, so
// the tap outlives the sources a pause or seek replaces and the gain a new
// clock brings. The tap's delay follows the output lag the clock takes off.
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

let sharedBus: GainNode | null = null;

// The node every song plays into, connected to the speakers; one per context.
function songBus(ctx: AudioContext): GainNode {
  if (!sharedBus || sharedBus.context !== ctx) {
    sharedBus = ctx.createGain();
    sharedBus.connect(ctx.destination);
  }
  return sharedBus;
}

// Seconds between the context rendering a sample and the speakers playing it,
// from getOutputTimestamp(): the lag AudioClock.time takes off once it has a
// reading. Undefined until the context runs and the reading is real.
function measuredLag(ctx: AudioContext, now: number): number | undefined {
  if (ctx.state !== 'running') return undefined;
  const ts = ctx.getOutputTimestamp();
  if (ts.contextTime === undefined || ts.performanceTime === undefined || !(ts.performanceTime > 0)) return undefined;
  const audible = ts.contextTime + (now - ts.performanceTime) / 1000;
  return Math.max(0, ctx.currentTime - audible);
}

// The reported latencies: AudioClock's estimate before it has a reading.
function reportedLag(ctx: AudioContext): number {
  return Math.max(0, (ctx.outputLatency || 0) + (ctx.baseLatency || 0));
}

// The song as a MediaStream for a recording, beside the speakers. update()
// keeps its delay with the output lag; call it each animation frame.
export interface SongTap {
  readonly stream: MediaStream;
  update(now?: number): void;
  close(): void;
}

// The tap's longest delay; a larger output lag is cut to it.
export const TAP_MAX_DELAY_S = 1;
// A measured lag this close to the delay set leaves it alone. A reading jitters
// by about one audio callback (currentTime moves in steps), and a delay that
// keeps moving resamples the sound. 20 ms is under one sequence frame.
export const TAP_RETUNE_S = 0.02;
// The time constant a later change glides with (AudioParam.setTargetAtTime):
// a short pitch bend rather than a click.
const TAP_GLIDE_S = 0.5;
// How often update() measures: getOutputTimestamp() makes an object per call.
export const TAP_CHECK_MS = 250;

// What the tap's delay becomes for a measured lag, or undefined to keep it.
// applied is the value last set from a measurement, undefined while the delay
// is still the estimate it opened with. The first measurement replaces the
// estimate at once (it comes within moments of the context starting); a later
// one glides, and only when it is TAP_RETUNE_S or more off, as when the output
// device changes; openSongTap glides only once two checks in a row say so.
export function nextTapDelay(applied: number | undefined, lag: number): { value: number; glide: boolean } | undefined {
  const value = Math.min(TAP_MAX_DELAY_S, Math.max(0, Number.isFinite(lag) ? lag : 0));
  if (applied === undefined) return { value, glide: false };
  if (Math.abs(value - applied) < TAP_RETUNE_S) return undefined;
  return { value, glide: true };
}

// Taps the song bus into a MediaStream. The picture follows the audible time,
// which trails the context by the output lag, so the tap is delayed by that lag
// to keep the recorded sound with the recorded picture. Until the context runs
// and getOutputTimestamp() has a reading the lag is only the reported estimate
// (the context may still be suspended here when recording is the first
// gesture), so update() measures it again a few times a second and moves the
// delay when it differs (nextTapDelay). A constant zero source keeps the track
// producing silence when no song plays (paused, or the tail after the song
// ends). Resumes the context. close() removes the tap and ends its track; the
// speakers are not touched.
export function openSongTap(): SongTap {
  const ctx = sharedAudioContext();
  if (ctx.state !== 'running') void ctx.resume();
  const bus = songBus(ctx);
  const dest = ctx.createMediaStreamDestination();
  const delay = ctx.createDelay(TAP_MAX_DELAY_S);
  const initial = measuredLag(ctx, performance.now());
  // The delay last set from a measurement; delayTime.value reads mid-glide.
  let applied = initial === undefined ? undefined : Math.min(TAP_MAX_DELAY_S, initial);
  delay.delayTime.value = applied ?? Math.min(TAP_MAX_DELAY_S, reportedLag(ctx));
  const silence = ctx.createConstantSource();
  silence.offset.value = 0;
  silence.connect(dest);
  silence.start();
  bus.connect(delay);
  delay.connect(dest);
  let open = true;
  let checkedAt = -Infinity;
  // The last check's off value, when it asked for a glide. A glide waits for a
  // second check off the same way, so one stray reading never bends the sound.
  let offBefore: number | undefined;
  return {
    stream: dest.stream,
    update(now = performance.now()): void {
      if (!open || now - checkedAt < TAP_CHECK_MS) return;
      checkedAt = now;
      const lag = measuredLag(ctx, now);
      if (lag === undefined) return;
      const next = nextTapDelay(applied, lag);
      if (!next) {
        offBefore = undefined;
        return;
      }
      if (next.glide && applied !== undefined) {
        const confirmed = offBefore !== undefined && offBefore > applied === next.value > applied;
        offBefore = next.value;
        if (!confirmed) return;
      }
      offBefore = undefined;
      applied = next.value;
      if (next.glide) delay.delayTime.setTargetAtTime(next.value, ctx.currentTime, TAP_GLIDE_S);
      else delay.delayTime.setValueAtTime(next.value, ctx.currentTime);
    },
    close(): void {
      if (!open) return;
      open = false;
      try {
        bus.disconnect(delay);
      } catch {
        // the bus was replaced with its context
      }
      delay.disconnect();
      silence.stop();
      silence.disconnect();
      for (const t of dest.stream.getTracks()) t.stop();
    },
  };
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
      this.gain.connect(songBus(ctx));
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
