// The Lights and Screen chips (src/web/frame-rate.ts): their thresholds, the
// latch that clears them after 3 s of good output, and the screen meter on a
// made-up stream of animation frames.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLEAR_AFTER_MS, fpsText, Latch, lightsBehind, ScreenMeter, screenBehind, SETTLE_MS } from '../src/web/frame-rate.ts';
import { lightsChipText } from '../src/web/live.ts';

test('lights: behind below 98% of the target over the window, or with any skipped slot', () => {
  const w = { targetFps: 60, achievedFps: 58.9, skipped: 0, windowMs: 2000 };
  assert.equal(lightsBehind(w), false);
  assert.equal(lightsBehind({ ...w, achievedFps: 58.7 }), true);
  assert.equal(lightsBehind({ ...w, skipped: 1 }), true);
  // Under a second into a stretch of playing the rate is not judged yet; a skip is.
  assert.equal(lightsBehind({ ...w, achievedFps: 30, windowMs: 500 }), false);
  assert.equal(lightsBehind({ ...w, achievedFps: 30, windowMs: 500, skipped: 2 }), true);
});

test('the latch shows at once and clears after 3 s of good output', () => {
  const l = new Latch();
  assert.equal(l.update(false, 0), false);
  assert.equal(l.update(true, 100), true);
  assert.equal(l.update(false, 600), true);
  assert.equal(l.update(false, 600 + CLEAR_AFTER_MS - 1), true);
  // Bad again before it cleared: the 3 s start over.
  assert.equal(l.update(true, 3000), true);
  assert.equal(l.update(false, 3500), true);
  assert.equal(l.update(false, 3500 + CLEAR_AFTER_MS), false);
});

test('chip text', () => {
  assert.equal(fpsText(60), '60');
  assert.equal(fpsText(59.98), '60');
  assert.equal(fpsText(62.5), '62.5');
  assert.equal(lightsChipText({ achievedFps: 54.2, targetFps: 60 }), 'Lights 54 of 60 fps');
  assert.equal(lightsChipText({ achievedFps: 59.7, targetFps: 60 }), 'Lights 59 of 60 fps');
  assert.equal(lightsChipText({ achievedFps: 61, targetFps: 58.8235 }), 'Lights 58 of 58.8 fps');
});

// Animation frames every refreshMs while a sequence of stepMs frames plays at
// speed; every `drawEvery`th frame is drawn (a busy page draws fewer).
function feed(m: ScreenMeter, fromMs: number, toMs: number, refreshMs: number, stepMs: number, speed = 1, drawEvery = 1): number {
  let last = -1;
  let k = 0;
  let now = fromMs;
  for (; now < toMs; now += refreshMs, k++) {
    const want = Math.floor(((now - fromMs) * speed) / stepMs);
    const draw = k % drawEvery === 0 && want !== last;
    if (draw) last = want;
    m.tick(now, true, want, draw, Math.ceil((500 / stepMs) * speed));
  }
  return now;
}

test('screen: a 60 Hz screen keeps up with 40 fps and 62.5 fps sequences', () => {
  const m = new ScreenMeter();
  const end = feed(m, 0, 3000, 1000 / 60, 25);
  const r = m.readout(end);
  assert.ok(r);
  assert.ok(Math.abs(r.dueFps - 40) < 1, `due ${r.dueFps}`);
  assert.equal(screenBehind(r), false);
  const m2 = new ScreenMeter();
  const end2 = feed(m2, 0, 3000, 1000 / 60, 16);
  const r2 = m2.readout(end2);
  assert.ok(r2);
  // 60 of 62.5 is 96%: not behind.
  assert.equal(screenBehind(r2), false, JSON.stringify(r2));
});

test('screen: a page drawing a third of its frames is behind, and it is not the refresh rate', () => {
  const m = new ScreenMeter();
  feed(m, 0, 2000, 1000 / 60, 25); // the refresh rate is seen first
  const end = feed(m, 2000, 5000, 1000 / 60, 25, 1, 3);
  const r = m.readout(end);
  assert.ok(r);
  assert.equal(screenBehind(r), true);
  assert.equal(r.capped, false);
  assert.ok(r.shownFps < 25, `shown ${r.shownFps}`);
  assert.equal(r.refreshHz, 60);
});

test('screen: a page drawing 20 times a second still measures the rate due as the sequence has it', () => {
  const m = new ScreenMeter();
  const end = feed(m, 0, 4000, 50, 16);
  const r = m.readout(end);
  assert.ok(r);
  assert.ok(Math.abs(r.dueFps / 62.5 - 1) < 0.01, `due ${r.dueFps}`);
  assert.ok(Math.abs(r.shownFps - 20) < 0.5, `shown ${r.shownFps}`);
  assert.equal(screenBehind(r), true);
});

test('screen: 2x on a 62.5 fps sequence wants 125 a second; a 60 Hz screen is the cap', () => {
  const m = new ScreenMeter();
  const end = feed(m, 0, 3000, 1000 / 60, 16, 2);
  const r = m.readout(end);
  assert.ok(r);
  assert.equal(screenBehind(r), true);
  assert.equal(r.capped, true);
  assert.equal(r.refreshHz, 60);
});

test('screen: a show just loaded is not judged by its first 3 s of playing, however slow, nor by a pause among them', () => {
  const m = new ScreenMeter();
  m.loaded();
  // A slow start: 5 draws a second for a second, then a pause, then the rest of it.
  let end = feed(m, 0, 1000, 200, 25);
  for (; end < 9000; end += 100) m.tick(end, false, 40, false, 20);
  end = feed(m, end, end + 1900, 200, 25);
  assert.equal(m.readout(end), undefined);
  // From then on it keeps up, and what came before is not counted.
  end = feed(m, end, end + SETTLE_MS - 2700 + 2100, 1000 / 60, 25);
  const r = m.readout(end);
  assert.ok(r, 'judged once the window after them is full');
  assert.equal(screenBehind(r), false, JSON.stringify(r));
  // The next show starts the same way again.
  m.loaded();
  assert.equal(m.readout(end), undefined);
  assert.equal(m.readout(feed(m, end, end + SETTLE_MS + 1000, 1000 / 60, 25)), undefined);
});

test('screen: nothing until 2 s have played; a pause or a seek starts the window again', () => {
  const m = new ScreenMeter();
  let end = feed(m, 0, 1500, 1000 / 60, 25);
  assert.equal(m.readout(end), undefined);
  end = feed(m, 1500, 2600, 1000 / 60, 25);
  // The second feed starts at frame 0 again: a seek back, so the window restarted.
  assert.equal(m.readout(end), undefined);
  end = feed(m, end, end + 2100, 1000 / 60, 25);
  assert.ok(m.readout(end));
  m.tick(end + 10, false, 0, false, 20);
  assert.equal(m.readout(end + 10), undefined);
});
