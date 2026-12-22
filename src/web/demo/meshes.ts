// The demo's meshes, as the .obj and .mtl texts its folder holds:
//
//   demo-house.obj    the house, the driveway, the path and the street
//   demo-props.obj    what the lights are fixed to: the wreaths' greenery, the
//                     sign's posts, the heads' towers, the screen's legs, the
//                     presents, the oak; and the snow ploughed off the street
//   demo-gantry.obj   the beam the bells hang from, and one bell: the parts of
//   demo-bell.obj     a DMX Servo 3D, about its own origin
//   demo-hat.obj      the singer's hat about his middle, and the bobble that
//   demo-bobble.obj   swings from its tip: a second Servo 3D's
//
// Faces are wound counter-clockwise seen from outside, one normal each.

import {
  BANK,
  BANKS,
  BATTENS,
  BELL_OUTSIDE,
  BELLS,
  DOOR,
  DRIVE,
  DRUM,
  ENTRY_WALL,
  GARAGE,
  GANTRY_POST,
  GARAGE_DOOR,
  GIFTS,
  GROUND,
  HAT_BAND,
  HAT_BOBBLE,
  HAT_RINGS,
  LIVING,
  OAK,
  onHat,
  PATH,
  ROOF_GARAGE,
  ROOF_GROUND,
  ROOF_UPPER,
  SCREEN,
  SINGER_WREATH,
  SLIT,
  STREET,
  TOWER_TOP,
  TOWERS,
  UPPER,
  UPPER_LEFT,
  UPPER_RIGHT,
} from './places.ts';
import type { Box, Opening, Paving } from './places.ts';

export const HOUSE_FILE = 'demo-house.obj';
export const HOUSE_MTL = 'demo-house.mtl';
export const PROPS_FILE = 'demo-props.obj';
export const PROPS_MTL = 'demo-props.mtl';
export const GANTRY_FILE = 'demo-gantry.obj';
export const BELL_FILE = 'demo-bell.obj';
export const HAT_FILE = 'demo-hat.obj';
export const BOBBLE_FILE = 'demo-bobble.obj';

type P3 = readonly number[];

const sub = (a: P3, b: P3): number[] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: P3, b: P3): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: P3): number[] => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return v.map((x) => x / l);
};
const round = (x: number, places: number): number => Number(x.toFixed(places));

// The material of each side of a box; a side without one is left out.
interface Sides {
  front?: string;
  back?: string;
  left?: string;
  right?: string;
  top?: string;
  bottom?: string;
}

class ObjWriter {
  private v: string[] = [];
  private vn: string[] = [];
  private f: string[] = [];
  private material = '';

  face(material: string, ...points: P3[]): void {
    // A cone's tip gives the same point twice.
    const pts = points.filter((p, k) => sub(p, points[(k + 1) % points.length]).some((x) => Math.abs(x) > 1e-6));
    if (pts.length < 3) return;
    const n = unit(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0])));
    if (material !== this.material) this.f.push(`usemtl ${material}`);
    this.material = material;
    const first = this.v.length + 1;
    for (const p of pts) this.v.push(`v ${p.map((x) => round(x, 2)).join(' ')}`);
    this.vn.push(`vn ${n.map((x) => round(x, 4)).join(' ')}`);
    this.f.push(`f ${pts.map((_, k) => `${first + k}//${this.vn.length}`).join(' ')}`);
  }

  box([x0, x1, y0, y1, z0, z1]: Box, s: Sides): void {
    if (s.front) this.face(s.front, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
    if (s.back) this.face(s.back, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
    if (s.left) this.face(s.left, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
    if (s.right) this.face(s.right, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
    if (s.top) this.face(s.top, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
    if (s.bottom) this.face(s.bottom, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  }

  // One material, standing on something: no bottom.
  block(material: string, box: Box): void {
    this.box(box, { front: material, back: material, left: material, right: material, top: material });
  }

  // A round bar of `sides` sides from a to b, open at its ends.
  tube(material: string, a: P3, b: P3, ra: number, rb: number, sides: number): void {
    const along = unit(sub(b, a));
    const u = unit(cross(along, Math.abs(along[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
    const w = cross(along, u);
    const at = (c: P3, r: number, k: number): number[] => {
      const t = (k / sides) * 2 * Math.PI;
      return c.map((x, i) => x + r * (Math.cos(t) * u[i] + Math.sin(t) * w[i]));
    };
    for (let k = 0; k < sides; k++) this.face(material, at(a, ra, k), at(a, ra, k + 1), at(b, rb, k + 1), at(b, rb, k));
  }

  // A profile of [radius, depth under the origin] turned about y.
  lathe(material: string, profile: readonly (readonly [number, number])[], sides: number): void {
    const at = ([r, d]: readonly [number, number], k: number): number[] => {
      const t = (k / sides) * 2 * Math.PI;
      return [r * Math.sin(t), -d, r * Math.cos(t)];
    };
    for (let j = 1; j < profile.length; j++) {
      for (let k = 0; k < sides; k++) this.face(material, at(profile[j], k), at(profile[j], k + 1), at(profile[j - 1], k + 1), at(profile[j - 1], k));
    }
  }

  // A sheet of faces over a grid of points: seen from its front, i goes to the
  // right and j up.
  sheet(material: string, across: number, up: number, at: (i: number, j: number) => number[]): void {
    for (let i = 0; i < across; i++) for (let j = 0; j < up; j++) this.face(material, at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
  }

  // A garland: a ring facing the street, a little lumpy.
  garland(material: string, centre: P3, radius: number, thick: number, around: number, sides: number): void {
    this.sheet(material, around, sides, (i, j) => {
      const a = (i / around) * 2 * Math.PI;
      const b = (j / sides) * 2 * Math.PI;
      const r = thick * (1 + 0.16 * Math.sin((i % around) * 2.1 + (j % sides) * 1.7));
      return [centre[0] + (radius + r * Math.cos(b)) * Math.cos(a), centre[1] + (radius + r * Math.cos(b)) * Math.sin(a), centre[2] + r * Math.sin(b)];
    });
  }

  text(mtl: string): string {
    return [`mtllib ${mtl}`, ...this.v, ...this.vn, ...this.f, ''].join('\n');
  }
}

function mtlText(colours: Readonly<Record<string, string>>): string {
  return [...Object.entries(colours).flatMap(([name, kd]) => [`newmtl ${name}`, `Kd ${kd}`]), ''].join('\n');
}

// ------------------------------------------------------------------ the house

const HOUSE_COLOURS = {
  render: '0.86 0.85 0.82', // white render
  cladding: '0.14 0.145 0.155', // charcoal metal
  timber: '0.36 0.22 0.12', // cedar
  batten: '0.24 0.14 0.07',
  fascia: '0.09 0.09 0.1',
  roof: '0.2 0.2 0.21',
  frame: '0.07 0.07 0.08',
  glass: '0.03 0.045 0.06',
  door: '0.2 0.2 0.21',
  handle: '0.6 0.6 0.6',
  paving: '0.32 0.31 0.3',
  asphalt: '0.2 0.205 0.22',
  marking: '0.62 0.62 0.58',
};

// Boxes for the floors, the garage and the roof slabs, and panels on their
// fronts for the glass, the doors and the timber. A panel stands 3 units proud
// of what it covers (at 1 they fight it for depth), the glass 6, in its frame.
function house(): string {
  const o = new ObjWriter();
  // A panel on a front (facing the street) at z.
  const front = (m: string, [x0, x1, y0, y1]: Opening, z: number): void => {
    o.face(m, [x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]);
  };
  // A panel on a left side (facing -x) at x.
  const leftSide = (m: string, z0: number, z1: number, y0: number, y1: number, x: number): void => {
    o.face(m, [x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]);
  };
  // Glass in a dark frame, split into panes by mullions.
  const glazing = ([x0, x1, y0, y1]: Opening, z: number, panes: number): void => {
    front('frame', [x0, x1, y0, y1], z + 3);
    const bar = 8;
    const w = (x1 - x0 - bar * (panes + 1)) / panes;
    for (let k = 0; k < panes; k++) {
      const a = x0 + bar + k * (w + bar);
      front('glass', [a, a + w, y0 + bar, y1 - bar], z + 6);
    }
  };

  const walls = { front: 'render', back: 'render', left: 'render', right: 'render' };
  o.box(GROUND, walls);
  o.box(GARAGE, walls);
  o.box(UPPER, { ...walls, bottom: 'timber' }); // the soffit under the overhang
  for (const r of [ROOF_UPPER, ROOF_GROUND, ROOF_GARAGE]) o.box(r, { front: 'fascia', back: 'fascia', left: 'fascia', right: 'fascia', top: 'roof', bottom: 'fascia' });

  // The ground floor: glass across the living room, the entry in timber
  // with a tall pivot door and a slit window beside it.
  const gz = GROUND[5];
  glazing(LIVING, gz, 3);
  front('timber', ENTRY_WALL, gz + 3);
  front('frame', DOOR, gz + 6);
  front('handle', [DOOR[0] + 14, DOOR[0] + 20, 60, 190], gz + 9);
  glazing(SLIT, gz + 3, 1);
  // The garage door, in panels.
  const [gdx0, gdx1, gdy0, gdy1] = GARAGE_DOOR;
  const gdz = GARAGE[5] + 3;
  front('frame', GARAGE_DOOR, gdz);
  for (let k = 0; k < 5; k++) {
    const y = gdy0 + 4 + (k * (gdy1 - gdy0 - 4)) / 5;
    front('door', [gdx0 + 6, gdx1 - 6, y, y + (gdy1 - gdy0 - 4) / 5 - 4], gdz + 3);
  }
  // The upper floor: its left end wrapped in charcoal metal round a big
  // window, a high window at the right, timber battens and white render
  // between.
  const uz = UPPER[5];
  front('cladding', [UPPER[0], UPPER_LEFT[1] + 30, UPPER[2], UPPER[3]], uz + 3);
  leftSide('cladding', UPPER[4], UPPER[5], UPPER[2], UPPER[3], UPPER[0] - 1.5);
  glazing(UPPER_LEFT, uz + 3, 2);
  glazing(UPPER_RIGHT, uz, 2);
  front('timber', BATTENS, uz + 3);
  for (let x = BATTENS[0] + 8; x + 8 <= BATTENS[1]; x += 22) front('batten', [x, x + 8, BATTENS[2], BATTENS[3]], uz + 6);
  // The side windows on the left, seen from the street at an angle.
  leftSide('frame', -520, -120, 340, 560, UPPER[0] - 4.5);
  leftSide('glass', -512, -128, 348, 552, UPPER[0] - 7.5);
  leftSide('frame', -600, -200, 40, 260, GROUND[0] - 3);
  leftSide('glass', -592, -208, 48, 252, GROUND[0] - 6);
  // The driveway, the path and the street, above the snow, which lies at 0.
  const pave = (m: string, [x0, x1, z0, z1]: Paving, y = 3): void => o.face(m, [x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]);
  pave('paving', DRIVE);
  pave('paving', PATH);
  pave('asphalt', STREET);
  const middle = (STREET[2] + STREET[3]) / 2;
  for (let x = STREET[0] + 100; x < STREET[1]; x += 300) pave('marking', [x, x + 140, middle - 5, middle + 5], 6);
  return o.text(HOUSE_MTL);
}

// ------------------------------------------------------------------ what the lights are fixed to

const PROP_COLOURS = {
  gold: '0.83 0.58 0.16',
  brass: '0.5 0.34 0.12',
  wood: '0.3 0.18 0.1',
  fir: '0.05 0.2 0.08',
  red: '0.6 0.05 0.08',
  steel: '0.2 0.2 0.22',
  wrap: '0.1 0.1 0.12',
  bark: '0.16 0.11 0.08',
  snow: '0.84 0.88 0.95',
  felt: '0.66 0.05 0.08',
  fur: '0.9 0.9 0.93',
};

function props(): string {
  const o = new ObjWriter();
  // The wreaths' greenery, behind their lights: the singer's, the wall's with
  // a red bow under it, the door's.
  const w = SINGER_WREATH;
  o.garland('fir', [w.x, w.y, w.z - 27], (w.outer + w.inner) / 4, 22, 48, 8);
  o.garland('fir', [-435, 450, 143], 70, 11, 32, 6);
  for (const s of [-1, 1]) o.face('red', [-435, 382, 158], [-435 + s * 34, 382 - s * 16, 158], [-435 + s * 34, 382 + s * 16, 158]);
  o.garland('fir', [60, 170, 11], 33, 7, 24, 5);
  // The presents: a dark box inside each cube of lights, so its near faces hide
  // the lights on the far ones.
  for (const g of GIFTS) {
    const from = (n: number, c: number): number => c - (Math.trunc(n / 2) - 0.25) * g.spacing;
    const to = (n: number, c: number): number => c + (n - 1 - Math.trunc(n / 2) - 0.25) * g.spacing;
    o.block('wrap', [from(g.w, g.x), to(g.w, g.x), 0, (g.h - 1.2) * g.spacing + 4, from(g.d, g.z), to(g.d, g.z)]);
  }
  const r = DRUM.radius - 3;
  o.tube('red', [DRUM.x, 0, DRUM.z], [DRUM.x, 76, DRUM.z], r, r, 20);
  o.tube('gold', [DRUM.x, 76, DRUM.z], [DRUM.x, 76.5, DRUM.z], r, 0, 20);
  // Towers under the two heads by the tree: four legs, a zigzag up each side
  // and a plate on top. Posts behind the sign, legs under the screen.
  for (const [x, z] of TOWERS) {
    const h = 20;
    const corner = (k: number, y: number): number[] => [x + (k % 4 === 0 || k % 4 === 3 ? -h : h), y, z + (k % 4 < 2 ? h : -h)];
    for (let k = 0; k < 4; k++) {
      o.tube('steel', corner(k, 0), corner(k, TOWER_TOP - 6), 2.6, 2.6, 5);
      for (let j = 0; j < 5; j++) o.tube('steel', corner(k + (j % 2), (j * (TOWER_TOP - 6)) / 5), corner(k + 1 - (j % 2), ((j + 1) * (TOWER_TOP - 6)) / 5), 1.6, 1.6, 4);
    }
    o.block('steel', [x - 34, x + 34, TOWER_TOP - 6, TOWER_TOP, z - 28, z + 28]);
  }
  for (const x of [-640, -410, -180]) o.block('steel', [x - 4, x + 4, ROOF_UPPER[3] - 2, 780, 104, 110]);
  for (const s of [-1, 1]) {
    const x = SCREEN.x + s * (SCREEN.w / 2 - 30);
    o.block('steel', [x - 7, x + 7, 0, SCREEN.y + SCREEN.h / 2, SCREEN.z - 26, SCREEN.z - 12]);
    o.tube('steel', [x, 0, SCREEN.z - 150], [x, SCREEN.y - 40, SCREEN.z - 20], 4, 4, 5);
  }
  for (const l of OAK) o.tube('bark', l.from, l.to, l.radius, l.radius * 0.9, l.depth === 0 ? 8 : 5);
  // The snow along the street: ridges that rise and fall in long heaps, round
  // enough that no face stands out, tapering at their ends.
  for (const [x0, x1, z] of BANKS) {
    const n = Math.max(6, Math.round((x1 - x0) / 50));
    const across = [-1, -0.55, -0.15, 0.2, 0.6, 1];
    o.sheet('snow', across.length - 1, n, (j, i) => {
      const x = x0 + ((x1 - x0) * i) / n;
      const heap = 0.72 + 0.16 * Math.sin(x * 0.011) + 0.12 * Math.sin(x * 0.027 + 2);
      const end = Math.min(1, (x - x0) / 90, (x1 - x) / 90);
      return [x, heap * Math.sin((end * Math.PI) / 2) * Math.cos((across[j] * Math.PI) / 2) * BANK.top, z + across[j] * BANK.half + 5 * Math.sin(x * 0.017)];
    });
  }
  return o.text(PROPS_MTL);
}

// ------------------------------------------------------------------ the singer's hat

function hat(): string {
  const o = new ObjWriter();
  const SIDES = 30;
  o.sheet('felt', SIDES, HAT_RINGS.length - 1, (i, j) => onHat(j, i / SIDES));
  // The band: a thick roll of fur, uneven to the touch.
  const b = HAT_BAND;
  const ROUND = 8;
  o.sheet('fur', SIDES, ROUND, (i, j) => {
    const a = (i / SIDES) * 2 * Math.PI;
    const c = (j / ROUND) * 2 * Math.PI;
    const r = b.thick * (1 + 0.1 * Math.sin((i % SIDES) * 2.4 + (j % ROUND) * 1.9));
    return [Math.sin(a) * (b.wide + r * Math.cos(c)), b.y + r * Math.sin(c), b.z + Math.cos(a) * (b.deep + r * Math.cos(c))];
  });
  return o.text(PROPS_MTL);
}

// About the point it hangs from.
function bobble(): string {
  const o = new ObjWriter();
  const { radius: r, down } = HAT_BOBBLE;
  o.lathe('fur', Array.from({ length: 9 }, (_, k) => [r * Math.sin((k / 8) * Math.PI), down - r * Math.cos((k / 8) * Math.PI)] as const), 14);
  return o.text(PROPS_MTL);
}

// ------------------------------------------------------------------ the bells

function gantry(): string {
  const o = new ObjWriter();
  const top = BELLS.beam + 6;
  for (const s of [-1, 1]) o.tube('wood', [s * BELLS.foot, 0, 0], [s * BELLS.head, top, 0], GANTRY_POST, GANTRY_POST - 1, 8);
  o.tube('wood', [-BELLS.head - 26, top, 0], [BELLS.head + 26, top, 0], 7, 7, 8);
  return o.text(PROPS_MTL);
}

// Hanging from the origin, its clapper with it.
function bell(): string {
  const o = new ObjWriter();
  o.lathe('gold', [...BELL_OUTSIDE, [58, 128], [44, 104], [36, 78], [0, 40]], 28);
  o.tube('brass', [0, 30, 0], [0, -110, 0], 2.5, 2.5, 6);
  o.lathe(
    'brass',
    [
      [0, 110],
      [9, 113],
      [13, 122],
      [13, 130],
      [9, 139],
      [0, 142],
    ],
    12,
  );
  return o.text(PROPS_MTL);
}

// By file name.
export function meshFiles(): [string, string][] {
  return [
    [HOUSE_FILE, house()],
    [HOUSE_MTL, mtlText(HOUSE_COLOURS)],
    [PROPS_FILE, props()],
    [PROPS_MTL, mtlText(PROP_COLOURS)],
    [GANTRY_FILE, gantry()],
    [BELL_FILE, bell()],
    [HAT_FILE, hat()],
    [BOBBLE_FILE, bobble()],
  ];
}
