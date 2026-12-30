// A sequence's blocks decoded in a web worker (src/web/block-queue.ts,
// src/web/block-worker.ts): the frames are the ones the page decodes, byte for
// byte; one block is at the worker at a time and one no longer needed is never
// sent; and the page decodes for itself while the worker starts, where none
// can start, and when one dies. The worker is the real script on a Node
// thread; the browser runs it under the site's policy in e2e/preview.spec.ts.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker as Thread } from 'node:worker_threads';
import { elsewhere, openFseq, ReadAbandoned } from '../src/core/fseq.ts';
import type { FseqFile } from '../src/core/fseq.ts';
import { BlockQueue, WORTH_SENDING } from '../src/web/block-queue.ts';
import type { BlockJob, BlockReply } from '../src/web/block-queue.ts';
import { zstdBlockDecoder } from '../src/web/zstd.ts';
import { buildV2, makeFrames, memoryAccess } from './fixtures/make.ts';

// block-worker.ts on a Node thread, with a browser worker's face.
const SHIM = `
import { parentPort, workerData } from 'node:worker_threads';
const self = { onmessage: null, postMessage: (m, transfer) => parentPort.postMessage(m, transfer) };
globalThis.self = self;
parentPort.on('message', (data) => self.onmessage({ data }));
await import(workerData);
`;
class PageWorker {
  static made: PageWorker[] = [];
  onmessage: ((e: { data: BlockReply }) => void) | null = null;
  onerror: ((e: { preventDefault(): void }) => void) | null = null;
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
  }
  postMessage(job: BlockJob): void {
    this.jobs.push(job);
    this.sent.push(this.jobs.length - this.answered);
    this.thread.postMessage(job);
  }
  terminate(): void {
    this.ended = true;
    void this.thread.terminate();
  }
}

const pageWorker = (): Worker => new PageWorker() as unknown as Worker;

afterEach(() => {
  delete elsewhere.decode;
  for (const w of PageWorker.made) if (!w.ended) w.terminate();
  PageWorker.made = [];
});

const CHANNELS = 70_000;
const PER_BLOCK = 4;
const FRAMES = makeFrames(24, CHANNELS, 31);
const file = (compression: 'zstd' | 'zlib'): Uint8Array =>
  buildV2({ minor: 2, channelCount: CHANNELS, frames: FRAMES, compression, blockFrames: FRAMES.flatMap((_, i) => (i % PER_BLOCK === 0 ? [PER_BLOCK] : [])) }).bytes;
const open = (compression: 'zstd' | 'zlib' = 'zstd'): Promise<FseqFile> => openFseq(memoryAccess(file(compression)), zstdBlockDecoder, { cacheBytes: 1 });
const same = (got: Uint8Array, want: Uint8Array, about: string): void => assert.ok(Buffer.compare(got, want) === 0, about);
assert.ok(CHANNELS * PER_BLOCK >= WORTH_SENDING);

// A queue whose worker has said it is ready.
async function ready(make: () => Worker = pageWorker): Promise<BlockQueue> {
  const q = new BlockQueue(make);
  elsewhere.decode = q.decode;
  same(await (await open()).readFrame(0), FRAMES[0], 'the first block, while the worker starts');
  while (q.state === 'starting') await new Promise((r) => setTimeout(r, 1));
  return q;
}

test('every frame of a zstd and a zlib sequence comes back from the worker as it was stored, one block at a time', async () => {
  const q = await ready();
  assert.equal(q.state, 'up');
  for (const compression of ['zstd', 'zlib'] as const) {
    const f = await open(compression);
    const w = PageWorker.made[0];
    const before = w.jobs.length;
    const got = await Promise.all(FRAMES.map((_, n) => f.readFrame(n)));
    got.forEach((g, n) => same(g, FRAMES[n], `${compression} frame ${n}`));
    assert.equal(w.jobs.length - before, FRAMES.length / PER_BLOCK, `${compression}: every block went to the worker, once`);
  }
  assert.equal(PageWorker.made.length, 1, 'one worker for every file');
  assert.ok(PageWorker.made[0].sent.every((n) => n === 1), 'one at a time');
});

test('a damaged block fails with the page\'s own words, and the next one decodes', async () => {
  await ready();
  const bytes = file('zstd');
  const whole = await openFseq(memoryAccess(bytes), zstdBlockDecoder);
  assert.ok(whole.info.frameCount === FRAMES.length);
  // The second block's magic number.
  const magic = [0x28, 0xb5, 0x2f, 0xfd];
  const at = [...Array(bytes.length - 4).keys()].filter((i) => magic.every((m, k) => bytes[i + k] === m))[1];
  const bad = bytes.slice();
  bad[at] ^= 0xff;
  const f = await openFseq(memoryAccess(bad), zstdBlockDecoder);
  const there = await f.readFrame(5).then(() => 'no error', (err: Error) => err.message);
  delete elsewhere.decode;
  const here = await (await openFseq(memoryAccess(bad), zstdBlockDecoder)).readFrame(5).then(() => 'no error', (err: Error) => err.message);
  assert.notEqual(here, 'no error');
  assert.equal(there, here);
  same(await f.readFrame(9), FRAMES[9], 'the block after it');
});

test('a block is asked about once, when its turn comes, and one nobody needs by then is never sent', async () => {
  await ready();
  const w = PageWorker.made[0];
  const before = w.jobs.length;
  const f = await open();
  const asked: string[] = [];
  let seek = false;
  const read = (n: number, still: () => boolean): Promise<Uint8Array> =>
    f.readFrame(n, () => {
      asked.push(`${n} with ${w.jobs.length - before} sent, ${w.answered}`);
      return still();
    });
  // Three wait behind the first; a seek leaves the middle two behind while it decodes.
  const first = read(4, () => true);
  const left = [8, 12].map((n) => assert.rejects(read(n, () => !seek), ReadAbandoned, `frame ${n}`));
  const last = read(16, () => true);
  while (w.jobs.length === before) await new Promise((r) => setImmediate(r));
  assert.equal(asked.length, 1, 'the ones waiting are not asked yet');
  seek = true;
  await Promise.all(left);
  same(await first, FRAMES[4], 'the one at the worker');
  same(await last, FRAMES[16], 'the one still wanted');
  assert.deepEqual(asked.map((a) => a.split(' ')[0]), ['4', '8', '12', '16'], 'each once, in turn');
  assert.equal(w.jobs.length - before, 2);
  // Not held against it: asked for again, it decodes.
  same(await f.readFrame(8), FRAMES[8], 'the block given up');
});

test('small blocks stay in the page and start no worker', async () => {
  let made = 0;
  elsewhere.decode = new BlockQueue(() => {
    made++;
    return pageWorker();
  }).decode;
  const small = makeFrames(6, 3000, 2);
  const f = await openFseq(memoryAccess(buildV2({ channelCount: 3000, frames: small, compression: 'zstd', blockFrames: [3, 3] }).bytes), zstdBlockDecoder);
  for (const [n, want] of small.entries()) same(await f.readFrame(n), want, `frame ${n}`);
  await assert.rejects(
    (await openFseq(memoryAccess(buildV2({ channelCount: 3000, frames: small, compression: 'zstd', blockFrames: [3, 3] }).bytes), zstdBlockDecoder)).readFrame(0, () => false),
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
    elsewhere.decode = q.decode;
    const f = await open();
    for (let n = 0; n < FRAMES.length; n += 3) {
      same(await f.readFrame(n), FRAMES[n], `${fate}: frame ${n}`);
      await new Promise((r) => setTimeout(r, 1));
    }
    assert.equal(made, 1, `${fate}: not started again`);
    assert.equal(q.state, fate === 'silent' ? 'starting' : 'none');
    assert.equal(silent.ended, fate === 'gone');
  }
});

test('a worker that dies at work loses nothing: the page decodes what it had and what waited', async () => {
  const q = await ready();
  const w = PageWorker.made[0];
  w.postMessage = (job: BlockJob): void => {
    w.jobs.push(job);
    setTimeout(() => w.onerror?.({ preventDefault: () => undefined }), 1);
  };
  const f = await open();
  const stale = assert.rejects(f.readFrame(20, () => false), ReadAbandoned);
  const got = await Promise.all([0, 5, 10, 15].map((n) => f.readFrame(n)));
  got.forEach((g, k) => same(g, FRAMES[k * 5], `frame ${k * 5}`));
  await stale;
  assert.equal(q.state, 'none');
  assert.ok(w.ended);
  same(await f.readFrame(23), FRAMES[23], 'a later frame');
});
