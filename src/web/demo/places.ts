// Where things stand in the demo's yard, for all that share a place: the
// lights (yard.ts), the meshes (meshes.ts), the pictures (pictures.ts) and the
// cameras (cameras.ts).
//
// xLights units, about a centimetre each: x to the right, y up, z towards the
// street. The house's ground floor front is at z = 0; the upper floor stands
// out 140 over the entry; the street is at z = 1150.

import { makeRng } from '../../core/show-writer.ts';

// ------------------------------------------------------------------ the house

// Boxes as [x0, x1, y0, y1, z0, z1].
export type Box = readonly [number, number, number, number, number, number];

export function corners([x0, x1, y0, y1, z0, z1]: Box): number[][] {
  return [x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [z0, z1].map((z) => [x, y, z])));
}

export const GROUND: Box = [-820, 260, 0, 300, -850, 0];
export const GARAGE: Box = [260, 920, 0, 300, -800, -40];
export const UPPER: Box = [-940, 120, 300, 600, -820, 140];
// The flat roofs: slabs over the walls, 20 out at the front and sides.
export const ROOF_UPPER: Box = [-960, 140, 600, 626, -840, 160];
export const ROOF_GROUND: Box = [-840, 280, 300, 322, -870, 20];
export const ROOF_GARAGE: Box = [260, 940, 300, 322, -820, -20];
export const HOUSE_BOXES: readonly Box[] = [GROUND, GARAGE, UPPER, ROOF_UPPER, ROOF_GROUND, ROOF_GARAGE];

// Openings on the fronts, as [x0, x1, y0, y1].
export type Opening = readonly [number, number, number, number];
export const LIVING: Opening = [-760, -320, 10, 290];
export const SLIT: Opening = [150, 230, 20, 280];
export const DOOR: Opening = [5, 115, 0, 255];
export const UPPER_LEFT: Opening = [-900, -600, 330, 575];
export const UPPER_RIGHT: Opening = [-130, 90, 420, 565];
export const GARAGE_DOOR: Opening = [320, 860, 0, 245];
export const ENTRY_WALL: Opening = [-150, 260, 0, 300]; // timber, under the upper floor
export const BATTENS: Opening = [-300, -160, 300, 600]; // timber on the upper floor

// The path and the driveway, as [x0, x1, z0, z1]: paved, and swept of snow.
export type Paving = readonly [number, number, number, number];
export const PATH: Paving = [-10, 130, 0, 1150];
export const DRIVE: Paving = [300, 880, -40, 1150];

// The snow over the lawns, [x0, x1, z0, z1]: past both fences and the street.
export const SNOW: Paving = [-2100, 2100, -1000, 1400];

// ------------------------------------------------------------------ the singer

// On the garage's roof, in a wreath as wide as he is tall.
export const SINGER = { x: 590, y: 497, z: -150, size: 220 };
export const SINGER_WREATH = { x: 590, y: 506, z: -156, outer: 366, inner: 330 };

// His hat's outline in a unit square, y up: a cone folded over to the right. A
// band goes under it and a bobble on its end.
export const HAT_CONE: readonly (readonly [number, number])[] = [
  [0.1, 0.18],
  [0.16, 0.42],
  [0.28, 0.68],
  [0.44, 0.86],
  [0.6, 0.92],
  [0.76, 0.86],
  [0.88, 0.7],
  [0.94, 0.56],
  [0.86, 0.56],
  [0.78, 0.64],
  [0.72, 0.62],
  [0.82, 0.42],
  [0.9, 0.18],
];
export const HAT_BOBBLE = { u: 0.91, v: 0.54, r: 0.085 };

// ------------------------------------------------------------------ the bells

// Two bells on a beam between posts. Each hangs from its own point, dx either
// side of the middle, and swings `swing` degrees from end to end.
export const BELLS = { x: -830, z: 640, beam: 300, hang: 286, dx: 76, swing: 60 };

// A bell's outside, from its crown down to its lip: [radius, depth under the
// point it hangs from].
export const BELL_OUTSIDE: readonly (readonly [number, number])[] = [
  [0, 8],
  [10, 9],
  [22, 14],
  [31, 26],
  [36, 48],
  [40, 76],
  [47, 100],
  [58, 118],
  [62, 128],
];

export function bellRadius(depth: number): number {
  for (let k = 1; k < BELL_OUTSIDE.length; k++) {
    const [r0, d0] = BELL_OUTSIDE[k - 1];
    const [r1, d1] = BELL_OUTSIDE[k];
    if (depth <= d1) return r0 + ((r1 - r0) * (depth - d0)) / (d1 - d0);
  }
  return BELL_OUTSIDE[BELL_OUTSIDE.length - 1][0];
}

// ------------------------------------------------------------------ the lawns

// The presents under the tree: cubes of lights w x h x d, spacing apart.
export interface Gift {
  x: number;
  z: number;
  w: number;
  h: number;
  d: number;
  spacing: number;
}
export const GIFTS: readonly Gift[] = [
  { x: -1090, z: 600, w: 8, h: 8, d: 8, spacing: 11 },
  { x: -1200, z: 690, w: 9, h: 4, d: 6, spacing: 11 },
];
export const DRUM = { x: -1012, z: 540, radius: 42 };

export const SNOWMAN = { x: 1035, y: 120, z: 660, size: 240 };
// His shoulder, from his middle, as shares of his size, and how far his
// waving arm's branch hangs at rest.
export const SNOWMAN_SHOULDER = { x: 0.148, y: 0.03 };
export const SNOWMAN_ARM_DEGREES = -15;

// The bare oak behind the garage: a trunk that branches three times, as
// tapering pieces.
export interface Limb {
  from: readonly number[];
  to: readonly number[];
  radius: number;
  depth: number; // branchings from the trunk
}

function growOak(): Limb[] {
  const rng = makeRng(77);
  const out: Limb[] = [];
  const unit = (v: number[]): number[] => {
    const l = Math.hypot(v[0], v[1], v[2]);
    return v.map((x) => x / l);
  };
  const PIECES = 3;
  const grow = (base: readonly number[], towards: number[], length: number, radius: number, depth: number): void => {
    let from = base;
    let dir = towards;
    for (let k = 0; k < PIECES; k++) {
      const to = from.map((v, i) => v + (dir[i] * length) / PIECES);
      out.push({ from, to, radius: radius * (1 - 0.25 * (k / PIECES)), depth });
      from = to;
      dir = unit([dir[0] + (rng() - 0.5) * 0.35, dir[1] + 0.1, dir[2] + (rng() - 0.5) * 0.35]);
    }
    if (depth >= 3) return;
    const branches = depth === 0 ? 5 : 3;
    const turn = rng() * Math.PI * 2;
    for (let k = 0; k < branches; k++) {
      const a = turn + (k / branches) * Math.PI * 2 + (rng() - 0.5) * 0.5;
      const spread = 0.5 + rng() * 0.35;
      const next = unit([dir[0] * 0.8 + Math.cos(a) * spread, dir[1] * 0.8 + 0.12, dir[2] * 0.8 + Math.sin(a) * spread * 0.7]);
      grow(from, next, length * (0.66 + rng() * 0.14), radius * 0.62, depth + 1);
    }
  };
  grow([985, 0, -330], [0, 1, 0], 270, 15, 0);
  return out;
}
export const OAK: readonly Limb[] = growOak();
