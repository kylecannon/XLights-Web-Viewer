// Playback clocks. The sequence frame shown is chosen from clock.time, so the
// clock must report what is audible now, not what was last scheduled.
//
// Every clock runs at a speed (setRate): song seconds per real second, 0.25 to
// 4 in the viewer (speed.ts). The song keeps its pitch at any speed.
//
// AudioClock decodes the whole track once on load (xLights' AudioManager also
// decodes the full file) and keeps the AudioBuffer. It plays the song one of
// two ways, by speed:
//
// - At 1x, an AudioBufferSourceNode started at a known context time, made
//   anew on every play, seek and hand-over. The song position is that start
//   plus the context's audible time since, so sound and picture are
//   sample-exact. This is the path the viewer had before it had speeds.
// - At any other speed, an HTMLAudioElement (playbackRate and preservesPitch)
//   routed into the AudioContext with createMediaElementSource, through a
//   gain of its own; a buffer source cannot change speed and keep the pitch.
//   The element plays the decoded samples as a 16-bit WAV (wav.ts), built the
//   first time a speed other than 1x is chosen, a slice at a time between
//   frames (WavBuilder), so a session that stays at 1x holds the song once
//   and a long song does not stall the page. Until the WAV is ready the song
//   plays on (or starts) from the buffer at 1x, and the picture with it. The
//   WAV is kept until the next load.
//
// 1x plays from the buffer source because the element at 1x put the sound
// about 45 ms further behind the picture on a real show (three recordings
// each: 96 to 107 ms with the element, 57 to 59 ms with the buffer source,
// the same as before speeds came in). Made-up data does not show it
// (dev/sync.html and click-track recordings put the element at 1x within a
// few ms of the buffer source); why is not known.
//
// A speed change while playing hands over between the two without a gap.
// To the element: the buffer plays on at 1x and the line with it, while the
// element is started behind its gain at 0, a little behind the position being
// rendered above 1x and ahead of it below (HANDOVER_LEAD_S). Once the element
// is seen moving, the context time where its position meets the buffer's is
// worked out, and there the buffer stops, the element's gain opens and the
// line turns to the new speed. To 1x: at SWAP_AHEAD_S past the render head a
// buffer source starts from the position the line gives there and the
// element's gain closes; the element is paused once that has passed. Either
// way one source is heard at a time, and the time never holds. Within
// HANDOVER_END_S of the song's end the buffer plays the song out at 1x.
//
// The element is the page's to command but can be told to play or pause from
// outside too (a media key, the OS's Now Playing, headphones taken out). While
// it plays, a pause from outside pauses the clock where the sound stopped; a
// play from outside is refused at any time, as the lights would not follow it.
//
// The time is a line through an anchor (SongLine): song position against the
// AudioContext's audible time, corrected for output latency with
// getOutputTimestamp(), advancing at the speed. At 1x the line starts at the
// buffer source's start and is never moved. With the element, its currentTime
// is coarse and starts late after play and seek, so it is not the clock
// itself: after a play or seek the line holds until currentTime moves, then
// starts where the element says it started; while playing it is pulled toward
// currentTime (less the output lag, in song seconds) when the two drift apart
// by more than DRIFT_S.
//
// The page has one AudioContext for its lifetime (sharedAudioContext); each
// AudioClock adds its sources and a gain node to it and removes them in
// dispose(). From its first load until dispose() it also holds the output
// awake (holdOutputAwake) while the person is at the page, so a Play after a
// pause is heard at once.
//
// Every AudioClock's gain feeds one song bus (songBus), and the bus feeds the
// speakers through the volume (songVolume, set by setSongVolume from the
// player bar's volume, volume.ts). A recording taps the bus (openSongTap), not
// a clock's own nodes, so the tap outlives the sources a pause or seek
// replaces and the gain a new clock brings, and records the song at full level
// whatever the volume. The tap's delay follows the output lag the clock takes
// off; the lag is real seconds at any speed. The volume is a gain and nothing
// more: no latency, so the clock's sync does not change with it.
//
// A frame step plays one sequence frame of the song (AudioClock.playFrame,
// frame-sound.ts), copied out of the decoded buffer, into the same gain node,
// so the step takes the song's volume.
//
// TailClock runs a sequence that is longer than its song: the song's clock up to
// the song's end, then a timer to the end of the sequence.
//
// A song still being downloaded (the demo's, demo/song-feed.ts) plays from
// what has come of it: load() takes the start of the file, and grow() a longer
// start, or all of it, while it plays. The first part of an MP3 decodes to the
// first part of the song, sample for sample but for its last few, which are
// left off (PARTIAL_CUT_S). So the new buffer takes over from the old at a
// whole sample just past the render head, at the position the line gives
// there, and the line itself is never touched: sound and picture stay as they
// were. Past what has come the song is over as far as AudioClock knows, and
// TailClock's timer runs the lights on in silence; songGrew() puts them back
// on the song once it reaches that far. No speed but 1x is heard before the
// whole song is here, as the element needs all of it.

import { WavBuilder } from './wav.ts';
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
  // How the time moves now, for a clock whose time can hold still while it
  // plays (live output, src/web/live.ts): song seconds per real second, 0
  // while it holds; and while it holds, for how many ms more (-1 not known).
  // Without it the time moves at `rate` while playing.
  motion?(): Motion;
}

export interface Motion {
  rate: number;
  stillMs: number;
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
let sharedVolume: GainNode | null = null;
// The volume's gain (volume.ts volumeGain), kept here so a bus made later
// starts at it.
let songGain = 1;

// How long a volume change takes: setTargetAtTime with a third of this as its
// time constant is 95% of the way there at VOLUME_RAMP_S, with no step to click.
export const VOLUME_RAMP_S = 0.02;
// When the gain is set to its target exactly, so mute ends in true silence
// rather than an exponential tail.
const VOLUME_SETTLE_S = 0.15;

// The node every song plays into, connected to the speakers through the
// volume (songVolume); one per context. A recording's tap (openSongTap) and
// the sync check (dev/sync.ts) listen to the bus, before the volume, so they
// hear the song at full level whatever the volume is.
export function songBus(ctx: AudioContext): GainNode {
  if (!sharedBus || sharedBus.context !== ctx) {
    sharedBus = ctx.createGain();
    sharedVolume = ctx.createGain();
    sharedVolume.gain.value = songGain;
    sharedBus.connect(sharedVolume);
    sharedVolume.connect(ctx.destination);
  }
  return sharedBus;
}

// The volume node between the song bus and the speakers. Exported for tests
// and browser checks.
export function songVolume(ctx: AudioContext): GainNode {
  songBus(ctx);
  return sharedVolume as GainNode;
}

// Sets the song's gain at the speakers (volume.ts volumeGain): song and frame
// steps at every speed. Makes no AudioContext: before there is one the gain
// waits for the bus. On a running context it glides over VOLUME_RAMP_S; on one
// not running it is set at once, so a ramp scheduled there cannot play out on
// the next Play as a blip at the old level.
export function setSongVolume(gain: number): void {
  const g = Number.isFinite(gain) ? Math.min(1, Math.max(0, gain)) : 1;
  songGain = g;
  const node = sharedVolume;
  if (!node || node.context.state === 'closed') return;
  const param = node.gain;
  const ctx = node.context;
  if (ctx.state !== 'running') {
    param.cancelScheduledValues(0);
    param.value = g;
    return;
  }
  const now = ctx.currentTime;
  param.cancelScheduledValues(now);
  param.setTargetAtTime(g, now, VOLUME_RAMP_S / 3);
  param.setValueAtTime(g, now + VOLUME_SETTLE_S);
}

// The output is kept awake while a song is loaded and the person is at the
// page. Chromium moves a context whose output has been exactly zero for 30 s
// onto a timer-driven stand-in sink (SilentSinkSuspender): currentTime runs
// on, the real device stops, and the operating system lets go of the output.
// The first sound after that wakes the device from cold. On built-in speakers
// that costs about 40 ms; on Bluetooth earbuds the OS routes them again and
// the start of the song (2.3 s in one measured case) is lost while the time,
// and so the lights, run on as if heard. No page API shows the route settling, so the clock
// cannot wait for it.
//
// A constant of KEEP_AWAKE_LEVEL into the speakers keeps the output from ever
// being exactly zero, so the device never stops. It is -120 dBFS of DC: below
// a 16-bit output's smallest step, with no frequency to hum at, and its start
// and stop are steps of the same size, too small to click. It goes straight to
// the destination, not the song bus, so a recording or the sync check never
// hears it.
//
// The cost: while the output runs, macOS's audio server holds an assertion
// that stops the Mac idle-sleeping, and earbuds on the output stay in use. So
// the constant runs only while the page is shown and the person has used it
// (pointer, key, wheel, focus, play, pause, a frame step) within
// KEEP_AWAKE_IDLE_MS, or while a song plays (AwakeHold.playing), shown or
// hidden. Past that, or once the page is hidden with no song playing, it
// stops, and 30 s later Chromium stops the device as it did before. The next
// input on the page starts it again; a Play that soon after finds a cold
// device again. A song playing kept the device awake by itself until the
// volume could be 0 (volume.ts): muted or at 0 it plays silence, so playing
// counts as activity in a hidden page too (the lights can play on from a
// background tab), and unmuting after a long hands-off stretch finds the
// device still running. That costs nothing an audible song did not.
//
// Only in Chromium, the browser with the stand-in sink (browserPresence). In
// WebKit any non-zero output marks the page as playing audio.
export const KEEP_AWAKE_LEVEL = 1e-6;
// Ten minutes: twice the longest idle measured (300 s), and a Mac set to sleep
// after 10 min idle still sleeps 30 s past its time.
export const KEEP_AWAKE_IDLE_MS = 10 * 60 * 1000;

// What the keep-alive watches. browserPresence() is the page's; tests pass
// their own.
export interface Presence {
  now(): number; // ms
  hidden(): boolean;
  // Calls onInput on the person's input and onVisibility when the page is
  // shown or hidden, until the returned function is called.
  listen(onInput: () => void, onVisibility: () => void): () => void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'focus'] as const;

// The page's presence, or null where the keep-alive is not wanted: outside a
// page, and in browsers other than Chromium (iOS Chrome is WebKit and says
// CriOS).
export function browserPresence(): Presence | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (!/\bChrom(e|ium)\//.test(navigator.userAgent)) return null;
  return {
    now: (): number => performance.now(),
    hidden: (): boolean => document.visibilityState === 'hidden',
    listen(onInput, onVisibility): () => void {
      for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, { capture: true, passive: true });
      document.addEventListener('visibilitychange', onVisibility);
      return (): void => {
        for (const type of INPUT_EVENTS) window.removeEventListener(type, onInput, { capture: true });
        document.removeEventListener('visibilitychange', onVisibility);
      };
    },
    setTimer: (fn, ms): unknown => setTimeout(fn, ms),
    clearTimer: (handle): void => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
}

// A hold on the output: touch() counts as the person's activity; playing(true)
// counts as activity until playing(false), from which the idle limit runs;
// release() lets go (more calls do nothing).
export interface AwakeHold {
  touch(): void;
  playing(on: boolean): void;
  release(): void;
}

interface Awake {
  ctx: BaseAudioContext;
  presence: Presence;
  holders: number;
  playing: number; // holds playing now
  node: ConstantSourceNode | null; // the constant, while it runs
  lastActive: number; // presence.now() at the last activity
  timer: unknown; // when the idle limit runs out, while the node runs
  unlisten: () => void;
}

const awakeOn = new WeakMap<BaseAudioContext, Awake>();

// Starts or stops the constant to match the page, and times the idle limit.
function settleAwake(a: Awake): void {
  const p = a.presence;
  if (a.timer !== undefined) p.clearTimer(a.timer);
  a.timer = undefined;
  const left = a.lastActive + KEEP_AWAKE_IDLE_MS - p.now();
  const playing = a.playing > 0;
  // A song playing keeps it running even in a hidden page: audible, the song
  // holds the output anyway, and muted it would otherwise go silent and move
  // the output onto the stand-in sink, and the clock's lag with it.
  if (a.holders > 0 && (playing || (!p.hidden() && left > 0))) {
    if (!a.node) {
      const node = a.ctx.createConstantSource();
      node.offset.value = KEEP_AWAKE_LEVEL;
      node.connect(a.ctx.destination);
      node.start();
      a.node = node;
    }
    // While a song plays there is no limit to time; the last playing(false)
    // settles again.
    if (playing) return;
    a.timer = p.setTimer(() => {
      a.timer = undefined;
      settleAwake(a);
    }, left);
    return;
  }
  if (a.node) {
    a.node.stop();
    a.node.disconnect();
    a.node = null;
  }
}

// Activity: a timestamp while the constant runs (pointermove fires often),
// a start when it does not.
function wakeAwake(a: Awake): void {
  a.lastActive = a.presence.now();
  if (!a.node) settleAwake(a);
}

const NO_HOLD: AwakeHold = { touch(): void {}, playing(): void {}, release(): void {} };

// Holds the output awake on ctx (above) until released. One constant and one
// set of listeners per context, made by its first holder, whose presence the
// later ones share, and removed when its last lets go. Taking a hold counts as
// activity. With no presence it holds nothing.
export function holdOutputAwake(ctx: BaseAudioContext, presence: Presence | null = browserPresence()): AwakeHold {
  if (!presence) return NO_HOLD;
  let held = awakeOn.get(ctx);
  if (!held) {
    const a: Awake = {
      ctx,
      presence,
      holders: 0,
      playing: 0,
      node: null,
      lastActive: presence.now(),
      timer: undefined,
      unlisten: (): void => {},
    };
    a.unlisten = presence.listen(
      () => wakeAwake(a),
      () => settleAwake(a),
    );
    awakeOn.set(ctx, a);
    held = a;
  }
  const mine = held;
  mine.holders++;
  wakeAwake(mine);
  let open = true;
  let playing = false;
  return {
    touch(): void {
      if (open) wakeAwake(mine);
    },
    playing(on: boolean): void {
      if (!open || on === playing) return;
      playing = on;
      mine.playing += on ? 1 : -1;
      mine.lastActive = presence.now();
      settleAwake(mine);
    },
    release(): void {
      if (!open) return;
      open = false;
      if (playing) {
        playing = false;
        mine.playing--;
      }
      if (--mine.holders > 0) {
        settleAwake(mine);
        return;
      }
      settleAwake(mine);
      mine.unlisten();
      awakeOn.delete(ctx);
    },
  };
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
// start held (the sound started at `at` is not heard sooner). A segment of rate
// 0 holds its position: AudioClock's element has been told to play and has not
// started yet.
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

  // How the position moves at t: the rate of the segment there. Before the
  // first segment, or on one of rate 0, it holds until the next segment that
  // moves starts (ms of the time base), or for a time not known (-1).
  motionAt(t: number): Motion {
    let i = this.segs.length - 1;
    while (i >= 0 && t < this.segs[i].at) i--;
    if (i >= 0 && this.segs[i].rate > 0) return { rate: this.segs[i].rate, stillMs: 0 };
    for (let j = i + 1; j < this.segs.length; j++) {
      if (this.segs[j].rate > 0) return { rate: 0, stillMs: (this.segs[j].at - t) * 1000 };
    }
    return { rate: 0, stillMs: -1 };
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
// After the song's source (buffer source or element) ends, the longest the
// clock runs on (audible seconds) before it stops, whatever the line says:
// more than any output lag.
export const END_RUN_S = 1;
// The WAV is built this many sample frames at a time, one slice per task:
// about 5 ms of work in Chromium on an M1 Max for stereo.
export const WAV_SLICE_FRAMES = 1 << 20;
// At a hand-over to the element, the element is put HANDOVER_LEAD_S * (1 -
// speed) song seconds from the buffer's position: behind it above 1x, ahead of
// it below. Had it started at once the two would meet HANDOVER_LEAD_S later,
// time enough to see it moving and schedule the swap. A slow start moves the
// meeting later above 1x and sooner below: at 0.75x an element that takes up
// to about 70 ms to start still meets the buffer after it is seen moving.
// Past that the swap is at once, and the sound repeats the difference.
export const HANDOVER_LEAD_S = 0.3;
// A hand-over is scheduled at least this far (context seconds) past the render
// head, so the audio thread has it in time.
export const SWAP_AHEAD_S = 0.02;
// No hand-over to the element this close (song seconds) to the song's end:
// the buffer plays it out at 1x.
export const HANDOVER_END_S = 1;
// How much of the end of a part of a song is not played: a decoder has not the
// next frame to finish the last one with. Chromium leaves 12 samples wrong and
// macOS's own decoder about 530, 12 ms at 44.1 kHz.
export const PARTIAL_CUT_S = 0.05;
// What AudioClock takes from outside besides the shared context; tests pass
// stand-ins.
export interface AudioClockOptions {
  media?: () => HTMLAudioElement; // a new element for the song
  now?: () => number; // performance.now()
  wavSliceFrames?: number; // WAV_SLICE_FRAMES
  presence?: Presence | null; // browserPresence(); null holds no keep-alive
}

function keepPitch(el: HTMLMediaElement): void {
  el.preservesPitch = true;
  // Older Firefox and Safari know only the prefixed names.
  const legacy = el as HTMLMediaElement & { mozPreservesPitch?: boolean; webkitPreservesPitch?: boolean };
  if ('mozPreservesPitch' in el) legacy.mozPreservesPitch = true;
  if ('webkitPreservesPitch' in el) legacy.webkitPreservesPitch = true;
}

// Which source plays the song while the clock plays: the decoded buffer (1x)
// or the media element (any other speed).
export type SongPath = 'buffer' | 'element';

export class AudioClock implements Clock {
  private readonly makeMedia: () => HTMLAudioElement;
  private readonly now: () => number;
  private readonly sliceFrames: number;
  private buffer: AudioBuffer | null = null; // the decoded song, held until the next load
  private bufferSource: AudioBufferSourceNode | null = null; // the 1x path's source, while it plays
  private bufferAt = 0; // the context time it starts at
  private leaving: AudioBufferSourceNode | null = null; // the one before it, until a grown buffer takes over
  private partial = false; // the buffer is only the start of the song (load, grow)
  private el: HTMLAudioElement | null = null; // made the first time a speed other than 1x is chosen
  private builder: WavBuilder | null = null; // the element's WAV, while it is being built
  private buildTimer: ReturnType<typeof setTimeout> | undefined;
  private url = '';
  private source: MediaElementAudioSourceNode | null = null;
  private elGain: GainNode | null = null; // the element's own gain, into gain
  private gain: GainNode | null = null;
  private frameSound: FrameSound | null = null; // a frame step's sound, from the buffer
  private length = 0; // the decoded song's length, seconds
  private speed = 1;
  private isPlaying = false;
  private livePath: SongPath = 'buffer'; // which source is heard, while isPlaying
  // A hand-over to the element is under way: the buffer is heard and the
  // element starts behind its gain at 0. swapAt is the context time the swap
  // is scheduled for, NaN until the element is seen moving.
  private handing = false;
  private swapAt = Number.NaN;
  // After a hand-over to 1x, the context time from which the element, muted,
  // is paused.
  private quietAt = Number.NaN;
  private offset = 0; // the paused position
  private readonly line = new SongLine();
  // The element was played or seeked and has not moved yet: the line's newest
  // segment holds (rate 0). waitFrom is the element's currentTime then.
  private waiting = false;
  private waitFrom = 0;
  private lastReported = 0; // keeps time monotonic within one play run
  private generation = 0; // a play() refusal from an earlier run is ignored
  private disposed = false;
  // The output held awake (holdOutputAwake): held from the first load until
  // dispose, so a reload keeps the output running; play, pause, the song's
  // end and a frame step count as activity.
  private readonly presence: Presence | null;
  private awake: AwakeHold | null = null;
  // Last usable getOutputTimestamp() reading and when it was taken.
  private tsContext = 0;
  private tsPerf = 0;
  private tsTakenAt = -Infinity;

  // The song's source has played its last sample into the context. The end is
  // heard the output lag later, so the clock runs on along the line to the
  // song's length (or for at most END_RUN_S) before it stops.
  private endedAt = Number.NaN;
  private readonly onEnded = (): void => {
    if (!this.isPlaying) return;
    // The element ran out before it was heard: the buffer plays on.
    if (this.handing) {
      this.dropHandover();
      return;
    }
    if (this.livePath !== 'element') return;
    // Ended before it was seen to start (put a hair from the end): the hold
    // runs on at the speed from here.
    if (this.waiting) this.line.changeRate(this.context().currentTime, this.speed);
    this.waiting = false;
    this.endedAt = this.audibleTime(this.context());
    this.songOver();
  };

  // The song has nothing left to sound: the output no longer needs holding
  // for it. The run itself ends when the time is next read, which a hidden
  // page with no frames to draw may not do for a long while, so the hold
  // cannot wait for that.
  private songOver(): void {
    this.awake?.playing(false);
  }

  // The clock's own play() and pause() set isPlaying before they reach the
  // element, and these events arrive a task later, so they are judged by the
  // state then, not by who asked. A pause the clock did not ask for (a media
  // key, the OS, headphones taken out) pauses the clock where the sound
  // stopped; the element's own pause at its end is left to onEnded, and the
  // pause after a hand-over to 1x finds the buffer playing the song. During a
  // hand-over to the element the buffer is heard, and the clock pauses there.
  private readonly onPause = (): void => {
    const el = this.el;
    if (!el || !this.isPlaying || !el.paused || el.ended) return;
    if (this.handing) {
      this.pause();
      return;
    }
    if (this.livePath !== 'element') return;
    const stopped = el.currentTime;
    this.pause();
    if (this.offset > stopped) {
      this.offset = stopped;
      this.lastReported = stopped;
    }
  };

  // A play the clock did not ask for is undone: the clocks above (TailClock,
  // the Player) would not follow it, and the sound would run without lights,
  // or beside the buffer at 1x.
  private readonly onPlay = (): void => {
    const el = this.el;
    if (!el || el.paused || (this.isPlaying && (this.livePath === 'element' || this.handing))) return;
    el.pause();
  };

  private loads = 0; // a load overtaken by a later one stops

  constructor(options: AudioClockOptions = {}) {
    this.makeMedia = options.media ?? ((): HTMLAudioElement => new Audio());
    this.now = options.now ?? ((): number => performance.now());
    this.sliceFrames = options.wavSliceFrames ?? WAV_SLICE_FRAMES;
    this.presence = options.presence === undefined ? browserPresence() : options.presence;
  }

  private context(): AudioContext {
    return sharedAudioContext();
  }

  // whole false: file is only the start of the song, and grow() brings more.
  async load(file: Blob, whole = true): Promise<void> {
    this.release();
    this.isPlaying = false;
    this.awake?.playing(false);
    this.waiting = false;
    this.endedAt = Number.NaN;
    this.offset = 0;
    this.lastReported = 0;
    const token = ++this.loads;
    const ctx = this.context();
    // Before the decode, so the output has woken (and earbuds have routed) by
    // the time the song can play.
    if (!this.disposed && !this.awake) this.awake = holdOutputAwake(ctx, this.presence);
    const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
    if (this.disposed || token !== this.loads) return;
    this.gain = ctx.createGain();
    this.gain.connect(songBus(ctx));
    this.takeBuffer(decoded, whole, this.gain);
    if (this.speed !== 1) this.prepareElement();
  }

  private takeBuffer(decoded: AudioBuffer, whole: boolean, gain: GainNode): void {
    this.buffer = decoded;
    this.partial = !whole;
    this.length = whole ? decoded.duration : Math.max(0, decoded.duration - PARTIAL_CUT_S);
    this.frameSound?.close();
    this.frameSound = new FrameSound(this.context(), gain, decoded);
  }

  // Whether all of the song is here.
  get whole(): boolean {
    return !this.partial;
  }

  // file: a longer start of the song load() took part of, or all of it. It
  // plays on through the change. Resolves whether the clock took it: not after
  // another load or dispose, nor when it holds no more than there was. Rejects
  // when it does not decode, and the song is as it was.
  async grow(file: Blob, whole: boolean): Promise<boolean> {
    const token = this.loads;
    const decoded = await this.context().decodeAudioData(await file.arrayBuffer());
    const gain = this.gain;
    if (this.disposed || token !== this.loads || !this.partial || !gain) return false;
    if (!whole && decoded.duration - PARTIAL_CUT_S <= this.length) return false;
    this.takeBuffer(decoded, whole, gain);
    if (this.isPlaying) {
      // On a whole sample, where the old buffer stops and the new one starts.
      // One that had run out since the time was last read plays again from
      // where the line has got to.
      const ctx = this.context();
      const swap = Math.ceil((ctx.currentTime + SWAP_AHEAD_S) * ctx.sampleRate) / ctx.sampleRate;
      if (!Number.isNaN(this.endedAt)) this.awake?.playing(true);
      this.endedAt = Number.NaN;
      this.playBuffer(clamp(this.line.position(swap), 0, this.length), swap, swap);
    }
    if (this.speed !== 1) this.prepareElement();
    return true;
  }

  // Which source is heard now, or would be on play: the buffer at 1x, the
  // element at any other speed. While the WAV is built, or during a hand-over
  // to the element, the buffer.
  get path(): SongPath {
    if (this.isPlaying) return this.livePath;
    return this.speed === 1 || !this.el ? 'buffer' : 'element';
  }

  // Whether the element is made (its WAV built), for the dev pages and tests.
  get elementReady(): boolean {
    return this.el !== null;
  }

  // Starts building the element's WAV, once per load: one slice now and one
  // per task after, so a short song is ready at once. When it is ready the
  // element is made and, if the buffer is playing at a speed other than 1x,
  // takes over. Not before the whole song is here (grow calls this then).
  private prepareElement(): void {
    const buffer = this.buffer;
    if (this.el || this.builder || !buffer || this.partial || !this.gain || this.disposed) return;
    const builder = new WavBuilder(buffer, this.sliceFrames);
    this.builder = builder;
    const work = (): void => {
      this.buildTimer = undefined;
      if (this.builder !== builder) return;
      if (!builder.step()) {
        this.buildTimer = setTimeout(work, 0);
        return;
      }
      this.builder = null;
      this.makeElement(builder.blob());
    };
    work();
  }

  // Makes the element for the WAV. Nothing waits for it to load:
  // decodeAudioData has read the song. (iOS loads no media data before a
  // play.)
  private makeElement(wav: Blob): void {
    const gain = this.gain;
    if (this.el || !gain || this.disposed) return;
    const ctx = this.context();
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
    this.elGain = ctx.createGain();
    this.source.connect(this.elGain);
    this.elGain.connect(gain);
    if (this.isPlaying && this.livePath === 'buffer' && !this.handing && this.speed !== 1) this.toElement();
  }

  // The element's gain from now: cancels what was scheduled.
  private setElementGain(value: number): void {
    const g = this.elGain;
    if (!g) return;
    g.gain.cancelScheduledValues(0);
    g.gain.setValueAtTime(value, this.context().currentTime);
  }

  // Plays sequence frame `frame` (of stepMs) of the song once, forwards at 1x,
  // through the song's gain, cutting short the frame played before. Silent
  // past the song's end and with no song loaded. A frame step's sound
  // (frame-step.ts); the clock itself does not move.
  playFrame(frame: number, stepMs: number): Promise<void> {
    if (!this.frameSound || this.disposed) return Promise.resolve();
    this.awake?.touch();
    return this.frameSound.play(frame, stepMs);
  }

  // Must run from a user gesture the first time (autoplay policy). A play the
  // browser refuses pauses the clock again.
  play(): void {
    if (this.isPlaying || !this.buffer || this.disposed) return;
    this.awake?.touch();
    const ctx = this.context();
    if (ctx.state !== 'running') void ctx.resume();
    // A resumed context maps to performance time differently: read it again.
    this.tsTakenAt = -Infinity;
    if (this.offset >= this.length) this.offset = 0;
    this.frameSound?.stop();
    this.isPlaying = true;
    this.awake?.playing(true);
    this.endedAt = Number.NaN;
    if (this.speed !== 1) this.prepareElement();
    const el = this.el;
    // At 1x, or at another speed while the WAV is still being built (the
    // element takes over when it is ready).
    if (this.speed === 1 || !el) {
      this.livePath = 'buffer';
      this.startBuffer(this.offset);
      return;
    }
    this.livePath = 'element';
    this.startElement(el, this.offset);
  }

  // The element, heard, from pos: the time holds there until it moves.
  private startElement(el: HTMLMediaElement, pos: number): void {
    this.quietAt = Number.NaN;
    this.setElementGain(1);
    this.startAt(pos);
    if (el.paused) this.playElement(el);
  }

  private playElement(el: HTMLMediaElement): void {
    const gen = ++this.generation;
    el.play().catch(() => {
      if (gen === this.generation && this.isPlaying && (this.livePath === 'element' || this.handing)) this.pause();
    });
  }

  // Stops playback and leaves the shared context. The clock is unusable after.
  dispose(): void {
    this.isPlaying = false;
    this.waiting = false;
    this.disposed = true;
    this.release();
    this.awake?.release();
    this.awake = null;
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.offset = this.time;
    if (!this.isPlaying) return; // the time read found the end
    this.stopSources();
  }

  seek(seconds: number): void {
    const t = clamp(Number.isFinite(seconds) ? seconds : 0, 0, this.length);
    if (!this.isPlaying) {
      this.offset = t;
      this.lastReported = t;
      return;
    }
    this.endedAt = Number.NaN;
    // Back from a song that had played out (songOver): it sounds again.
    this.awake?.playing(true);
    this.settleHandover(this.context().currentTime);
    const el = this.el;
    if (this.speed === 1 || !el) {
      this.quietElement();
      this.livePath = 'buffer';
      this.startBuffer(t);
      return;
    }
    // On the element, or handing over to it: the element from t, heard.
    this.handing = false;
    this.swapAt = Number.NaN;
    this.stopBuffer();
    this.livePath = 'element';
    // Seeking back from the heard end: the element has stopped by then.
    this.startElement(el, t);
  }

  setRate(rate: number): void {
    const r = cleanRate(rate);
    if (r === this.speed) return;
    this.speed = r;
    // The WAV is started on the speed choice (a click), not on the play after
    // it. While playing on the buffer the element takes over once it is made.
    if (!this.isPlaying) {
      if (r !== 1) this.prepareElement();
      return;
    }
    const head = this.context().currentTime;
    this.settleHandover(head);
    if (this.handing) {
      // Another speed before the element was heard: start it again at this
      // one, or at 1x leave the buffer playing.
      this.dropHandover();
      if (r !== 1) this.toElement();
    } else if (this.livePath === 'buffer') {
      if (r !== 1 && this.el) this.toElement();
    } else if (r === 1) this.toBuffer();
    else {
      // From one speed to another on the element: a hold keeps holding and
      // starts at the new speed; else the line bends at the render head.
      if (this.el) this.el.playbackRate = r;
      if (!this.waiting) this.line.changeRate(head, r);
    }
    if (r !== 1) this.prepareElement();
  }

  // Starts a hand-over from the buffer to the element: the buffer plays on
  // and the line with it, and the element starts muted near where the buffer
  // is rendering (HANDOVER_LEAD_S). checkHandover schedules the swap.
  // Nothing is handed over once the buffer has played its last sample or is
  // within HANDOVER_END_S of the end.
  private toElement(): void {
    const el = this.el;
    if (!el || !Number.isNaN(this.endedAt)) return;
    const head = this.context().currentTime;
    const pos = this.line.position(head);
    if (pos >= this.length - HANDOVER_END_S) return;
    this.quietAt = Number.NaN;
    this.handing = true;
    this.swapAt = Number.NaN;
    this.setElementGain(0);
    this.holdElementAt(el, clamp(pos + HANDOVER_LEAD_S * (1 - this.speed), 0, this.length));
    this.playElement(el);
  }

  // Once the muted element moves: schedules the swap where its position
  // meets the buffer's (the buffer at 1x, the element at the speed), at least
  // SWAP_AHEAD_S past the render head. There the buffer stops, the element's
  // gain opens and the line turns to the speed.
  private checkHandover(el: HTMLMediaElement, head: number): void {
    if (!Number.isNaN(this.endedAt)) {
      // The buffer ran out first: it plays the song out.
      this.dropHandover();
      return;
    }
    if (!Number.isNaN(this.swapAt) || el.paused || el.seeking) return;
    const moved = el.currentTime - this.waitFrom;
    if (!(moved > START_MOVE_S)) return;
    const r = this.speed;
    const started = head - moved / r; // the context time it left waitFrom
    // Element: waitFrom + (t - started) r. Buffer: line(head) + (t - head).
    const meet = (this.line.position(head) - head - this.waitFrom + started * r) / (r - 1);
    const swap = Math.max(Number.isFinite(meet) ? meet : head, head + SWAP_AHEAD_S);
    const src = this.bufferSource;
    if (src) {
      src.onended = null;
      src.stop(swap);
    }
    this.elGain?.gain.setValueAtTime(1, swap);
    this.line.changeRate(swap, r);
    this.swapAt = swap;
    this.waiting = false;
  }

  // A scheduled swap the render head has reached: the element is the song's
  // player from here.
  private settleHandover(head: number): void {
    if (!this.handing || Number.isNaN(this.swapAt) || head < this.swapAt) return;
    this.handing = false;
    this.swapAt = Number.NaN;
    this.livePath = 'element';
    this.stopBuffer();
  }

  // Ends a hand-over to the element with the buffer still heard: the element
  // is silenced, and a swap already scheduled is undone (the buffer, told to
  // stop there, is started again where it is, and the line stays at 1x).
  private dropHandover(): void {
    if (!this.handing) return;
    const swap = this.swapAt;
    this.quietElement();
    if (Number.isNaN(swap)) return;
    const head = this.context().currentTime;
    this.line.changeRate(swap, 1);
    this.playBuffer(clamp(this.line.position(head), 0, this.length), head);
  }

  // Silences and pauses the element and forgets any hand-over to it.
  private quietElement(): void {
    this.generation++; // a refusal of the element's play is old news
    this.handing = false;
    this.swapAt = Number.NaN;
    this.quietAt = Number.NaN;
    this.waiting = false;
    this.setElementGain(0);
    this.el?.pause();
  }

  // Hands over from the element to a buffer source SWAP_AHEAD_S past the
  // render head: the buffer starts there from the position the line gives
  // there and the element's gain closes there; the element is paused once
  // that has passed (time).
  private toBuffer(): void {
    if (!Number.isNaN(this.endedAt)) return; // the element has played the song out
    const head = this.context().currentTime;
    const swap = head + SWAP_AHEAD_S;
    const pos = clamp(this.line.position(swap), 0, this.length);
    this.generation++; // a refusal of the element's play is old news
    this.livePath = 'buffer';
    this.waiting = false;
    this.line.changeRate(swap, 1);
    const g = this.elGain;
    if (g) {
      g.gain.cancelScheduledValues(0);
      g.gain.setValueAtTime(1, head);
      g.gain.setValueAtTime(0, swap);
    }
    this.quietAt = swap;
    this.playBuffer(pos, swap);
  }

  // A play or seek at 1x: a new buffer source from pos, now, and the line from it.
  private startBuffer(pos: number): void {
    const at = this.context().currentTime;
    this.waiting = false;
    this.line.start(pos, at, 1);
    this.lastReported = pos;
    this.playBuffer(pos, at);
  }

  // Replaces the buffer source with one playing from song position pos at
  // context time at. The one before stops now, or at context time until.
  private playBuffer(pos: number, at: number, until?: number): void {
    const buffer = this.buffer;
    const gain = this.gain;
    if (until === undefined) this.stopBuffer();
    else this.leaveBuffer(until);
    if (!buffer || !gain) return;
    const src = this.context().createBufferSource();
    src.buffer = buffer;
    src.connect(gain);
    src.onended = (): void => {
      if (src !== this.bufferSource || !this.isPlaying) return;
      this.endedAt = this.audibleTime(this.context());
      this.songOver();
    };
    // A part of the song ends where it is known to be right (PARTIAL_CUT_S).
    if (this.partial) src.start(at, pos, Math.max(0, this.length - pos));
    else src.start(at, pos);
    this.bufferSource = src;
    this.bufferAt = at;
  }

  // The source sounds on until context time at, where another takes over. One
  // that has yet to start never will: the one it was to take over from sounds
  // on instead.
  private leaveBuffer(at: number): void {
    const src = this.bufferSource;
    this.bufferSource = null;
    if (this.leaving && this.bufferAt > this.context().currentTime) {
      this.silence(src);
      this.leaving.stop(at);
      return;
    }
    this.silence(this.leaving);
    this.leaving = src;
    if (!src) return;
    src.onended = (): void => {
      src.disconnect();
      if (this.leaving === src) this.leaving = null;
    };
    src.stop(at);
  }

  private stopBuffer(): void {
    this.silence(this.leaving);
    this.silence(this.bufferSource);
    this.leaving = null;
    this.bufferSource = null;
  }

  private silence(src: AudioBufferSourceNode | null): void {
    if (!src) return;
    src.onended = null;
    try {
      src.stop();
    } catch {
      // already stopped
    }
    src.disconnect();
  }

  // The run is over (pause, or the end): both sources stop.
  private stopSources(): void {
    // The idle limit runs from the end of a run, so a song played through
    // hands-off leaves the output awake after it.
    if (this.isPlaying) this.awake?.touch();
    this.isPlaying = false;
    this.awake?.playing(false);
    this.endedAt = Number.NaN;
    this.quietElement();
    this.stopBuffer();
  }

  get rate(): number {
    return this.speed;
  }

  // Song seconds audible at this instant.
  get time(): number {
    if (!this.isPlaying) return this.offset;
    const ctx = this.context();
    const audible = this.audibleTime(ctx);
    const head = ctx.currentTime;
    this.settleHandover(head);
    const el = this.el;
    if (el && this.handing) this.checkHandover(el, head);
    else if (el && this.livePath === 'buffer' && head >= this.quietAt) {
      // The element's gain closed at a hand-over to 1x that is now rendered.
      this.quietAt = Number.NaN;
      el.pause();
    } else if (this.livePath === 'element' && el) {
      if (this.waiting) this.checkStarted(el, head, audible);
      if (!this.waiting && !el.paused && !el.seeking && !el.ended) {
        // The element is at currentTime where the context renders (head); what
        // is heard now left there the output lag ago, at this speed.
        const lag = Math.max(0, head - audible);
        this.line.correct(audible, el.currentTime - lag * this.speed);
      }
    }
    let t = clamp(this.line.position(audible), 0, this.length);
    if (t < this.lastReported) t = this.lastReported;
    // The run ends at the song's length whether or not the source has said so
    // yet (the element may run a hair past the decoded length, or an event may
    // be late): a clock that stopped reporting must not keep a source playing.
    if (t >= this.length || (!Number.isNaN(this.endedAt) && audible - this.endedAt > END_RUN_S)) {
      t = this.length;
      this.offset = t;
      this.stopSources();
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

  // After a play the time holds while the sound started travels to the ear
  // (the output lag), or until the song element moves; after a speed change
  // it runs on at the old speed for that lag.
  motion(): Motion {
    if (!this.isPlaying) return { rate: 0, stillMs: 0 };
    return this.line.motionAt(this.audibleTime(this.context()));
  }

  // A play or seek on the element: puts it at pos and holds the time there
  // until it moves.
  private startAt(pos: number): void {
    const el = this.el;
    if (!el) return;
    this.line.start(pos, this.context().currentTime, 0);
    this.holdElementAt(el, pos);
    this.lastReported = pos;
  }

  // Puts the element at pos; the line's newest segment holds there (rate 0)
  // until checkStarted sees it move.
  private holdElementAt(el: HTMLMediaElement, pos: number): void {
    if (Math.abs(el.currentTime - pos) > 0.001) el.currentTime = pos;
    el.playbackRate = this.speed;
    this.waitFrom = el.currentTime;
    this.waiting = true;
  }

  // Once the element plays from where it was put, the line runs on at the
  // speed from the context time it started: currentTime has moved `moved` song
  // seconds by the render time `head`.
  private checkStarted(el: HTMLMediaElement, head: number, audible: number): void {
    if (el.paused || el.seeking) return;
    const moved = el.currentTime - this.waitFrom;
    if (moved > START_MOVE_S) {
      this.line.changeRate(head - moved / this.speed, this.speed);
      this.waiting = false;
    } else if (audible - this.line.at > START_WAIT_S) {
      this.line.changeRate(head, this.speed);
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

  // Lets go of the decoded song, the buffer source, the element, its Blob URL
  // and their nodes.
  private release(): void {
    this.generation++;
    this.handing = false;
    this.swapAt = Number.NaN;
    this.quietAt = Number.NaN;
    this.stopBuffer();
    this.buffer = null;
    this.partial = false;
    this.builder = null;
    if (this.buildTimer !== undefined) clearTimeout(this.buildTimer);
    this.buildTimer = undefined;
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
    if (this.elGain) this.elGain.disconnect();
    if (this.gain) this.gain.disconnect();
    this.source = null;
    this.elGain = null;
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

  motion(): Motion {
    if (!this.isPlaying) return { rate: 0, stillMs: 0 };
    if (this.inTail) return { rate: this.speed, stillMs: 0 };
    return this.song.motion ? this.song.motion() : { rate: this.speed, stillMs: 0 };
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

  // The song has more to play than it had (AudioClock.grow). A position past
  // its old end, which the timer kept, goes back to the song once it reaches
  // that far, playing or paused.
  songGrew(): void {
    if (!this.inTail) return;
    const t = this.time; // may end the run
    if (t < this.song.duration) this.moveTo(t);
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
