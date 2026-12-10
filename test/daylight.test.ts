// Time of day for the cinematic look (src/web/render/daylight.ts): night is the
// person's own settings, day fades the glow out and brings the sun in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atTimeOfDay, daylight, sunColour, sunDirection } from '../src/web/render/daylight.ts';
import { DEFAULT_CINEMATIC } from '../src/web/render/cinematic.ts';
import type { CinematicOptions } from '../src/web/render/cinematic.ts';
import { cameraChoices, viewMatrix } from '../src/web/camera.ts';

const tuned: CinematicOptions = {
  ...DEFAULT_CINEMATIC,
  exposure: 2.2,
  ambient: 0.3,
  haloGain: 1.2,
  haloScale: 7,
  coreGain: 14,
  lightGain: 2.5,
  bloomStrength: 0.2,
  vignette: 0.5,
  bulbFloor: 0.8,
  controllerBrightness: false,
};

const at = (o: CinematicOptions, t: number): CinematicOptions => atTimeOfDay({ ...o, timeOfDay: t });
const lum = (c: readonly number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

test('at night the options drawn are the options set, default or tuned', () => {
  assert.deepEqual(atTimeOfDay(DEFAULT_CINEMATIC), DEFAULT_CINEMATIC);
  assert.deepEqual(at(tuned, 0), { ...tuned, timeOfDay: 0 });
  assert.deepEqual(sunColour(0), [0, 0, 0], 'no sun at night');
  assert.equal(DEFAULT_CINEMATIC.timeOfDay, 0);
});

test('a time of day outside 0..1, or not a number, is clamped', () => {
  assert.deepEqual(at(tuned, -3), { ...at(tuned, 0), timeOfDay: -3 });
  assert.deepEqual(at(tuned, Number.NaN), { ...at(tuned, 0), timeOfDay: Number.NaN });
  assert.deepEqual(at(tuned, 7), { ...at(tuned, 1), timeOfDay: 7 });
});

test('by day the halos and the light spill are gone, whatever the night settings', () => {
  for (const o of [DEFAULT_CINEMATIC, tuned]) {
    const d = at(o, 1);
    assert.equal(d.haloGain, 0);
    assert.equal(d.lightGain, 0);
    assert.ok(d.coreGain > 1, 'lit bulbs keep a bright core');
    assert.ok(d.bloomStrength < o.bloomStrength);
    assert.ok(lum(d.glass) > 5 * lum(o.glass), 'off bulbs read as pale plastic');
    // Settings Time of day leaves alone.
    assert.equal(d.haloScale, o.haloScale);
    assert.equal(d.bulbFloor, o.bulbFloor);
    assert.equal(d.controllerBrightness, o.controllerBrightness);
  }
  // Day values are fixed: the night end does not leak into them.
  const a = at(DEFAULT_CINEMATIC, 1);
  const b = at(tuned, 1);
  for (const k of ['exposure', 'ambient', 'coreGain', 'bloomStrength', 'vignette'] as const) assert.equal(a[k], b[k], k);
});

test('by day the sky is blue and the sun shines; at dusk the horizon is warm and the lights still glow', () => {
  const day = at(DEFAULT_CINEMATIC, 1);
  assert.ok(day.zenith[2] > day.zenith[0] && day.zenith[2] > day.zenith[1], 'blue zenith');
  assert.ok(day.horizon[2] > day.horizon[0], 'blue horizon');
  assert.ok(lum(sunColour(1)) > 1, 'strong sun');
  const dusk = at(tuned, 0.5);
  assert.ok(dusk.horizon[0] > dusk.horizon[2], 'warm horizon');
  assert.ok(lum(dusk.horizon) > lum(dusk.zenith), 'brighter low');
  assert.ok(lum(sunColour(0.5)) > 0 && lum(sunColour(0.5)) < lum(sunColour(1)));
  assert.ok(dusk.haloGain >= 0.8 * tuned.haloGain, 'halos still on at dusk');
  assert.ok(dusk.lightGain >= 0.8 * tuned.lightGain, 'spill still on at dusk');
});

test('the glow fades and the sun rises steadily from night to day', () => {
  let prev = at(tuned, 0);
  for (let i = 1; i <= 20; i++) {
    const t = i / 20;
    const o = at(tuned, t);
    assert.ok(o.haloGain <= prev.haloGain, `halo at ${t}`);
    assert.ok(o.lightGain <= prev.lightGain, `spill at ${t}`);
    assert.ok(lum(sunColour(t)) >= lum(sunColour(prev.timeOfDay)), `sun at ${t}`);
    assert.ok(sunDirection(t)[1] >= sunDirection(prev.timeOfDay)[1] - 1e-12, `sun height at ${t}`);
    assert.ok(daylight(t) >= daylight(prev.timeOfDay));
    prev = o;
  }
  assert.equal(daylight(0), 0);
  assert.equal(daylight(1), 1);
  assert.deepEqual(sunColour(0), [0, 0, 0]);
});

// A direction into a camera's view space (rotation only).
function inView(cam: Parameters<typeof viewMatrix>[0], s: readonly number[]): number[] {
  const v = viewMatrix(cam);
  return [0, 1, 2].map((r) => v[r] * s[0] + v[4 + r] * s[1] + v[8 + r] * s[2]);
}

test('the sun stands 40 degrees up, behind and to the left of the camera the show opens on', () => {
  const base = cameraChoices([]).find((c) => c.name === 'Default');
  assert.ok(base);
  assert.ok(Math.abs((Math.asin(sunDirection(1)[1]) * 180) / Math.PI - 40) < 1e-9, 'elevation');
  // The same place relative to the opening camera whichever way it faces:
  // xLights' Default (angleY 5), cameras turned a little either way (30,
  // 325), a side view (90) and a camera looking at the house from -z (180).
  let first: number[] | null = null;
  for (const angleY of [0, 5, 30, 90, 180, 325]) {
    const cam = { ...base, angleY };
    const s = sunDirection(1, angleY);
    assert.ok(Math.abs(Math.hypot(...s) - 1) < 1e-12, `unit at ${angleY}`);
    assert.ok(Math.abs((Math.asin(s[1]) * 180) / Math.PI - 40) < 1e-9, `elevation at ${angleY}`);
    const e = inView(cam, s);
    assert.ok(e[0] < 0, `left of the camera at ${angleY}`);
    assert.ok(e[1] > 0, `above at ${angleY}`);
    assert.ok(e[2] > 0, `behind at ${angleY} (the camera looks down -z)`);
    if (first) for (let k = 0; k < 3; k++) assert.ok(Math.abs(e[k] - first[k]) < 1e-6, `same view-space sun at ${angleY}`);
    else first = e;
    // Dusk: lower, still behind-left.
    const d = inView(cam, sunDirection(0.5, angleY));
    assert.ok(d[0] < 0 && d[2] > 0, `dusk sun behind-left at ${angleY}`);
  }
  // A camera at 180 faces the layout's -z side, so its sun is on that side.
  assert.ok(sunDirection(1, 180)[2] < 0);
  assert.ok(sunDirection(1, 0)[2] > 0);
});
