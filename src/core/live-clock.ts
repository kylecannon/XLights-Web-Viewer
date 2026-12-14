// The lights' clock for live output (tools/live-engine.ts): which sequence
// frame is due when, from the page's playback reports. Pure; every time is
// passed in, in milliseconds on the server's monotonic clock unless named
// otherwise, so tests run it on a made-up clock.
//
// The page reports samples: its media time (song seconds, what is audible)
// at a stated page timestamp (performance.now()), whether it plays, and its
// speed. ClockOffset turns page timestamps into server time; MediaLine
// extrapolates the media time between samples and corrects drift; FrameSlots
// says when the next frame goes out and which frame that is.

import { msOf } from './timing.ts';

// ------------------------------------------------------------------ page clock

// Server ms minus page ms, from the samples that took least time to arrive:
// each sample's server receive time less its page timestamp is the offset
// plus that message's delay, so the smallest of the recent ones is the best
// estimate (the delay over a local websocket is well under a millisecond at
// best, and jumps by many when either side is busy).
export class ClockOffset {
  private readonly samples: { at: number; diff: number }[] = [];
  private readonly windowMs: number;

  constructor(windowMs = 10_000) {
    this.windowMs = windowMs;
  }

  add(pageMs: number, serverMs: number): void {
    this.samples.push({ at: serverMs, diff: serverMs - pageMs });
    while (this.samples.length > 1 && serverMs - this.samples[0].at > this.windowMs) this.samples.shift();
    if (this.samples.length > 512) this.samples.shift();
  }

  get known(): boolean {
    return this.samples.length > 0;
  }

  get offset(): number {
    let best = Infinity;
    for (const s of this.samples) if (s.diff < best) best = s.diff;
    return best === Infinity ? 0 : best;
  }

  toServer(pageMs: number): number {
    return pageMs + this.offset;
  }
}

// ------------------------------------------------------------------ media line

export interface MediaSample {
  epoch: number; // bumped by the page on every play, pause, seek, step, speed change and load
  playing: boolean;
  rate: number; // the speed the page plays at
  at: number; // server ms the media time was read at
  t: number; // media seconds
  // How the page's time moves at `at`, when the page knows (src/web/audio.ts
  // Clock.motion): its rate there (0 while it holds still), and while it holds,
  // for how many ms more (-1: until the song element starts, not known).
  moving?: number;
  stillMs?: number;
}

// Errors at or past this snap the line to the sample; smaller ones are slewed.
export const SNAP_S = 0.1;
// The share of a small error taken out per sample, and the most per sample.
export const SLEW_GAIN = 0.25;
export const SLEW_MAX_S = 0.004;
// The slope is measured over samples at least this far apart.
export const SLOPE_SPAN_MS = 150;
const SLOPE_KEEP_MS = 600;

// Media time against server time: a line through an anchor at a rate. The
// rate is the page's speed, or 0 while the page's time holds still though it
// plays (audio.ts: after a play the time holds for the output lag, and at a
// speed other than 1x until the song element moves), or 1 during a speed
// hand-over (the song plays on at 1x until the element takes over). The page
// says which (MediaSample.moving); samples without that are read for their
// slope instead, as the nearest of the three.
//
// Before startAt the line holds at startT: the time at the start of the epoch,
// or where a play holds still for a known time (the output lag) and the end of
// that hold. A lights offset can look back before the epoch began, and there
// the lights hold the epoch's first frame.
export class MediaLine {
  epoch = -1;
  playing = false;
  declared = 1;
  rate = 0;
  anchorAt = 0;
  anchorT = 0;
  startAt = -Infinity;
  startT = 0;
  private history: { at: number; t: number }[] = [];
  // The last error seen before correcting, for the audio-against-lights report.
  lastError = 0;

  timeAt(at: number): number {
    if (at < this.startAt) return this.startT;
    return this.anchorT + ((at - this.anchorAt) / 1000) * this.rate;
  }

  // Server ms at which the line reaches media time t; undefined when it does not move.
  serverTimeOf(t: number): number | undefined {
    if (this.rate <= 0) return undefined;
    return this.anchorAt + ((t - this.anchorT) / this.rate) * 1000;
  }

  // 'snap': a new epoch, a change of rate or a large error, the line jumped
  // (frames may go back); 'slew': a small error, taken out gradually;
  // 'stale': an older epoch's sample, ignored.
  sample(s: MediaSample): 'snap' | 'slew' | 'stale' {
    if (s.epoch < this.epoch) return 'stale';
    if (s.epoch > this.epoch) {
      this.epoch = s.epoch;
      this.playing = s.playing;
      this.declared = s.rate > 0 ? s.rate : 1;
      this.rate = s.playing ? this.declared : 0;
      this.anchor(s.at, s.t);
      this.startAt = s.playing ? s.at : -Infinity;
      this.startT = s.t;
      if (s.playing && s.moving !== undefined) {
        if (s.moving > 0) this.rate = s.moving;
        else if (s.stillMs !== undefined && s.stillMs > 0) {
          // Still for a known time, then on at the speed.
          this.anchor(s.at + s.stillMs, s.t);
          this.startAt = this.anchorAt;
        } else this.rate = 0;
      }
      this.history = [{ at: s.at, t: s.t }];
      this.lastError = 0;
      return 'snap';
    }
    this.history.push({ at: s.at, t: s.t });
    while (this.history.length > 2 && s.at - this.history[0].at > SLOPE_KEEP_MS) this.history.shift();
    if (!this.playing) {
      const e = s.t - this.anchorT;
      this.lastError = e;
      if (Math.abs(e) > 1e-6) {
        this.anchor(s.at, s.t);
        this.startT = s.t;
        return 'snap';
      }
      return 'slew';
    }
    if (s.moving !== undefined) {
      // Within a hold the page announced, the line already knows when it moves.
      if (s.at < this.startAt && s.moving === 0 && Math.abs(s.t - this.startT) < 1e-6) {
        this.lastError = 0;
        return 'slew';
      }
      const rate = s.moving > 0 ? s.moving : 0;
      if (rate !== this.rate) {
        this.rate = rate;
        this.anchor(s.at, s.t);
        this.startAt = Math.min(this.startAt, s.at);
        this.lastError = 0;
        return 'snap';
      }
    } else {
      // The rate the samples show, as the nearest of 0, 1 and the page's speed.
      const ref = this.history.findLast((h) => s.at - h.at >= SLOPE_SPAN_MS);
      if (ref) {
        const slope = (s.t - ref.t) / ((s.at - ref.at) / 1000);
        const candidates = [0, 1, this.declared];
        let best = this.rate;
        let bestDist = Infinity;
        for (const c of candidates) {
          const d = Math.abs(slope - c);
          if (d < bestDist) {
            bestDist = d;
            best = c;
          }
        }
        if (best !== this.rate && bestDist < 0.15 * Math.max(0.5, best)) {
          this.rate = best;
          this.anchor(s.at, s.t);
          this.lastError = 0;
          return 'snap';
        }
      }
    }
    const e = s.t - this.timeAt(s.at);
    this.lastError = e;
    if (Math.abs(e) >= SNAP_S) {
      this.anchor(s.at, s.t);
      return 'snap';
    }
    const step = Math.max(-SLEW_MAX_S, Math.min(SLEW_MAX_S, e * SLEW_GAIN));
    this.anchorT += step;
    return 'slew';
  }

  private anchor(at: number, t: number): void {
    this.anchorAt = at;
    this.anchorT = t;
  }
}

// ------------------------------------------------------------------ frame slots

// How early a frame counts as due: a frame goes out up to this long before
// its exact start, so a slot aligned to a frame's start never picks the frame
// before it over a rounding or a slew of a fraction of a millisecond.
export const DUE_EARLY_MS = 2;
// While paused, the paused frame is sent again this often, so controllers that
// blank on silence keep it.
export const KEEPALIVE_MS = 500;

// The frame at media time t, clamped to the sequence: the screen's own frame
// (src/core/show.ts frameAt) with earlyMs 0, or the next one from earlyMs
// before it starts.
export function frameDue(t: number, stepMs: number, frameCount: number, earlyMs = 0): number {
  if (frameCount <= 0) return 0;
  const f = Math.floor((msOf(t) + earlyMs) / stepMs);
  if (!(f > 0)) return 0;
  return f >= frameCount ? frameCount - 1 : f;
}

// The send slots while playing: one every stepMs of real time, whatever the
// speed, so the lights get frames at the sequence's own rate (at 2x every
// other frame goes out, at 0.5x each goes out twice). At 1x each slot is put
// at the start of the frame it sends, so a frame leaves as it comes due.
// While paused, one slot every KEEPALIVE_MS.
export class FrameSlots {
  deadline = 0; // server ms of the next slot
  private lastFrame = -1;
  private lastEpoch = -1;

  // The next slot is now (after a snap: the new frame goes out at once).
  restart(now: number): void {
    this.deadline = now;
  }

  // At a slot: which slot is served (the latest one whose time has come; the
  // ones before it are skipped), how many were skipped, and how late it is.
  serve(now: number, period: number): { deadline: number; skipped: number; lateMs: number } {
    let skipped = 0;
    if (now - this.deadline >= period) {
      skipped = Math.floor((now - this.deadline) / period);
      this.deadline += skipped * period;
    }
    return { deadline: this.deadline, skipped, lateMs: now - this.deadline };
  }

  // A sequence opened again (its frame count may differ): the next pick may go
  // anywhere.
  forget(): void {
    this.lastFrame = -1;
    this.lastEpoch = -1;
  }

  // The frame to send for the slot at `deadline`.
  //
  // Playing: the frame the sound was at offsetMs of real time before
  // `deadline` (positive: the lights run later than the sound, by the same
  // real time at any speed), a little early (DUE_EARLY_MS). The frame never
  // goes back within an epoch: a slew, or the line pulled back to a page whose
  // time held still for a moment, holds the lights instead.
  //
  // Paused: the frame on screen, exactly; nothing is heard, so no offset.
  pick(line: MediaLine, deadline: number, offsetMs: number, stepMs: number, frameCount: number): number {
    let f = line.playing ? frameDue(line.timeAt(deadline - offsetMs), stepMs, frameCount, DUE_EARLY_MS) : frameDue(line.timeAt(deadline), stepMs, frameCount);
    if (line.epoch === this.lastEpoch && line.playing && f < this.lastFrame) f = Math.min(this.lastFrame, frameCount - 1);
    this.lastFrame = f;
    this.lastEpoch = line.epoch;
    return f;
  }

  // Moves on to the slot after the one at `served`. At 1x the next slot is
  // where the line reaches the start of the next frame (offsetMs later), when
  // that is after this slot and within a step and a half of it (the first slot
  // after a start or a seek falls mid-frame; this puts the ones after on frame
  // starts); otherwise, one period on.
  advance(line: MediaLine, served: number, frame: number, offsetMs: number, stepMs: number, period: number): number {
    let next = served + period;
    if (line.playing && line.rate === 1) {
      const reach = line.serverTimeOf(((frame + 1) * stepMs - DUE_EARLY_MS / 2) / 1000);
      const at = reach === undefined ? undefined : reach + offsetMs;
      if (at !== undefined && at > served && at <= served + period * 1.5) next = at;
    }
    this.deadline = next;
    return next;
  }
}

// ------------------------------------------------------------------ stats

export interface SendWindow {
  targetFps: number; // 1000 / stepMs
  achievedFps: number; // slots served per second over the window
  sent: number; // slots served in the window
  late: number; // of those, sent more than half a step after their time
  skipped: number; // slots missed in the window
  jitterP95Ms: number; // 95th percentile of |send time - slot time|
  windowMs: number; // how much playing time the window covers
}

// The last windowMs of playing slots. Paused keep-alives are not counted.
export class SendStats {
  private readonly windowMs: number;
  private readonly slots: { at: number; late: boolean; skipped: number; errMs: number }[] = [];
  private since = -1; // server ms the current stretch of playing began
  totals = { sent: 0, late: 0, skipped: 0 };

  constructor(windowMs = 2000) {
    this.windowMs = windowMs;
  }

  // Playing started (or restarted after a seek): the window starts empty.
  reset(now: number): void {
    this.slots.length = 0;
    this.since = now;
  }

  stop(): void {
    this.slots.length = 0;
    this.since = -1;
  }

  record(now: number, deadline: number, stepMs: number, skipped: number): void {
    const errMs = now - deadline;
    const late = errMs > stepMs / 2;
    this.slots.push({ at: now, late, skipped, errMs: Math.abs(errMs) });
    this.totals.sent++;
    if (late) this.totals.late++;
    this.totals.skipped += skipped;
    this.trim(now);
  }

  private trim(now: number): void {
    while (this.slots.length > 0 && now - this.slots[0].at > this.windowMs) this.slots.shift();
  }

  window(now: number, stepMs: number): SendWindow | undefined {
    if (this.since < 0) return undefined;
    this.trim(now);
    const span = Math.min(this.windowMs, now - this.since);
    const targetFps = 1000 / stepMs;
    let late = 0;
    let skipped = 0;
    const errs: number[] = [];
    for (const s of this.slots) {
      if (s.late) late++;
      skipped += s.skipped;
      errs.push(s.errMs);
    }
    errs.sort((a, b) => a - b);
    const p95 = errs.length === 0 ? 0 : errs[Math.min(errs.length - 1, Math.floor(errs.length * 0.95))];
    return {
      targetFps,
      achievedFps: span > 0 ? (this.slots.length * 1000) / span : targetFps,
      sent: this.slots.length,
      late,
      skipped,
      jitterP95Ms: p95,
      windowMs: span,
    };
  }
}

// ------------------------------------------------------------------ watchdog

// Lapses when nothing has been heard for timeoutMs.
export class Watchdog {
  private last = -Infinity;
  readonly timeoutMs: number;

  constructor(timeoutMs = 1000) {
    this.timeoutMs = timeoutMs;
  }

  feed(now: number): void {
    this.last = now;
  }

  lapsed(now: number): boolean {
    return now - this.last > this.timeoutMs;
  }
}
