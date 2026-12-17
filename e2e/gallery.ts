// The model-type gallery (e2e/gallery.spec.ts): one made-up show per drawn
// model type, each holding one model of that type, drawn in the xLights look
// from the saved camera GALLERY_CAMERA, with one screenshot baseline per type.
//
// Adding a type the viewer has learnt to draw is one line in GALLERY: its
// name (the test's and the baseline's) and its shape from
// src/core/show-writer.ts (a new type needs its *Shape there first), fitted
// in the frame: about 600 units across and 400 up, standing on y = 0 and
// centred on x = 0 and z = 0. Then `pnpm e2e:update --grep "gallery <type>"`
// writes its baseline. test/e2e-gallery.test.ts fails while a builder in
// src/core/geometry/index.ts has no entry here.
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

export interface GalleryEntry {
  type: string; // the test's name and the baseline's file name
  shape: () => Shape;
  // A picture the show folder holds beside the layout (an Image model's),
  // written as a PNG by e2e/shows.ts.
  picture?: GalleryPicture;
  // More models after the first, in layout order, each wired after the one
  // before: for a type whose draw goes in among other models' lights.
  more?: () => Shape[];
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
export const GALLERY_CAMERA_XML = `<Camera name="${GALLERY_CAMERA}" posX="0" posY="0" posZ="0" angleX="8" angleY="0" angleZ="0" distance="-1000" zoom="1" panx="0" pany="-200" panz="0" is_3d="1"/>`;

// The folder name for a type: lowercase, words joined by dashes.
export function gallerySlug(type: string): string {
  return type.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
