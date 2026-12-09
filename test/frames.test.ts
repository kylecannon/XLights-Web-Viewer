// The render loop's frame cache (src/web/frames.ts) over a stand-in fseq whose
// reads resolve when the test lets them: what it asks for and what it has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FrameCache } from '../src/web/frames.ts';
import type { FseqFile } from '../src/core/fseq.ts';

function fakeFseq(frameCount: number): { fseq: FseqFile; reads: number[]; settle(): Promise<void> } {
  const reads: number[] = [];
  const pending: (() => void)[] = [];
  const fseq = {
    info: { frameCount },
    readFrame(f: number): Promise<Uint8Array> {
      reads.push(f);
      return new Promise((resolve) => pending.push(() => resolve(Uint8Array.of(f % 256))));
    },
  } as unknown as FseqFile;
  // Lets every read made so far land, and those they start, until none is left.
  const settle = async (): Promise<void> => {
    while (pending.length > 0) {
      for (const done of pending.splice(0)) done();
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  return { fseq, reads, settle };
}

test('the frame before the wanted one loads too, so a step back finds it waiting', async () => {
  const { fseq, reads, settle } = fakeFseq(10_000);
  const cache = new FrameCache(fseq, 24, 8);
  cache.get(5000);
  assert.deepEqual(reads.slice(0, 2), [5000, 4999], 'the wanted frame first, then the one before');
  await settle();
  for (const f of [4999, 4998, 4997, 4996]) {
    assert.ok(cache.get(f), `frame ${f} is waiting when the step back asks for it`);
    await settle();
  }
});

test('playing forward reads each frame once', async () => {
  const { fseq, reads, settle } = fakeFseq(1000);
  const cache = new FrameCache(fseq, 24, 8);
  for (let f = 100; f < 300; f++) {
    cache.get(f);
    await settle();
  }
  assert.equal(new Set(reads).size, reads.length, 'no frame read twice');
  assert.ok(reads.every((f) => f >= 99 && f <= 300 + 24), 'only the window around the frames played, and the one before the first');
});

test('the first and last frames: nothing is read outside the sequence', async () => {
  const { fseq, reads, settle } = fakeFseq(5);
  const cache = new FrameCache(fseq, 24, 8);
  cache.get(0);
  await settle();
  cache.get(4);
  await settle();
  assert.ok(reads.every((f) => f >= 0 && f < 5));
  assert.equal(cache.error, null);
});
