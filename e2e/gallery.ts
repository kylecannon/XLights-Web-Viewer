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
  dmxServoShape,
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
import { framedBox } from '../tools/png.ts';

export interface GalleryEntry {
  type: string; // the test's name and the baseline's file name
  shape: () => Shape;
  frame?: number[]; // the channels' bytes from the model's first; without it each node lights in its own colour
  files?: () => Record<string, Uint8Array>; // more files for the show folder, by name
  // Also drawn in the Cinematic look, against gallery-cinematic-<type>.png:
  // one state of each DMX type, whose shapes that look draws by its own path.
  cinematic?: true;
}

// Each picture has a red top-left quarter, so a baseline also pins which way
// up and which way round it is drawn: xLights puts the image's top-left at the
// box's top-left (DmxImage::Draw's drawTexture).
const SERVO_FILES = (): Record<string, Uint8Array> => ({
  'servo-base.png': framedBox(32, 32, [70, 80, 110], [240, 200, 40], [230, 30, 30]),
  'servo-arm.png': framedBox(64, 16, [40, 170, 230], [250, 250, 250], [230, 30, 30]),
});
const servo = (): Shape => dmxServoShape('servo-base.png', 'servo-arm.png', 180, [0, 200, 0], [380, 380, 380]);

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
  { type: 'DMX Servo rest', shape: servo, frame: [0, 1], files: SERVO_FILES },
  { type: 'DMX Servo turned', shape: servo, frame: [192, 0], files: SERVO_FILES, cinematic: true },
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
export const GALLERY_CAMERA_XML = `<Camera name="${GALLERY_CAMERA}" posX="0" posY="0" posZ="0" angleX="8" angleY="0" angleZ="0" distance="-1000" zoom="1" panx="0" pany="-200" panz="0" is_3d="1"/>`;

// The folder name for a type: lowercase, words joined by dashes.
export function gallerySlug(type: string): string {
  return type.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
