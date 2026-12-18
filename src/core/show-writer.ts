// Writing made-up xLights show files: the parts tools/fake-show.ts (a show of
// any size, for load tests) and src/web/demo (the demo show, made in the
// browser) share. Browser-safe: no node: imports, no Buffer.
//
//   makeRng, hash32, uuid      seeded randomness, the same on every machine
//   num, xmlEsc                attribute values as xLights writes them
//   *Shape                     a prop's DisplayAs, attributes, node and channel
//                              count, from its size and place in the yard
//   modelXml                   one <model> element of xlights_rgbeffects.xml
//   rgbeffectsXml, ddpNetworksXml
//                              a one-controller show's layout and networks
//                              files (the demo and e2e/shows.ts)
//   xsqText                    an .xsq holding timing tracks only
//   nodeGeometry               per node: channel, channels, and where it sits in
//                              its model (0..1 across, up, along, around)
//   put, hueTo                 a colour into a node's channels
//   fseqBlockLayout, fseqBlockPlan
//                              the compressed blocks xLights' writer makes
//   fseqV2Header               a v2 .fseq header, uncompressed or with a
//                              block table: zstd (fake-show) or zlib (the demo)

import type { Layout } from './layout.ts';
import { nodeChannel } from './geometry/types.ts';

export const XLIGHTS_VERSION = '2026.10';

// ------------------------------------------------------------------ random

// mulberry32: small, fast and the same on every machine.
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash32(x: number): number {
  let h = x >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

export function uuid(rng: () => number): string {
  const hex = (n: number): string => {
    let s = '';
    for (let i = 0; i < n; i++) s += Math.floor(rng() * 16).toString(16);
    return s;
  };
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(rng() * 4)]}${hex(3)}-${hex(12)}`;
}

export function num(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

export function xmlEsc(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// ------------------------------------------------------------------ prop shapes

// What a prop is, less its name and wiring.
export interface Shape {
  displayAs: string;
  stringType: string;
  attrs: [string, string][]; // geometry and type attributes, in xLights' order
  nodes: number; // nodes the viewer builds for it
  channels: number; // channels it occupies
  pixelStyle?: number; // the Antialias attribute (0 square, 1 smooth, 2 solid circle, 3 blended circle); 1 when unset
  children?: string[]; // child elements (a DMX servo's parts), one per line, unindented
}

export function singleLineShape(nodes: number, from: number[], to: number[], stringType = 'RGB Nodes'): Shape {
  const ncc = stringType === 'RGBW Nodes' ? 4 : 3;
  return {
    displayAs: 'Single Line',
    stringType,
    attrs: [
      ['NumStrings', '1'],
      ['NodesPerString', String(nodes)],
      ['LightsPerNode', '1'],
      ['WorldPosX', num(from[0])],
      ['WorldPosY', num(from[1])],
      ['WorldPosZ', num(from[2])],
      ['X2', num(to[0] - from[0])],
      ['Y2', num(to[1] - from[1])],
      ['Z2', num(to[2] - from[2])],
    ],
    nodes,
    channels: nodes * ncc,
  };
}

// A string of single-colour lights: one node, one channel, many bulbs.
export function monoLineShape(colour: string, lights: number, from: number[], to: number[]): Shape {
  return {
    displayAs: 'Single Line',
    stringType: `Single Color ${colour}`,
    attrs: [
      ['NumStrings', '1'],
      ['NodesPerString', String(lights)],
      ['LightsPerNode', '1'],
      ['WorldPosX', num(from[0])],
      ['WorldPosY', num(from[1])],
      ['WorldPosZ', num(from[2])],
      ['X2', num(to[0] - from[0])],
      ['Y2', num(to[1] - from[1])],
      ['Z2', num(to[2] - from[2])],
    ],
    nodes: 1,
    channels: 1,
  };
}

export function polyLineShape(nodes: number, points: number[][]): Shape {
  const o = points[0];
  const data = points.map((p) => [p[0] - o[0], p[1] - o[1], p[2] - o[2]].map((v) => v.toFixed(6)).join(',')).join(',');
  return {
    displayAs: 'Poly Line',
    stringType: 'RGB Nodes',
    attrs: [
      ['NodesPerString', String(nodes)],
      ['LightsPerNode', '1'],
      ['PolyStrings', '1'],
      ['NumPoints', String(points.length)],
      ['PointData', data],
      ['WorldPosX', num(o[0])],
      ['WorldPosY', num(o[1])],
      ['WorldPosZ', num(o[2])],
      ['ScaleX', '1'],
      ['ScaleY', '1'],
      ['ScaleZ', '1'],
      ['DropPattern', '1'],
    ],
    nodes,
    channels: nodes * 3,
  };
}

export function boxedAttrs(pos: number[], scale: number[]): [string, string][] {
  return [
    ['WorldPosX', num(pos[0])],
    ['WorldPosY', num(pos[1])],
    ['WorldPosZ', num(pos[2])],
    ['ScaleX', num(scale[0])],
    ['ScaleY', num(scale[1])],
    ['ScaleZ', num(scale[2])],
    ['RotateX', '0'],
    ['RotateY', '0'],
    ['RotateZ', '0'],
  ];
}

// A matrix of w x h nodes, strands zig-zagging two to a string.
export function matrixShape(w: number, h: number, vertical: boolean, spacing: number, centre: number[]): Shape {
  const strands = vertical ? w : h;
  const perStrand = vertical ? h : w;
  return {
    displayAs: vertical ? 'Vert Matrix' : 'Horiz Matrix',
    stringType: 'RGB Nodes',
    attrs: [
      ['NumStrings', String(strands / 2)],
      ['NodesPerString', String(perStrand * 2)],
      ['StrandsPerString', '2'],
      ['AlternateNodes', 'false'],
      ['NoZig', 'false'],
      ['LowDefinition', '100'],
      ...boxedAttrs(centre, [spacing, spacing, 1]),
    ],
    nodes: w * h,
    channels: w * h * 3,
  };
}

// A Tree 360 standing on base, height units tall.
export function treeShape(strings: number, perString: number, height: number, base: number[]): Shape {
  // TreeModel::SetTreeCoord: the cone is 3 units per node tall, centred.
  const scale = height / (3 * perString);
  return {
    displayAs: 'Tree 360',
    stringType: 'RGB Nodes',
    attrs: [
      ['NumStrings', String(strings)],
      ['NodesPerString', String(perString)],
      ['StrandsPerString', '1'],
      ['StrandDir', 'Vertical'],
      ['TreeBottomTopRatio', '6'],
      ['TreeRotation', '3'],
      ['TreeSpiralRotations', '0'],
      ['TreePerspective', '0.2'],
      ...boxedAttrs([base[0], base[1] + height / 2, base[2]], [scale, scale, scale]),
    ],
    nodes: strings * perString,
    channels: strings * perString * 3,
  };
}

// height is a ratio of the span between from and to, not a length.
export function archesShape(count: number, perArch: number, from: number[], to: number[], height: number): Shape {
  return {
    displayAs: 'Arches',
    stringType: 'RGB Nodes',
    attrs: [
      ['NumArches', String(count)],
      ['NodesPerArch', String(perArch)],
      ['LightsPerNode', '1'],
      ['Hollow', '70'],
      ['Arc', '180'],
      ['Gap', '0'],
      ['ZigZag', 'false'],
      ['WorldPosX', num(from[0])],
      ['WorldPosY', num(from[1])],
      ['WorldPosZ', num(from[2])],
      ['X2', num(to[0] - from[0])],
      ['Y2', num(to[1] - from[1])],
      ['Z2', num(to[2] - from[2])],
      ['Height', num(height)],
      ['Angle', '0'],
      ['Shear', '0'],
    ],
    nodes: count * perArch,
    channels: count * perArch * 3,
  };
}

// Canes stand side by side between from and to; height is a ratio, as for arches.
export function candyCanesShape(count: number, perCane: number, from: number[], to: number[], height: number): Shape {
  return {
    displayAs: 'Candy Canes',
    stringType: 'RGB Nodes',
    attrs: [
      ['NumCanes', String(count)],
      ['NodesPerCane', String(perCane)],
      ['LightsPerNode', '1'],
      ['CandyCaneHeight', '1'],
      ['CandyCaneReverse', 'false'],
      ['CandyCaneSticks', 'false'],
      ['AlternateNodes', 'false'],
      ['WorldPosX', num(from[0])],
      ['WorldPosY', num(from[1])],
      ['WorldPosZ', num(from[2])],
      ['X2', num(to[0] - from[0])],
      ['Y2', num(to[1] - from[1])],
      ['Z2', num(to[2] - from[2])],
      ['Height', num(height)],
      ['Angle', '0'],
      ['Shear', '0'],
    ],
    nodes: count * perCane,
    channels: count * perCane * 3,
  };
}

// A spinner size across, its arms spread round the full circle, each arm
// numbered from the centre out.
export function spinnerShape(strings: number, armsPerString: number, perArm: number, centre: number[], size: number): Shape {
  const hollow = 20;
  // SpinnerModel's outermost light sits at 0.5 + (perArm - 1) + hollow * 2 * perArm / 100.
  const radius = perArm - 0.5 + (hollow * 2 * perArm) / 100;
  const s = size / (2 * radius);
  return {
    displayAs: 'Spinner',
    stringType: 'RGB Nodes',
    attrs: [
      ['NumStrings', String(strings)],
      ['NodesPerArm', String(perArm)],
      ['ArmsPerString', String(armsPerString)],
      ['Hollow', String(hollow)],
      ['StartAngle', '0'],
      ['Arc', '360'],
      ['ZigZag', 'false'],
      ['Alternate', 'false'],
      ['StartSide', 'T'],
      ...boxedAttrs(centre, [s, s, s]),
    ],
    nodes: strings * armsPerString * perArm,
    channels: strings * armsPerString * perArm * 3,
  };
}

// One node at each point. The points are written relative to the first, so
// the model's box (which starts at max 0) holds them where they are given.
export function multiPointShape(points: number[][]): Shape {
  const o = points[0];
  const data = points.map((p) => [p[0] - o[0], p[1] - o[1], p[2] - o[2]].map((v) => v.toFixed(6)).join(',')).join(',');
  return {
    displayAs: 'MultiPoint',
    stringType: 'RGB Nodes',
    attrs: [
      ['MultiStrings', '1'],
      ['NumPoints', String(points.length)],
      ['PointData', data],
      ['WorldPosX', num(o[0])],
      ['WorldPosY', num(o[1])],
      ['WorldPosZ', num(o[2])],
      ['ScaleX', '1'],
      ['ScaleY', '1'],
      ['ScaleZ', '1'],
    ],
    nodes: points.length,
    channels: points.length * 3,
  };
}

export function windowFrameShape(top: number, side: number, centre: number[], w: number, h: number): Shape {
  return {
    displayAs: 'Window Frame',
    stringType: 'RGB Nodes',
    attrs: [
      ['TopNodes', String(top)],
      ['SideNodes', String(side)],
      ['BottomNodes', String(top)],
      ['Rotation', 'CW'],
      ...boxedAttrs(centre, [w / (top + 1), h / (side + 1), 1]),
    ],
    nodes: 2 * top + 2 * side,
    channels: (2 * top + 2 * side) * 3,
  };
}

// A Wreath of nodes lights, diameter units across.
export function wreathShape(nodes: number, centre: number[], diameter: number): Shape {
  // WreathModel::InitWreath: the lights sit on a circle nodes units across.
  const s = diameter / nodes;
  return {
    displayAs: 'Wreath',
    stringType: 'RGB Nodes',
    attrs: [['NumStrings', '1'], ['NodesPerString', String(nodes)], ...boxedAttrs(centre, [s, s, 1])],
    nodes,
    channels: nodes * 3,
  };
}

// A Circle of rings, layers listed inside to outside, diameter units across.
export function circleShape(layers: number[], centerPercent: number, centre: number[], diameter: number): Shape {
  // CircleModel::SetCircleCoord: the outer ring is as many units across as it has lights.
  const nodes = layers.reduce((a, b) => a + b, 0);
  const s = diameter / Math.max(...layers);
  return {
    displayAs: 'Circle',
    stringType: 'RGB Nodes',
    attrs: [
      ['NumStrings', '1'],
      ['NodesPerString', String(nodes)],
      ['LayerSizes', layers.join(',')],
      ['centerPercent', String(centerPercent)],
      ['InsideOut', '0'],
      ...boxedAttrs(centre, [s, s, 1]),
    ],
    nodes,
    channels: nodes * 3,
  };
}

// A Channel Block: one single-colour channel per colour, in a row from from to to.
export function channelBlockShape(colours: string[], from: number[], to: number[]): Shape {
  return {
    displayAs: 'Channel Block',
    stringType: 'Single Color Custom',
    attrs: [
      ['NumChannels', String(colours.length)],
      ...colours.map((c, i) => [`ChannelProperties.ChannelColor${i + 1}`, c] as [string, string]),
      ['WorldPosX', num(from[0])],
      ['WorldPosY', num(from[1])],
      ['WorldPosZ', num(from[2])],
      ['X2', num(to[0] - from[0])],
      ['Y2', num(to[1] - from[1])],
      ['Z2', num(to[2] - from[2])],
    ],
    nodes: colours.length,
    channels: colours.length,
  };
}

// An Image model: the picture file (as the layout names it) on a w x h
// square centred at centre. One node; the StringType decides whether the
// picture is drawn as it is, dimmed by the node ("Single Color White",
// xLights' default for a new Image), or tinted with the node's colour.
export function imageShape(file: string, centre: number[], w: number, h: number, stringType = 'Single Color White', opts: { whiteAsAlpha?: boolean; offBrightness?: number } = {}): Shape {
  const single = stringType.startsWith('Single Color') || stringType === 'Node Single Color';
  return {
    displayAs: 'Image',
    stringType,
    attrs: [
      ...boxedAttrs(centre, [w, h, 1]),
      ['Image', file],
      ['WhiteAsAlpha', opts.whiteAsAlpha ? 'True' : 'False'],
      ['OffBrightness', String(opts.offBrightness ?? 80)],
    ],
    nodes: 1,
    channels: single ? 1 : 3,
  };
}

// A Label model: the text one model unit tall and about 0.5 a character
// wide (h and w units in the layout: keep them equal for the font's own
// shape), centred on the w x h square centred at centre and running past
// its sides.
export function labelShape(text: string, fontSize: number, colour: string, centre: number[], w: number, h: number): Shape {
  return {
    displayAs: 'Label',
    stringType: 'Single Color White',
    attrs: [...boxedAttrs(centre, [w, h, 1]), ['LabelText', text], ['LabelFontSize', String(fontSize)], ['LabelTextColor', colour]],
    nodes: 1,
    channels: 1,
  };
}

// A DMX model's box: centred at centre, size units across, up and deep,
// turned by rotateX degrees about x. Its nodes are one channel each.
function dmxBox(centre: number[], size: number[], rotateX = 0): [string, string][] {
  return [
    ['WorldPosX', num(centre[0])],
    ['WorldPosY', num(centre[1])],
    ['WorldPosZ', num(centre[2])],
    ['ScaleX', num(size[0])],
    ['ScaleY', num(size[1])],
    ['ScaleZ', num(size[2])],
    ...(rotateX !== 0 ? [['RotateX', num(rotateX)] as [string, string]] : []),
  ];
}

// A DMX Floodlight or Flood Area of channels channels: red 1, green 2, blue 3
// and white 4 when there are four or more (DmxColorAbilityRGB's defaults
// but white). A Floodlight is a disc size[0] by size[1], a Flood Area a
// rectangle; in 3D its beam, beamLength times the smaller of the two long,
// leaves along the box's z, which rotateX turns (-90: straight up).
export function dmxFloodShape(
  kind: 'DmxFloodlight' | 'DmxFloodArea',
  channels: number,
  centre: number[],
  size: number[],
  beamLength = 1,
  rotateX = 0,
): Shape {
  return {
    displayAs: kind,
    stringType: 'Single Color White',
    attrs: [
      ['DmxChannelCount', String(channels)],
      ['DmxRedChannel', '1'],
      ['DmxGreenChannel', '2'],
      ['DmxBlueChannel', '3'],
      ['DmxWhiteChannel', channels >= 4 ? '4' : '0'],
      ['DmxBeamLength', num(beamLength)],
      ...dmxBox(centre, size, rotateX),
    ],
    nodes: channels,
    channels,
  };
}

// A DMX General of channels channels, red, green, blue and white on the first
// four: a bar per channel, as long as its value.
export function dmxGeneralShape(channels: number, centre: number[], size: number[]): Shape {
  return {
    displayAs: 'DmxGeneral',
    stringType: 'Single Color White',
    attrs: [
      ['DmxChannelCount', String(channels)],
      ['DmxRedChannel', '1'],
      ['DmxGreenChannel', '2'],
      ['DmxBlueChannel', '3'],
      ['DmxWhiteChannel', channels >= 4 ? '4' : '0'],
      ...dmxBox(centre, size),
    ],
    nodes: channels,
    channels,
  };
}

// A DMX Servo of one 16-bit servo on channels 1 and 2: the static picture
// base and the picture arm, which the servo turns about the box's centre by
// up to range degrees. Pictures are named as the layout names them.
export function dmxServoShape(base: string, arm: string, range: number, centre: number[], size: number[]): Shape {
  return {
    displayAs: 'DmxServo',
    stringType: 'Single Color White',
    attrs: [['DmxChannelCount', '2'], ['NumServos', '1'], ['Bits16', '1'], ['Brightness', '100'], ...dmxBox(centre, size)],
    nodes: 2,
    channels: 2,
    children: [
      `<Servo1 Channel="1" MinLimit="1" MaxLimit="65535" RangeOfMotion="${num(range)}" ServoStyle="Rotate Z"/>`,
      `<StaticImage1 Image="${xmlEsc(base)}"/>`,
      `<MotionImage1 Image="${xmlEsc(arm)}" OffsetX="25" ScaleX="0.5" ScaleY="0.12"/>`,
    ],
  };
}

// A DMX Moving Head of 10 channels in DmxStyle style ('Moving Head Top',
// 'Moving Head Side', 'Moving Head Bars', 'Moving Head TopBars',
// 'Moving Head SideBars' or 'Moving Head 3D'): pan on 1 and 2 (540 degrees),
// tilt on 3 and 4 (180 degrees), a dimmer on 5, a shutter on 6 open at 128 and
// up, red, green and blue on 7, 8 and 9, white on 10. No slew limit, so a
// frame after the first shows where its channels point. The beam is
// beamLength model widths long (xLights' default 4).
export function dmxMovingHeadShape(style: string, centre: number[], size: number[], beamLength = 4): Shape {
  return {
    displayAs: 'DmxMovingHead',
    stringType: 'Single Color White',
    attrs: [
      ['DmxStyle', style],
      ['DmxBeamLength', num(beamLength)],
      ['DmxChannelCount', '10'],
      ['MhDimmerChannel', '5'],
      ['DmxShutterChannel', '6'],
      ['DmxShutterOpen', '128'],
      ['DmxRedChannel', '7'],
      ['DmxGreenChannel', '8'],
      ['DmxBlueChannel', '9'],
      ['DmxWhiteChannel', '10'],
      ...dmxBox(centre, size),
    ],
    nodes: 10,
    channels: 10,
    children: [
      '<PanMotor ChannelCoarse="1" ChannelFine="2" RangeOfMotion="540"/>',
      '<TiltMotor ChannelCoarse="3" ChannelFine="4" RangeOfMotion="180"/>',
    ],
  };
}

// A DMX Moving Head Adv of 10 channels, its channels as dmxMovingHeadShape's,
// drawn with xLights' own SimpleMovingHead meshes (the model names none),
// about 30 x 36 units at scale 1 with its base's foot 7.3 below its centre.
// No slew limit. The beam is beamLength times the head mesh's largest side
// long, beamWidth degrees wide.
export function dmxMovingHeadAdvShape(centre: number[], scale: number, beamLength = 4, beamWidth = 4): Shape {
  return {
    displayAs: 'DmxMovingHeadAdv',
    stringType: 'Single Color White',
    attrs: [
      ['DmxBeamLength', num(beamLength)],
      ['DmxBeamWidth', num(beamWidth)],
      ['DmxChannelCount', '10'],
      ['MhDimmerChannel', '5'],
      ['DmxShutterChannel', '6'],
      ['DmxShutterOpen', '128'],
      ['DmxRedChannel', '7'],
      ['DmxGreenChannel', '8'],
      ['DmxBlueChannel', '9'],
      ['DmxWhiteChannel', '10'],
      ...dmxBox(centre, [scale, scale, scale]),
    ],
    nodes: 10,
    channels: 10,
    children: [
      '<PanMotor ChannelCoarse="1" ChannelFine="2" RangeOfMotion="540" SlewLimit="0"/>',
      '<TiltMotor ChannelCoarse="3" ChannelFine="4" RangeOfMotion="180" SlewLimit="0"/>',
    ],
  };
}

// A DMX Servo 3D of two 16-bit servos built from xLights' own
// SimpleMovingHead meshes, named by a path into another machine's
// resources folder: the base stands still (and sets the size, about 30 x
// 36 units at scale 1), servo 1 on channels 1 and 2 turns the yoke about y
// by up to 180 degrees, and servo 2 on 3 and 4 tilts the head about x by up
// to 90 degrees about its hinge 17 up, the head linked to the yoke so it
// turns with it.
export function dmxServo3dShape(centre: number[], scale: number): Shape {
  const mesh = (name: string): string => `/opt/xLights/resources/meshobjects/SimpleMovingHead/${name}.obj`;
  return {
    displayAs: 'DmxServo3d',
    stringType: 'Single Color White',
    attrs: [
      ['DmxChannelCount', '4'],
      ['NumServos', '2'],
      ['NumStatic', '1'],
      ['NumMotion', '2'],
      ['Bits16', '1'],
      ['Mesh2Linkage', 'Mesh 1'],
      ...dmxBox(centre, [scale, scale, scale]),
    ],
    nodes: 4,
    channels: 4,
    children: [
      '<Servo1 Channel="1" MinLimit="1" MaxLimit="65535" RangeOfMotion="180" ServoStyle="Rotate Y"/>',
      '<Servo2 Channel="3" MinLimit="1" MaxLimit="65535" RangeOfMotion="90" PivotOffsetY="17" ServoStyle="Rotate X"/>',
      `<StaticMesh1 ObjFile="${xmlEsc(mesh('MovingHeadBase'))}" Brightness="40"/>`,
      `<MotionMesh1 ObjFile="${xmlEsc(mesh('MovingHeadYoke'))}" Brightness="50" RotateY="90"/>`,
      `<MotionMesh2 ObjFile="${xmlEsc(mesh('MovingHead'))}" Brightness="80" RotateX="90" RotateY="90" OffsetY="17"/>`,
    ],
  };
}

// A DMX Skull of 18 channels with xLights' own Skull meshes (the model
// names none) and its default servos, each 16-bit: jaw on 1 and 2, pan 3
// and 4, tilt 5 and 6, nod 7 and 8, eyes up and down 9 and 10, eyes left
// and right 11 and 12, the eye brightness on 15 and the eye colour's red,
// green and blue on 16, 17 and 18. The head is 0.7 of the box wide.
export function dmxSkullShape(centre: number[], scale: number): Shape {
  return {
    displayAs: 'DmxSkull',
    stringType: 'Single Color White',
    attrs: [
      ['DmxChannelCount', '18'],
      ['DmxRedChannel', '16'],
      ['DmxGreenChannel', '17'],
      ['DmxBlueChannel', '18'],
      ['DmxEyeBrtChannel', '15'],
      ...dmxBox(centre, [scale, scale, scale]),
    ],
    nodes: 18,
    channels: 18,
  };
}

// A Sphere of strings pole-to-pole strands, diameter units across.
export function sphereShape(strings: number, perString: number, centre: number[], diameter: number): Shape {
  // SphereModel::SetSphereCoord: the sphere is max(strands, nodes per strand) / 1.8 units across.
  const s = diameter / (Math.max(strings, perString) / 1.8);
  return {
    displayAs: 'Sphere',
    stringType: 'RGB Nodes',
    attrs: [
      ['versionNumber', '8'],
      ['NumStrings', String(strings)],
      ['NodesPerString', String(perString)],
      ['StrandsPerString', '1'],
      ['StartLatitude', '-86'],
      ['EndLatitude', '86'],
      ['Degrees', '360'],
      ...boxedAttrs(centre, [s, s, s]),
    ],
    nodes: strings * perString,
    channels: strings * perString * 3,
  };
}

// Icicles hanging from the line from from to to; height is the drop length
// as a ratio of the spacing between drops, negative to hang down.
export function iciclesShape(nodes: number, dropPattern: string, from: number[], to: number[], height: number): Shape {
  return {
    displayAs: 'Icicles',
    stringType: 'RGB Nodes',
    attrs: [
      ['NumStrings', '1'],
      ['NodesPerString', String(nodes)],
      ['DropPattern', dropPattern],
      ['AlternateNodes', 'false'],
      ['WorldPosX', num(from[0])],
      ['WorldPosY', num(from[1])],
      ['WorldPosZ', num(from[2])],
      ['X2', num(to[0] - from[0])],
      ['Y2', num(to[1] - from[1])],
      ['Z2', num(to[2] - from[2])],
      ['Height', num(height)],
      ['Angle', '0'],
      ['Shear', '0'],
    ],
    nodes,
    channels: nodes * 3,
  };
}

// A Star of one layer per entry of layers (outermost first), top point up.
// xLights' LayerSizes runs the other way: its last layer is the outer one
// (StarModel::InitModel). scale multiplies xLights' own size, which grows
// with the layers' node counts.
export function starShape(layers: number[], points: number, centre: number[], scale: number): Shape {
  const nodes = layers.reduce((a, b) => a + b, 0);
  return {
    displayAs: 'Star',
    stringType: 'RGB Nodes',
    attrs: [
      ['NumStrings', '1'],
      ['NodesPerString', String(nodes)],
      ['StarPoints', String(points)],
      ['LayerSizes', layers.toReversed().join(',')],
      ['StarStartLocation', 'Top Ctr-CW'],
      ['starRatio', '2.618034'],
      ...boxedAttrs(centre, [scale, scale, scale]),
    ],
    nodes,
    channels: nodes * 3,
  };
}

// A Cube of w x h x d nodes, spacing units apart, wired from the front bottom
// left in vertical strands front to back.
export function cubeShape(w: number, h: number, d: number, centre: number[], spacing: number): Shape {
  return {
    displayAs: 'Cube',
    stringType: 'RGB Nodes',
    attrs: [
      ['CubeWidth', String(w)],
      ['CubeHeight', String(h)],
      ['CubeDepth', String(d)],
      ['Start', 'Front Bottom Left'],
      ['Style', 'Vertical Front/Back'],
      ['StrandPerLine', 'Zig Zag'],
      ['StrandPerLayer', 'FALSE'],
      ['Strings', '1'],
      ...boxedAttrs(centre, [spacing, spacing, spacing]),
    ],
    nodes: w * h * d,
    channels: w * h * d * 3,
  };
}

// A Custom model from a path in a unit square: the path is sampled into at
// most `nodes` grid cells numbered in order, so a chase runs along the shape.
// The shape's nodes is how many cells it took.
export function customShape(grid: number, path: number[][], nodes: number, centre: number[], size: number): Shape {
  const cells = new Map<string, number>();
  const total = pathLength(path);
  let n = 0;
  for (let k = 0; k < nodes * 4 && n < nodes; k++) {
    const [px, py] = pointAt(path, total, (k + 0.5) / (nodes * 4));
    const col = Math.min(grid - 1, Math.max(0, Math.round(px * (grid - 1))));
    const row = Math.min(grid - 1, Math.max(0, Math.round((1 - py) * (grid - 1))));
    const key = `${row},${col}`;
    if (cells.has(key)) continue;
    // keep nodes spread: take a cell only when the walk has moved on far enough
    if (k < Math.floor((n * nodes * 4) / nodes)) continue;
    cells.set(key, ++n);
  }
  return customGridShape(grid, cells, centre, size);
}

// A Custom model from points in a unit square (y up), numbered in the order
// given: each point takes the grid cell it falls in, and a point whose cell
// is taken already is dropped. The shape's nodes is how many cells it took.
export function customPointsShape(grid: number, points: number[][], centre: number[], size: number): Shape {
  const cells = new Map<string, number>();
  for (const [px, py] of points) {
    const col = Math.min(grid - 1, Math.max(0, Math.round(px * (grid - 1))));
    const row = Math.min(grid - 1, Math.max(0, Math.round((1 - py) * (grid - 1))));
    const key = `${row},${col}`;
    if (!cells.has(key)) cells.set(key, cells.size + 1);
  }
  return customGridShape(grid, cells, centre, size);
}

// cells: node number by "row,col", numbered 1..cells.size.
function customGridShape(grid: number, cells: Map<string, number>, centre: number[], size: number): Shape {
  const rows: string[] = [];
  for (let r = 0; r < grid; r++) {
    const cols: string[] = [];
    for (let c = 0; c < grid; c++) {
      const v = cells.get(`${r},${c}`);
      cols.push(v === undefined ? '' : String(v));
    }
    rows.push(cols.join(','));
  }
  const s = size / grid;
  return {
    displayAs: 'Custom',
    stringType: 'RGB Nodes',
    attrs: [
      ['CustomWidth', String(grid)],
      ['CustomHeight', String(grid)],
      ['Depth', '1'],
      ['CustomStrings', '1'],
      ['CustomModel', rows.join(';')],
      ...boxedAttrs(centre, [s, s, 1]),
    ],
    nodes: cells.size,
    channels: cells.size * 3,
  };
}

export function pathLength(p: number[][]): number {
  let t = 0;
  for (let i = 1; i < p.length; i++) t += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  return t;
}

export function pointAt(p: number[][], total: number, f: number): number[] {
  let want = f * total;
  for (let i = 1; i < p.length; i++) {
    const seg = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    if (want <= seg || i === p.length - 1) {
      const k = seg > 0 ? Math.min(1, want / seg) : 0;
      return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * k, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * k];
    }
    want -= seg;
  }
  return p[p.length - 1];
}

// Shapes in a unit square, y up.
export function starPath(points: number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i <= points * 2; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / points;
    const r = i % 2 === 0 ? 0.5 : 0.2;
    out.push([0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)]);
  }
  return out;
}

export function snowflakePath(): number[][] {
  const out: number[][] = [];
  for (let arm = 0; arm < 6; arm++) {
    const a = (arm * Math.PI) / 3 + Math.PI / 2;
    const tip = [0.5 + 0.48 * Math.cos(a), 0.5 + 0.48 * Math.sin(a)];
    const mid = [0.5 + 0.3 * Math.cos(a), 0.5 + 0.3 * Math.sin(a)];
    const b1 = [mid[0] + 0.14 * Math.cos(a + 0.8), mid[1] + 0.14 * Math.sin(a + 0.8)];
    const b2 = [mid[0] + 0.14 * Math.cos(a - 0.8), mid[1] + 0.14 * Math.sin(a - 0.8)];
    out.push([0.5, 0.5], mid, b1, mid, tip, mid, b2, mid, [0.5, 0.5]);
  }
  return out;
}

export function ringPath(): number[][] {
  const out: number[][] = [];
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    out.push([0.5 + 0.45 * Math.cos(a), 0.5 + 0.45 * Math.sin(a)]);
  }
  return out;
}

export function giftPath(): number[][] {
  return [
    [0.15, 0.05], [0.85, 0.05], [0.85, 0.65], [0.15, 0.65], [0.15, 0.05], [0.5, 0.05], [0.5, 0.65],
    [0.3, 0.9], [0.45, 0.68], [0.5, 0.65], [0.55, 0.68], [0.7, 0.9], [0.5, 0.65],
  ];
}

export function canePath(): number[][] {
  // The stick up the right, then the hook over to the left and down a little.
  const out: number[][] = [[0.62, 0.0], [0.62, 0.72]];
  for (let i = 1; i <= 12; i++) {
    const a = (i / 12) * Math.PI;
    out.push([0.43 + 0.19 * Math.cos(a), 0.72 + 0.22 * Math.sin(a)]);
  }
  out.push([0.24, 0.6]);
  return out;
}

// ------------------------------------------------------------------ layout xml

export interface ModelXml {
  shape: Shape;
  name: string;
  xlId: string;
  pixelSize: number;
  startChannel: string; // as xLights writes it, unescaped: "1", "!Controller:1", ">Model:1"
  controller?: string; // the Controller attribute, when wired to one by name
  modelChain?: string; // the ModelChain attribute: ">Model", the model before it on its port
  sourceVersion?: string; // the SourceVersion attribute
  children?: string[]; // child elements, one per line, unindented
  transparency?: number; // Transparency, 0..100 (default 0)
  blackTransparency?: number; // BlackTransparency, 0..100 (default 0)
  active?: boolean; // Active (default true)
}

// One <model>, its lines indented as xLights indents them: the common
// attributes first, then the shape's.
export function modelXml(m: ModelXml): string[] {
  const attrs: [string, string][] = [
    ['DisplayAs', m.shape.displayAs],
    ['StringType', m.shape.stringType],
    ['StartSide', 'B'],
    ['Dir', 'L'],
    ['Antialias', String(m.shape.pixelStyle ?? 1)],
    ['PixelSize', String(m.pixelSize)],
    ['Transparency', String(m.transparency ?? 0)],
    ['BlackTransparency', String(m.blackTransparency ?? 0)],
    ['LayoutGroup', 'Default'],
    ['Active', m.active === false ? '0' : '1'],
    ...(m.sourceVersion !== undefined ? [['SourceVersion', m.sourceVersion] as [string, string]] : []),
    ['xlId', m.xlId],
    ['name', m.name],
    ['StartChannel', m.startChannel],
    ...(m.controller !== undefined ? [['Controller', m.controller] as [string, string]] : []),
    ...(m.modelChain !== undefined ? [['ModelChain', m.modelChain] as [string, string]] : []),
    ...m.shape.attrs,
  ];
  const text = attrs.map(([k, v]) => `${k}="${xmlEsc(v)}"`).join(' ');
  const children = [...(m.shape.children ?? []), ...(m.children ?? [])];
  if (children.length === 0) return [`    <model ${text}/>`];
  return [`    <model ${text}>`, ...children.map((c) => `      ${c}`), '    </model>'];
}

export interface RgbeffectsXml {
  models: string[]; // the <model> lines, from modelXml
  viewObjects?: string[]; // <view_object> elements, one per line, unindented
  camera?: string; // one <Camera> element for <Viewpoints>, unindented
  is3d?: boolean; // LayoutMode3D; true when absent
}

// xlights_rgbeffects.xml for a show on one controller, without groups: the
// demo show's and the browser tests' gallery shows (e2e/shows.ts).
// tools/fake-show.ts writes its own, for many controllers and model groups.
export function rgbeffectsXml(o: RgbeffectsXml): string {
  const views = o.viewObjects && o.viewObjects.length > 0 ? ['  <view_objects>', ...o.viewObjects.map((v) => `    ${v}`), '  </view_objects>'] : ['  <view_objects/>'];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xrgb>',
    '  <models type="rgb_effects">',
    ...o.models,
    '  </models>',
    ...views,
    '  <effects version="0007"/>',
    '  <palettes/>',
    '  <modelGroups/>',
    '  <layoutGroups/>',
    '  <perspectives/>',
    '  <settings>',
    `    <LayoutMode3D value="${o.is3d === false ? 0 : 1}"/>`,
    '  </settings>',
    '  <colors/>',
    ...(o.camera !== undefined ? ['  <Viewpoints>', `    ${o.camera}`, '  </Viewpoints>'] : ['  <Viewpoints/>']),
    '</xrgb>',
    '',
  ].join('\n');
}

// xlights_networks.xml with one DDP controller of `channels` channels, as
// the demo show and the gallery shows have. tools/fake-show.ts writes its
// own, for E1.31 and DDP controllers with brightness and gamma.
// The models of those shows have plain start channels and no port, so the
// controller is not AutoSize: ReworkStartChannel would size it to the one
// channel its (empty) ports need.
export function ddpNetworksXml(computer: string, name: string, ip: string, channels: number): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<Networks computer="${xmlEsc(computer)}">`,
    `\t<Controller Id="1" Name="${xmlEsc(name)}" Type="Ethernet" Vendor="" Model="" Protocol="DDP" IP="${ip}" ActiveState="Active" AutoLayout="1" AutoSize="0" FullxLightsControl="1">`,
    `\t\t<network NetworkType="DDP" ComPort="${ip}" BaudRate="1" MaxChannels="${channels}" KeepChannelNumbers="1" ChannelsPerPacket="1440"/>`,
    '\t</Controller>',
    '</Networks>',
    '',
  ].join('\n');
}

// ------------------------------------------------------------------ the .xsq

export interface TimingMark {
  label: string;
  start: number; // ms
  end: number; // ms
}

export interface TimingTrack {
  name: string;
  active: boolean;
  marks: TimingMark[];
}

export interface XsqOptions {
  title: string;
  author: string;
  comment: string;
  sequenceType: 'Animation' | 'Media';
  mediaFile: string; // '' for none
  stepMs: number;
  frames: number;
  tracks: TimingTrack[];
  models: string[]; // an empty row each
}

// An .xsq with timing tracks and an empty row per model: what the viewer
// reads from one (the song, the tracks), as xLights lays it out.
export function xsqText(o: XsqOptions): string {
  const durMs = o.frames * o.stepMs;
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xsequence BaseChannel="0" ChanCtrlBasic="0" ChanCtrlColor="0" FixedPointTiming="1" ModelBlending="true">',
    '  <head>',
    `    <version>${XLIGHTS_VERSION}</version>`,
    `    <author>${xmlEsc(o.author)}</author>`,
    '    <author-email></author-email>',
    '    <author-website></author-website>',
    `    <song>${xmlEsc(o.title)}</song>`,
    '    <artist></artist>',
    '    <album></album>',
    '    <MusicURL></MusicURL>',
    `    <comment>${xmlEsc(o.comment)}</comment>`,
    `    <sequenceTiming>${o.stepMs} ms</sequenceTiming>`,
    `    <sequenceType>${o.sequenceType}</sequenceType>`,
    `    <mediaFile>${xmlEsc(o.mediaFile)}</mediaFile>`,
    `    <sequenceDuration>${(durMs / 1000).toFixed(3)}</sequenceDuration>`,
    '    <imageDir></imageDir>',
    '  </head>',
    '  <nextid>1</nextid>',
    '  <Jukebox/>',
    '  <ColorPalettes/>',
    '  <EffectDB/>',
    '  <DataLayers/>',
    '  <DisplayElements>',
  ];
  for (const t of o.tracks) lines.push(`    <Element collapsed="0" type="timing" name="${xmlEsc(t.name)}" visible="1" active="${t.active ? 1 : 0}"/>`);
  for (const m of o.models) lines.push(`    <Element collapsed="0" type="model" name="${xmlEsc(m)}" visible="1"/>`);
  lines.push('  </DisplayElements>', '  <ElementEffects>');
  for (const t of o.tracks) {
    lines.push(`    <Element type="timing" name="${xmlEsc(t.name)}">`, '      <EffectLayer>');
    for (const k of t.marks) lines.push(`        <Effect label="${xmlEsc(k.label)}" startTime="${k.start}" endTime="${k.end}"/>`);
    lines.push('      </EffectLayer>', '    </Element>');
  }
  for (const m of o.models) lines.push(`    <Element type="model" name="${xmlEsc(m)}">`, '      <EffectLayer/>', '    </Element>');
  lines.push('  </ElementEffects>', '  <lastView>0</lastView>', '</xsequence>', '');
  return lines.join('\n');
}

// ------------------------------------------------------------------ node geometry

export interface ModelSpan {
  name: string;
  displayAs: string;
  first: number; // index into the node arrays
  end: number; // exclusive
}

// Per node of the active models, in layout order.
export interface NodeGeometry {
  count: number;
  chan: Int32Array; // the first absolute channel
  ncc: Uint8Array; // channels per node
  fu: Float32Array; // across the model, 0..1
  fv: Float32Array; // up the model, 0..1
  ft: Float32Array; // along the string, 0..1
  fa: Float32Array; // round a tree (else across), 0..1
  gx: Float32Array; // across the whole yard, 0..1
  models: ModelSpan[];
}

// Where each node sits, from the centres of its lights as the viewer builds them.
export function nodeGeometry(layout: Layout): NodeGeometry {
  let n = 0;
  let showMinX = Infinity;
  let showMaxX = -Infinity;
  for (const m of layout.models) {
    if (m.active) n += m.built.nodes.length;
    for (const node of m.built.nodes) for (const c of node.coords) {
      showMinX = Math.min(showMinX, c[0]);
      showMaxX = Math.max(showMaxX, c[0]);
    }
  }
  const g: NodeGeometry = {
    count: n,
    chan: new Int32Array(n),
    ncc: new Uint8Array(n),
    fu: new Float32Array(n),
    fv: new Float32Array(n),
    ft: new Float32Array(n),
    fa: new Float32Array(n),
    gx: new Float32Array(n),
    models: [],
  };
  let i = 0;
  for (const m of layout.models) {
    if (!m.active) continue;
    const nodes = m.built.nodes;
    const first = i;
    const cx: number[] = [];
    const cy: number[] = [];
    const cz: number[] = [];
    for (const node of nodes) {
      let x = 0;
      let y = 0;
      let z = 0;
      for (const c of node.coords) {
        x += c[0];
        y += c[1];
        z += c[2];
      }
      const k = node.coords.length || 1;
      cx.push(x / k);
      cy.push(y / k);
      cz.push(z / k);
    }
    const minX = Math.min(...cx);
    const maxX = Math.max(...cx);
    const minY = Math.min(...cy);
    const maxY = Math.max(...cy);
    const midX = (minX + maxX) / 2;
    const midZ = (Math.min(...cz) + Math.max(...cz)) / 2;
    const round = m.displayAs.startsWith('Tree');
    for (let k = 0; k < nodes.length; k++, i++) {
      g.chan[i] = nodeChannel(m.startChannel, nodes[k]);
      g.ncc[i] = m.channelsPerNode;
      g.fu[i] = maxX > minX ? (cx[k] - minX) / (maxX - minX) : 0.5;
      g.fv[i] = maxY > minY ? (cy[k] - minY) / (maxY - minY) : 0.5;
      g.ft[i] = nodes.length > 1 ? k / (nodes.length - 1) : 0;
      g.fa[i] = round ? Math.atan2(cz[k] - midZ, cx[k] - midX) / (2 * Math.PI) + 0.5 : g.fu[i];
      g.gx[i] = showMaxX > showMinX ? (cx[k] - showMinX) / (showMaxX - showMinX) : 0.5;
    }
    g.models.push({ name: m.name, displayAs: m.displayAs, first, end: i });
  }
  return g;
}

// ------------------------------------------------------------------ colour

// A node's colour into its channels: three for RGB, the white channel for a
// grey on RGBW, one channel (the brightest) for a single-colour string.
export function put(out: Uint8Array, o: number, n: number, r: number, g: number, b: number): void {
  if (n === 3) {
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
  } else if (n === 4) {
    if (r === g && g === b) out[o + 3] = r;
    else {
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
    }
  } else {
    out[o] = r > g ? (r > b ? r : b) : g > b ? g : b;
  }
}

// A fully saturated hue (0..1) at a level (0..1).
export function hueTo(h: number, level: number, out: Uint8Array, o: number, n: number): void {
  const x = h * 6;
  const i = Math.floor(x);
  const f = x - i;
  let r = 0;
  let g = 0;
  let b = 0;
  switch (i % 6) {
    case 0: r = 255; g = 255 * f; break;
    case 1: r = 255 * (1 - f); g = 255; break;
    case 2: g = 255; b = 255 * f; break;
    case 3: g = 255 * (1 - f); b = 255; break;
    case 4: r = 255 * f; b = 255; break;
    default: r = 255; b = 255 * (1 - f); break;
  }
  put(out, o, n, r * level, g * level, b * level);
}

// ------------------------------------------------------------------ the .fseq

export interface FseqV2Header {
  channelCount: number;
  frameCount: number;
  stepMs: number;
  uniqueId: bigint;
  mediaFile?: string; // the 'mf' variable header, when there is a song
  source: string; // the 'sp' variable header: what wrote the file
}

function roundTo4(n: number): number {
  return n % 4 === 0 ? n : n + 4 - (n % 4);
}

// Frames in compressed blocks: the minor version written, the block table's
// size and the compression, zstd (tools/fake-show.ts writeFseq) unless said
// (the demo show, src/web/demo, writes zlib). The table itself is left zero
// for the writer to fill once the blocks are written.
export interface FseqV2Blocks {
  minor: number;
  maxBlocks: number;
  compression?: 'zstd' | 'zlib';
}

export const FSEQ_V2_FIXED_HEADER = 32;
export const FSEQ_V2_BLOCK_ENTRY = 8;

const V2FSEQ_OUT_COMPRESSION_BLOCK_SIZE = 64 * 1024;
// The first block closes at 10 frames or at framesPerBlock, whichever comes
// first (xLights' addFrame tests the two with an OR), so with 2-frame blocks
// the first block is 2 frames too.
export const FIRST_BLOCK_FRAMES = 10;

export interface FseqLayout {
  maxBlocks: number; // block table entries in the header
  framesPerBlock: number; // frames per block; the first is min(10, this)
}

// port of src-core/render/FSEQFile.cpp:1066 V2CompressedHandler::computeMaxBlocks
// with maxNumBlocks 4095 (the writer enables minor version 3 features, which
// allow extended blocks).
export function fseqBlockLayout(channelCount: number, frames: number): FseqLayout {
  const maxNumBlocks = 4095;
  let numBlocks = Math.floor((channelCount * frames) / V2FSEQ_OUT_COMPRESSION_BLOCK_SIZE);
  if (numBlocks > maxNumBlocks) numBlocks = maxNumBlocks;
  else if (numBlocks < 1) numBlocks = 1;
  let framesPerBlock = Math.floor(frames / numBlocks);
  if (framesPerBlock < 2) framesPerBlock = 2;
  numBlocks = Math.floor(frames / framesPerBlock) + 1;
  while (numBlocks > maxNumBlocks) {
    framesPerBlock++;
    numBlocks = Math.floor(frames / framesPerBlock) + 1;
  }
  if (numBlocks < maxNumBlocks - 1) numBlocks += 2;
  else if (numBlocks < maxNumBlocks) numBlocks++;
  return { maxBlocks: numBlocks, framesPerBlock };
}

// The blocks a writer closes, in order, as [first frame, frames]: the first
// at min(FIRST_BLOCK_FRAMES, framesPerBlock), then every framesPerBlock, the
// last taking what is left once the table has one entry to spare, as
// xLights' V2 compression handlers' addFrame closes them. The one copy of
// that rule: tools/fake-show.ts writeFseq and the demo show (web/demo/build.ts)
// both write these blocks.
export function fseqBlockPlan(channelCount: number, frames: number): { maxBlocks: number; blocks: [number, number][] } {
  const { maxBlocks, framesPerBlock } = fseqBlockLayout(channelCount, frames);
  const blocks: [number, number][] = [];
  let start = 0;
  let inBlock = 0;
  for (let f = 0; f < frames; f++) {
    if (inBlock === 0) start = f;
    inBlock++;
    if ((blocks.length === 0 && inBlock === FIRST_BLOCK_FRAMES) || (inBlock >= framesPerBlock && blocks.length + 1 < maxBlocks)) {
      blocks.push([start, inBlock]);
      inBlock = 0;
    }
  }
  if (inBlock > 0) blocks.push([start, inBlock]);
  return { maxBlocks, blocks };
}

// The header of a v2 .fseq, as FSEQFile.cpp V2FSEQFile::writeHeader writes
// it: the fixed 32 bytes, the block table (none uncompressed), no sparse
// ranges, then the variable headers ('mf' when there is a song, 'sp'), padded
// to a multiple of 4. Frame data starts at its end. Without blocks it is an
// uncompressed v2.0 file; with them, zstd or zlib.
export function fseqV2Header(h: FseqV2Header, blocks?: FseqV2Blocks): Uint8Array {
  const enc = new TextEncoder();
  const vars: [string, Uint8Array][] = [];
  if (h.mediaFile !== undefined && h.mediaFile !== '') vars.push(['mf', enc.encode(`${h.mediaFile}\0`)]);
  vars.push(['sp', enc.encode(`${h.source}\0`)]);
  const maxBlocks = blocks?.maxBlocks ?? 0;
  const headerSize = FSEQ_V2_FIXED_HEADER + maxBlocks * FSEQ_V2_BLOCK_ENTRY;
  const varBytes = vars.reduce((s, [, v]) => s + 4 + v.length, 0);
  const dataOffset = roundTo4(headerSize + varBytes);
  if (dataOffset > 0xffff) throw new Error(`fseq header of ${dataOffset} bytes does not fit`);
  const out = new Uint8Array(dataOffset);
  const dv = new DataView(out.buffer);
  out.set(enc.encode('PSEQ'), 0);
  dv.setUint16(4, dataOffset, true);
  out[6] = blocks?.minor ?? 0;
  out[7] = 2; // major
  dv.setUint16(8, headerSize, true); // where the variable headers start
  dv.setUint32(10, h.channelCount, true);
  dv.setUint32(14, h.frameCount, true);
  out[18] = h.stepMs;
  out[19] = 0; // flags
  // The compression in the low nibble (0 none, 1 zstd, 2 zlib), the block
  // count's high bits in the high one.
  out[20] = blocks ? ((maxBlocks >> 4) & 0xf0) | (blocks.compression === 'zlib' ? 2 : 1) : 0;
  out[21] = maxBlocks & 0xff;
  out[22] = 0; // no sparse ranges
  out[23] = 0;
  dv.setBigUint64(24, h.uniqueId, true);
  let pos = headerSize;
  for (const [code, value] of vars) {
    dv.setUint16(pos, 4 + value.length, true);
    out[pos + 2] = code.charCodeAt(0);
    out[pos + 3] = code.charCodeAt(1);
    out.set(value, pos + 4);
    pos += 4 + value.length;
  }
  return out;
}
