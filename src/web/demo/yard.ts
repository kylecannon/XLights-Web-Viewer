// The demo show's yard: about 56,000 lights and the moving props around a
// modern two-storey house, the controller that drives them, the flood lamps'
// settings and the saved cameras. It has one of everything the viewer draws:
// every model type, every kind of DMX model and every view object
// (test/demo-yard.test.ts fails when one is missing). Units and the places
// things share are in places.ts, the house and the other solid parts in
// meshes.ts, the pictures in pictures.ts.
//
//   the tree      left, 9 m, a star of three layers on it; under it two
//                 presents, a drum, two baubles and three firs, and a moving
//                 head on a tower either side
//   the bells     two on a gantry, swung by a Servo 3D, their lights with them
//   the lawn      two spinners in rings, arches, candy canes, six floods
//   the house     lights round every edge and window, icicles, wreaths, a
//                 living room and Santa's shadow behind the glass, an arch of
//                 candles upstairs, soft light up the walls
//   the roof      a sign with its words, two moving heads either side and one
//                 behind it
//   the garage    the singer, a Skull in a Santa hat (a Servo 3D that follows his
//                 head), on its roof in a wreath with footlights and two heads;
//                 its door a matrix
//   the path      seven arches from the door to the street, stakes and two trees
//   the drive     fourteen poles, a star on each
//   the garden    right: a big screen, a bare oak, a waving snowman,
//                 lollipops, firs and canes
//   the street    wet, with the show's colours in it, snow ploughed to its edges
//
// Every name starts with "Demo" and then its place. The order matters: the
// viewer keeps a layout's models by name, and the Cinematic look gathers
// neighbours in that order into the few lamps that light the house
// (render/bulbs.ts buildClusters), so models that stand together share a name.

import { loadShowLayout } from '../../core/show.ts';
import {
  archesShape,
  candyCanesShape,
  channelBlockShape,
  circleShape,
  cubeShape,
  customPointsShape,
  ddpNetworksXml,
  dmxFloodShape,
  dmxGeneralShape,
  dmxMovingHeadAdvShape,
  dmxMovingHeadShape,
  dmxSkullShape,
  iciclesShape,
  imageShape,
  labelShape,
  makeRng,
  matrixShape,
  modelXml,
  multiPointShape,
  num,
  polyLineShape,
  rgbeffectsXml,
  singleLineShape,
  sphereShape,
  spinnerShape,
  starShape,
  treeShape,
  uuid,
  windowFrameShape,
  wreathShape,
  xsqText,
} from '../../core/show-writer.ts';
import type { Shape } from '../../core/show-writer.ts';
import { camerasFor } from './cameras.ts';
import { BELL_FILE, BOBBLE_FILE, GANTRY_FILE, HAT_FILE, HOUSE_FILE, meshFiles, PROPS_FILE } from './meshes.ts';
import {
  BELL_OUTSIDE,
  bellRadius,
  BELLS,
  candleAt,
  CANDLES,
  corners,
  DOOR,
  DRUM,
  GARAGE,
  GARAGE_DOOR,
  GIFTS,
  GROUND,
  HAT_BAND,
  HAT_BOBBLE,
  HAT_RINGS,
  HOUSE_BOXES,
  LIVING,
  OAK,
  onHat,
  ROOF_GARAGE,
  ROOF_GROUND,
  ROOF_UPPER,
  SCREEN,
  SINGER,
  SINGER_WREATH,
  SLIT,
  SNOW,
  SNOWMAN,
  SNOWMAN_ARM_DEGREES,
  SNOWMAN_SHOULDER,
  STREET,
  TOWER_TOP,
  TOWERS,
  UPPER,
  UPPER_LEFT,
  UPPER_RIGHT,
} from './places.ts';
import type { Opening } from './places.ts';
import { CHANNEL_COUNT, DEMO_TITLE } from './plan.ts';
import { beatMarks, FRAMES, sectionMarks, SONG_FILE, STEP_MS } from './song.ts';

export const CONTROLLER_IP = '192.0.2.10'; // TEST-NET-1: never a real controller
const CONTROLLER = 'Demo Controller';

// ------------------------------------------------------------------ props

export interface YardProp {
  name: string;
  shape: Shape;
  pixelSize: number;
  transparency?: number;
  blackTransparency?: number;
  startChannel?: string; // in place of the next free channel, which it must name
}

// The shape with these attributes in place of its own, and more besides.
function having(shape: Shape, attrs: Readonly<Record<string, string | number>>, more: Partial<Pick<Shape, 'children' | 'pixelStyle'>> = {}): Shape {
  const all = new Map(shape.attrs);
  for (const [k, v] of Object.entries(attrs)) all.set(k, typeof v === 'number' ? num(v) : v);
  return { ...shape, attrs: [...all], ...more };
}
const styled = (shape: Shape, pixelStyle: number): Shape => ({ ...shape, pixelStyle });
// Moved by a moving part of a DMX model, as if fixed to it.
const fixedTo = (parent: string, part: string, shape: Shape): Shape => having(shape, { MotionParent: parent, MotionParentPart: part });
const submodel = (name: string, nodes: string): string => `<subModel name="${name}" layout="horizontal" type="ranges" bufferstyle="Default" line0="${nodes}"/>`;

// The pixel styles (Antialias) used here; xLights' default is 1, smooth.
const SQUARE = 0;
const DISC = 2;
const BLENDED_DISC = 3;

// Nodes for a run of lights spaced about `spacing` apart.
const along = (length: number, spacing: number): number => Math.round(length / spacing);

function lengthOf(p: readonly number[][]): number {
  let s = 0;
  for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1], p[i][2] - p[i - 1][2]);
  return s;
}
const polyLine = (points: number[][], spacing: number): Shape => polyLineShape(along(lengthOf(points), spacing), points);
const line = (from: number[], to: number[], spacing: number): Shape => singleLineShape(along(lengthOf([from, to]), spacing), from, to);

// A window outline: lights about 4 apart round an opening, a little proud of
// the glass.
function round([x0, x1, y0, y1]: Opening, z: number): Shape {
  const w = x1 - x0 + 16;
  const h = y1 - y0 + 16;
  return windowFrameShape(along(w, 4), along(h, 4), [(x0 + x1) / 2, (y0 + y1) / 2, z], w, h);
}

// ------------------------------------------------------------------ the flood lamps

// Lines of lights that are flood lamps (xlights-web-viewer.json), each lamp
// aimed at a point. The two of them have eight lamps, all the Cinematic look
// lights a house with (render/floods.ts MAX_FLOODS). It weighs a lamp's watts
// against the bulbs' spill, which it scales by the square of the yard's light
// spacing: the lights here are about 4 units apart, so the wash on the front
// takes 800 W a lamp to show beside 56,000 bulbs. The singer's spots stand 200
// from him and need less.
interface Lamps {
  name: string;
  beamDegrees: number;
  watts: number;
  aim: readonly (readonly number[])[];
}
export const LAMPS: readonly Lamps[] = [
  {
    name: 'Demo Lawn Floods',
    beamDegrees: 70,
    watts: 800,
    aim: [
      [-770, 150, GROUND[5]],
      [-760, 470, UPPER[5]],
      [-435, 460, UPPER[5]],
      [-60, 470, UPPER[5]],
      [-235, 150, GROUND[5]],
      [590, 280, GARAGE[5]],
    ],
  },
  {
    name: 'Demo Singer Spots',
    beamDegrees: 60,
    watts: 70,
    aim: [
      [560, 505, -110],
      [620, 505, -110],
    ],
  },
];

// ------------------------------------------------------------------ the moving props

// The bells: a Servo 3D whose still mesh is the gantry and whose two servos
// each swing a bell about the point it hangs from. A servo turns its mesh from
// 0 to the whole swing, so the mesh starts half the swing the other way.
const BELLS_NAME = 'Demo Bells';
const HALF_SWING = BELLS.swing / 2;

// A Servo 3D at a place: one still mesh, and meshes that each swing by their
// own servo, `swing` degrees about the point they hang from.
function swinging(at: readonly number[], still: string, swing: number, moving: readonly { file: string; from: readonly number[] }[]): Shape {
  const n = moving.length;
  return {
    displayAs: 'DmxServo3d',
    stringType: 'Single Color White',
    attrs: [
      ['DmxChannelCount', String(2 * n)],
      ['NumServos', String(n)],
      ['NumStatic', '1'],
      ['NumMotion', String(n)],
      ['Bits16', '1'],
      ...(['X', 'Y', 'Z'] as const).map((axis, k): [string, string] => [`WorldPos${axis}`, num(at[k])]),
      ['ScaleX', '1'],
      ['ScaleY', '1'],
      ['ScaleZ', '1'],
    ],
    nodes: 2 * n,
    channels: 2 * n,
    children: [
      ...moving.map((_, k) => `<Servo${k + 1} Channel="${2 * k + 1}" MinLimit="1" MaxLimit="65535" RangeOfMotion="${swing}" ServoStyle="Rotate Z"/>`),
      `<StaticMesh1 ObjFile="${still}" Brightness="70"/>`,
      ...moving.map(({ file, from }, k) => `<MotionMesh${k + 1} ObjFile="${file}" Brightness="80" OffsetX="${num(from[0])}" OffsetY="${num(from[1])}" OffsetZ="${num(from[2])}" RotateZ="${swing / 2}"/>`),
    ],
  };
}

const bellsShape = (): Shape => swinging([BELLS.x, 0, BELLS.z], GANTRY_FILE, BELLS.swing, [-1, 1].map((side) => ({ file: BELL_FILE, from: [side * BELLS.dx, BELLS.hang, 0] })));

// Turned about z by `degrees`, then moved: where a light on a swinging mesh is
// with its servo at 0.
const swung = (degrees: number, about: readonly number[]) => {
  const a = (degrees * Math.PI) / 180;
  return (x: number, y: number, z: number): number[] => [about[0] + x * Math.cos(a) - y * Math.sin(a), about[1] + x * Math.sin(a) + y * Math.cos(a), about[2] + z];
};

// The lights on bell k: a ring at its lip, a band round its waist and eight
// ribs down it, all where the bell is with its servo at 0.
function bellLights(k: number, side: number): YardProp[] {
  const at = swung(HALF_SWING, [BELLS.x + side * BELLS.dx, BELLS.hang, BELLS.z]);
  const ring = (depth: number, nodes: number): Shape => styled(having(circleShape([nodes], 0, at(0, -depth, 0), 2 * (bellRadius(depth) + 2)), { RotateX: 90, RotateZ: HALF_SWING }), DISC);
  const ribs = Array.from({ length: 72 }, (_, n) => {
    const depth = 20 + (n % 9) * 11.5;
    const r = bellRadius(depth) + 2;
    const turn = (Math.floor(n / 9) / 8) * 2 * Math.PI + (n % 9) * 0.1;
    return at(r * Math.sin(turn), -depth, r * Math.cos(turn));
  });
  const lip = BELL_OUTSIDE[BELL_OUTSIDE.length - 1][1];
  const on = (what: string, shape: Shape, pixelSize: number): YardProp => ({ name: `${BELLS_NAME} ${what} ${k}`, shape: fixedTo(BELLS_NAME, `Mesh ${k}`, shape), pixelSize });
  return [on('Rim', ring(lip - 2, 40), 5), on('Band', ring(78, 28), 5), on('Ribs', multiPointShape(ribs), 3)];
}

// The snowman: a Servo whose picture's arm waves by up to 85 degrees. The arm's
// picture is as wide as it is high in the model too: turned at two different
// scales, its lights would shear.
const SNOWMAN_NAME = 'Demo Garden Snowman';
function snowmanShape(): Shape {
  const s = SNOWMAN;
  return {
    displayAs: 'DmxServo',
    stringType: 'Single Color White',
    attrs: [
      ['DmxChannelCount', '2'],
      ['NumServos', '1'],
      ['Bits16', '1'],
      ['Brightness', '55'],
      ['WorldPosX', num(s.x)],
      ['WorldPosY', num(s.y)],
      ['WorldPosZ', num(s.z)],
      ['ScaleX', num(s.size)],
      ['ScaleY', num(s.size)],
      ['ScaleZ', '100'],
    ],
    nodes: 2,
    channels: 2,
    children: [
      '<Servo1 Channel="1" MinLimit="1" MaxLimit="65535" RangeOfMotion="-85" ServoStyle="Rotate Z"/>',
      '<StaticImage1 Image="demo-snowman.png"/>',
      `<MotionImage1 Image="demo-arm.png" OffsetX="${num(SNOWMAN_SHOULDER.x * 100)}" OffsetY="${num(SNOWMAN_SHOULDER.y * 100)}" OffsetZ="0" RotateZ="${SNOWMAN_ARM_DEGREES}" ScaleX="0.6" ScaleY="0.6"/>`,
    ],
  };
}

function snowmanLights(): Shape {
  const s = SNOWMAN;
  // The picture's three balls (pictures.ts snowman), in its 256 pixels.
  const balls = [[128, 200, 54, 44], [128, 128, 41, 34], [128, 72, 30, 26]];
  return multiPointShape(
    balls.flatMap(([cx, cy, r, n]) =>
      Array.from({ length: n }, (_, k) => {
        const a = (k / n) * 2 * Math.PI;
        return [s.x + ((cx - 128 + (r + 1.5) * Math.cos(a)) / 256) * s.size, s.y + ((128 - cy + (r + 1.5) * Math.sin(a)) / 256) * s.size, s.z + 4];
      }),
    ),
  );
}

function snowmanArmLights(): Shape {
  const s = SNOWMAN;
  const a = (SNOWMAN_ARM_DEGREES * Math.PI) / 180;
  const at = (d: number): number[] => [s.x + SNOWMAN_SHOULDER.x * s.size + d * Math.cos(a), s.y + SNOWMAN_SHOULDER.y * s.size + d * Math.sin(a) + 6, s.z + 30];
  return fixedTo(SNOWMAN_NAME, 'Servo 1', singleLineShape(14, at(6), at(62)));
}

// The singer's hat: a second Servo 3D, its cone and band worn on his head and
// so turning with it, its bobble swinging from the tip. The lights lie on it,
// all but round the back: the cone's and the band's follow his head, the
// bobble's follow the bobble, which follows the hat.
const SINGER_NAME = 'Demo Singer';
const HAT_NAME = 'Demo Singer Hat';
const onSinger = (p: readonly number[]): number[] => [SINGER.x + p[0], SINGER.y + p[1], SINGER.z + p[2]];

const hatShape = (): Shape => fixedTo(SINGER_NAME, 'Head', swinging([SINGER.x, SINGER.y, SINGER.z], HAT_FILE, HAT_BOBBLE.swing, [{ file: BOBBLE_FILE, from: HAT_BOBBLE.from }]));

function hatLights(): [string, Shape][] {
  const AROUND = 0.34; // of a turn, either side of the front
  // Points on an oval, `apart` along its front, every other row half a step on.
  const row = (wide: number, deep: number, apart: number, odd: boolean): number[] => {
    const n = Math.max(3, Math.round((2 * AROUND * 2 * Math.PI * Math.sqrt((wide * wide + deep * deep) / 2)) / apart));
    return Array.from({ length: n }, (_, k) => -AROUND + (2 * AROUND * (k + (odd ? 0.5 : 0))) / n);
  };
  const cone: number[][] = [];
  let since = Infinity; // up the cone from the last row
  let rows = 0;
  for (let i = 3; i < HAT_RINGS.length - 1; i++) {
    since += Math.hypot(...HAT_RINGS[i].at.map((v, k) => v - HAT_RINGS[i - 1].at[k]));
    if (since < 9) continue;
    since = 0;
    for (const turn of row(HAT_RINGS[i].wide, HAT_RINGS[i].deep, 11, rows++ % 2 === 1)) cone.push(onSinger(onHat(i, turn, 3)));
  }
  const b = HAT_BAND;
  const band = [-0.7, 0, 0.7].flatMap((up, k) => {
    const out = b.thick * Math.cos(up) + 3;
    return row(b.wide + out, b.deep + out, 9, k % 2 === 1).map((turn) => {
      const a = turn * 2 * Math.PI;
      return onSinger([Math.sin(a) * (b.wide + out), b.y + (b.thick + 2) * Math.sin(up), b.z + Math.cos(a) * (b.deep + out)]);
    });
  });
  const at = swung(HAT_BOBBLE.swing / 2, onSinger(HAT_BOBBLE.from));
  const N = 60;
  const bobble = Array.from({ length: N }, (_, k) => {
    const y = 1 - (2 * k + 1) / N;
    const a = k * 2.39996; // the golden angle: even all round
    const r = HAT_BOBBLE.radius + 1.5;
    return at(r * Math.sqrt(1 - y * y) * Math.sin(a), r * y - HAT_BOBBLE.down, r * Math.sqrt(1 - y * y) * Math.cos(a));
  });
  return [
    ['Cone', fixedTo(SINGER_NAME, 'Head', multiPointShape(cone))],
    ['Band', fixedTo(SINGER_NAME, 'Head', multiPointShape(band))],
    ['Bobble', fixedTo(HAT_NAME, 'Mesh 1', multiPointShape(bobble))],
  ];
}

// The arch of candles in the high window: a Custom model over a picture of it,
// which only the xLights look draws. The flames first, two lights each.
function candlesShape(): Shape {
  const GRID = 57;
  const c = CANDLES;
  const step = 1 / (GRID - 1);
  const flames: number[][] = [];
  const sticks: number[][] = [];
  for (let k = 0; k < c.count; k++) {
    const [u, v] = candleAt(k);
    flames.push([u, v + c.tall + 1.5 * step], [u, v + c.tall + 2.5 * step]);
    for (let y = 1; y * step < c.tall; y += 2) sticks.push([u, v + y * step]);
  }
  const arch = Array.from({ length: 34 }, (_, k): number[] => {
    const a = (Math.PI * (k + 0.5)) / 34;
    return [0.5 - c.wide * Math.cos(a), c.board + c.high * Math.sin(a)];
  });
  const board = Array.from({ length: 27 }, (_, k): number[] => [0.5 + ((k - 13) / 13) * (c.wide + 0.04), c.board - 0.03]);
  return having(customPointsShape(GRID, [...flames, ...sticks, ...arch, ...board], [c.x, c.y, c.z], c.size), { CustomBkgImage: 'demo-candles.png' });
}

// The oak's lights: wound round the trunk and the thick branches, strung along
// the thin ones.
function oakPoints(): number[][] {
  const pts: number[][] = [];
  for (const { from, to, radius } of OAK) {
    const n = Math.max(1, along(lengthOf([[...from], [...to]]), radius > 6 ? 7 : 15));
    for (let k = 0; k < n; k++) {
      const a = pts.length * 2.4;
      const [x, y, z] = from.map((v, i) => v + ((to[i] - v) * k) / n);
      pts.push([x + Math.cos(a) * radius, y, z + Math.sin(a) * radius]);
    }
  }
  return pts;
}

// ------------------------------------------------------------------ the yard

function makeProps(): YardProp[] {
  const out: YardProp[] = [];
  const add = (name: string, shape: Shape, pixelSize = 2, more: Partial<YardProp> = {}): void => {
    out.push({ name: `Demo ${name}`, shape, pixelSize, ...more });
  };
  // A moving head on its base, `long` times its base long in its beam: about
  // where the street's view ends, so that the beam, which fades along its
  // length, is gone there and not cut off. See-through, or a white beam hides
  // the sky and the roof behind it.
  const head = (at: number[], long: number): [Shape, number, Partial<YardProp>] => [dmxMovingHeadAdvShape(at, 2, long, 4.5), 2, { blackTransparency: 62 }];
  // A soft-edged disc of light: flat against a wall, in the air behind a prop
  // or, lying, on the ground. transparency: how much of what is behind it shows.
  const glow = (name: string, at: number[], size: readonly [number, number], transparency: number, lying = false): void =>
    add(name, dmxFloodShape('DmxFloodlight', 3, at, [size[0], size[1], 1], 0.02, lying ? -90 : 0), 2, { transparency, blackTransparency: 100 });

  // The tree, 64 strings of 200, and what lies round it.
  add('Tree', treeShape(64, 200, 900, [-1300, 0, 300]));
  const star = starShape([60, 40, 24], 5, [-1300, 966, 300], 2.7);
  add('Tree Star', { ...star, children: [submodel('Outer', '1-60'), submodel('Middle', '61-100'), submodel('Inner', '101-124')] }, 3);
  // On their towers (meshes.ts).
  TOWERS.forEach(([x, z], k) => add(`Tree Head ${k + 1}`, ...head([x, TOWER_TOP + 15, z], 19)));
  GIFTS.forEach((g, k) => add(`Tree Gift ${k + 1}`, cubeShape(g.w, g.h, g.d, [g.x, Math.trunc(g.h / 2) * g.spacing + 4, g.z], g.spacing), 3));
  add('Tree Drum', having(cubeShape(24, 7, 1, [DRUM.x, 37, DRUM.z], 11), { CubeShape: 1 }), 3);
  add('Tree Bauble 1', styled(sphereShape(20, 14, [-1450, 64, 620], 122), DISC), 8);
  add('Tree Bauble 2', styled(sphereShape(16, 11, [-1350, 47, 670], 88), DISC), 8);
  for (const [k, x, z, height, strings, nodes] of [[1, -1590, 690, 235, 24, 46], [2, -1500, 800, 175, 20, 36], [3, -1610, 860, 130, 16, 30]]) add(`Tree Fir ${k}`, treeShape(strings, nodes, height, [x, 0, z]));

  add('Bells', bellsShape());
  out.push(...bellLights(1, -1), ...bellLights(2, 1));
  const top = BELLS.beam + 14;
  const gz = BELLS.z + 10;
  add('Bells Gantry', polyLine([[BELLS.x - BELLS.foot, 0, gz], [BELLS.x - BELLS.head, top, gz], [BELLS.x + BELLS.head, top, gz], [BELLS.x + BELLS.foot, 0, gz]], 5));

  // Each ring is wired after its spinner's arms, by the submodel's name, so it
  // goes straight after it here.
  [-530, -356].forEach((x, k) => {
    const name = `Lawn Spinner ${k + 1}`;
    add(name, { ...spinnerShape(8, 3, 16, [x, 130, 640], 146), children: [submodel('Arms', '1-384')] });
    add(`Lawn Ring ${k + 1}`, wreathShape(96, [x, 130, 640], 168), 2, { startChannel: `>Demo ${name}/Arms:1` });
  });
  add('Lawn Arches', archesShape(6, 120, [-1460, 0, 860], [-170, 0, 860], 1));
  add('Lawn Canes', candyCanesShape(13, 24, [-1590, 0, 1090], [-80, 0, 1090], 0.55), 3);
  add('Lawn Fence', line([-1640, 8, 1150], [-60, 8, 1150], 4));
  add('Lawn Floods', singleLineShape(LAMPS[0].aim.length, [-860, 6, 400], [-200, 6, 400]), 4);

  // Permanent-style lights round the upper roof's whole edge (seen from
  // above, a run up one side and not the back reads as a stray stroke), along
  // the lower roofs' fronts, under the upper floor and up the corners.
  const [ux0, ux1, , uy1, uz0, uz1] = ROOF_UPPER;
  add('House Roofline', polyLine([[ux0 - 2, uy1 + 2, uz0 - 2], [ux0 - 2, uy1 + 2, uz1 + 2], [ux1 + 2, uy1 + 2, uz1 + 2], [ux1 + 2, uy1 + 2, uz0 - 2], [ux0 - 2, uy1 + 2, uz0 - 2]], 2));
  const ry = ROOF_GROUND[3] + 2;
  add('Garage Roofline', polyLine([[UPPER[1] + 2, ry, ROOF_GROUND[5] + 2], [ROOF_GROUND[1] + 2, ry, ROOF_GROUND[5] + 2], [ROOF_GROUND[1] + 2, ry, ROOF_GARAGE[5] + 2], [ROOF_GARAGE[1] + 2, ry, ROOF_GARAGE[5] + 2]], 2));
  add('House Soffit', line([UPPER[0], UPPER[2] - 4, UPPER[5] + 2], [UPPER[1], UPPER[2] - 4, UPPER[5] + 2], 2));
  add('House Corner 1', line([UPPER[0] - 2, UPPER[2], UPPER[5] + 2], [UPPER[0] - 2, UPPER[3], UPPER[5] + 2], 2));
  add('House Corner 2', line([UPPER[1] + 2, UPPER[2], UPPER[5] + 2], [UPPER[1] + 2, UPPER[3], UPPER[5] + 2], 2));
  add('House Corner 3', line([GROUND[0] - 2, 0, GROUND[5] + 2], [GROUND[0] - 2, GROUND[3] - 4, GROUND[5] + 2], 2));
  add('Garage Corner', line([GARAGE[1] + 2, 0, GARAGE[5] + 2], [GARAGE[1] + 2, GARAGE[3], GARAGE[5] + 2], 2));
  add('House Icicles', iciclesShape(240, '3,5,4,6', [UPPER[0], 290, UPPER[5] + 3], [UPPER[1], 290, UPPER[5] + 3], -0.42), 3);
  add('Garage Icicles', iciclesShape(153, '3,5,4,6', [GARAGE[0] + 4, 296, ROOF_GARAGE[5] + 2], [GARAGE[1] + 18, 296, ROOF_GARAGE[5] + 2], -0.42), 3);
  add('House Window Living', round(LIVING, GROUND[5] + 10));
  add('House Window Hall', round(SLIT, GROUND[5] + 10));
  add('House Door', round(DOOR, GROUND[5] + 10));
  add('House Window Upper Left', round(UPPER_LEFT, UPPER[5] + 10));
  add('House Window Upper Right', round(UPPER_RIGHT, UPPER[5] + 10));
  add('House Living Room', imageShape('demo-room.png', [-540, 150, 9], 424, 264, 'Single Color White', { offBrightness: 25 }));
  add('House Santa', imageShape('demo-santa.png', [-750, 452.5, 152], 284, 229, 'Single Color White', { offBrightness: 0 }));
  add('House Wreath Outer', styled(wreathShape(66, [-435, 450, 158], 156), DISC), 5);
  add('House Wreath Inner', styled(wreathShape(54, [-435, 450, 158], 126), DISC), 5);
  add('House Wreath Door', styled(wreathShape(36, [60, 170, 21], 66), DISC), 4);
  // A pool of light up the foot of each pale wall, its lower half in the ground.
  [[-790, 4, 76, 460], [-235, 7, 250, 480], [290, -33, 90, 460], [888, -33, 72, 460]].forEach(([x, z, wide, high], k) => glow(`House Uplight ${k + 1}`, [x, 0, z], [wide, high], 75));
  glow('House Wreath Glow', [-435, 450, 146], [262, 290], 75);
  // The living room's light on the snow under its window.
  add('House Fire Light', dmxFloodShape('DmxFloodArea', 3, [(LIVING[0] + LIVING[1]) / 2, 4, 120], [470, 230, 1], 0.02, -90), 2, { transparency: 55, blackTransparency: 100 });
  add('House Candles', candlesShape(), 3);

  add('Roof Sign Board', imageShape('demo-sign.png', [-410, 706, 118], 560, 150, 'Single Color White', { offBrightness: 30 }));
  add('Roof Sign Text', labelShape('Happy Holidays', 40, '#FFE9B0', [-410, 694, 124], 51, 51));
  [-905, -775, -45, 85].forEach((x, k) => add(`Roof Head ${k + 1}`, ...head([x, ROOF_UPPER[3] + 15, 90], 16)));
  // Behind the sign, so only its beam shows: one of the box heads xLights draws
  // without a mesh.
  add('Roof Sign Head', having(dmxMovingHeadShape('Moving Head 3D', [-410, ROOF_UPPER[3] + 50, 60], [90, 90, 90], 22), { DmxBeamWidth: 6 }), 2, { blackTransparency: 62 });

  const w = SINGER_WREATH;
  const stage = ROOF_GARAGE[3];
  add('Singer', dmxSkullShape([SINGER.x, SINGER.y, SINGER.z], SINGER.size));
  add('Singer Hat', hatShape());
  for (const [what, shape] of hatLights()) add(`Singer Hat ${what}`, styled(shape, DISC), 4);
  glow('Singer Halo', [w.x, w.y, -260], [560, 560], 0);
  add('Singer Wreath Outer', styled(wreathShape(130, [w.x, w.y, w.z], w.outer), DISC), 5);
  add('Singer Wreath Inner', styled(wreathShape(116, [w.x, w.y, w.z], w.inner), DISC), 5);
  add('Singer Spots', singleLineShape(LAMPS[1].aim.length, [470, stage + 8, -34], [710, stage + 8, -34]), 4);
  const half = ['#ff2020', '#ffb000', '#20ff40', '#2060ff'];
  add('Singer Footlights', styled(channelBlockShape([...half, ...half.toReversed()], [350, stage + 12, -36], [830, stage + 12, -36]), DISC), 16);
  [318, 866].forEach((x, k) => add(`Singer Head ${k + 1}`, ...head([x, stage + 15, -120], 18)));

  const [gx0, gx1, gy0, gy1] = GARAGE_DOOR;
  add('Garage Matrix', styled(matrixShape(108, 48, false, 5, [(gx0 + gx1) / 2, (gy0 + gy1) / 2, GARAGE[5] + 8]), SQUARE));
  add('Garage Meter', dmxGeneralShape(12, [890, 204, GARAGE[5] + 6], [46, 52, 1]));

  [-90, 210].forEach((x, k) => add(`Path Tree ${k + 1}`, { ...treeShape(14, 40, 180, [x, 0, 60]), displayAs: 'Tree 180' }));
  for (let k = 0; k < 7; k++) add(`Path Arch ${k + 1}`, archesShape(1, 150, [-40, 0, 260 + k * 130], [160, 0, 260 + k * 130], 2.3));
  for (const [side, x] of [['L', -35], ['R', 155]] as const) {
    for (let k = 0; k < 12; k++) add(`Path Stake ${side}${String(k + 1).padStart(2, '0')}`, singleLineShape(20, [x, 0, 200 + k * 80], [x, 40, 200 + k * 80]));
  }

  for (const [side, x] of [['L', 290], ['R', 890]] as const) {
    for (let k = 0; k < 7; k++) {
      const z = 120 + k * 150;
      add(`Drive Pole ${side}${k + 1}`, singleLineShape(100, [x, 0, z], [x, 160, z]));
      add(`Drive Star ${side}${k + 1}`, starShape([30, 20], 5, [x, 188, z], 1.85), 3);
    }
  }

  // The screen, 176 x 96 at 3.2, on its scaffold; the garden before it.
  add('Screen', matrixShape(176, 96, true, 3.2, [SCREEN.x, SCREEN.y, SCREEN.z]));
  add('Oak', styled(multiPointShape(oakPoints()), BLENDED_DISC), 5);
  add('Garden Snowman', snowmanShape());
  add('Garden Snowman Lights', snowmanLights(), 3);
  add('Garden Snowman Arm', snowmanArmLights(), 4);
  [[1322, 150, 620, 108], [1420, 205, 590, 128], [1518, 140, 640, 100]].forEach(([x, y, z, d], k) => {
    add(`Garden Lollipop ${k + 1}`, styled(circleShape([1, 9, 17, 25, 33], 0, [x, y, z], d), DISC), 4);
    add(`Garden Stick ${k + 1}`, singleLineShape(along(y - d / 2, 6), [x, 0, z], [x, y - d / 2 - 4, z]));
  });
  for (const [k, x, z, height, strings, nodes] of [[1, 1640, 690, 235, 24, 46], [2, 1580, 830, 160, 18, 34], [3, 1705, 850, 130, 16, 30]]) add(`Garden Fir ${k}`, treeShape(strings, nodes, height, [x, 0, z]));
  add('Garden Canes', candyCanesShape(5, 24, [1010, 0, 1090], [1590, 0, 1090], 0.55), 3);
  add('Garden Fence', line([985, 8, 1150], [1660, 8, 1150], 4));

  // The show in the wet street and on the snow along it. Side by side: where two
  // lay over each other the xLights look would hide one behind the other's rim.
  const road = (STREET[2] + STREET[3]) / 2;
  [-1840, -920, 0, 920, 1840].forEach((x, k) => glow(`Street Glow ${k + 1}`, [x, 7, road], [918, 1000], 55, true));
  return out;
}

export const PROPS: readonly YardProp[] = makeProps();

// The lights of red, green and blue. The rest are pictures, footlights and the
// DMX models, a channel a node.
export const LIGHT_COUNT = PROPS.reduce((s, p) => s + (p.shape.channels === 3 * p.shape.nodes ? p.shape.nodes : 0), 0);

// ------------------------------------------------------------------ view objects

function viewObject(kind: string, name: string, at: readonly number[], attrs: Readonly<Record<string, string | number>>): string {
  const all = { WorldPosX: at[0], WorldPosY: at[1], WorldPosZ: at[2], ...attrs, Active: 1 };
  return `<view_object DisplayAs="${kind}" name="${name}" LayoutGroup="Default" ${Object.entries(all).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`;
}

function viewObjects(): string[] {
  const [x0, x1, z0, z1] = SNOW;
  const mesh = (name: string, file: string): string => viewObject('Mesh', name, [0, 0, 0], { ObjFile: file, Brightness: 60, MeshOnly: 0, ScaleX: 1, ScaleY: 1, ScaleZ: 1, RotateX: 0, RotateY: 0, RotateZ: 0 });
  return [
    mesh('Demo House', HOUSE_FILE),
    mesh('Demo Props', PROPS_FILE),
    // Flat, as xLights draws a terrain when it opens a show: its picture has
    // the drifts. Dim enough for the xLights look, which draws it unlit.
    viewObject('Terrain', 'Demo Snow', [(x0 + x1) / 2, 0, (z0 + z1) / 2], { Image: 'demo-snow.png', Brightness: 30, HideGrid: 1, TerrianLineSpacing: 150, TerrianWidth: x1 - x0, TerrianDepth: z1 - z0 }),
    // Against the pale wall right of the living room.
    viewObject('Image', 'Demo Deer', [-232, 80, 96], { Image: 'demo-deer.png', Brightness: 85, ScaleX: 0.8, ScaleY: 0.8, ScaleZ: 1 }),
    viewObject('Controller', `Controller: ${CONTROLLER}`, [890, 249, GARAGE[5] + 8], { Controller: CONTROLLER, Visibility: 'Always', ShowLabel: 1, LabelSize: 130, ScaleX: 0.5, ScaleY: 0.5, ScaleZ: 0.5 }),
    // The scaffold the screen stands on.
    viewObject('Gridlines', 'Demo Screen Frame', [SCREEN.x, 88, 244], { GridLineSpacing: 44, GridWidth: 528, GridHeight: 176, GridColor: '#7A828E', ScaleX: 1, ScaleY: 1, ScaleZ: 1, RotateX: 0, RotateY: 0, RotateZ: 0 }),
    // Up the middle of the tree.
    viewObject('Ruler', 'Demo Tree Height', [-1300, 0, 300], { Units: 1, Length: 9, X2: 0, Y2: 900, Z2: 0 }),
  ];
}

// ------------------------------------------------------------------ the files

export interface YardFiles {
  rgbeffects: string;
  networks: string;
  xsq: string; // the timing tracks: the song's sections and beats
  settings: string; // xlights-web-viewer.json
  meshes: [string, string][]; // the .obj and .mtl texts, by file name
}

interface Models {
  lines: string[];
  ids: Map<string, string>; // xlId by name
}

function models(): Models {
  const rng = makeRng(2025);
  let next = 1;
  const lines: string[] = [];
  const ids = new Map<string, string>();
  for (const p of PROPS) {
    const xlId = uuid(rng);
    ids.set(p.name, xlId);
    lines.push(...modelXml({ shape: p.shape, name: p.name, xlId, pixelSize: p.pixelSize, transparency: p.transparency, blackTransparency: p.blackTransparency, startChannel: p.startChannel ?? String(next) }));
    next += p.shape.channels;
  }
  return { lines, ids };
}

// The layout alone, without cameras: what the lights are rendered on.
export function yardLayoutText(): string {
  return rgbeffectsXml({ models: models().lines, viewObjects: viewObjects() });
}

// aspect: the window's width / height, which the cameras are fitted to; 0 for
// no cameras.
export function yardFiles(aspect: number): YardFiles {
  const { lines, ids } = models();
  const cameras = [...(camerasFor(aspect, yardExtents()) ?? [])].map(
    ([name, c]) => `<Camera name="${name}" posX="0" posY="0" posZ="0" angleX="${c.angleX}" angleY="${c.angleY}" angleZ="0" distance="${c.distance}" zoom="1" panx="${c.panX}" pany="${c.panY}" panz="${c.panZ}" is_3d="1"/>`,
  );
  const lamps = LAMPS.map((l) => [ids.get(l.name), { name: l.name, lamp: 'flood', beamDegrees: l.beamDegrees, watts: l.watts, aim: l.aim }]);
  return {
    rgbeffects: rgbeffectsXml({ models: lines, viewObjects: viewObjects(), camera: cameras.length > 0 ? cameras.join('\n    ') : undefined }),
    networks: ddpNetworksXml('demo', CONTROLLER, CONTROLLER_IP, CHANNEL_COUNT),
    xsq: xsqText({
      title: DEMO_TITLE,
      author: 'xlights-web-viewer',
      comment: 'The demo show: made up, to "Jingle Bells" by Kevin MacLeod (incompetech.com), CC BY 4.0.',
      sequenceType: 'Media',
      mediaFile: SONG_FILE,
      stepMs: STEP_MS,
      frames: FRAMES,
      tracks: [
        { name: 'Sections', active: true, marks: sectionMarks() },
        { name: 'Beats', active: false, marks: beatMarks() },
      ],
      models: PROPS.map((p) => p.name),
    }),
    settings: `${JSON.stringify({ version: 1, props: Object.fromEntries(lamps) }, null, 2)}\n`,
    meshes: meshFiles(),
  };
}

// The corners of every prop and of the house: once a camera has them all in
// view it has everything, since each prop lies within its box. The light on the
// street is left out: it is the foreground, and may run off the picture. About
// a thousand points; finding them builds the whole layout (about 300 ms), so
// the worker that does it hands them to the page, which fits the cameras again
// whenever the window changes shape (app.tsx).
let extents: number[][] | undefined;
export function yardExtents(): number[][] {
  if (extents) return extents;
  const inYard = loadShowLayout(yardLayoutText()).models.filter((m) => !m.name.startsWith('Demo Street'));
  const boxes = inYard.map((m) => {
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
    return [lo[0], hi[0], lo[1], hi[1], lo[2], hi[2]] as const;
  });
  extents = [...boxes, ...HOUSE_BOXES].flatMap(corners);
  return extents;
}
