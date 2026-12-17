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
export const GALLERY_CAMERA_XML = `<Camera name="${GALLERY_CAMERA}" posX="0" posY="0" posZ="0" angleX="8" angleY="0" angleZ="0" distance="-1000" zoom="1" panx="0" pany="-200" panz="0" is_3d="1"/>`;

// The view-object show (e2e/shows.ts writeSceneShow; its test in
// e2e/gallery.spec.ts): one Single Line among every view object type the
// viewer draws, seen from above and in front. A mesh cube with one
// translucent face, named to draw between the grids and the pictures; two Gridlines
// (xLights' default ground grid, and an upright one with axis lines, a
// colour and the front arrow), a faded and a solid Image, a Terrain with
// heights, its picture and a coloured grid, and a Ruler. The pictures'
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

// The folder name for a type: lowercase, words joined by dashes.
export function gallerySlug(type: string): string {
  return type.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
