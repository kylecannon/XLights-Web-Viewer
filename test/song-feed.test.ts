// The demo's song as it downloads (src/web/demo/song-feed.ts): how much of it
// the show waits for on connections of several speeds, and that the song then
// never runs out; a failure tried once more, then kept until Try again; a
// stall; and a cancel. What plays it is AudioClock.grow (test/clock.test.ts)
// and the player (test/late-song.test.ts).
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { EARLY_S, SongDownload } from '../src/web/demo/song-feed.ts';
import type { SongOptions } from '../src/web/demo/song-feed.ts';
import { SONG_BYTES, SONG_SECONDS } from '../src/web/demo/song.ts';
import { forgetDownloads } from '../src/web/download.ts';

const URL_ = new URL('https://viewer.example/assets/song.mp3');
const PER_SECOND = SONG_BYTES / SONG_SECONDS;
beforeEach(forgetDownloads);

// A server the test hands pieces through, one request at a time.
class Line {
  readonly caches: (string | undefined)[] = [];
  private to: ReadableStreamDefaultController<Uint8Array> | null = null;
  private answer: ((r: Response) => void) | null = null;
  private refuse: ((e: unknown) => void) | null = null;
  readonly fetcher = ((_url: URL, init: RequestInit): Promise<Response> => {
    this.caches.push(init.cache);
    return new Promise((resolve, reject) => {
      this.answer = resolve;
      this.refuse = reject;
      init.signal!.addEventListener('abort', () => {
        reject(init.signal!.reason);
        try {
          this.to?.error(init.signal!.reason);
        } catch {
          // over already
        }
      });
    });
  }) as unknown as typeof fetch;
  reply(status = 200): void {
    this.answer!(status === 200 ? new Response(new ReadableStream({ start: (c) => void (this.to = c) })) : new Response('', { status }));
  }
  drop(): void {
    this.refuse!(new TypeError('Failed to fetch'));
  }
  lose(): void {
    this.to!.error(new TypeError('network error'));
  }
  async send(bytes: number): Promise<void> {
    this.to!.enqueue(new Uint8Array(bytes).fill(7));
    await settle();
  }
  async end(): Promise<void> {
    this.to!.close();
    await settle();
  }
}

// The stream's own tasks run, and what they lead to.
const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};

function song(o: Partial<SongOptions> = {}): { line: Line; feed: SongDownload; clock: { ms: number } } {
  const line = new Line();
  const clock = { ms: 1000 };
  const feed = new SongDownload(URL_, { bytes: SONG_BYTES, seconds: SONG_SECONDS, fetcher: line.fetcher, now: () => clock.ms, retryMs: 5, ...o });
  return { line, feed, clock };
}

// The song at a steady rate, a piece every 200 ms: when it was enough, and
// how much there was.
async function at(mbit: number): Promise<{ startMs: number; startS: number; feed: SongDownload; doneMs: number }> {
  const { line, feed, clock } = song();
  line.reply();
  await settle();
  const begun = clock.ms;
  const piece = Math.round((mbit * 1e6) / 8 / 5);
  let startMs = Number.NaN;
  let startS = 0;
  while (feed.got < SONG_BYTES) {
    clock.ms += 200;
    await line.send(Math.min(piece, SONG_BYTES - feed.got));
    if (Number.isNaN(startMs) && feed.enough) {
      startMs = clock.ms - begun;
      startS = feed.got / PER_SECOND;
    }
  }
  const doneMs = clock.ms - begun;
  await line.end();
  assert.equal(feed.state, 'done');
  if (Number.isNaN(startMs)) startMs = doneMs;
  return { startMs, startS, feed, doneMs };
}

test('the show starts on 8 s of the song when it comes faster than it plays, and no later than it must when it does not', async () => {
  // Seconds of the song that come in a second, at 160 kbps: 0.4 Mbit/s is 2.5.
  for (const [mbit, most] of [
    [1.6, 1],
    [0.4, 3.6],
  ] as const) {
    const s = await at(mbit);
    assert.ok(s.startMs / 1000 <= most, `${mbit} Mbit/s: ${s.startMs} ms`);
    assert.ok(s.startS >= EARLY_S && s.startS < EARLY_S + 2.5, `${mbit} Mbit/s: ${s.startS} s of song`);
  }
  // Slower than it plays: enough first that it is all here as it is needed.
  const slow = await at(0.1);
  assert.ok(slow.startS > 45 && slow.startS < 60, `${slow.startS} s of song`);
  assert.ok(slow.startMs < slow.doneMs / 1.5);
  // From the start on, what is here stays ahead of the time that plays.
  for (const mbit of [0.1, 0.12, 0.16, 0.2, 0.4]) {
    const s = await at(mbit);
    const left = (s.doneMs - s.startMs) / 1000; // until all of it is here
    assert.ok(left <= SONG_SECONDS, `${mbit}: ${left}`);
    const rate = (mbit * 1e6) / 8 / PER_SECOND;
    for (let t = 0; t <= left; t++) assert.ok(s.startS + rate * t >= t, `${mbit} Mbit/s runs out ${t} s in`);
  }
});

test('a slow first stretch, shared with the rest of what the demo asks for, does not hold the start back', async () => {
  // 0.2 Mbit/s, of which the song gets a quarter for its first 10 s.
  const { line, feed, clock } = song();
  line.reply();
  await settle();
  const begun = clock.ms;
  while (!feed.enough) {
    clock.ms += 200;
    await line.send(Math.round((200_000 / 8 / 5) * (clock.ms - begun <= 10_000 ? 0.25 : 1)));
  }
  const s = (clock.ms - begun) / 1000;
  // 29 s when the rate is taken from the first piece on.
  assert.ok(s > 10 && s < 21, `${s} s`);
  // A connection that has slowed down is judged by what it does now.
  const before = feed.needed;
  for (let i = 0; i < 60; i++) {
    clock.ms += 200;
    await line.send(1500);
  }
  assert.ok(feed.needed > before * 1.5, `${feed.needed} after ${before}`);
  clock.ms += 13_000;
  assert.equal(feed.needed, SONG_BYTES, 'nothing for 13 s: no rate to count on');
  feed.cancel();
});

test('a connection that comes in bursts is not judged by one of them', async () => {
  // 1 Mbit/s for 1 s in 6, just over what the song plays at, of which the song
  // gets a quarter for its first 10 s.
  const { line, feed, clock } = song();
  line.reply();
  await settle();
  const begun = clock.ms;
  let startMs = Number.NaN;
  let least = Infinity; // seconds of song ahead of the time that plays
  while (feed.got < SONG_BYTES) {
    clock.ms += 200;
    const s = (clock.ms - begun) / 1000;
    if (s % 6 < 1) await line.send(Math.min(SONG_BYTES - feed.got, Math.round((1e6 / 8 / 5) * (s <= 10 ? 0.25 : 1))));
    if (Number.isNaN(startMs) && feed.enough) startMs = clock.ms;
    if (!Number.isNaN(startMs)) least = Math.min(least, feed.got / PER_SECOND - (clock.ms - startMs) / 1000);
  }
  assert.ok(least > EARLY_S, `${least} s ahead at the least, started after ${(startMs - begun) / 1000} s`);
  await line.end();
});

test('all of it at once, as on a fast connection, is the whole song and no rate to guess from', async () => {
  const { line, feed } = song();
  let ready = false;
  void feed.ready().then(() => (ready = true));
  line.reply();
  await settle();
  await line.send(400_000);
  assert.deepEqual([feed.enough, feed.needed, ready], [false, SONG_BYTES, false], 'one piece says nothing of the rate');
  await line.send(SONG_BYTES - 400_000);
  await line.end();
  assert.deepEqual([feed.state, feed.enough, ready, feed.blob().size, feed.blob().type], ['done', true, true, SONG_BYTES, 'audio/mpeg']);
  assert.equal(feed.blob(), feed.blob(), 'held once');
  await feed.finished();
  assert.deepEqual(line.caches, ['default']);
});

test('it tells of each piece, and gives what is here at any moment', async () => {
  const { line, feed } = song();
  const seen: number[] = [];
  const off = feed.subscribe(() => seen.push(feed.got));
  line.reply();
  await settle();
  for (const n of [10, 20, 30]) await line.send(n);
  assert.deepEqual(seen, [10, 30, 60]);
  assert.deepEqual([...new Uint8Array(await feed.blob().arrayBuffer())], new Array(60).fill(7));
  off();
  await line.send(5);
  assert.equal(seen.length, 3);
  feed.cancel();
});

test('a connection lost is tried again by itself, once, from the start, and what came stays', async () => {
  const { line, feed } = song();
  const states: string[] = [];
  feed.subscribe(() => states.push(feed.state));
  line.reply();
  await settle();
  await line.send(1_000_000);
  line.lose();
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual([feed.state, feed.got, line.caches], ['loading', 1_000_000, ['default', 'reload']]);
  line.reply();
  await settle();
  await line.send(600_000);
  assert.equal(feed.got, 1_000_000, 'never less than before');
  await line.send(SONG_BYTES - 600_000);
  await line.end();
  assert.equal(feed.state, 'done');
  assert.ok(!states.includes('failed'), 'nobody was told');
});

test('failing twice, it says why and keeps what came until Try again', async () => {
  const { line, feed } = song();
  const ready = feed.ready();
  const finished = feed.finished();
  line.reply(503);
  await new Promise((r) => setTimeout(r, 15));
  line.drop();
  await assert.rejects(ready, /^Error: its song did not load \(the connection failed\)$/);
  await assert.rejects(finished, /its song did not load/);
  await assert.rejects(feed.ready(), /its song did not load/, 'asked after');
  assert.deepEqual([feed.state, feed.error, feed.enough], ['failed', 'the connection failed', false]);
  feed.retry();
  feed.retry(); // already at it
  assert.deepEqual([feed.state, feed.error, line.caches.length], ['loading', '', 3]);
  line.reply();
  await settle();
  await line.send(SONG_BYTES);
  await line.end();
  assert.equal(feed.state, 'done');
  // One the player could not decode is asked of the server again.
  feed.retry();
  assert.deepEqual([feed.state, feed.got, line.caches.at(-1)], ['loading', 0, 'reload']);
  feed.cancel();
});

test('nothing coming is a failure too; a cancel stops it at once and is not one to try again by itself', async () => {
  const stuck = song({ stallMs: 20 });
  stuck.line.reply();
  await settle();
  await stuck.line.send(100);
  await new Promise((r) => setTimeout(r, 60)); // the first try, and its retry with no answer
  assert.deepEqual([stuck.feed.state, stuck.feed.error, stuck.line.caches.length], ['failed', 'no data for 0 seconds', 2]);

  const { line, feed } = song();
  line.reply();
  await settle();
  await line.send(100);
  let told = 0;
  feed.subscribe(() => told++);
  feed.cancel();
  feed.cancel();
  assert.deepEqual([feed.state, told], ['failed', 1]);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([line.caches.length, told], [1, 1]);
});
