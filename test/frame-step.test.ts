// Frame stepping (src/web/frame-step.ts): where a step lands, that it pauses
// first, the song's slice for the frame (src/web/frame-sound.ts) against
// made-up songs and stand-in audio nodes, AudioClock playing it through the
// song's own gain, the stand-in player's step, the step buttons' block and
// the paused readout (src/web/ui/format.ts). No sound is made: every audio
// node here is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameAt } from '../src/core/show.ts';
import { frameStart, frameStepBlocked, stepClock, stepTarget } from '../src/web/frame-step.ts';
import type { FrameSoundPlayer } from '../src/web/frame-step.ts';
import { FRAME_FADE_S, FrameSound, frameSlice } from '../src/web/frame-sound.ts';
import { AudioClock, sharedAudioContext, TailClock, TimerClock } from '../src/web/audio.ts';
import type { SongSamples } from '../src/web/frame-sound.ts';
import type { PcmSource } from '../src/web/wav.ts';
import { clockMillis, clockReadout, frameText, grouped } from '../src/web/ui/format.ts';
import { FakePlayer } from '../src/web/ui/fake-player.ts';

const close = (a: number, b: number, eps = 1e-9): void => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// ------------------------------------------------------------------ frame maths

test('a step from mid-frame lands on the neighbouring frame, not the start of its own', () => {
  // 1.0375 s at 25 ms is halfway through frame 41.
  assert.equal(frameAt(1.0375, 25, 1000), 41);
  assert.equal(stepTarget(1.0375, 25, 1000, 1), 42);
  assert.equal(stepTarget(1.0375, 25, 1000, -1), 40);
  close(frameStart(42, 25, 1000), 1.05);
  close(frameStart(40, 25, 1000), 1.0);
  // From a frame's own start too.
  assert.equal(stepTarget(1.05, 25, 1000, -1), 41);
  assert.equal(stepTarget(1.05, 25, 1000, 1), 43);
  // 50 ms frames.
  assert.equal(stepTarget(0.074, 50, 10, 1), 2);
  assert.equal(stepTarget(0.074, 50, 10, -1), 0);
});

test('a step is clamped to the first and last frame, landing on its start, then stops', () => {
  assert.equal(stepTarget(0, 25, 100, -1), undefined, 'at the first frame start: nowhere');
  assert.equal(stepTarget(0.0004, 25, 100, -1), undefined, 'within the millisecond the readout shows as the start');
  assert.equal(stepTarget(0.012, 25, 100, -1), 0, 'mid first frame: back to its start');
  assert.equal(stepTarget(0.012, 25, 100, 1), 1);
  // Frame 99 is the last of 100; at the sequence's end the frame shown is still 99.
  assert.equal(stepTarget(2.48, 25, 100, 1), 99, 'mid last frame: to its start');
  assert.equal(stepTarget(frameStart(99, 25, 100), 25, 100, 1), undefined, 'at the last frame start: nowhere');
  assert.equal(stepTarget(2.5, 25, 100, 1), 99, 'at the sequence end: back to the last frame start');
  assert.equal(stepTarget(2.5, 25, 100, -1), 98);
  assert.equal(stepTarget(9999, 25, 100, 1), 99, 'past the end (a song longer than the sequence): the last frame');
  assert.equal(stepTarget(9999, 25, 100, -1), 98, 'past the end, back');
  assert.equal(stepTarget(1, 25, 0, 1), undefined, 'no sequence');
  assert.equal(stepTarget(1, 0, 100, 1), undefined);
});

test('the time a step sets shows exactly its frame, at 25 and 50 ms, to large frame numbers', () => {
  for (const stepMs of [25, 50]) {
    const count = 2_000_000; // 13.9 hours at 25 ms
    const frames: number[] = [];
    for (let f = 0; f < 200_000; f++) frames.push(f);
    for (let f = count - 200_000; f < count; f++) frames.push(f);
    for (let f = 1; f < count; f = Math.ceil(f * 1.37) + 7) frames.push(f, f - 1);
    for (const f of frames) {
      const t = frameStart(f, stepMs, count);
      assert.equal(frameAt(t, stepMs, count), f, `${stepMs} ms frame ${f}`);
    }
  }
});

test('through a clock: seek to the frame start and read the time back, at 25 and 50 ms', () => {
  for (const stepMs of [25, 50]) {
    const count = 600_000;
    const seconds = (count * stepMs) / 1000;
    const timer = new TimerClock(seconds, () => 0);
    for (let f = 0; f < count; f += 7) {
      timer.seek(frameStart(f, stepMs, count));
      assert.equal(frameAt(timer.time, stepMs, count), f);
    }
    // A song clock that seeks as AudioClock does, under the tail clock.
    const song = new TimerClock(seconds / 2, () => 0);
    const tail = new TailClock(song, seconds, () => 0);
    for (const f of [0, 1, count / 2 - 1, count / 2, count / 2 + 1, count - 2, count - 1]) {
      tail.seek(frameStart(f, stepMs, count));
      assert.equal(frameAt(tail.time, stepMs, count), f, `${stepMs} ms frame ${f} under TailClock`);
    }
  }
});

// ------------------------------------------------------------------ stepClock

function sound(): FrameSoundPlayer & { played: [number, number][] } {
  const played: [number, number][] = [];
  return {
    played,
    playFrame(frame: number, stepMs: number): Promise<void> {
      played.push([frame, stepMs]);
      return Promise.resolve();
    },
  };
}

test('stepping while playing pauses first, then steps from the frame shown', () => {
  let ms = 1000;
  const clock = new TimerClock(25, () => ms);
  const song = sound();
  clock.play();
  ms += 1037.5; // 1.0375 s: frame 41
  assert.equal(stepClock(clock, song, 25, 1000, 1), 42);
  assert.equal(clock.playing, false);
  close(clock.time, 1.05);
  ms += 5000; // paused: time holds
  close(clock.time, 1.05);
  assert.equal(stepClock(clock, song, 25, 1000, -1), 41);
  close(clock.time, 1.025);
  assert.deepEqual(song.played, [
    [42, 25],
    [41, 25],
  ]);
});

test('a step at the first or last frame lands on its start once, then goes nowhere, silent, but still pauses', () => {
  let ms = 0;
  const clock = new TimerClock(2.5, () => ms);
  const song = sound();
  assert.equal(stepClock(clock, song, 25, 100, -1), undefined);
  assert.equal(clock.time, 0);
  clock.seek(0.01);
  assert.equal(stepClock(clock, song, 25, 100, -1), 0, 'mid first frame: to its start, with its sound');
  assert.equal(clock.time, 0);
  assert.equal(stepClock(clock, song, 25, 100, -1), undefined, 'a held key stops there');
  clock.seek(2.49);
  clock.play();
  ms += 5; // still frame 99
  assert.equal(stepClock(clock, song, 25, 100, 1), 99);
  assert.equal(clock.playing, false);
  close(clock.time, 2.475);
  assert.equal(stepClock(clock, song, 25, 100, 1), undefined);
  assert.deepEqual(song.played, [
    [0, 25],
    [99, 25],
  ]);
});

test('no song: the step moves the picture and plays nothing', () => {
  const clock = new TimerClock(10, () => 0);
  assert.equal(stepClock(clock, null, 50, 200, 1), 1);
  close(clock.time, 0.05);
});

// ------------------------------------------------------------------ slices

// A made-up song whose 16-bit samples count up (left) and down (right) from
// 0, wrapping before 32767, so a slice shows where it came from.
// wholeReads counts getChannelData calls: a step must copy only its slice
// (copyFromChannel), never ask for a whole channel.
type Song = PcmSource & SongSamples & { wholeReads: number };
function countingSong(rate: number, seconds: number, channels = 2): Song {
  const n = Math.round(rate * seconds);
  const data = Array.from({ length: channels }, (_, c) =>
    Float32Array.from({ length: n }, (_, i) => ((c === 0 ? 1 : -1) * (i % 30000)) / 32767),
  );
  const song: Song = {
    numberOfChannels: channels,
    sampleRate: rate,
    length: n,
    wholeReads: 0,
    getChannelData: (c) => {
      song.wholeReads++;
      return data[c];
    },
    copyFromChannel: (dest, c, start = 0) => dest.set(data[c].subarray(start, start + dest.length)),
  };
  return song;
}

test('a frame slice is sample-exact at 44.1 kHz, and consecutive frames tile the song', () => {
  const wav = { sampleRate: 44100, frames: 44100 * 300 };
  // 25 ms is 1102.5 samples: frames alternate 1102 and 1103 long.
  assert.deepEqual(frameSlice(0, 25, wav), { first: 0, count: 1102 });
  assert.deepEqual(frameSlice(1, 25, wav), { first: 1102, count: 1103 });
  // Frame 5,016 at 25 ms starts at 125.4 s: sample 5,530,140.
  assert.equal(frameSlice(5016, 25, wav)?.first, 5_530_140);
  let next = 0;
  for (let f = 0; f < 2400; f++) {
    const s = frameSlice(f, 25, wav);
    assert.ok(s);
    assert.equal(s.first, next, `frame ${f} starts where ${f - 1} ended`);
    assert.equal(s.first, Math.floor((f * 25 * 44100) / 1000));
    next = s.first + s.count;
  }
  // 50 ms is a whole 2205 samples.
  assert.deepEqual(frameSlice(3, 50, wav), { first: 6615, count: 2205 });
});

test('a frame slice is sample-exact at 48 kHz', () => {
  assert.deepEqual(frameSlice(7, 25, { sampleRate: 48000, frames: 480000 }), { first: 8400, count: 1200 });
  assert.deepEqual(frameSlice(7, 50, { sampleRate: 48000, frames: 480000 }), { first: 16800, count: 2400 });
});

test('a frame slice stops at the song end, and there is none past it (the silent tail)', () => {
  const wav = { sampleRate: 48000, frames: 1000 }; // 20.8 ms of song
  assert.deepEqual(frameSlice(0, 25, wav)?.count, 1000, 'the first frame runs past the end: cut short');
  assert.equal(frameSlice(1, 25, wav), undefined);
  assert.equal(frameSlice(500, 25, wav), undefined);
  assert.equal(frameSlice(-1, 25, wav), undefined);
});

// ------------------------------------------------------------------ stand-in audio

interface Automation {
  op: string;
  value: number;
  time: number;
}

class FakeParam {
  value: number;
  calls: Automation[] = [];
  constructor(value: number) {
    this.value = value;
  }
  setValueAtTime(value: number, time: number): void {
    this.calls.push({ op: 'set', value, time });
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.calls.push({ op: 'ramp', value, time });
  }
  cancelScheduledValues(time: number): void {
    this.calls.push({ op: 'cancel', value: Number.NaN, time });
  }
}

class FakeNode {
  readonly kind: string;
  outputs: FakeNode[] = [];
  disconnected = 0;
  constructor(kind: string) {
    this.kind = kind;
  }
  connect(to: FakeNode): void {
    this.outputs.push(to);
  }
  disconnect(): void {
    this.outputs = [];
    this.disconnected++;
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam(1);
  constructor() {
    super('gain');
  }
}

class FakeBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  private readonly data: Float32Array[];
  constructor(channels: number, length: number, rate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = rate;
    this.data = Array.from({ length: channels }, () => new Float32Array(length));
  }
  getChannelData(c: number): Float32Array {
    return this.data[c];
  }
}

class FakeSource extends FakeNode {
  buffer: FakeBuffer | null = null;
  playbackRate = new FakeParam(1);
  started: number[] = [];
  stopped: number[] = [];
  onended: (() => void) | null = null;
  constructor() {
    super('source');
  }
  start(at: number): void {
    this.started.push(at);
  }
  stop(at: number): void {
    this.stopped.push(at);
  }
}

// The stand-in context: its graph pieces, kept for inspection. Also the global
// AudioContext, for AudioClock (one per test process).
class FakeCtx {
  state = 'running';
  currentTime = 10;
  outputLatency = 0;
  baseLatency = 0;
  destination = new FakeNode('destination');
  gains: FakeGain[] = [];
  sources: FakeSource[] = [];
  elementSources: FakeNode[] = [];
  song: Song & { duration: number } = Object.assign(countingSong(48000, 2), { duration: 2 });
  resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }
  getOutputTimestamp(): { contextTime: number; performanceTime: number } {
    return { contextTime: this.currentTime, performanceTime: 1 };
  }
  createGain(): FakeGain {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createBuffer(channels: number, length: number, rate: number): FakeBuffer {
    return new FakeBuffer(channels, length, rate);
  }
  createBufferSource(): FakeSource {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  createMediaElementSource(): FakeNode {
    const n = new FakeNode('element');
    this.elementSources.push(n);
    return n;
  }
  decodeAudioData(): Promise<Song & { duration: number }> {
    return Promise.resolve(this.song);
  }
}

(globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeCtx;

function rig(src: SongSamples): { ctx: FakeCtx; out: FakeGain; frames: FrameSound } {
  const ctx = new FakeCtx();
  const out = new FakeGain();
  const frames = new FrameSound(ctx as unknown as AudioContext, out as unknown as AudioNode, src);
  return { ctx, out, frames };
}

// The 16-bit sample a float in the slice's buffer stands for.
const int16 = (v: number): number => Math.round(v * 32767);

for (const rate of [44100, 48000]) {
  test(`the slice played is the frame's samples, copied from the decoded song, at ${rate / 1000} kHz`, async () => {
    const src = countingSong(rate, 3);
    const { ctx, out, frames } = rig(src);
    const frame = 77;
    await frames.play(frame, 25);
    const want = frameSlice(frame, 25, { sampleRate: rate, frames: src.length });
    assert.ok(want);
    assert.equal(ctx.sources.length, 1);
    const s = ctx.sources[0];
    const buf = s.buffer;
    assert.ok(buf);
    assert.equal(buf.sampleRate, rate);
    assert.equal(buf.length, want.count);
    assert.equal(buf.numberOfChannels, 2);
    for (let i = 0; i < want.count; i++) {
      assert.equal(int16(buf.getChannelData(0)[i]), (want.first + i) % 30000, `left sample ${i}`);
      assert.equal(int16(buf.getChannelData(1)[i]), -((want.first + i) % 30000), `right sample ${i}`);
    }
    // Forwards, at 1x, through an envelope into the song's gain.
    assert.equal(s.playbackRate.value, 1);
    assert.deepEqual(s.started, [ctx.currentTime]);
    const env = s.outputs[0] as FakeGain;
    assert.equal(env.kind, 'gain');
    assert.deepEqual(env.outputs, [out]);
    const length = want.count / rate;
    assert.deepEqual(
      env.gain.calls.map((c) => [c.op, c.value, Number((c.time - ctx.currentTime).toFixed(9))]),
      [
        ['set', 0, 0],
        ['ramp', 1, FRAME_FADE_S],
        ['set', 1, Number((length - FRAME_FADE_S).toFixed(9))],
        ['ramp', 0, Number(length.toFixed(9))],
      ],
    );
    // Its nodes go once it has played.
    s.onended?.();
    assert.ok(s.disconnected > 0 && env.disconnected > 0);
  });
}

test('a new slice fades out and stops the one before', async () => {
  const { ctx, frames } = rig(countingSong(48000, 2));
  await frames.play(10, 25);
  const first = ctx.sources[0];
  const env = first.outputs[0] as FakeGain;
  ctx.currentTime += 0.01; // mid-slice, as a held key repeats
  await frames.play(11, 25);
  assert.equal(ctx.sources.length, 2);
  assert.deepEqual(first.stopped, [ctx.currentTime + FRAME_FADE_S]);
  const tail = env.gain.calls.slice(-3);
  assert.deepEqual(
    tail.map((c) => c.op),
    ['cancel', 'set', 'ramp'],
  );
  assert.equal(tail[2].value, 0);
  close(tail[2].time, ctx.currentTime + FRAME_FADE_S);
  assert.deepEqual(ctx.sources[1].stopped, [], 'the new one plays on');
});

test('steps in quick succession: each stops the one before, and the last plays on', async () => {
  const { ctx, frames } = rig(countingSong(44100, 2));
  const a = frames.play(1, 25);
  const b = frames.play(2, 25);
  const c = frames.play(3, 25);
  await Promise.all([a, b, c]);
  assert.equal(ctx.sources.length, 3);
  assert.deepEqual(
    ctx.sources.map((s) => s.stopped.length),
    [1, 1, 0],
  );
  assert.equal(int16(ctx.sources[2].buffer?.getChannelData(0)[0] ?? Number.NaN), frameSlice(3, 25, { sampleRate: 44100, frames: 88200 })?.first);
});

test('a mono song and one of more than two channels play every channel of the slice', async () => {
  for (const channels of [1, 3]) {
    const { ctx, frames } = rig(countingSong(48000, 1, channels));
    await frames.play(2, 25);
    const buf = ctx.sources[0].buffer;
    assert.ok(buf);
    assert.equal(buf.numberOfChannels, channels);
    assert.equal(int16(buf.getChannelData(channels - 1)[0]), (channels === 1 ? 1 : -1) * 2400);
  }
});

test('past the song end (the silent tail) a step plays nothing and stops the slice before', async () => {
  const { ctx, frames } = rig(countingSong(48000, 1)); // 40 frames of 25 ms
  await frames.play(39, 25);
  assert.equal(ctx.sources.length, 1);
  await frames.play(40, 25);
  await frames.play(1000, 25);
  assert.equal(ctx.sources.length, 1, 'no slice past the end');
  assert.equal(ctx.sources[0].stopped.length, 1, 'the slice before was stopped');
});

test('close stops the slice playing, and a step after it plays nothing', async () => {
  const { ctx, frames } = rig(countingSong(48000, 1));
  await frames.play(3, 25);
  frames.close();
  assert.equal(ctx.sources[0].stopped.length, 1);
  await frames.play(4, 25);
  assert.equal(ctx.sources.length, 1);
});

// ------------------------------------------------------------------ AudioClock

class StubMedia {
  src = '';
  preload = '';
  preservesPitch = false;
  playbackRate = 1;
  paused = true;
  seeking = false;
  ended = false;
  currentTime = 0;
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  load(): void {}
  removeAttribute(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
}

test('AudioClock plays a frame through the gain the song plays through, at 1x at any speed', async () => {
  const ctx = sharedAudioContext() as unknown as FakeCtx;
  ctx.song = Object.assign(countingSong(44100, 2), { duration: 2 });
  ctx.sources = [];
  let made = 0;
  const clock = new AudioClock({
    media: () => {
      made++;
      return new StubMedia() as unknown as HTMLAudioElement;
    },
    now: () => 0,
  });
  await clock.playFrame(3, 25); // nothing loaded: silent
  assert.equal(ctx.sources.length, 0);
  await clock.load(new Blob([new Uint8Array(8)]));
  // The clock's gain is the one feeding the song bus, which feeds the speakers
  // through the volume.
  const volume = ctx.gains.find((g) => g.outputs.includes(ctx.destination));
  const bus = ctx.gains.find((g) => volume && g.outputs.includes(volume));
  const songGain = ctx.gains.filter((g) => bus && g.outputs.includes(bus)).at(-1);
  assert.ok(songGain);
  // At 1x no element is made: the slice comes from the one decoded copy.
  await clock.playFrame(3, 25);
  assert.equal(made, 0);
  assert.equal(ctx.song.wholeReads, 0, 'a step copies its slice only');
  assert.equal(ctx.sources.length, 1);
  assert.deepEqual(ctx.sources[0].outputs[0].outputs, [songGain], 'the slice joins the song at its gain');
  assert.equal(int16(ctx.sources[0].buffer?.getChannelData(0)[0] ?? Number.NaN), Math.floor((3 * 25 * 44100) / 1000));
  // At 4x the element plays into the same gain (through its own, for the
  // hand-overs), and a slice still comes from the decoded copy.
  clock.setRate(4);
  assert.equal(made, 1);
  const elementOut = ctx.elementSources[ctx.elementSources.length - 1].outputs;
  assert.equal(elementOut.length, 1);
  assert.equal(elementOut[0].kind, 'gain');
  assert.deepEqual(elementOut[0].outputs, [songGain]);
  await clock.playFrame(3, 25);
  assert.equal(ctx.sources.length, 2);
  const env = ctx.sources[1].outputs[0];
  assert.deepEqual(env.outputs, [songGain]);
  assert.equal(ctx.sources[1].playbackRate.value, 1);
  assert.equal(int16(ctx.sources[1].buffer?.getChannelData(0)[0] ?? Number.NaN), Math.floor((3 * 25 * 44100) / 1000));
  // Past the song's 2 s: the tail is silent.
  await clock.playFrame(80, 25);
  assert.equal(ctx.sources.length, 2);
  // Playing stops a slice; after dispose a step is silent.
  await clock.playFrame(5, 25);
  clock.play();
  assert.equal(ctx.sources[2].stopped.length, 1, 'play stops the frame sound');
  clock.pause();
  clock.dispose();
  await clock.playFrame(6, 25);
  assert.equal(ctx.sources.length, 3);
});

// ------------------------------------------------------------------ the stand-in player

test('the stand-in player pauses, then steps, and stops at the ends', () => {
  const p = new FakePlayer({ duration: 10 });
  try {
    p.play();
    p.stepFrame(1);
    const s = p.getState();
    assert.equal(s.playing, false);
    assert.ok(p.calls.includes('pause'));
    assert.equal(frameAt(s.time, s.stepMs, s.frameCount), 1);
    p.stepFrame(-1);
    assert.equal(p.getState().time, 0);
    p.stepFrame(-1);
    assert.equal(p.getState().time, 0);
    p.seek(10);
    p.stepFrame(1);
    close(p.getState().time, 9.975); // no frame after the last: its start
    p.stepFrame(1);
    close(p.getState().time, 9.975);
    p.stepFrame(-1);
    assert.equal(frameAt(p.getState().time, 25, 400), 398);
  } finally {
    p.dispose();
  }
});

// ------------------------------------------------------------------ buttons and readout

test('the step buttons are blocked while recording, and say so', () => {
  assert.match(frameStepBlocked({ recording: { active: true }, frameCount: 100 }) ?? '', /recording/);
  assert.equal(frameStepBlocked({ recording: { active: false }, frameCount: 100 }), undefined);
  assert.notEqual(frameStepBlocked({ recording: { active: false }, frameCount: 0 }), undefined);
});

test('the readout: as before while playing; to the millisecond with the frame when paused', () => {
  const base = { duration: 400, stepMs: 25, frameCount: 16000 };
  // The widest the readout gets, reserved playing and paused alike.
  const wide = { now: '6:40.000', frame: 'frame 16,000 of 16,000' };
  assert.deepEqual(clockReadout({ ...base, time: 125.375, playing: true }), { now: '2:05', total: '6:40', wide, label: '2:05 of 6:40' });
  assert.deepEqual(clockReadout({ ...base, time: 125.375, playing: false }), {
    now: '2:05.375',
    total: '6:40',
    frame: 'frame 5,016 of 16,000',
    wide,
    label: '2:05.375 of 6:40, frame 5,016 of 16,000',
  });
  assert.deepEqual(clockReadout({ duration: 3725.5, time: 12, playing: true, stepMs: 25, frameCount: 149_020 }).wide, {
    now: '1:02:05.500',
    frame: 'frame 149,020 of 149,020',
  });
  assert.equal(clockReadout({ ...base, time: 0, playing: false }).frame, 'frame 1 of 16,000');
  assert.equal(clockReadout({ ...base, time: 400, playing: false }).frame, 'frame 16,000 of 16,000');
  // Nothing open: no frame.
  assert.equal(clockReadout({ duration: 0, time: 0, playing: false, stepMs: 0, frameCount: 0 }).frame, undefined);
});

test('the millisecond clock prints every frame start exactly, past an hour too', () => {
  assert.equal(clockMillis(0), '0:00.000');
  assert.equal(clockMillis(0.05), '0:00.050');
  assert.equal(clockMillis(0.57), '0:00.570');
  assert.equal(clockMillis(59.999), '0:59.999');
  assert.equal(clockMillis(3725.5), '1:02:05.500');
  for (const stepMs of [25, 50]) {
    for (let f = 0; f < 200_000; f++) {
      const ms = f * stepMs;
      const want = `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
      const t = frameStart(f, stepMs, 1_000_000);
      if (ms < 3_600_000) assert.equal(clockMillis(t), want, `${stepMs} ms frame ${f}`);
    }
  }
});

test('frame numbers count from 1 with thousands separators', () => {
  assert.equal(grouped(1234567), '1,234,567');
  assert.equal(grouped(999), '999');
  assert.equal(frameText(0, 9), 'frame 1 of 9');
  assert.equal(frameText(1233, 1_000_000), 'frame 1,234 of 1,000,000');
});
