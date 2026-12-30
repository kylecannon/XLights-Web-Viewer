// The playback clocks at a speed (src/web/audio.ts): TimerClock, the SongLine
// that smooths the song's position, and AudioClock against a stand-in
// AudioContext, buffer sources and media element: the buffer source at 1x,
// the element at other speeds, the hand-over between them, and the song held
// once at 1x. TailClock's speed is in player.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import {
  AudioClock,
  DRIFT_S,
  HANDOVER_END_S,
  HANDOVER_LEAD_S,
  KEEP_AWAKE_IDLE_MS,
  KEEP_AWAKE_LEVEL,
  PARTIAL_CUT_S,
  SEGMENT_KEEP_S,
  SWAP_AHEAD_S,
  SongLine,
  TailClock,
  TimerClock,
  browserPresence,
  holdOutputAwake,
  sharedAudioContext,
  songBus,
} from '../src/web/audio.ts';
import type { Presence } from '../src/web/audio.ts';
import type { PcmSource } from '../src/web/wav.ts';

const close = (a: number, b: number, eps = 1e-9): void => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// ------------------------------------------------------------------ TimerClock

function timer(duration: number): { clock: TimerClock; advance: (sec: number) => void } {
  let ms = 1000;
  const clock = new TimerClock(duration, () => ms);
  return { clock, advance: (sec) => (ms += sec * 1000) };
}

test('TimerClock: time advances at the speed set', () => {
  const { clock, advance } = timer(100);
  clock.setRate(2);
  assert.equal(clock.rate, 2);
  clock.play();
  advance(1.5);
  close(clock.time, 3);
  const slow = timer(100);
  slow.clock.setRate(0.25);
  slow.clock.play();
  slow.advance(2);
  close(slow.clock.time, 0.5);
});

test('TimerClock: a speed change while playing keeps the time continuous', () => {
  const { clock, advance } = timer(100);
  clock.play();
  advance(2);
  clock.setRate(4);
  close(clock.time, 2);
  advance(1);
  close(clock.time, 6);
  clock.setRate(0.5);
  close(clock.time, 6);
  advance(2);
  close(clock.time, 7);
});

test('TimerClock: pause, seek and play again at a speed', () => {
  const { clock, advance } = timer(100);
  clock.setRate(3);
  clock.play();
  advance(1);
  clock.pause();
  close(clock.time, 3);
  advance(5);
  close(clock.time, 3);
  clock.setRate(1.5); // paused: nothing moves
  close(clock.time, 3);
  clock.seek(40);
  clock.play();
  advance(2);
  close(clock.time, 43);
  clock.seek(10); // while playing
  advance(1);
  close(clock.time, 11.5);
});

test('TimerClock: stops at the end at any speed, and play at the end starts again', () => {
  const { clock, advance } = timer(10);
  clock.setRate(4);
  clock.seek(8);
  clock.play();
  advance(1);
  close(clock.time, 10);
  assert.equal(clock.playing, false);
  clock.play();
  advance(0.5);
  close(clock.time, 2);
});

test('TimerClock: a speed that is not a positive number plays at 1', () => {
  const { clock, advance } = timer(100);
  clock.setRate(0);
  assert.equal(clock.rate, 1);
  clock.setRate(Number.NaN);
  assert.equal(clock.rate, 1);
  clock.play();
  advance(1);
  close(clock.time, 1);
});

// ------------------------------------------------------------------ SongLine

test('SongLine: held at the start until its anchor, then advancing at the speed', () => {
  const line = new SongLine();
  line.start(20, 5, 2);
  close(line.position(4.9), 20);
  close(line.position(5), 20);
  close(line.position(6), 22);
});

test('SongLine: how it moves, for the lights: held before its start (and for how long), then the rate of the segment', () => {
  const line = new SongLine();
  line.start(20, 5, 1);
  assert.deepEqual(line.motionAt(4.835), { rate: 0, stillMs: (5 - 4.835) * 1000 });
  assert.deepEqual(line.motionAt(5.2), { rate: 1, stillMs: 0 });
  line.changeRate(6, 2);
  assert.deepEqual(line.motionAt(5.5), { rate: 1, stillMs: 0 });
  assert.deepEqual(line.motionAt(6.5), { rate: 2, stillMs: 0 });
  // Held for the song element (rate 0): not known how long, until it moves.
  line.start(30, 10, 0);
  assert.deepEqual(line.motionAt(10.2), { rate: 0, stillMs: -1 });
  line.changeRate(10.5, 2);
  close(line.motionAt(10.25).stillMs, 250, 1e-6);
  assert.deepEqual(line.motionAt(10.6), { rate: 2, stillMs: 0 });
});

test('SongLine: a speed change carries on from the position at the change', () => {
  const line = new SongLine();
  line.start(0, 0, 1);
  line.changeRate(10, 4);
  close(line.position(10), 10);
  close(line.position(11), 14);
  // Before the change, the old speed still holds (sound rendered before it).
  close(line.position(9.5), 9.5);
  // And before the start, the hold.
  close(line.position(-1), 0);
});

test('SongLine: several speed changes each keep their segment until a later one is old', () => {
  const line = new SongLine();
  line.start(0, 0, 1);
  line.changeRate(10, 4); // 10 at 10
  line.changeRate(10.1, 0.25); // 10.4 at 10.1
  line.changeRate(10.2, 2); // 10.425 at 10.2
  close(line.position(10.05), 10.2);
  close(line.position(10.15), 10.4125);
  close(line.position(10.3), 10.625);
  close(line.position(9), 9);
  // Long after, the old segments are dropped; the newest still holds.
  line.changeRate(10.2 + SEGMENT_KEEP_S + 1, 1);
  close(line.position(10.2 + SEGMENT_KEEP_S + 2), 10.425 + 2 * (SEGMENT_KEEP_S + 1) + 1);
});

test('SongLine: a gap within DRIFT_S is left alone', () => {
  const line = new SongLine();
  line.start(0, 0, 1);
  for (let t = 0.02; t < 5; t += 1 / 60) line.correct(t, t + DRIFT_S * 0.8);
  close(line.position(5), 5);
});

test('SongLine: a steady gap closes smoothly to within DRIFT_S', () => {
  const line = new SongLine();
  line.start(0, 0, 2);
  const off = 0.06; // the element is 60 ms of song ahead
  let last = line.position(0);
  let biggest = 0;
  for (let t = 1 / 60; t < 4; t += 1 / 60) {
    line.correct(t, 2 * t + off);
    const p = line.position(t);
    biggest = Math.max(biggest, p - last);
    last = p;
  }
  assert.ok(Math.abs(line.position(4) - (8 + off)) <= DRIFT_S, `${line.position(4)}`);
  // No jump: no frame moves much more than the speed's own step (1/30 s).
  assert.ok(biggest < (2 / 60) * 1.5, `${biggest}`);
});

test('SongLine: a reading that jitters by 10 ms moves the line by under DRIFT_S', () => {
  const line = new SongLine();
  line.start(0, 0, 1);
  let worst = 0;
  for (let i = 1; i < 600; i++) {
    const t = i / 60;
    const ref = Math.floor(t / 0.01) * 0.01 + (i % 2 ? 0.004 : -0.004); // 10 ms steps, and noise
    line.correct(t, ref);
    worst = Math.max(worst, Math.abs(line.position(t) - t));
  }
  assert.ok(worst <= DRIFT_S + 0.002, `${worst}`);
});

test('SongLine: a large gap closes at once', () => {
  const line = new SongLine();
  line.start(0, 0, 1);
  for (let t = 1 / 60; t < 1.5; t += 1 / 60) line.correct(t, t + 1);
  close(line.position(1.5), 2.5, 0.01);
});

test('SongLine: readings before the anchor are ignored', () => {
  const line = new SongLine();
  line.start(3, 10, 1);
  line.correct(9, 100);
  line.correct(9.5, 100);
  close(line.position(11), 4);
});

// ------------------------------------------------------------------ AudioClock

// A media element that starts `startDelay` seconds after play or a seek, then
// moves at playbackRate; currentTime is where the context renders (the stand-in
// context's currentTime).
class FakeMedia {
  src = '';
  preload = '';
  preservesPitch = false;
  playbackRate = 1;
  paused = true;
  seeking = false;
  ended = false;
  refuse = false;
  startDelay = 0.04;
  quantum = 0; // currentTime moves in steps this long when set
  length = 30;
  seeks: number[] = [];
  removed = false;
  private pos = 0;
  private wait = 0;
  private readonly handlers = new Map<string, Set<() => void>>();

  get currentTime(): number {
    return this.quantum > 0 ? Math.floor(this.pos / this.quantum) * this.quantum : this.pos;
  }

  // Put at its end it has still ended (and a play then starts from 0).
  set currentTime(v: number) {
    this.pos = v;
    this.ended = v >= this.length;
    this.seeks.push(v);
    this.wait = this.startDelay;
  }

  // Playing and past its start-up: its samples reach the context.
  get moving(): boolean {
    return !this.paused && !this.ended && this.wait <= 0;
  }

  // play() and pause() fire their events a microtask later, as a browser fires
  // them a task later; a test plays the part of a media key by calling them.
  play(): Promise<void> {
    if (this.refuse) return Promise.reject(new Error('NotAllowedError'));
    if (this.ended) {
      this.pos = 0;
      this.ended = false;
    }
    const was = this.paused;
    this.paused = false;
    this.wait = this.startDelay;
    if (was) queueMicrotask(() => this.fire('play'));
    return Promise.resolve();
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    queueMicrotask(() => this.fire('pause'));
  }

  private fire(type: string): void {
    for (const fn of [...(this.handlers.get(type) ?? [])]) fn();
  }

  load(): void {}

  removeAttribute(name: string): void {
    if (name === 'src') {
      this.src = '';
      this.removed = true;
    }
  }

  addEventListener(type: string, fn: () => void): void {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)?.add(fn);
  }

  removeEventListener(type: string, fn: () => void): void {
    this.handlers.get(type)?.delete(fn);
  }

  // Plays on for sec seconds of the context.
  run(sec: number): void {
    if (this.paused || this.ended) return;
    let s = sec;
    if (this.wait > 0) {
      const w = Math.min(this.wait, s);
      this.wait -= w;
      s -= w;
    }
    this.pos += s * this.playbackRate;
    if (this.pos >= this.length) {
      // A browser fires pause just before ended at the end of the media.
      this.pos = this.length;
      this.ended = true;
      this.paused = true;
      this.fire('pause');
      this.fire('ended');
    }
  }

  // Jumps on by sec without telling anyone, as a stall or skip would.
  jump(sec: number): void {
    this.pos += sec;
  }
}

interface FakeNode {
  connected: number;
  outputs: unknown[];
  connect(to?: unknown): void;
  disconnect(): void;
}

const node = (): FakeNode => ({
  connected: 0,
  outputs: [],
  connect(to?: unknown): void {
    this.connected++;
    this.outputs.push(to);
  },
  disconnect(): void {
    this.connected = 0;
    this.outputs = [];
  },
});

// A ConstantSourceNode: how often it was started and stopped.
type FakeConstant = FakeNode & { offset: FakeParam; started: number; stopped: number; start(): void; stop(): void };

// An AudioParam's value: setValueAtTime steps, the newest at or before t wins.
class FakeParam {
  value: number;
  private events: { value: number; time: number }[] = [];
  constructor(value: number) {
    this.value = value;
  }
  setValueAtTime(value: number, time: number): void {
    this.events = this.events.filter((e) => e.time !== time);
    this.events.push({ value, time });
    this.events.sort((a, b) => a.time - b.time);
  }
  cancelScheduledValues(time: number): void {
    // The value reached stays, as in a browser.
    const before = this.events.filter((e) => e.time < time);
    if (before.length) this.value = before[before.length - 1].value;
    this.events = before;
  }
  valueAt(t: number): number {
    let v = this.value;
    for (const e of this.events) if (e.time <= t) v = e.value;
    return v;
  }
}

// An AudioBufferSourceNode: where and from what offset it was started, and
// when it stops (stop() with no time: the render head then).
class FakeBufferSource {
  buffer: unknown = null;
  connected = 0;
  startedAt = Number.NaN;
  from = Number.NaN;
  for = Infinity; // start's duration, given for a part of a song only
  stopAt = Infinity;
  onended: (() => void) | null = null;
  private readonly ctx: FakeContext;
  constructor(ctx: FakeContext) {
    this.ctx = ctx;
  }
  connect(): void {
    this.connected++;
  }
  disconnect(): void {
    this.connected = 0;
  }
  start(at: number, offset: number, duration = Infinity): void {
    this.startedAt = at;
    this.from = offset;
    this.for = duration;
  }
  // A later stop replaces one not reached yet; once stopped it stays stopped.
  stop(at?: number): void {
    if (this.stopped) return;
    this.stopAt = Math.max(at ?? this.ctx.currentTime, this.ctx.currentTime);
  }
  // Stopped by the render head now.
  get stopped(): boolean {
    return this.stopAt <= this.ctx.currentTime;
  }
  // Renders at context time t.
  soundsAt(t: number): boolean {
    return t >= this.startedAt && t < this.stopAt && t < this.startedAt + this.for && this.connected > 0;
  }
  // The song position heard at context time t (what is heard at audible time
  // t was rendered at t).
  heardAt(t: number): number {
    return t < this.startedAt ? this.from : this.from + (t - this.startedAt);
  }
}

type Decoded = PcmSource & { duration: number };

// The stand-in context renders `lag` seconds ahead of what is heard, and the
// performance clock is perfMs.
class FakeContext {
  state = 'running';
  sampleRate = 44100;
  currentTime = 50;
  perfMs = 100000;
  seconds = 30; // what the next file decodes to
  lag = 0.03;
  outputLatency = 0.03;
  baseLatency = 0;
  destination = node();
  sources: ReturnType<typeof node>[] = [];
  bufferSources: FakeBufferSource[] = [];
  decoded: Decoded[] = [];
  resume(): Promise<void> {
    return Promise.resolve();
  }
  getOutputTimestamp(): { contextTime: number; performanceTime: number } {
    return { contextTime: this.currentTime - this.lag, performanceTime: this.perfMs };
  }
  createGain(): FakeNode & { gain: FakeParam } {
    return { ...node(), gain: new FakeParam(1) };
  }
  createMediaElementSource(): FakeNode {
    const n = node();
    this.sources.push(n);
    return n;
  }
  createBufferSource(): FakeBufferSource {
    const s = new FakeBufferSource(this);
    this.bufferSources.push(s);
    return s;
  }
  constants: FakeConstant[] = [];
  createConstantSource(): FakeConstant {
    const c = { ...node(), offset: new FakeParam(1), started: 0, stopped: 0, start(): void {}, stop(): void {} };
    c.start = (): void => void c.started++;
    c.stop = (): void => void c.stopped++;
    this.constants.push(c);
    return c;
  }
  // The keep-alive nodes sounding now.
  awake(): FakeConstant[] {
    return this.constants.filter((c) => c.started > 0 && c.stopped === 0);
  }
  // The element's own gain: what its source feeds.
  elementGain(): FakeParam {
    const g = this.sources[this.sources.length - 1]?.outputs[0] as { gain: FakeParam } | undefined;
    assert.ok(g, 'the element has a gain');
    return g.gain;
  }
  // A mono ramp at 100 Hz, 30 s of it unless seconds says otherwise: enough
  // for the WAV the element is given.
  decodeAudioData(): Promise<Decoded> {
    if (this.seconds <= 0) return Promise.reject(new Error('Unable to decode audio data'));
    const length = Math.round(this.seconds * 100);
    const data = Float32Array.from({ length }, (_, i) => i / 3000);
    const d = { duration: this.seconds, numberOfChannels: 1, sampleRate: 100, length, getChannelData: (): Float32Array => data };
    this.decoded.push(d);
    return Promise.resolve(d);
  }
  // The buffer sources not stopped: at most one may sound.
  playingBuffers(): FakeBufferSource[] {
    return this.bufferSources.filter((s) => !s.stopped);
  }
}

const g = globalThis as unknown as { AudioContext?: unknown };
g.AudioContext = FakeContext;

const FRAME = 1 / 60;

// A loaded clock and its stand-ins. rate: the speed set before the load (the
// element is made at load for a speed other than 1x). made counts elements.
async function rig(
  rate = 1,
  wavSliceFrames?: number,
): Promise<{ clock: AudioClock; el: FakeMedia; ctx: FakeContext; run: (sec: number) => number[]; made: () => number }> {
  const ctx = sharedAudioContext() as unknown as FakeContext;
  ctx.bufferSources = []; // this clock's only, whatever a failed test left playing
  const el = new FakeMedia();
  let made = 0;
  const clock = new AudioClock({
    media: () => {
      made++;
      return el as unknown as HTMLAudioElement;
    },
    now: () => ctx.perfMs,
    wavSliceFrames,
  });
  clock.setRate(rate);
  await clock.load(new Blob([new Uint8Array(16)]));
  // Animation frames: the context and the element move on, and the clock is read.
  const run = (sec: number): number[] => {
    const times: number[] = [];
    for (let k = Math.round(sec / FRAME); k > 0; k--) {
      ctx.currentTime += FRAME;
      ctx.perfMs += FRAME * 1000;
      el.run(FRAME);
      times.push(clock.time);
    }
    return times;
  };
  return { clock, el, ctx, run, made: () => made };
}

// What is heard: the element's position less the output lag at its speed.
const heard = (el: FakeMedia, ctx: FakeContext): number => el.currentTime - ctx.lag * el.playbackRate;

test('AudioClock: at a speed other than 1x, load takes the decoded length and the element keeps the pitch', async () => {
  const { clock, el, ctx } = await rig(2);
  assert.equal(clock.duration, 30);
  assert.equal(el.preservesPitch, true);
  assert.ok(el.src.startsWith('blob:'), el.src);
  // The element plays the decoded samples as a WAV, not the song's own bytes.
  const blob = resolveObjectURL(el.src);
  assert.ok(blob);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), 'RIFF');
  assert.equal(bytes.length, 44 + 3000 * 2);
  assert.equal(ctx.sources[ctx.sources.length - 1].connected, 1);
  clock.dispose();
});

test('AudioClock: a load overtaken by a later one makes no element', async () => {
  const ctx = sharedAudioContext() as unknown as FakeContext;
  let made = 0;
  const clock = new AudioClock({
    media: () => {
      made++;
      return new FakeMedia() as unknown as HTMLAudioElement;
    },
    now: () => ctx.perfMs,
  });
  clock.setRate(2);
  const first = clock.load(new Blob([new Uint8Array(16)]));
  await clock.load(new Blob([new Uint8Array(16)]));
  await first;
  assert.equal(made, 1);
  clock.dispose();
});

test('AudioClock: holds until the element starts, then follows what is heard at the speed', async () => {
  for (const rate of [0.5, 0.25, 4]) {
    const { clock, el, ctx, run } = await rig();
    clock.setRate(rate);
    clock.play();
    assert.equal(clock.path, 'element');
    assert.equal(ctx.playingBuffers().length, 0);
    assert.equal(clock.playing, true);
    assert.equal(el.playbackRate, rate);
    const early = run(0.03); // the element has not started yet
    assert.ok(early.every((t) => t === 0), `${early}`);
    const times = run(2);
    close(clock.time, heard(el, ctx), 1e-6);
    // Monotonic, and each frame moves by the speed's step once running.
    for (let i = 1; i < times.length; i++) assert.ok(times[i] >= times[i - 1]);
    close(times[times.length - 1] - times[times.length - 2], FRAME * rate, 1e-6);
    clock.dispose();
  }
});

test('AudioClock: a seek while playing holds at the target, then runs on from it', async () => {
  const { clock, el, ctx, run } = await rig();
  clock.setRate(2);
  clock.play();
  run(1);
  clock.seek(12);
  assert.equal(clock.time, 12);
  assert.equal(el.seeks[el.seeks.length - 1], 12);
  const times = run(1);
  assert.ok(times.every((t) => t >= 12));
  close(clock.time, heard(el, ctx), 1e-6);
  clock.dispose();
});

test('AudioClock: pause keeps the time heard; play goes on from there at the new speed', async () => {
  const { clock, el, ctx, run } = await rig(2);
  clock.play();
  run(2);
  clock.pause();
  const at = clock.time;
  close(at, heard(el, ctx), 1e-6);
  run(1);
  assert.equal(clock.time, at);
  assert.equal(el.paused, true);
  clock.setRate(0.5);
  clock.play();
  // The element was ahead by the output lag: it is put back where the sound stopped.
  close(el.seeks[el.seeks.length - 1], at);
  run(1);
  close(clock.time, heard(el, ctx), 1e-6);
  assert.ok(clock.time > at);
  clock.dispose();
});

test('AudioClock: a speed change mid-play on the element keeps the time continuous', async () => {
  const { clock, el, ctx, run } = await rig(2);
  clock.play();
  const before = run(1);
  const seeks = el.seeks.length;
  clock.setRate(4);
  assert.equal(el.playbackRate, 4);
  assert.equal(el.seeks.length, seeks, 'the element plays on; no seek');
  const after = run(1);
  const all = [...before, ...after];
  for (let i = 1; i < all.length; i++) {
    const step = all[i] - all[i - 1];
    assert.ok(step >= 0 && step <= FRAME * 4 + 1e-9, `step ${step} at ${i}`);
  }
  // Within the output lag the old speed still plays out; then 4x.
  close(after[after.length - 1] - after[after.length - 2], FRAME * 4, 1e-6);
  assert.ok(Math.abs(clock.time - heard(el, ctx)) <= DRIFT_S, `${clock.time} vs ${heard(el, ctx)}`);
  clock.dispose();
});

test('AudioClock: drift toward a coarse currentTime is corrected without jumps', async () => {
  const { clock, el, ctx, run } = await rig();
  el.quantum = 0.01;
  clock.setRate(2);
  clock.play();
  run(1);
  el.jump(0.08); // the element skips 80 ms of song
  const times = run(3);
  for (let i = 1; i < times.length; i++) {
    const step = times[i] - times[i - 1];
    assert.ok(step >= 0 && step < FRAME * 2 * 1.6, `step ${step}`);
  }
  const truth = el.currentTime + 0.005 - ctx.lag * 2; // mid-step of the coarse reading
  assert.ok(Math.abs(clock.time - truth) <= DRIFT_S + 0.006, `${clock.time} vs ${truth}`);
  clock.dispose();
});

test('AudioClock: the end of the song stops the clock at its length', async () => {
  const { clock, el, run } = await rig();
  clock.setRate(3);
  clock.seek(28);
  clock.play();
  // The element ends where the context renders; the clock runs on to the end
  // that is heard, the output lag later, without a jump.
  let frames: number[] = [];
  while (!el.ended) frames = run(FRAME);
  assert.equal(clock.playing, true);
  assert.ok(frames[0] < 30, `${frames[0]}`);
  const tail = run(0.5);
  const all = [...frames, ...tail];
  for (let i = 1; i < all.length; i++) assert.ok(all[i] - all[i - 1] <= FRAME * 3 + 1e-9);
  assert.equal(clock.playing, false);
  assert.equal(clock.time, 30);
  // Play at the end starts again from 0.
  clock.play();
  assert.equal(el.seeks[el.seeks.length - 1], 0);
  clock.dispose();
});

test('AudioClock: an element longer than the decoded song is stopped at the song length, under TailClock', async () => {
  const { clock, el, run } = await rig(2);
  el.length = 30.2; // runs past the decoded 30 s
  const tail = new TailClock(clock, 33, () => (sharedAudioContext() as unknown as FakeContext).perfMs);
  tail.seek(29);
  tail.play();
  for (let i = 0; i < 120; i++) {
    run(FRAME);
    void tail.time;
  }
  assert.ok(tail.time > 30, `${tail.time}`);
  assert.equal(clock.playing, false);
  assert.equal(el.paused, true);
  tail.pause();
  tail.seek(5);
  run(0.5);
  assert.equal(el.paused, true);
  assert.equal(clock.playing, false);
  assert.equal(tail.time, 5);
  clock.dispose();
});

test('AudioClock: a play the browser refuses pauses the clock again', async () => {
  const { clock, el } = await rig(2);
  el.refuse = true;
  clock.play();
  assert.equal(clock.playing, true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(clock.playing, false);
  assert.equal(clock.time, 0);
  clock.dispose();
});

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

test('AudioClock: under TailClock a refused play pauses where it was, never the tail', async () => {
  for (const total of [40, 20]) {
    const { clock, el, run } = await rig(2);
    const tail = new TailClock(clock, total, () => (sharedAudioContext() as unknown as FakeContext).perfMs);
    tail.seek(5);
    el.refuse = true;
    tail.play();
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) {
      seen.push(tail.time);
      await tick();
      run(0.25);
    }
    seen.push(tail.time);
    assert.ok(
      seen.every((t) => t === 5),
      `${seen}`,
    );
    assert.equal(tail.playing, false);
    clock.dispose();
  }
});

test('AudioClock: a pause from outside (a media key) pauses the clock where the sound stopped', async () => {
  const { clock, el, ctx, run } = await rig();
  clock.setRate(2);
  clock.play();
  run(2);
  el.pause(); // not through the clock
  const stopped = el.currentTime;
  await tick();
  assert.equal(clock.playing, false);
  const at = clock.time;
  assert.ok(at <= stopped && at >= stopped - ctx.lag * 2 - FRAME * 2, `${at} vs ${stopped}`);
  run(3);
  assert.equal(clock.time, at);
  // Play through the clock goes on from there.
  clock.play();
  run(1);
  assert.equal(clock.playing, true);
  assert.ok(clock.time > at);
  clock.dispose();
});

test('AudioClock: a pause from outside during the hold after play pauses at the start', async () => {
  const { clock, el, run } = await rig(2);
  clock.seek(7);
  clock.play();
  el.pause();
  await tick();
  run(2);
  assert.equal(clock.playing, false);
  assert.equal(clock.time, 7);
  clock.dispose();
});

test('AudioClock: a pause from outside under TailClock pauses it, not the tail', async () => {
  const { clock, el, run } = await rig(2);
  const tail = new TailClock(clock, 40, () => (sharedAudioContext() as unknown as FakeContext).perfMs);
  tail.play();
  run(1);
  el.pause();
  await tick();
  const at = tail.time;
  assert.ok(at > 1.5 && at < 2.1, `${at}`);
  assert.equal(tail.playing, false);
  run(2);
  assert.equal(tail.time, at);
  clock.dispose();
});

test('AudioClock: a play from outside is undone, and the clock stays paused', async () => {
  const { clock, el, run } = await rig(2);
  clock.play();
  run(1);
  clock.pause();
  const at = clock.time;
  void el.play(); // not through the clock
  await tick();
  assert.equal(el.paused, true);
  assert.equal(clock.playing, false);
  run(1);
  assert.equal(clock.time, at);
  clock.dispose();
});

test('AudioClock: a play from outside while the buffer plays the song at 1x is undone; the buffer plays on', async () => {
  const { clock, el, ctx, run } = await rig(2);
  clock.setRate(1); // the element was made at 2x and stays
  clock.play();
  run(1);
  void el.play(); // not through the clock
  await tick();
  assert.equal(el.paused, true);
  assert.equal(clock.playing, true);
  assert.equal(ctx.playingBuffers().length, 1);
  const before = clock.time;
  run(0.5);
  close(clock.time - before, 0.5, 1e-6);
  clock.dispose();
});

test('AudioClock: its own pause then play, before the events arrive, keeps playing', async () => {
  const { clock, el, run } = await rig(2);
  clock.play();
  run(1);
  clock.pause();
  clock.play();
  await tick();
  assert.equal(clock.playing, true);
  assert.equal(el.paused, false);
  // And its own play then pause stays paused.
  clock.pause();
  clock.play();
  clock.pause();
  await tick();
  assert.equal(clock.playing, false);
  assert.equal(el.paused, true);
  run(0.5);
  clock.dispose();
});

test('AudioClock: the pause the element fires at its end still hands over to the tail', async () => {
  const { clock, el, run } = await rig(2);
  const tail = new TailClock(clock, 33, () => (sharedAudioContext() as unknown as FakeContext).perfMs);
  tail.seek(29);
  tail.play();
  for (let i = 0; i < 90; i++) {
    run(FRAME);
    void tail.time;
    if (el.ended) await tick();
  }
  assert.ok(tail.time > 30, `${tail.time}`);
  assert.equal(tail.playing, true);
  clock.dispose();
});

test('AudioClock: two speed changes on the element within the output lag neither jump nor freeze', async () => {
  const { clock, ctx, run } = await rig(2);
  ctx.lag = 0.2; // Bluetooth-like
  try {
    clock.play();
    const before = run(2);
    clock.setRate(4);
    const mid = run(0.1);
    clock.setRate(0.25);
    const after = run(1);
    const all = [...before.slice(-2), ...mid, ...after];
    for (let i = 1; i < all.length; i++) {
      const step = all[i] - all[i - 1];
      assert.ok(step > 0 && step <= FRAME * 4 + 1e-9, `step ${step} at ${i}`);
    }
  } finally {
    ctx.lag = 0.03;
    clock.dispose();
  }
});

test('AudioClock: dispose lets go of the element and its nodes', async () => {
  const { clock, el, ctx } = await rig(2);
  const source = ctx.sources[ctx.sources.length - 1];
  clock.play();
  clock.dispose();
  assert.equal(el.paused, true);
  assert.equal(el.removed, true);
  assert.equal(source.connected, 0);
  clock.play();
  assert.equal(clock.playing, false);
});

test('AudioClock: dispose at 1x stops the buffer source and lets go of it', async () => {
  const { clock, ctx } = await rig();
  clock.play();
  const src = ctx.bufferSources[ctx.bufferSources.length - 1];
  clock.dispose();
  assert.equal(src.stopped, true);
  assert.equal(src.connected, 0);
  clock.play();
  assert.equal(clock.playing, false);
  assert.equal(ctx.playingBuffers().length, 0);
});

// ------------------------------------------------------------------ keep-awake

// The page as the keep-alive sees it (Presence): time, visibility, the
// person's input and timers, all moved by the test.
class FakePresence implements Presence {
  ms = 0;
  isHidden = false;
  private inputs: (() => void)[] = [];
  private shows: (() => void)[] = [];
  private timers = new Map<number, { at: number; fn: () => void }>();
  private nextTimer = 1;
  now(): number {
    return this.ms;
  }
  hidden(): boolean {
    return this.isHidden;
  }
  listen(onInput: () => void, onVisibility: () => void): () => void {
    this.inputs.push(onInput);
    this.shows.push(onVisibility);
    return (): void => {
      this.inputs = this.inputs.filter((f) => f !== onInput);
      this.shows = this.shows.filter((f) => f !== onVisibility);
    };
  }
  setTimer(fn: () => void, ms: number): unknown {
    const id = this.nextTimer++;
    this.timers.set(id, { at: this.ms + ms, fn });
    return id;
  }
  clearTimer(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  // Listeners and timers still registered: both 0 once every hold is let go.
  get listening(): number {
    return this.inputs.length + this.shows.length;
  }
  get pending(): number {
    return this.timers.size;
  }
  // Moves the time on by ms, firing the timers due on the way.
  advance(ms: number): void {
    const end = this.ms + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined;
      for (const e of this.timers) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
      if (!next) break;
      this.timers.delete(next[0]);
      this.ms = Math.max(this.ms, next[1].at);
      next[1].fn();
    }
    this.ms = end;
  }
  input(): void {
    for (const f of [...this.inputs]) f();
  }
  setHidden(hidden: boolean): void {
    this.isHidden = hidden;
    for (const f of [...this.shows]) f();
  }
}

test('holdOutputAwake: one inaudible constant per context, into the speakers, until the last holder lets go', () => {
  // Below -100 dBFS.
  assert.ok(20 * Math.log10(KEEP_AWAKE_LEVEL) <= -100, `${KEEP_AWAKE_LEVEL}`);
  const p = new FakePresence();
  const ctx = new FakeContext();
  const a = holdOutputAwake(ctx as unknown as AudioContext, p);
  const b = holdOutputAwake(ctx as unknown as AudioContext, p);
  assert.equal(ctx.constants.length, 1);
  const k = ctx.constants[0];
  assert.equal(k.offset.value, KEEP_AWAKE_LEVEL);
  assert.equal(k.started, 1);
  // Straight to the destination: the song bus (a recording, the sync check)
  // never carries it.
  assert.deepEqual(k.outputs, [ctx.destination]);
  // One set of listeners for the context, however many hold it.
  assert.equal(p.listening, 2);
  a.release();
  a.release(); // a second release of the same hold does nothing
  a.touch(); // nor does a touch after it
  assert.equal(k.stopped, 0);
  assert.equal(k.connected, 1);
  b.release();
  assert.equal(k.stopped, 1);
  assert.equal(k.connected, 0);
  // The way out: no listener or timer is left behind.
  assert.equal(p.listening, 0);
  assert.equal(p.pending, 0);
  // Held again: a new node (a stopped source cannot start again).
  const c = holdOutputAwake(ctx as unknown as AudioContext, p);
  assert.equal(ctx.awake().length, 1);
  assert.notEqual(ctx.awake()[0], k);
  c.release();
  assert.equal(ctx.awake().length, 0);
  // Another context has its own.
  const other = new FakeContext();
  const d = holdOutputAwake(ctx as unknown as AudioContext, p);
  const e = holdOutputAwake(other as unknown as AudioContext, p);
  assert.equal(ctx.awake().length, 1);
  assert.equal(other.awake().length, 1);
  d.release();
  assert.equal(ctx.awake().length, 0);
  assert.equal(other.awake().length, 1);
  e.release();
  assert.equal(other.awake().length, 0);
  assert.equal(p.listening, 0);
  assert.equal(p.pending, 0);
});

test('holdOutputAwake: stops after the idle limit or when the page is hidden, and the next input starts it again', () => {
  const p = new FakePresence();
  const ctx = new FakeContext();
  const hold = holdOutputAwake(ctx as unknown as AudioContext, p);
  assert.equal(ctx.awake().length, 1);
  // Input while it runs keeps the same node and moves the limit on.
  p.advance(KEEP_AWAKE_IDLE_MS - 1000);
  p.input();
  p.advance(KEEP_AWAKE_IDLE_MS - 1000);
  assert.equal(ctx.constants.length, 1);
  assert.equal(ctx.awake().length, 1);
  // The limit passes with no input: it stops, and the Mac may sleep.
  p.advance(1000);
  assert.equal(ctx.awake().length, 0);
  assert.equal(p.pending, 0);
  p.advance(60 * 60 * 1000);
  assert.equal(ctx.awake().length, 0);
  // The next input starts a new one.
  p.input();
  assert.equal(ctx.awake().length, 1);
  assert.equal(ctx.constants.length, 2);
  // Hidden: it stops at once, with no timer left running.
  p.setHidden(true);
  assert.equal(ctx.awake().length, 0);
  assert.equal(p.pending, 0);
  // Shown again within the limit: it runs again.
  p.advance(5000);
  p.setHidden(false);
  assert.equal(ctx.awake().length, 1);
  // Hidden past the limit, then shown: it waits for input.
  p.setHidden(true);
  p.advance(KEEP_AWAKE_IDLE_MS);
  p.setHidden(false);
  assert.equal(ctx.awake().length, 0);
  // touch() (play, pause, a frame step) counts as input.
  hold.touch();
  assert.equal(ctx.awake().length, 1);
  // Let go while it runs, then while it is stopped: nothing left either way.
  hold.release();
  assert.equal(ctx.awake().length, 0);
  assert.equal(p.listening + p.pending, 0);
  const again = holdOutputAwake(ctx as unknown as AudioContext, p);
  p.advance(KEEP_AWAKE_IDLE_MS);
  assert.equal(ctx.awake().length, 0);
  again.release();
  assert.equal(p.listening + p.pending, 0);
  assert.equal(ctx.awake().length, 0);
});

test('holdOutputAwake: a hold playing counts as activity until it stops or lets go, so a muted song keeps the output awake', () => {
  const p = new FakePresence();
  const ctx = new FakeContext();
  const a = holdOutputAwake(ctx as unknown as AudioContext, p);
  const b = holdOutputAwake(ctx as unknown as AudioContext, p);
  a.playing(true);
  a.playing(true); // twice counts once
  assert.equal(p.pending, 0, 'no idle timer while playing');
  p.advance(3 * KEEP_AWAKE_IDLE_MS);
  assert.equal(ctx.awake().length, 1);
  // Stopping starts the limit from then.
  a.playing(false);
  a.playing(false);
  p.advance(KEEP_AWAKE_IDLE_MS - 1);
  assert.equal(ctx.awake().length, 1);
  p.advance(1);
  assert.equal(ctx.awake().length, 0);
  // Playing again wakes it, with no input.
  b.playing(true);
  assert.equal(ctx.awake().length, 1);
  // Hidden while playing: it keeps running; a hidden page not playing stops.
  p.setHidden(true);
  assert.equal(ctx.awake().length, 1);
  p.advance(3 * KEEP_AWAKE_IDLE_MS);
  assert.equal(ctx.awake().length, 1);
  b.playing(false);
  assert.equal(ctx.awake().length, 0);
  b.playing(true);
  assert.equal(ctx.awake().length, 1);
  p.setHidden(false);
  // A playing hold let go stops counting, and the limit runs from then.
  b.release();
  assert.equal(p.pending, 1);
  p.advance(KEEP_AWAKE_IDLE_MS);
  assert.equal(ctx.awake().length, 0);
  b.playing(true); // after release: nothing
  assert.equal(ctx.awake().length, 0);
  a.release();
  assert.equal(p.listening + p.pending, 0);
});

test('holdOutputAwake: with no presence (outside Chromium) it holds nothing', () => {
  const ctx = new FakeContext();
  const hold = holdOutputAwake(ctx as unknown as AudioContext, null);
  hold.touch();
  hold.release();
  assert.equal(ctx.constants.length, 0);
  // Node has no page: no presence by default.
  assert.equal(browserPresence(), null);
});

test('AudioClock: holds the output awake from its first load until dispose, through pauses, speeds and reloads', async () => {
  // A context of its own: clocks other tests left loaded hold the old one.
  (sharedAudioContext() as unknown as FakeContext).state = 'closed';
  const ctx = sharedAudioContext() as unknown as FakeContext;
  assert.equal(ctx.constants.length, 0);
  const presence = new FakePresence();
  const one = new AudioClock({ media: () => new FakeMedia() as unknown as HTMLAudioElement, now: () => ctx.perfMs, presence });
  const loading = one.load(new Blob([new Uint8Array(16)]));
  // Taken before the decode, so the output wakes while the song decodes.
  assert.equal(ctx.awake().length, 1);
  await loading;
  const k = ctx.awake()[0];
  assert.deepEqual(k.outputs, [ctx.destination]);
  assert.notEqual(k.outputs[0], songBus(ctx as unknown as AudioContext));
  // Play, pause, another speed and a reload: the same node throughout.
  one.play();
  ctx.currentTime += 1;
  ctx.perfMs += 1000;
  one.pause();
  await one.load(new Blob([new Uint8Array(16)]));
  one.setRate(2);
  one.play();
  one.pause();
  assert.deepEqual(ctx.awake(), [k]);
  assert.equal(ctx.constants.length, 1);
  // A second clock (the next sequence, loaded before the first is closed)
  // shares it; closing the first leaves it to the second.
  const two = new AudioClock({ media: () => new FakeMedia() as unknown as HTMLAudioElement, now: () => ctx.perfMs, presence });
  await two.load(new Blob([new Uint8Array(16)]));
  assert.equal(ctx.constants.length, 1);
  one.dispose();
  one.dispose();
  assert.deepEqual(ctx.awake(), [k]);
  two.dispose();
  assert.equal(ctx.awake().length, 0);
  assert.equal(k.connected, 0);
  assert.equal(presence.listening + presence.pending, 0);
  // A load overtaken by a later one, then dispose: nothing left held.
  const three = new AudioClock({ media: () => new FakeMedia() as unknown as HTMLAudioElement, now: () => ctx.perfMs, presence });
  const first = three.load(new Blob([new Uint8Array(16)]));
  const second = three.load(new Blob([new Uint8Array(16)]));
  three.dispose();
  await first;
  await second;
  assert.equal(ctx.awake().length, 0);
  // A disposed clock's load holds nothing.
  await three.load(new Blob([new Uint8Array(16)]));
  assert.equal(ctx.awake().length, 0);
  assert.equal(ctx.constants.length, 2);
  assert.equal(presence.listening + presence.pending, 0);
});

test('AudioClock: the idle limit runs from the last play, pause or frame step, and play wakes the output', async () => {
  (sharedAudioContext() as unknown as FakeContext).state = 'closed';
  const ctx = sharedAudioContext() as unknown as FakeContext;
  const presence = new FakePresence();
  const clock = new AudioClock({ media: () => new FakeMedia() as unknown as HTMLAudioElement, now: () => ctx.perfMs, presence });
  await clock.load(new Blob([new Uint8Array(16)]));
  assert.equal(ctx.awake().length, 1);
  // A hands-off play longer than the limit: the song may be muted (volume.ts),
  // so the constant runs throughout, with no timer, and the pause after
  // starts the limit.
  clock.play();
  presence.advance(KEEP_AWAKE_IDLE_MS + 1000);
  assert.equal(ctx.awake().length, 1);
  assert.equal(presence.pending, 0);
  // Hidden while playing (the lights play on from a background tab): it keeps
  // running, so a muted song never lets the output park.
  presence.setHidden(true);
  assert.equal(ctx.awake().length, 1);
  presence.advance(KEEP_AWAKE_IDLE_MS + 1000);
  assert.equal(ctx.awake().length, 1);
  assert.equal(presence.pending, 0);
  // Paused while hidden: it stops at once; shown again, it runs for the limit.
  clock.pause();
  assert.equal(ctx.awake().length, 0);
  presence.setHidden(false);
  assert.equal(ctx.awake().length, 1);
  clock.pause();
  assert.equal(ctx.awake().length, 1);
  presence.advance(KEEP_AWAKE_IDLE_MS - 1);
  assert.equal(ctx.awake().length, 1);
  presence.advance(1);
  assert.equal(ctx.awake().length, 0);
  // Play from the keyboard or a remote with no pointer input: play itself
  // wakes the output.
  clock.play();
  assert.equal(ctx.awake().length, 1);
  clock.pause();
  clock.dispose();
  assert.equal(ctx.awake().length, 0);
  assert.equal(presence.listening + presence.pending, 0);
  // No presence (Safari, Firefox): the clock holds nothing.
  (sharedAudioContext() as unknown as FakeContext).state = 'closed';
  const plain = sharedAudioContext() as unknown as FakeContext;
  const bare = new AudioClock({ media: () => new FakeMedia() as unknown as HTMLAudioElement, now: () => plain.perfMs, presence: null });
  await bare.load(new Blob([new Uint8Array(16)]));
  bare.play();
  bare.pause();
  bare.dispose();
  assert.equal(plain.constants.length, 0);
});

// ------------------------------------------------------------------ AudioClock at 1x

// What the buffer source playing now makes heard at this instant.
const heardBuffer = (ctx: FakeContext): number => {
  const playing = ctx.playingBuffers();
  assert.equal(playing.length, 1, 'one buffer source plays');
  return playing[0].heardAt(ctx.currentTime - ctx.lag);
};

test('AudioClock: a song played out in a hidden page lets the output go without the time being read; a seek back holds it again', async () => {
  (sharedAudioContext() as unknown as FakeContext).state = 'closed';
  const ctx = sharedAudioContext() as unknown as FakeContext;
  ctx.bufferSources = [];
  const presence = new FakePresence();
  const clock = new AudioClock({ media: () => new FakeMedia() as unknown as HTMLAudioElement, now: () => ctx.perfMs, presence });
  await clock.load(new Blob([new Uint8Array(16)]));
  clock.seek(29);
  clock.play();
  presence.setHidden(true);
  assert.equal(ctx.awake().length, 1, 'playing, hidden: held');
  // The source renders its last sample; nothing reads the time (no frames
  // drawn in a hidden page), so the run has not ended yet.
  ctx.playingBuffers()[0].onended?.();
  assert.equal(ctx.awake().length, 0, 'played out, hidden: let go');
  // A seek back before the run ends: it sounds again, and is held.
  clock.seek(10);
  assert.equal(ctx.awake().length, 1);
  clock.pause();
  assert.equal(ctx.awake().length, 0);
  clock.dispose();
  assert.equal(presence.listening + presence.pending, 0);
});

test('AudioClock at 1x: the buffer source starts at the render head, and the time is what it makes heard', async () => {
  const { clock, el, ctx, run, made } = await rig();
  clock.seek(3);
  const head = ctx.currentTime;
  clock.play();
  assert.equal(clock.path, 'buffer');
  const src = ctx.playingBuffers()[0];
  assert.equal(src.startedAt, head);
  assert.equal(src.from, 3);
  assert.equal(src.buffer, ctx.decoded[ctx.decoded.length - 1], 'it plays the decoded buffer itself');
  assert.equal(src.connected, 1);
  assert.equal(made(), 0, 'no element at 1x');
  assert.equal(el.paused, true);
  // Within the output lag nothing of it is heard yet: the time holds.
  const early = run(FRAME); // under ctx.lag
  assert.ok(early.length === 1 && early[0] === 3, `${early}`);
  const times = run(2);
  close(clock.time, heardBuffer(ctx), 1e-9);
  for (let i = 1; i < times.length; i++) close(times[i] - times[i - 1], FRAME, 1e-9);
  clock.dispose();
});

test('AudioClock at 1x: a seek while playing starts a new source at the target; the old one stops', async () => {
  const { clock, ctx, run } = await rig();
  clock.play();
  run(1);
  const first = ctx.playingBuffers()[0];
  clock.seek(12);
  assert.equal(first.stopped, true);
  assert.equal(clock.time, 12);
  const second = ctx.playingBuffers()[0];
  assert.equal(second.from, 12);
  assert.equal(second.startedAt, ctx.currentTime);
  const times = run(1);
  assert.ok(times.every((t) => t >= 12));
  close(clock.time, heardBuffer(ctx), 1e-9);
  clock.dispose();
});

test('AudioClock at 1x: pause keeps the time heard and stops the source; play goes on from there', async () => {
  const { clock, ctx, run } = await rig();
  clock.play();
  run(2);
  const heard = heardBuffer(ctx);
  clock.pause();
  close(clock.time, heard, 1e-9);
  assert.equal(ctx.playingBuffers().length, 0);
  run(1);
  close(clock.time, heard, 1e-9);
  clock.play();
  close(ctx.playingBuffers()[0].from, heard, 1e-9);
  run(1);
  close(clock.time, heardBuffer(ctx), 1e-9);
  clock.dispose();
});

test('AudioClock at 1x: the end of the song stops the clock at its length when it is heard, and play starts again', async () => {
  const { clock, ctx, run } = await rig();
  clock.seek(29);
  clock.play();
  const src = ctx.playingBuffers()[0];
  // The source ends where the context renders, the output lag before it is heard.
  run(1);
  src.onended?.();
  assert.equal(clock.playing, true);
  const tail = run(ctx.lag + FRAME * 2);
  for (let i = 1; i < tail.length; i++) assert.ok(tail[i] - tail[i - 1] <= FRAME + 1e-9);
  assert.equal(clock.playing, false);
  assert.equal(clock.time, 30);
  assert.equal(src.stopped, true);
  clock.play();
  assert.equal(ctx.playingBuffers()[0].from, 0);
  clock.dispose();
});

test('AudioClock at 1x: under TailClock the song end hands over to the tail', async () => {
  const { clock, ctx, run } = await rig();
  const tail = new TailClock(clock, 33, () => ctx.perfMs);
  tail.seek(29.5);
  tail.play();
  for (let i = 0; i < 90; i++) {
    run(FRAME);
    void tail.time;
  }
  assert.ok(tail.time > 30.9, `${tail.time}`);
  assert.equal(tail.playing, true);
  assert.equal(clock.playing, false);
  assert.equal(ctx.playingBuffers().length, 0);
  clock.dispose();
});

// ------------------------------------------------------------------ hand-over

type Rig = Awaited<ReturnType<typeof rig>>;

// How many sources the render head hears now: buffer sources rendering, and
// the element when it moves with its gain open.
const sounding = (ctx: FakeContext, el: FakeMedia): number => {
  const t = ctx.currentTime;
  let n = ctx.bufferSources.filter((s) => s.soundsAt(t)).length;
  if (el.moving && ctx.elementGain().valueAt(t) > 0) n++;
  return n;
};

// Animation frames, as rig's run, noting the clock's time, how many sources
// are heard, and where the element is, each frame.
function frames(h: Rig, sec: number): { times: number[]; heard: number[]; el: [number, number][] } {
  const { clock, el, ctx } = h;
  const out = { times: [] as number[], heard: [] as number[], el: [] as [number, number][] };
  for (let k = Math.round(sec / FRAME); k > 0; k--) {
    ctx.currentTime += FRAME;
    ctx.perfMs += FRAME * 1000;
    el.run(FRAME);
    out.times.push(clock.time);
    out.heard.push(sounding(ctx, el));
    out.el.push([ctx.currentTime, el.currentTime]);
  }
  return out;
}

// No jump and no hold: every step forward, by at most the faster speed's.
function smooth(times: number[], fastest: number, label: string): void {
  for (let i = 1; i < times.length; i++) {
    const step = times[i] - times[i - 1];
    assert.ok(step > 0 && step <= FRAME * fastest + 1e-9, `${label}: step ${step} at ${i}`);
  }
}

test('AudioClock: 1x to another speed mid-play hands over to the element without a gap, a jump or a hold, one source at a time', async () => {
  for (const rate of [0.25, 0.5, 0.75, 2, 4]) {
    const h = await rig();
    const { clock, el, ctx } = h;
    clock.play();
    const before = frames(h, 2);
    const head = ctx.currentTime;
    const buffer = ctx.playingBuffers()[0];
    const rendered = buffer.heardAt(head);
    clock.setRate(rate);
    // The buffer plays on, heard, while the element starts muted near it.
    assert.equal(clock.path, 'buffer');
    assert.equal(buffer.stopAt, Infinity);
    assert.equal(el.paused, false);
    assert.equal(el.playbackRate, rate);
    assert.equal(ctx.elementGain().valueAt(head), 0);
    close(el.seeks[el.seeks.length - 1], rendered + HANDOVER_LEAD_S * (1 - rate), 1e-9);
    const after = frames(h, 2);
    assert.ok(
      after.heard.every((n) => n === 1),
      `${rate}x: sources heard ${after.heard}`,
    );
    smooth([...before.times.slice(-3), ...after.times], Math.max(1, rate), `${rate}x`);
    // The swap: the buffer stops where the element's gain opens, at the same
    // song position.
    assert.equal(clock.path, 'element');
    const swap = buffer.stopAt;
    assert.ok(swap > head && swap < head + 1, `${rate}x: swap at ${swap - head}`);
    assert.equal(ctx.elementGain().valueAt(swap), 1, `${rate}x`);
    assert.equal(ctx.elementGain().valueAt(swap - 1e-6), 0, `${rate}x`);
    const i = after.el.findIndex(([t]) => t >= swap);
    const [t0, p0] = after.el[i - 1];
    const [t1, p1] = after.el[i];
    const elementAt = p0 + ((p1 - p0) * (swap - t0)) / (t1 - t0);
    close(elementAt, buffer.heardAt(swap), 1e-6);
    close(after.times[after.times.length - 1] - after.times[after.times.length - 2], FRAME * rate, 1e-6);
    assert.ok(Math.abs(clock.time - heard(el, ctx)) <= DRIFT_S, `${clock.time} vs ${heard(el, ctx)}`);
    await tick();
    assert.equal(clock.playing, true, 'its own play event does not undo it');
    clock.dispose();
  }
});

test('AudioClock: a hand-over to the element from the song start puts the element at 0', async () => {
  const h = await rig();
  const { clock, el, ctx } = h;
  clock.play();
  clock.setRate(4);
  assert.equal(el.currentTime, 0);
  const after = frames(h, 1);
  assert.ok(after.heard.every((n) => n === 1));
  assert.equal(clock.path, 'element');
  assert.ok(Math.abs(clock.time - heard(el, ctx)) <= DRIFT_S + 0.05);
  clock.dispose();
});

test('AudioClock: another speed to 1x mid-play hands over to a buffer source just past the render head, one source at a time', async () => {
  for (const rate of [0.25, 2, 4]) {
    const h = await rig(rate);
    const { clock, el, ctx } = h;
    clock.play();
    const before = frames(h, 2);
    const head = ctx.currentTime;
    const elementThen = el.currentTime + SWAP_AHEAD_S * rate;
    clock.setRate(1);
    assert.equal(clock.path, 'buffer');
    const playing = ctx.playingBuffers();
    assert.equal(playing.length, 1);
    const swap = head + SWAP_AHEAD_S;
    assert.equal(playing[0].startedAt, swap);
    // It starts where the element is rendering then, to the drift allowed,
    // and the element's gain closes there.
    assert.ok(Math.abs(playing[0].from - elementThen) <= DRIFT_S, `${playing[0].from} vs ${elementThen}`);
    assert.equal(ctx.elementGain().valueAt(swap - 1e-6), 1);
    assert.equal(ctx.elementGain().valueAt(swap), 0);
    const after = frames(h, 1);
    assert.ok(
      after.heard.every((n) => n === 1),
      `${rate}x: sources heard ${after.heard}`,
    );
    smooth([...before.times.slice(-3), ...after.times], Math.max(1, rate), `${rate}x`);
    assert.equal(el.paused, true, 'the element is paused once its gain has closed');
    close(clock.time, heardBuffer(ctx), 1e-9);
    // The element's own pause, a task later, is not taken for one from outside.
    await tick();
    assert.equal(clock.playing, true);
    assert.equal(ctx.playingBuffers().length, 1);
    clock.dispose();
  }
});

test('AudioClock: back to 1x during a hand-over to the element leaves the buffer heard, before and after the swap is scheduled', async () => {
  for (const wait of [FRAME, 0.1]) {
    const h = await rig();
    const { clock, el, ctx } = h;
    clock.play();
    frames(h, 1);
    const buffer = ctx.playingBuffers()[0];
    clock.setRate(2);
    const mid = frames(h, wait); // FRAME: the element has not moved; 0.1: the swap is scheduled, not reached
    if (wait > FRAME) assert.ok(buffer.stopAt > ctx.currentTime && buffer.stopAt < Infinity, 'the swap is ahead');
    else assert.equal(buffer.stopAt, Infinity);
    const before = clock.time;
    const heardNow = buffer.heardAt(ctx.currentTime);
    clock.setRate(1);
    assert.equal(clock.path, 'buffer');
    assert.equal(el.paused, true);
    const playing = ctx.playingBuffers();
    assert.equal(playing.length, 1);
    // The buffer plays on where it was: the same source, or one started at
    // the render head from where it was rendering.
    close(playing[0].heardAt(ctx.currentTime), heardNow, 1e-9);
    const after = frames(h, 1);
    assert.ok(
      [...mid.heard, ...after.heard].every((n) => n === 1),
      `sources heard ${after.heard}`,
    );
    smooth([before, ...after.times], 1, `after ${wait}`);
    close(after.times[after.times.length - 1], before + 1, 1e-6);
    close(clock.time, heardBuffer(ctx), 1e-9);
    await tick();
    assert.equal(clock.playing, true);
    clock.dispose();
  }
});

test('AudioClock: another speed during a hand-over starts the element again at it, the buffer heard until the swap', async () => {
  const h = await rig();
  const { clock, el, ctx } = h;
  clock.play();
  frames(h, 1);
  clock.setRate(2);
  const a = frames(h, 0.1);
  clock.setRate(4);
  assert.equal(el.playbackRate, 4);
  assert.equal(clock.path, 'buffer');
  const b = frames(h, 2);
  assert.ok(
    [...a.heard, ...b.heard].every((n) => n === 1),
    `${b.heard}`,
  );
  smooth([...a.times, ...b.times], 4, '2x then 4x');
  assert.equal(clock.path, 'element');
  close(b.times[b.times.length - 1] - b.times[b.times.length - 2], FRAME * 4, 1e-6);
  assert.ok(Math.abs(clock.time - heard(el, ctx)) <= DRIFT_S);
  clock.dispose();
});

test('AudioClock: pause and seek during a hand-over to the element', async () => {
  // Pause: the time heard from the buffer; nothing sounds; play goes on from there on the element.
  {
    const h = await rig();
    const { clock, el, ctx } = h;
    clock.play();
    frames(h, 1);
    clock.setRate(2);
    frames(h, 0.1);
    const heardNow = heardBuffer(ctx);
    clock.pause();
    close(clock.time, heardNow, 1e-9);
    assert.equal(el.paused, true);
    const still = frames(h, 0.5);
    assert.ok(still.heard.every((n) => n === 0));
    assert.ok(still.times.every((t) => t === clock.time));
    clock.play();
    assert.equal(clock.path, 'element');
    assert.equal(ctx.elementGain().valueAt(ctx.currentTime), 1);
    close(el.seeks[el.seeks.length - 1], heardNow, 1e-9);
    const on = frames(h, 1);
    assert.ok(on.times.every((t) => t >= heardNow - 1e-9));
    close(clock.time, heard(el, ctx), 1e-6);
    clock.dispose();
  }
  // Seek: the element from the target, heard; the buffer stops.
  {
    const h = await rig();
    const { clock, el, ctx } = h;
    clock.play();
    frames(h, 1);
    clock.setRate(2);
    frames(h, 0.1);
    clock.seek(12);
    assert.equal(clock.path, 'element');
    assert.equal(ctx.playingBuffers().length, 0);
    assert.equal(el.seeks[el.seeks.length - 1], 12);
    assert.equal(clock.time, 12);
    const on = frames(h, 1);
    assert.ok(on.heard.every((n) => n <= 1));
    assert.ok(on.times.every((t) => t >= 12));
    close(clock.time, heard(el, ctx), 1e-6);
    clock.dispose();
  }
});

test('AudioClock: a pause from outside during a hand-over to the element pauses the clock where the buffer was heard', async () => {
  const h = await rig();
  const { clock, el, ctx } = h;
  clock.play();
  frames(h, 1);
  clock.setRate(2);
  frames(h, 0.03);
  el.pause(); // not through the clock
  const heardNow = heardBuffer(ctx);
  await tick();
  assert.equal(clock.playing, false);
  close(clock.time, heardNow, 1e-9);
  assert.equal(ctx.playingBuffers().length, 0);
  clock.dispose();
});

test('AudioClock: no hand-over to the element near the song end, nor after the buffer has played its last sample', async () => {
  // Within HANDOVER_END_S of the end the buffer plays the song out at 1x.
  {
    const h = await rig();
    const { clock, el, ctx } = h;
    clock.seek(30 - HANDOVER_END_S + 0.1);
    clock.play();
    frames(h, 0.05);
    clock.setRate(2);
    assert.equal(el.paused, true);
    assert.equal(el.seeks.length, 0);
    const src = ctx.playingBuffers()[0];
    const out = frames(h, 0.5);
    src.onended?.();
    frames(h, 0.5);
    assert.ok(out.heard.every((n) => n === 1));
    assert.equal(clock.playing, false);
    assert.equal(clock.time, 30);
    assert.equal(el.paused, true);
    clock.dispose();
  }
  // The element made and left at its end before; the buffer has rendered its
  // last sample but the end is not heard yet: the element does not start
  // again from the top.
  {
    const h = await rig();
    const { clock, el, ctx } = h;
    clock.setRate(2);
    clock.setRate(1);
    el.currentTime = 30; // as a run on the element that reached the end leaves it
    const seeks = el.seeks.length;
    clock.seek(29.9);
    clock.play();
    const src = ctx.playingBuffers()[0];
    frames(h, 0.1);
    src.onended?.(); // rendered to the end; heard the output lag later
    assert.equal(clock.playing, true);
    clock.setRate(2);
    assert.equal(el.paused, true, 'the element is not played');
    assert.equal(el.seeks.length, seeks);
    frames(h, 0.5);
    assert.equal(el.paused, true);
    assert.equal(clock.playing, false);
    assert.equal(clock.time, 30);
    clock.dispose();
  }
});

test('AudioClock: the WAV is built a slice at a time; until it is ready the buffer plays on at 1x, then hands over', async () => {
  // A speed change while playing.
  {
    const h = await rig(1, 1000); // the stand-in song is 3000 sample frames: three slices
    const { clock, el, ctx, made } = h;
    clock.play();
    frames(h, 1);
    clock.setRate(2);
    assert.equal(made(), 0, 'one slice built; the element is not made yet');
    assert.equal(clock.path, 'buffer');
    assert.equal(clock.elementReady, false);
    const a = frames(h, 0.1);
    smooth(a.times, 1, 'building');
    close(a.times[a.times.length - 1] - a.times[a.times.length - 2], FRAME, 1e-9);
    await tick();
    await tick();
    assert.equal(made(), 1);
    assert.equal(el.paused, false, 'the hand-over has started');
    const b = frames(h, 1);
    assert.ok(
      [...a.heard, ...b.heard].every((n) => n === 1),
      `${b.heard}`,
    );
    smooth([...a.times, ...b.times], 2, 'hand-over after the build');
    assert.equal(clock.path, 'element');
    const blob = resolveObjectURL(el.src);
    assert.equal(blob?.size, 44 + 3000 * 2);
    clock.dispose();
  }
  // Play at another speed before the WAV is ready: the buffer at 1x, then the element.
  {
    const h = await rig(1, 1000);
    const { clock, ctx } = h;
    clock.setRate(0.5);
    clock.play();
    assert.equal(clock.path, 'buffer');
    assert.equal(ctx.playingBuffers().length, 1);
    await tick();
    await tick();
    const b = frames(h, 2);
    assert.ok(b.heard.every((n) => n === 1));
    assert.equal(clock.path, 'element');
    clock.dispose();
  }
  // Dispose or a new load mid-build: no element is made.
  {
    const h = await rig(1, 1000);
    h.clock.setRate(2);
    h.clock.dispose();
    await tick();
    await tick();
    assert.equal(h.made(), 0);
    const h2 = await rig(1, 1000);
    h2.clock.setRate(2);
    await h2.clock.load(new Blob([new Uint8Array(16)]));
    assert.equal(h2.made(), 0, 'the load starts a build of its own');
    await tick();
    await tick();
    assert.equal(h2.made(), 1);
    h2.clock.dispose();
  }
});

test('AudioClock: a refused play at the hand-over to the element pauses the clock where it was', async () => {
  const { clock, el, ctx, run } = await rig();
  clock.play();
  run(1);
  el.refuse = true;
  clock.setRate(2);
  await tick();
  assert.equal(clock.playing, false);
  assert.equal(ctx.playingBuffers().length, 0);
  const at = clock.time;
  assert.ok(at > 0.9 && at < 1.01, `${at}`);
  run(1);
  assert.equal(clock.time, at);
  clock.dispose();
});

test('AudioClock: a session at 1x holds the song once: no element and no WAV until another speed is chosen', async () => {
  const urls: Blob[] = [];
  const create = URL.createObjectURL;
  URL.createObjectURL = (b: Blob): string => {
    urls.push(b);
    return create(b);
  };
  try {
    const { clock, el, ctx, run, made } = await rig();
    clock.play();
    run(1);
    clock.seek(10);
    run(1);
    clock.pause();
    clock.play();
    run(1);
    assert.equal(made(), 0);
    assert.equal(urls.length, 0, 'no WAV made');
    assert.equal(el.src, '');
    // Every buffer source plays the one decoded buffer.
    const decoded = ctx.decoded[ctx.decoded.length - 1];
    assert.ok(ctx.bufferSources.slice(-3).every((s) => s.buffer === decoded));
    // A speed other than 1x makes the element and its WAV, once, paused or not.
    clock.pause();
    clock.setRate(2);
    clock.setRate(1);
    clock.setRate(4);
    assert.equal(made(), 1);
    assert.equal(urls.length, 1);
    assert.equal(urls[0].size, 44 + 3000 * 2);
    clock.dispose();
  } finally {
    URL.createObjectURL = create;
  }
});

// ------------------------------------------------------------------ a song still arriving

// A clock given the first `seconds` of the song (as decoded: PARTIAL_CUT_S of
// it is not played), and grow to give it more.
async function partRig(seconds: number, rate = 1): Promise<Rig & { grow(to: number, whole?: boolean): Promise<boolean> }> {
  const h = await rig(rate);
  const { clock, ctx } = h;
  const file = new Blob([new Uint8Array(16)]);
  ctx.seconds = seconds;
  await clock.load(file, false);
  ctx.bufferSources = [];
  const grow = async (to: number, whole = to === 30): Promise<boolean> => {
    ctx.seconds = to;
    try {
      return await clock.grow(file, whole);
    } finally {
      ctx.seconds = 30;
    }
  };
  ctx.seconds = 30;
  return { ...h, grow };
}

test('AudioClock: part of a song plays as far as it is known to be right, and grows while it plays without a gap, a jump or a second source', async () => {
  const h = await partRig(8);
  const { clock, ctx } = h;
  close(clock.duration, 8 - PARTIAL_CUT_S);
  assert.equal(clock.whole, false);
  clock.play();
  const before = frames(h, 3);
  for (const [to, whole] of [[12, false], [30, true]] as const) {
    const old = ctx.playingBuffers()[0];
    close(old.from + old.for, clock.duration, 1e-9);
    const head = ctx.currentTime;
    assert.equal(await h.grow(to), true);
    assert.deepEqual([clock.duration, clock.whole], [whole ? 30 : to - PARTIAL_CUT_S, whole]);
    const next = ctx.bufferSources.at(-1)!;
    assert.notEqual(next, old);
    assert.equal(next.buffer, ctx.decoded.at(-1));
    // Where one stops the other starts, at the same place in the song, on a
    // whole sample far enough ahead for the audio thread.
    const swap = old.stopAt;
    assert.equal(next.startedAt, swap);
    close(next.from, old.heardAt(swap), 1e-9);
    assert.ok(swap >= head + SWAP_AHEAD_S && swap < head + SWAP_AHEAD_S + 2 / ctx.sampleRate, `${swap - head}`);
    close(swap * ctx.sampleRate, Math.round(swap * ctx.sampleRate), 1e-6);
    assert.equal(next.for, whole ? Infinity : clock.duration - next.from);
    const after = frames(h, 3);
    assert.ok(after.heard.every((n) => n === 1), `${after.heard}`);
    smooth([...before.times.slice(-2), ...after.times], 1, `to ${to} s`);
    before.times.push(...after.times);
    close(clock.time, heardBuffer(ctx), 1e-9);
  }
  assert.equal(await h.grow(30), false, 'there is no more');
  clock.dispose();
});

test('AudioClock: a song that grows again before the last change-over plays on without a gap', async () => {
  const h = await partRig(8);
  const { clock, ctx } = h;
  clock.play();
  const before = frames(h, 1);
  const first = ctx.playingBuffers()[0];
  await h.grow(12);
  ctx.currentTime += SWAP_AHEAD_S / 2; // the 12 s part has not begun
  ctx.perfMs += (SWAP_AHEAD_S / 2) * 1000;
  await h.grow(30);
  const last = ctx.bufferSources.at(-1)!;
  assert.equal(first.stopAt, last.startedAt);
  close(last.from, first.heardAt(last.startedAt), 1e-9);
  assert.equal(ctx.playingBuffers().length, 2, 'the first until then, and the last from then');
  const after = frames(h, 1);
  assert.ok(after.heard.every((n) => n === 1), `${after.heard}`);
  smooth([before.times.at(-1)! + SWAP_AHEAD_S / 2, ...after.times], 1, 'twice');
  clock.dispose();
});

test('AudioClock: a song that grows while paused starts nothing, and play goes on from where it was in the new part', async () => {
  const h = await partRig(8);
  const { clock, ctx, run } = h;
  clock.play();
  run(2);
  clock.pause();
  const at = clock.time;
  const n = ctx.bufferSources.length;
  assert.equal(await h.grow(6), false, 'less than there is');
  assert.equal(await h.grow(30), true);
  assert.equal(ctx.bufferSources.length, n);
  assert.equal(clock.time, at);
  clock.seek(20); // past what there was
  assert.equal(clock.time, 20);
  clock.play();
  assert.equal(ctx.playingBuffers()[0].buffer, ctx.decoded.at(-1));
  run(1);
  close(clock.time, heardBuffer(ctx), 1e-9);
  clock.dispose();
});

test('AudioClock under TailClock: past what has come the lights run on in silence, and the song joins them once it is that far', async () => {
  const h = await partRig(8);
  const { clock, ctx } = h;
  const tail = new TailClock(clock, 30, () => ctx.perfMs);
  const watch = (sec: number): { times: number[]; heard: number[] } => {
    const out = { times: [] as number[], heard: [] as number[] };
    for (let k = Math.round(sec / FRAME); k > 0; k--) {
      ctx.currentTime += FRAME;
      ctx.perfMs += FRAME * 1000;
      out.times.push(tail.time);
      out.heard.push(sounding(ctx, h.el));
    }
    return out;
  };
  assert.equal(tail.duration, 30, 'the sequence, whatever has come of the song');
  tail.seek(7);
  tail.play();
  const over = watch(3);
  assert.equal(over.heard[0], 1);
  assert.equal(over.heard.at(-1), 0);
  assert.equal(tail.playing, true);
  smooth(over.times.slice(3), 1, 'into the silence');
  // More, but not as far as the lights have got.
  await h.grow(9);
  tail.songGrew();
  assert.ok(watch(1).heard.every((n) => n === 0));
  // As far, and further.
  const was = tail.time;
  await h.grow(20);
  tail.songGrew();
  const joined = watch(1);
  assert.ok(joined.heard.every((n) => n === 1), `${joined.heard}`);
  // It holds for the output lag, as after any play, and never goes back.
  assert.ok(joined.times[0] >= was - 1e-9 && joined.times.every((t, i) => i === 0 || t >= joined.times[i - 1]));
  close(tail.time, heardBuffer(ctx), 1e-9);
  assert.ok(tail.time > was + 0.9);

  // The same paused, and for a seek past the end of what is here.
  tail.seek(25);
  assert.equal(watch(0.5).heard.at(-1), 0);
  tail.pause();
  const paused = tail.time;
  assert.ok(paused > 25.4);
  await h.grow(30);
  tail.songGrew();
  assert.equal(tail.time, paused);
  assert.ok(watch(0.2).heard.every((n) => n === 0));
  tail.play();
  assert.equal(watch(0.5).heard.at(-1), 1);
  assert.ok(Math.abs(tail.time - paused - 0.5) < 0.05);
  clock.dispose();
});

test('AudioClock: a speed chosen before the whole song is here plays at 1x until it is, then hands over', async () => {
  const h = await partRig(8);
  const { clock, ctx, made } = h;
  clock.play();
  frames(h, 1);
  clock.setRate(2);
  assert.equal(clock.rate, 2);
  const waiting = frames(h, 1);
  await h.grow(12);
  const still = frames(h, 1);
  assert.deepEqual([made(), clock.path], [0, 'buffer']);
  smooth([...waiting.times, ...still.times], 1, 'at 1x');
  await h.grow(30);
  assert.equal(made(), 1);
  const after = frames(h, 2);
  assert.equal(clock.path, 'element');
  assert.ok(after.heard.every((n) => n === 1), `${after.heard}`);
  smooth([...still.times.slice(-2), ...after.times], 2, 'to 2x');
  close(after.times.at(-1)! - after.times.at(-2)!, FRAME * 2, 1e-6);
  clock.dispose();
});

test('AudioClock: a pause or a seek just after the song grew leaves nothing of the old part sounding', async () => {
  for (const act of ['pause', 'seek', 'dispose'] as const) {
    const h = await partRig(8);
    const { clock, ctx } = h;
    clock.play();
    frames(h, 1);
    await h.grow(30); // the swap is SWAP_AHEAD_S from now
    if (act === 'pause') clock.pause();
    else if (act === 'seek') clock.seek(20);
    else clock.dispose();
    assert.equal(ctx.playingBuffers().length, act === 'seek' ? 1 : 0, act);
    clock.dispose();
  }
});

test('AudioClock: a part that does not decode leaves the song as it was; one that comes after dispose or another load is dropped', async () => {
  const h = await partRig(8);
  const { clock, ctx, run } = h;
  clock.play();
  run(1);
  await assert.rejects(h.grow(0), /Unable to decode/);
  assert.equal(ctx.playingBuffers().length, 1);
  run(1);
  close(clock.time, heardBuffer(ctx), 1e-9);
  const late = h.grow(12);
  await clock.load(new Blob([new Uint8Array(16)]));
  assert.equal(await late, false);
  assert.equal(clock.whole, true, 'the song loaded after it');
  const again = await partRig(8);
  const gone = again.grow(30);
  again.clock.dispose();
  assert.equal(await gone, false);
  assert.equal(ctx.playingBuffers().length, 0);
  clock.dispose();
});

test('AudioClock: a song that ran out in a hidden page, where nothing read the time, goes on from where the lights are', async () => {
  const h = await partRig(8);
  const { clock, ctx } = h;
  clock.seek(6);
  clock.play();
  const src = ctx.playingBuffers()[0];
  ctx.currentTime += 5; // no frame is drawn, so the time is not read
  ctx.perfMs += 5000;
  src.onended?.();
  await h.grow(30);
  const next = ctx.bufferSources.at(-1)!;
  close(next.from, 6 + (next.startedAt - src.startedAt), 1e-9);
  assert.ok(Math.abs(clock.time - 10.97) < 0.01, `${clock.time}`);
  frames(h, 1);
  close(clock.time, next.heardAt(ctx.currentTime - ctx.lag), 1e-9);
  assert.equal(clock.playing, true);
  clock.dispose();
});
