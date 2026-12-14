// Text for times and sizes.

import { msOf } from '../../core/timing.ts';
import { frameAt } from '../../core/show.ts';
import type { Look } from '../types.ts';

// m:ss, or h:mm:ss past an hour. Whole seconds, rounded down.
export function clock(seconds: number): string {
  const t = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = s < 10 ? `0${s}` : `${s}`;
  if (h > 0) return `${h}:${m < 10 ? '0' : ''}${m}:${ss}`;
  return `${m}:${ss}`;
}

// m:ss.mmm (h:mm:ss.mmm past an hour), for the paused readout, so a frame can
// be found again. The milliseconds go through msOf, so a time made from whole
// ms (a frame's start) never prints one low.
export function clockMillis(seconds: number): string {
  const ms = Math.max(0, Math.floor(msOf(Number.isFinite(seconds) ? seconds : 0)));
  const frac = ms % 1000;
  return `${clock(Math.floor(ms / 1000))}.${frac < 10 ? '00' : frac < 100 ? '0' : ''}${frac}`;
}

// "1,234": a whole number with thousands separators, the same in every locale.
export function grouped(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

// "frame 5,016 of 16,000": a frame index (from 0) counted from 1.
export function frameText(frame: number, frameCount: number): string {
  return `frame ${grouped(frame + 1)} of ${grouped(frameCount)}`;
}

// The share of pixels on, as the readout writes it: a whole percent, "<1%"
// when some are on but under half a percent, and "100%" only when every one is
// on (99.6% reads "99%", not 100).
export function pixelsPercent(on: number, total: number): string {
  if (!(total > 0) || !(on > 0)) return '0%';
  if (on >= total) return '100%';
  // on * 100 is an exact integer, so an exact half percent stays exactly .5.
  const pct = (on * 100) / total;
  if (pct < 0.5) return '<1%';
  return `${Math.min(99, Math.max(1, Math.round(pct)))}%`;
}

// The share of the display's full light, 0..1, as a whole percent: "0%" when
// there is none, "<1%" when some but under half a percent, "100%" only at full.
export function lightPercent(share: number): string {
  if (!(share > 0)) return '0%';
  if (share >= 1) return '100%';
  const pct = share * 100;
  if (pct < 0.5) return '<1%';
  return `${Math.min(99, Math.max(1, Math.round(pct)))}%`;
}

// "1,234 of 5,678 pixels on · 22% · light 11%".
export function pixelsText(on: number, total: number, light: number): string {
  return `${grouped(on)} of ${grouped(total)} pixels on · ${pixelsPercent(on, total)} · light ${lightPercent(light)}`;
}

// The line's tooltip: what each number counts. ceiling is PlayerState
// lightCeiling. The last line says when the picture leaves controller
// brightness out (the xLights look, or the Scene switch off) and so shows
// brighter than the number.
export function pixelsTitle(ceiling: number, look: Look, controllerBrightness: boolean): string {
  const lines = [
    'Pixels on: any colour above 0 in the sequence.',
    'Light: the light the pixels give as their controllers drive them, against every pixel at full through its controller (100%). Green counts most and blue least, as the eye sees them, and every pixel counts the same, on screen or not. Twice the number is twice the light, which looks less than twice as bright.',
  ];
  if (ceiling < 0.995) lines.push(`Controller brightness holds this display to ${lightPercent(ceiling)} of the light its pixels give at 100%.`);
  if (look === 'faithful') lines.push('The xLights look draws each pixel without its controller’s brightness and gamma, so it shows brighter than this.');
  else if (!controllerBrightness) lines.push('Use controller brightness is off in Scene, so the picture shows brighter than this.');
  return lines.join('\n');
}

// The control bar's time readout. Playing: the time in whole seconds and the
// length. Paused with a sequence open: the time to the millisecond and the
// frame shown (frameAt of the time, as the player picks it), so a frame can be
// told apart and found again.
//
// With a sequence open the readout keeps one size, playing or paused: `wide`
// is the widest it gets (the length to the millisecond, the last frame), laid
// out unseen under it, so play and pause move nothing else in the bar.
export interface Readout {
  now: string;
  total: string;
  frame?: string;
  wide?: { now: string; frame: string };
  label: string; // the whole readout, for screen readers
}

export function clockReadout(s: { time: number; duration: number; playing: boolean; stepMs: number; frameCount: number }): Readout {
  const total = clock(s.duration);
  if (!(s.stepMs > 0) || !(s.frameCount > 0)) {
    const now = clock(s.time);
    return { now, total, label: `${now} of ${total}` };
  }
  const wide = { now: clockMillis(Math.max(s.time, s.duration)), frame: frameText(s.frameCount - 1, s.frameCount) };
  if (s.playing) {
    const now = clock(s.time);
    return { now, total, wide, label: `${now} of ${total}` };
  }
  const now = clockMillis(s.time);
  const frame = frameText(frameAt(s.time, s.stepMs, s.frameCount), s.frameCount);
  return { now, total, frame, wide, label: `${now} of ${total}, ${frame}` };
}

// m:ss.t, for hover and scrub read-outs.
export function clockTenths(seconds: number): string {
  const t = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const tenths = Math.floor(t * 10) % 10;
  return `${clock(t)}.${tenths}`;
}

// "2 minutes 5 seconds", for screen readers.
export function spokenTime(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds));
  const m = Math.floor(t / 60);
  const s = t % 60;
  const parts: string[] = [];
  if (m > 0) parts.push(`${m} minute${m === 1 ? '' : 's'}`);
  parts.push(`${s} second${s === 1 ? '' : 's'}`);
  return parts.join(' ');
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
