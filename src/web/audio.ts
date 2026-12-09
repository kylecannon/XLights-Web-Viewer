// Playback clocks. The sequence frame shown is chosen from clock.time, so the
// clock must report what is audible now, not what was last scheduled.
//
// Every clock runs at a speed (setRate): song seconds per real second, 0.25 to
// 4 in the viewer (speed.ts). The song keeps its pitch at any speed.
//
// AudioClock plays the song with an HTMLAudioElement (playbackRate and
// preservesPitch) routed into the AudioContext with createMediaElementSource;
// an AudioBufferSourceNode cannot change speed and keep the pitch. The whole
// track is decoded once on load (xLights' AudioManager also decodes the full
// file), for its exact length and to fail early on a file the browser cannot
// read, and the element plays those samples as a 16-bit WAV (wav.ts): a PCM
// file seeks to the exact sample, where a compressed one's seek can land off
// the time the element reports, and the timeline is the one the decoded
// buffer had. The float samples are dropped once encoded.
//
// The element is the page's to command but can be told to play or pause from
// outside too (a media key, the OS's Now Playing, headphones taken out). A
// pause from outside pauses the clock where the sound stopped; a play from
// outside is refused, as the lights would not follow it.
//
// The element's currentTime is coarse and starts late after play and seek, so
// it is not the clock itself. The time is a line through an anchor (SongLine):
// song position against the AudioContext's audible time, corrected for output
// latency with getOutputTimestamp() as before, advancing at the speed. After a
// play or seek the line holds until the element's currentTime moves, then
// starts where the element says it started; while playing it is pulled toward
// currentTime (less the output lag, in song seconds) when the two drift apart
// by more than DRIFT_S.
//
// The page has one AudioContext for its lifetime (sharedAudioContext); each
// AudioClock adds its element's source and a gain node to it and removes them
// in dispose().
//
// Every AudioClock's gain feeds one song bus (songBus), and the bus feeds the
// speakers. A recording taps the bus (openSongTap), not a clock's own nodes, so
// the tap outlives the gain a new clock brings. The tap's delay follows the
// output lag the clock takes off; the lag is real seconds at any speed.
//
// A frame step plays one sequence frame of the song (AudioClock.playFrame,
// frame-sound.ts), read back out of the WAV the element plays, into the same
// gain node, so the song is held once and the step takes the song's volume.
//
// TailClock runs a sequence that is longer than its song: the song's clock up to
// the song's end, then a timer to the end of the sequence.

import { wavBlob, wavLayout } from './wav.ts';
import { FrameSound } from './frame-sound.ts';

export interface Clock {
  load(file: Blob): Promise<void>;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  // Song seconds per real second, from now on; the time stays where it is.
  setRate(rate: number): void;
  readonly rate: number;
  readonly time: number;
  readonly duration: number;
  readonly playing: boolean;
}

function clamp(t: number, lo: number, hi: number): number {
  return t < lo ? lo : t > hi ? hi : t;
}

// A usable rate: positive and finite, else 1. The viewer's own limits are in
// speed.ts.
function cleanRate(rate: number): number {
  return Number.isFinite(rate) && rate > 0 ? rate : 1;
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
// Exported for the sync check (dev/sync.ts), which listens to it.
export function songBus(ctx: AudioContext): GainNode {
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

// ------------------------------------------------------------------ SongLine

// A gap between the line and the element's account this small (song seconds)
// is left alone: a third of a 25 ms frame. At 1x the element's account and the
// line's start agree to about 2 ms (dev/sync.html), so the line keeps its
// start; the averaged gap jitters by well under this.
export const DRIFT_S = 0.008;
// The gap is averaged with this time constant before it counts: one reading
// jitters by an audio callback or more.
export const DRIFT_AVG_S = 0.25;
// A gap over DRIFT_S closes with this time constant: the picture runs a little
// slow or fast for a moment rather than jumping.
export const DRIFT_SLEW_S = 0.3;
// A gap this large (the element stalled, or jumped) for DRIFT_SNAP_HOLD_S on
// end closes at once.
export const DRIFT_SNAP_S = 0.25;
export const DRIFT_SNAP_HOLD_S = 0.1;

// A speed change's segment is kept this long (time base seconds) after a later
// one starts: longer than any output lag, so a time still heard at the older
// speed finds it. At most SEGMENTS_MAX are kept.
export const SEGMENT_KEEP_S = 2;
const SEGMENTS_MAX = 16;

interface Segment {
  pos: number;
  at: number;
  rate: number;
}

// The song position against a time base (AudioClock: the context's audible
// time), as segments of a line: the newest is pos at `at`, advancing at `rate`
// from there. Before `at` the segments before it hold: the old speeds after a
// speed change (the sound rendered before it still plays out at that speed,
// however many changes land within the output lag), and before the first, the
// start held (the sound started at `at` is not heard sooner).
export class SongLine {
  // Oldest first; never empty.
  private segs: Segment[] = [{ pos: 0, at: 0, rate: 1 }];
  private gap = 0; // averaged (reference - position), song seconds
  private sampledAt = 0; // the time base at the last correct()
  private farSince = Number.NaN; // since when the gap has been DRIFT_SNAP_S or more
  private closing = false; // the gap went over DRIFT_S and is being closed

  private get last(): Segment {
    return this.segs[this.segs.length - 1];
  }

  get pos(): number {
    return this.last.pos;
  }

  get at(): number {
    return this.last.at;
  }

  get rate(): number {
    return this.last.rate;
  }

  // A play or seek: held at pos until at, then advancing at rate.
  start(pos: number, at: number, rate: number): void {
    this.segs = [{ pos, at, rate }];
    this.resetGap();
  }

  private resetGap(): void {
    this.gap = 0;
    this.sampledAt = this.at;
    this.farSince = Number.NaN;
    this.closing = false;
  }

  // A speed change at `at`: the position there carries on at the new rate.
  changeRate(at: number, rate: number): void {
    const start = Math.max(at, this.at);
    this.segs.push({ pos: this.position(start), at: start, rate });
    // Segments a later one replaced SEGMENT_KEEP_S ago are not heard any more.
    while (this.segs.length > SEGMENTS_MAX || (this.segs.length > 1 && this.segs[1].at <= start - SEGMENT_KEEP_S)) this.segs.shift();
    this.resetGap();
  }

  position(t: number): number {
    for (let i = this.segs.length - 1; i >= 0; i--) {
      const s = this.segs[i];
      if (t >= s.at) return s.pos + (t - s.at) * s.rate;
    }
    return this.segs[0].pos;
  }

  // Pulls the line toward ref, the position heard at t by another account (the
  // media element's). The gap is averaged over DRIFT_AVG_S; once it is over
  // DRIFT_S it closes with DRIFT_SLEW_S, to under DRIFT_S / 4. A gap of DRIFT_SNAP_S or more that
  // lasts DRIFT_SNAP_HOLD_S closes at once. Readings before `at` are skipped:
  // there the reference still runs on the segment before. Moves only the part
  // of the line from `at` on.
  correct(t: number, ref: number): void {
    if (t < this.at || !Number.isFinite(ref)) return;
    const dt = t - this.sampledAt;
    if (!(dt > 0)) return;
    this.sampledAt = t;
    const err = ref - this.position(t);
    if (Math.abs(err) >= DRIFT_SNAP_S) {
      if (Number.isNaN(this.farSince)) this.farSince = t;
      if (t - this.farSince >= DRIFT_SNAP_HOLD_S) {
        this.last.pos += err;
        this.gap = 0;
        this.farSince = Number.NaN;
        this.closing = false;
      }
      return;
    }
    this.farSince = Number.NaN;
    this.gap += (err - this.gap) * (1 - Math.exp(-dt / DRIFT_AVG_S));
    // Once over DRIFT_S, the gap is closed to a quarter of it, not left at the edge.
    const size = Math.abs(this.gap);
    if (size > DRIFT_S) this.closing = true;
    else if (size < DRIFT_S / 4) this.closing = false;
    if (!this.closing) return;
    const step = this.gap * (1 - Math.exp(-dt / DRIFT_SLEW_S));
    this.last.pos += step;
    this.gap -= step;
  }
}

// ------------------------------------------------------------------ AudioClock

// How long a getOutputTimestamp() reading is reused. The reading maps context
// time to performance time, and both clocks run at the same rate, so
// extrapolating from a reading this old is as good as a fresh one; it saves an
// object per call.
const TIMESTAMP_REUSE_MS = 50;
// After a play or seek the time holds until the element's currentTime has
// moved this far (song seconds) from where it was put: less is a seek landing
// a hair off, not playback.
export const START_MOVE_S = 0.002;
// A playing element whose currentTime has not moved after this long (audible
// seconds) starts the line anyway, and drift correction takes over.
export const START_WAIT_S = 0.5;
// After the element ends, the longest the clock runs on (audible seconds)
// before it stops, whatever the line says: more than any output lag.
export const END_RUN_S = 1;
// What AudioClock takes from outside besides the shared context; tests pass
// stand-ins.
export interface AudioClockOptions {
  media?: () => HTMLAudioElement; // a new element for the song
  now?: () => number; // performance.now()
}

function keepPitch(el: HTMLMediaElement): void {
  el.preservesPitch = true;
  // Older Firefox and Safari know only the prefixed names.
  const legacy = el as HTMLMediaElement & { mozPreservesPitch?: boolean; webkitPreservesPitch?: boolean };
  if ('mozPreservesPitch' in el) legacy.mozPreservesPitch = true;
  if ('webkitPreservesPitch' in el) legacy.webkitPreservesPitch = true;
}

export class AudioClock implements Clock {
  private readonly makeMedia: () => HTMLAudioElement;
  private readonly now: () => number;
  private el: HTMLAudioElement | null = null;
  private url = '';
  private source: MediaElementAudioSourceNode | null = null;
  private gain: GainNode | null = null;
  private frameSound: FrameSound | null = null; // a frame step's sound, from the WAV
  private length = 0; // the decoded song's length, seconds
  private speed = 1;
  private isPlaying = false;
  private offset = 0; // the paused position
  private readonly line = new SongLine();
  // Played or seeked while playing, and the element has not moved yet: the
  // time holds at line.pos. waitFrom is the element's currentTime then.
  private waiting = false;
  private waitFrom = 0;
  private lastReported = 0; // keeps time monotonic within one play run
  private generation = 0; // a play() refusal from an earlier run is ignored
  private disposed = false;
  // Last usable getOutputTimestamp() reading and when it was taken.
  private tsContext = 0;
  private tsPerf = 0;
  private tsTakenAt = -Infinity;

  // The element has played its last sample into the context. The end is heard
  // the output lag later, so the clock runs on along the line to the song's
  // length (or for at most END_RUN_S) before it stops.
  private endedAt = Number.NaN;
  private readonly onEnded = (): void => {
    if (!this.isPlaying) return;
    this.waiting = false;
    this.endedAt = this.audibleTime(this.context());
  };

  // The clock's own play() and pause() set isPlaying before they reach the
  // element, and these events arrive a task later, so they are judged by the
  // state then, not by who asked. A pause the clock did not ask for (a media
  // key, the OS, headphones taken out) pauses the clock where the sound
  // stopped; the element's own pause at its end is left to onEnded.
  private readonly onPause = (): void => {
    const el = this.el;
    if (!el || !this.isPlaying || !el.paused || el.ended) return;
    const stopped = el.currentTime;
    this.pause();
    if (this.offset > stopped) {
      this.offset = stopped;
      this.lastReported = stopped;
    }
  };

  // A play the clock did not ask for is undone: the clocks above (TailClock,
  // the Player) would not follow it, and the sound would run without lights.
  private readonly onPlay = (): void => {
    const el = this.el;
    if (!el || this.isPlaying || el.paused) return;
    el.pause();
  };

  private loads = 0; // a load overtaken by a later one stops

  constructor(options: AudioClockOptions = {}) {
    this.makeMedia = options.media ?? ((): HTMLAudioElement => new Audio());
    this.now = options.now ?? ((): number => performance.now());
  }

  private context(): AudioContext {
    return sharedAudioContext();
  }

  async load(file: Blob): Promise<void> {
    this.release();
    this.isPlaying = false;
    this.waiting = false;
    this.endedAt = Number.NaN;
    this.offset = 0;
    this.lastReported = 0;
    const token = ++this.loads;
    const ctx = this.context();
    const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
    if (this.disposed || token !== this.loads) return;
    this.length = decoded.duration;
    // Nothing waits for the element to load: decodeAudioData has read the song
    // and the WAV is made here. (iOS loads no media data before a play.)
    const wav = wavBlob(decoded);
    const el = this.makeMedia();
    el.preload = 'auto';
    keepPitch(el);
    el.playbackRate = this.speed;
    el.addEventListener('ended', this.onEnded);
    el.addEventListener('pause', this.onPause);
    el.addEventListener('play', this.onPlay);
    this.el = el;
    this.url = URL.createObjectURL(wav);
    el.src = this.url;
    this.source = ctx.createMediaElementSource(el);
    this.gain = ctx.createGain();
    this.source.connect(this.gain);
    this.gain.connect(songBus(ctx));
    // The WAV Blob is the one the element's URL already holds: no second copy.
    this.frameSound = new FrameSound(ctx, this.gain, wav, wavLayout(decoded));
  }

  // Plays sequence frame `frame` (of stepMs) of the song once, forwards at 1x,
  // through the song's gain, cutting short the frame played before. Silent
  // past the song's end and with no song loaded. A frame step's sound
  // (frame-step.ts); the clock itself does not move.
  playFrame(frame: number, stepMs: number): Promise<void> {
    if (!this.frameSound || this.disposed) return Promise.resolve();
    return this.frameSound.play(frame, stepMs);
  }

  // Must run from a user gesture the first time (autoplay policy). A play the
  // browser refuses pauses the clock again.
  play(): void {
    const el = this.el;
    if (this.isPlaying || !el || !this.source || this.disposed) return;
    const ctx = this.context();
    if (ctx.state !== 'running') void ctx.resume();
    // A resumed context maps to performance time differently: read it again.
    this.tsTakenAt = -Infinity;
    if (this.offset >= this.length) this.offset = 0;
    this.frameSound?.stop();
    el.playbackRate = this.speed;
    this.isPlaying = true;
    this.startAt(this.offset);
    this.playElement(el);
  }

  private playElement(el: HTMLMediaElement): void {
    const gen = ++this.generation;
    el.play().catch(() => {
      if (gen === this.generation && this.isPlaying) this.pause();
    });
  }

  // Stops playback and leaves the shared context. The clock is unusable after.
  dispose(): void {
    this.isPlaying = false;
    this.waiting = false;
    this.disposed = true;
    this.release();
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.offset = this.time;
    if (!this.isPlaying) return; // the time read found the end
    this.generation++;
    this.isPlaying = false;
    this.waiting = false;
    this.endedAt = Number.NaN;
    this.el?.pause();
  }

  seek(seconds: number): void {
    const t = clamp(Number.isFinite(seconds) ? seconds : 0, 0, this.length);
    if (this.isPlaying) {
      const el = this.el;
      this.startAt(t);
      // Seeking back from the heard end: the element has stopped by then.
      if (el && el.paused) this.playElement(el);
    } else {
      this.offset = t;
      this.lastReported = t;
    }
  }

  setRate(rate: number): void {
    const r = cleanRate(rate);
    if (r === this.speed) return;
    if (this.isPlaying && this.waiting) this.line.start(this.line.pos, this.line.at, r);
    else if (this.isPlaying) this.line.changeRate(this.context().currentTime, r);
    this.speed = r;
    if (this.el) this.el.playbackRate = r;
  }

  get rate(): number {
    return this.speed;
  }

  // Song seconds audible at this instant.
  get time(): number {
    const el = this.el;
    if (!this.isPlaying || !el) return this.offset;
    const ctx = this.context();
    const audible = this.audibleTime(ctx);
    const head = ctx.currentTime;
    if (this.waiting) this.checkStarted(el, head, audible);
    if (!this.waiting && !el.paused && !el.seeking && !el.ended) {
      // The element is at currentTime where the context renders (head); what
      // is heard now left there the output lag ago, at this speed.
      const lag = Math.max(0, head - audible);
      this.line.correct(audible, el.currentTime - lag * this.speed);
    }
    let t = this.waiting ? this.line.pos : this.line.position(audible);
    t = clamp(t, 0, this.length);
    if (t < this.lastReported) t = this.lastReported;
    // The run ends at the song's length whether or not the element has said
    // so yet (it may run a hair past the decoded length, or its event may be
    // late): a clock that stopped reporting must not keep the element playing.
    if (t >= this.length || (!Number.isNaN(this.endedAt) && audible - this.endedAt > END_RUN_S)) {
      t = this.length;
      this.offset = t;
      this.isPlaying = false;
      this.waiting = false;
      this.endedAt = Number.NaN;
      this.generation++;
      el.pause();
    }
    this.lastReported = t;
    return t;
  }

  get duration(): number {
    return this.length;
  }

  get playing(): boolean {
    // Reading time ends a run that has reached the end.
    if (this.isPlaying) void this.time;
    return this.isPlaying;
  }

  // Puts the element at pos and holds the time there until it moves.
  private startAt(pos: number): void {
    const el = this.el;
    if (!el) return;
    if (Math.abs(el.currentTime - pos) > 0.001) el.currentTime = pos;
    this.waitFrom = el.currentTime;
    this.endedAt = Number.NaN;
    this.line.start(pos, this.context().currentTime, this.speed);
    this.waiting = true;
    this.lastReported = pos;
  }

  // Once the element plays from where it was put, the line starts at the
  // context time it started: currentTime has moved `moved` song seconds by the
  // render time `head`.
  private checkStarted(el: HTMLMediaElement, head: number, audible: number): void {
    if (el.paused || el.seeking) return;
    const moved = el.currentTime - this.waitFrom;
    if (moved > START_MOVE_S) {
      this.line.start(this.line.pos, Math.max(this.line.at, head - moved / this.speed), this.speed);
      this.waiting = false;
    } else if (audible - this.line.at > START_WAIT_S) {
      this.line.start(this.line.pos, head, this.speed);
      this.waiting = false;
    }
  }

  // The context time audible now: the output timestamp extrapolated to now,
  // or before there is one, the context time less the reported latency.
  private audibleTime(ctx: AudioContext): number {
    const now = this.now();
    if (now - this.tsTakenAt > TIMESTAMP_REUSE_MS) {
      const ts = ctx.getOutputTimestamp();
      if (ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) {
        this.tsContext = ts.contextTime;
        this.tsPerf = ts.performanceTime;
        this.tsTakenAt = now;
      }
    }
    // tsContext was audible at tsPerf; extrapolate to now.
    if (this.tsTakenAt > -Infinity) return this.tsContext + (now - this.tsPerf) / 1000;
    return ctx.currentTime - reportedLag(ctx);
  }

  // Lets go of the element, its Blob URL and its nodes.
  private release(): void {
    this.generation++;
    const el = this.el;
    this.el = null;
    if (el) {
      el.removeEventListener('ended', this.onEnded);
      el.removeEventListener('pause', this.onPause);
      el.removeEventListener('play', this.onPlay);
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    if (this.frameSound) this.frameSound.close();
    this.frameSound = null;
    if (this.source) this.source.disconnect();
    if (this.gain) this.gain.disconnect();
    this.source = null;
    this.gain = null;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = '';
  }
}

// ------------------------------------------------------------------ timers

// The same surface for a sequence with no audio, driven by performance.now()
// (or `now`). duration is the sequence length; load() is accepted and ignored.
export class TimerClock implements Clock {
  private durationS: number;
  private readonly now: () => number;
  private isPlaying = false;
  private offset = 0;
  private startMs = 0;
  private speed = 1;

  constructor(durationSeconds = Infinity, now: () => number = () => performance.now()) {
    this.durationS = durationSeconds;
    this.now = now;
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
    this.startMs = this.now();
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
    this.startMs = this.now();
  }

  setRate(rate: number): void {
    const r = cleanRate(rate);
    if (r === this.speed) return;
    if (this.isPlaying) {
      const t = this.time; // may end the run
      this.offset = t;
      this.startMs = this.now();
    }
    this.speed = r;
  }

  get rate(): number {
    return this.speed;
  }

  get time(): number {
    if (!this.isPlaying) return this.offset;
    const t = this.offset + ((this.now() - this.startMs) / 1000) * this.speed;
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
// there (reached by playing or by seeking) a timer counts on to `total` at the
// same speed. The song clock is never played or seeked in the tail, so its own
// rewind-at-end and seek clamp never act there; it is told every speed change.
// The tail starts only when the song reaches its end: a song that stops short
// (refused, or paused from outside) pauses this clock.
export class TailClock implements Clock {
  private readonly song: Clock;
  private readonly total: number;
  private readonly now: () => number;
  private isPlaying = false;
  private inTail = false; // the position is at or past the song's end
  private tailOffset = 0; // tail position (s) at tailStartMs, or the paused tail position
  private tailStartMs = 0;
  private speed: number;

  constructor(song: Clock, totalSeconds: number, now: () => number = () => performance.now()) {
    this.song = song;
    this.total = Math.max(totalSeconds, song.duration);
    this.now = now;
    this.speed = song.rate;
  }

  async load(file: Blob): Promise<void> {
    await this.song.load(file);
  }

  get duration(): number {
    return this.total;
  }

  get rate(): number {
    return this.speed;
  }

  get playing(): boolean {
    if (this.isPlaying) void this.time;
    return this.isPlaying;
  }

  get time(): number {
    const songEnd = this.song.duration;
    if (!this.inTail) {
      const t = this.song.time;
      if (!this.isPlaying) return t;
      if (t >= songEnd) {
        // The song ran out while playing: the timer takes over from its end.
        if (songEnd >= this.total) {
          this.isPlaying = false;
          return songEnd;
        }
        this.enterTail(songEnd);
        return songEnd;
      }
      // The song stopped short of its end (a play the browser refused, a
      // pause from outside): so does this clock, where the song stopped.
      if (!this.song.playing) this.isPlaying = false;
      return t;
    }
    if (!this.isPlaying) return this.tailOffset;
    const t = this.tailOffset + ((this.now() - this.tailStartMs) / 1000) * this.speed;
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

  setRate(rate: number): void {
    const r = cleanRate(rate);
    if (r === this.speed) return;
    if (this.isPlaying) {
      const t = this.time; // may hand over to the tail, or end the run
      if (this.isPlaying && this.inTail) {
        this.tailOffset = t;
        this.tailStartMs = this.now();
      }
    }
    this.speed = r;
    this.song.setRate(r);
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
