// The Scene drawer's Controls: how fast the camera answers each gesture, as a
// person tunes it. They apply in both looks and are kept between visits like
// the Scene settings (scene.ts), under their own key. Each speed is stored as
// a multiple of the camera's default rate (camera.ts), and the wheel as the
// percent one notch zooms, so the defaults reproduce those rates exactly.

import { DEGREES_PER_PX, ORBIT_PX_PER_DEGREE, PINCH_GAIN } from './camera.ts';
import type { CameraRates } from './camera.ts';
import { readStored, writeStored } from './stored.ts';
import type { SettingsStore } from './stored.ts';

export type ControlKey = 'pinchSpeed' | 'swipeSpeed' | 'dragSpeed' | 'wheelPercent';

export type ControlSettings = Record<ControlKey, number>;

export interface ControlSlider {
  key: ControlKey;
  label: string;
  hint: string;
  // How fast a gesture turns the view: a 2D layout pans instead, following
  // the pointer, so its drawer leaves these out.
  turn?: true;
  // The values accepted, saved or set: a value outside them is not used.
  min: number;
  max: number;
  def: number; // the default
  // The range input's own scale: position = toSlider(value). Its stops always
  // include the default's position.
  slider: { min: number; max: number; step: number };
  toSlider(v: number): number;
  fromSlider(p: number): number;
  format(v: number): string;
}

const times = (v: number): string => `${v.toFixed(2)}×`;
const percent = (v: number): string => `${Math.round(v)}%`;

// A slider straight on the value.
function linear(min: number, max: number, step: number): Pick<ControlSlider, 'slider' | 'toSlider' | 'fromSlider'> {
  return { slider: { min, max, step }, toSlider: (v) => v, fromSlider: (p) => p };
}

// LOG_STOPS positions per doubling, counted from 1 (the default) so 1 is a
// stop and a position read back gives the same value bit for bit; the ends
// are the stops just inside min and max.
const LOG_STOPS = 10;
function logSlider(min: number, max: number): Pick<ControlSlider, 'slider' | 'toSlider' | 'fromSlider'> {
  return {
    slider: { min: Math.ceil(Math.log2(min) * LOG_STOPS), max: Math.floor(Math.log2(max) * LOG_STOPS), step: 1 },
    toSlider: (v) => Math.round(Math.log2(v) * LOG_STOPS),
    fromSlider: (p) => 2 ** (p / LOG_STOPS),
  };
}

// In the order the drawer lists them.
export const CONTROL_SLIDERS: readonly ControlSlider[] = [
  {
    key: 'pinchSpeed',
    label: 'Pinch zoom speed',
    hint: 'Trackpad pinch, in every browser. A pinch on a touch screen follows the fingers.',
    min: 0.2,
    max: 4,
    def: 1,
    ...logSlider(0.2, 4),
    format: times,
  },
  {
    key: 'swipeSpeed',
    label: 'Swipe turn speed',
    hint: 'How far a trackpad two-finger swipe turns the view',
    turn: true,
    min: 0.25,
    max: 3,
    def: 1,
    ...linear(0.25, 3, 0.05),
    format: times,
  },
  {
    key: 'dragSpeed',
    label: 'Drag turn speed',
    hint: 'Mouse drag, trackpad click and drag, and one finger on a touch screen',
    turn: true,
    min: 0.25,
    max: 3,
    def: 1,
    ...linear(0.25, 3, 0.05),
    format: times,
  },
  {
    key: 'wheelPercent',
    label: 'Wheel zoom per notch',
    hint: 'How far one mouse-wheel notch zooms',
    min: 2,
    max: 30,
    def: 10,
    ...linear(2, 30, 1),
    format: percent,
  },
];

export const DEFAULT_CONTROLS: ControlSettings = Object.freeze(Object.fromEntries(CONTROL_SLIDERS.map((c) => [c.key, c.def])) as ControlSettings);

export const CONTROLS_STORAGE_KEY = 'xlwv.controls.v1';

// Settings from anything: each known key whose value is a finite number inside
// its range is kept; anything else (missing, not a number, out of range) takes
// the base value. Unknown keys are dropped.
export function cleanControls(raw: unknown, base: ControlSettings = DEFAULT_CONTROLS): ControlSettings {
  const src = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = { ...base };
  for (const c of CONTROL_SLIDERS) {
    const v = src[c.key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= c.min && v <= c.max) out[c.key] = v;
  }
  return out;
}

export function sameControls(a: ControlSettings, b: ControlSettings): boolean {
  return CONTROL_SLIDERS.every((c) => a[c.key] === b[c.key]);
}

// The saved settings, or the defaults when nothing is saved or it cannot be read.
export function loadControls(store: SettingsStore | undefined): ControlSettings {
  return readStored(store, CONTROLS_STORAGE_KEY, (raw) => cleanControls(raw), () => ({ ...DEFAULT_CONTROLS }));
}

// Saves the settings; the defaults clear the saved copy.
export function saveControls(store: SettingsStore | undefined, c: ControlSettings): void {
  writeStored(store, CONTROLS_STORAGE_KEY, c, sameControls(c, DEFAULT_CONTROLS));
}

// The camera rates for the settings (OrbitController.setRates). At the
// defaults they are camera.ts's constants exactly.
export function cameraRates(c: ControlSettings): CameraRates {
  return {
    pinchGain: PINCH_GAIN * c.pinchSpeed,
    orbitPxPerDegree: ORBIT_PX_PER_DEGREE / c.swipeSpeed,
    degreesPerPx: DEGREES_PER_PX * c.dragSpeed,
    notchZoom: 1 - c.wheelPercent / 100, // 1 - 10 / 100 is NOTCH_ZOOM (0.9) exactly
  };
}

// The part of OrbitController applyControls sets.
export interface RatesTarget {
  setRates(changes: Partial<CameraRates>): void;
}

// Player.setControls: the settings in use after changes (cleaned against
// current), with camera set to their rates. Undefined, and camera left alone,
// when nothing changed.
export function applyControls(camera: RatesTarget, current: ControlSettings, changes: Partial<ControlSettings>): ControlSettings | undefined {
  const controls = cleanControls(changes, current);
  if (sameControls(controls, current)) return undefined;
  camera.setRates(cameraRates(controls));
  return controls;
}
