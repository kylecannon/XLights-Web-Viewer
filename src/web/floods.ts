// Which lights are flood lamps, where each stands and where it points: from
// the per-prop settings (prop-settings.ts) and the loaded show to the
// renderer's FloodLamp list (render/floods.ts). No GL; test/floods.test.ts
// runs it against a made-up house.
//
// A prop whose settings say lamp 'flood' turns each of its nodes into a lamp
// at the mean of the node's lights. A node aims at its point in the prop's
// aim list when it has one (not null); otherwise it is auto-aimed:
//
// 1. Horizontal rays round the compass, a quarter of the way up from the
//    lamp to the top of the meshes, find the nearest near-vertical face: the
//    wall of the house it stands in front of. A curb, a step, a planter or a
//    low fence is under those rays, so it neither wins nor blocks the wall
//    behind it. (The nearest mesh point of all would be the lawn or the
//    foundation.) Only with no wall at that height are the rays cast again
//    at the lamp's own height.
// 2. Rays at that heading, stepped up from there, climb that wall while they
//    still meet it, to find its top (the eave).
// 3. The lamp aims at the wall a little above half way up from its own
//    height, never steeper than 45 degrees, so the wash covers the wall
//    rather than the lawn.
//
// With no wall within reach it aims along the heading toward the middle of
// the meshes, tilted up 20 degrees.
//
// Only the first MAX_FLOODS lamps light the house (render/floods.ts), so
// only those are aimed; the nodes past them are counted.

import type { AimPoint, PropSettings, Vec3 } from './prop-settings.ts';
import type { SurfaceHits } from './surface.ts';
import { DEFAULT_BEAM_DEGREES, DEFAULT_WATTS, MAX_FLOODS, clampBeam } from './render/floods.ts';
import type { FloodLamp } from './render/floods.ts';

// The parts of a model and of the light batch this needs (src/core/show.ts
// ShowModel and ShowPixels have them).
export interface FloodModel {
  xlId: string;
  firstNode: number;
  firstLight: number;
  lightCount: number;
}

export interface FloodLights {
  positions: Float32Array;
  nodeIndex: Uint32Array;
}

// The meshes a lamp aims at (SurfaceHits has these).
export type AimSurfaces = Pick<SurfaceHits, 'meshRay' | 'lastNormal' | 'box'>;

export const AIM = {
  fanSteps: 72, // horizontal rays round the compass (5 degrees apart)
  fineSteps: 10, // then this many each side of the best, a degree apart
  wallNormalY: 0.5, // a face counts as a wall when |normal.y| is under this (within 30 degrees of vertical)
  searchShare: 0.25, // the compass rays' height, this share of the way from the lamp to the meshes' top
  climbSteps: 32, // heights tried up the wall
  wallShare: 0.55, // aim this far up the wall from the lamp's height to its top
  maxTiltDegrees: 45,
  fallbackTiltDegrees: 20,
};

export interface Aim {
  direction: Vec3; // unit
  throw: number; // distance to the aim point
}

function unit(v: Vec3): Vec3 | null {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : null;
}

// The aim from p at the point q, or null when they are (nearly) the same.
export function aimAt(p: Vec3, q: Vec3): Aim | null {
  const d: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const l = Math.hypot(d[0], d[1], d[2]);
  if (!(l > 1e-6)) return null;
  return { direction: [d[0] / l, d[1] / l, d[2] / l], throw: l };
}

// Distance to a wall along the horizontal heading a (radians, x = cos, z =
// sin) from (x, y, z), within maxT, or -1.
function wallAt(s: AimSurfaces, x: number, y: number, z: number, a: number, maxT = Infinity): number {
  const t = s.meshRay(x, y, z, Math.cos(a), 0, Math.sin(a), maxT);
  if (t <= 0) return -1;
  const n = s.lastNormal();
  return n && Math.abs(n[1]) < AIM.wallNormalY ? t : -1;
}

// Auto-aim from p (see the top of this file). Null with no meshes at all.
export function autoAim(p: Vec3, s: AimSurfaces): Aim | null {
  const box = s.box();
  if (!box) return null;
  // 1. The nearest wall round the compass, then refined: first above the
  // low things in the yard, then at the lamp's height.
  let best = -1;
  let bestT = Infinity;
  let foundY = p[1];
  const top = box.max[1];
  for (const y of top > p[1] ? [p[1] + (top - p[1]) * AIM.searchShare, p[1]] : [p[1]]) {
    const tryHeading = (a: number): void => {
      const t = wallAt(s, p[0], y, p[2], a, bestT);
      if (t > 0 && t < bestT) {
        bestT = t;
        best = a;
      }
    };
    for (let k = 0; k < AIM.fanSteps; k++) tryHeading((k / AIM.fanSteps) * Math.PI * 2);
    if (best >= 0) {
      const coarse = best;
      const step = (Math.PI * 2) / AIM.fanSteps / (AIM.fineSteps + 1);
      for (let k = -AIM.fineSteps; k <= AIM.fineSteps; k++) if (k !== 0) tryHeading(coarse + k * step);
      foundY = y;
      break;
    }
  }
  if (best < 0) {
    // No wall: toward the middle of the meshes, tilted up.
    const c: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
    const h = unit([c[0] - p[0], 0, c[2] - p[2]]) ?? [0, 0, -1];
    const tilt = (AIM.fallbackTiltDegrees * Math.PI) / 180;
    const dist = Math.max(Math.hypot(c[0] - p[0], c[2] - p[2]), 1e-3);
    return { direction: [h[0] * Math.cos(tilt), Math.sin(tilt), h[2] * Math.cos(tilt)], throw: dist / Math.cos(tilt) };
  }
  // 2. Climb the wall from where it was found: while a ray higher up still
  // meets a wall about as far away, the wall goes on up.
  let wallTop = foundY;
  if (top > foundY) {
    const dy = (top - foundY) / AIM.climbSteps;
    for (let k = 1; k <= AIM.climbSteps; k++) {
      const y = foundY + k * dy;
      const t = wallAt(s, p[0], y, p[2], best, bestT * 1.5 + dy);
      if (t < 0) break;
      wallTop = y;
    }
  }
  // 3. A little above half way up, no steeper than the limit.
  const rise = Math.min((wallTop - p[1]) * AIM.wallShare, bestT * Math.tan((AIM.maxTiltDegrees * Math.PI) / 180));
  const y = p[1] + Math.max(0, rise);
  const t = wallAt(s, p[0], y, p[2], best, bestT * 1.5 + 1);
  const reach = t > 0 ? t : bestT;
  const q: Vec3 = [p[0] + Math.cos(best) * reach, y, p[2] + Math.sin(best) * reach];
  return aimAt(p, q);
}

// The flood lamps of the props whose settings make them floods, in model
// order: the first max of them (the most that light the house), and how many
// flood nodes there are past those, which are not aimed. settings(xlId) gives
// a prop's settings ({} for the defaults); aims caches auto-aims by lamp
// position, so a change to one prop does not aim every other again.
export function floodLamps(
  models: readonly FloodModel[],
  lights: FloodLights,
  settings: (xlId: string) => PropSettings,
  surfaces: AimSurfaces | null,
  aims: Map<string, Aim | null> = new Map(),
  max = MAX_FLOODS,
): { lamps: FloodLamp[]; leftOver: number } {
  const out: FloodLamp[] = [];
  let leftOver = 0;
  for (const m of models) {
    if (m.xlId === '') continue;
    const s = settings(m.xlId);
    if (s.lamp !== 'flood') continue;
    const beam = clampBeam(s.beamDegrees ?? DEFAULT_BEAM_DEGREES);
    const watts = s.watts ?? DEFAULT_WATTS;
    // The model's lights by node, in node order.
    const byNode = new Map<number, number[]>();
    for (let i = m.firstLight; i < m.firstLight + m.lightCount; i++) {
      const node = lights.nodeIndex[i];
      const list = byNode.get(node);
      if (list) list.push(i);
      else byNode.set(node, [i]);
    }
    const nodes = [...byNode.keys()].sort((a, b) => a - b);
    for (const node of nodes) {
      const ls = byNode.get(node) as number[];
      const p: Vec3 = [0, 0, 0];
      for (const i of ls) for (let k = 0; k < 3; k++) p[k] += lights.positions[i * 3 + k] / ls.length;
      if (!p.every(Number.isFinite)) continue;
      if (out.length >= max) {
        leftOver++;
        continue;
      }
      const point = s.aim?.[node - m.firstNode];
      let aim = point ? aimAt(p, point) : null;
      if (!aim && surfaces) {
        const key = `${p[0]},${p[1]},${p[2]}`;
        if (!aims.has(key)) aims.set(key, autoAim(p, surfaces));
        aim = aims.get(key) ?? null;
      }
      // Nothing to aim at: no meshes, no aim stored. A flood still stands
      // there, aimed level toward -z (where xLights' default camera looks).
      aim ??= { direction: [0, 0, -1], throw: 100 };
      out.push({ position: p, direction: aim.direction, throw: aim.throw, beamDegrees: beam, watts, node, lights: ls });
    }
  }
  return { lamps: out, leftOver };
}

// ------------------------------------------------------------------ aiming by hand

// The point a lamp is aimed at.
export function aimPointOf(f: Pick<FloodLamp, 'position' | 'direction' | 'throw'>): Vec3 {
  return [f.position[0] + f.direction[0] * f.throw, f.position[1] + f.direction[1] * f.throw, f.position[2] + f.direction[2] * f.throw];
}

// The lamps drawn for one model, in node order: those whose lights are the
// model's.
export function lampsOf(lamps: readonly FloodLamp[], m: Pick<FloodModel, 'firstLight' | 'lightCount'>): FloodLamp[] {
  return lamps.filter((f) => f.lights.length > 0 && f.lights[0] >= m.firstLight && f.lights[0] < m.firstLight + m.lightCount);
}

// The prop's aim list after its index'th lamp drawn (0 for the first) is
// aimed at point: per node from the model's first, the list stored before
// kept as it was but for that lamp's node. A node with no point stays null,
// auto-aimed, so a lamp never aimed by hand keeps following its auto-aim (a
// prop moved in xLights, a mesh found later). Null when there is no such lamp.
export function aimListWith(
  lamps: readonly FloodLamp[],
  firstNode: number,
  stored: readonly AimPoint[] | undefined,
  index: number,
  point: Vec3,
): AimPoint[] | null {
  const target = lamps[index];
  if (!target) return null;
  const out: AimPoint[] = (stored ?? []).map((p) => (p ? [p[0], p[1], p[2]] : null));
  const at = target.node - firstNode;
  while (out.length <= at) out.push(null);
  out[at] = [point[0], point[1], point[2]];
  return out;
}
