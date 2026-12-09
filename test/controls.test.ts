// The Scene drawer's Controls (src/web/controls.ts): the gesture speeds, their
// sliders, saving and loading them, and keeping them in step between tabs
// (src/web/stored.ts keepStored, which the Scene settings use too).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyControls,
  cameraRates,
  cleanControls,
  CONTROL_SLIDERS,
  CONTROLS_STORAGE_KEY,
  DEFAULT_CONTROLS,
  loadControls,
  sameControls,
  saveControls,
} from '../src/web/controls.ts';
import type { ControlSettings } from '../src/web/controls.ts';
import { DEFAULT_CAMERA_RATES, DEGREES_PER_PX, NOTCH_ZOOM, ORBIT_PX_PER_DEGREE, OrbitController, PINCH_GAIN } from '../src/web/camera.ts';
import { DEFAULT_SCENE, loadScene, SCENE_STORAGE_KEY, saveScene } from '../src/web/scene.ts';
import type { SceneSettings } from '../src/web/scene.ts';
import { keepStored } from '../src/web/stored.ts';
import type { SettingsStore, StorageEvents } from '../src/web/stored.ts';
import { FakePlayer } from '../src/web/ui/fake-player.ts';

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

// A window's storage events, fired by hand as another tab's write would.
class FakeWindow implements StorageEvents {
  private readonly fns = new Set<(e: { key: string | null }) => void>();
  addEventListener(_type: 'storage', fn: (e: { key: string | null }) => void): void {
    this.fns.add(fn);
  }
  removeEventListener(_type: 'storage', fn: (e: { key: string | null }) => void): void {
    this.fns.delete(fn);
  }
  get count(): number {
    return this.fns.size;
  }
  storage(key: string | null): void {
    for (const fn of this.fns) fn({ key });
  }
}

const slider = (key: string) => {
  const c = CONTROL_SLIDERS.find((s) => s.key === key);
  assert.ok(c, key);
  return c;
};

// ------------------------------------------------------------------ the sliders

test('the defaults are 1x for each speed and 10% a wheel notch, and give the camera constants exactly', () => {
  assert.deepEqual({ ...DEFAULT_CONTROLS }, { pinchSpeed: 1, swipeSpeed: 1, dragSpeed: 1, wheelPercent: 10 });
  const r = cameraRates(DEFAULT_CONTROLS);
  assert.ok(r.pinchGain === PINCH_GAIN, 'pinch');
  assert.ok(r.orbitPxPerDegree === ORBIT_PX_PER_DEGREE, 'swipe');
  assert.ok(r.degreesPerPx === DEGREES_PER_PX, 'drag');
  assert.ok(r.notchZoom === NOTCH_ZOOM, 'wheel notch');
  assert.deepEqual(r, { ...DEFAULT_CAMERA_RATES });
});

test('each slider can halve and double its rate, holds its default, and ends inside its range', () => {
  for (const c of CONTROL_SLIDERS) {
    assert.ok(c.fromSlider(c.slider.min) <= c.def / 2, `${c.key} halves`);
    assert.ok(c.fromSlider(c.slider.max) >= c.def * 2, `${c.key} doubles`);
    // the default is a stop of the range input
    const p0 = c.toSlider(c.def);
    assert.equal(c.fromSlider(p0), c.def, `${c.key} default round-trips exactly`);
    const stops = (p0 - c.slider.min) / c.slider.step;
    assert.ok(Math.abs(stops - Math.round(stops)) < 1e-9, `${c.key} default is a stop`);
    // both ends give accepted values
    for (const end of [c.slider.min, c.slider.max]) {
      const v = c.fromSlider(end);
      assert.ok(v >= c.min && v <= c.max, `${c.key} end ${end} -> ${v} in ${c.min}..${c.max}`);
      assert.equal(cleanControls({ [c.key]: v })[c.key], v, `${c.key} end value is kept`);
    }
  }
  // the wheel: 2% .. 30%, so 5% and 20% are in reach
  const w = slider('wheelPercent');
  assert.deepEqual([w.min, w.max], [2, 30]);
});

test('pinch is a log slider from 0.2x to 4x, every stop reads back the same and shows its own label', () => {
  const c = slider('pinchSpeed');
  assert.equal(c.fromSlider(c.slider.max), 4);
  assert.ok(Math.abs(c.fromSlider(c.slider.min) - 0.2) < 0.01, `bottom near 0.2x, got ${c.fromSlider(c.slider.min)}`);
  const labels: string[] = [];
  let last = 0;
  for (let p = c.slider.min; p <= c.slider.max; p += c.slider.step) {
    const v = c.fromSlider(p);
    assert.equal(c.toSlider(v), p, `stop ${p} round-trips`);
    assert.ok(v > last, 'rising');
    // equal steps in ratio: a log scale
    if (last > 0) assert.ok(Math.abs(v / last - c.fromSlider(c.slider.step)) < 1e-9);
    last = v;
    labels.push(c.format(v));
  }
  assert.equal(new Set(labels).size, labels.length, 'no two stops print the same');
  assert.equal(c.format(1), '1.00×');
});

test('the orbit sliders run 0.25x to 3x and the wheel shows a percent', () => {
  for (const key of ['swipeSpeed', 'dragSpeed']) {
    const c = slider(key);
    assert.deepEqual([c.slider.min, c.slider.max], [0.25, 3]);
    assert.equal(c.format(1.5), '1.50×');
  }
  assert.equal(slider('wheelPercent').format(10), '10%');
});

// ------------------------------------------------------------------ validation

test('cleanControls keeps in-range numbers; missing, damaged or out-of-range values take the base', () => {
  const s = cleanControls({ pinchSpeed: 2, swipeSpeed: 9, dragSpeed: '1.5', wheelPercent: Number.NaN, unknown: 3 });
  assert.equal(s.pinchSpeed, 2);
  assert.equal(s.swipeSpeed, DEFAULT_CONTROLS.swipeSpeed, 'out of range: the default, not clamped');
  assert.equal(s.dragSpeed, DEFAULT_CONTROLS.dragSpeed);
  assert.equal(s.wheelPercent, DEFAULT_CONTROLS.wheelPercent);
  assert.ok(!('unknown' in s));
  for (const bad of [0, -1, 0.1, 5, Infinity, -Infinity, null, true, [], {}]) assert.equal(cleanControls({ pinchSpeed: bad }).pinchSpeed, 1, String(bad));
  assert.equal(cleanControls({ wheelPercent: 1 }).wheelPercent, 10, 'below 2%');
  assert.equal(cleanControls({ wheelPercent: 31 }).wheelPercent, 10, 'above 30%');
  assert.equal(cleanControls({ wheelPercent: 30 }).wheelPercent, 30, 'the end itself');
  for (const raw of [null, undefined, 3, 'x', []]) assert.deepEqual(cleanControls(raw), DEFAULT_CONTROLS);
  // a change keeps the base for what it leaves out or sets wrong
  const base = { ...DEFAULT_CONTROLS, dragSpeed: 2 };
  assert.deepEqual(cleanControls({ swipeSpeed: 0.5, pinchSpeed: undefined, wheelPercent: 99 }, base), { ...base, swipeSpeed: 0.5 });
});

test('saved controls load back, the defaults clear the saved copy, and a reset saves nothing', () => {
  const store = new MapStore();
  assert.deepEqual(loadControls(store), DEFAULT_CONTROLS);
  const tuned = { ...DEFAULT_CONTROLS, pinchSpeed: 0.5, wheelPercent: 20 };
  saveControls(store, tuned);
  assert.ok(store.map.has(CONTROLS_STORAGE_KEY));
  assert.ok(!store.map.has(SCENE_STORAGE_KEY), 'its own key');
  assert.ok(sameControls(loadControls(store), tuned));
  saveControls(store, { ...DEFAULT_CONTROLS });
  assert.ok(!store.map.has(CONTROLS_STORAGE_KEY));
  assert.deepEqual(loadControls(store), DEFAULT_CONTROLS);
  const loaded = loadControls(store);
  loaded.pinchSpeed = 3;
  assert.equal(DEFAULT_CONTROLS.pinchSpeed, 1, 'the loaded defaults are a copy');
});

test('a damaged, out-of-range or older saved copy loads what it can and defaults the rest', () => {
  const store = new MapStore();
  store.setItem(CONTROLS_STORAGE_KEY, '{not json');
  assert.deepEqual(loadControls(store), DEFAULT_CONTROLS);
  store.setItem(CONTROLS_STORAGE_KEY, JSON.stringify({ pinchSpeed: 40, swipeSpeed: 'fast', dragSpeed: 2 }));
  assert.deepEqual(loadControls(store), { ...DEFAULT_CONTROLS, dragSpeed: 2 });
  // an older shape that had only some of the keys, and a newer one with a key
  // this version does not know
  store.setItem(CONTROLS_STORAGE_KEY, JSON.stringify({ pinchSpeed: 0.5 }));
  assert.deepEqual(loadControls(store), { ...DEFAULT_CONTROLS, pinchSpeed: 0.5 });
  store.setItem(CONTROLS_STORAGE_KEY, JSON.stringify({ ...DEFAULT_CONTROLS, wheelPercent: 15, twistSpeed: 2 }));
  assert.deepEqual(loadControls(store), { ...DEFAULT_CONTROLS, wheelPercent: 15 });
  store.setItem(CONTROLS_STORAGE_KEY, 'null');
  assert.deepEqual(loadControls(store), DEFAULT_CONTROLS);
  store.setItem(CONTROLS_STORAGE_KEY, '[1,2]');
  assert.deepEqual(loadControls(store), DEFAULT_CONTROLS);
});

test('no storage, or storage that throws, falls back without throwing', () => {
  assert.deepEqual(loadControls(undefined), DEFAULT_CONTROLS);
  assert.deepEqual(loadControls(new ThrowingStore()), DEFAULT_CONTROLS);
  saveControls(undefined, DEFAULT_CONTROLS);
  saveControls(new ThrowingStore(), { ...DEFAULT_CONTROLS, dragSpeed: 2 });
});

// ------------------------------------------------------------------ the player

test('setControls cleans what it is given and notifies only on a change', () => {
  const p = new FakePlayer();
  let n = 0;
  p.subscribe(() => n++);
  p.setControls({ pinchSpeed: 2 });
  assert.equal(p.getState().controls.pinchSpeed, 2);
  assert.equal(n, 1);
  const before = p.getState();
  p.setControls({ pinchSpeed: 2 });
  p.setControls({ swipeSpeed: 50 }); // out of range: kept as it was
  assert.equal(p.getState(), before, 'no change, no new state');
  assert.equal(n, 1);
  // reset: the whole defaults, as the section's Reset sends them
  p.setControls(DEFAULT_CONTROLS);
  assert.deepEqual(p.getState().controls, DEFAULT_CONTROLS);
  p.dispose();
});

test('applyControls (Player.setControls) gives a live camera the new rates, and leaves it alone when nothing changed', () => {
  const cam = new OrbitController({
    name: 'Demo',
    is3d: true,
    posX: 0,
    posY: 0,
    posZ: 0,
    angleX: 15,
    angleY: 330,
    angleZ: 0,
    distance: -2500,
    zoom: 0.4,
    panX: 0,
    panY: 0,
    panZ: 0,
    zoomCorrX: 0,
    zoomCorrY: 0,
  });
  const set = applyControls(cam, DEFAULT_CONTROLS, { pinchSpeed: 2, swipeSpeed: 0.5, dragSpeed: 3, wheelPercent: 20 });
  assert.deepEqual(set, { pinchSpeed: 2, swipeSpeed: 0.5, dragSpeed: 3, wheelPercent: 20 });
  assert.deepEqual(cam.rates, { pinchGain: PINCH_GAIN * 2, orbitPxPerDegree: ORBIT_PX_PER_DEGREE * 2, degreesPerPx: DEGREES_PER_PX * 3, notchZoom: 0.8 });
  // Back to the defaults (Reset, or another tab clearing its copy): the constants exactly.
  assert.deepEqual(applyControls(cam, set!, DEFAULT_CONTROLS), DEFAULT_CONTROLS);
  assert.deepEqual(cam.rates, { ...DEFAULT_CAMERA_RATES });
  // No change, or only out-of-range values: nothing set.
  let calls = 0;
  const target = { setRates: (): void => void calls++ };
  assert.equal(applyControls(target, DEFAULT_CONTROLS, { ...DEFAULT_CONTROLS }), undefined);
  assert.equal(applyControls(target, DEFAULT_CONTROLS, { swipeSpeed: 50 }), undefined);
  assert.equal(calls, 0);
});

// ------------------------------------------------------------------ between tabs

// A tab: a stand-in player kept in sync with a shared store, as app.tsx does.
function tab(store: MapStore): { player: FakePlayer; win: FakeWindow; stop: () => void } {
  const player = new FakePlayer();
  const win = new FakeWindow();
  const subscribe = (fn: () => void): (() => void) => player.subscribe(fn);
  const stopScene = keepStored<SceneSettings>({
    key: SCENE_STORAGE_KEY,
    events: win,
    load: () => loadScene(store),
    save: (s) => saveScene(store, s),
    read: () => player.getState().scene,
    apply: (s) => player.setScene(s),
    subscribe,
  });
  const stopControls = keepStored<ControlSettings>({
    key: CONTROLS_STORAGE_KEY,
    events: win,
    load: () => loadControls(store),
    save: (c) => saveControls(store, c),
    read: () => player.getState().controls,
    apply: (c) => player.setControls(c),
    subscribe,
  });
  return {
    player,
    win,
    stop: () => {
      stopScene();
      stopControls();
      player.dispose();
    },
  };
}

test('a tab starts on the saved controls and saves each change', () => {
  const store = new MapStore();
  store.setItem(CONTROLS_STORAGE_KEY, JSON.stringify({ dragSpeed: 2 }));
  const a = tab(store);
  assert.equal(a.player.getState().controls.dragSpeed, 2, 'loaded at start');
  a.player.setControls({ wheelPercent: 20 });
  assert.deepEqual(JSON.parse(store.getItem(CONTROLS_STORAGE_KEY) ?? 'null'), { ...DEFAULT_CONTROLS, dragSpeed: 2, wheelPercent: 20 });
  a.player.setControls(DEFAULT_CONTROLS);
  assert.equal(store.getItem(CONTROLS_STORAGE_KEY), null, 'Reset clears the saved copy');
  a.stop();
});

test('the storage event brings another tab’s controls in, without saving them back', () => {
  const store = new MapStore();
  const a = tab(store);
  const b = tab(store);
  a.player.setControls({ pinchSpeed: 0.5 });
  const written = store.getItem(CONTROLS_STORAGE_KEY);
  // The browser fires storage in the other tabs only.
  let writes = 0;
  const setItem = store.setItem.bind(store);
  const removeItem = store.removeItem.bind(store);
  store.setItem = (k, v) => {
    writes++;
    setItem(k, v);
  };
  store.removeItem = (k) => {
    writes++;
    removeItem(k);
  };
  b.win.storage(CONTROLS_STORAGE_KEY);
  assert.equal(b.player.getState().controls.pinchSpeed, 0.5, 'b took a’s change');
  assert.equal(writes, 0, 'b did not write it back');
  assert.equal(store.getItem(CONTROLS_STORAGE_KEY), written);
  // Another key leaves the controls alone; the scene key loads the scene only.
  const c0 = b.player.getState().controls;
  b.win.storage('xlwv.other');
  assert.equal(b.player.getState().controls, c0);
  // Storage cleared (a null key): back to the defaults, nothing written.
  store.map.clear();
  b.win.storage(null);
  assert.deepEqual(b.player.getState().controls, DEFAULT_CONTROLS);
  assert.equal(writes, 0);
  // b's own change after that is saved as usual.
  b.player.setControls({ swipeSpeed: 2 });
  assert.equal(writes, 1);
  assert.deepEqual(JSON.parse(store.getItem(CONTROLS_STORAGE_KEY) ?? 'null'), { ...DEFAULT_CONTROLS, swipeSpeed: 2 });
  a.stop();
  b.stop();
});

test('the scene settings still go between tabs the same way, under their own key', () => {
  const store = new MapStore();
  const a = tab(store);
  const b = tab(store);
  a.player.setScene({ exposure: 2 });
  assert.ok(store.map.has(SCENE_STORAGE_KEY));
  assert.ok(!store.map.has(CONTROLS_STORAGE_KEY), 'a scene change saves no controls');
  b.win.storage(SCENE_STORAGE_KEY);
  assert.equal(b.player.getState().scene.exposure, 2);
  assert.deepEqual(b.player.getState().controls, DEFAULT_CONTROLS);
  a.player.setScene(DEFAULT_SCENE);
  assert.ok(!store.map.has(SCENE_STORAGE_KEY));
  a.stop();
  b.stop();
});

test('stopping removes the storage listeners and the subscription', () => {
  const store = new MapStore();
  const a = tab(store);
  assert.equal(a.win.count, 2);
  const player = a.player;
  a.stop();
  assert.equal(a.win.count, 0);
  player.setControls({ dragSpeed: 2 });
  assert.equal(store.getItem(CONTROLS_STORAGE_KEY), null, 'no longer saved');
});
