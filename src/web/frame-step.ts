// Stepping one sequence frame (one fseq step, stepMs) forward or back, with
// the song's sound for the frame landed on.
//
// The frame shown is frameAt(time) = floor(time in ms / stepMs), clamped to
// the sequence (core/show.ts). A step goes from that frame to its neighbour:
// forward to frame + 1, back to frame - 1, whatever part of the frame the time
// is in, clamped to the first and last frame. The time set is the target
// frame's start, checked against frameAt so floating point never shows the
// frame next to it. At either end a step lands on the end frame's start (from
// mid-frame, or from past the sequence's end when the song runs longer, which
// moves the time back to the last frame), and once there it goes nowhere.
//
// The sound is the song's slice for the frame landed on (AudioClock.playFrame).
// Player and the tests drive it through stepClock; FakePlayer uses the maths.

import { frameAt } from '../core/show.ts';
import type { Clock } from './audio.ts';

export type StepDirection = 1 | -1;

// The frame a step goes to from `time`, clamped to the sequence, or undefined
// when the step goes nowhere: already at the start of the first or last frame
// (to the millisecond the readout shows), or no sequence.
export function stepTarget(time: number, stepMs: number, frameCount: number, direction: StepDirection): number | undefined {
  if (!(frameCount > 0) || !(stepMs > 0)) return undefined;
  const shown = frameAt(time, stepMs, frameCount);
  const target = Math.max(0, Math.min(frameCount - 1, shown + direction));
  if (target !== shown) return target;
  return time - frameStart(target, stepMs, frameCount) < AT_START_S ? undefined : target;
}

// One microsecond, the resolution msOf keeps (core/timing.ts).
const NUDGE_S = 1e-6;
// Within a millisecond of a frame's start the readout shows the start itself.
const AT_START_S = 1e-3;

// The start of a frame in seconds, nudged by a microsecond at a time until
// frameAt gives that frame back.
export function frameStart(frame: number, stepMs: number, frameCount: number): number {
  let t = (frame * stepMs) / 1000;
  for (let i = 0; i < 4 && frameAt(t, stepMs, frameCount) < frame; i++) t += NUDGE_S;
  for (let i = 0; i < 4 && t > 0 && frameAt(t, stepMs, frameCount) > frame; i++) t -= NUDGE_S;
  return t;
}

// The part of AudioClock a step plays its sound through.
export interface FrameSoundPlayer {
  playFrame(frame: number, stepMs: number): Promise<void>;
}

// One step on a clock: pauses it if it plays, then puts it at the target
// frame's start and plays that frame's sound on `song` (null: no song, silent).
// Returns the frame stepped to, or undefined when the step went nowhere (at the
// start of the first or last frame), which leaves the clock where it was and is
// silent, so a key held at either end stops there.
export function stepClock(clock: Clock, song: FrameSoundPlayer | null, stepMs: number, frameCount: number, direction: StepDirection): number | undefined {
  if (clock.playing) clock.pause();
  const target = stepTarget(clock.time, stepMs, frameCount, direction);
  if (target === undefined) return undefined;
  clock.seek(frameStart(target, stepMs, frameCount));
  if (song) void song.playFrame(target, stepMs);
  return target;
}

// Why the step buttons and keys do nothing now, or undefined when they work.
export function frameStepBlocked(s: { recording: { active: boolean }; frameCount: number }): string | undefined {
  if (s.recording.active) return 'Not while recording.';
  if (s.frameCount <= 0) return 'No sequence is open.';
  return undefined;
}
