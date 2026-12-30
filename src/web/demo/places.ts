// Where things stand in the demo's yard, for all that share a place: the
// lights (yard.ts), the meshes (meshes.ts), the pictures (pictures.ts) and the
// cameras (cameras.ts).
//
// xLights units, about a centimetre each: x to the right, y up, z towards the
// street. The house's ground floor front is at z = 0; the upper floor stands
// out 140 over the entry; the fences are at z = 1150 and the street past them.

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

// The path, the driveway and the street, as [x0, x1, z0, z1]: paved, and swept
// of snow.
export type Paving = readonly [number, number, number, number];
export const PATH: Paving = [-10, 130, 0, 1230];
export const DRIVE: Paving = [300, 880, -40, 1230];
export const STREET: Paving = [-2300, 2300, 1230, 1830];

// The snow over the lawns and the far side of the street, [x0, x1, z0, z1].
export const SNOW: Paving = [-2300, 2300, -1000, 2600];

// The snow ploughed up along the street's two edges, [x0, x1, z]: a ridge
// BANK.half deep either side of z, up to BANK.top high, open at the path and
// the driveway. Low enough that the fences' lights show over it.
export const BANK = { half: 46, top: 24 };
export const BANKS: readonly (readonly [number, number, number])[] = [
  [-2300, PATH[0] - 14, 1212],
  [PATH[1] + 14, DRIVE[0] - 14, 1212],
  [DRIVE[1] + 14, 2300, 1212],
  [-2300, 2300, 1850],
];

// ------------------------------------------------------------------ the window upstairs

// An arch of candles in the high window, in a square `size` across round its
// middle: its lights (yard.ts) and the picture behind them (pictures.ts). In
// that square, from 0 to 1 and y up: a board, half an oval on it, and a candle
// at each of `count` places round the oval.
export const CANDLES = { x: -20, y: 492, z: 152, size: 196, count: 7, board: 0.17, wide: 0.42, high: 0.34, tall: 0.1 };
export const candleAt = (k: number): readonly [number, number] => {
  const a = Math.PI * (1 - (k + 0.5) / CANDLES.count);
  return [0.5 + CANDLES.wide * Math.cos(a), CANDLES.board + CANDLES.high * Math.sin(a)];
};

// ------------------------------------------------------------------ the singer

// On the garage's roof, in a wreath as wide as he is tall.
export const SINGER = { x: 590, y: 497, z: -150, size: 220 };
export const SINGER_WREATH = { x: 590, y: 506, z: -156, outer: 366, inner: 330 };

// His hat, from his middle, on his head: his crown is 140 up, and at the band
// he is 72 wide and 100 deep either side. A roll of fur round his brow, a cone
// over his crown folded down to the right, and a bobble that hangs from its tip.
//
// The cone as rings along its middle: where the ring is, and its half width
// and half depth.
export interface HatRing {
  at: readonly [number, number, number];
  wide: number;
  deep: number;
}
const HAT_KNOTS: readonly (readonly [number, number, number, number, number])[] = [
  [0, 90, 4, 82, 106],
  [0, 116, 3, 78, 100],
  [2, 144, 0, 68, 86],
  [8, 171, -4, 55, 68],
  [21, 196, -6, 43, 51],
  [42, 213, -6, 32, 37],
  [66, 216, -4, 24, 27],
  [87, 204, -2, 17, 19],
  [101, 184, 0, 11, 12],
  [107, 166, 0, 6, 6],
];
// Between the knots by Catmull-Rom, a knot past each end standing still.
export const HAT_RINGS: readonly HatRing[] = HAT_KNOTS.slice(1).flatMap((_, k) => {
  const p = [k - 1, k, k + 1, k + 2].map((i) => HAT_KNOTS[Math.max(0, Math.min(HAT_KNOTS.length - 1, i))]);
  const at = (t: number): number[] => p[0].map((_v, q) => 0.5 * (2 * p[1][q] + (p[2][q] - p[0][q]) * t + (2 * p[0][q] - 5 * p[1][q] + 4 * p[2][q] - p[3][q]) * t * t + (3 * p[1][q] - p[0][q] - 3 * p[2][q] + p[3][q]) * t * t * t));
  return (k === HAT_KNOTS.length - 2 ? [0, 1 / 3, 2 / 3, 1] : [0, 1 / 3, 2 / 3]).map((t): HatRing => {
    const [x, y, z, wide, deep] = at(t);
    return { at: [x, y, z], wide, deep };
  });
});
// A point on ring i, `turn` round it from the front (0) by his left (a quarter),
// `out` further out than the cloth. The rings lean as the cone folds.
export function onHat(i: number, turn: number, out = 0): number[] {
  const { at, wide, deep } = HAT_RINGS[i];
  const a = HAT_RINGS[Math.max(0, i - 1)].at;
  const b = HAT_RINGS[Math.min(HAT_RINGS.length - 1, i + 1)].at;
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const s = Math.sin(turn * 2 * Math.PI) * (wide + out);
  return [at[0] + (s * (b[1] - a[1])) / l, at[1] - (s * (b[0] - a[0])) / l, at[2] + Math.cos(turn * 2 * Math.PI) * (deep + out)];
}
export const HAT_BAND = { y: 102, z: 4, wide: 79, deep: 103, thick: 13 };
// Swings from the cone's tip, `swing` degrees from end to end.
export const HAT_BOBBLE = { from: [107, 168, 1] as const, down: 15, radius: 17, swing: 50 };

// ------------------------------------------------------------------ the bells

// Two bells on a beam between posts. Each hangs from its own point, dx either
// side of the middle, and swings `swing` degrees from end to end, clear of the
// other and of the posts (test/demo-yard.test.ts), whose middles stand `foot`
// from the middle on the ground and `head` at the beam.
export const BELLS = { x: -826, z: 640, beam: 300, hang: 286, dx: 78, swing: 44, foot: 206, head: 196 };
export const GANTRY_POST = 6; // a post's radius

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
export const DRUM = { x: -985, z: 540, radius: 42 };

// The two towers the heads by the tree stand on, [x, z]: outside the tree's
// outline on the left, and between it and the house, high enough that both
// heads show over the bells' beam, on a phone held upright too, which looks
// from hardly over the ground.
export const TOWERS: readonly (readonly [number, number])[] = [
  [-1760, 0],
  [-1055, 0],
];
export const TOWER_TOP = 325;

// The screen: its middle, and its lights' width and height.
export const SCREEN = { x: 1400, y: 332, z: 250, w: 560, h: 304 };

// Right of the drive, clear of the drive's poles from the street.
export const SNOWMAN = { x: 1142, y: 120, z: 700, size: 240 };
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
