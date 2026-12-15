// The render loop's frame cache (src/web/frames.ts) over a stand-in fseq whose
// reads resolve when the test lets them: what it asks for and what it has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FrameCache, SCRUB_SHOW_MS, WANTED_KEPT_MS } from '../src/web/frames.ts';
import { ReadAbandoned } from '../src/core/fseq.ts';
import type { FseqFile, KeepRead } from '../src/core/fseq.ts';

interface Pending {
  frame: number;
  keep?: KeepRead;
  land(): void;
}

// A stand-in fseq. A read waits until the test lands it; landing asks its keep
// (as openFseq does once a block's bytes are in) and either "decodes" it
// (decoded) or abandons it (abandoned, rejected with ReadAbandoned).
function fakeFseq(frameCount: number) {
  const reads: number[] = [];
  const decoded: number[] = [];
  const abandoned: number[] = [];
  const pending: Pending[] = [];
  const fseq = {
    info: { frameCount, stepMs: 25 },
    readFrame(f: number, keep?: KeepRead): Promise<Uint8Array> {
      reads.push(f);
      return new Promise((resolve, reject) => {
        pending.push({
          frame: f,
          keep,
          land() {
            if (keep && !keep()) {
              abandoned.push(f);
              reject(new ReadAbandoned(f));
            } else {
              decoded.push(f);
              resolve(Uint8Array.of(f % 256));
            }
          },
        });
      });
    },
  } as unknown as FseqFile;
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
  // Lands every read made so far, and those they start, until none is left.
  const settle = async (): Promise<void> => {
    while (pending.length > 0) {
      for (const p of pending.splice(0)) p.land();
      await tick();
    }
  };
  // Lands the reads made so far (not those they start).
  const landAll = async (): Promise<void> => {
    for (const p of pending.splice(0)) p.land();
    await tick();
  };
  // Lands the reads of the given frames, oldest first.
  const land = async (...frames: number[]): Promise<void> => {
    for (const f of frames) {
      const i = pending.findIndex((p) => p.frame === f);
      assert.ok(i >= 0, `frame ${f} is being read`);
      pending.splice(i, 1)[0].land();
    }
    await tick();
  };
  return { fseq, reads, decoded, abandoned, pending, settle, landAll, land };
}

test('the frame before the wanted one loads too, so a step back finds it waiting', async () => {
  const { fseq, reads, settle } = fakeFseq(10_000);
  const cache = new FrameCache(fseq, 24, 8);
  cache.get(5000);
  await settle();
  assert.deepEqual(reads.slice(0, 2), [5000, 4999], 'the wanted frame first, then the one before');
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

test('after a seek, read-ahead waits until the wanted frame is here', async () => {
  const { fseq, reads, land } = fakeFseq(10_000);
  const cache = new FrameCache(fseq, 24, 8, () => 0);
  cache.get(5000);
  cache.get(5000);
  assert.deepEqual(reads, [5000], 'nothing decodes ahead of the frame the screen is waiting for');
  await land(5000);
  assert.deepEqual(reads, [5000, 4999, 5001, 5002, 5003, 5004, 5005, 5006, 5007], 'then the one before and 7 after');
});

test('the wanted frame is read at once, however many read-ahead reads are in flight', async () => {
  const { fseq, reads, pending, land } = fakeFseq(10_000);
  const cache = new FrameCache(fseq, 24, 8);
  cache.get(100);
  await land(100);
  assert.deepEqual(reads, [100, 99, 101, 102, 103, 104, 105, 106, 107], 'the wanted frame, then 8 read-ahead');
  // Nothing has landed: the read-ahead lane is full.
  cache.get(5000);
  assert.ok(reads.includes(5000), 'a seek reads its frame without waiting for the read-ahead');
  cache.get(7000);
  assert.ok(reads.includes(7000), 'and so does the next one');
  assert.equal(pending.filter((p) => p.frame >= 4990).length, 2, 'no read-ahead for them yet: the lane is still full');
});

test('reads a seek leaves behind are abandoned before their block is decoded', async () => {
  const { fseq, decoded, abandoned, land, landAll, settle } = fakeFseq(10_000);
  const cache = new FrameCache(fseq, 24, 8, () => 0);
  cache.get(100);
  await land(100);
  cache.get(5000);
  await landAll();
  assert.deepEqual(decoded, [100, 5000], 'of the reads in flight, only the frame sought is decoded');
  assert.deepEqual(abandoned.sort((a, b) => a - b), [99, 101, 102, 103, 104, 105, 106, 107]);
  assert.equal(cache.error, null, 'an abandoned read is not a read error');
  assert.ok(cache.get(5000), 'the frame sought is here');
  // The read-ahead lane emptied as they were abandoned: the new window reads.
  await settle();
  for (let f = 5001; f <= 5024; f++) assert.ok(cache.peek(f), `frame ${f} read ahead`);
});

test('an abandoned frame is read again when it is wanted again', async () => {
  const { fseq, reads, land, landAll } = fakeFseq(10_000);
  const cache = new FrameCache(fseq, 24, 8, () => 0);
  cache.get(100);
  await land(100);
  cache.get(5000);
  await landAll();
  cache.get(103);
  assert.equal(reads.filter((f) => f === 103).length, 2);
  await landAll();
  assert.ok(cache.get(103));
});

test('nearest: the closest frame read so far, and with notAfter only one at or before', async () => {
  const { fseq, land } = fakeFseq(10_000);
  const cache = new FrameCache(fseq, 24, 8, () => 0);
  assert.equal(cache.nearest(500), undefined, 'nothing read yet');
  cache.get(500); // reads 500, 499 and 501..507
  await land(500);
  cache.get(502);
  assert.equal(cache.get(502), undefined, 'the frame wanted is not here');
  assert.equal(cache.nearest(502)?.frame, 500);
  await land(503);
  assert.equal(cache.nearest(502)?.frame, 503, 'one frame after is nearer than two before');
  assert.equal(cache.nearest(502, true)?.frame, 500, 'but not at or before');
  await land(501);
  assert.equal(cache.nearest(502)?.frame, 501, 'of two as near, the earlier');
  assert.equal(cache.nearest(502)?.data[0], 501 % 256, 'with its own data');
  assert.equal(cache.peek(502), undefined, 'peek is exact');
});

test('a wanted read the scrub has left is decoded only when none was for SCRUB_SHOW_MS, and nearest offers it', async () => {
  const { fseq, land, decoded, abandoned } = fakeFseq(10_000);
  let now = 0;
  const cache = new FrameCache(fseq, 24, 8, () => now);
  cache.get(1000);
  cache.get(3000);
  cache.get(5000); // jumps: 1000 and 3000 are far from the wanted frame now
  now = 50;
  await land(3000);
  assert.deepEqual(decoded, [], 'not the newest wanted read, and one was let through 50 ms ago: abandoned');
  cache.get(1000 + 4);
  cache.get(5000);
  now = SCRUB_SHOW_MS + 1;
  await land(1000);
  assert.deepEqual(decoded, [1000], `nothing let through for ${SCRUB_SHOW_MS} ms: decoded`);
  assert.equal(cache.nearest(5000)?.frame, 1000, 'nearest offers it, though it is outside the window');
  assert.ok(cache.peek(1000), 'and peek finds it');
  await land(1004);
  assert.ok(abandoned.includes(1004), 'the next one inside SCRUB_SHOW_MS is abandoned again');
  await land(5000);
  assert.equal(cache.nearest(4990)?.frame, 5000, 'once a newer frame lands, the older one is let go');
  assert.equal(cache.peek(1000), undefined);
});

test('a frame that lands just before the scrub moves past it is still offered until the next jump', async () => {
  const { fseq, land } = fakeFseq(10_000);
  let now = 1000;
  const cache = new FrameCache(fseq, 24, 8, () => now);
  cache.get(500); // reads 500, 499, 501..507
  now += 25;
  cache.get(504); // 4 frames in one frame step: as fast as playback (4x) goes
  await land(505);
  now += 25;
  cache.get(508); // 505 is now behind the window
  assert.equal(cache.peek(505), cache.nearest(508)?.data, 'the frame landed last is still offered');
  assert.equal(cache.nearest(508)?.frame, 505);
  assert.equal(cache.nearest(508, true)?.frame, 505);
  cache.get(3000); // a jump
  assert.equal(cache.nearest(3000), undefined, 'not after a jump: it belongs to the place left');
});

test('across a jump, the frame a wanted read brought last is still offered, and read-ahead is not', async () => {
  const { fseq, land } = fakeFseq(10_000);
  let now = 0;
  const cache = new FrameCache(fseq, 24, 8, () => now);
  cache.get(1000);
  await land(1000);
  await land(1003); // read-ahead, landed last
  assert.equal(cache.nearest(1100)?.frame, 1003);
  cache.get(1100); // 100 frames on in one tick is a jump: what read-ahead brought is let go
  assert.equal(cache.nearest(1100)?.frame, 1000, 'the wanted frame that landed last');
  cache.get(1200);
  assert.equal(cache.nearest(1200)?.frame, 1000, 'still, after the next jump, until a newer one lands');
  now += SCRUB_SHOW_MS; // so the scrub guard lets the read of 1100 through
  await land(1100);
  cache.get(1300);
  assert.equal(cache.nearest(1300)?.frame, 1100);
});

test('a jump long after the last wanted read landed offers nothing from that far back', async () => {
  // Paused at 400 after a seek, played on to 1600 from read-ahead (no wanted
  // read lands while it keeps up), paused, then a click at 800.
  const { fseq, land, settle } = fakeFseq(10_000);
  let now = 0;
  const cache = new FrameCache(fseq, 24, 8, () => now);
  cache.get(400);
  await land(400);
  await settle();
  for (let f = 401; f <= 1600; f++) {
    now += 25;
    cache.get(f);
    await settle();
  }
  now += 5000;
  cache.get(800);
  assert.equal(cache.nearest(800), undefined, 'not frame 400, landed 30 s ago');
  cache.get(1700);
  await land(1700);
  now += WANTED_KEPT_MS - 1;
  cache.get(3000);
  assert.equal(cache.nearest(3000)?.frame, 1700, `one landed less than ${WANTED_KEPT_MS} ms ago still is`);
});

// A scrub the way the player drives one (player.ts tick, Timeline seeking once
// per animation frame): a tick every 8 ms. The reads started `delay` ticks ago
// land between ticks. Each tick then moves the wanted frame `by` frames
// (backwards when negative) and calls get(want); when that frame is not here,
// the nearest frame is drawn if it is nearer than the one on screen. Returns
// when a new frame was drawn, and how many decoded frames had already been
// left outside the window when they landed.
async function scrub(by: number, delay: number) {
  const { fseq, decoded, abandoned, pending } = fakeFseq(100_000);
  let now = 0;
  const cache = new FrameCache(fseq, 24, 8, () => now);
  let want = 50_000;
  const shownAt: number[] = [];
  let shown = -1;
  let decodedBehind = 0;
  const issuedAt = new Map<Pending, number>();
  for (let step = 0; step < 250; step++) {
    now += 8;
    for (const p of pending.filter((q) => (issuedAt.get(q) ?? step) <= step - delay)) {
      pending.splice(pending.indexOf(p), 1);
      const before = decoded.length;
      p.land();
      if (decoded.length > before && (p.frame < want - 2 || p.frame > want + 100)) decodedBehind++;
    }
    await new Promise((r) => setImmediate(r));
    want += by;
    let frame: number | undefined = cache.get(want) ? want : undefined;
    for (const p of pending) if (!issuedAt.has(p)) issuedAt.set(p, step);
    if (frame === undefined && want !== shown) {
      const near = cache.nearest(want);
      if (near && (shown < 0 || Math.abs(near.frame - want) < Math.abs(shown - want))) frame = near.frame;
    }
    if (frame !== undefined && frame !== shown) {
      shown = frame;
      shownAt.push(now);
    }
  }
  let gap = shownAt[0];
  for (let i = 1; i < shownAt.length; i++) gap = Math.max(gap, shownAt[i] - shownAt[i - 1]);
  return { shownAt, gap, decoded, abandoned, decodedBehind };
}

test('a scrub at any speed, either way: a new frame at least every ~100 ms, the reads it left abandoned', async () => {
  for (const delay of [1, 2, 3, 8]) {
    // The first frame waits for a read to land and, once the scrub has moved
    // on, for SCRUB_SHOW_MS since the cache was made.
    const longest = Math.max(SCRUB_SHOW_MS, delay * 8) + 3 * 8;
    for (const by of [4, 25, 30, 40, -4, -10, -30, -40]) {
      const r = await scrub(by, delay);
      const at = `by ${by}, reads landing ${delay} ticks after they start`;
      assert.ok(r.shownAt.length >= 2000 / longest, `${at}: ${r.shownAt.length} frames drawn in 2 s`);
      assert.ok(r.gap <= longest, `${at}: longest without a new frame ${r.gap} ms`);
      assert.ok(r.decodedBehind <= 2000 / SCRUB_SHOW_MS + 5, `${at}: ${r.decodedBehind} decoded after the scrub left them, ${r.abandoned.length} abandoned`);
    }
  }
});

test('playing behind: new reads go to the frames the clock will reach, not the ones it has passed', async () => {
  const { fseq, reads, decoded, pending } = fakeFseq(100_000);
  let now = 0;
  // Two reads at a time, each landing 6 ticks after it starts, while the clock
  // moves a frame a tick: the reads cannot keep up.
  const cache = new FrameCache(fseq, 24, 2, () => now);
  const issued = new Map<Pending, { tick: number; want: number }>();
  const passed: number[] = []; // reads started for a frame the clock was already past
  const shownLate: number[] = []; // decoded frames that landed after the clock passed them
  let want = 2000;
  cache.get(want);
  for (let t = 0; t < 400; t++) {
    now += 25;
    want += 1;
    cache.get(want);
    for (const p of pending) {
      if (issued.has(p)) continue;
      issued.set(p, { tick: t, want });
      if (t > 50 && p.frame < want) passed.push(p.frame);
    }
    for (const p of pending.filter((q) => issued.get(q)!.tick <= t - 6)) {
      pending.splice(pending.indexOf(p), 1);
      const before = decoded.length;
      p.land();
      if (t > 50 && decoded.length > before && p.frame < want) shownLate.push(p.frame);
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  assert.deepEqual(passed, [], 'no read is started for a frame the clock has passed');
  assert.ok(shownLate.length <= decoded.length * 0.1, `few decoded frames land after the clock passed them (${shownLate.length} of ${decoded.length})`);
  assert.ok(decoded.filter((f) => f > 2050).length > 50, 'frames keep being read as it plays');
});

test('once playback that fell behind stops, the exact frame and the one before it are read', async () => {
  const { fseq, pending, settle } = fakeFseq(100_000);
  let now = 0;
  const cache = new FrameCache(fseq, 24, 2, () => now);
  const started = new Map<Pending, number>();
  let want = 2000;
  for (let t = 0; t < 200; t++) {
    now += 25;
    want += 1;
    cache.get(want);
    for (const p of pending) if (!started.has(p)) started.set(p, t);
    for (const p of pending.filter((q) => started.get(q)! <= t - 6)) {
      pending.splice(pending.indexOf(p), 1);
      p.land();
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  // The clock stops on a frame that is not here (a pause, the song's end).
  while (cache.peek(want)) want++;
  cache.get(want);
  now += 1000;
  for (let i = 0; i < 5; i++) {
    cache.get(want);
    await settle();
  }
  assert.ok(cache.get(want), 'the frame the clock stopped on is read');
  assert.ok(cache.get(want - 1) || cache.peek(want - 1), 'and the one before it');
});

test('a read-ahead read started before a jump does not become the nearest frame after it', async () => {
  // An uncompressed sequence: reads never ask keep, so nothing is abandoned.
  const reads: { f: number; done: (d: Uint8Array) => void }[] = [];
  const fseq = {
    info: { frameCount: 10_000, stepMs: 25 },
    readFrame: (f: number) => new Promise<Uint8Array>((done) => reads.push({ f, done })),
  } as unknown as FseqFile;
  const cache = new FrameCache(fseq, 24, 8, () => 0);
  cache.get(100);
  reads.shift()!.done(Uint8Array.of(100));
  await new Promise((r) => setTimeout(r, 0));
  const old = reads.splice(0);
  assert.ok(old.length > 0, 'read-ahead started once frame 100 landed');
  cache.get(5000); // jump
  for (const r of old) r.done(Uint8Array.of(r.f % 256));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(cache.nearest(5000)?.frame ?? -1, 100, 'only the old wanted frame, never its read-ahead');
});

test('an abandoned read frees its read-ahead slot', async () => {
  const { fseq, reads, land, landAll } = fakeFseq(10_000);
  const cache = new FrameCache(fseq, 24, 8, () => 0);
  cache.get(100);
  await land(100);
  cache.get(5000);
  const before = reads.length;
  await landAll();
  assert.ok(reads.length - before >= 8, 'the new window fills the slots the abandoned reads held');
});
