// The Scene panel's settings (src/web/scene.ts): clamping, saving and loading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanScene, DEFAULT_SCENE, loadScene, SCENE_CONTROLS, SCENE_STORAGE_KEY, SCENE_SWITCHES, sameScene, saveScene, TIME_OF_DAY } from '../src/web/scene.ts';
import type { SettingsStore } from '../src/web/stored.ts';
import { DEFAULT_CINEMATIC } from '../src/web/render/cinematic.ts';

class MapStore implements SettingsStore {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

class ThrowingStore implements SettingsStore {
  getItem(): string | null {
    throw new Error('blocked');
  }
  setItem(): void {
    throw new Error('quota');
  }
  removeItem(): void {
    throw new Error('blocked');
  }
}

test('the defaults are the cinematic look defaults, inside each slider range', () => {
  for (const c of SCENE_CONTROLS) {
    assert.equal(DEFAULT_SCENE[c.key], DEFAULT_CINEMATIC[c.key], c.key);
    assert.ok(c.min <= DEFAULT_SCENE[c.key] && DEFAULT_SCENE[c.key] <= c.max, `${c.key} default in range`);
    assert.ok(c.min < c.max && c.step > 0, `${c.key} range`);
  }
  assert.equal(new Set(SCENE_CONTROLS.map((c) => c.key)).size, SCENE_CONTROLS.length);
});

test('Haze is a slider from 0 to 100%, off by default, and a copy saved before it existed loads with it off', () => {
  const haze = SCENE_CONTROLS.find((c) => c.key === 'haze');
  assert.ok(haze);
  assert.equal(haze.min, 0);
  assert.equal(haze.max, 1);
  assert.equal(DEFAULT_SCENE.haze, 0);
  assert.equal(cleanScene({ haze: 4 }).haze, 1);
  assert.equal(cleanScene({ exposure: 1.5 }).haze, 0);
});

test('cleanScene clamps to the range and drops what is not a finite number', () => {
  const s = cleanScene({
    bloomStrength: 5,
    haloGain: -1,
    haloScale: Number.NaN,
    coreGain: Number.POSITIVE_INFINITY,
    exposure: '2',
    ambient: null,
    vignette: 0.3,
    unknown: 7,
  });
  assert.equal(s.bloomStrength, 0.3);
  assert.equal(s.haloGain, 0);
  assert.equal(s.haloScale, DEFAULT_SCENE.haloScale);
  assert.equal(s.coreGain, DEFAULT_SCENE.coreGain);
  assert.equal(s.exposure, DEFAULT_SCENE.exposure);
  assert.equal(s.ambient, DEFAULT_SCENE.ambient);
  assert.equal(s.vignette, 0.3);
  assert.ok(!('unknown' in s));
  for (const raw of [null, undefined, 3, 'x', []]) assert.deepEqual(cleanScene(raw), DEFAULT_SCENE);
});

test('cleanScene keeps the base for keys a change leaves out or sets undefined', () => {
  const base = { ...DEFAULT_SCENE, exposure: 2 };
  const s = cleanScene({ vignette: 0.1, haloGain: undefined }, base);
  assert.equal(s.exposure, 2);
  assert.equal(s.vignette, 0.1);
  assert.equal(s.haloGain, DEFAULT_SCENE.haloGain);
});

test('settings saved are loaded back, and the defaults clear the saved copy', () => {
  const store = new MapStore();
  assert.deepEqual(loadScene(store), DEFAULT_SCENE);
  const tuned = { ...DEFAULT_SCENE, bloomStrength: 0.12, exposure: 1.5 };
  saveScene(store, tuned);
  assert.ok(store.map.has(SCENE_STORAGE_KEY));
  assert.ok(sameScene(loadScene(store), tuned));
  saveScene(store, { ...DEFAULT_SCENE });
  assert.ok(!store.map.has(SCENE_STORAGE_KEY));
  assert.deepEqual(loadScene(store), DEFAULT_SCENE);
});

test('a damaged or out-of-range saved copy loads as defaults or clamped values', () => {
  const store = new MapStore();
  store.setItem(SCENE_STORAGE_KEY, '{not json');
  assert.deepEqual(loadScene(store), DEFAULT_SCENE);
  store.setItem(SCENE_STORAGE_KEY, JSON.stringify({ exposure: 99, haloGain: 'loud' }));
  const s = loadScene(store);
  assert.equal(s.exposure, 3);
  assert.equal(s.haloGain, DEFAULT_SCENE.haloGain);
});

test('no storage, or storage that throws, falls back without throwing', () => {
  assert.deepEqual(loadScene(undefined), DEFAULT_SCENE);
  assert.deepEqual(loadScene(new ThrowingStore()), DEFAULT_SCENE);
  saveScene(undefined, DEFAULT_SCENE);
  saveScene(new ThrowingStore(), { ...DEFAULT_SCENE, exposure: 2 });
});

test('"Use controller brightness" is a switch, on by default, matching the cinematic default', () => {
  assert.deepEqual(
    SCENE_SWITCHES.map((c) => c.key),
    ['controllerBrightness'],
  );
  assert.equal(DEFAULT_SCENE.controllerBrightness, true);
  assert.equal(DEFAULT_CINEMATIC.controllerBrightness, true);
  assert.ok(!SCENE_CONTROLS.some((c) => (c.key as string) === 'controllerBrightness'), 'not a slider');
});

test('cleanScene keeps only a real boolean for the switch', () => {
  assert.equal(cleanScene({ controllerBrightness: false }).controllerBrightness, false);
  for (const v of ['false', 0, 1, null, 'yes']) assert.equal(cleanScene({ controllerBrightness: v }).controllerBrightness, true, String(v));
  // a change that leaves it out keeps the base
  assert.equal(cleanScene({ exposure: 2 }, { ...DEFAULT_SCENE, controllerBrightness: false }).controllerBrightness, false);
  assert.ok(!sameScene({ ...DEFAULT_SCENE, controllerBrightness: false }, DEFAULT_SCENE));
});

test('the switch is saved; a copy saved before it existed loads with it on', () => {
  const store = new MapStore();
  saveScene(store, { ...DEFAULT_SCENE, controllerBrightness: false });
  assert.ok(store.map.has(SCENE_STORAGE_KEY), 'switch off alone is not the defaults');
  assert.equal(loadScene(store).controllerBrightness, false);
  // an older saved copy: sliders only
  const old: Record<string, number> = {};
  for (const c of SCENE_CONTROLS) old[c.key] = DEFAULT_SCENE[c.key];
  old.exposure = 1.5;
  store.setItem(SCENE_STORAGE_KEY, JSON.stringify(old));
  const s = loadScene(store);
  assert.equal(s.controllerBrightness, true);
  assert.equal(s.exposure, 1.5);
  // back on with everything else default clears the saved copy
  saveScene(store, { ...DEFAULT_SCENE });
  assert.ok(!store.map.has(SCENE_STORAGE_KEY));
});

test('the loaded defaults are a copy, never the frozen defaults', () => {
  const s = loadScene(new MapStore());
  s.exposure = 2;
  assert.equal(DEFAULT_SCENE.exposure, DEFAULT_CINEMATIC.exposure);
});

test('Time of day starts at Night and marks Night, Dusk and Day', () => {
  assert.equal(DEFAULT_SCENE.timeOfDay, 0);
  assert.equal(TIME_OF_DAY.min, 0);
  assert.equal(TIME_OF_DAY.max, 1);
  assert.deepEqual(
    TIME_OF_DAY.marks.map((m) => [m.value, m.label]),
    [[0, 'Night'], [0.5, 'Dusk'], [1, 'Day']],
  );
  // every mark is a slider position
  for (const m of TIME_OF_DAY.marks) assert.ok(Math.abs(Math.round(m.value / TIME_OF_DAY.step) * TIME_OF_DAY.step - m.value) < 1e-9);
  assert.equal(TIME_OF_DAY.format(0), 'Night');
  assert.equal(TIME_OF_DAY.format(0.5), 'Dusk');
  assert.equal(TIME_OF_DAY.format(1), 'Day');
  assert.equal(TIME_OF_DAY.format(0.25), 'Night to dusk');
  assert.equal(TIME_OF_DAY.format(0.75), 'Dusk to day');
  assert.ok(!SCENE_CONTROLS.some((c) => (c.key as string) === 'timeOfDay'), 'not one of the night sliders');
});

test('cleanScene clamps the time of day to 0..1 and keeps the base for anything else', () => {
  assert.equal(cleanScene({ timeOfDay: 2 }).timeOfDay, 1);
  assert.equal(cleanScene({ timeOfDay: -1 }).timeOfDay, 0);
  assert.equal(cleanScene({ timeOfDay: 0.5 }).timeOfDay, 0.5);
  for (const v of ['0.5', null, Number.NaN, Number.POSITIVE_INFINITY, true]) assert.equal(cleanScene({ timeOfDay: v }).timeOfDay, 0, String(v));
  assert.equal(cleanScene({ exposure: 2 }, { ...DEFAULT_SCENE, timeOfDay: 0.75 }).timeOfDay, 0.75);
});

test('a time of day alone is saved and survives a reload; Night clears the saved copy', () => {
  const store = new MapStore();
  const dusk = { ...DEFAULT_SCENE, timeOfDay: 0.5 };
  assert.ok(!sameScene(dusk, DEFAULT_SCENE), 'dusk is not the defaults');
  saveScene(store, dusk);
  assert.ok(store.map.has(SCENE_STORAGE_KEY));
  const back = loadScene(store);
  assert.equal(back.timeOfDay, 0.5);
  assert.ok(sameScene(back, dusk));
  saveScene(store, { ...back, timeOfDay: 0 });
  assert.ok(!store.map.has(SCENE_STORAGE_KEY));
});

test('a Scene saved before Time of day existed loads at Night with its own settings', () => {
  const store = new MapStore();
  const old: Record<string, number | boolean> = {};
  for (const c of SCENE_CONTROLS) old[c.key] = DEFAULT_SCENE[c.key];
  for (const c of SCENE_SWITCHES) old[c.key] = DEFAULT_SCENE[c.key];
  old.haloGain = 0.9;
  old.controllerBrightness = false;
  store.setItem(SCENE_STORAGE_KEY, JSON.stringify(old));
  const s = loadScene(store);
  assert.equal(s.timeOfDay, 0);
  assert.equal(s.haloGain, 0.9);
  assert.equal(s.controllerBrightness, false);
});
