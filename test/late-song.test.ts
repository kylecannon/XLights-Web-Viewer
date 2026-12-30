// A show whose song is still being downloaded (src/web/player.ts loadPart,
// growSong; the demo's, from src/web/demo/song-feed.ts): it plays from what is
// here, takes more as it comes, runs its lights on in silence past the end of
// it, holds the meshes and a recording back until it is whole, and lets the
// download go with the show. The whole player runs here with its WebGL context
// lost, as in test/late-load.test.ts, on a stand-in AudioContext that keeps
// real time. How the sound itself changes over is test/clock.test.ts.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { openFseq } from '../src/core/fseq.ts';
import { dmxSkullShape, modelXml, rgbeffectsXml, singleLineShape } from '../src/core/show-writer.ts';
import { arrivingLine, arrivingNote, recordWait } from '../src/web/arriving.ts';
import { PARTIAL_CUT_S } from '../src/web/audio.ts';
import { forgetDownloads } from '../src/web/download.ts';
import { Player } from '../src/web/player.ts';
import type { PlayerState, SongFeed } from '../src/web/types.ts';
import { zstdBlockDecoder } from '../src/web/zstd.ts';
import { buildV2, memoryAccess } from './fixtures/make.ts';

const VP = { width: 800, height: 600 };
const BYTES = 100_000;
const SECONDS = 100; // 1,000 bytes a second

// ------------------------------------------------------------------ the page's side

const frames = new Map<number, (now: number) => void>();
let nextFrame = 1;
function frame(): void {
  const due = [...frames.values()];
  frames.clear();
  for (const f of due) f(performance.now());
}

const node = () => ({ connect: () => undefined, disconnect: () => undefined });
const param = () => ({ value: 1, setValueAtTime: () => undefined, cancelScheduledValues: () => undefined, setTargetAtTime: () => undefined, linearRampToValueAtTime: () => undefined });
interface Source {
  buffer: { duration: number };
  at: number;
  from: number;
  length: number;
  stopped: number;
}
let sources: Source[] = [];
let decodes: { bytes: number; ok: boolean }[] = [];
let decodable = (_bytes: number): boolean => true;

class Context {
  state = 'running';
  sampleRate = 48000;
  destination = node();
  get currentTime(): number {
    return performance.now() / 1000;
  }
  getOutputTimestamp() {
    return { contextTime: this.currentTime, performanceTime: performance.now() };
  }
  resume = async (): Promise<void> => undefined;
  createGain = () => ({ ...node(), gain: param(), context: this });
  createConstantSource = () => ({ ...node(), offset: param(), start: () => undefined, stop: () => undefined });
  createBufferSource() {
    const s: Source & Record<string, unknown> = {
      ...node(),
      buffer: { duration: 0 },
      at: 0,
      from: 0,
      length: Infinity,
      stopped: Infinity,
      onended: null,
      start: (at: number, from: number, length = Infinity) => void Object.assign(s, { at, from, length }),
      // A later stop takes the place of one not reached yet.
      stop: (at = this.currentTime) => void (s.stopped > this.currentTime && (s.stopped = at)),
    };
    sources.push(s);
    return s;
  }
  // 1,000 bytes a second, whatever they are.
  async decodeAudioData(b: ArrayBuffer) {
    const ok = decodable(b.byteLength);
    decodes.push({ bytes: b.byteLength, ok });
    if (!ok) throw new Error('Unable to decode audio data');
    const duration = b.byteLength / (BYTES / SECONDS);
    return { duration, length: duration * 48000, sampleRate: 48000, numberOfChannels: 2, copyFromChannel: () => undefined };
  }
}

let asked: string[] = [];
Object.assign(globalThis, {
  AudioContext: Context,
  ResizeObserver: class {
    observe(): void {}
    disconnect(): void {}
  },
  requestAnimationFrame: (f: (now: number) => void) => {
    frames.set(nextFrame, f);
    return nextFrame++;
  },
  cancelAnimationFrame: (id: number) => frames.delete(id),
  document: { hidden: false, visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined },
  createImageBitmap: async () => ({ width: 4, height: 4, close: () => undefined }),
  fetch: async (url: URL) => {
    asked.push(url.pathname.split('/').pop()!);
    return new Response(readFileSync(url));
  },
});

// The sound now: how many sources are heard, and where in the song.
function heard(): { n: number; at: number } {
  const t = performance.now() / 1000;
  const on = sources.filter((s) => t >= s.at && t < s.stopped && t < s.at + s.length && t < s.at + s.buffer.duration - s.from);
  return { n: on.length, at: on.length ? on[0].from + t - on[0].at : Number.NaN };
}

beforeEach(() => {
  forgetDownloads();
  sources = [];
  decodes = [];
  decodable = () => true;
  asked = [];
});

// A download the test moves along.
class Feed implements SongFeed {
  readonly total = BYTES;
  readonly seconds = SECONDS;
  got: number;
  state: SongFeed['state'] = 'loading';
  error = '';
  cancelled = 0;
  retried = 0;
  readonly listeners = new Set<() => void>();
  constructor(got: number) {
    this.got = got;
  }
  blob(): Blob {
    return new Blob([new Uint8Array(this.got)]);
  }
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  retry(): void {
    this.retried++;
    this.to(this.got, 'loading');
  }
  cancel(): void {
    this.cancelled++;
    if (this.state === 'loading') this.to(this.got, 'failed', 'it was stopped');
  }
  to(got: number, state: SongFeed['state'] = got === BYTES ? 'done' : 'loading', error = ''): void {
    Object.assign(this, { got, state, error });
    for (const fn of [...this.listeners]) fn();
  }
}

// ------------------------------------------------------------------ the show

function player(): Player {
  const canvas = {
    clientWidth: VP.width,
    clientHeight: VP.height,
    ...VP,
    style: {},
    getContext: () => ({ isContextLost: () => true }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    getBoundingClientRect: () => ({ left: 0, top: 0, ...VP }),
  };
  return new Player(canvas as unknown as HTMLCanvasElement);
}

async function load(p: Player, songFeed: SongFeed | undefined, more: { label?: string; skull?: boolean; audio?: Blob; reload?: boolean } = {}): Promise<boolean> {
  const label = more.label ?? 'A';
  const line = modelXml({ shape: singleLineShape(4, [-300, 0, 0], [300, 0, 0]), name: 'Path', xlId: 'x-Path', pixelSize: 4, startChannel: '1' });
  const skull = more.skull ? modelXml({ shape: dmxSkullShape([0, 200, 0], 400), name: 'Singer', xlId: 'x-Singer', pixelSize: 4, startChannel: '13' }) : [];
  const bytes = new Uint8Array(64);
  return p.load(
    {
      sequence: { name: `${label}.fseq`, size: 1 },
      fseq: await openFseq(memoryAccess(buildV2({ channelCount: 64, frames: Array.from({ length: SECONDS * 4 }, () => bytes), stepMs: 250 }).bytes), zstdBlockDecoder),
      rgbeffects: new Blob([rgbeffectsXml({ models: [...line, ...skull] }).replace('<xrgb>', '<xrgb><settings><LayoutMode3D value="1"/></settings>')]),
      networks: new Blob(['<Networks/>']),
      label,
      audio: more.audio,
      songFeed,
    },
    { reload: more.reload },
  );
}

async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 3000; i++) {
    if (done()) return;
    await new Promise((r) => setTimeout(r, 1));
    frame();
  }
  assert.fail(`never: ${what}`);
}
const some = (): Promise<void> => until(((n) => () => n-- === 0)(5), 'five frames');
const song = (p: Player): PlayerState['arriving'][number] | undefined => p.getState().arriving.find((a) => a.what === 'song');

// ------------------------------------------------------------------ tests

test('it opens on the start of its song and takes more as it comes, half as much again at a time, until it is whole', async () => {
  const feed = new Feed(8_000);
  const p = player();
  assert.equal(await load(p, feed), true);
  const s = p.getState();
  assert.deepEqual([s.status, s.hasAudio, s.duration, s.report?.notes], ['ready', true, SECONDS, []]);
  assert.deepEqual(s.arriving, [{ what: 'song', label: 'the song', got: 8_000, total: BYTES, state: 'loading' }]);
  assert.equal(arrivingLine(s.arriving)?.text, 'Downloading the song 8%');
  assert.equal(recordWait(s.arriving), 'Wait for the song to download (8%), then record.');
  p.play();
  await some();
  assert.equal(heard().n, 1);
  for (let got = 9_000; got < BYTES; got += 1_000) {
    feed.to(got);
    await new Promise((r) => setImmediate(r));
    assert.equal(song(p)?.got, got, 'told at each percent');
  }
  await some();
  assert.deepEqual(decodes.map((d) => d.bytes), [8_000, 12_000, 18_000, 27_000, 41_000, 62_000, 93_000]);
  assert.equal(heard().n, 1);
  feed.to(BYTES);
  await until(() => p.getState().arriving.length === 0, 'the whole song');
  assert.equal(decodes.at(-1)!.bytes, BYTES);
  assert.equal(feed.listeners.size, 0, 'done with it');
  assert.equal(p.getState().report, s.report);
  assert.ok(Math.abs(p.timeNow() - heard().at) < 0.03);
  await p.settled();
  p.dispose();
});

test('near the end of what is here it takes what there is, and past it the lights run in silence until the song is that far', async () => {
  const feed = new Feed(10_000);
  const p = player();
  await load(p, feed);
  p.play();
  feed.to(12_000); // not half as much again, and plenty is left
  await some();
  assert.equal(decodes.length, 1);
  p.seek(8);
  feed.to(12_500); // 2 s left
  await until(() => decodes.length === 2, 'more, sooner');
  await some();

  p.seek(40);
  await until(() => song(p)?.silent === true, 'said to be silent');
  assert.equal(heard().n, 0);
  assert.equal(arrivingLine(p.getState().arriving)?.text, 'The song is still downloading (12%). The lights play on without it.');
  assert.ok(p.getState().playing);
  const n = decodes.length;
  feed.to(19_000); // nowhere near 40 s, but half as much again
  feed.to(19_500);
  await some();
  assert.equal(decodes.length, n + 1);
  assert.equal(heard().n, 0);
  feed.to(60_000);
  await until(() => heard().n === 1, 'the song is back');
  await until(() => song(p)?.silent === undefined, 'said no more');
  assert.ok(Math.abs(p.timeNow() - heard().at) < 0.03 && p.timeNow() > 40 && p.timeNow() < 43, `${p.timeNow()} ${heard().at}`);
  // A paused show past what is here says it too, and stays where it is.
  p.pause();
  p.seek(90);
  await until(() => song(p)?.silent === true, 'silent, paused');
  feed.to(BYTES);
  await until(() => p.getState().arriving.length === 0, 'whole');
  assert.equal(p.timeNow(), 90);
  p.play();
  await until(() => heard().n === 1, 'heard at 90 s');
  assert.ok(heard().at >= 90 && heard().at < 91);
  p.dispose();
});

test('a connection that stalls, or is lost for good, still has all that came of the song played', async () => {
  for (const ends of ['stalled', 'lost'] as const) {
    sources = [];
    decodes = [];
    const feed = new Feed(10_000);
    const p = player();
    await load(p, feed);
    p.play();
    feed.to(14_300); // not half as much again, and the last piece to come
    if (ends === 'lost') feed.to(14_300, 'failed', 'the connection failed');
    await some();
    // Lost, there is nothing to wait for; stalled, the clock is given the rest
    // as it nears the end of what it has, with no word from the download.
    assert.equal(decodes.length, ends === 'lost' ? 2 : 1, ends);
    p.seek(9.6);
    await until(() => decodes.length === 2, `${ends}: the rest`);
    await until(() => p.timeNow() > 10.1, 'past the first part');
    assert.ok(heard().n === 1 && Math.abs(p.timeNow() - heard().at) < 0.03, `${ends}: heard at ${p.timeNow()}`);
    p.seek(13);
    await some();
    assert.deepEqual([heard().n, song(p)?.silent], [1, undefined], ends);
    p.seek(14.9);
    await until(() => song(p)?.silent === true, `${ends}: over`);
    await some();
    assert.equal(decodes.length, 2, `${ends}: not decoded over and over`);
    p.dispose();
  }
});

test('another speed waits for the song, and the line says so', async () => {
  const feed = new Feed(20_000);
  const p = player();
  await load(p, feed);
  p.play();
  p.setSpeed(2);
  assert.equal(arrivingLine(p.getState().arriving, p.getState().speed)?.text, 'Other speeds start when the song is here (20%).');
  p.dispose();
});

test('a Skull\'s meshes wait for the song, also for one that fails', async () => {
  for (const ends of ['done', 'failed'] as const) {
    asked = [];
    const feed = new Feed(20_000);
    const p = player();
    await load(p, feed, { skull: true });
    await some();
    assert.deepEqual(p.getState().arriving.map((a) => a.what), ['song', 'meshes']);
    assert.equal(arrivingLine(p.getState().arriving)?.text, 'Downloading the song 20%', 'one line at a time');
    assert.deepEqual(asked, []);
    if (ends === 'done') feed.to(BYTES);
    else feed.to(30_000, 'failed', 'HTTP 503');
    await until(() => asked.includes('SkullHead.mesh'), 'asked for the meshes');
    await until(() => !p.getState().arriving.some((a) => a.what === 'meshes'), 'the Skull is here');
    assert.equal(p.getState().arriving.length, ends === 'done' ? 0 : 1);
    p.dispose();
  }
});

test('a download that fails leaves the show playing what is here, and Try again goes on', async () => {
  const feed = new Feed(20_000);
  const p = player();
  await load(p, feed);
  p.play();
  feed.to(25_000, 'failed', 'no data for 20 seconds');
  assert.deepEqual(arrivingNote(song(p)!), { text: 'The rest of the song could not be downloaded (no data for 20 seconds). The lights play on without it.', action: 'Try again' });
  await p.settled();
  assert.equal(p.getState().playing, true);
  p.fetchAgain('song');
  assert.deepEqual([feed.retried, song(p)?.state], [1, 'loading']);
  feed.to(BYTES);
  await until(() => p.getState().arriving.length === 0, 'whole');
  p.dispose();
});

test('the download goes with the show: another show and dispose cancel it, the same show opened again keeps it', async () => {
  const feed = new Feed(20_000);
  const p = player();
  await load(p, feed);
  assert.equal(await load(p, feed, { reload: true }), true);
  assert.deepEqual([feed.cancelled, feed.listeners.size], [0, 1]);
  await load(p, undefined, { label: 'B' });
  assert.deepEqual([feed.cancelled, feed.listeners.size, p.getState().arriving], [1, 0, []]);

  const second = new Feed(20_000);
  await load(p, second);
  p.dispose();
  assert.deepEqual([second.cancelled, second.listeners.size], [1, 0]);
  second.to(BYTES); // nothing left to hear it
  await some();
});

test('a part this browser makes nothing of waits for all of the song, saying how far it is', async () => {
  for (const why of ['it does not decode', 'under 2 s of it does'] as const) {
    decodable = (n) => why !== 'it does not decode' || n === BYTES;
    const feed = new Feed(why === 'it does not decode' ? 20_000 : 1_500);
    const p = player();
    const said: (string | undefined)[] = [];
    p.subscribe((s) => said.push(s.message));
    const loading = load(p, feed);
    await until(() => feed.listeners.size > 0, 'waiting for the rest');
    feed.to(50_000);
    assert.equal(p.getState().status, 'loading');
    feed.to(BYTES);
    assert.equal(await loading, true);
    assert.ok(said.includes('Getting the song… 0.1 of 0.1 MB'), said.join());
    assert.deepEqual([p.getState().hasAudio, p.getState().arriving, p.getState().report?.notes], [true, [], []]);
    p.dispose();
  }
  // One that never comes: the show plays without it, and says why.
  decodable = () => false;
  const feed = new Feed(20_000);
  const p = player();
  const loading = load(p, feed);
  await until(() => feed.listeners.size > 0, 'waiting');
  feed.to(30_000, 'failed', 'HTTP 503');
  assert.equal(await loading, true);
  assert.deepEqual([p.getState().hasAudio, p.getState().report?.notes], [false, ['Could not download the song (HTTP 503); playing without audio.']]);
  p.dispose();
});

test('another load while one waits for its song ends the wait', async () => {
  decodable = (n) => n === BYTES;
  const feed = new Feed(20_000);
  const p = player();
  const waiting = load(p, feed);
  await until(() => feed.listeners.size > 0, 'waiting');
  assert.equal(await load(p, undefined, { label: 'B' }), true);
  feed.to(21_000);
  assert.equal(await waiting, false);
  assert.equal(p.getState().label, 'B');
  p.dispose();
});

test('all of it here and not to be decoded: what was heard plays on, and the note says so', async () => {
  decodable = (n) => n < BYTES;
  const feed = new Feed(20_000);
  const p = player();
  await load(p, feed);
  p.play();
  feed.to(BYTES);
  await until(() => song(p)?.state === 'failed', 'told');
  assert.match(song(p)!.error!, /^it could not be decoded: Unable to decode/);
  await some();
  assert.equal(decodes.length, 2, 'not tried over and over');
  assert.equal(heard().n, 1);
  decodable = () => true;
  p.fetchAgain('song');
  feed.to(BYTES);
  await until(() => p.getState().arriving.length === 0, 'whole');
  p.dispose();
});

test('a longer part that does not decode is tried once, and passed over for the next', async () => {
  decodable = (n) => n <= 10_000 || n === BYTES;
  const feed = new Feed(10_000);
  const p = player();
  await load(p, feed);
  p.play();
  p.seek(8); // near the end of what is here, so any more is wanted
  feed.to(12_500);
  await some();
  await some();
  assert.deepEqual(decodes.map((d) => [d.bytes, d.ok]), [[10_000, true], [12_500, false]]);
  assert.equal(p.getState().arriving[0].state, 'loading', 'nobody is told');
  feed.to(BYTES);
  await until(() => p.getState().arriving.length === 0, 'whole');
  assert.equal(heard().n, 1);
  p.dispose();
});

test('more that came while the rest of the show loaded is taken at once, and a song already whole is just a song', async () => {
  const feed = new Feed(20_000);
  const p = player();
  const loading = load(p, feed);
  // The bytes go on coming between the first decode and the first frame.
  await until(() => decodes.length === 1, 'decoded');
  feed.to(BYTES);
  await loading;
  await until(() => p.getState().arriving.length === 0, 'whole without another byte');
  p.dispose();

  const done = new Feed(BYTES);
  done.state = 'done';
  const q = player();
  await load(q, done);
  assert.deepEqual([q.getState().arriving, done.listeners.size], [[], 0]);
  q.play();
  await some();
  assert.ok(Math.abs(sources.at(-1)!.buffer.duration - SECONDS) < PARTIAL_CUT_S);
  q.dispose();
});
