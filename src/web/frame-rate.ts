// Whether the lights or the screen keep up with the sequence's frame rate, for
// the two amber chips in the bar ("Lights 54 of 60 fps", "Screen 48 of 60 fps").
// Neither shows while paused, and nothing here runs React work per frame: the
// screen meter is a few counters the render loop bumps, read four times a
// second.

// The lights fall behind when the frames sent over the last 2 s are fewer than
// this share of the sequence's rate, or when any send slot was missed.
export const LIGHTS_BEHIND_RATIO = 0.98;
// The screen falls behind when it shows fewer than this share of the frames
// that came due over the last 2 s.
export const SCREEN_BEHIND_RATIO = 0.95;
// A chip goes once output has been good for this long.
export const CLEAR_AFTER_MS = 3000;
// The window both are judged over.
export const RATE_WINDOW_MS = 2000;
// How much of a show just loaded plays before the screen is judged: a slower
// computer draws its first seconds late, as the scene goes to the GPU, and
// then keeps up.
export const SETTLE_MS = 3000;

// What the server says about the last 2 s of sending (src/core/live-clock.ts SendWindow).
export interface LightsWindow {
  targetFps: number;
  achievedFps: number;
  skipped: number;
  windowMs: number;
}

export function lightsBehind(w: LightsWindow): boolean {
  if (w.skipped > 0) return true;
  // The rate is judged once a second of playing is in the window.
  return w.windowMs >= 1000 && w.achievedFps < w.targetFps * LIGHTS_BEHIND_RATIO;
}

// Shows at once when bad, and clears after CLEAR_AFTER_MS of good.
export class Latch {
  private shown = false;
  private goodSince = -1;
  private readonly clearMs: number;

  constructor(clearMs = CLEAR_AFTER_MS) {
    this.clearMs = clearMs;
  }

  update(bad: boolean, now: number): boolean {
    if (bad) {
      this.shown = true;
      this.goodSince = -1;
    } else if (this.shown) {
      if (this.goodSince < 0) this.goodSince = now;
      if (now - this.goodSince >= this.clearMs) this.shown = false;
    }
    return this.shown;
  }

  clear(): void {
    this.shown = false;
    this.goodSince = -1;
  }
}

// "60", "62.5": whole numbers bare, others to one decimal.
export function fpsText(fps: number): string {
  const r = Math.round(fps);
  return Math.abs(fps - r) < 0.05 ? String(r) : fps.toFixed(1);
}

export interface ScreenRate {
  shownFps: number; // new sequence frames drawn per second over the window
  dueFps: number; // sequence frames that came due per second (the sequence's rate times the speed)
  refreshHz: number; // the fastest the page has been drawn, about the display's refresh; 0 when not known yet
  capped: boolean; // the display's refresh rate is what holds it back
}

interface Bucket {
  start: number;
  due: number;
  shown: number;
}

const BUCKET_MS = 250;

// Counts, while playing, the sequence frames that came due and the ones the
// screen drew. A jump of the frame wanted by more than half a second of frames,
// or backwards, is a seek and starts the window again, as do a pause and a
// hidden page.
export class ScreenMeter {
  private buckets: Bucket[] = [];
  private since = -1; // when the current stretch of playing began
  private lastWant = -1;
  private lastAt = 0; // when lastWant was seen
  private settling = 0; // ms of playing still not judged (loaded)
  private settledAt = -1; // the last tick that played while settling, -1 when it did not
  // Draws in the last second, for the refresh rate.
  private draws: number[] = [];
  private bestHz = 0;

  // Every animation frame. playing: the clock runs and the page is visible.
  // want: the frame the clock wants; shownNew: a frame not drawn before was
  // drawn this time. framesPerHalfSecond bounds what counts as playing on.
  tick(now: number, playing: boolean, want: number, shownNew: boolean, framesPerHalfSecond: number): void {
    this.draws.push(now);
    while (this.draws.length > 0 && now - this.draws[0] > 1000) this.draws.shift();
    if (this.draws.length > 1 && now - this.draws[0] >= 900) {
      const hz = ((this.draws.length - 1) * 1000) / (now - this.draws[0]);
      if (hz > this.bestHz) this.bestHz = hz;
    }
    if (!playing) {
      this.reset();
      return;
    }
    if (this.settling > 0) {
      if (this.settledAt >= 0) this.settling -= now - this.settledAt;
      this.settledAt = now;
      return;
    }
    if (this.lastWant < 0) {
      this.restart(now, want);
      return;
    }
    const d = want - this.lastWant;
    if (d < 0 || d > Math.max(2, framesPerHalfSecond)) {
      this.restart(now, want);
      return;
    }
    this.lastWant = want;
    const from = this.lastAt;
    this.lastAt = now;
    let b = this.buckets[this.buckets.length - 1];
    if (b === undefined || now - b.start >= BUCKET_MS) {
      // A bucket starts at the tick before its first: the frames counted in
      // came due from then. (Starting it at `now` overstated the rate due by
      // up to a tick's gap in 2 s, 4% on a page drawing 20 times a second.)
      b = { start: from, due: 0, shown: 0 };
      this.buckets.push(b);
      while (this.buckets.length > 0 && now - this.buckets[0].start >= RATE_WINDOW_MS) this.buckets.shift();
    }
    b.due += d;
    if (shownNew) b.shown++;
  }

  private restart(now: number, want: number): void {
    this.buckets = [];
    this.since = now;
    this.lastWant = want;
    this.lastAt = now;
  }

  reset(): void {
    this.buckets = [];
    this.since = -1;
    this.lastWant = -1;
    this.settledAt = -1;
  }

  // A show was put on screen: the first SETTLE_MS it plays are not counted.
  loaded(): void {
    this.reset();
    this.settling = SETTLE_MS;
  }

  // The rate over the last 2 s of playing; undefined until 2 s have played.
  readout(now: number): ScreenRate | undefined {
    if (this.since < 0 || now - this.since < RATE_WINDOW_MS || this.buckets.length === 0) return undefined;
    let due = 0;
    let shown = 0;
    for (const b of this.buckets) {
      due += b.due;
      shown += b.shown;
    }
    // The time the counts cover: from the first bucket's start to the last tick.
    const span = Math.max(1, this.lastAt - this.buckets[0].start);
    const dueFps = (due * 1000) / span;
    const shownFps = (shown * 1000) / span;
    const refreshHz = Math.round(this.bestHz);
    const capped = refreshHz > 0 && dueFps > refreshHz * 1.02 && shownFps >= refreshHz * 0.9;
    return { shownFps, dueFps, refreshHz, capped };
  }
}

export function screenBehind(r: ScreenRate): boolean {
  return r.dueFps > 0 && r.shownFps < r.dueFps * SCREEN_BEHIND_RATIO;
}
