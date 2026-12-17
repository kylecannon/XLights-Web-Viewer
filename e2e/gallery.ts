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
}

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
export const GALLERY_CAMERA_XML = galleryCameraXml(GALLERY_CAMERA, 0);

// The gallery's camera under another name, turned about the frame's
// vertical axis by angleY degrees (180 looks from behind).
export function galleryCameraXml(name: string, angleY: number): string {
  return `<Camera name="${name}" posX="0" posY="0" posZ="0" angleX="8" angleY="${angleY}" angleZ="0" distance="-1000" zoom="1" panx="0" pany="-200" panz="0" is_3d="1"/>`;
}

// The folder name for a type: lowercase, words joined by dashes.
export function gallerySlug(type: string): string {
  return type.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
