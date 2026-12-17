// The demo show's yard: a modern two-storey house (an .obj with materials)
// and about 60,000 lights around it, the controller that drives them, the
// flood lamps' settings and a saved camera fitted to the window. Every name
// starts with "Demo".
//
// xLights units, about a centimetre each: x to the right, y up, z towards
// the street. The house's ground floor front is at z = 0; the upper floor
// stands out 140 over the entry; the street is at z = 1150.
//
//   the house     ground floor x -820..260, garage 260..920, upper floor
//                 -940..120 (y 300..600), flat roofs at 322 and 626
//   the left lawn a megatree, three spinners, a row of arches, nine mini
//                 trees and a fence along the street
//   the path      from the door to the street under seven arches, stakes
//                 along both sides
//   the driveway  fourteen pixel poles, each with a star on top
//   the right lawn a big matrix, two spinners, five mini trees, a fence

import { loadShowLayout } from '../../core/show.ts';
import { mat4MulVec4, mat4Multiply } from '../../core/math.ts';
import {
  archesShape,
  customPointsShape,
  customShape,
  makeRng,
  matrixShape,
  modelXml,
  polyLineShape,
  singleLineShape,
  starPath,
  treeShape,
  uuid,
  windowFrameShape,
} from '../../core/show-writer.ts';
import type { Shape } from '../../core/show-writer.ts';
import { projectionMatrix, viewMatrix } from '../camera.ts';

export const HOUSE_FILE = 'demo-house.obj';
export const HOUSE_MTL = 'demo-house.mtl';
export const FLOODS = 'Demo Floods';
export const CONTROLLER_IP = '192.0.2.10'; // TEST-NET-1: never a real controller

// ------------------------------------------------------------------ the house's shape

// Boxes as [x0, x1, y0, y1, z0, z1].
type Box = readonly [number, number, number, number, number, number];

const GROUND: Box = [-820, 260, 0, 300, -850, 0];
const GARAGE: Box = [260, 920, 0, 300, -800, -40];
const UPPER: Box = [-940, 120, 300, 600, -820, 140];
// The flat roofs: slabs over the walls, 20 out at the front and sides.
const ROOF_UPPER: Box = [-960, 140, 600, 626, -840, 160];
const ROOF_GROUND: Box = [-840, 280, 300, 322, -870, 20];
const ROOF_GARAGE: Box = [260, 940, 300, 322, -820, -20];

// Openings on the fronts, as [x0, x1, y0, y1].
const LIVING: readonly number[] = [-760, -320, 10, 290];
const SLIT: readonly number[] = [150, 230, 20, 280];
const DOOR: readonly number[] = [5, 115, 0, 255];
const UPPER_LEFT: readonly number[] = [-900, -600, 330, 575];
const UPPER_RIGHT: readonly number[] = [-130, 90, 420, 565];
const GARAGE_DOOR: readonly number[] = [320, 860, 0, 245];
const ENTRY_WALL: readonly number[] = [-150, 260, 0, 300]; // timber, under the upper floor
const BATTENS: readonly number[] = [-300, -160, 300, 600]; // timber on the upper floor

// ------------------------------------------------------------------ the props

export interface YardProp {
  name: string;
  shape: Shape;
  pixelSize: number;
}

function prop(name: string, shape: Shape, pixelSize = 2): YardProp {
  return { name, shape, pixelSize };
}

// Nodes for a run of lights spaced about `spacing` apart.
const along = (length: number, spacing: number): number => Math.round(length / spacing);

// A line's length through its points.
function polyLength(p: number[][]): number {
  let s = 0;
  for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1], p[i][2] - p[i - 1][2]);
  return s;
}

function polyProp(name: string, points: number[][], spacing: number): YardProp {
  return prop(name, polyLineShape(along(polyLength(points), spacing), points));
}

function lineProp(name: string, from: number[], to: number[], spacing: number, pixelSize = 2): YardProp {
  return prop(name, singleLineShape(along(polyLength([from, to]), spacing), from, to), pixelSize);
}

// A window outline: lights about 4 apart round an opening, a little proud
// of the glass.
function windowProp(name: string, [x0, x1, y0, y1]: readonly number[], z: number): YardProp {
  const w = x1 - x0 + 16;
  const h = y1 - y0 + 16;
  return prop(name, windowFrameShape(along(w, 4), along(h, 4), [(x0 + x1) / 2, (y0 + y1) / 2, z], w, h));
}

// A spinner: arms from near the middle out, numbered arm by arm from the
// middle, then a ring round the outside.
function spinnerShape(arms: number, perArm: number, ring: number, centre: number[], size: number): Shape {
  const pts: number[][] = [];
  for (let a = 0; a < arms; a++) {
    const ang = Math.PI / 2 - (a / arms) * 2 * Math.PI;
    for (let k = 0; k < perArm; k++) {
      const r = 0.1 + (0.36 * k) / (perArm - 1);
      pts.push([0.5 + r * Math.cos(ang), 0.5 + r * Math.sin(ang)]);
    }
  }
  for (let k = 0; k < ring; k++) {
    const ang = Math.PI / 2 - (k / ring) * 2 * Math.PI;
    pts.push([0.5 + 0.49 * Math.cos(ang), 0.5 + 0.49 * Math.sin(ang)]);
  }
  return customPointsShape(81, pts, centre, size);
}

// Where each flood lamp points: fanned across the front, the upper floor and
// the ground floor in turn (xlights-web-viewer.json "aim").
const FLOOD_AIMS: readonly (readonly number[])[] = Array.from({ length: 8 }, (_, k) =>
  k % 2 === 0 ? [-900 + k * 163, 470, UPPER[5]] : [-900 + k * 163, 170, GROUND[5]],
);
// The cinematic look weighs a flood's watts against its bulbs' spill, which
// it scales by the square of the yard's light spacing (render/floods.ts). The
// lights here are about 3 units apart, so it takes 800 W a lamp for the wash
// to show beside 60,000 bulbs; at 30 W it is lost.
const FLOOD_WATTS = 800;

function makeProps(): YardProp[] {
  const out: YardProp[] = [];
  const add = (p: YardProp): void => {
    out.push(p);
  };
  // Permanent-style lights round the upper roof's whole edge (seen from
  // above, a run up one side and not the back reads as a stray stroke), along
  // the lower roofs' fronts, under the upper floor and up the corners.
  const [ux0, ux1, , uy1, uz0, uz1] = ROOF_UPPER;
  add(polyProp('Demo Roofline Upper', [[ux0 - 2, uy1 + 2, uz0 - 2], [ux0 - 2, uy1 + 2, uz1 + 2], [ux1 + 2, uy1 + 2, uz1 + 2], [ux1 + 2, uy1 + 2, uz0 - 2], [ux0 - 2, uy1 + 2, uz0 - 2]], 2));
  const gy = ROOF_GROUND[3] + 2;
  add(polyProp('Demo Roofline Lower', [[UPPER[1] + 2, gy, ROOF_GROUND[5] + 2], [ROOF_GROUND[1] + 2, gy, ROOF_GROUND[5] + 2], [ROOF_GROUND[1] + 2, gy, ROOF_GARAGE[5] + 2], [ROOF_GARAGE[1] + 2, gy, ROOF_GARAGE[5] + 2]], 2));
  add(lineProp('Demo Soffit', [UPPER[0], UPPER[2] - 4, UPPER[5] + 2], [UPPER[1], UPPER[2] - 4, UPPER[5] + 2], 2));
  add(lineProp('Demo Corner 1', [UPPER[0] - 2, UPPER[2], UPPER[5] + 2], [UPPER[0] - 2, UPPER[3], UPPER[5] + 2], 2));
  add(lineProp('Demo Corner 2', [UPPER[1] + 2, UPPER[2], UPPER[5] + 2], [UPPER[1] + 2, UPPER[3], UPPER[5] + 2], 2));
  add(lineProp('Demo Corner 3', [GARAGE[1] + 2, 0, GARAGE[5] + 2], [GARAGE[1] + 2, GARAGE[3], GARAGE[5] + 2], 2));
  add(lineProp('Demo Corner 4', [GROUND[0] - 2, 0, GROUND[5] + 2], [GROUND[0] - 2, GROUND[3] - 4, GROUND[5] + 2], 2));
  // Window and door outlines.
  add(windowProp('Demo Window Living', LIVING, GROUND[5] + 10));
  add(windowProp('Demo Window Hall', SLIT, GROUND[5] + 10));
  add(windowProp('Demo Door', DOOR, GROUND[5] + 10));
  add(windowProp('Demo Window Upper Left', UPPER_LEFT, UPPER[5] + 10));
  add(windowProp('Demo Window Upper Right', UPPER_RIGHT, UPPER[5] + 10));
  // The garage door is a matrix, 5 apart; the big matrix on the right lawn
  // is 176 x 96 at 3.2.
  const [gx0, gx1, gy0, gy1] = GARAGE_DOOR;
  add(prop('Demo Garage Matrix', matrixShape(108, 48, true, 5, [(gx0 + gx1) / 2, (gy0 + gy1) / 2, GARAGE[5] + 8]), 2));
  // It stands on a frame, its foot about 150 up, clear of the spinners
  // before it.
  add(prop('Demo Mega Matrix', matrixShape(176, 96, true, 3.2, [1330, 300, 250]), 2));
  // The megatree, 9 m, 64 strings of 200, and its star.
  add(prop('Demo Megatree', treeShape(64, 200, 900, [-1300, 0, 300])));
  add(prop('Demo Tree Star', customShape(40, starPath(5), 120, [-1300, 965, 300], 150), 3));
  // Spinners on stakes, the left three clear of the megatree's skirt.
  const spinners: [number, number][] = [
    [-820, 640],
    [-570, 640],
    [-320, 640],
    [1150, 680],
    [1500, 680],
  ];
  spinners.forEach(([x, z], k) => add(prop(`Demo Spinner ${k + 1}`, spinnerShape(24, 16, 96, [x, 130, z], 170))));
  // Arches along the left lawn, and seven over the path.
  add(prop('Demo Lawn Arches', archesShape(6, 120, [-1460, 0, 840], [-170, 0, 840], 1)));
  for (let k = 0; k < 7; k++) {
    const z = 260 + k * 130;
    add(prop(`Demo Path Arch ${k + 1}`, archesShape(1, 150, [-40, 0, z], [160, 0, z], 2.3)));
  }
  // Stakes along both sides of the path.
  for (const [side, x] of [['L', -35], ['R', 155]] as const) {
    for (let k = 0; k < 12; k++) {
      const z = 200 + k * 80;
      add(prop(`Demo Stake ${side}${String(k + 1).padStart(2, '0')}`, singleLineShape(20, [x, 0, z], [x, 40, z])));
    }
  }
  // Pixel poles down both sides of the driveway, a star on each.
  for (const [side, x] of [['L', 290], ['R', 890]] as const) {
    for (let k = 0; k < 7; k++) {
      const z = 120 + k * 150;
      add(prop(`Demo Pole ${side}${k + 1}`, singleLineShape(100, [x, 0, z], [x, 160, z])));
      add(prop(`Demo Pole Star ${side}${k + 1}`, customShape(24, starPath(5), 50, [x, 190, z], 56), 3));
    }
  }
  // Mini trees: a row along each lawn's street edge, and two by the door.
  const minis: number[][] = [];
  for (let k = 0; k < 9; k++) minis.push([-1520 + k * 170, 1010]);
  for (let k = 0; k < 5; k++) minis.push([1010 + k * 150, 1010]);
  minis.push([-90, 90], [210, 90]);
  minis.forEach(([x, z], k) => add(prop(`Demo Minitree ${String(k + 1).padStart(2, '0')}`, treeShape(20, 40, 180, [x, 0, z]))));
  // The fences along the street.
  add(lineProp('Demo Fence Left', [-1580, 50, 1150], [-60, 50, 1150], 3));
  add(lineProp('Demo Fence Right', [960, 50, 1150], [1640, 50, 1150], 3));
  // Eight flood lamps on the lawn, left of the path, washing the front
  // (FLOOD_WATTS).
  add(prop(FLOODS, singleLineShape(FLOOD_AIMS.length, [-940, 6, 400], [-220, 6, 400]), 4));
  return out;
}

export const PROPS: readonly YardProp[] = makeProps();

export const NODE_COUNT = PROPS.reduce((s, p) => s + p.shape.nodes, 0);
// Channels stored per frame: every prop's, rounded up to a multiple of 4.
export const CHANNEL_COUNT = Math.ceil(PROPS.reduce((s, p) => s + p.shape.channels, 0) / 4) * 4;

// ------------------------------------------------------------------ layout

export interface YardFiles {
  rgbeffects: string;
  networks: string;
  obj: string;
  mtl: string;
  settings: string; // xlights-web-viewer.json
}

interface Models {
  lines: string[];
  floodsId: string;
}

function modelLines(): Models {
  const rng = makeRng(2025);
  let ch = 1;
  const lines: string[] = [];
  let floodsId = '';
  for (const p of PROPS) {
    const xlId = uuid(rng);
    if (p.name === FLOODS) floodsId = xlId;
    lines.push(...modelXml({ shape: p.shape, name: p.name, xlId, pixelSize: p.pixelSize, startChannel: String(ch) }));
    ch += p.shape.channels;
  }
  return { lines, floodsId };
}

const MESH_BRIGHTNESS = 60;

function rgbeffectsText(models: string[], cam: DemoCamera | null): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xrgb>',
    '  <models type="rgb_effects">',
    ...models,
    '  </models>',
    '  <view_objects>',
    `    <view_object DisplayAs="Mesh" name="Demo House" LayoutGroup="Default" Active="1" ObjFile="${HOUSE_FILE}" Brightness="${MESH_BRIGHTNESS}" MeshOnly="0" WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="1" ScaleY="1" ScaleZ="1" RotateX="0" RotateY="0" RotateZ="0"/>`,
    '  </view_objects>',
    '  <effects version="0007"/>',
    '  <palettes/>',
    '  <modelGroups/>',
    '  <layoutGroups/>',
    '  <perspectives/>',
    '  <settings>',
    '    <LayoutMode3D value="1"/>',
    '  </settings>',
    '  <colors/>',
    ...(cam
      ? [
          '  <Viewpoints>',
          `    <Camera name="${DEMO_CAMERA}" posX="0" posY="0" posZ="0" angleX="${cam.angleX}" angleY="0" angleZ="0" distance="${cam.distance}" zoom="1" panx="0" pany="${cam.panY}" panz="0" is_3d="1"/>`,
          '  </Viewpoints>',
        ]
      : ['  <Viewpoints/>']),
    '</xrgb>',
    '',
  ].join('\n');
}

// The layout alone, without a camera: what the lights are rendered on.
export function yardLayoutText(): string {
  return rgbeffectsText(modelLines().lines, null);
}

// aspect: the window's width / height, which picks the camera; 0 for none.
export function yardFiles(aspect: number): YardFiles {
  const { lines, floodsId } = modelLines();
  const rgbeffects = rgbeffectsText(lines, cameraFor(aspect));
  const networks = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Networks computer="demo">',
    `\t<Controller Id="1" Name="Demo Controller" Type="Ethernet" Vendor="" Model="" Protocol="DDP" IP="${CONTROLLER_IP}" ActiveState="Active" AutoLayout="1" AutoSize="1" FullxLightsControl="1">`,
    `\t\t<network NetworkType="DDP" ComPort="${CONTROLLER_IP}" BaudRate="1" MaxChannels="${CHANNEL_COUNT}" KeepChannelNumbers="1" ChannelsPerPacket="1440"/>`,
    '\t</Controller>',
    '</Networks>',
    '',
  ].join('\n');
  const settings = `${JSON.stringify({ version: 1, props: { [floodsId]: { name: FLOODS, lamp: 'flood', beamDegrees: 70, watts: FLOOD_WATTS, aim: FLOOD_AIMS } } }, null, 2)}\n`;
  return { rgbeffects, networks, ...house(), settings };
}

// ------------------------------------------------------------------ camera

// The saved camera's name.
export const DEMO_CAMERA = 'Yard';

export interface DemoCamera {
  angleX: number;
  panY: number;
  distance: number;
}

const CAMERA_ANGLE_X = 14;
// Where the lights and the house go, in clip space: across within SIDE, and
// up from BOTTOM to TOP. An upright window's controls take up to its lower
// half, so there the yard stays above it.
const SIDE = 0.92;
const TOP = 0.9;
const BOTTOM_WIDE = -0.55;
const BOTTOM_UPRIGHT = -0.05;

// The corners of every prop's lights and of the house: once the camera has
// them all in view it has everything, since each prop lies within its box.
// Under a thousand points; finding them builds the whole layout (about
// 300 ms), so the worker that does it hands them to the page, which fits
// the camera again whenever the window changes shape (app.tsx).
let extents: number[][] | undefined;
export function yardExtents(): number[][] {
  if (extents) return extents;
  const layout = loadShowLayout(yardLayoutText());
  const boxes: number[][] = [];
  for (const m of layout.models) {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const n of m.built.nodes) {
      for (const c of n.coords) {
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], c[k]);
          hi[k] = Math.max(hi[k], c[k]);
        }
      }
    }
    boxes.push([...lo, ...hi]);
  }
  for (const b of [GROUND, GARAGE, UPPER, ROOF_UPPER, ROOF_GROUND, ROOF_GARAGE]) boxes.push([b[0], b[2], b[4], b[1], b[3], b[5]]);
  extents = [];
  for (const [x0, y0, z0, x1, y1, z1] of boxes) for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) extents.push([x, y, z]);
  return extents;
}

// The clip-space bounds of the points under this camera, or null when one is
// behind it.
function spread(aspect: number, cam: DemoCamera, pts: readonly number[][]): { side: number; lo: number; hi: number } | null {
  const mvp = mat4Multiply(
    projectionMatrix(aspect * 1000, 1000),
    viewMatrix({ name: '', is3d: true, posX: 0, posY: 0, posZ: 0, angleX: cam.angleX, angleY: 0, angleZ: 0, distance: cam.distance, zoom: 1, panX: 0, panY: cam.panY, panZ: 0, zoomCorrX: 0, zoomCorrY: 0 }),
  );
  let side = 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    const v = mat4MulVec4(mvp, [p[0], p[1], p[2], 1]);
    if (v[3] <= 1) return null;
    side = Math.max(side, Math.abs(v[0] / v[3]));
    lo = Math.min(lo, v[1] / v[3]);
    hi = Math.max(hi, v[1] / v[3]);
  }
  return { side, lo, hi };
}

// The saved camera for a window of this aspect (width / height), or null for
// none known (the player then frames "All models"): the nearest that has the
// whole yard inside the area above, the yard centred up and down in it. pts:
// yardExtents(), or the copy a worker sent. A few milliseconds.
export function cameraFor(aspect: number, pts: readonly number[][] = yardExtents()): DemoCamera | null {
  if (!(aspect > 0) || !Number.isFinite(aspect)) return null;
  const bottom = aspect >= 1 ? BOTTOM_WIDE : BOTTOM_UPRIGHT;
  // panY centring the yard between bottom and TOP at this distance.
  const centred = (distance: number): DemoCamera => {
    let a = -4000;
    let b = 4000;
    for (let k = 0; k < 40; k++) {
      const panY = (a + b) / 2;
      const s = spread(aspect, { angleX: CAMERA_ANGLE_X, panY, distance }, pts);
      if (s && s.lo + s.hi > bottom + TOP) b = panY;
      else a = panY;
    }
    return { angleX: CAMERA_ANGLE_X, panY: Math.round((a + b) / 2), distance };
  };
  const fits = (cam: DemoCamera): boolean => {
    const s = spread(aspect, cam, pts);
    return s !== null && s.side <= SIDE && s.lo >= bottom && s.hi <= TOP;
  };
  let near = -1000;
  let far = -40000;
  for (let k = 0; k < 30; k++) {
    const d = (near + far) / 2;
    if (fits(centred(d))) far = d;
    else near = d;
  }
  // Whole units, a little farther than the closest fit.
  return centred(Math.floor(far) - 10);
}

// ------------------------------------------------------------------ the house

// The house as a .obj and its .mtl: boxes for the floors, the garage and the
// roof slabs, and panels on their fronts for the glass, the doors and the
// timber. Faces wound counter-clockwise seen from outside, one normal each.
// A panel stands 3 units proud of what it covers (at 1 they fight it for
// depth), the glass 6, in its frame.
function house(): { obj: string; mtl: string } {
  const v: string[] = [];
  const vn: string[] = [];
  const f: string[] = [];
  let nv = 0;
  let mat = '';
  const face = (m: string, ...pts: number[][]): void => {
    for (const p of pts) v.push(`v ${p[0]} ${p[1]} ${p[2]}`);
    const [a, b, c] = pts;
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nx = e1[1] * e2[2] - e1[2] * e2[1];
    const ny = e1[2] * e2[0] - e1[0] * e2[2];
    const nz = e1[0] * e2[1] - e1[1] * e2[0];
    const len = Math.hypot(nx, ny, nz);
    vn.push(`vn ${[nx, ny, nz].map((x) => Number((x / len).toFixed(4))).join(' ')}`);
    if (m !== mat) f.push(`usemtl ${m}`);
    mat = m;
    f.push(`f ${pts.map((_, k) => `${nv + k + 1}//${vn.length}`).join(' ')}`);
    nv += pts.length;
  };
  interface Sides {
    front?: string;
    back?: string;
    left?: string;
    right?: string;
    top?: string;
    bottom?: string;
  }
  const box = ([x0, x1, y0, y1, z0, z1]: Box, s: Sides): void => {
    if (s.front) face(s.front, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
    if (s.back) face(s.back, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
    if (s.left) face(s.left, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
    if (s.right) face(s.right, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
    if (s.top) face(s.top, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
    if (s.bottom) face(s.bottom, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  };
  // A panel on a front (facing the street) at z.
  const front = (m: string, [x0, x1, y0, y1]: readonly number[], z: number): void => {
    face(m, [x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]);
  };
  // A panel on a left side (facing -x) at x.
  const leftSide = (m: string, z0: number, z1: number, y0: number, y1: number, x: number): void => {
    face(m, [x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]);
  };
  // Glass in a dark frame, split into panes by mullions.
  const glazing = ([x0, x1, y0, y1]: readonly number[], z: number, panes: number): void => {
    front('frame', [x0, x1, y0, y1], z + 3);
    const bar = 8;
    const w = (x1 - x0 - bar * (panes + 1)) / panes;
    for (let k = 0; k < panes; k++) {
      const a = x0 + bar + k * (w + bar);
      front('glass', [a, a + w, y0 + bar, y1 - bar], z + 6);
    }
  };

  const walls = { front: 'render', back: 'render', left: 'render', right: 'render' };
  box(GROUND, walls);
  box(GARAGE, walls);
  box(UPPER, { ...walls, bottom: 'timber' }); // the soffit under the overhang
  for (const r of [ROOF_UPPER, ROOF_GROUND, ROOF_GARAGE]) box(r, { front: 'fascia', back: 'fascia', left: 'fascia', right: 'fascia', top: 'roof', bottom: 'fascia' });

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
  // Paving: the driveway and the path to the street, just over the ground.
  const pave = (x0: number, x1: number, z0: number, z1: number): void => face('paving', [x0, 1, z1], [x1, 1, z1], [x1, 1, z0], [x0, 1, z0]);
  pave(300, 880, GARAGE[5], 1150);
  pave(-10, 130, gz, 1150);

  const obj = [`mtllib ${HOUSE_MTL}`, ...v, ...vn, ...f, ''].join('\n');
  const mtl = [
    ['render', '0.86 0.85 0.82'], // white render
    ['cladding', '0.14 0.145 0.155'], // charcoal metal
    ['timber', '0.36 0.22 0.12'], // cedar
    ['batten', '0.24 0.14 0.07'],
    ['fascia', '0.09 0.09 0.1'],
    ['roof', '0.2 0.2 0.21'],
    ['frame', '0.07 0.07 0.08'],
    ['glass', '0.03 0.045 0.06'],
    ['door', '0.2 0.2 0.21'],
    ['handle', '0.6 0.6 0.6'],
    ['paving', '0.32 0.31 0.3'],
  ]
    .flatMap(([name, kd]) => [`newmtl ${name}`, `Kd ${kd}`])
    .concat([''])
    .join('\n');
  return { obj, mtl };
}
