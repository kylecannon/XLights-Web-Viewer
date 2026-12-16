// The song's volume: the player bar's speaker button and slider, and M. The
// level is the slider's position, 0 to 100; muted silences the song and keeps
// the level for when it is unmuted. Both are kept between visits in this
// browser (stored.ts) and reach the other open tabs.
//
// The gain is the level squared: a slider at half sounds about half as loud
// (-12 dB), where a straight line would leave most of its travel near full
// volume. 10% is -40 dB.
//
// The gain is applied after the recording's tap, before the speakers
// (audio.ts setSongVolume), so it changes what is heard and nothing else: a
// recording keeps the song at full level, and the clock's sync is untouched.

import { readStored, writeStored } from './stored.ts';
import type { SettingsStore } from './stored.ts';

export interface VolumeSettings {
  level: number; // 0..100, whole percent: the slider's position
  muted: boolean;
}

export const DEFAULT_VOLUME: VolumeSettings = Object.freeze({ level: 100, muted: false });

// The level a mute toggle unmutes to when the slider is at 0, so M and the
// button always bring sound back.
export const UNMUTE_LEVEL = 50;

export const VOLUME_STORAGE_KEY = 'xlwv.volume.v1';

// A level the slider can show: a whole percent, clamped to 0..100; not a
// number keeps base.
function cleanLevel(v: unknown, base: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return base;
  return Math.min(100, Math.max(0, Math.round(v)));
}

// Settings from anything: a level inside 0..100 and a boolean muted are kept,
// anything else takes the base value.
export function cleanVolume(raw: unknown, base: VolumeSettings = DEFAULT_VOLUME): VolumeSettings {
  const src = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const level = typeof src.level === 'number' && src.level >= 0 && src.level <= 100 ? cleanLevel(src.level, base.level) : base.level;
  const muted = typeof src.muted === 'boolean' ? src.muted : base.muted;
  return { level, muted };
}

export function sameVolume(a: VolumeSettings, b: VolumeSettings): boolean {
  return a.level === b.level && a.muted === b.muted;
}

// The song's gain for the settings: 0 muted, else the level squared.
export function volumeGain(v: VolumeSettings): number {
  if (v.muted) return 0;
  const x = cleanLevel(v.level, 100) / 100;
  return x * x;
}

// Silent: muted, or the slider at 0.
export function isSilent(v: VolumeSettings): boolean {
  return v.muted || v.level === 0;
}

// The button and M: mute, or unmute; unmuting (or "unmuting" a slider at 0)
// with the slider at 0 sets it to UNMUTE_LEVEL.
export function toggleMute(v: VolumeSettings): VolumeSettings {
  if (isSilent(v)) return { level: v.level === 0 ? UNMUTE_LEVEL : v.level, muted: false };
  return { level: v.level, muted: true };
}

// The slider moved to level: that level, unmuted (moving the slider is asking
// to hear it), except that a move to 0 keeps muted as it was.
export function setLevel(v: VolumeSettings, level: number): VolumeSettings {
  const l = cleanLevel(level, v.level);
  return { level: l, muted: l === 0 ? v.muted : false };
}

// The slider's aria-valuetext and the button's title: "Volume 60%",
// "Volume 60%, muted".
export function volumeText(v: VolumeSettings): string {
  return `Volume ${v.level}%${v.muted ? ', muted' : ''}`;
}

// The saved settings, or the defaults when nothing is saved or it cannot be read.
export function loadVolume(store: SettingsStore | undefined): VolumeSettings {
  return readStored(store, VOLUME_STORAGE_KEY, (raw) => cleanVolume(raw), () => ({ ...DEFAULT_VOLUME }));
}

// Saves the settings; the defaults clear the saved copy.
export function saveVolume(store: SettingsStore | undefined, v: VolumeSettings): void {
  writeStored(store, VOLUME_STORAGE_KEY, v, sameVolume(v, DEFAULT_VOLUME));
}
