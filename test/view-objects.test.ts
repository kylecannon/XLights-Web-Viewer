// src/core/view-objects.ts beyond what the xLights oracle checks
// (test/xlights-oracle.test.ts compares the geometry): the Terrain heights the
// viewer draws where xLights at the pin draws flat, the run-length height data
// against xLights' own test vectors, and what is noted or left out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadShowLayout } from '../src/core/show.ts';
import { programSteps, sceneImagePaths, sceneObjects, terrainHeights } from '../src/core/view-objects.ts';
import type { ImageState, LineDraw, TextureDraw, ViewDraw } from '../src/core/view-objects.ts';

const ORACLE_LAYOUT = join(import.meta.dirname, 'fixtures', 'xlights-oracle', 'layouts', 'view-objects.xml');
const PICTURE: ImageState = { kind: 'image', width: 8, height: 4 };

function layoutWith(viewObjects: string, is3d = true, networks?: string): ReturnType<typeof loadShowLayout> {
  return loadShowLayout(
    `<?xml version="1.0" encoding="UTF-8"?>
<xrgb><settings><LayoutMode3D value="${is3d ? 1 : 0}"/></settings><models/><view_objects>${viewObjects}</view_objects></xrgb>`,
    networks,
  );
}

// xLights' tests/unit/core/test_screenloc_terrain.cpp, on a 3 x 2 grid.
test('Terrain height data reads as xLights reads it', () => {
  const cases: [string, number[]][] = [
    ['3.000000,2.000000,0.000000,2.000000,5.000000,0.000000,3.000000', [0, 0, 5, 0, 0, 0]],
    ['3.000000,2.000000,1.000000,0.000000,4.000000,2.000000', [1, 0, 0, 0, 0, 2]],
    ['3,2,1.5,2.5', [1.5, 2.5, 0, 0, 0, 0]],
    ['3,2,0,100,7', [0, 0, 0, 0, 0, 0]],
    ['3,2,1,2,3,4,5,6,7,8', [1, 2, 3, 4, 5, 6]],
    ['3,2,7,0', [7, 0, 0, 0, 0, 0]],
    ['', [0, 0, 0, 0, 0, 0]],
  ];
  for (const [data, want] of cases) assert.deepEqual([...terrainHeights(data, 6)], want, data);
  // A fractional run of zeros counts up to the next whole number, as the float loop does.
  assert.deepEqual([...terrainHeights('3,2,0,1.5,9', 6)], [0, 0, 9, 0, 0, 0]);
});

test('Terrain is drawn with the heights the file stores; xLights at the pin draws it flat', () => {
  const layout = loadShowLayout(readFileSync(ORACLE_LAYOUT, 'utf8'));
  const image = (): ImageState => PICTURE;
  const flat = sceneObjects(layout, { image, flatTerrain: true }).objects.find((o) => o.name === 'Terrain Hills');
  const hills = sceneObjects(layout, { image }).objects.find((o) => o.name === 'Terrain Hills');
  assert.ok(flat && hills);
  // A 5 x 4 grid; its heights, scaled by ScaleY 2. RotateY moves nothing up or down.
  const heights = terrainHeights(layout.viewObjects.find((v) => v.name === 'Terrain Hills')?.element.attrs.PointData ?? '', 20);
  assert.deepEqual([...heights], [0, 0, 0, 12.5, -4, 0, 0, 0, 0, 0, 0, 30, 0, 0, 0, 0, 0, 0, 0, 0]);
  const gridFlat = flat.solid[0] as LineDraw;
  const gridHills = hills.solid[0] as LineDraw;
  // The first row's lines: points 0-1, 1-2, 2-3, 3-4.
  const rowPoints = [0, 1, 1, 2, 2, 3, 3, 4];
  rowPoints.forEach((p, v) => {
    assert.equal(gridHills.positions[v * 3], gridFlat.positions[v * 3]);
    assert.equal(gridHills.positions[v * 3 + 2], gridFlat.positions[v * 3 + 2]);
    assert.ok(Math.abs(gridHills.positions[v * 3 + 1] - gridFlat.positions[v * 3 + 1] - 2 * heights[p]) < 1e-4, `vertex ${v}`);
  });
  const texFlat = flat.transparent[0] as TextureDraw;
  const texHills = hills.transparent[0] as TextureDraw;
  assert.deepEqual(texHills.uvs, texFlat.uvs);
  assert.equal(texHills.alpha, 191);
  assert.notDeepEqual(texHills.positions, texFlat.positions);
});

test('nothing is drawn in a 2D layout, and nothing is noted', () => {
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

test('a controller object the house preview shows is noted, in 3D and in 2D', () => {
  const networks = `<?xml version="1.0" encoding="UTF-8"?>
<Networks>${['A', 'B', 'C']
    .map((n, i) => `<Controller Name="${n}" Type="Ethernet" IP="192.0.2.${i + 1}" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.${i + 1}" MaxChannels="512"/></Controller>`)
    .join('')}</Networks>`;
  const objects = [
    '<view_object DisplayAs="Controller" name="Controller: A" Controller=" A " Visibility="Always"/>',
    // Shown only in the layout editor.
    '<view_object DisplayAs="Controller" name="Controller: B" Controller="B" Visibility="LayoutPanel"/>',
    // Inactive: ControllerObject::Draw draws nothing.
    '<view_object DisplayAs="Controller" name="Controller: C" Controller="C" Visibility="Always" Active="0"/>',
    // An orphan: the networks hold no controller D.
    '<view_object DisplayAs="Controller" name="Controller: D" Controller="D" Visibility="Always"/>',
  ].join('');
  const want = { objects: [], notes: ['The controller object for "A" is not drawn: the viewer does not draw controller objects.'] };
  assert.deepEqual(sceneObjects(layoutWith(objects, true, networks)), want);
  assert.deepEqual(sceneObjects(layoutWith(objects, false, networks)), want);
  // No networks file: every one is an orphan.
  assert.deepEqual(sceneObjects(layoutWith(objects)), { objects: [], notes: [] });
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
