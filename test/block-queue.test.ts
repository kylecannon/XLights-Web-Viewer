// A sequence's blocks decoded in a web worker (src/web/block-queue.ts,
// src/web/block-worker.ts): the frames are the ones the page decodes, byte for
// byte; one block is at the worker at a time and one no longer needed is never
// sent; and the page decodes for itself while the worker starts, where none
// can start, and when one dies. The worker is the real script on a Node
// thread; the browser runs it under the site's policy in e2e/preview.spec.ts.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker as Thread } from 'node:worker_threads';
import { openFseq, ReadAbandoned } from '../src/core/fseq.ts';
import type { FseqFile, QueuedDecoder } from '../src/core/fseq.ts';
import { BlockQueue, decodeInWorker, WORTH_SENDING } from '../src/web/block-queue.ts';
import type { BlockJob, BlockReply } from '../src/web/block-queue.ts';
import { FrameCache } from '../src/web/frames.ts';
import { pageDecoder, zstdBlockDecoder } from '../src/web/zstd.ts';
import { buildV2, makeFrames, memoryAccess } from './fixtures/make.ts';

// block-worker.ts on a Node thread, with a browser worker's face.
const SHIM = `
import { parentPort, workerData } from 'node:worker_threads';
const self = { onmessage: null, onmessageerror: null, postMessage: (m, transfer) => parentPort.postMessage(m, transfer) };
globalThis.self = self;
parentPort.on('message', (data) => (data === 'unreadable' ? self.onmessageerror?.({ data: null }) : self.onmessage({ data })));
await import(workerData);
`;
class PageWorker {
  static made: PageWorker[] = [];
  onmessage: ((e: { data: BlockReply }) => void) | null = null;
  onerror: ((e: { preventDefault(): void }) => void) | null = null;
  onmessageerror: ((e: { preventDefault(): void }) => void) | null = null;
  readonly jobs: BlockJob[] = [];
  readonly sent: number[] = []; // jobs not answered yet, as each is sent
  answered = 0;
  ended = false;
  private readonly thread: Thread;
  constructor() {
    PageWorker.made.push(this);
    this.thread = new Thread(new URL(`data:text/javascript,${encodeURIComponent(SHIM)}`), { workerData: new URL('../src/web/block-worker.ts', import.meta.url).href });
    this.thread.on('message', (data: BlockReply) => {
      if (data !== 'ready') this.answered++;
      this.onmessage?.({ data });
    });
    this.thread.on('error', () => this.onerror?.({ preventDefault: () => undefined }));
  }
  postMessage(job: BlockJob | 'unreadable'): void {
    if (job !== 'unreadable') {
      this.jobs.push(job);
      this.sent.push(this.jobs.length - this.answered);
    }
    this.thread.postMessage(job);
  }
  terminate(): void {
    this.ended = true;
    void this.thread.terminate();
  }
}

const pageWorker = (): Worker => new PageWorker() as unknown as Worker;

afterEach(() => {
  for (const w of PageWorker.made) if (!w.ended) w.terminate();
  PageWorker.made = [];
});

const CHANNELS = 70_000;
const PER_BLOCK = 4;
const FRAMES = makeFrames(24, CHANNELS, 31);
const file = (compression: 'zstd' | 'zlib'): Uint8Array =>
  buildV2({ minor: 2, channelCount: CHANNELS, frames: FRAMES, compression, blockFrames: FRAMES.flatMap((_, i) => (i % PER_BLOCK === 0 ? [PER_BLOCK] : [])) }).bytes;
const open = (decoder: QueuedDecoder, compression: 'zstd' | 'zlib' = 'zstd'): Promise<FseqFile> => openFseq(memoryAccess(file(compression)), decoder, { cacheBytes: 1 });
const same = (got: Uint8Array, want: Uint8Array, about: string): void => assert.ok(Buffer.compare(got, want) === 0, about);
assert.ok(CHANNELS * PER_BLOCK >= WORTH_SENDING);

// A queue whose worker has said it is ready.
async function ready(make: () => Worker = pageWorker): Promise<BlockQueue> {
  const q = new BlockQueue(make);
  same(await (await open(q)).readFrame(0), FRAMES[0], 'the first block, while the worker starts');
  while (q.state === 'starting') await new Promise((r) => setTimeout(r, 1));
  return q;
}

test('every frame of a zstd and a zlib sequence comes back from the worker as it was stored, one block at a time', async () => {
  const q = await ready();
  assert.equal(q.state, 'up');
  for (const compression of ['zstd', 'zlib'] as const) {
    const f = await open(q, compression);
    const w = PageWorker.made[0];
    const before = w.jobs.length;
    const got = await Promise.all(FRAMES.map((_, n) => f.readFrame(n)));
    got.forEach((g, n) => same(g, FRAMES[n], `${compression} frame ${n}`));
    assert.equal(w.jobs.length - before, FRAMES.length / PER_BLOCK, `${compression}: every block went to the worker, once`);
  }
  assert.equal(PageWorker.made.length, 1, 'one worker for every file');
  assert.ok(PageWorker.made[0].sent.every((n) => n === 1), 'one at a time');
});

test('the page\'s sequences go to one worker from the next block on, and a decoder of the caller\'s own is the one used', { timeout: 10_000 }, async (t) => {
  const page = globalThis as { Worker?: unknown };
  const { Worker: had } = page;
  const alone = pageDecoder.decode;
  t.after(() => {
    page.Worker = had;
    pageDecoder.decode = alone;
  });
  page.Worker = PageWorker;
  const opened = await open(pageDecoder);
  same(await opened.readFrame(0), FRAMES[0], 'in the page');
  assert.equal(PageWorker.made.length, 0);
  await assert.rejects(opened.readFrame(4, () => false), ReadAbandoned, 'asked in the page too');
  decodeInWorker();
  same(await opened.readFrame(4), FRAMES[4], 'while the worker starts');
  const [w] = PageWorker.made;
  for (let n = 8; !w.jobs.length; n = n === 8 ? 12 : 8) {
    await new Promise((r) => setTimeout(r, 1));
    same(await opened.readFrame(n), FRAMES[n], `frame ${n} of the file already open`);
  }
  decodeInWorker();
  const before = w.jobs.length;
  same(await (await open(pageDecoder)).readFrame(0), FRAMES[0], 'a file opened later');
  assert.equal(w.jobs.length, before + 1);
  assert.equal(PageWorker.made.length, 1, 'asked for twice, one worker');

  let own = 0;
  const f = await openFseq(memoryAccess(file('zstd')), (compressed, rawSize, kind) => {
    own++;
    return zstdBlockDecoder(compressed, rawSize, kind);
  });
  same(await f.readFrame(0), FRAMES[0], 'its own decoder');
  assert.equal(own, 1);
  assert.equal(w.jobs.length, before + 1, 'and not the worker');
});

test('a damaged block fails with the page\'s own words, and the next one decodes', async () => {
  const q = await ready();
  const bytes = file('zstd');
  const whole = await openFseq(memoryAccess(bytes), zstdBlockDecoder);
  assert.ok(whole.info.frameCount === FRAMES.length);
  // The second block's magic number.
  const magic = [0x28, 0xb5, 0x2f, 0xfd];
  const at = [...Array(bytes.length - 4).keys()].filter((i) => magic.every((m, k) => bytes[i + k] === m))[1];
  const bad = bytes.slice();
  bad[at] ^= 0xff;
  const f = await openFseq(memoryAccess(bad), q);
  const there = await f.readFrame(5).then(() => 'no error', (err: Error) => err.message);
  const here = await (await openFseq(memoryAccess(bad), zstdBlockDecoder)).readFrame(5).then(() => 'no error', (err: Error) => err.message);
  assert.notEqual(here, 'no error');
  assert.equal(there, here);
  same(await f.readFrame(9), FRAMES[9], 'the block after it');
});

// The timeline dragged from end to end and back, as the player drives it: a
// tick every 8 ms gets the frame under the pointer, and draws the nearest one
// read when that is nearer than the one on screen. A block of 40 frames is a
// second of show and takes the worker TURN ms, so the pointer passes several
// while one decodes.
const TURN = 120;
const DRAGGED = 800;
const DRAGGED_CHANNELS = 6_700;
const draggedFile = ((frames: Uint8Array[]) =>
  buildV2({ minor: 2, stepMs: 25, channelCount: DRAGGED_CHANNELS, frames, compression: 'zlib', blockFrames: Array.from({ length: DRAGGED / 40 }, () => 40) }).bytes)(
  Array.from({ length: DRAGGED }, () => new Uint8Array(DRAGGED_CHANNELS)),
);

async function drag(roundTrip: number): Promise<{ longestGap: number; settled: number }> {
  let now = 0;
  let job: BlockJob | null = null;
  let since = 0;
  const w = {
    onmessage: null as ((e: { data: BlockReply }) => void) | null,
    onerror: null,
    terminate: () => undefined,
    postMessage(j: BlockJob): void {
      job = j;
      since = now;
    },
  };
  const q = new BlockQueue(() => w as unknown as Worker);
  const f = await openFseq(memoryAccess(draggedFile), q, { cacheBytes: 1 });
  await f.readFrame(0);
  w.onmessage?.({ data: 'ready' });
  const cache = new FrameCache(f, 24, 8, () => now);
  let want = 0;
  let shown = 0;
  let shownAt = 0;
  let longestGap = 0;
  const tick = async (): Promise<void> => {
    now += 8;
    if (job && now - since >= TURN) {
      const bytes = new Uint8Array(job.rawSize);
      job = null;
      w.onmessage?.({ data: { bytes } });
    }
    await new Promise((r) => setImmediate(r));
    const near = cache.get(want) ? { frame: want } : cache.nearest(want);
    if (near && Math.abs(near.frame - want) < Math.abs(shown - want)) {
      shown = near.frame;
      longestGap = Math.max(longestGap, now - shownAt);
      shownAt = now;
    }
  };
  while (now < 8000) {
    const p = (now % roundTrip) / roundTrip;
    want = Math.floor((p < 0.5 ? p * 2 : 2 - p * 2) * (DRAGGED - 1));
    await tick();
  }
  const letGo = now;
  while (shown !== want && now < letGo + 10_000) await tick();
  return { longestGap, settled: now - letGo };
}

test('a drag past more blocks than the worker can decode shows frames near the pointer, and the right one soon after it stops', async () => {
  for (const roundTrip of [1300, 2000, 4000]) {
    const { longestGap, settled } = await drag(roundTrip);
    const at = `end to end and back in ${roundTrip} ms`;
    // The block at the worker, one still near the pointer and the right one;
    // where the pointer turns, one more that is no nearer than the screen's.
    assert.ok(settled <= 3 * TURN + 16, `${at}: the right frame ${settled} ms after letting go`);
    assert.ok(longestGap <= 4 * TURN, `${at}: ${longestGap} ms without a new frame`);
  }
});

test('at each turn every block that waits is asked, newest first; one nobody needs is never sent, and the oldest of the rest goes', async () => {
  const q = await ready();
  const w = PageWorker.made[0];
  const before = w.jobs.length;
  const f = await open(q);
  const asked: string[] = [];
  let seek = false;
  const read = (n: number, still: () => boolean): Promise<Uint8Array> =>
    f.readFrame(n, () => {
      asked.push(`${n} with ${w.jobs.length - before} sent`);
      return still();
    });
  // Four wait behind the first; a seek leaves two of them behind while it decodes.
  const first = read(4, () => true);
  const left = [8, 12].map((n) => assert.rejects(read(n, () => !seek), ReadAbandoned, `frame ${n}`));
  const last = read(16, () => true);
  const later = read(20, () => true);
  while (w.jobs.length === before) await new Promise((r) => setImmediate(r));
  assert.deepEqual(asked, ['4 with 0 sent'], 'the ones waiting are not asked yet');
  seek = true;
  await Promise.all(left);
  same(await first, FRAMES[4], 'the one at the worker');
  same(await last, FRAMES[16], 'the oldest still wanted');
  same(await later, FRAMES[20], 'the newest');
  assert.deepEqual(asked, ['4 with 0 sent', '20 with 1 sent', '16 with 1 sent', '12 with 1 sent', '8 with 1 sent', '20 with 2 sent']);
  assert.equal(w.jobs.length - before, 3);
  // Not held against it: asked for again, it decodes.
  same(await f.readFrame(8), FRAMES[8], 'the block given up');
});

test('small blocks stay in the page and start no worker', async () => {
  let made = 0;
  const q = new BlockQueue(() => {
    made++;
    return pageWorker();
  });
  const small = makeFrames(6, 3000, 2);
  const f = await openFseq(memoryAccess(buildV2({ channelCount: 3000, frames: small, compression: 'zstd', blockFrames: [3, 3] }).bytes), q);
  for (const [n, want] of small.entries()) same(await f.readFrame(n), want, `frame ${n}`);
  await assert.rejects(
    (await openFseq(memoryAccess(buildV2({ channelCount: 3000, frames: small, compression: 'zstd', blockFrames: [3, 3] }).bytes), q)).readFrame(0, () => false),
    ReadAbandoned,
    'asked in the page too',
  );
  assert.equal(made, 0);
});

test('while the worker starts, and where none can, the page decodes', async () => {
  // Never answers; its script is gone; the browser starts none.
  const silent = { onmessage: null, onerror: null as ((e: { preventDefault(): void }) => void) | null, ended: false, terminate(): void { this.ended = true; }, postMessage: () => assert.fail('nothing is sent before it is ready') };
  for (const fate of ['silent', 'gone', 'throws'] as const) {
    let made = 0;
    silent.ended = false;
    const q = new BlockQueue(() => {
      made++;
      if (fate === 'throws') throw new Error('no workers here');
      if (fate === 'gone') setTimeout(() => silent.onerror?.({ preventDefault: () => undefined }), 1);
      return silent as unknown as Worker;
    });
    const f = await open(q);
    for (let n = 0; n < FRAMES.length; n += 3) {
      same(await f.readFrame(n), FRAMES[n], `${fate}: frame ${n}`);
      await new Promise((r) => setTimeout(r, 1));
    }
    assert.equal(made, 1, `${fate}: not started again`);
    assert.equal(q.state, fate === 'silent' ? 'starting' : 'none');
    assert.equal(silent.ended, fate === 'gone');
  }
});

// How a block can fail to reach the worker or come back: the worker dies at it;
// the page has no memory for the copy it is sent as; the worker, or the page
// with the answer, cannot read what it was sent.
const LOST: Record<string, (w: PageWorker, send: PageWorker['postMessage']) => void> = {
  'dies at work': (w) => setTimeout(() => w.onerror?.({ preventDefault: () => undefined }), 1),
  'cannot be sent a block': () => {
    throw new DOMException('out of memory', 'DataCloneError');
  },
  'cannot read a block': (w, send) => send.call(w, 'unreadable'),
  'answers what the page cannot read': (w) => setTimeout(() => w.onmessageerror?.({ preventDefault: () => undefined }), 1),
};
for (const [fate, lose] of Object.entries(LOST)) {
  test(`a worker that ${fate} loses nothing: the page decodes what it had and what waited`, { timeout: 10_000 }, async () => {
    const q = await ready();
    const w = PageWorker.made[0];
    const send = w.postMessage;
    w.postMessage = () => lose(w, send);
    const f = await open(q);
    const stale = assert.rejects(f.readFrame(20, () => false), ReadAbandoned);
    const got = await Promise.all([0, 5, 10, 15].map((n) => f.readFrame(n)));
    got.forEach((g, k) => same(g, FRAMES[k * 5], `frame ${k * 5}`));
    await stale;
    assert.equal(q.state, 'none');
    assert.ok(w.ended);
    same(await f.readFrame(23), FRAMES[23], 'a later frame');
    same(await (await open(q, 'zlib')).readFrame(7), FRAMES[7], 'a file opened later');
  });
}
