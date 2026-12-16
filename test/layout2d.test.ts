// 2D layouts (LayoutMode3D off): lights on z = 0, a straight-on camera fitted
// to the models, a drag that pans instead of turning, double-clicks on the
// layout's plane, the shortcut sheet's wording, and the notice's rules.

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import type { LayoutCamera } from '../src/core/layout.ts';
import { cameraChoices, OrbitController, oneFingerMode, pointOnFlat, pressMode, projectionMatrix, viewMatrix } from '../src/web/camera.ts';
import { flatSpot, frameBox, frameFlat, FLAT_MARGIN, lookPoint } from '../src/web/flyto.ts';
import { LAYOUT_2D_NOTE, modelsBox, startCameras } from '../src/web/player.ts';
import type { ModelInfo } from '../src/web/types.ts';
import { shownShortcuts, SHORTCUTS, wheelLine } from '../src/web/ui/shortcuts.ts';
import { TOUR_STEPS } from '../src/web/ui/tour.ts';
import {
  digest,
  IDS_KEPT,
  LAYOUT_2D_STORAGE_KEY,
  loadDismissed,
  MAX_DIGESTS,
  noticeDue,
  saveDismissed,
  showIds,
  withDismissed,
} from '../src/web/layout-notice.ts';
import type { SettingsStore } from '../src/web/stored.ts';

const DEFAULT = cameraChoices([])[0];

// Where a world point is drawn, in NDC, and its eye depth.
function ndc(cam: LayoutCamera, p: [number, number, number], w: number, h: number): [number, number, number] {
  const v = viewMatrix(cam);
  const pr = projectionMatrix(w, h);
  const e = [0, 1, 2].map((i) => v[i] * p[0] + v[4 + i] * p[1] + v[8 + i] * p[2] + v[12 + i]);
  return [(pr[0] * e[0]) / -e[2], (pr[5] * e[1]) / -e[2], e[2]];
}

function corners(min: number[], max: number[]): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < 8; i++) out.push([i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]);
  return out;
}

// ------------------------------------------------------------------ lights on z = 0

function line(name: string, start: number, x: number, z: number, z2: number): string {
  return (
    `<model name="${name}" DisplayAs="Single Line" StringType="RGB Nodes" SourceVersion="2026.21" LayoutGroup="Default" StartChannel="${start}" ` +
    `NumStrings="1" NodesPerString="3" WorldPosX="${x}" WorldPosY="40" WorldPosZ="${z}" X2="30" Y2="0" Z2="${z2}" PixelSize="2"/>`
  );
}

function layoutText(mode: '0' | '1'): string {
  return `<xrgb><settings><LayoutMode3D value="${mode}"/></settings><models type="rgb_effects">
${line('Fence', 1, -100, 250, 80)}
${line('Eave', 10, 200, 30, 0)}
</models></xrgb>`;
}

const ALL_STORED = { storedOffset: (c: number) => c };

test('a 2D layout puts every light on z = 0 and keeps x and y; a 3D one keeps z', () => {
  const flat = buildShow(loadShowLayout(layoutText('0')), ALL_STORED).pixels.positions;
  const deep = buildShow(loadShowLayout(layoutText('1')), ALL_STORED).pixels.positions;
  assert.equal(flat.length, 18, 'six lights');
  assert.equal(flat.length, deep.length);
  // Two-point models keep WorldPosZ and Z2 in xLights' 2D layout too; only its
  // ortho view drops z. The 3D build shows they are there.
  assert.deepEqual([deep[2], deep[11], deep[17]], [30, 250, 330]);
  for (let i = 0; i < flat.length; i += 3) {
    assert.equal(flat[i + 2], 0, `light ${i / 3} z`);
    // x and y are the 3D build's: WorldPosX/Y in canvas units plus the run.
    assert.equal(flat[i], deep[i]);
    assert.equal(flat[i + 1], deep[i + 1]);
  }
  // Models in name order: the eave from WorldPos (200, 40), the fence from (-100, 40).
  assert.deepEqual(Array.from(flat.slice(0, 3)), [200, 40, 0]);
  assert.deepEqual(Array.from(flat.slice(9, 12)), [-100, 40, 0]);
});

// ------------------------------------------------------------------ the camera a 2D layout opens on

const WIDE = { width: 1400, height: 900 };
const PHONE = { width: 390, height: 844 };
const BOX_MIN = [-502, -14, 0];
const BOX_MAX = [502, 459, 0];

for (const [name, vp, inset] of [
  ['landscape', WIDE, 0],
  ['landscape above a 192 px bar', WIDE, 192],
  ['portrait above a 378 px bar', PHONE, 378],
] as const) {
  test(`frameFlat: straight on, every corner inside the margin, one side touching it (${name})`, () => {
    const cam = frameFlat(DEFAULT, BOX_MIN, BOX_MAX, { ...vp, insetBottom: inset });
    assert.deepEqual([cam.angleX, cam.angleY, cam.angleZ], [0, 0, 0]);
    assert.equal(cam.distance, DEFAULT.distance, 'the depth goes into zoom');
    const fill = 1 - 2 * FLAT_MARGIN;
    const bottom = -1 + (2 * inset) / vp.height; // NDC y of the bar's top
    const visible = (1 - bottom) / 2;
    const mid = (1 + bottom) / 2;
    let xMax = 0;
    let yMax = 0;
    for (const c of corners(BOX_MIN, BOX_MAX)) {
      const [x, y, z] = ndc(cam, c, vp.width, vp.height);
      assert.ok(z < -1, 'in front of the near plane');
      xMax = Math.max(xMax, Math.abs(x));
      yMax = Math.max(yMax, Math.abs(y - mid) / visible);
    }
    assert.ok(xMax <= fill + 1e-6 && yMax <= fill + 1e-6, `inside the margin: x ${xMax}, y ${yMax}`);
    assert.ok(Math.max(xMax, yMax) > fill - 0.01, `fitted, not just inside: x ${xMax}, y ${yMax}`);
    // The box centre is in the middle of the visible area.
    const [cx, cy] = ndc(cam, [0, (BOX_MIN[1] + BOX_MAX[1]) / 2, 0], vp.width, vp.height);
    assert.ok(Math.abs(cx) < 1e-6 && Math.abs(cy - mid) < 1e-6, `centred: ${cx}, ${cy} vs ${mid}`);
  });
}

function info(name: string, min: [number, number, number], max: [number, number, number], nodeCount = 10): ModelInfo {
  return { name, xlId: '', displayAs: 'Single Line', nodeCount, bboxMin: min, bboxMax: max };
}

test('startCameras: a 2D layout offers one straight-on camera and none of its saved ones', () => {
  const saved: LayoutCamera[] = [
    { ...DEFAULT, name: 'Saved 2D', is3d: false, zoom: 1.5, panX: -120, panY: 40, distance: 0 },
    { ...DEFAULT, name: 'Saved tilt', is3d: true, angleX: 25, angleY: 15 },
  ];
  const models = [info('A', [-502, 0, 0], [0, 200, 0]), info('B', [0, -14, 0], [502, 459, 0]), info('Dark', [9000, 9000, 0], [9001, 9001, 0], 0)];
  const flat = startCameras(saved, models, WIDE, false);
  assert.equal(flat.list.length, 1);
  assert.equal(flat.index, 0);
  assert.equal(flat.list[0].name, 'All models');
  assert.deepEqual([flat.list[0].angleX, flat.list[0].angleY, flat.list[0].angleZ], [0, 0, 0]);
  assert.deepEqual(modelsBox(models), { min: [-502, -14, 0], max: [502, 459, 0] }, 'a model with no lights is left out');
  // A 3D layout is as before: its saved cameras, its first 3D one, the default.
  const deep = startCameras(saved, models, WIDE, true);
  assert.deepEqual(deep.list.map((c) => c.name), ['Saved 2D', 'Saved tilt', 'Default']);
  assert.equal(deep.index, 1);
});

test('frameBox with keepAngles never turns a straight-on camera, even for a box it would see edge-on', () => {
  const straight = frameFlat(DEFAULT, BOX_MIN, BOX_MAX, WIDE);
  // A pole: thin and upright; a fence seen end-on after z was dropped is a point.
  for (const [min, max] of [
    [[10, 0, 0], [10, 180, 0]],
    [[-502, 30, 0], [-502, 30, 0]],
    [[-350, 272, 0], [350, 272, 0]],
  ] as const) {
    const t = frameBox(straight, min, max, WIDE, undefined, true);
    assert.deepEqual([t.angleX, t.angleY, t.angleZ], [0, 0, 0]);
    const c = lookPoint(t);
    assert.ok(Math.abs(c[0] - (min[0] + max[0]) / 2) < 1e-3 && Math.abs(c[1] - (min[1] + max[1]) / 2) < 1e-3, 'centred on the model');
  }
});

// ------------------------------------------------------------------ double-clicks on the layout's plane

test('pointOnFlat and flatSpot: the plane point under the pointer, null well outside the models', () => {
  const cam = frameFlat(DEFAULT, BOX_MIN, BOX_MAX, WIDE, 0.05);
  const pr = projectionMatrix(WIDE.width, WIDE.height);
  for (const p of [[0, 200, 0], [-400, 50, 0], [480, 400, 0]] as [number, number, number][]) {
    const [x, y] = ndc(cam, p, WIDE.width, WIDE.height);
    const hit = pointOnFlat(cam, x, y, pr[0], pr[5]);
    // float32 camera fields: within 1e-4 world units.
    assert.ok(hit && Math.abs(hit[0] - p[0]) < 1e-4 && Math.abs(hit[1] - p[1]) < 1e-4 && hit[2] === 0, `under ${p}: ${hit}`);
    assert.deepEqual(flatSpot(cam, x, y, pr[0], pr[5], BOX_MIN, BOX_MAX)?.map((v) => Math.round(v)), p);
  }
  // Just past the box is still the show; far past it is the backdrop.
  const near = ndc(cam, [560, 200, 0], WIDE.width, WIDE.height);
  assert.notEqual(flatSpot(cam, near[0], near[1], pr[0], pr[5], BOX_MIN, BOX_MAX), null);
  const far = ndc(cam, [700, 200, 0], WIDE.width, WIDE.height);
  assert.equal(flatSpot(cam, far[0], far[1], pr[0], pr[5], BOX_MIN, BOX_MAX), null);
});

// ------------------------------------------------------------------ the drag rule

test('pressMode and oneFingerMode: a flat view never turns', () => {
  for (const flat of [false, true]) {
    assert.equal(pressMode(0, false, false, flat), flat ? 'pan' : 'rotate');
    assert.equal(pressMode(0, true, false, flat), 'pan');
    assert.equal(pressMode(0, false, true, flat), 'pan');
    assert.equal(pressMode(1, false, false, flat), 'pan');
    assert.equal(pressMode(2, false, false, flat), 'pan');
    assert.equal(pressMode(3, false, false, flat), 'none');
    assert.equal(oneFingerMode(flat), flat ? 'pan' : 'rotate');
  }
});

type Listener = (e: unknown) => void;

class FakeElement {
  style = { touchAction: '' };
  private captured = new Set<number>();
  private listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, fn: Listener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  setPointerCapture(id: number): void {
    this.captured.add(id);
  }
  hasPointerCapture(id: number): boolean {
    return this.captured.has(id);
  }
  releasePointerCapture(id: number): void {
    this.captured.delete(id);
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: WIDE.width, height: WIDE.height };
  }
  fire(type: string, init: Record<string, unknown>): void {
    const e = { type, pointerId: 1, pointerType: 'mouse', button: 0, shiftKey: false, ctrlKey: false, clientX: 0, clientY: 0, timeStamp: 0, deltaX: 0, deltaY: 0, deltaMode: 0, preventDefault: () => {}, ...init };
    for (const fn of this.listeners.get(type) ?? []) fn(e);
  }
}

// The plane point drawn at a client position.
function under(cam: LayoutCamera, x: number, y: number): [number, number] {
  const pr = projectionMatrix(WIDE.width, WIDE.height);
  const p = pointOnFlat(cam, (x / WIDE.width) * 2 - 1, 1 - (y / WIDE.height) * 2, pr[0], pr[5]);
  assert.ok(p);
  return [p[0], p[1]];
}

function flatRig(): { el: FakeElement; ctl: OrbitController } {
  const el = new FakeElement();
  const ctl = new OrbitController(frameFlat(DEFAULT, BOX_MIN, BOX_MAX, WIDE));
  ctl.flat = true;
  ctl.attach(el as unknown as HTMLElement);
  return { el, ctl };
}

function assertStraight(cam: LayoutCamera, what: string): void {
  assert.deepEqual([cam.angleX, cam.angleY, cam.angleZ], [0, 0, 0], what);
}

test('flat: a left drag pans, the point pressed staying under the pointer', () => {
  const { el, ctl } = flatRig();
  const grabbed = under(ctl.current(), 500, 400);
  el.fire('pointerdown', { clientX: 500, clientY: 400 });
  el.fire('pointermove', { clientX: 560, clientY: 380 });
  el.fire('pointermove', { clientX: 640, clientY: 330 });
  el.fire('pointerup', { clientX: 640, clientY: 330 });
  assertStraight(ctl.current(), 'mouse drag');
  const now = under(ctl.current(), 640, 330);
  assert.ok(Math.abs(now[0] - grabbed[0]) < 1e-3 && Math.abs(now[1] - grabbed[1]) < 1e-3, `${now} vs ${grabbed}`);
});

test('flat: one finger pans, a pinch zooms, the finger left after a pinch pans on', () => {
  const { el, ctl } = flatRig();
  const grabbed = under(ctl.current(), 300, 300);
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 7, clientX: 300, clientY: 300 });
  el.fire('pointermove', { pointerType: 'touch', pointerId: 7, clientX: 340, clientY: 330 });
  const now = under(ctl.current(), 340, 330);
  assert.ok(Math.abs(now[0] - grabbed[0]) < 1e-3 && Math.abs(now[1] - grabbed[1]) < 1e-3);
  const z = ctl.current().zoom;
  el.fire('pointerdown', { pointerType: 'touch', pointerId: 8, clientX: 440, clientY: 330 });
  el.fire('pointermove', { pointerType: 'touch', pointerId: 8, clientX: 540, clientY: 330 });
  assert.ok(ctl.current().zoom < z, 'fingers apart: closer');
  el.fire('pointerup', { pointerType: 'touch', pointerId: 8, clientX: 540, clientY: 330 });
  el.fire('pointermove', { pointerType: 'touch', pointerId: 7, clientX: 300, clientY: 200 });
  el.fire('pointerup', { pointerType: 'touch', pointerId: 7, clientX: 300, clientY: 200 });
  assertStraight(ctl.current(), 'touch');
});

test('flat: a trackpad swipe pans with the fingers, a Safari twist does nothing, the wheel still zooms', () => {
  const { el, ctl } = flatRig();
  const before = under(ctl.current(), 700, 450);
  // Fingers 40 px right, 20 px down: the scene follows them.
  el.fire('wheel', { deltaX: -40, deltaY: -20, wheelDeltaX: 120, wheelDeltaY: 60, clientX: 700, clientY: 450, timeStamp: 1000 });
  assertStraight(ctl.current(), 'swipe');
  const moved = under(ctl.current(), 740, 470);
  assert.ok(Math.abs(moved[0] - before[0]) < 1e-3 && Math.abs(moved[1] - before[1]) < 1e-3, `${moved} vs ${before}`);
  el.fire('gesturestart', { scale: 1, rotation: 0, clientX: 700, clientY: 450, timeStamp: 2000 });
  el.fire('gesturechange', { scale: 1, rotation: 40, clientX: 700, clientY: 450, timeStamp: 2016 });
  assertStraight(ctl.current(), 'twist');
  const z = ctl.current().zoom;
  el.fire('wheel', { deltaY: 100, wheelDeltaY: -120, clientX: 700, clientY: 450, timeStamp: 5000 });
  assert.ok(ctl.current().zoom > z, 'a notch down zooms out');
  assertStraight(ctl.current(), 'wheel');
});

test('not flat: a left drag still turns the view', () => {
  const { el, ctl } = flatRig();
  ctl.flat = false;
  el.fire('pointerdown', { clientX: 500, clientY: 400 });
  el.fire('pointermove', { clientX: 540, clientY: 420 });
  assert.equal(ctl.current().angleY, 20);
  assert.equal(ctl.current().angleX, 10);
});

// ------------------------------------------------------------------ what the page says

test('the shortcut sheet and the tour promise no turning for a 2D show', () => {
  const flat = shownShortcuts(true);
  for (const s of flat) {
    if (s.kind === 'pointer') assert.ok(!/turn/i.test(s.what), `${s.device} ${s.gesture}: ${s.what}`);
  }
  assert.ok(!flat.some((s) => s.kind === 'pointer' && /twist/i.test(s.gesture)), 'no Safari twist');
  assert.equal(shownShortcuts(true).filter((s) => s.kind === 'key').length, SHORTCUTS.filter((s) => s.kind === 'key').length, 'every key stays');
  assert.deepEqual(shownShortcuts(false), SHORTCUTS.slice(), 'a 3D show sees the list as it is');
  assert.ok(!/turn/.test(wheelLine('trackpad', 10, true)));
  assert.ok(/turn the view/.test(wheelLine('trackpad', 10, false)));
  const move = TOUR_STEPS[1];
  for (const coarse of [false, true]) {
    assert.ok(!/turn/.test(move.text({ coarse, sections: true, flat: true })));
    assert.ok(/turn the view/.test(move.text({ coarse, sections: true })));
  }
  assert.ok(LAYOUT_2D_NOTE.startsWith('2D layout: shown straight-on'));
});

// ------------------------------------------------------------------ the notice's rules

function memoryStore(): SettingsStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

const SHOW_A = [
  { xlId: '6b0c1d3e-0000-4000-8000-000000000001', name: 'Roof' },
  { xlId: '6b0c1d3e-0000-4000-8000-000000000002', name: 'Tree' },
  { xlId: '6b0c1d3e-0000-4000-8000-000000000003', name: 'Arch' },
  { xlId: '6b0c1d3e-0000-4000-8000-000000000004', name: 'Star' },
];
const SHOW_B = [{ xlId: 'f00d0000-0000-4000-8000-000000000001', name: 'Roof' }];

test('the 2D notice: shown for a 2D show until Got it, never for a 3D one, again for another show', () => {
  const store = memoryStore();
  const a = showIds(SHOW_A);
  assert.equal(noticeDue(false, a, loadDismissed(store)), false, 'a 3D show (or the demo) never');
  assert.equal(noticeDue(true, [], loadDismissed(store)), false, 'nothing loaded, nothing to say');
  assert.equal(noticeDue(true, a, loadDismissed(store)), true, 'a 2D show the first time');
  assert.equal(noticeDue(true, a, loadDismissed(store)), true, 'and again while not dismissed');
  saveDismissed(store, withDismissed(loadDismissed(store), a));
  assert.equal(noticeDue(true, a, loadDismissed(store)), false, 'gone after Got it');
  assert.equal(noticeDue(true, showIds(SHOW_B), loadDismissed(store)), true, 'another 2D show still gets it');
  // Models added, renamed or removed (but not all the kept ones): still that show.
  const edited = [...SHOW_A.slice(1).map((m) => ({ ...m, name: `${m.name} renamed` })), { xlId: '6b0c1d3e-0000-4000-8000-000000000099', name: 'New' }];
  assert.equal(noticeDue(true, showIds(edited), loadDismissed(store)), false);
});

test('the 2D notice: a layout without xlIds is known by its whole list of names, so one shared name is not the same show', () => {
  const store = memoryStore();
  const plain = (names: string[]): { xlId: string; name: string }[] => names.map((name) => ({ xlId: '', name }));
  const a = plain(['Arch 1', 'Arch 2', 'Arch 3', 'Mega Tree']);
  const b = plain(['Arch 1', 'Matrix']);
  assert.equal(showIds(a).length, 1);
  assert.deepEqual(showIds(plain(['B', 'A', 'B'])), showIds(plain(['A', 'B'])), 'sorted, without repeats');
  // The separator cannot be forged by a name: ['a', 'b'] is not ['a\nb'].
  assert.notDeepEqual(showIds(plain(['a', 'b'])), showIds(plain(['a\nb'])));
  saveDismissed(store, withDismissed(loadDismissed(store), showIds(a)));
  assert.equal(noticeDue(true, showIds(a), loadDismissed(store)), false, 'gone after Got it');
  assert.equal(noticeDue(true, showIds(b), loadDismissed(store)), true, 'another show sharing "Arch 1" still gets it');
  const raw = store.map.get(LAYOUT_2D_STORAGE_KEY) ?? '';
  assert.ok(!raw.includes('Arch'), 'no name in the store');
  // A show with xlIds is not matched by a show of the same names without them.
  const withIds = a.map((m, i) => ({ ...m, xlId: `00000000-0000-4000-8000-00000000000${i}` }));
  assert.equal(noticeDue(true, showIds(withIds), loadDismissed(store)), true);
});

test('a layout with no LayoutMode3D setting is 3D when it has a saved 3D viewpoint or an active mesh, else 2D', () => {
  const lights = `<models type="rgb_effects">${line('Fence', 1, -100, 250, 80)}</models>`;
  const cam = (is3d: 0 | 1): string => `<Viewpoints><Camera name="Street" is_3d="${is3d}" angleX="20" distance="1500"/></Viewpoints>`;
  const mesh = (active: 0 | 1): string => `<view_objects><view_object name="House" DisplayAs="Mesh" Active="${active}" ObjFile="house.obj"/></view_objects>`;
  const is3d = (settings: string, rest: string): boolean =>
    loadShowLayout(`<xrgb><settings><previewWidth value="1280"/>${settings}</settings>${lights}${rest}</xrgb>`).is3d;
  // The file's own setting always wins.
  assert.equal(is3d('<LayoutMode3D value="0"/>', cam(1) + mesh(1)), false);
  assert.equal(is3d('<LayoutMode3D value="1"/>', ''), true);
  // Missing: a saved 3D viewpoint or an active mesh says the machine was in 3D.
  assert.equal(is3d('', cam(1)), true, 'a 3D viewpoint');
  assert.equal(is3d('', mesh(1)), true, 'an active mesh');
  assert.equal(is3d('', ''), false, 'neither: xLights default, 2D');
  assert.equal(is3d('', cam(0)), false, 'a 2D viewpoint only');
  assert.equal(is3d('', mesh(0)), false, 'an inactive mesh does not count');
  // No settings at all: xLights writes LayoutMode3D 0 on load.
  assert.equal(loadShowLayout(`<xrgb><settings/>${lights}${cam(1)}</xrgb>`).is3d, false);
  // And the lights follow: z kept for the inferred 3D layout, zeroed for 2D.
  const z = (rest: string): number =>
    buildShow(loadShowLayout(`<xrgb><settings><previewWidth value="1280"/></settings>${lights}${rest}</xrgb>`), ALL_STORED).pixels.positions[2];
  assert.equal(z(cam(1)), 250);
  assert.equal(z(''), 0);
});

test('the 2D notice stores digests only, at most IDS_KEPT per show and MAX_DIGESTS in all', () => {
  const store = memoryStore();
  saveDismissed(store, withDismissed(loadDismissed(store), showIds(SHOW_A)));
  const raw = store.map.get(LAYOUT_2D_STORAGE_KEY) ?? '';
  for (const m of SHOW_A) {
    assert.ok(!raw.includes(m.xlId) && !raw.includes(m.name), 'no id or name in the store');
  }
  assert.equal(JSON.parse(raw).length, IDS_KEPT);
  assert.match(digest('id:x'), /^[0-9a-f]{16}$/);
  assert.equal(digest('id:x'), digest('id:x'));
  assert.notEqual(digest('id:x'), digest('id:y'));
  // In a layout with xlIds, a model without one is left out.
  assert.deepEqual(showIds([{ xlId: '', name: 'Old' }, { xlId: 'b', name: 'New' }, { xlId: 'b', name: 'Dup' }]), ['id:b']);
  // Junk in the store is dropped; the store never grows past MAX_DIGESTS.
  store.map.set(LAYOUT_2D_STORAGE_KEY, JSON.stringify(['nope', 7, 'ABCDEF0123456789', '0123456789abcdef']));
  assert.deepEqual(loadDismissed(store), ['0123456789abcdef']);
  let kept: string[] = [];
  for (let i = 0; i < 200; i++) kept = withDismissed(kept, [`id:${i}-a`, `id:${i}-b`]);
  assert.equal(kept.length, MAX_DIGESTS);
  assert.equal(kept[kept.length - 1], digest('id:199-b'), 'the newest kept last');
  assert.equal(noticeDue(true, ['id:0-a'], kept), true, 'the oldest dropped');
  saveDismissed(store, []);
  assert.equal(store.map.has(LAYOUT_2D_STORAGE_KEY), false, 'none: nothing stored');
});
