// src/core/view-objects.ts beyond what the xLights oracle checks
// (test/xlights-oracle.test.ts compares the geometry): a Terrain drawn flat
// whatever heights its file stores, and what is noted or left out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadShowLayout } from '../src/core/show.ts';
import {
  CONTROLLER_LABEL_FONT,
  controllerLabelWanted,
  controllerMeshWanted,
  MAX_SCENE_VERTICES,
  programSteps,
  sceneImagePaths,
  sceneMeshDraws,
  sceneObjects,
} from '../src/core/view-objects.ts';
import type { ImageState, LineDraw, MeshDraw, TextDraw, TextureDraw, TriangleDraw, ViewDraw } from '../src/core/view-objects.ts';
import type { LabelFont } from '../src/core/label-text.ts';

const ORACLE_LAYOUT = join(import.meta.dirname, 'fixtures', 'xlights-oracle', 'layouts', 'view-objects.xml');
const PICTURE: ImageState = { kind: 'image', width: 8, height: 4 };

function layoutWith(viewObjects: string, is3d = true, networks?: string): ReturnType<typeof loadShowLayout> {
  return loadShowLayout(
    `<?xml version="1.0" encoding="UTF-8"?>
<xrgb><settings><LayoutMode3D value="${is3d ? 1 : 0}"/></settings><models/><view_objects>${viewObjects}</view_objects></xrgb>`,
    networks,
  );
}

test('Terrain is drawn flat whatever heights the file stores, as xLights at the pin draws it', () => {
  const layout = loadShowLayout(readFileSync(ORACLE_LAYOUT, 'utf8'));
  const hills = sceneObjects(layout, { image: (): ImageState => PICTURE }).objects.find((o) => o.name === 'Terrain Hills');
  assert.ok(hills);
  // The file stores heights (12.5, -4 and 30 among zeros); xLights' loader
  // sets them back to 0 (TerrainScreenLocation::Init).
  const stored = layout.viewObjects.find((v) => v.name === 'Terrain Hills')?.element.attrs.PointData ?? '';
  assert.match(stored, /12\.5/);
  // RotateY moves nothing up or down: every grid and picture vertex sits at
  // the terrain's own height.
  const grid = hills.solid[0] as LineDraw;
  const picture = hills.transparent[0] as TextureDraw;
  assert.equal(picture.alpha, 191);
  const ys = [grid.positions, picture.positions].flatMap((p) => [...p].filter((_, i) => i % 3 === 1));
  assert.ok(ys.length > 0);
  for (const y of ys) assert.ok(Math.abs(y - ys[0]) < 1e-4, `a vertex at height ${y}, the terrain at ${ys[0]}`);
});

test('no 3D-only object is drawn in a 2D layout, and nothing is noted', () => {
  const layout = layoutWith('<view_object DisplayAs="Gridlines" name="Grid"/><view_object DisplayAs="Image" name="Pic" Image="a.png"/>', false);
  assert.deepEqual(sceneObjects(layout, { image: () => PICTURE }), { objects: [], notes: [] });
  assert.deepEqual(sceneImagePaths(layout), []);
});

test('inactive objects are left out without a note', () => {
  const layout = layoutWith('<view_object DisplayAs="Gridlines" name="Grid" Active="0"/><view_object DisplayAs="Ruler" name="Rule" Active="0" X2="5"/>');
  assert.deepEqual(sceneObjects(layout), { objects: [], notes: [] });
});

test('a grid spacing xLights would loop on is noted and not drawn', () => {
  for (const spacing of ['0', '-5']) {
    const { objects, notes } = sceneObjects(layoutWith(`<view_object DisplayAs="Gridlines" name="Grid" GridLineSpacing="${spacing}"/>`));
    assert.deepEqual(objects, []);
    assert.deepEqual(notes, [`Gridlines "Grid" is not drawn: its line spacing is ${spacing}.`]);
  }
  const huge = sceneObjects(layoutWith('<view_object DisplayAs="Gridlines" name="Grid" GridLineSpacing="1" GridWidth="2000000" GridHeight="2000000"/>'));
  assert.deepEqual(huge.objects, []);
  assert.match(huge.notes[0], /^Gridlines "Grid" is not drawn: at line spacing 1 it would be /);
});

test('grids and terrains are limited together, and one left out is noted', () => {
  // 500 x 500 points: 998,000 vertices of lines and 1,494,006 of picture.
  const terrain = (name: string): string => `<view_object DisplayAs="Terrain" name="${name}" Image="a.png" TerrianLineSpacing="2" TerrianWidth="999" TerrianDepth="999"/>`;
  const grid = (name: string, spacing: number): string => `<view_object DisplayAs="Gridlines" name="${name}" GridLineSpacing="${spacing}" GridWidth="1000000" GridHeight="1000000"/>`;
  const layout = layoutWith([terrain('A'), terrain('B'), terrain('C'), terrain('D'), terrain('E'), grid('F Fine', 4), grid('G Coarse', 5000)].join(''));
  const { objects, notes } = sceneObjects(layout, { image: () => PICTURE });
  assert.deepEqual(objects.map((o) => o.name), ['A', 'B', 'C', 'D', 'G Coarse'], 'a small one after the limit still draws');
  assert.deepEqual(notes, [
    'Terrain "E" is not drawn: with the grids and terrains before it that would be 12,460,030 vertices, and the viewer draws at most 10,000,000.',
    'Gridlines "F Fine" is not drawn: with the grids and terrains before it that would be 10,968,032 vertices, and the viewer draws at most 10,000,000.',
  ]);
  const total = objects.flatMap((o) => [...o.solid, ...o.transparent]).reduce((n, d) => n + d.positions.length / 3, 0);
  assert.ok(total <= MAX_SCENE_VERTICES, `${total}`);
  // The largest terrain xLights keeps, 1000 x 1000 points with its picture, still draws when it is alone.
  assert.ok(4 * 1000 * 999 + 6 * 999 * 999 <= MAX_SCENE_VERTICES);
});

test('pictures: one not among the files, one that does not decode, and none named', () => {
  const layout = layoutWith(
    [
      '<view_object DisplayAs="Image" name="Away" Image="C:\\Users\\someone\\pics\\away.jpg"/>',
      '<view_object DisplayAs="Image" name="Broken" Image="broken.png" ScaleX="10" ScaleY="10"/>',
      '<view_object DisplayAs="Image" name="Unset"/>',
      '<view_object DisplayAs="Terrain" name="Ground" Image="away.jpg" TerrianWidth="100" TerrianDepth="100"/>',
      '<view_object DisplayAs="Terrain" name="Ground Broken" Image="broken.png" TerrianWidth="100" TerrianDepth="100"/>',
      '<view_object DisplayAs="Terrain" name="Ground Hidden" Image="hidden.png" HideImage="1" TerrianWidth="100" TerrianDepth="100"/>',
    ].join(''),
  );
  assert.deepEqual(sceneImagePaths(layout).sort(), ['C:\\Users\\someone\\pics\\away.jpg', 'away.jpg', 'broken.png'].sort());
  const image = (p: string): ImageState => (p === 'broken.png' ? { kind: 'none' } : { kind: 'unknown' });
  const { objects, notes } = sceneObjects(layout, { image });
  assert.deepEqual(
    objects.map((o) => [o.name, o.solid.map((d) => d.kind), o.transparent.map((d) => d.kind)]),
    [
      ['Broken', ['lines'], []],
      ['Ground', ['lines'], []],
      ['Ground Broken', ['lines'], []],
      ['Ground Hidden', ['lines'], []],
      ['Unset', ['lines'], []],
    ],
  );
  // The red box with its diagonals: 6 lines, at ScaleX/Y times the 1 x 1 xLights starts with.
  const box = objects[0].solid[0] as LineDraw;
  assert.equal(box.positions.length / 3, 12);
  assert.deepEqual([...box.colours.subarray(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...box.positions.subarray(0, 3)], [-5, -5, 0]);
  assert.deepEqual(notes, [
    'Image "Away" is not drawn: its picture away.jpg is not among the show\'s files.',
    'Image "Broken" is drawn as a red box: its picture broken.png could not be read.',
    'Terrain "Ground" is drawn without its picture: away.jpg is not among the show\'s files.',
    'Terrain "Ground Broken" is drawn without its picture: broken.png could not be read.',
  ]);
});

const CONTROLLER_NETWORKS = `<?xml version="1.0" encoding="UTF-8"?>
<Networks>${['A', 'B', 'C']
  .map((n, i) => `<Controller Name="${n}" Type="Ethernet" IP="192.0.2.${i + 1}" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.${i + 1}" MaxChannels="512"/></Controller>`)
  .join('')}</Networks>`;

const FONT_20 = (
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'src', 'web', 'label-fonts', 'label-font-metrics.json'), 'utf8')) as { fonts: LabelFont[] }
).fonts.find((f) => f.size === CONTROLLER_LABEL_FONT);

test('a controller object is drawn when the house preview shows it, in 3D and in 2D, and named for its controller', () => {
  const objects = [
    // Named otherwise in the file: xLights names it for its controller.
    '<view_object DisplayAs="Controller" name="Box" Controller=" A " Visibility="Always"/>',
    // Shown only in the layout editor.
    '<view_object DisplayAs="Controller" name="Controller: B" Controller="B" Visibility="LayoutPanel"/>',
    // Inactive: ControllerObject::Draw draws nothing.
    '<view_object DisplayAs="Controller" name="Controller: C" Controller="C" Visibility="Always" Active="0"/>',
    // An orphan: the networks hold no controller D.
    '<view_object DisplayAs="Controller" name="Controller: D" Controller="D" Visibility="Always"/>',
  ].join('');
  const l3 = layoutWith(objects, true, CONTROLLER_NETWORKS);
  assert.deepEqual(
    l3.viewObjects.map((v) => v.name),
    ['Controller:  A ', 'Controller: B', 'Controller: C', 'Controller: D'],
  );
  const s3 = sceneObjects(l3);
  assert.deepEqual(s3.notes, []);
  assert.deepEqual(
    s3.objects.map((o) => [o.name, o.solid.map((d) => d.kind), o.transparent.length]),
    [['Controller:  A ', ['mesh', 'triangles'], 0]],
  );
  assert.equal(controllerMeshWanted(l3), true);
  const s2 = sceneObjects(layoutWith(objects, false, CONTROLLER_NETWORKS));
  // 2D: the flat body, its outline and the LED, all at z = 0.
  assert.deepEqual(
    s2.objects.map((o) => [o.name, o.solid.map((d) => d.kind)]),
    [['Controller:  A ', ['triangles', 'lines', 'triangles']]],
  );
  for (const d of s2.objects[0].solid) if (d.kind === 'lines' || d.kind === 'triangles') for (let k = 2; k < d.positions.length; k += 3) assert.equal(d.positions[k], 0);
  assert.equal(controllerMeshWanted(layoutWith(objects, false, CONTROLLER_NETWORKS)), false);
  // No networks file: every one is an orphan.
  assert.deepEqual(sceneObjects(layoutWith(objects)), { objects: [], notes: [] });
  // Two on one controller: the later replaces the earlier, as ViewObjectManager::AddViewObject does.
  const twice = layoutWith(
    '<view_object DisplayAs="Controller" name="One" Controller="A" Visibility="Always"/><view_object DisplayAs="Controller" name="Two" Controller="A" Visibility="Off"/>',
    true,
    CONTROLLER_NETWORKS,
  );
  assert.deepEqual(twice.viewObjects.length, 1);
  assert.deepEqual(sceneObjects(twice).objects, []);
});

test('a controller object without its mesh draws xLights\' fallback box, and without its font no label', () => {
  const layout = layoutWith('<view_object DisplayAs="Controller" name="x" Controller="A" Visibility="Always" ShowLabel="1"/>', true, CONTROLLER_NETWORKS);
  assert.equal(controllerLabelWanted(layout), true);
  const s = sceneObjects(layout, { controllerMesh: false });
  assert.deepEqual(s.notes, ['The controller object for "A" is drawn as a plain box: the enclosure mesh could not be loaded.']);
  const [box, led] = s.objects[0].solid as TriangleDraw[];
  assert.equal(box.positions.length / 3, 36);
  // Each face shaded from the status grey (96, 96, 104): front 1.0, back
  // 0.55, left and right 0.75, top 0.9, bottom 0.45.
  const faceColours = [0, 6, 12, 18, 24, 30].map((v) => [...box.colours.subarray(v * 4, v * 4 + 4)]);
  assert.deepEqual(faceColours, [
    [96, 96, 104, 255],
    [53, 53, 57, 255],
    [72, 72, 78, 255],
    [72, 72, 78, 255],
    [86, 86, 94, 255],
    [43, 43, 47, 255],
  ]);
  assert.equal(led.positions.length / 3, 6);
  // The label waits for its font; given it, it is drawn.
  assert.equal(s.objects[0].solid.length, 2);
  const withFont = sceneObjects(layout, { labelFont: FONT_20 });
  assert.deepEqual(withFont.objects[0].solid.map((d) => d.kind), ['mesh', 'triangles', 'text']);
  assert.deepEqual(
    sceneObjects(layout).notes,
    ['The controller object for "A" is drawn without its label: the font could not be loaded.'],
  );
});

test('absurd controller object values are bounded: a huge name, LabelSize and placement', () => {
  const name = 'N'.repeat(700_000);
  const networks = `<Networks><Controller Name="${name}" Type="Ethernet" IP="192.0.2.9" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.9" MaxChannels="512"/></Controller></Networks>`;
  const layout = layoutWith(
    `<view_object DisplayAs="Controller" name="x" Controller="${name}" Visibility="Always" ShowLabel="1" LabelSize="2000000000" WorldPosX="1e39" ScaleX="-1e39" RotateY="1e39"/>`,
    true,
    networks,
  );
  const s = sceneObjects(layout, { labelFont: FONT_20 });
  // 700,000 glyphs would be 4.2 million vertices: past MAX_OBJECT_VERTICES, the label is left out.
  assert.equal(s.notes.length, 1);
  assert.match(s.notes[0], /is drawn without its label: its name is 700,000 characters long\.$/);
  assert.deepEqual(s.objects[0].solid.map((d) => d.kind), ['mesh', 'triangles']);
  // Init clears the infinite position and the negative scale; the mesh's
  // angle past 180 is cleared too.
  const mesh = s.objects[0].solid[0] as MeshDraw;
  assert.ok(Array.from(mesh.matrix).every(Number.isFinite));
  // A LabelSize past 400 is 400: the same label as at 400.
  const big = (size: string): Float32Array =>
    (sceneObjects(layoutWith(`<view_object DisplayAs="Controller" name="x" Controller="A" Visibility="Always" ShowLabel="1" LabelSize="${size}"/>`, true, CONTROLLER_NETWORKS), { labelFont: FONT_20 }).objects[0].solid[2] as TextDraw).positions;
  assert.deepEqual(big('2000000000'), big('400'));
  assert.deepEqual(big('-5'), big('25'));
});

test('a controller object\'s enclosure is slotted in the solid program by its name, before its LED', () => {
  const layout = layoutWith(
    '<view_object DisplayAs="Controller" name="x" Controller="B" Visibility="Always"/><view_object DisplayAs="Ruler" name="Z Ruler" X2="10"/>',
    true,
    CONTROLLER_NETWORKS,
  );
  const { objects } = sceneObjects(layout);
  assert.deepEqual(sceneMeshDraws(objects).map((d) => d.name), ['Controller: B']);
  const steps = programSteps(objects, (name) => (name === 'Controller: B' ? 3 : -1), (d) => d);
  assert.deepEqual(steps.solid.map((d) => d.kind), ['mesh', 'triangles']);
  assert.deepEqual(steps.solid[0], { kind: 'mesh', mesh: 3 });
  assert.deepEqual(steps.transparent.map((d) => d.kind), ['lines']);
  assert.equal(steps.others, 2);
  // Not built: left out.
  assert.deepEqual(programSteps(objects, () => -1, (d) => d).solid.map((d) => d.kind), ['triangles']);
});

test('the programs hold every draw in name order, each mesh in its place in both', () => {
  const layout = layoutWith(
    [
      '<view_object DisplayAs="Gridlines" name="A Grid" GridWidth="100" GridHeight="100"/>',
      '<view_object DisplayAs="Ruler" name="B Ruler" X2="10"/>',
      '<view_object DisplayAs="Mesh" name="House" ObjFile="house.obj"/>',
      '<view_object DisplayAs="Mesh" name="Shed" ObjFile="shed.obj"/>',
      '<view_object DisplayAs="Image" name="M Picture" Image="m.png" Transparency="40"/>',
      '<view_object DisplayAs="Gridlines" name="N Grid" GridWidth="100" GridHeight="100"/>',
      '<view_object DisplayAs="Image" name="Z Picture" Image="z.png"/>',
    ].join(''),
  );
  const { objects } = sceneObjects(layout, { image: () => PICTURE });
  const draw = (name: string, program: 'solid' | 'transparent'): ViewDraw => {
    const d = objects.find((o) => o.name === name)?.[program][0];
    assert.ok(d, `${name} ${program}`);
    return d;
  };
  // The shed was not built; Z Picture's draw is left out by the caller.
  const steps = programSteps(
    objects,
    (name) => ['Barn', 'House'].indexOf(name),
    (d) => (d.kind === 'texture' && d.image === 'z.png' ? null : d),
  );
  assert.deepEqual(steps.solid, [draw('A Grid', 'solid'), { kind: 'mesh', mesh: 1 }, draw('N Grid', 'solid')]);
  assert.deepEqual(steps.transparent, [draw('B Ruler', 'transparent'), { kind: 'mesh', mesh: 1 }, draw('M Picture', 'transparent')]);
  assert.equal(steps.others, 5);
});

test('Terrain offsets and Image alpha truncate as xLights computes them', () => {
  const layout = layoutWith(
    [
      // (4 - 1) * 25 / 2 in ints is 37, not 37.5; (2 - 1) * 25 / 2 is 12.
      '<view_object DisplayAs="Terrain" name="Odd" HideImage="1" TerrianLineSpacing="25" TerrianWidth="75" TerrianDepth="25"/>',
      // (100 - 33) * 255 / 100 = 170.85, stored as 170.
      '<view_object DisplayAs="Image" name="Third" Image="p.png" Transparency="33"/>',
    ].join(''),
  );
  const { objects } = sceneObjects(layout, { image: () => PICTURE });
  const grid = objects.find((o) => o.name === 'Odd')?.solid[0] as LineDraw;
  const xs = new Set<number>();
  const zs = new Set<number>();
  for (let v = 0; v < grid.positions.length / 3; v++) {
    xs.add(grid.positions[v * 3]);
    zs.add(grid.positions[v * 3 + 2]);
  }
  assert.deepEqual([...xs].sort((a, b) => a - b), [-37, -12, 13, 38]);
  assert.deepEqual([...zs].sort((a, b) => a - b), [-12, 13]);
  assert.equal((objects.find((o) => o.name === 'Third')?.transparent[0] as TextureDraw).alpha, 170);
});

test('a mesh is listed in its place with no steps of its own', () => {
  const layout = layoutWith('<view_object DisplayAs="Mesh" name="House" ObjFile="house.obj"/><view_object DisplayAs="Ruler" name="A Ruler" X2="10"/>');
  assert.deepEqual(
    sceneObjects(layout).objects.map((o) => [o.name, o.displayAs, o.solid.length, o.transparent.length]),
    [
      ['A Ruler', 'Ruler', 0, 1],
      ['House', 'Mesh', 0, 0],
    ],
  );
});
