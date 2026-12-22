// The model-type gallery (e2e/gallery.spec.ts): one made-up show per drawn
// model type, each holding one model of that type, drawn in the xLights look
// from the saved camera GALLERY_CAMERA, with one screenshot baseline per type.
//
// Adding a type the viewer has learnt to draw is one line in GALLERY: its
// name (the test's and the baseline's) and its shape from
// src/core/show-writer.ts (a new type needs its *Shape there first), fitted
// in the frame: about 600 units across and 400 up, standing on y = 0 and
// centred on x = 0 and z = 0. Then
// `pnpm e2e:update --grep "gallery (cinematic )?<type>"` writes its baselines.
// test/e2e-gallery.test.ts fails while a builder in
// src/core/geometry/index.ts has no entry here.
//
// A DMX model draws a shape from its channel values instead of lights, so
// its entries give the bytes of its channels (frame) and appear once per
// state drawn; a servo's pictures (files) are made-up PNGs written beside the
// layout. One state of each DMX type is also drawn in the Cinematic look
// (cinematic).
//
// Imported by e2e/shows.ts (which writes the folders) and by the spec (which
// lists the tests), so it holds the shapes only.

import {
  archesShape,
  candyCanesShape,
  channelBlockShape,
  circleShape,
  cubeShape,
  customShape,
  dmxFloodShape,
  dmxGeneralShape,
  dmxMovingHeadAdvShape,
  dmxMovingHeadShape,
  dmxServo3dShape,
  dmxServoShape,
  dmxSkullShape,
  iciclesShape,
  imageShape,
  labelShape,
  matrixShape,
  multiPointShape,
  polyLineShape,
  singleLineShape,
  sphereShape,
  spinnerShape,
  starPath,
  starShape,
  treeShape,
  windowFrameShape,
  wreathShape,
} from '../src/core/show-writer.ts';
import type { Shape } from '../src/core/show-writer.ts';
import { framedBox } from '../tools/png.ts';

// The gallery sequences' frame step (e2e/shows.ts writes them).
export const GALLERY_STEP_MS = 25;

export interface GalleryEntry {
  type: string; // the test's name and the baseline's file name
  shape: () => Shape;
  // A picture the show folder holds beside the layout (an Image model's),
  // written as a PNG by e2e/shows.ts.
  picture?: GalleryPicture;
  // More models after the first, in layout order, each wired after the one
  // before: for a type whose draw goes in among other models' lights.
  more?: () => Shape[];
  frame?: number[]; // the channels' bytes from the model's first; without it each node lights in its own colour
  files?: () => Record<string, Uint8Array>; // more files for the show folder, by name
  // Also drawn in the Cinematic look, against gallery-cinematic-<type>.png:
  // one state of each DMX type, whose shapes that look draws by its own path.
  cinematic?: true;
  // Drawn at this time in the sequence rather than its first frame: a moving
  // head holds where it started on the first draw and turns to its channels
  // on the next, as in xLights.
  seconds?: number;
}

export interface GalleryPicture {
  file: string;
  width: number;
  height: number;
  rgba: () => Uint8Array;
}

// A made-up picture: a sky from deep blue to orange behind a pale disc, inside
// a rounded frame whose corners are clear and whose rim is half see-through,
// so the gallery shows the picture's colours and its alpha both.
export const GALLERY_PICTURE: GalleryPicture = {
  file: 'e2e-picture.png',
  width: 96,
  height: 64,
  rgba: () => {
    const w = 96;
    const h = 64;
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const t = y / (h - 1);
        let r = Math.round(20 + 225 * t);
        let g = Math.round(40 + 110 * t);
        let b = Math.round(160 - 120 * t);
        const dx = x - 62;
        const dy = y - 24;
        if (dx * dx + dy * dy <= 13 * 13) [r, g, b] = [250, 240, 200];
        // Rounded corners of radius 12: clear outside, half alpha on the rim.
        const cx = Math.max(12 - x, 0, x - (w - 13));
        const cy = Math.max(12 - y, 0, y - (h - 13));
        const d = Math.sqrt(cx * cx + cy * cy);
        const a = d > 12 ? 0 : d > 9 || x < 3 || y < 3 || x > w - 4 || y > h - 4 ? 128 : 255;
        out.set([r, g, b, a], (y * w + x) * 4);
      }
    }
    return out;
  },
};

// Each picture has a red top-left quarter, so a baseline also pins which way
// up and which way round it is drawn: xLights puts the image's top-left at the
// box's top-left (DmxImage::Draw's drawTexture).
const SERVO_FILES = (): Record<string, Uint8Array> => ({
  'servo-base.png': framedBox(32, 32, [70, 80, 110], [240, 200, 40], [230, 30, 30]),
  'servo-arm.png': framedBox(64, 16, [40, 170, 230], [250, 250, 250], [230, 30, 30]),
});
const servo = (): Shape => dmxServoShape('servo-base.png', 'servo-arm.png', 180, [0, 200, 0], [380, 380, 380]);

// MotionParent: the DMX Servo above with a line of lights, a label and a
// Custom star with a background picture that follow its servo
// (MotionParent "E2E Motion Parent <state>", part "Servo 1"), at rest and
// with the servo turned as in 'DMX Servo turned'. The followers take the
// arm's own motion, as in xLights: a turn inside the arm picture's
// 0.5 by 0.12 scale, so turned they come out sheared and nearly flat, as
// the arm does.
const MOTION_PARENT_STATES: readonly [string, number][] = [
  ['rest', 0],
  ['turned', 192],
];
const MOTION_PARENT_LIGHTS = 12;
function motionParentEntry(state: string, turn: number): GalleryEntry {
  const type = `Motion Parent ${state}`;
  const follow = (shape: Shape, more: [string, string][] = []): Shape => ({
    ...shape,
    attrs: [...shape.attrs, ...more, ['MotionParent', `E2E ${type}`], ['MotionParentPart', 'Servo 1']],
  });
  const star = (): Shape => follow(customShape(12, starPath(5), 20, [-110, 330, 30], 110), [['CustomBkgImage', 'servo-base.png']]);
  const lit = (n: number): number[] => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? [255, 190, 60] : [60, 200, 255])).flat();
  return {
    type,
    shape: servo,
    more: () => [follow(singleLineShape(MOTION_PARENT_LIGHTS, [60, 200, 30], [320, 200, 30])), follow(labelShape('Follow me', 40, '#FFD040', [150, 290, 30], 60, 60)), star()],
    frame: [turn, turn === 0 ? 1 : 0, ...lit(MOTION_PARENT_LIGHTS), 255, ...lit(star().nodes)],
    files: SERVO_FILES,
    // The Cinematic look draws the moved lights' bulbs and glow from the same instances.
    ...(turn === 0 ? {} : { cinematic: true as const }),
  };
}
const servo3d = (): Shape => dmxServo3dShape([0, 60, 0], 8);
const skull = (): Shape => dmxSkullShape([0, 200, 0], 400);

// Each DmxStyle of the moving head (show-writer dmxMovingHeadShape) in two
// states, half a second in: aimed up and to the right in amber at full, and
// turned the other way, tilted further, in blue at two thirds. The bars
// styles are drawn twice the size, as xLights halves them to fit the bars.
const MOVING_HEAD_STATES: [string, number[]][] = [
  ['amber', [40, 0, 70, 0, 255, 255, 255, 140, 0, 0]],
  ['blue', [200, 128, 20, 0, 170, 255, 30, 90, 255, 0]],
];
const MOVING_HEAD_STYLES: [string, string, number, number][] = [
  ['Top', 'Moving Head Top', 180, 2],
  ['Side', 'Moving Head Side', 180, 2],
  ['Bars', 'Moving Head Bars', 400, 4],
  ['Top Bars', 'Moving Head TopBars', 360, 2],
  ['Side Bars', 'Moving Head SideBars', 360, 2],
  ['3D', 'Moving Head 3D', 400, 1.5],
];
const MOVING_HEADS: GalleryEntry[] = MOVING_HEAD_STYLES.flatMap(([name, style, size, beam]) =>
  MOVING_HEAD_STATES.map(([state, frame], i) => ({
    type: `DMX Moving Head ${name} ${state}`,
    shape: () => dmxMovingHeadShape(style, [0, 200, 0], [size, size, size], beam),
    frame,
    seconds: 0.5,
    ...(i === 0 && (name === 'Top' || name === '3D') ? { cinematic: true as const } : {}),
  })),
);

export const GALLERY: readonly GalleryEntry[] = [
  { type: 'Arches', shape: () => archesShape(3, 25, [-300, 0, 0], [300, 0, 0], 2) },
  { type: 'Candy Canes', shape: () => candyCanesShape(3, 18, [-280, 0, 0], [280, 0, 0], 1) },
  {
    type: 'Channel Block',
    shape: () =>
      channelBlockShape(['#ff0000', '#ff8000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ffffff'], [-300, 200, 0], [300, 200, 0]),
  },
  { type: 'Circle', shape: () => circleShape([8, 16, 24], 30, [0, 200, 0], 380) },
  { type: 'Cube', shape: () => cubeShape(10, 8, 6, [25, 200, 25], 50) },
  { type: 'Custom', shape: () => customShape(24, starPath(5), 60, [0, 200, 0], 420) },
  { type: 'DMX Floodlight amber', shape: () => dmxFloodShape('DmxFloodlight', 4, [0, 60, 0], [300, 300, 1], 1, -70), frame: [255, 140, 0, 0], cinematic: true },
  { type: 'DMX Floodlight white', shape: () => dmxFloodShape('DmxFloodlight', 4, [0, 60, 0], [300, 300, 1], 1, -70), frame: [255, 0, 0, 160] },
  { type: 'DMX Flood Area blue', shape: () => dmxFloodShape('DmxFloodArea', 3, [0, 60, 0], [400, 300, 1], 1, -70), frame: [20, 90, 255], cinematic: true },
  { type: 'DMX Flood Area white', shape: () => dmxFloodShape('DmxFloodArea', 3, [0, 60, 0], [400, 300, 1], 1, -70), frame: [255, 255, 255] },
  { type: 'DMX General bars', shape: () => dmxGeneralShape(6, [0, 200, 0], [360, 360, 50]), frame: [255, 128, 40, 0, 200, 60], cinematic: true },
  { type: 'DMX General full', shape: () => dmxGeneralShape(6, [0, 200, 0], [360, 360, 50]), frame: [0, 255, 255, 255, 10, 255] },
  ...MOVING_HEADS,
  // The Moving Head Adv in the same two states, its meshes xLights' own, in
  // both looks: its meshes take the Cinematic look's lighting.
  ...MOVING_HEAD_STATES.map(([state, frame]) => ({
    type: `DMX Moving Head Adv ${state}`,
    shape: () => dmxMovingHeadAdvShape([0, 60, 0], 8, 1.5, 10),
    frame,
    seconds: 0.5,
    cinematic: true as const,
  })),
  { type: 'DMX Servo rest', shape: servo, frame: [0, 1], files: SERVO_FILES },
  { type: 'DMX Servo turned', shape: servo, frame: [192, 0], files: SERVO_FILES, cinematic: true },
  // The Servo 3D, xLights' moving head meshes on two servos: at rest, and
  // its yoke turned 135 degrees with its head tilted 35 on top of that.
  { type: 'DMX Servo 3D rest', shape: servo3d, frame: [0, 1, 0, 1] },
  { type: 'DMX Servo 3D turned', shape: servo3d, frame: [192, 0, 100, 0], cinematic: true },
  // The Skull, xLights' own meshes: at rest with green eyes, and its jaw
  // open, head turned, tilted and nodding, eyes turned, eyes red.
  { type: 'DMX Skull rest', shape: skull, frame: [1, 244, 2, 238, 2, 128, 2, 88, 3, 32, 2, 188, 0, 0, 255, 30, 220, 60] },
  { type: 'DMX Skull turned', shape: skull, frame: [2, 238, 3, 132, 2, 20, 2, 200, 2, 200, 3, 80, 0, 0, 255, 255, 30, 0], cinematic: true },
  { type: 'Icicles', shape: () => iciclesShape(64, '3,4,5,4', [-300, 380, 0], [300, 380, 0], -2) },
  { type: 'Image', shape: () => imageShape(GALLERY_PICTURE.file, [0, 200, 0], 540, 360), picture: GALLERY_PICTURE },
  {
    type: 'Image RGB',
    shape: () => imageShape(GALLERY_PICTURE.file, [0, 200, 0], 540, 360, 'RGB Nodes'),
    picture: GALLERY_PICTURE,
  },
  // xLights draws the picture in its solid program and the text in its
  // transparent one, and draws the models far to near, whatever their order
  // in the layout. In layout order: a line of smooth lights in front of the
  // picture (solid program: drawn after it, so their soft edges blend over
  // it), the picture, a line of blended circles just in front of it
  // (transparent), the text, a line of blended circles behind the picture
  // (drawn before the text), and a line of smooth lights behind the
  // picture's half see-through left rim (solid: drawn before the picture,
  // so they show through the rim at half strength).
  {
    type: 'Image Label Lights',
    shape: () => singleLineShape(30, [-300, 60, 60], [300, 340, 60]),
    picture: GALLERY_PICTURE,
    more: () => [
      imageShape(GALLERY_PICTURE.file, [0, 200, 0], 540, 360),
      { ...singleLineShape(20, [-300, 260, 10], [300, 260, 10]), pixelStyle: 3 },
      labelShape('Happy Holidays!', 40, '#FFFFFF', [0, 120, 20], 60, 60),
      { ...singleLineShape(30, [-300, 340, -60], [300, 60, -60]), pixelStyle: 3 },
      singleLineShape(24, [-262, -20, -30], [-262, 420, -30]),
    ],
  },
  { type: 'Label', shape: () => labelShape('Happy Holidays!', 40, '#FFD040', [0, 200, 0], 76, 76) },
  { type: 'Matrix', shape: () => matrixShape(24, 16, true, 24, [0, 200, 0]) },
  ...MOTION_PARENT_STATES.map(([state, turn]) => motionParentEntry(state, turn)),
  { type: 'MultiPoint', shape: () => multiPointShape(Array.from({ length: 25 }, (_, i) => [-300 + 25 * i, 200 + 150 * Math.sin(i / 2), 0])) },
  { type: 'Poly Line', shape: () => polyLineShape(50, [[-300, 0, 0], [-150, 400, 0], [0, 100, 0], [150, 400, 0], [300, 0, 0]]) },
  { type: 'Single Line', shape: () => singleLineShape(40, [-300, 40, 0], [300, 360, 0]) },
  { type: 'Sphere', shape: () => sphereShape(24, 20, [0, 200, 0], 380) },
  { type: 'Spinner', shape: () => spinnerShape(2, 4, 12, [0, 200, 0], 380) },
  { type: 'Star', shape: () => starShape([60, 40], 5, [0, 180, 0], 7.2) },
  { type: 'Tree', shape: () => treeShape(16, 25, 420, [0, 0, 0]) },
  { type: 'Window Frame', shape: () => windowFrameShape(20, 14, [0, 200, 0], 560, 380) },
  { type: 'Wreath', shape: () => wreathShape(40, [0, 200, 0], 380) },
];

// The saved camera every gallery show opens on: straight at the frame's
// middle from the front, a little above.
export const GALLERY_CAMERA = 'Gallery';
export const GALLERY_CAMERA_XML = galleryCameraXml(GALLERY_CAMERA, 0);

// The gallery's camera under another name, turned about the frame's
// vertical axis by angleY degrees (180 looks from behind).
export function galleryCameraXml(name: string, angleY: number): string {
  return `<Camera name="${name}" posX="0" posY="0" posZ="0" angleX="8" angleY="${angleY}" angleZ="0" distance="-1000" zoom="1" panx="0" pany="-200" panz="0" is_3d="1"/>`;
}

// The view-object show (e2e/shows.ts writeViewObjectShow; its test in
// e2e/gallery.spec.ts): one Single Line among every view object type the
// viewer draws, seen from above and in front. A mesh cube with one
// translucent face, named to draw between the grids and the pictures; two Gridlines
// (xLights' default ground grid, and an upright one with axis lines, a
// colour and the front arrow), a faded and a solid Image, a Terrain whose
// file stores heights (drawn flat, as xLights loads it) with its picture and
// a coloured grid, and a Ruler. The pictures'
// brightness is well under 100, so the shot shows it applied. The solid
// picture stands just in front of the line: its opaque part hides the lights
// behind it, and its transparent hole, discarded rather than drawn
// clear, shows the lights there. The picture is a made-up PNG; the Image
// names it by a path from another machine, as a show copied from Windows
// does, and the viewer finds it by its file name.
export const SCENE_SLUG = 'view-objects';
export const SCENE_PICTURE = 'scene-picture.png';
export const SCENE_PICTURE_SIZE: [number, number] = [32, 16];
export const SCENE_MESH = 'scene-cube.obj';
export const SCENE_MESH_MTL = 'scene-cube.mtl';
export const SCENE_CAMERA = 'Scene';
export const SCENE_CAMERA_XML = `<Camera name="${SCENE_CAMERA}" posX="0" posY="0" posZ="0" angleX="25" angleY="-20" angleZ="0" distance="-1500" zoom="1" panx="0" pany="-150" panz="0" is_3d="1"/>`;
const PICTURE_PATH = `D:\\Shows\\Made Up Show\\Pictures\\${SCENE_PICTURE}`;
export const SCENE_VIEW_OBJECTS: readonly string[] = [
  '<view_object DisplayAs="Gridlines" LayoutGroup="Default" name="Gridlines" GridLineSpacing="50" GridWidth="2000.0" GridHeight="1000.0" WorldPosX="0.0000" WorldPosY="0.0000" WorldPosZ="0.0000" ScaleX="1.0000" ScaleY="1.0000" ScaleZ="1.0000" RotateX="90.0" RotateY="0" RotateZ="0" versionNumber="3" Active="1"/>',
  '<view_object DisplayAs="Gridlines" LayoutGroup="Default" name="Grid Wall" GridLineSpacing="40" GridWidth="320" GridHeight="200" GridColor="#4080C0" GridAxis="1" PointToFront="1" WorldPosX="-380" WorldPosY="120" WorldPosZ="-250"/>',
  `<view_object DisplayAs="Mesh" LayoutGroup="Default" name="House Cube" ObjFile="D:\\Shows\\Made Up Show\\Meshes\\${SCENE_MESH}" Brightness="100" MeshOnly="0" WorldPosX="-170" WorldPosY="0" WorldPosZ="60" ScaleX="90" ScaleY="90" ScaleZ="90" RotateY="30"/>`,
  `<view_object DisplayAs="Image" LayoutGroup="Default" name="Picture Faded" Image="${PICTURE_PATH}" Transparency="35" Brightness="40" WorldPosX="330" WorldPosY="150" WorldPosZ="-200" ScaleX="9" ScaleY="9" ScaleZ="1" RotateY="-20"/>`,
  `<view_object DisplayAs="Image" LayoutGroup="Default" name="Picture Solid" Image="${PICTURE_PATH}" Brightness="60" WorldPosX="0" WorldPosY="300" WorldPosZ="20" ScaleX="5" ScaleY="5" ScaleZ="1"/>`,
  `<view_object DisplayAs="Terrain" LayoutGroup="Default" name="Terrain Hill" Image="${PICTURE_PATH}" Brightness="80" TerrianLineSpacing="50" TerrianWidth="400" TerrianDepth="300" gridColor="#FF8000" PointData="9.000000,7.000000,0.000000,20.000000,15.000000,30.000000,25.000000,0.000000,6.000000,20.000000,45.000000,60.000000,40.000000,0.000000,6.000000,10.000000,30.000000,35.000000,20.000000,0.000000,20.000000" WorldPosX="150" WorldPosY="1" WorldPosZ="220"/>`,
  '<view_object DisplayAs="Ruler" LayoutGroup="Default" name="Ruler" Units="1" Length="20" WorldPosX="-350" WorldPosY="5" WorldPosZ="320" X2="300" Y2="0" Z2="-40"/>',
];

// The controller-object shows (e2e/shows.ts writeControllerShow; their tests
// in e2e/gallery.spec.ts), one 3D and one 2D, each with two Single Lines
// and three Controller view objects: one labelled, turned and scaled, bound
// to the models' controller; one on a second controller, turned another
// way; and one on a third, shown only in xLights' layout tab (Visibility
// LayoutPanel), which the house preview does not draw. The 3D show opens on
// GALLERY_CAMERA; the 2D one is framed by its lights, which run past and
// through the boxes, so the shot shows the 2D order: a box covers the
// lights under it.
export const CONTROLLER_SLUG = 'controller-objects';
export const CONTROLLER_SLUG_2D = 'controller-objects-2d';
export const CONTROLLER_NAMES: readonly string[] = ['Garage Controller', 'Porch Controller'];
export const CONTROLLER_OBJECTS: readonly string[] = [
  '<view_object DisplayAs="Controller" LayoutGroup="Default" name="Controller: E2E Controller" Controller="E2E Controller" Visibility="Always" ShowLabel="1" WorldPosX="-150" WorldPosY="180" WorldPosZ="0" ScaleX="2" ScaleY="2" ScaleZ="2" RotateY="20"/>',
  '<view_object DisplayAs="Controller" LayoutGroup="Default" name="Garage" Controller="Garage Controller" Visibility="Always" WorldPosX="170" WorldPosY="120" WorldPosZ="60" ScaleX="1.6" ScaleY="1.6" ScaleZ="1.6" RotateX="15" RotateY="-30" RotateZ="10"/>',
  '<view_object DisplayAs="Controller" LayoutGroup="Default" name="Controller: Porch Controller" Controller="Porch Controller" Visibility="LayoutPanel" WorldPosX="0" WorldPosY="60" WorldPosZ="0"/>',
];

// The folder name for a type: lowercase, words joined by dashes.
export function gallerySlug(type: string): string {
  return type.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
