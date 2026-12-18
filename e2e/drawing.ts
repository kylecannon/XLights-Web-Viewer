// The drawing scenes (e2e/drawing.spec.ts): made-up shows of a few models
// each, set up so that one thing the house preview does shows on screen: the
// transparent program, the order models are drawn in, circle lights lying
// in their model's plane, and a Custom model's background image. Drawn in the
// xLights look from the gallery's camera, with one screenshot baseline per
// scene.
//
// Imported by e2e/shows.ts (which writes the folders) and by the spec (which
// lists the tests), so it holds the models only.

import { customShape, dmxGeneralShape, dmxMovingHeadShape, matrixShape, singleLineShape, starPath } from '../src/core/show-writer.ts';
import type { Shape } from '../src/core/show-writer.ts';

export interface SceneModel {
  name: string;
  shape: Shape;
  pixelSize: number;
  pixelStyle?: number;
  transparency?: number;
  active?: boolean; // default true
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

// The folder name for a scene: lowercase, words joined by dashes.
export function sceneSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
