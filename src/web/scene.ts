// The Scene panel's settings: the part of the cinematic look a person tunes,
// their slider ranges, and how they are kept between visits. The faithful look
// has no settings; it stays exact.

import { DEFAULT_CINEMATIC } from './render/cinematic.ts';
import type { CinematicOptions } from './render/cinematic.ts';

export type SceneKey = 'bloomStrength' | 'haloGain' | 'haloScale' | 'coreGain' | 'bulbFloor' | 'exposure' | 'ambient' | 'lightGain' | 'vignette';

// The on/off settings, drawn as switches under the sliders.
export type SceneSwitchKey = 'controllerBrightness';

export type SceneSettings = Pick<CinematicOptions, SceneKey | SceneSwitchKey>;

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
  { key: 'vignette', label: 'Vignette', hint: 'Darkening toward the corners', min: 0, max: 0.6, step: 0.01, format: percent },
];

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
});

export const SCENE_STORAGE_KEY = 'xlwv.scene.v1';

// Settings from anything: each known slider key that is a finite number is
// clamped to its slider's range and each switch key that is a boolean is kept;
// everything else takes the base value (so a copy saved before a switch existed
// loads with that switch at its default). Unknown keys are dropped.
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
  return out;
}

export function sameScene(a: SceneSettings, b: SceneSettings): boolean {
  return SCENE_CONTROLS.every((c) => a[c.key] === b[c.key]) && SCENE_SWITCHES.every((c) => a[c.key] === b[c.key]);
}

// The part of Storage these use, so tests can pass a Map-backed stand-in.
export interface SceneStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

// The saved settings, or the defaults when nothing is saved or it cannot be read.
export function loadScene(store: SceneStore | undefined): SceneSettings {
  if (!store) return { ...DEFAULT_SCENE };
  try {
    const text = store.getItem(SCENE_STORAGE_KEY);
    return text === null ? { ...DEFAULT_SCENE } : cleanScene(JSON.parse(text));
  } catch {
    return { ...DEFAULT_SCENE };
  }
}

// Saves the settings; the defaults clear the saved copy, so a later change of
// the defaults reaches people who never moved a slider. A full or blocked
// storage is ignored: the settings then last until the page closes.
export function saveScene(store: SceneStore | undefined, s: SceneSettings): void {
  if (!store) return;
  try {
    if (sameScene(s, DEFAULT_SCENE)) store.removeItem(SCENE_STORAGE_KEY);
    else store.setItem(SCENE_STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Private mode or quota: keep going without saving.
  }
}

// localStorage when the page may use it, else undefined (reading it can throw).
export function browserSceneStore(): SceneStore | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
