// The demo show's yard: a house (a box with a gable roof, as an .obj) and the
// props around it, the controller that drives them, the flood lamps' settings
// and a saved camera fitted to the window. Every name starts with "Demo".
//
// xLights units: x to the right, y up, z towards the street. The house front
// is at z = 0, its walls 0..260 high and x -380..380, the roof's peak at 420.

import { archesShape, makeRng, matrixShape, modelXml, polyLineShape, singleLineShape, treeShape, uuid, windowFrameShape } from '../../core/show-writer.ts';
import type { Shape } from '../../core/show-writer.ts';

export const HOUSE_FILE = 'demo-house.obj';
export const HOUSE_MTL = 'demo-house.mtl';
export const FLOODS = 'Demo Floods';
export const CONTROLLER_IP = '192.0.2.10'; // TEST-NET-1: never a real controller

const HW = 380; // half the house's width
const WALL = 260;
const PEAK = 420;
const DEPTH = 300;

export interface YardProp {
  name: string;
  shape: Shape;
  pixelSize: number;
}

function prop(name: string, shape: Shape, pixelSize = 2): YardProp {
  return { name, shape, pixelSize };
}

export const PROPS: readonly YardProp[] = [
  prop('Demo Megatree', treeShape(16, 50, 480, [-640, 0, 140])),
  prop('Demo Roofline', polyLineShape(120, [[-HW - 18, WALL - 8, 12], [0, PEAK + 6, 12], [HW + 18, WALL - 8, 12]])),
  prop('Demo Eaves', singleLineShape(60, [-HW, 4, 8], [HW, 4, 8])),
  // Height is a ratio of the span: 1.3 makes arches about 110 units tall.
  prop('Demo Arches', archesShape(4, 30, [-330, 0, 300], [330, 0, 300], 1.3)),
  prop('Demo Matrix', matrixShape(40, 24, true, 6.5, [640, 170, 140]), 3),
  prop('Demo Window Left', windowFrameShape(12, 9, [-210, 160, 4], 140, 100)),
  prop('Demo Window Right', windowFrameShape(12, 9, [210, 160, 4], 140, 100)),
  prop('Demo Minitree 1', treeShape(8, 20, 100, [-500, 0, 330])),
  prop('Demo Minitree 2', treeShape(8, 20, 100, [500, 0, 330])),
  prop('Demo Minitree 3', treeShape(8, 20, 80, [-85, 0, 40])),
  prop('Demo Minitree 4', treeShape(8, 20, 80, [85, 0, 40])),
  prop(FLOODS, singleLineShape(4, [-300, 6, 60], [300, 6, 60]), 4),
];

export const NODE_COUNT = PROPS.reduce((s, p) => s + p.shape.nodes, 0);
// Channels stored per frame: every prop's, rounded up to a multiple of 4.
export const CHANNEL_COUNT = Math.ceil(PROPS.reduce((s, p) => s + p.shape.channels, 0) / 4) * 4;

// ------------------------------------------------------------------ camera

export interface DemoCamera {
  angleX: number;
  panY: number;
  distance: number;
}

// The saved camera for a window of this aspect (width / height), or null for
// none known (the player then frames "All models"). The yard keeps the
// window's width as the window narrows; on an upright window, whose controls
// take its lower part, it also rises, toward the middle of the scene above
// them.
export function cameraFor(aspect: number): DemoCamera | null {
  if (!(aspect > 0) || !Number.isFinite(aspect)) return null;
  const rise = Math.round(1200 * Math.max(0, 1 - aspect));
  return { angleX: 8, panY: -190 + rise, distance: -Math.max(1900, Math.round(2280 / aspect)) };
}

// ------------------------------------------------------------------ layout

export interface YardFiles {
  rgbeffects: string;
  networks: string;
  obj: string;
  mtl: string;
  settings: string; // xlights-web-viewer.json
}

export function yardFiles(aspect: number): YardFiles {
  const rng = makeRng(2025);
  let ch = 1;
  const models: string[] = [];
  let floodsId = '';
  for (const p of PROPS) {
    const xlId = uuid(rng);
    if (p.name === FLOODS) floodsId = xlId;
    models.push(...modelXml({ shape: p.shape, name: p.name, xlId, pixelSize: p.pixelSize, startChannel: String(ch) }));
    ch += p.shape.channels;
  }
  const cam = cameraFor(aspect);
  const rgbeffects = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xrgb>',
    '  <models type="rgb_effects">',
    ...models,
    '  </models>',
    '  <view_objects>',
    `    <view_object DisplayAs="Mesh" name="Demo House" LayoutGroup="Default" Active="1" ObjFile="${HOUSE_FILE}" Brightness="50" MeshOnly="0" WorldPosX="0" WorldPosY="0" WorldPosZ="${-DEPTH / 2}" ScaleX="1" ScaleY="1" ScaleZ="1" RotateX="0" RotateY="0" RotateZ="0"/>`,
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
          `    <Camera name="Yard" posX="0" posY="0" posZ="0" angleX="${cam.angleX}" angleY="0" angleZ="0" distance="${cam.distance}" zoom="1" panx="0" pany="${cam.panY}" panz="0" is_3d="1"/>`,
          '  </Viewpoints>',
        ]
      : ['  <Viewpoints/>']),
    '</xrgb>',
    '',
  ].join('\n');
  const networks = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Networks computer="demo">',
    `\t<Controller Id="1" Name="Demo Controller" Type="Ethernet" Vendor="" Model="" Protocol="DDP" IP="${CONTROLLER_IP}" ActiveState="Active" AutoLayout="1" AutoSize="1" FullxLightsControl="1">`,
    `\t\t<network NetworkType="DDP" ComPort="${CONTROLLER_IP}" BaudRate="1" MaxChannels="${CHANNEL_COUNT}" KeepChannelNumbers="1" ChannelsPerPacket="1440"/>`,
    '\t</Controller>',
    '</Networks>',
    '',
  ].join('\n');
  const settings = `${JSON.stringify({ version: 1, props: { [floodsId]: { name: FLOODS, lamp: 'flood', beamDegrees: 60, watts: 25 } } }, null, 2)}\n`;
  return { rgbeffects, networks, ...house(), settings };
}

// ------------------------------------------------------------------ the house

// Faces wound counter-clockwise seen from outside. The door and the windows
// stand 3 units proud of the wall; at 1 they fight it for depth.
function house(): { obj: string; mtl: string } {
  const v: string[] = [];
  const vn: string[] = [];
  const f: string[] = [];
  let nv = 0;
  const face = (mat: string, ...pts: number[][]): void => {
    for (const p of pts) v.push(`v ${p[0]} ${p[1]} ${p[2]}`);
    // One normal per face, out of its counter-clockwise front.
    const [a, b, c] = pts;
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nx = e1[1] * e2[2] - e1[2] * e2[1];
    const ny = e1[2] * e2[0] - e1[0] * e2[2];
    const nz = e1[0] * e2[1] - e1[1] * e2[0];
    const len = Math.hypot(nx, ny, nz);
    vn.push(`vn ${[nx, ny, nz].map((x) => Number((x / len).toFixed(4))).join(' ')}`);
    f.push(`usemtl ${mat}`, `f ${pts.map((_, k) => `${nv + k + 1}//${vn.length}`).join(' ')}`);
    nv += pts.length;
  };
  const z0 = DEPTH / 2; // front, in the mesh's own space
  const z1 = -DEPTH / 2;
  face('wall', [-HW, 0, z0], [HW, 0, z0], [HW, WALL, z0], [-HW, WALL, z0]);
  face('wall', [HW, 0, z1], [-HW, 0, z1], [-HW, WALL, z1], [HW, WALL, z1]);
  face('wall', [-HW, 0, z1], [-HW, 0, z0], [-HW, WALL, z0], [-HW, WALL, z1]);
  face('wall', [HW, 0, z0], [HW, 0, z1], [HW, WALL, z1], [HW, WALL, z0]);
  face('wall', [-HW, WALL, z0], [HW, WALL, z0], [0, PEAK, z0]);
  face('wall', [HW, WALL, z1], [-HW, WALL, z1], [0, PEAK, z1]);
  // The roof, 20 units over the walls all round.
  const o = 20;
  const ez0 = z0 + o;
  const ez1 = z1 - o;
  const lx = -HW - o;
  const ly = WALL - (o * (PEAK - WALL)) / HW;
  face('roof', [lx, ly, ez0], [0, PEAK + 4, ez0], [0, PEAK + 4, ez1], [lx, ly, ez1]);
  face('roof', [0, PEAK + 4, ez0], [-lx, ly, ez0], [-lx, ly, ez1], [0, PEAK + 4, ez1]);
  const zf = z0 + 3;
  face('door', [-45, 0, zf], [45, 0, zf], [45, 190, zf], [-45, 190, zf]);
  for (const cx of [-210, 210]) face('glass', [cx - 62, 118, zf], [cx + 62, 118, zf], [cx + 62, 202, zf], [cx - 62, 202, zf]);
  const obj = [`mtllib ${HOUSE_MTL}`, ...v, ...vn, ...f, ''].join('\n');
  const mtl = ['newmtl wall', 'Kd 0.48 0.45 0.4', 'newmtl roof', 'Kd 0.16 0.17 0.2', 'newmtl door', 'Kd 0.32 0.1 0.08', 'newmtl glass', 'Kd 0.07 0.09 0.12', ''].join('\n');
  return { obj, mtl };
}
