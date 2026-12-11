// The Scene panel's settings: the part of the cinematic look a person tunes,
// their slider ranges, and how they are kept between visits. The faithful look
// has no settings; it stays exact.

import { DEFAULT_CINEMATIC } from './render/cinematic.ts';
import type { CinematicOptions } from './render/cinematic.ts';
import { readStored, writeStored } from './stored.ts';
import type { SettingsStore } from './stored.ts';

export type SceneKey = 'bloomStrength' | 'haloGain' | 'haloScale' | 'coreGain' | 'bulbFloor' | 'exposure' | 'ambient' | 'lightGain' | 'haze' | 'vignette';

// The on/off settings, drawn as switches under the sliders.
export type SceneSwitchKey = 'controllerBrightness';

// The sliders and switches tune the night; timeOfDay (0 night, 0.5 dusk, 1
// day) blends them toward fixed day values (render/daylight.ts).
export type SceneSettings = Pick<CinematicOptions, SceneKey | SceneSwitchKey | 'timeOfDay'>;

export interface SceneSwitch {
  key: SceneSwitchKey;
  label: string;
  hint: string;
}

export interface SceneControl {
  key: SceneKey;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
  format(v: number): string;
}

const percent = (v: number): string => `${Math.round(v * 100)}%`;
const times = (v: number): string => `${v.toFixed(1)}×`;

// In the order the panel lists them.
export const SCENE_CONTROLS: readonly SceneControl[] = [
  { key: 'bloomStrength', label: 'Glow', hint: 'Soft light spread over the whole picture', min: 0, max: 0.3, step: 0.01, format: percent },
  { key: 'haloGain', label: 'Bulb halo', hint: 'Glow drawn around each lit bulb', min: 0, max: 1.5, step: 0.05, format: percent },
  { key: 'haloScale', label: 'Halo size', hint: 'How far each halo reaches, in bulb widths', min: 1, max: 10, step: 0.5, format: times },
  { key: 'coreGain', label: 'Bulb brightness', hint: 'How hot a full-on bulb is drawn', min: 1, max: 20, step: 0.5, format: (v) => v.toFixed(1) },
  { key: 'bulbFloor', label: 'Smallest bulb', hint: "Small or far-off bulbs are drawn at least this big, as a share of the prop's xLights pixel size", min: 0, max: 1, step: 0.05, format: percent },
  { key: 'exposure', label: 'Exposure', hint: 'Brightness of the whole picture', min: 0.25, max: 3, step: 0.05, format: times },
  { key: 'ambient', label: 'House light', hint: 'Moonlight on the house and yard', min: 0, max: 0.5, step: 0.01, format: percent },
  { key: 'lightGain', label: 'Light spill', hint: 'How much the show lights up the house', min: 0, max: 3, step: 0.1, format: times },
  { key: 'haze', label: 'Haze', hint: "Mist in the air, so flood lamps' beams show", min: 0, max: 1, step: 0.05, format: percent },
  { key: 'vignette', label: 'Vignette', hint: 'Darkening toward the corners', min: 0, max: 0.6, step: 0.01, format: percent },
];

export interface TimeOfDayControl {
  key: 'timeOfDay';
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
  marks: readonly { value: number; label: string }[];
  format(v: number): string;
}

// The slider at the top of the panel, with a mark at night, dusk and day.
export const TIME_OF_DAY: TimeOfDayControl = {
  key: 'timeOfDay',
  label: 'Time of day',
  hint: 'Toward Day the sky turns blue, the sun lights the house and the glow around the lights fades',
  min: 0,
  max: 1,
  step: 0.05,
  marks: [
    { value: 0, label: 'Night' },
    { value: 0.5, label: 'Dusk' },
    { value: 1, label: 'Day' },
  ],
  format: (v) => {
    const mark = TIME_OF_DAY.marks.find((m) => Math.abs(m.value - v) < 1e-6);
    if (mark) return mark.label;
    return v < 0.5 ? 'Night to dusk' : 'Dusk to day';
  },
};

export const SCENE_SWITCHES: readonly SceneSwitch[] = [
  {
    key: 'controllerBrightness',
    label: 'Use controller brightness',
    hint: "Each prop on a pixel port shines at the brightness and gamma its controller drives it with: the prop's own setting, else its controller's default",
  },
];

export const DEFAULT_SCENE: SceneSettings = Object.freeze({
  ...(Object.fromEntries(SCENE_CONTROLS.map((c) => [c.key, DEFAULT_CINEMATIC[c.key]])) as Pick<CinematicOptions, SceneKey>),
  ...(Object.fromEntries(SCENE_SWITCHES.map((c) => [c.key, DEFAULT_CINEMATIC[c.key]])) as Pick<CinematicOptions, SceneSwitchKey>),
  timeOfDay: DEFAULT_CINEMATIC.timeOfDay,
});

export const SCENE_STORAGE_KEY = 'xlwv.scene.v1';

// Settings from anything: each known slider key that is a finite number is
// clamped to its slider's range and each switch key that is a boolean is kept;
// everything else takes the base value (so a copy saved before a switch existed
// loads with that switch at its default, and one saved before the time of day
// existed loads at night). Unknown keys are dropped.
export function cleanScene(raw: unknown, base: SceneSettings = DEFAULT_SCENE): SceneSettings {
  const src = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = { ...base };
  for (const c of SCENE_CONTROLS) {
    const v = src[c.key];
    if (typeof v === 'number' && Number.isFinite(v)) out[c.key] = Math.min(c.max, Math.max(c.min, v));
  }
  for (const c of SCENE_SWITCHES) {
    const v = src[c.key];
    if (typeof v === 'boolean') out[c.key] = v;
  }
  const t = src.timeOfDay;
  if (typeof t === 'number' && Number.isFinite(t)) out.timeOfDay = Math.min(TIME_OF_DAY.max, Math.max(TIME_OF_DAY.min, t));
  return out;
}

export function sameScene(a: SceneSettings, b: SceneSettings): boolean {
  return SCENE_CONTROLS.every((c) => a[c.key] === b[c.key]) && SCENE_SWITCHES.every((c) => a[c.key] === b[c.key]) && a.timeOfDay === b.timeOfDay;
}

// The saved settings, or the defaults when nothing is saved or it cannot be read.
export function loadScene(store: SettingsStore | undefined): SceneSettings {
  return readStored(store, SCENE_STORAGE_KEY, (raw) => cleanScene(raw), () => ({ ...DEFAULT_SCENE }));
}

// Saves the settings; the defaults clear the saved copy (stored.ts writeStored).
export function saveScene(store: SettingsStore | undefined, s: SceneSettings): void {
  writeStored(store, SCENE_STORAGE_KEY, s, sameScene(s, DEFAULT_SCENE));
}
