// The playback clocks at a speed (src/web/audio.ts): TimerClock, the SongLine
// that smooths the song's position, and AudioClock against a stand-in
// AudioContext and media element. TailClock's speed is in player.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { AudioClock, DRIFT_S, SEGMENT_KEEP_S, SongLine, TailClock, TimerClock, sharedAudioContext } from '../src/web/audio.ts';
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

  set currentTime(v: number) {
    this.pos = v;
    this.ended = false;
    this.seeks.push(v);
    this.wait = this.startDelay;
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

const node = (): { connected: number; connect(): void; disconnect(): void } => ({
  connected: 0,
  connect(): void {
    this.connected++;
  },
  disconnect(): void {
    this.connected = 0;
  },
});

// The stand-in context renders `lag` seconds ahead of what is heard, and the
// performance clock is perfMs.
class FakeContext {
  state = 'running';
  currentTime = 50;
  perfMs = 100000;
  lag = 0.03;
  outputLatency = 0.03;
  baseLatency = 0;
  destination = node();
  sources: ReturnType<typeof node>[] = [];
  resume(): Promise<void> {
    return Promise.resolve();
  }
  getOutputTimestamp(): { contextTime: number; performanceTime: number } {
    return { contextTime: this.currentTime - this.lag, performanceTime: this.perfMs };
  }
  createGain(): ReturnType<typeof node> & { gain: { value: number } } {
    return { ...node(), gain: { value: 1 } };
  }
  createMediaElementSource(): ReturnType<typeof node> {
    const n = node();
    this.sources.push(n);
    return n;
  }
  // 30 s of a mono ramp at 100 Hz: enough for the WAV the element is given.
  decodeAudioData(): Promise<PcmSource & { duration: number }> {
    const data = Float32Array.from({ length: 3000 }, (_, i) => i / 3000);
    return Promise.resolve({ duration: 30, numberOfChannels: 1, sampleRate: 100, length: 3000, getChannelData: () => data });
  }
}

const g = globalThis as unknown as { AudioContext?: unknown };
g.AudioContext = FakeContext;

const FRAME = 1 / 60;

async function rig(): Promise<{ clock: AudioClock; el: FakeMedia; ctx: FakeContext; run: (sec: number) => number[] }> {
  const ctx = sharedAudioContext() as unknown as FakeContext;
  const el = new FakeMedia();
  const clock = new AudioClock({ media: () => el as unknown as HTMLAudioElement, now: () => ctx.perfMs });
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
  return { clock, el, ctx, run };
}

// What is heard: the element's position less the output lag at its speed.
const heard = (el: FakeMedia, ctx: FakeContext): number => el.currentTime - ctx.lag * el.playbackRate;

test('AudioClock: load takes the decoded length and keeps the pitch', async () => {
  const { clock, el, ctx } = await rig();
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
  const first = clock.load(new Blob([new Uint8Array(16)]));
  await clock.load(new Blob([new Uint8Array(16)]));
  await first;
  assert.equal(made, 1);
  clock.dispose();
});

test('AudioClock: holds until the element starts, then follows what is heard at the speed', async () => {
  for (const rate of [1, 0.25, 4]) {
    const { clock, el, ctx, run } = await rig();
    clock.setRate(rate);
    clock.play();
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
  const { clock, el, ctx, run } = await rig();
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

test('AudioClock: a speed change mid-play keeps the time continuous', async () => {
  const { clock, el, ctx, run } = await rig();
  clock.play();
  const before = run(1);
  clock.setRate(4);
  assert.equal(el.playbackRate, 4);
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
  const { clock, el, run } = await rig();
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
  const { clock, el } = await rig();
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
    const { clock, el, run } = await rig();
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
  const { clock, el, run } = await rig();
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
  const { clock, el, run } = await rig();
  const tail = new TailClock(clock, 40, () => (sharedAudioContext() as unknown as FakeContext).perfMs);
  tail.play();
  run(2);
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
  const { clock, el, run } = await rig();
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

test('AudioClock: its own pause then play, before the events arrive, keeps playing', async () => {
  const { clock, el, run } = await rig();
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
  const { clock, el, run } = await rig();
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

test('AudioClock: two speed changes within the output lag neither jump nor freeze', async () => {
  const { clock, ctx, run } = await rig();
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
  const { clock, el, ctx } = await rig();
  const source = ctx.sources[ctx.sources.length - 1];
  clock.play();
  clock.dispose();
  assert.equal(el.paused, true);
  assert.equal(el.removed, true);
  assert.equal(source.connected, 0);
  clock.play();
  assert.equal(clock.playing, false);
});
