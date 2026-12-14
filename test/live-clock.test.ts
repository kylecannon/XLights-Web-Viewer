// The lights' clock (src/core/live-clock.ts) on a made-up clock: which frame
// is due, where the send slots fall at each speed, seeks, drift, the stats
// window and the watchdog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClockOffset, DUE_EARLY_MS, FrameSlots, frameDue, KEEPALIVE_MS, MediaLine, SendStats, SLEW_MAX_S, SNAP_S, Watchdog } from '../src/core/live-clock.ts';
import { frameAt } from '../src/core/show.ts';

test('the frame due: by the step, the screen frame or a little early, held to the sequence', () => {
  assert.equal(frameDue(0, 25, 100), 0);
  assert.equal(frameDue(0.025, 25, 100), 1);
  assert.equal(frameDue(0.0225, 25, 100), 0);
  assert.equal(frameDue((25 - DUE_EARLY_MS) / 1000, 25, 100, DUE_EARLY_MS), 1);
  assert.equal(frameDue((25 - DUE_EARLY_MS) / 1000, 25, 100), 0);
  assert.equal(frameDue((25 - DUE_EARLY_MS - 0.5) / 1000, 25, 100, DUE_EARLY_MS), 0);
  // 16 ms frames (62.5 fps).
  assert.equal(frameDue(1, 16, 1000), 62);
  assert.equal(frameDue(10, 25, 100), 99);
  assert.equal(frameDue(-1, 25, 100), 0);
  // Without the early margin it is the screen's own frame (show.ts frameAt).
  for (let k = 0; k < 4000; k++) {
    const t = k * 0.0003117;
    assert.equal(frameDue(t, 16, 100_000), frameAt(t, 16, 100_000), `t ${t}`);
    assert.equal(frameDue(t, 50, 100_000), frameAt(t, 50, 100_000), `t ${t}`);
  }
});

test('paused: the lights show the frame on screen, whatever the offset, also just before a frame starts', () => {
  for (const stepMs of [16, 25, 50]) {
    for (let k = 0; k < 500; k++) {
      const t = 1 + k * 0.00073;
      const line = new MediaLine();
      line.sample({ epoch: 1, playing: false, rate: 1, at: 0, t });
      for (const offsetMs of [0, 120, -80]) {
        const slots = new FrameSlots();
        assert.equal(slots.pick(line, 500, offsetMs, stepMs, 100_000), frameAt(t, stepMs, 100_000), `step ${stepMs} t ${t} offset ${offsetMs}`);
      }
    }
  }
  // Within 2 ms of the next frame (the case the early margin got wrong).
  const line = new MediaLine();
  line.sample({ epoch: 1, playing: false, rate: 1, at: 0, t: 1.049 });
  assert.equal(new FrameSlots().pick(line, 0, 0, 50, 1000), 20);
});

test('the lights offset is real time at any speed', () => {
  for (const rate of [0.5, 1, 2]) {
    const line = new MediaLine();
    line.sample({ epoch: 1, playing: true, rate, at: 0, t: 10 });
    const slots = new FrameSlots();
    // 1 s on, with the lights 100 ms later: the sound's place 0.9 s on.
    const f = slots.pick(line, 1000, 100, 25, 100_000);
    assert.equal(f, frameDue(10 + 0.9 * rate, 25, 100_000, DUE_EARLY_MS), `rate ${rate}`);
  }
  // Just after a seek, a later lights offset holds the new place, not the time before it.
  const line = new MediaLine();
  line.sample({ epoch: 1, playing: true, rate: 1, at: 0, t: 30 });
  assert.equal(new FrameSlots().pick(line, 40, 100, 25, 100_000), 1200);
});

test('a play that holds still for the output lag, as the page says: the line holds, then runs, with no frame early', () => {
  const l = new MediaLine();
  // Played at 30 s; the page's time holds for 165 ms (what it hears trails what it plays).
  l.sample({ epoch: 4, playing: true, rate: 1, at: 1000, t: 30, moving: 0, stillMs: 165 });
  assert.equal(l.timeAt(1100), 30);
  assert.equal(l.timeAt(1165), 30);
  assert.ok(Math.abs(l.timeAt(1265) - 30.1) < 1e-9);
  // The samples during the hold change nothing.
  for (let at = 1025; at < 1165; at += 25) assert.equal(l.sample({ epoch: 4, playing: true, rate: 1, at, t: 30, moving: 0, stillMs: 1165 - at }), 'slew');
  for (let at = 1175; at < 1600; at += 25) assert.equal(l.sample({ epoch: 4, playing: true, rate: 1, at, t: 30 + (at - 1165) / 1000, moving: 1, stillMs: 0 }), 'slew');
  const sent = run(l, new FrameSlots(), 1000, 1400, 25, 10_000);
  for (const [at, f] of sent) assert.equal(f, frameDue(Math.max(30, 30 + (at - 1165) / 1000), 25, 10_000, DUE_EARLY_MS), `at ${at}`);
  assert.equal(sent[0][1], 1200);
  // A hold of unknown length (the song element has not started): still until the page says it moves.
  const m = new MediaLine();
  m.sample({ epoch: 1, playing: true, rate: 2, at: 0, t: 5, moving: 0, stillMs: -1 });
  assert.equal(m.timeAt(400), 5);
  assert.equal(m.sample({ epoch: 1, playing: true, rate: 2, at: 300, t: 5, moving: 2, stillMs: 0 }), 'snap');
  assert.equal(m.timeAt(800), 6);
});

test('the rate the page says it moves at is followed at once (a speed change played on at 1x for a moment)', () => {
  const l = new MediaLine();
  l.sample({ epoch: 2, playing: true, rate: 2, at: 0, t: 0, moving: 1 });
  assert.equal(l.rate, 1);
  assert.equal(l.sample({ epoch: 2, playing: true, rate: 2, at: 300, t: 0.3, moving: 1 }), 'slew');
  assert.equal(l.sample({ epoch: 2, playing: true, rate: 2, at: 325, t: 0.35, moving: 2 }), 'snap');
  assert.equal(l.rate, 2);
  assert.ok(Math.abs(l.timeAt(1325) - 2.35) < 1e-9);
});

test('a sequence opened again with fewer frames: the frame held never passes its end', () => {
  const line = new MediaLine();
  line.sample({ epoch: 0, playing: true, rate: 1, at: 0, t: 50 });
  const slots = new FrameSlots();
  assert.equal(slots.pick(line, 0, 0, 25, 4000), 2000);
  // Re-rendered at 50 ms with 1200 frames, same epoch.
  assert.equal(slots.pick(line, 10, 0, 50, 1200), 1199);
  slots.forget();
  assert.equal(slots.pick(line, 20, 0, 50, 1200), 1000);
});

test('page time to server time: from the sample that arrived quickest', () => {
  const o = new ClockOffset(10_000);
  o.add(1000, 51000.8);
  o.add(1100, 51100.3); // the quickest: offset 50000 + 0.3
  o.add(1200, 51205);
  assert.equal(o.offset, 50000.3);
  assert.equal(o.toServer(2000), 52000.3);
  // Old samples leave the window.
  o.add(20000, 70000.5);
  assert.equal(o.offset, 50000.5);
});

test('a new epoch snaps the line; an older one is ignored', () => {
  const l = new MediaLine();
  assert.equal(l.sample({ epoch: 1, playing: true, rate: 1, at: 1000, t: 10 }), 'snap');
  assert.equal(l.timeAt(1500), 10.5);
  assert.equal(l.sample({ epoch: 2, playing: false, rate: 1, at: 2000, t: 30 }), 'snap');
  assert.equal(l.timeAt(9000), 30);
  assert.equal(l.sample({ epoch: 1, playing: true, rate: 1, at: 2100, t: 11 }), 'stale');
  assert.equal(l.timeAt(9000), 30);
});

test('small errors are slewed a little at a time; large ones snap', () => {
  const l = new MediaLine();
  l.sample({ epoch: 0, playing: true, rate: 1, at: 0, t: 0 });
  // The page is 20 ms ahead of the line: taken out a bounded step at a time.
  assert.equal(l.sample({ epoch: 0, playing: true, rate: 1, at: 1000, t: 1.02 }), 'slew');
  assert.ok(Math.abs(l.lastError - 0.02) < 1e-9);
  const moved = l.timeAt(1000) - 1;
  assert.ok(moved > 0 && moved <= SLEW_MAX_S + 1e-12, `moved ${moved}`);
  // Off by more than SNAP_S: straight there.
  assert.equal(l.sample({ epoch: 0, playing: true, rate: 1, at: 2000, t: 2 + SNAP_S + 0.05 }), 'snap');
  assert.equal(l.timeAt(2000), 2 + SNAP_S + 0.05);
});

test('steady samples with a small jitter keep the line within a few ms', () => {
  const l = new MediaLine();
  l.sample({ epoch: 0, playing: true, rate: 1, at: 0, t: 5 });
  let worst = 0;
  for (let k = 1; k <= 240; k++) {
    const at = k * 250;
    const jitter = ((k * 7919) % 7) / 1000 - 0.003; // -3..+3 ms
    const r = l.sample({ epoch: 0, playing: true, rate: 1, at, t: 5 + at / 1000 + jitter });
    assert.equal(r, 'slew');
    worst = Math.max(worst, Math.abs(l.timeAt(at) - (5 + at / 1000)));
  }
  assert.ok(worst < 0.004, `worst ${worst}`);
});

test('a page time that holds still after play holds the line, then it runs at the speed', () => {
  const l = new MediaLine();
  l.sample({ epoch: 3, playing: true, rate: 2, at: 0, t: 10 });
  assert.equal(l.rate, 2);
  // The song element has not moved yet: the page's time stays at 10.
  for (let at = 25; at <= 200; at += 25) l.sample({ epoch: 3, playing: true, rate: 2, at, t: 10 });
  assert.equal(l.rate, 0);
  assert.equal(l.timeAt(300), 10);
  // It moves at 2x from 200 ms.
  for (let at = 225; at <= 600; at += 25) l.sample({ epoch: 3, playing: true, rate: 2, at, t: 10 + ((at - 200) / 1000) * 2 });
  assert.equal(l.rate, 2);
  assert.ok(Math.abs(l.timeAt(800) - (10 + 1.2)) < 0.01, `t ${l.timeAt(800)}`);
});

test('a speed change whose song plays on at 1x for a moment: the line follows the 1x, then the 2x', () => {
  const l = new MediaLine();
  l.sample({ epoch: 5, playing: true, rate: 2, at: 0, t: 0 });
  for (let at = 25; at <= 300; at += 25) l.sample({ epoch: 5, playing: true, rate: 2, at, t: at / 1000 });
  assert.equal(l.rate, 1);
  for (let at = 325; at <= 800; at += 25) l.sample({ epoch: 5, playing: true, rate: 2, at, t: 0.3 + ((at - 300) / 1000) * 2 });
  assert.equal(l.rate, 2);
  assert.ok(Math.abs(l.timeAt(1000) - 1.7) < 0.01);
});

// Runs the slots as the engine does, on a made-up clock that wakes exactly on
// time unless late() says otherwise. Returns [time, frame] per send.
function run(line: MediaLine, slots: FrameSlots, from: number, to: number, stepMs: number, frameCount: number, late: (k: number) => number = () => 0): [number, number][] {
  const sent: [number, number][] = [];
  slots.restart(from);
  let k = 0;
  while (slots.deadline < to) {
    const now = slots.deadline + late(k++);
    const period = line.playing ? stepMs : KEEPALIVE_MS;
    const s = slots.serve(now, period);
    const f = slots.pick(line, s.deadline, 0, stepMs, frameCount);
    sent.push([now, f]);
    slots.advance(line, s.deadline, f, 0, stepMs, period);
  }
  return sent;
}

test('1x: one slot per frame, each at its frame start, frames in order', () => {
  const line = new MediaLine();
  line.sample({ epoch: 0, playing: true, rate: 1, at: 1000, t: 0.0105 }); // 10.5 ms into frame 0
  const slots = new FrameSlots();
  const sent = run(line, slots, 1000, 2000, 25, 1000);
  // The first goes at once; after it the slots are on frame starts (less 1 ms).
  assert.equal(sent[0][1], 0);
  for (let i = 1; i < sent.length; i++) {
    assert.equal(sent[i][1], i);
    const frameStart = 1000 + (i * 25 - 10.5);
    assert.ok(Math.abs(sent[i][0] - (frameStart - DUE_EARLY_MS / 2)) < 1e-6, `slot ${i} at ${sent[i][0]}`);
  }
  assert.equal(sent.length, 41);
});

test('16 ms frames, started 10 ms into a frame: from the second slot on, each at its frame start', () => {
  const line = new MediaLine();
  line.sample({ epoch: 0, playing: true, rate: 1, at: 0, t: 5.018 }); // frame 313 (from 5008 ms), 10 ms in
  const sent = run(line, new FrameSlots(), 0, 500, 16, 10_000);
  assert.equal(sent[0][1], 313);
  for (let i = 1; i < sent.length; i++) {
    assert.equal(sent[i][1], 313 + i);
    const frameStart = (313 + i) * 16 - 5018;
    assert.ok(Math.abs(sent[i][0] - (frameStart - DUE_EARLY_MS / 2)) < 1e-6, `slot ${i} at ${sent[i][0]}, frame starts ${frameStart}`);
  }
});

test('62.5 fps (16 ms): every frame, in order, 16 ms apart', () => {
  const line = new MediaLine();
  line.sample({ epoch: 0, playing: true, rate: 1, at: 0, t: 0 });
  const sent = run(line, new FrameSlots(), 0, 1000, 16, 10_000);
  assert.equal(sent.length, 63);
  sent.forEach(([, f], i) => assert.equal(f, i));
});

test('2x: slots stay 25 ms apart and send every other frame; 0.5x sends each frame twice', () => {
  const fast = new MediaLine();
  fast.sample({ epoch: 0, playing: true, rate: 2, at: 0, t: 0 });
  const a = run(fast, new FrameSlots(), 0, 500, 25, 1000);
  assert.equal(a.length, 20);
  a.forEach(([t, f], i) => {
    assert.equal(t, i * 25);
    assert.equal(f, i * 2);
  });
  const slow = new MediaLine();
  slow.sample({ epoch: 0, playing: true, rate: 0.5, at: 0, t: 0 });
  const b = run(slow, new FrameSlots(), 0, 500, 25, 1000);
  assert.deepEqual(
    b.map(([, f]) => f),
    [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9],
  );
});

test('a speed change between slots: the cadence holds, the frames follow the new speed', () => {
  const line = new MediaLine();
  line.sample({ epoch: 0, playing: true, rate: 1, at: 0, t: 0 });
  const slots = new FrameSlots();
  const first = run(line, slots, 0, 90, 25, 1000);
  assert.deepEqual(first.map(([, f]) => f), [0, 1, 2, 3]);
  line.sample({ epoch: 1, playing: true, rate: 2, at: 100, t: 0.1 });
  const second = run(line, slots, 100, 200, 25, 1000);
  assert.deepEqual(second.map(([, f]) => f), [4, 6, 8, 10]);
});

test('a seek back is a new epoch: the frame jumps back at once; within an epoch frames never go back', () => {
  const line = new MediaLine();
  line.sample({ epoch: 0, playing: true, rate: 1, at: 0, t: 10 });
  const slots = new FrameSlots();
  run(line, slots, 0, 100, 25, 10_000);
  line.sample({ epoch: 1, playing: true, rate: 1, at: 100, t: 2 });
  const after = run(line, slots, 100, 150, 25, 10_000);
  assert.deepEqual(after.map(([, f]) => f), [80, 81, 82]);
  // A slew backwards across a frame start holds the frame rather than sending an older one.
  const [lastAt, lastFrame] = after[after.length - 1];
  line.anchorT -= 0.003;
  assert.equal(frameDue(line.timeAt(lastAt), 25, 10_000, DUE_EARLY_MS), lastFrame - 1);
  assert.equal(slots.pick(line, lastAt, 0, 25, 10_000), lastFrame);
});

test('paused: the paused frame every KEEPALIVE_MS', () => {
  const line = new MediaLine();
  line.sample({ epoch: 0, playing: false, rate: 1, at: 0, t: 3.01 });
  const sent = run(line, new FrameSlots(), 0, 2000, 25, 1000);
  assert.deepEqual(sent, [
    [0, 120],
    [500, 120],
    [1000, 120],
    [1500, 120],
  ]);
});

test('a slot missed by more than a period is skipped; the late one serves the latest due', () => {
  const line = new MediaLine();
  line.sample({ epoch: 0, playing: true, rate: 1, at: 0, t: 0 });
  const slots = new FrameSlots();
  const sent = run(line, slots, 0, 300, 25, 1000, (k) => (k === 3 ? 60 : 0));
  // Slot 3 (75 ms) woke at 135 ms: slots 75 and 100 are skipped, 125 is served late.
  const frames = sent.map(([, f]) => f);
  assert.deepEqual(frames.slice(0, 5), [0, 1, 2, 5, 6]);
  const s = new FrameSlots();
  s.deadline = 75;
  assert.deepEqual(s.serve(135, 25), { deadline: 125, skipped: 2, lateMs: 10 });
});

test('the stats window: achieved rate, late, skipped and the 95th percentile of timing', () => {
  const st = new SendStats(2000);
  st.reset(0);
  for (let k = 0; k < 80; k++) st.record(k * 25 + (k % 20 === 0 ? 15 : 0.5), k * 25, 25, k === 40 ? 1 : 0);
  const w = st.window(2000, 25);
  assert.ok(w);
  assert.equal(w.targetFps, 40);
  assert.equal(w.late, 4);
  assert.equal(w.skipped, 1);
  assert.ok(Math.abs(w.achievedFps - 40) < 0.6, `achieved ${w.achievedFps}`);
  assert.equal(w.jitterP95Ms, 15);
  assert.deepEqual(st.totals, { sent: 80, late: 4, skipped: 1 });
  st.stop();
  assert.equal(st.window(2100, 25), undefined);
});

test('the watchdog lapses after its timeout without a feed', () => {
  const d = new Watchdog(1000);
  d.feed(4250);
  assert.ok(!d.lapsed(5249));
  assert.ok(!d.lapsed(5250));
  assert.ok(d.lapsed(5251));
  d.feed(5500);
  assert.ok(!d.lapsed(6200));
  assert.ok(new Watchdog(1000).lapsed(0));
});
