// Where a sequence stood when reading it failed, so Try again can open the same
// sequence again and put the viewer back: the time it stopped at, playing or
// paused as it was, and the camera it was looking through. The player takes the
// point when a frame read fails (Player's onError) and uses it when the same
// label is loaded again with `resume` set.

import type { LayoutCamera } from '../core/layout.ts';

export interface ResumePoint {
  label: string; // the sequence it belongs to: its path when the open gives one, else ShowInputs.label
  time: number; // clock seconds
  playing: boolean; // it was playing when the read failed
  cameraName: string; // the saved camera last chosen
  // Where the view was when the mouse, touch or a fly-to had moved it off the
  // saved camera; absent while it was on that camera.
  movedCamera?: LayoutCamera;
}

// What the player takes from a sequence that failed to read.
export function takeResumePoint(label: string, time: number, playing: boolean, cameraName: string, movedCamera?: LayoutCamera): ResumePoint {
  return { label, time: Number.isFinite(time) ? Math.max(0, time) : 0, playing, cameraName, movedCamera };
}

// The point for the sequence being loaded: only the one it was taken from, and
// only when the load asks for it.
export function resumeFor(point: ResumePoint | null, label: string, resume: boolean | undefined): ResumePoint | null {
  return resume === true && point !== null && point.label === label ? point : null;
}

// The point with the camera as it is now: the view can still be changed while
// the error is up, and Try again keeps what the person last chose.
export function withCamera(point: ResumePoint, cameraName: string, movedCamera?: LayoutCamera): ResumePoint {
  return { ...point, cameraName, movedCamera };
}

// The time to seek to in the new load, which can be shorter if the file was
// rendered again.
export function resumeTime(point: ResumePoint, duration: number): number {
  return Math.max(0, Math.min(point.time, duration));
}

// A playing show whose point is at the end stays paused there: playing from the
// end would start over.
export function resumePlaying(point: ResumePoint, duration: number): boolean {
  return point.playing && resumeTime(point, duration) < duration;
}
