// TailClock (src/web/audio.ts) against a fake song clock, and the show-folder
// path candidates of src/web/player.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Clock } from '../src/web/audio.ts';
import { TailClock } from '../src/web/audio.ts';
import { showPathCandidates, startCameras } from '../src/web/player.ts';
import { cameraMatrices } from '../src/web/camera.ts';
import type { LayoutCamera } from '../src/core/layout.ts';
import type { ModelInfo } from '../src/web/types.ts';

// A song clock that behaves like AudioClock: seek clamps to the song, play from
// the end rewinds to 0, and the song stops by itself at its end.
class FakeSong implements Clock {
  plays = 0;
  seeks: number[] = [];
  rate = 1;
  private isPlaying = false;
  private offset = 0;
  private startMs = 0;
  private readonly length: number;
  private readonly now: () => number;

  constructor(length: number, now: () => number) {
    this.length = length;
    this.now = now;
  }

  async load(): Promise<void> {}

  play(): void {
    if (this.isPlaying) return;
    if (this.offset >= this.length) this.offset = 0;
    this.plays++;
    this.startMs = this.now();
    this.isPlaying = true;
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.offset = this.time;
    this.isPlaying = false;
  }

  seek(s: number): void {
    this.seeks.push(s);
    const t = Math.min(Math.max(s, 0), this.length);
    this.offset = t;
    this.startMs = this.now();
  }

  setRate(r: number): void {
    if (this.isPlaying) {
      this.offset = this.time;
      this.startMs = this.now();
    }
    this.rate = r;
  }

  get time(): number {
    if (!this.isPlaying) return this.offset;
    const t = this.offset + ((this.now() - this.startMs) / 1000) * this.rate;
    if (t >= this.length) {
      this.isPlaying = false;
      this.offset = this.length;
      return this.length;
    }
    return t;
  }

  get duration(): number {
    return this.length;
  }

  get playing(): boolean {
    if (this.isPlaying) void this.time;
    return this.isPlaying;
  }
}

function rig(song: number, total: number): { clock: TailClock; s: FakeSong; advance: (sec: number) => void } {
  let ms = 1000;
  const now = (): number => ms;
  const s = new FakeSong(song, now);
  const clock = new TailClock(s, total, now);
  return { clock, s, advance: (sec) => (ms += sec * 1000) };
}

const close = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('TailClock: duration is the longer of song and sequence', () => {
  assert.equal(rig(397.6, 403).clock.duration, 403);
  assert.equal(rig(410, 403).clock.duration, 410);
});

test('TailClock: plays through the song end into the tail and stops at the end', () => {
  const { clock, s, advance } = rig(10, 13);
  clock.seek(9);
  clock.play();
  advance(0.5);
  close(clock.time, 9.5);
  advance(0.7); // the song ends at 10
  close(clock.time, 10);
  assert.equal(clock.playing, true);
  advance(1.5);
  close(clock.time, 11.5);
  assert.equal(s.plays, 1, 'the song is not replayed in the tail');
  advance(5);
  close(clock.time, 13);
  assert.equal(clock.playing, false);
  close(clock.time, 13);
});

test('TailClock: time never goes backwards across the hand-over', () => {
  const { clock, advance } = rig(10, 13);
  clock.seek(9.9);
  clock.play();
  let last = clock.time;
  for (let i = 0; i < 40; i++) {
    advance(0.01);
    const t = clock.time;
    assert.ok(t >= last, `${t} < ${last}`);
    last = t;
  }
  assert.ok(last > 10);
});

test('TailClock: seek into the tail while playing pauses the song and runs the timer', () => {
  const { clock, s, advance } = rig(10, 13);
  clock.play();
  advance(1);
  clock.seek(12);
  assert.equal(s.playing, false);
  close(clock.time, 12);
  advance(0.5);
  close(clock.time, 12.5);
  assert.ok(!s.seeks.some((x) => x >= 10), 'the song is never seeked past its end');
});

test('TailClock: seek from the tail back into the song while playing restarts the song', () => {
  const { clock, s, advance } = rig(10, 13);
  clock.seek(11);
  clock.play();
  assert.equal(s.plays, 0);
  advance(0.5);
  clock.seek(4);
  assert.equal(s.playing, true);
  assert.equal(s.plays, 1);
  advance(1);
  close(clock.time, 5);
});

test('TailClock: pause and play in the tail', () => {
  const { clock, s, advance } = rig(10, 13);
  clock.seek(11);
  clock.play();
  advance(1);
  clock.pause();
  close(clock.time, 12);
  advance(5);
  close(clock.time, 12);
  clock.play();
  advance(0.25);
  close(clock.time, 12.25);
  assert.equal(s.plays, 0);
});

test('TailClock: a song that stops short of its end pauses the clock there, not the tail', () => {
  for (const total of [13, 10]) {
    const { clock, s, advance } = rig(10, total);
    clock.seek(2);
    clock.play();
    advance(1);
    s.pause(); // the song stopped by itself: a refused play, or a media key
    close(clock.time, 3);
    assert.equal(clock.playing, false);
    advance(2);
    close(clock.time, 3);
    clock.play();
    advance(1);
    close(clock.time, 4);
    assert.equal(clock.playing, true);
  }
});

test('TailClock: pause and play in the song', () => {
  const { clock, s, advance } = rig(10, 13);
  clock.seek(2);
  clock.play();
  advance(1);
  clock.pause();
  close(clock.time, 3);
  assert.equal(s.playing, false);
  advance(2);
  clock.play();
  advance(1);
  close(clock.time, 4);
});

test('TailClock: seek while paused on either side keeps it paused', () => {
  const { clock, s, advance } = rig(10, 13);
  clock.seek(12);
  advance(1);
  close(clock.time, 12);
  clock.seek(3);
  advance(1);
  close(clock.time, 3);
  assert.equal(clock.playing, false);
  assert.equal(s.playing, false);
  clock.seek(99);
  close(clock.time, 13);
  clock.seek(-5);
  close(clock.time, 0);
});

test('TailClock: play at the end starts again from 0', () => {
  const { clock, s, advance } = rig(10, 13);
  clock.seek(13);
  clock.play();
  assert.equal(s.playing, true);
  advance(1);
  close(clock.time, 1);
});

test('TailClock: a song longer than the sequence stops with the song', () => {
  const { clock, advance } = rig(10, 8);
  clock.seek(9.5);
  clock.play();
  advance(1);
  close(clock.time, 10);
  assert.equal(clock.playing, false);
});

test('TailClock: the song and the tail run at the speed set', () => {
  const { clock, s, advance } = rig(10, 13);
  clock.setRate(2);
  assert.equal(s.rate, 2, 'the song is told the speed');
  clock.seek(8);
  clock.play();
  advance(0.5);
  close(clock.time, 9);
  advance(0.75); // the song ends at 10, half a second in
  close(clock.time, 10);
  assert.equal(clock.playing, true);
  advance(0.5);
  close(clock.time, 11); // the tail counts at 2x
  advance(5);
  close(clock.time, 13);
  assert.equal(clock.playing, false);
});

test('TailClock: a speed change in the tail keeps the time continuous', () => {
  const { clock, s, advance } = rig(10, 20);
  clock.seek(11);
  clock.play();
  advance(1);
  close(clock.time, 12);
  clock.setRate(0.25);
  close(clock.time, 12);
  advance(2);
  close(clock.time, 12.5);
  clock.setRate(4);
  advance(1);
  close(clock.time, 16.5);
  assert.equal(s.rate, 4);
  assert.equal(s.plays, 0);
  // Paused, a speed change moves nothing.
  clock.pause();
  clock.setRate(1);
  advance(3);
  close(clock.time, 16.5);
  assert.equal(clock.rate, 1);
});

test('TailClock: a speed change in the song passes to the song and keeps the time', () => {
  const { clock, s, advance } = rig(10, 13);
  clock.play();
  advance(2);
  clock.setRate(3);
  close(clock.time, 2);
  advance(2); // 2 + 6 = 8
  close(clock.time, 8);
  advance(1); // the song has ended at 10: the tail takes over from there
  close(clock.time, 10);
  advance(1 / 3);
  close(clock.time, 11);
  assert.equal(s.rate, 3);
});

test('showPathCandidates: relative paths first, then trailing parts, longest first', () => {
  assert.deepEqual(showPathCandidates('meshes/house.obj'), ['meshes/house.obj', 'house.obj']);
  assert.deepEqual(showPathCandidates('/a/b/c/show/meshes/house.obj'), [
    'b/c/show/meshes/house.obj',
    'c/show/meshes/house.obj',
    'show/meshes/house.obj',
    'meshes/house.obj',
    'house.obj',
  ]);
  assert.deepEqual(showPathCandidates('C:\\Shows\\Mine\\song.mp3'), ['Shows/Mine/song.mp3', 'Mine/song.mp3', 'song.mp3']);
  assert.deepEqual(showPathCandidates('song.mp3'), ['song.mp3']);
  assert.deepEqual(showPathCandidates(''), []);
});

function cam(name: string, is3d: boolean): LayoutCamera {
  return {
    name, is3d, posX: 0, posY: 0, posZ: 0, angleX: 20, angleY: 5, angleZ: 0, distance: -2000, zoom: 1,
    panX: 0, panY: 0, panZ: 0, zoomCorrX: 0, zoomCorrY: 0,
  };
}

function model(name: string, nodeCount: number, min: [number, number, number], max: [number, number, number]): ModelInfo {
  return { name, displayAs: 'Single Line', nodeCount, bboxMin: min, bboxMax: max };
}

test('startCameras: the first saved 3D camera, in layout order', () => {
  const r = startCameras([cam('flat', false), cam('a', true), cam('b', true)], [], { width: 1280, height: 720 });
  assert.deepEqual(r.list.map((c) => c.name), ['flat', 'a', 'b', 'Default']);
  assert.equal(r.index, 1);
});

test('startCameras: with no saved 3D camera, a camera framing every model with lights, before the default', () => {
  const models = [
    model('left', 50, [-900, 0, -100], [-300, 400, 100]),
    model('right', 50, [200, 50, -50], [1100, 600, 300]),
    model('empty', 0, [0, 0, 0], [0, 0, 0]), // no lights: its box at the origin is ignored
  ];
  const vp = { width: 1280, height: 720 };
  const r = startCameras([cam('flat', false)], models, vp);
  assert.deepEqual(r.list.map((c) => c.name), ['flat', 'All models', 'Default']);
  assert.equal(r.index, 1);
  // Every corner of the union box projects on screen through the renderer's matrices.
  const { view, proj } = cameraMatrices(r.list[r.index], vp.width, vp.height);
  const mul = (m: Float64Array, v: number[]): number[] =>
    [0, 1, 2, 3].map((i) => m[i] * v[0] + m[4 + i] * v[1] + m[8 + i] * v[2] + m[12 + i] * v[3]);
  let sx = 0;
  let sy = 0;
  for (const x of [-900, 1100]) for (const y of [0, 600]) for (const z of [-100, 300]) {
    const c = mul(proj, mul(view, [x, y, z, 1]));
    assert.ok(c[3] > 0, 'in front of the camera');
    const nx = c[0] / c[3];
    const ny = c[1] / c[3];
    assert.ok(Math.abs(nx) <= 1 && Math.abs(ny) <= 1, `corner ${x},${y},${z} at ${nx.toFixed(3)},${ny.toFixed(3)}`);
    sx += nx;
    sy += ny;
  }
  assert.ok(Math.abs(sx / 8) < 0.2 && Math.abs(sy / 8) < 0.2, 'the box sits near the middle');
});

test('startCameras: no saved camera and no lights starts on the default', () => {
  const r = startCameras([], [model('empty', 0, [0, 0, 0], [0, 0, 0])], { width: 800, height: 600 });
  assert.deepEqual(r.list.map((c) => c.name), ['Default']);
  assert.equal(r.index, 0);
});
