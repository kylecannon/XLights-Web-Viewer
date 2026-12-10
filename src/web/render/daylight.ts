// Time of day for the cinematic look: the options a person tunes describe the
// night; this turns them, and a time of day from 0 (night) through 0.5 (dusk)
// to 1 (day), into the options the frame is drawn with. Night returns the
// person's own values untouched. Toward day the sky turns blue, a sun lights
// the house, ambient light, exposure and bloom move to daylight values, and the
// halos and light spill fade out while the bulbs keep their coloured cores.
//
// No GL here, so the blend is unit-tested (test/daylight.test.ts).

import type { CinematicOptions } from './cinematic.ts';

type Rgb = [number, number, number];

// Where the sun sits: behind and to the left of the camera a show opens on, 30
// degrees round from straight behind it. Only that camera's heading (angleY)
// counts, read once when the show loads, so the sun is fixed in the world: it
// does not follow the camera as the person moves it. Only its height and
// colour change with the time of day.
const SUN_AZIMUTH_DEGREES = 30;
const SUN_ELEVATION_DUSK = 8;
const SUN_ELEVATION_DAY = 40;

// How far each of the person's night settings has moved toward its day value
// at dusk: a little, so at dusk the show still glows as it does at night.
const DUSK_DAYLIGHT = 0.15;

// The day values the person's night settings blend toward.
const DAY: Pick<CinematicOptions, 'exposure' | 'ambient' | 'ambientTint' | 'haloGain' | 'lightGain' | 'bloomStrength' | 'vignette' | 'coreGain' | 'glass' | 'groundAlbedo'> = {
  exposure: 0.9,
  ambient: 0.5, // sky fill on the house
  ambientTint: [0.72, 0.84, 1.0],
  haloGain: 0,
  lightGain: 0,
  bloomStrength: 0.015,
  vignette: 0.12,
  coreGain: 6,
  glass: [0.16, 0.16, 0.15], // an off bulb is pale plastic in daylight
  groundAlbedo: [0.4, 0.43, 0.34], // the plane round the scene, sRGB: dry grass
};

// Sky colours at dusk and at day, linear. Night is the person's own.
const DUSK_SKY = { zenith: [0.035, 0.045, 0.17] as Rgb, horizon: [0.48, 0.19, 0.075] as Rgb };
const DAY_SKY = { zenith: [0.07, 0.2, 0.7] as Rgb, horizon: [0.4, 0.56, 0.86] as Rgb };

// Sunlight, linear, on a surface facing the sun. None at night, a low warm sun
// at dusk, white at day.
const DUSK_SUN: Rgb = [0.9, 0.42, 0.16];
const DAY_SUN: Rgb = [2.3, 2.2, 2.0];
const NIGHT_SUN: Rgb = [0, 0, 0];

// Exactly a at k = 0 and exactly b at k = 1, so night is the person's values
// to the bit and day the fixed ones.
function lerp(a: number, b: number, k: number): number {
  return a * (1 - k) + b * k;
}

function lerp3(a: readonly number[], b: readonly number[], k: number): Rgb {
  return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
}

function clamp01(t: number): number {
  return Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
}

// Night to dusk to day: v0 at 0, v1 at 0.5, v2 at 1.
function stops3(v0: readonly number[], v1: readonly number[], v2: readonly number[], t: number): Rgb {
  return t <= 0.5 ? lerp3(v0, v1, t * 2) : lerp3(v1, v2, t * 2 - 1);
}

// How far the night settings have moved toward day: 0 at night, DUSK_DAYLIGHT
// at dusk, 1 at day.
export function daylight(timeOfDay: number): number {
  const t = clamp01(timeOfDay);
  return t <= 0.5 ? DUSK_DAYLIGHT * t * 2 : lerp(DUSK_DAYLIGHT, 1, t * 2 - 1);
}

// Unit vector toward the sun, world space, for a show that opens on a camera
// with angleY headingDegrees. A camera at angleY 0 looks from +z toward -z;
// the sun is placed for that camera, then turned by -angleY about y, which is
// what the camera's own Ry(angleY) undoes.
export function sunDirection(timeOfDay: number, headingDegrees = 0): Rgb {
  const t = clamp01(timeOfDay);
  const elev = (t <= 0.5 ? SUN_ELEVATION_DUSK : lerp(SUN_ELEVATION_DUSK, SUN_ELEVATION_DAY, t * 2 - 1)) * (Math.PI / 180);
  const az = SUN_AZIMUTH_DEGREES * (Math.PI / 180);
  const x = -Math.sin(az) * Math.cos(elev);
  const z = Math.cos(az) * Math.cos(elev);
  const h = (Number.isFinite(headingDegrees) ? headingDegrees : 0) * (Math.PI / 180);
  return [Math.cos(h) * x - Math.sin(h) * z, Math.sin(elev), Math.sin(h) * x + Math.cos(h) * z];
}

// Sunlight colour and strength, linear.
export function sunColour(timeOfDay: number): Rgb {
  return stops3(NIGHT_SUN, DUSK_SUN, DAY_SUN, clamp01(timeOfDay));
}

// The options a frame is drawn with at night's settings o and o.timeOfDay. At
// time of day 0 every value is o's own. The sun is not an option: the renderer
// puts sunDirection and sunColour into the house shading.
export function atTimeOfDay(o: CinematicOptions): CinematicOptions {
  const t = clamp01(o.timeOfDay);
  const k = daylight(t);
  return {
    ...o,
    exposure: lerp(o.exposure, DAY.exposure, k),
    ambient: lerp(o.ambient, DAY.ambient, k),
    ambientTint: lerp3(o.ambientTint, DAY.ambientTint, k),
    haloGain: lerp(o.haloGain, DAY.haloGain, k),
    lightGain: lerp(o.lightGain, DAY.lightGain, k),
    bloomStrength: lerp(o.bloomStrength, DAY.bloomStrength, k),
    vignette: lerp(o.vignette, DAY.vignette, k),
    coreGain: lerp(o.coreGain, DAY.coreGain, k),
    glass: lerp3(o.glass, DAY.glass, k),
    groundAlbedo: lerp3(o.groundAlbedo, DAY.groundAlbedo, k),
    zenith: stops3(o.zenith, DUSK_SKY.zenith, DAY_SKY.zenith, t),
    horizon: stops3(o.horizon, DUSK_SKY.horizon, DAY_SKY.horizon, t),
  };
}
