// The drawing scenes (e2e/drawing.spec.ts): made-up shows of a few models
// each, set up so that one thing the house preview does shows on screen: the
// transparent program, the order models are drawn in, circle lights lying
// in their model's plane, and a Custom model's background image. Drawn in the
// xLights look from the gallery's camera, with one screenshot baseline per
// scene.
//
// Imported by e2e/shows.ts (which writes the folders) and by the spec (which
// lists the tests), so it holds the models only.

import { customShape, dmxFloodShape, dmxGeneralShape, dmxMovingHeadAdvShape, dmxMovingHeadShape, dmxServo3dShape, dmxServoShape, dmxSkullShape, imageShape, matrixShape, singleLineShape, starPath } from '../src/core/show-writer.ts';
import type { Shape } from '../src/core/show-writer.ts';

export interface SceneModel {
  name: string;
  shape: Shape;
  pixelSize: number;
  pixelStyle?: number;
  transparency?: number;
  active?: boolean; // default true
  startChannel?: string; // default the next free channel
}

export interface Scene {
  name: string; // the test's name and the baseline's file name
  models: () => SceneModel[];
  // Saved cameras after the gallery's: the gallery's camera turned about the
  // vertical by angleY degrees. Each is chosen in turn, in the same page,
  // after the gallery camera's screenshot, and has a baseline of its own,
  // drawing-<scene>-<camera>.png.
  cameras?: { name: string; angleY: number }[];
  // Images the show folder holds, by file name: a checkerboard of size x
  // size pixels in squares of cell, made by e2e/shows.ts.
  images?: Record<string, { size: number; cell: number }>;
  // A 2D layout (LayoutMode3D 0), which offers one camera, fitted to its
  // models, instead of the gallery's.
  is3d?: boolean; // default true
  // The channels' bytes for the whole show, in place of a colour per node:
  // what the DMX models in it draw from.
  frame?: () => number[];
}

// The shape with attributes added after its own.
function withAttrs(shape: Shape, attrs: [string, string][]): Shape {
  return { ...shape, attrs: [...shape.attrs, ...attrs] };
}

// The shape turned by Euler angles in degrees (RotateX, RotateY, RotateZ).
function turned(shape: Shape, rotate: [number, number, number]): Shape {
  const by: Record<string, number> = { RotateX: rotate[0], RotateY: rotate[1], RotateZ: rotate[2] };
  return { ...shape, attrs: shape.attrs.map(([k, v]) => [k, k in by ? String(by[k]) : v]) };
}

export const SCENES: readonly Scene[] = [
  {
    // Two grids of squares half a light apart in one plane. The faded one,
    // first by name, goes to the transparent program and is drawn after the
    // solid one, which shows through it; with both solid, the solid one
    // would cover it where they overlap.
    name: 'Transparency',
    models: () => [
      { name: 'A Faded', shape: matrixShape(12, 8, true, 40, [0, 200, 0]), pixelSize: 24, pixelStyle: 0, transparency: 50 },
      { name: 'B Solid', shape: matrixShape(12, 8, true, 40, [20, 220, 0]), pixelSize: 24, pixelStyle: 0 },
    ],
  },
  {
    // Two faded grids, the near one first by name. The preview draws the far
    // one first, so it shows through the near one; in name order the near
    // one's depth would hide it. From behind, B Far is the near one and is
    // drawn last: the order follows the camera, so a key from the models'
    // world z alone draws one of the two views wrong, and so does an order
    // kept from the camera before.
    name: 'Model Order',
    models: () => [
      { name: 'A Near', shape: matrixShape(12, 8, true, 40, [0, 200, 150]), pixelSize: 24, pixelStyle: 0, transparency: 40 },
      { name: 'B Far', shape: matrixShape(12, 8, true, 40, [20, 220, -150]), pixelSize: 24, pixelStyle: 0, transparency: 40 },
    ],
    cameras: [{ name: 'Behind', angleY: 160 }],
  },
  {
    // Solid circles on a grid turned 60 degrees about Y, and blended circles
    // on one tilted 50 degrees about X: each disc lies in its grid's plane,
    // so both draw as ellipses from the front.
    name: 'Circle Orientation',
    models: () => [
      { name: 'Discs Turned', shape: turned(matrixShape(8, 6, true, 50, [-160, 200, 0]), [0, 60, 0]), pixelSize: 40, pixelStyle: 2 },
      { name: 'Glows Tilted', shape: turned(matrixShape(8, 6, true, 50, [170, 200, 0]), [50, 0, 0]), pixelSize: 40, pixelStyle: 3 },
    ],
  },
  {
    // Two Custom stars with a background image each: one facing the camera
    // at 80% brightness, one turned 35 degrees about Y with the image 40%
    // see-through and half again as large. Each image sits behind its
    // star's lights. A third star, inactive, below the facing one: its
    // lights are not drawn, its image is, at 50% brightness.
    name: 'Custom Background',
    images: { 'panel.png': { size: 48, cell: 6 } },
    models: () => [
      {
        name: 'Star Facing',
        shape: withAttrs(customShape(24, starPath(5), 60, [-160, 200, 0], 280), [
          ['CustomBkgImage', 'panel.png'],
          ['CustomBkgBrightness', '80'],
        ]),
        pixelSize: 8,
      },
      {
        name: 'Star Turned',
        shape: withAttrs(turned(customShape(24, starPath(5), 60, [170, 200, 0], 280), [0, 35, 0]), [
          ['CustomBkgImage', 'panel.png'],
          ['CustomBkgBrightness', '100'],
          ['CustomBkgTransparency', '40'],
          ['CustomBkgScale', '150'],
        ]),
        pixelSize: 8,
      },
      {
        name: 'Star Off',
        shape: withAttrs(customShape(24, starPath(5), 60, [-160, -40, 0], 120), [
          ['CustomBkgImage', 'panel.png'],
          ['CustomBkgBrightness', '50'],
        ]),
        pixelSize: 8,
        active: false,
      },
    ],
  },
  {
    // A 2D layout: a Moving Head and a General DMX model, then a Single Line
    // listed after them that runs through both at the same z. The DMX models
    // park their shapes on the 0.5 plane and the 2D preview's depth test
    // draws them over the line's lights, though the line is drawn last; with
    // the line over them, the depth would have been dropped.
    name: 'DMX Over Lights 2D',
    is3d: false,
    models: () => [
      { name: 'A Head', shape: dmxMovingHeadShape('Moving Head Top', [-140, 200, 0], [200, 200, 200], 2), pixelSize: 8 },
      { name: 'B General', shape: dmxGeneralShape(6, [150, 200, 0], [200, 200, 50]), pixelSize: 8 },
      { name: 'C Line', shape: singleLineShape(24, [-300, 200, 0], [300, 200, 0]), pixelSize: 12 },
    ],
    frame: () => {
      const colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [255, 0, 255], [0, 255, 255]];
      const line = Array.from({ length: 24 }, (_, i) => colours[i % colours.length]).flat();
      return [40, 0, 70, 0, 255, 255, 255, 140, 0, 0, 255, 128, 40, 0, 200, 60, ...line];
    },
  },
];

// 2D layouts of models in one plane, one on top of the other, for the sweep
// over camera distances (e2e/drawing.spec.ts). xLights' 2D preview gives the
// plane one depth and draws the later model over the earlier, whichever of
// its programs draws them, at every zoom; a DMX shape in front of the plane
// covers a model drawn after it too. models(true) is the same show with
// nothing under the model on top, which must look the same where that model
// is: the count of pixels in its colour is compared.
export interface Coplanar {
  name: string;
  look: 'faithful' | 'cinematic';
  models: (alone: boolean) => CoplanarModel[];
  top: 'white' | 'green' | 'red'; // the colour of the model on top, and of nothing else
}

export interface CoplanarModel extends SceneModel {
  bytes?: number[]; // its channels' bytes; each 255 when absent
}

// The picture the scenes below draw, written beside each as one flat green.
export const COPLANAR_PICTURE = 'green.png';

const white = (name: string, pixelStyle: number, more: Partial<CoplanarModel> = {}): CoplanarModel => ({
  name,
  shape: matrixShape(12, 8, true, 40, [0, 200, 0]),
  pixelSize: 8,
  pixelStyle,
  ...more,
});
const green = (name: string): CoplanarModel => ({
  name,
  shape: imageShape(COPLANAR_PICTURE, [0, 200, 0], 560, 400, 'Single Color White', { offBrightness: 100 }),
  pixelSize: 8,
});
// A flat rectangle: pixel style 2 keeps its colour to the edge.
const red = (name: string): CoplanarModel => ({
  name,
  shape: dmxFloodShape('DmxFloodArea', 3, [0, 200, 0], [400, 300, 100]),
  pixelSize: 8,
  pixelStyle: 2,
  bytes: [200, 0, 0],
});
// A moving head of each DmxStyle, three across and two up, open and white at full.
const heads: readonly CoplanarModel[] = ['Top', 'Side', 'Bars', 'TopBars', 'SideBars', '3D'].map((style, i) => ({
  name: `B ${style}`,
  shape: dmxMovingHeadShape(`Moving Head ${style}`, [(i % 3) * 180 - 180, i < 3 ? 300 : 100, 0], [120, 120, 120], 1),
  pixelSize: 8,
}));
const starOver = (picture: boolean): Shape => {
  const star = customShape(24, starPath(5), 60, [0, 200, 0], 360);
  return picture ? withAttrs(star, [['CustomBkgImage', COPLANAR_PICTURE], ['CustomBkgBrightness', '100'], ['CustomBkgScale', '120']]) : star;
};

export const COPLANAR: readonly Coplanar[] = [
  {
    name: 'Lights Over Image',
    look: 'faithful',
    models: (alone) => [...(alone ? [] : [green('A Image')]), white('B Lights', 0)],
    top: 'white',
  },
  {
    name: 'Discs Over Image',
    look: 'faithful',
    models: (alone) => [...(alone ? [] : [green('A Image')]), white('B Discs', 2, { pixelSize: 40 })],
    top: 'white',
  },
  {
    name: 'Lights Over Custom Background',
    look: 'faithful',
    models: (alone) => [{ name: 'A Star', shape: starOver(!alone), pixelSize: 8, pixelStyle: 0 }],
    top: 'white',
  },
  {
    name: 'Image Over Lights',
    look: 'faithful',
    models: (alone) => [...(alone ? [] : [white('A Lights', 0)]), green('B Image')],
    top: 'green',
  },
  {
    // The servo's pictures and faded lights both go to the transparent program.
    name: 'Lights Over Servo',
    look: 'faithful',
    models: (alone) => [
      ...(alone ? [] : [{ name: 'A Servo', shape: dmxServoShape(COPLANAR_PICTURE, COPLANAR_PICTURE, 90, [0, 200, 0], [560, 400, 100]), pixelSize: 8 }]),
      white('B Lights', 0, { transparency: 1 }),
    ],
    top: 'white',
  },
  {
    name: 'Flood Over Image',
    look: 'faithful',
    models: (alone) => [...(alone ? [] : [green('A Image')]), red('B Flood')],
    top: 'red',
  },
  {
    // Bodies, markers and bars in the solid program, beams in the transparent one.
    name: 'Moving Heads Over Image',
    look: 'faithful',
    models: (alone) => [...(alone ? [] : [green('A Image')]), ...heads],
    top: 'white',
  },
  {
    // The heads stand half a unit in front of the plane, so a picture drawn
    // after them stays behind them, however far away the camera is.
    name: 'Moving Heads Before Image',
    look: 'faithful',
    models: (alone) => [...heads, ...(alone ? [] : [green('C Image')])],
    top: 'white',
  },
  {
    // The Cinematic look draws every DMX shape, then every picture.
    name: 'Image Over Flood',
    look: 'cinematic',
    models: (alone) => [...(alone ? [] : [red('A Flood')]), green('B Image')],
    top: 'green',
  },
  {
    name: 'Bulbs Over Image',
    look: 'cinematic',
    models: (alone) => [...(alone ? [] : [green('A Image')]), white('B Bulbs', 1)],
    top: 'white',
  },
];

// A show whose every kind of picture is one file (e2e/drawing.spec.ts counts
// its decodes and textures): three Images drawn as they are and two in their
// node's colour, three Custom backgrounds, two servos, an Image view object
// and a Terrain.
export const SHARED_PICTURE = {
  name: 'Shared Picture',
  file: 'shared.png',
  size: 64,
  models: (): SceneModel[] => {
    const at = (i: number): number[] => [-300 + i * 60, 100, 0];
    const image = (i: number, stringType?: string): Shape => imageShape(SHARED_PICTURE.file, at(i), 50, 50, stringType);
    const star = (i: number): Shape => withAttrs(customShape(12, starPath(5), 20, at(i), 50), [['CustomBkgImage', SHARED_PICTURE.file]]);
    const servo = (i: number, file: string): Shape => dmxServoShape(file, file, 90, at(i), [50, 50, 50]);
    // The same file by the path of the machine that saved the layout.
    const elsewhere = `D:\\Shows\\Made Up Show\\${SHARED_PICTURE.file}`;
    return [
      ...[image(0), image(1), image(2), image(3, 'RGB Nodes'), image(4, 'RGB Nodes')],
      ...[star(5), star(6), star(7), servo(8, SHARED_PICTURE.file), servo(9, elsewhere)],
    ].map((shape, i) => ({
      name: `M${i}`,
      shape,
      pixelSize: 4,
    }));
  },
  viewObjects: [
    '<view_object DisplayAs="Image" name="Poster" Image="shared.png" WorldPosY="250"/>',
    '<view_object DisplayAs="Terrain" name="Hill" Image="shared.png" TerrianLineSpacing="50" TerrianWidth="400" TerrianDepth="300"/>',
  ],
} as const;

// A show with no saved camera, 3D and 2D, whose lights stand among a DMX model
// of each kind that draws meshes, each with one broken .obj: an empty file, one
// whose face names a missing vertex, and one with a vertex past the range of a
// float (e2e/drawing.spec.ts checks what it opens on). The head is dark: with
// its size mesh empty, its beam would be tens of millions of units long, as in
// xLights, and might cross the view.
export const BROKEN_MESHES = {
  name: 'Broken Meshes',
  files: {
    'empty.obj': '',
    'missing.obj': 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n',
    'infinite.obj': 'v 0 0 0\nv 1e39 0 0\nv 0 1 0\nvn 0 0 1\nf 1//1 2//1 3//1\n',
  },
  models: (): CoplanarModel[] => {
    const head = dmxMovingHeadAdvShape([-200, 60, 0], 2);
    const servo = dmxServo3dShape([0, 60, 0], 2);
    return [
      white('A Lights', 0),
      { name: 'B Head', shape: { ...head, children: [...(head.children ?? []), '<HeadMesh ObjFile="empty.obj"/>'] }, pixelSize: 8, bytes: new Array<number>(head.channels).fill(0) },
      { name: 'C Servo', shape: { ...servo, children: servo.children?.map((c) => c.replace(/(<StaticMesh1 ObjFile=")[^"]*/, '$1missing.obj')) }, pixelSize: 8 },
      { name: 'D Skull', shape: { ...dmxSkullShape([200, 60, 0], 100), children: ['<JawMesh ObjFile="infinite.obj"/>'] }, pixelSize: 8 },
    ];
  },
  notes: [
    'DMX model "B Head", empty.obj: it has no faces or lines, so nothing of it is drawn',
    'DMX model "C Servo", missing.obj: faces reference missing vertices; xLights does not load this mesh',
    'DMX model "D Skull", infinite.obj: a vertex is past the range of a float, so the view is not framed by this mesh',
  ],
} as const;

// Two beams between the camera and a grid of green lights, a moving head's and
// a Floodlight's, both red and straight up, with a wall across the foot of
// both, nearer the camera. frame(false) is the same show with both lamps
// dark: what the lights and the wall look like without them. The second show
// has an Image model in place of the lights and two more across both beams,
// nearer the camera: a solid one across the top, and one half clear. Between
// the two lamps a second head stands behind a sign, and its beam leans out
// over it.
export const BEAMS = {
  names: ['Beams Before Lights', 'Beams Among Pictures'],
  // Both blue, with no red in them; glass is half clear.
  pictures: { 'sky.png': [0, 60, 130, 255], 'glass.png': [0, 60, 130, 128] },
  at: [-150, 150], // the head's x and the Floodlight's
  wall: { file: 'wall.obj', y: [60, 160], z: 150 },
  front: { y: [340, 390], z: 210 }, // the nearer pictures, before the beams' whole width
  glass: { y: [165, 215], z: 180 },
  sign: { x: 0, y: [260, 310], z: -50 },
  models: (pictures: boolean): SceneModel[] => [
    pictures
      ? { name: 'A Picture', shape: imageShape('sky.png', [0, 240, -120], 700, 420), pixelSize: 8 }
      : { name: 'A Lights', shape: matrixShape(24, 20, true, 24, [0, 240, -120]), pixelSize: 8, pixelStyle: 1 },
    { name: 'B Head', shape: dmxMovingHeadShape('Moving Head 3D', [-150, 0, 0], [80, 80, 80], 12), pixelSize: 8 },
    { name: 'C Flood', shape: dmxFloodShape('DmxFloodlight', 3, [150, 0, 0], [110, 110, 1], 5, -90), pixelSize: 8 },
    ...(pictures
      ? [
          { name: 'D Picture', shape: imageShape('sky.png', [0, 365, BEAMS.front.z], 600, 50), pixelSize: 8 },
          { name: 'E Glass', shape: imageShape('glass.png', [0, 190, BEAMS.glass.z], 600, 50), pixelSize: 8 },
          { name: 'F Head', shape: dmxMovingHeadShape('Moving Head 3D', [0, 215, -60], [60, 60, 60], 12), pixelSize: 8 },
          { name: 'G Sign', shape: imageShape('sky.png', [0, 285, BEAMS.sign.z], 70, 50), pixelSize: 8 },
        ]
      : []),
  ],
  // The heads' shutters open: the first at tilt 90 of 180, straight up, the
  // second turned to the camera and leaning toward it.
  frame: (pictures: boolean, lit: boolean): number[] => {
    const v = lit ? 255 : 0;
    const lamps = [0, 0, 128, 0, v, 255, 255, 0, 0, 0, v, 0, 0];
    return pictures ? [255, ...lamps, 255, 255, ...BEAMS.lean, v, 255, 255, 0, 0, 0, 255] : [...Array.from({ length: 24 * 20 }, () => [0, 255, 0]).flat(), ...lamps];
  },
  lean: [43, 0, 90, 0], // pan 91 of 540 and tilt 63 of 180
  files: { 'wall.obj': 'v -300 60 150\nv 300 60 150\nv 300 160 150\nv -300 160 150\nvn 0 0 1\nf 1//1 2//1 3//1 4//1\n' },
  viewObjects: ['<view_object DisplayAs="Mesh" name="Wall" ObjFile="wall.obj" Brightness="100" MeshOnly="0"/>'],
};

// One yard twice: a grid of four strings and a line chained to its end, with
// the strings end to end, and with each at a start channel of its own, out of
// order, and the channels' bytes moved with them. Both draw the same picture.
const STRING_STARTS = [109, 37, 1, 73];
export const OWN_STARTS = {
  name: 'Own Starts',
  models: (own: boolean): SceneModel[] => {
    const grid = matrixShape(8, 6, true, 40, [0, 240, 0]);
    const starts = STRING_STARTS.map((c, i): [string, string] => [`String${i + 1}`, String(c)]);
    return [
      { name: 'A Grid', shape: own ? withAttrs(grid, [['Advanced', '1'], ...starts]) : grid, pixelSize: 24 },
      { name: 'B Line', shape: singleLineShape(12, [-200, 40, 0], [200, 40, 0]), pixelSize: 20, startChannel: '>A Grid:1' },
    ];
  },
  frame: (own: boolean): number[] => {
    const lights = Array.from({ length: 60 }, (_, i) => [(i * 97) % 256, (i * 57 + 80) % 256, (i * 151 + 40) % 256]).flat();
    const out = [...lights];
    if (own) STRING_STARTS.forEach((c, i) => out.splice(c - 1, 36, ...lights.slice(i * 36, (i + 1) * 36)));
    return out;
  },
};

// The folder name for a scene: lowercase, words joined by dashes.
export function sceneSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
