// Flood lamps: which lights are floods and where each aims (src/web/floods.ts),
// against a made-up house; the uniforms and shadow frame the renderer draws
// them with (src/web/render/floods.ts); and the bulb clusters they leave
// (src/web/render/bulbs.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIM, aimAt, aimListWith, aimPointOf, autoAim, floodLamps, lampsOf } from '../src/web/floods.ts';
import { cleanSettings } from '../src/web/prop-settings.ts';
import type { FloodModel } from '../src/web/floods.ts';
import { SurfaceHits } from '../src/web/surface.ts';
import {
  DEFAULT_BEAM_DEGREES,
  DEFAULT_WATTS,
  FLOOD,
  MAX_BEAM_DEGREES,
  MAX_FLOODS,
  PIXEL_WATTS,
  emptyFloodUniforms,
  fillFloodUniforms,
  floodBeam,
  floodOnAxis,
  floodShadowFrame,
  floodWash,
  hazeColour,
  lampBasis,
} from '../src/web/render/floods.ts';
import type { FloodLamp } from '../src/web/render/floods.ts';
import { buildClusters, clusterColours, lightColour } from '../src/web/render/bulbs.ts';
import { mat4Identity, mat4MulVec4 } from '../src/core/math.ts';
import type { Vec3 } from '../src/core/math.ts';
import type { AimPoint, PropSettings } from '../src/web/prop-settings.ts';

// Two triangles over the corners a, b, c, d in order.
function quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number[] {
  return [...a, ...b, ...c, ...a, ...c, ...d];
}

// A house whose front wall is the plane z = 0 from x -300 to 300, 100 high,
// with a roof overhanging the wall by 20 and rising to the back, side and back
// walls, and a lawn in front of it at y = 0.
const HOUSE = new Float32Array([
  ...quad([-300, 0, 0], [300, 0, 0], [300, 100, 0], [-300, 100, 0]),
  ...quad([-300, 100, 20], [300, 100, 20], [300, 180, -150], [-300, 180, -150]),
  ...quad([-300, 0, 0], [-300, 0, -300], [-300, 100, -300], [-300, 100, 0]),
  ...quad([300, 0, 0], [300, 0, -300], [300, 100, -300], [300, 100, 0]),
  ...quad([-300, 0, -300], [300, 0, -300], [300, 100, -300], [-300, 100, -300]),
  ...quad([-600, 0, 0], [600, 0, 0], [600, 0, 500], [-600, 0, 500]),
]);

function house(): SurfaceHits {
  return new SurfaceHits([{ positions: HOUSE, model: mat4Identity() }], null);
}

const near = (a: number, b: number, eps = 1e-6): boolean => Math.abs(a - b) <= eps;

test('auto-aim: a lamp in front of the wall aims straight at it, up the wall, not at the foundation', () => {
  const s = house();
  for (const x of [-200, 0, 150]) {
    const p: Vec3 = [x, 10, 60];
    const a = autoAim(p, s);
    assert.ok(a);
    const q: Vec3 = [p[0] + a.direction[0] * a.throw, p[1] + a.direction[1] * a.throw, p[2] + a.direction[2] * a.throw];
    assert.ok(near(q[2], 0, 1e-3), `aim point on the wall: ${q}`);
    assert.ok(near(q[0], x, 2), `straight ahead, not off to a side: ${q}`);
    // Half way up the wall from the lamp to the eave, at most 45 degrees up.
    assert.ok(q[1] > p[1] + 30 && q[1] < 100, `up the wall, below the eave: ${q[1]}`);
    const tilt = (Math.asin(a.direction[1]) * 180) / Math.PI;
    assert.ok(tilt > 20 && tilt <= AIM.maxTiltDegrees + 1e-9, `tilt ${tilt}`);
    assert.ok(near(Math.hypot(...a.direction), 1));
  }
});

// The house with one more upright face: a curb, step or planter, 15 high,
// across the yard at z from x -300 to 300.
function houseWithCurb(z: number): SurfaceHits {
  const curb = quad([-300, 0, z], [300, 0, z], [300, 15, z], [-300, 15, z]);
  return new SurfaceHits([{ positions: new Float32Array([...HOUSE, ...curb]), model: mat4Identity() }], null);
}

test('auto-aim: a low face in the yard, behind the lamp or between it and the wall, does not take the aim', () => {
  const p: Vec3 = [0, 10, 70];
  const plain = autoAim(p, house());
  assert.ok(plain);
  for (const z of [120, 40]) {
    const a = autoAim(p, houseWithCurb(z));
    assert.ok(a, `curb at z ${z}`);
    const q: Vec3 = [p[0] + a.direction[0] * a.throw, p[1] + a.direction[1] * a.throw, p[2] + a.direction[2] * a.throw];
    assert.ok(near(q[2], 0, 1e-3) && near(q[0], 0, 2), `curb at z ${z}: aimed at the wall, not the curb: ${q}`);
    assert.ok(q[1] > 15 && q[1] < 100, `curb at z ${z}: up the wall: ${q[1]}`);
    assert.ok(a.direction.every((v, k) => near(v, plain.direction[k], 1e-6)), `curb at z ${z}: the same aim as with no curb`);
  }
});

test('auto-aim: close to the wall the tilt stops at 45 degrees', () => {
  const a = autoAim([0, 10, 15], house());
  assert.ok(a);
  assert.ok(near((Math.asin(a.direction[1]) * 180) / Math.PI, AIM.maxTiltDegrees, 1e-6));
});

test('auto-aim: with no wall in reach it heads for the middle of the meshes, tilted up; with no meshes, null', () => {
  const lawn = new SurfaceHits([{ positions: new Float32Array(quad([-100, 0, -100], [100, 0, -100], [100, 0, 100], [-100, 0, 100])), model: mat4Identity() }], null);
  const a = autoAim([0, 10, 300], lawn);
  assert.ok(a);
  assert.ok(a.direction[2] < 0 && near(a.direction[0], 0), `toward the middle: ${a.direction}`);
  assert.ok(near((Math.asin(a.direction[1]) * 180) / Math.PI, AIM.fallbackTiltDegrees, 1e-6));
  assert.equal(autoAim([0, 10, 0], new SurfaceHits([], null)), null);
});

test('aimAt: unit direction and distance; the same point is no aim', () => {
  const a = aimAt([0, 0, 0], [3, 4, 0]);
  assert.ok(a);
  assert.deepEqual(a.direction, [0.6, 0.8, 0]);
  assert.equal(a.throw, 5);
  assert.equal(aimAt([1, 2, 3], [1, 2, 3]), null);
});

// Three models: a bulb prop (lights 0-1), a flood prop of three nodes (lights
// 2-5, the middle node two lights), and a prop with no xlId set to flood.
const MODELS: FloodModel[] = [
  { xlId: 'bulbs', firstNode: 0, firstLight: 0, lightCount: 2 },
  { xlId: 'floods', firstNode: 2, firstLight: 2, lightCount: 4 },
  { xlId: '', firstNode: 5, firstLight: 6, lightCount: 1 },
];
const LIGHTS = {
  positions: new Float32Array([0, 50, 0, 10, 50, 0, -100, 10, 60, -10, 10, 60, 10, 10, 60, 100, 10, 60, 0, 10, 60]),
  nodeIndex: new Uint32Array([0, 1, 2, 3, 3, 4, 5]),
};

test('floodLamps: one lamp per node of a flood prop, at the mean of its lights; bulbs and props with no xlId are not', () => {
  const settings = (id: string): PropSettings => (id === 'floods' || id === '' ? { lamp: 'flood' } : {});
  const { lamps, leftOver } = floodLamps(MODELS, LIGHTS, settings, house());
  assert.equal(leftOver, 0);
  assert.deepEqual(lamps.map((f) => f.node), [2, 3, 4]);
  assert.deepEqual(lamps.map((f) => f.lights), [[2], [3, 4], [5]]);
  assert.deepEqual(lamps[1].position, [0, 10, 60]);
  for (const f of lamps) {
    assert.equal(f.beamDegrees, DEFAULT_BEAM_DEGREES);
    assert.equal(f.watts, DEFAULT_WATTS);
    assert.ok(f.direction[2] < 0 && f.direction[1] > 0, 'auto-aimed at the wall, up it');
  }
});

test('floodLamps: a stored aim wins for its node; nodes past the end of the list are auto-aimed; beam width and watts are read', () => {
  const settings = (id: string): PropSettings => (id === 'floods' ? { lamp: 'flood', beamDegrees: 40, watts: 30, aim: [[-100, 110, 60]] } : {});
  const { lamps } = floodLamps(MODELS, LIGHTS, settings, house());
  assert.deepEqual(lamps[0].direction, [0, 1, 0]);
  assert.equal(lamps[0].throw, 100);
  assert.ok(lamps[1].direction[2] < 0, 'the next node aims itself');
  assert.ok(lamps.every((f) => f.beamDegrees === 40 && f.watts === 30));
});

test('watts in a settings file: a positive number up to the most is kept; anything else is passed over and the lamp gets 10', () => {
  assert.equal(cleanSettings({ lamp: 'flood', watts: 25 }).watts, 25);
  assert.equal(cleanSettings({ watts: 0.5 }).watts, 0.5);
  assert.equal(cleanSettings({ watts: 1000 }).watts, 1000);
  for (const bad of [0, -10, 1001, Infinity, NaN, '10', null, [10]]) assert.equal(cleanSettings({ lamp: 'flood', watts: bad }).watts, undefined, `watts ${String(bad)}`);
  const settings = (id: string): PropSettings => (id === 'floods' ? cleanSettings({ lamp: 'flood', watts: -3 }) : {});
  const { lamps } = floodLamps(MODELS, LIGHTS, settings, house());
  assert.ok(lamps.length > 0 && lamps.every((f) => f.watts === DEFAULT_WATTS));
});

test('floodLamps: auto-aims are cached by lamp position and reused', () => {
  const aims = new Map();
  const settings = (): PropSettings => ({ lamp: 'flood' });
  let rays = 0;
  const s = house();
  const counting = { meshRay: (...a: Parameters<SurfaceHits['meshRay']>) => (rays++, s.meshRay(...a)), lastNormal: () => s.lastNormal(), box: () => s.box() };
  floodLamps(MODELS.slice(1, 2), LIGHTS, settings, counting, aims);
  const first = rays;
  assert.ok(first > 0);
  floodLamps(MODELS.slice(1, 2), LIGHTS, settings, counting, aims);
  assert.equal(rays, first, 'no ray cast the second time');
});

test('floodLamps: only the first max lamps are aimed; the nodes past them are counted, at no cost in rays', () => {
  // One prop of 40 nodes, a light each, in a row in front of the wall.
  const n = 40;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) positions.set([-200 + i * 10, 10, 60], i * 3);
  const lights = { positions, nodeIndex: Uint32Array.from({ length: n }, (_, i) => i) };
  const model: FloodModel[] = [{ xlId: 'row', firstNode: 0, firstLight: 0, lightCount: n }];
  const s = house();
  let rays = 0;
  const counting = { meshRay: (...a: Parameters<SurfaceHits['meshRay']>) => (rays++, s.meshRay(...a)), lastNormal: () => s.lastNormal(), box: () => s.box() };
  const settings = (): PropSettings => ({ lamp: 'flood' });
  const all = floodLamps(model, lights, settings, counting);
  assert.equal(all.lamps.length, MAX_FLOODS);
  assert.equal(all.leftOver, n - MAX_FLOODS);
  assert.deepEqual(all.lamps.map((f) => f.node), Array.from({ length: MAX_FLOODS }, (_, i) => i));
  const many = rays;
  rays = 0;
  const first = floodLamps([{ ...model[0], lightCount: MAX_FLOODS }], lights, settings, counting);
  assert.equal(first.leftOver, 0);
  assert.equal(rays, many, 'aiming 40 nodes casts the rays of 8');
  const two = floodLamps(model, lights, settings, s, new Map(), 2);
  assert.deepEqual([two.lamps.length, two.leftOver], [2, n - 2]);
});

test('floodLamps: a beam wider than the widest drawn is drawn at the widest', () => {
  const settings = (id: string): PropSettings => (id === 'floods' ? { lamp: 'flood', beamDegrees: 180 } : {});
  const { lamps } = floodLamps(MODELS, LIGHTS, settings, house());
  assert.ok(lamps.length > 0 && lamps.every((f) => f.beamDegrees === MAX_BEAM_DEGREES));
  assert.deepEqual(floodBeam(180), floodBeam(MAX_BEAM_DEGREES));
});

test('every beam, the widest too, is dark from its cut on, and everything short of the cut is inside its shadow map', () => {
  const box = { min: [-300, 0, -300] as Vec3, max: [300, 180, 500] as Vec3 };
  for (const beamDegrees of [1, 40, 120, 156, 180]) {
    const f = lamp({ beamDegrees });
    const b = floodBeam(beamDegrees);
    const u = emptyFloodUniforms();
    fillFloodUniforms(u, [f], 1, 2, (_, out, at) => out.set([1, 1, 1], at));
    const frame = floodShadowFrame(f, box);
    const { right, up } = lampBasis(f.direction);
    const cut = Math.acos(b.cosCut);
    assert.ok(b.cosFade > b.cosCut && b.cosFade <= b.cosHalf + 1e-12, `${beamDegrees}: the fade starts at or past the half-angle, short of the cut`);
    for (const side of [right, up, right.map((v, k) => (v + up[k]) / Math.SQRT2) as Vec3]) {
      const at = (theta: number): Vec3 => [0, 1, 2].map((k) => f.position[k] + (f.direction[k] * Math.cos(theta) + side[k] * Math.sin(theta)) * 50) as Vec3;
      // Facing the lamp, so only the profile can darken it.
      const facing = (p: Vec3): Vec3 => [0, 1, 2].map((k) => (f.position[k] - p[k]) / 50) as Vec3;
      const past = at(cut * 1.01);
      assert.deepEqual(floodWash(u, 0, past, facing(past)), [0, 0, 0], `${beamDegrees}: dark past the cut`);
      const inside = at(cut * 0.999);
      assert.ok(floodWash(u, 0, inside, facing(inside))[0] < 0.01 * floodWash(u, 0, at(0), facing(at(0)))[0], `${beamDegrees}: next to nothing just short of the cut`);
      const c = mat4MulVec4(frame.viewProj, [inside[0], inside[1], inside[2], 1]);
      assert.ok(c[3] > 0 && Math.abs(c[0] / c[3]) < 1 && Math.abs(c[1] / c[3]) < 1, `${beamDegrees}: the cut inside the map: ${c}`);
    }
  }
});

test('the spill and the flood wash read a light the same way', () => {
  const n = 6;
  const pos = new Float32Array(n * 3);
  const colours = new Uint8Array([255, 128, 0, 255, 10, 200, 30, 128, 0, 0, 0, 255, 90, 90, 255, 255, 1, 2, 3, 255, 250, 40, 60, 64]);
  const nodeIndex = Uint32Array.from({ length: n }, (_, i) => i);
  const table = new Float32Array(2 * 1024);
  for (let v = 0; v < 256; v++) for (let c = 0; c < 4; c++) (table[v * 4 + c] = (v / 255) ** 2), (table[1024 + v * 4 + c] = (v / 255) * 0.5);
  for (const output of [undefined, { row: Uint32Array.from([0, 1, 0, 1, 1, 0]), table }]) {
    const cl = buildClusters(pos, n, new Uint32Array([0]), 1);
    const out = new Float32Array(cl.count * 4);
    clusterColours(cl, nodeIndex, colours, out, 40000, output);
    const sum = [0, 0, 0];
    const one = new Float64Array(3);
    for (let i = 0; i < n; i++) {
      assert.ok(lightColour(i, i, colours, one, 0, output));
      for (let k = 0; k < 3; k++) sum[k] += one[k];
    }
    for (let k = 0; k < 3; k++) assert.ok(near(out[k], sum[k], 1e-6), `channel ${k}: ${out[k]} vs ${sum[k]}`);
    assert.ok(sum[0] > 0 && sum[1] > 0 && sum[2] > 0);
  }
  assert.equal(lightColour(n, 0, colours, new Float32Array(3), 0), false, 'a node past the colours is no light');
});

function lamp(over: Partial<FloodLamp> = {}): FloodLamp {
  return { position: [0, 10, 60], direction: [0, Math.SQRT1_2, -Math.SQRT1_2], throw: 80, beamDegrees: 120, watts: 10, node: 0, lights: [0], ...over };
}

// The point dist from f's lamp, theta off its axis toward side, and the unit
// normal of a face there turned straight at the lamp.
function offAxis(f: FloodLamp, theta: number, dist: number, side: Vec3): { p: Vec3; n: Vec3 } {
  const ray = [0, 1, 2].map((k) => f.direction[k] * Math.cos(theta) + side[k] * Math.sin(theta));
  return { p: [0, 1, 2].map((k) => f.position[k] + ray[k] * dist) as Vec3, n: ray.map((v) => -v) as Vec3 };
}

const white = (_: number, out: Float32Array, at: number): void => out.set([1, 1, 1], at);

test('flood uniforms: the on-axis colour on the spill scale, the profile in w and exp; none at Light spill 0; at most MAX_FLOODS', () => {
  const u = emptyFloodUniforms();
  const lamps = Array.from({ length: MAX_FLOODS + 3 }, (_, i) => lamp({ node: i }));
  fillFloodUniforms(u, lamps, 0.5, 3, (i, out, at) => out.set([1, 0.5, 0], at));
  assert.equal(u.count, MAX_FLOODS);
  // Light spill 0.5 times spacing 3 squared, times 2 (m + 1) watts / PIXEL_WATTS = 80.
  assert.ok(near(floodOnAxis(120, 10), 80, 1e-9), 'a 10 W 120-degree flood is 80 pixels on its axis');
  const k = 0.5 * 9 * 80;
  assert.ok(near(u.col[0], k, 1e-3) && near(u.col[1], k / 2, 1e-3) && u.col[2] === 0, `${u.col.slice(0, 3)}`);
  const b = floodBeam(120);
  assert.ok(near(b.m, 1, 1e-9), 'a 120-degree beam is Lambertian');
  assert.ok(near(u.exp[0], 1, 1e-6) && near(u.dir[3], b.cosCut, 1e-6) && near(u.col[3], b.cosFade, 1e-6));
  assert.ok(near(b.cosFade, FLOOD.fadeFrom, 1e-9), 'the fade starts where the profile is 0.4');
  assert.ok(near(b.cosCut, FLOOD.cutAt, 1e-9), 'and it is cut where the profile is a quarter, 75.5 degrees');
  assert.ok(near(b.mapDegrees, 2 * ((Math.acos(0.25) * 180) / Math.PI + FLOOD.mapMarginDegrees), 1e-9) && b.mapDegrees < 154, `a ${b.mapDegrees}-degree map`);
  assert.ok(near(u.pos[3], 3 * FLOOD.lensOfSpacing, 1e-6), 'softened by the lens alone');
  fillFloodUniforms(u, lamps, 0, 3, () => assert.fail('no colour read at Light spill 0'));
  assert.equal(u.count, 0, 'by day the floods light nothing');
});

test('beam profile: half the on-axis light at the half-angle, whatever the beam', () => {
  for (const beamDegrees of [10, 40, 90, 120, 156]) {
    const f = lamp({ beamDegrees });
    const u = emptyFloodUniforms();
    fillFloodUniforms(u, [f], 1, 2, white);
    const half = ((beamDegrees / 2) * Math.PI) / 180;
    const { right, up } = lampBasis(f.direction);
    const axis = offAxis(f, 0, 70, right);
    const on = floodWash(u, 0, axis.p, axis.n)[0];
    for (const side of [right, up]) {
      const edge = offAxis(f, half, 70, side);
      const r = floodWash(u, 0, edge.p, edge.n)[0] / on;
      assert.ok(near(r, 0.5, 2e-4), `${beamDegrees} degrees: ${r} of the on-axis light at the half-angle`);
      // cos^m between: at half the half-angle, cos(half / 2)^m.
      const mid = offAxis(f, half / 2, 70, side);
      const want = Math.pow(Math.cos(half / 2), floodBeam(beamDegrees).m);
      assert.ok(near(floodWash(u, 0, mid.p, mid.n)[0] / on, want, 2e-4), `${beamDegrees} degrees: cos^m inside the beam`);
    }
  }
});

test('the wash falls off as the inverse square of the distance, softened only by the lens', () => {
  const f = lamp();
  const u = emptyFloodUniforms();
  const spacing = 2.7;
  fillFloodUniforms(u, [f], 1, spacing, white);
  const { up } = lampBasis(f.direction);
  for (const theta of [0, 0.4, 0.9]) {
    const a = offAxis(f, theta, 50, up);
    const b = offAxis(f, theta, 100, up);
    const r = floodWash(u, 0, a.p, a.n)[0] / floodWash(u, 0, b.p, b.n)[0];
    const lens = spacing * FLOOD.lensOfSpacing;
    assert.ok(near(r, (100 * 100 + lens * lens) / (50 * 50 + lens * lens), 1e-4), `${theta} rad: ${r}`);
    assert.ok(near(r, 4, 2e-3), `${theta} rad: about 4 at twice the distance`);
  }
  // Lambert at the face: turned 60 degrees from the lamp, half the light.
  const a = offAxis(f, 0, 60, up);
  const { right } = lampBasis(f.direction);
  const tilted = a.n.map((v, k) => v * 0.5 + right[k] * Math.sqrt(0.75)) as Vec3;
  assert.ok(near(floodWash(u, 0, a.p, tilted)[0] / floodWash(u, 0, a.p, a.n)[0], 0.5, 1e-5));
  // A face turned away from the lamp gets none.
  assert.deepEqual(floodWash(u, 0, a.p, a.n.map((v) => -v) as Vec3), [0, 0, 0]);
});

test('on its axis a flood is 2 (m + 1) watts / PIXEL_WATTS times a bulb of the same colour at the same distance', () => {
  // The spill's term for one bulb of linear colour c, d away, on a face
  // turned to it (CINEMATIC_FS: wrap 1 there; a lone bulb has no cluster
  // spread): lightGain * spacing^2 * c / d^2.
  const lightGain = 0.8;
  const spacing = 2.7;
  const c = [0.6, 0.3, 0.1];
  const d = 400;
  const bulb = c.map((v) => (lightGain * spacing * spacing * v) / (d * d));
  for (const [beamDegrees, watts] of [[120, 10], [120, 25], [40, 10], [156, 3]]) {
    const f = lamp({ beamDegrees, watts });
    const u = emptyFloodUniforms();
    fillFloodUniforms(u, [f], lightGain, spacing, (_, out, at) => out.set(c, at));
    const { right } = lampBasis(f.direction);
    const at = offAxis(f, 0, d, right);
    const wash = floodWash(u, 0, at.p, at.n);
    const m = floodBeam(beamDegrees).m;
    const want = (2 * (m + 1) * watts) / PIXEL_WATTS;
    for (let k = 0; k < 3; k++) assert.ok(near(wash[k] / bulb[k], want, want * 1e-4), `${beamDegrees} degrees, ${watts} W, channel ${k}: ${wash[k] / bulb[k]} bulbs, want ${want}`);
  }
});

test('haze: the same for a lamp aimed near or far, with the lamp’s watts, the haze and Light spill, whatever the spacing', () => {
  const haze = (over: Partial<FloodLamp>, lightGain = 1, spacing = 2.7, h = 1): Vec3 => {
    const u = emptyFloodUniforms();
    fillFloodUniforms(u, [lamp(over)], lightGain, spacing, white);
    return hazeColour(u, 0, h);
  };
  const base = haze({ throw: 80 });
  assert.deepEqual(haze({ throw: 25 }), base);
  assert.deepEqual(haze({ throw: 150 }), base);
  // The colours are float32: equal to about 1 part in 10^7.
  assert.ok(near(haze({ watts: 20 })[0], 2 * base[0], 1e-5), 'twice the watts, twice the haze');
  assert.ok(near(haze({}, 0.5)[0], base[0] / 2, 1e-5), 'it fades with Light spill');
  assert.ok(near(haze({}, 1, 2.7, 0.25)[0], base[0] / 4, 1e-5), 'and with the haze');
  assert.ok(near(haze({}, 1, 9)[0], base[0], 1e-5), 'the spacing cancels');
  // The light a face hazeOfSpacing spacings down the axis gets: for a 10 W,
  // 120-degree lamp 80 / 36 of the node's colour, near the 2 drawn before
  // floods had watts.
  assert.ok(near(base[0], 80 / (FLOOD.hazeOfSpacing * FLOOD.hazeOfSpacing), 1e-6), `${base[0]}`);
});

test("a flood's shadow frame holds its beam and the scene box in depth", () => {
  const f = lamp();
  const box = { min: [-300, 0, -300] as [number, number, number], max: [300, 180, 500] as [number, number, number] };
  const frame = floodShadowFrame(f, box);
  const clip = (p: Vec3): Vec3 => {
    const c = mat4MulVec4(frame.viewProj, [p[0], p[1], p[2], 1]);
    return [c[0] / c[3], c[1] / c[3], c[2] / c[3]];
  };
  const aim = clip([f.position[0] + f.direction[0] * f.throw, f.position[1] + f.direction[1] * f.throw, f.position[2] + f.direction[2] * f.throw]);
  assert.ok(near(aim[0], 0, 1e-9) && near(aim[1], 0, 1e-9), `the aim point is the map's centre: ${aim}`);
  assert.ok(aim[2] > -1 && aim[2] < 1);
  // A point on the beam's edge, at the throw, is inside the map.
  const { right } = lampBasis(f.direction);
  const half = (60 * Math.PI) / 180;
  const edge: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) edge[k] = f.position[k] + (f.direction[k] * Math.cos(half) + right[k] * Math.sin(half)) * f.throw;
  const e = clip(edge);
  assert.ok(Math.abs(e[0]) < 1 && Math.abs(e[1]) < 1, `beam edge inside: ${e}`);
  // Every box corner in front of the lamp is nearer than the far plane.
  for (let c = 0; c < 8; c++) {
    const p: Vec3 = [c & 1 ? box.max[0] : box.min[0], c & 2 ? box.max[1] : box.min[1], c & 4 ? box.max[2] : box.min[2]];
    const w = mat4MulVec4(frame.viewProj, [p[0], p[1], p[2], 1])[3];
    if (w > 0) assert.ok(clip(p)[2] < 1, `corner ${p} before the far plane`);
  }
});

test('lampBasis: right-handed, unit, up is up for a level aim', () => {
  const { right, up } = lampBasis([0, 0, -1]);
  assert.ok(right.every((v, k) => near(v, [1, 0, 0][k])), `right ${right}`);
  assert.ok(up.every((v, k) => near(v, [0, 1, 0][k])), `up ${up}`);
  const b = lampBasis([0, 1, 0]);
  assert.ok(near(Math.hypot(...b.right), 1) && near(Math.hypot(...b.up), 1), 'straight up still has a basis');
});

test('clusters: flood lights are in no cluster, their colour counts nowhere, and a merge across them skips them', () => {
  // Model A lights 0-9 along x, flood model B lights 10-13 far away, model C 14-19.
  const n = 20;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) pos.set(i >= 10 && i < 14 ? [5000, 5000, 5000] : [i * 4, 0, 0], i * 3);
  const modelStart = new Uint32Array([0, 10, 14]);
  const skip = new Uint8Array(n);
  skip.fill(1, 10, 14);
  for (const spacing of [4, 1000]) {
    const cl = buildClusters(pos, n, modelStart, spacing, skip);
    for (const [a, b] of cl.ranges) assert.ok(!skip[a] && !skip[b - 1], `range ${a}-${b} starts and ends on a kept light`);
    assert.equal(cl.counts.reduce((s, c) => s + c, 0), n - 4);
    for (let c = 0; c < cl.count; c++) assert.ok(cl.centre[c * 4] < 100, 'no centre pulled toward the flood lights');
    const colours = new Uint8Array(n * 4);
    for (let i = 10; i < 14; i++) colours.set([255, 0, 0, 255], i * 4);
    const out = new Float32Array(cl.count * 4);
    clusterColours(cl, Uint32Array.from({ length: n }, (_, i) => i), colours, out);
    for (let c = 0; c < cl.count; c++) assert.equal(out[c * 4], 0, 'no flood colour in the spill');
  }
  // Without a skip list every light is counted, as before.
  const plain = buildClusters(pos, n, modelStart, 4);
  assert.deepEqual(plain.counts, plain.ranges.map(([a, b]) => b - a));
  assert.equal(plain.skip, undefined);
});

// ------------------------------------------------------------------ aiming by hand

function aimed(node: number, light: number, position: Vec3, aim: Vec3): FloodLamp {
  const a = aimAt(position, aim);
  assert.ok(a);
  return { position, direction: a.direction, throw: a.throw, beamDegrees: 120, watts: 10, node, lights: [light] };
}

test('lampsOf: the lamps whose lights are the model’s, in node order', () => {
  const all = [aimed(0, 0, [0, 0, 0], [0, 0, -1]), aimed(2, 2, [1, 0, 0], [1, 0, -1]), aimed(3, 4, [2, 0, 0], [2, 0, -1]), aimed(5, 6, [3, 0, 0], [3, 0, -1])];
  assert.deepEqual(lampsOf(all, MODELS[1]).map((f) => f.node), [2, 3]);
  assert.deepEqual(lampsOf(all, MODELS[0]).map((f) => f.node), [0]);
  assert.deepEqual(lampsOf([], MODELS[1]), []);
});

test('aimPointOf: the lamp plus its throw along its direction', () => {
  const f = aimed(0, 0, [1, 2, 3], [1, 12, 3]);
  const p = aimPointOf(f);
  assert.ok(p.every((v, k) => near(v, [1, 12, 3][k], 1e-9)), `${p}`);
});

test('aimListWith: per node from the first, the clicked lamp at the spot, the nodes before it left auto-aimed', () => {
  // The prop's nodes 10..13; all four drawn.
  const ls = [aimed(10, 0, [0, 0, 0], [0, 5, -50]), aimed(11, 1, [10, 0, 0], [10, 5, -50]), aimed(12, 2, [20, 0, 0], [20, 5, -50]), aimed(13, 3, [30, 0, 0], [30, 5, -50])];
  const list = aimListWith(ls, 10, undefined, 2, [99, 40, -60]);
  assert.deepEqual(list, [null, null, [99, 40, -60]], 'no point for a lamp never aimed by hand');
  assert.deepEqual(cleanSettings({ lamp: 'flood', aim: list }).aim, list, 'a settings file keeps it');
  // Out of range: nothing to aim.
  assert.equal(aimListWith(ls, 10, undefined, 4, [0, 0, 0]), null);
  assert.equal(aimListWith([], 10, undefined, 0, [0, 0, 0]), null);
});

test('aimListWith: a stored list is kept exactly but for the clicked lamp, its nulls staying auto-aimed', () => {
  // Nodes 0..4; node 1 has no lamp (its lights at no finite place), nodes 3
  // and 4 are past the most drawn. The stored list covers all five.
  const ls = [aimed(0, 0, [0, 0, 0], [0, 5, -50]), aimed(2, 2, [20, 0, 0], [20, 5, -50])];
  const stored: AimPoint[] = [[1, 1, 1], [2, 2, 2], null, [4, 4, 4], [5, 5, 5]];
  const list = aimListWith(ls, 0, stored, 0, [7, 7, 7]);
  assert.ok(list);
  assert.deepEqual(list, [[7, 7, 7], [2, 2, 2], null, [4, 4, 4], [5, 5, 5]], 'the clicked lamp, the rest as stored, to the bit');
  // A stored list shorter than the lamp clicked grows to it, with nulls.
  const short = aimListWith(ls, 0, [[1, 1, 1]], 1, [8, 8, 8]);
  assert.deepEqual(short, [[1, 1, 1], null, [8, 8, 8]]);
  // The list is a copy: changing it leaves the stored one alone.
  (list[1] as Vec3)[0] = 42;
  assert.deepEqual(stored[1], [2, 2, 2]);
});

test('aimListWith then floodLamps: one light aimed by hand, the others keep following the auto-aim', () => {
  const settings0 = (id: string): PropSettings => (id === 'floods' ? { lamp: 'flood' } : {});
  const before = lampsOf(floodLamps(MODELS, LIGHTS, settings0, house()).lamps, MODELS[1]);
  const aim = aimListWith(before, MODELS[1].firstNode, undefined, 0, [50, 60, 0]);
  assert.ok(aim);
  assert.equal(aim.filter((p) => p !== null).length, 1, 'only the clicked light is stored');
  // The others are auto-aimed again, so a house that changes moves them: here
  // with no meshes at all, they take the level fallback, not a stored point.
  const settings1 = (id: string): PropSettings => (id === 'floods' ? { lamp: 'flood', aim } : {});
  const bare = lampsOf(floodLamps(MODELS, LIGHTS, settings1, null).lamps, MODELS[1]);
  assert.ok(aimPointOf(bare[0]).every((v, k) => near(v, [50, 60, 0][k], 1e-6)), 'the clicked light');
  for (const f of bare.slice(1)) assert.deepEqual(f.direction, [0, 0, -1], `light at node ${f.node} auto-aimed`);
});

test('floodLamps: an aim list made by aimListWith points each lamp where it says', () => {
  const settings0 = (id: string): PropSettings => (id === 'floods' ? { lamp: 'flood' } : {});
  const before = floodLamps(MODELS, LIGHTS, settings0, house()).lamps;
  const ours = lampsOf(before, MODELS[1]);
  const aim = aimListWith(ours, MODELS[1].firstNode, undefined, 1, [50, 60, 0]);
  assert.ok(aim);
  const settings1 = (id: string): PropSettings => (id === 'floods' ? { lamp: 'flood', aim } : {});
  const after = lampsOf(floodLamps(MODELS, LIGHTS, settings1, house()).lamps, MODELS[1]);
  assert.ok(aimPointOf(after[1]).every((v, k) => near(v, [50, 60, 0][k], 1e-6)), 'the clicked lamp');
  for (const i of [0, 2]) assert.ok(aimPointOf(after[i]).every((v, k) => near(v, aimPointOf(ours[i])[k], 1e-6)), `lamp ${i} unmoved`);
});
