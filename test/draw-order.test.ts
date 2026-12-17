// src/core/draw-order.ts: which program draws a model, the order the house
// preview draws models in, and the shape of a circle light. The oracle test
// (test/xlights-oracle.test.ts) checks programs and circle triangles against
// xLights; these check the order, which it does not dump, and the batch that
// buildShow hands the renderer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { circleSegments, circleTriangles, drawsTransparent, modelDrawOrder, modelSortKeys } from '../src/core/draw-order.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { mat4Multiply, mat4Perspective, mat4Translate, mat4Identity, radians } from '../src/core/math.ts';

test('the transparent program takes blended circles and any transparency, and nothing else', () => {
  const m = (pixelStyle: number, transparency = 0, blackTransparency = 0) => ({ pixelStyle, transparency, blackTransparency });
  assert.equal(drawsTransparent(m(0)), false);
  assert.equal(drawsTransparent(m(1)), false);
  assert.equal(drawsTransparent(m(2)), false);
  assert.equal(drawsTransparent(m(3)), true);
  assert.equal(drawsTransparent(m(0, 1)), true);
  assert.equal(drawsTransparent(m(1, 0, 40)), true);
});

test('models draw from the largest key down, ties in batch order', () => {
  const out = new Uint32Array(5);
  modelDrawOrder(Int32Array.from([3, 7, 3, -2, 7]), out);
  assert.deepEqual([...out], [1, 4, 0, 2, 3]);
});

test('with ranks, ties go in rank order: the preview list, inactive models included', () => {
  const out = new Uint32Array(4);
  // slot 3 is an inactive model's background, listed between slots 0 and 1
  modelDrawOrder(Int32Array.from([0, 0, 5, 0]), out, Uint32Array.from([0, 2, 3, 1]));
  assert.deepEqual([...out], [2, 0, 3, 1]);
});

test('in 2D the key is minus 100 times the centre z, rounded half away from zero', () => {
  const keys = new Int32Array(4);
  modelSortKeys(Float32Array.from([0, 0, 0.125, 9, 9, -0.125, 0, 0, 1, 5, 5, 0.005]), null, keys);
  // -12.5 rounds to -13 and 12.5 to 13 (std::round), -0.5 to -1
  assert.deepEqual([...keys], [-13, 13, -100, -1]);
  const order = new Uint32Array(4);
  modelDrawOrder(keys, order);
  assert.deepEqual([...order], [1, 3, 0, 2]); // most negative z first
});

test('in 3D the farther centre has the larger key and draws first', () => {
  const proj = mat4Perspective(radians(45), 16 / 9, 1, 200000);
  const view = mat4Translate(mat4Identity(), [0, -200, -1000]);
  const pv = mat4Multiply(proj, view);
  const keys = new Int32Array(3);
  // near (z = 150), far (z = -150), and one off to the side as far as the near one
  modelSortKeys(Float32Array.from([0, 200, 150, 20, 220, -150, 400, 200, 150]), pv, keys);
  assert.ok(keys[1] > keys[0], `far ${keys[1]} > near ${keys[0]}`);
  // z through the projection is set by eye depth alone, so the side model ties with the near one
  assert.equal(keys[2], keys[0]);
  const order = new Uint32Array(3);
  modelDrawOrder(keys, order);
  assert.deepEqual([...order], [1, 0, 2]);
});

test('a circle light has max(16, PixelSize) triangles round its position, in the plane of its axes', () => {
  assert.equal(circleSegments(4), 16);
  assert.equal(circleSegments(20.7), 20);
  const t = circleTriangles([10, 20, 30], 20, [0.5, 0, 0], [0, 0, 0.5]);
  assert.equal(t.length, 20 * 9);
  // the first rim vertex is on the u axis, radius PixelSize / 2 here; every centre vertex is the light
  assert.deepEqual(t.slice(0, 3), [20, 20, 30]);
  for (let k = 0; k < 20; k++) assert.deepEqual(t.slice(k * 9 + 6, k * 9 + 9), [10, 20, 30]);
  for (let k = 0; k < t.length; k += 3) assert.ok(Math.abs(t[k + 1] - 20) < 1e-9, 'every vertex stays in the y = 20 plane');
});

test('buildShow gives the renderer each model centre, program and disc axes, z dropped from a 2D disc', () => {
  const layout = (mode: number) =>
    loadShowLayout(
      `<xrgb><models type="rgb_effects">` +
        `<model name="Glow" DisplayAs="Single Line" StringType="RGB Nodes" Antialias="3" PixelSize="10" NumStrings="1" NodesPerString="4" StartChannel="1" WorldPosX="0" WorldPosY="0" WorldPosZ="5" X2="100" Y2="0" Z2="100" LayoutGroup="Default"/>` +
        `<model name="Plain" DisplayAs="Single Line" StringType="RGB Nodes" Antialias="0" PixelSize="10" NumStrings="1" NodesPerString="4" StartChannel="13" WorldPosX="0" WorldPosY="50" WorldPosZ="0" X2="100" Y2="0" Z2="0" LayoutGroup="Default"/>` +
        `<model name="Faded" DisplayAs="Single Line" StringType="RGB Nodes" Antialias="1" BlackTransparency="20" PixelSize="10" NumStrings="1" NodesPerString="4" StartChannel="25" WorldPosX="0" WorldPosY="90" WorldPosZ="0" X2="100" Y2="0" Z2="0" LayoutGroup="Default"/>` +
        `</models><settings><LayoutMode3D value="${mode}"/></settings></xrgb>`,
    );
  for (const mode of [1, 0]) {
    const show = buildShow(layout(mode), { storedOffset: (c) => c });
    const px = show.pixels;
    assert.deepEqual(
      show.models.map((m) => m.name),
      ['Faded', 'Glow', 'Plain'],
    );
    assert.deepEqual([...px.modelTransparent], [1, 1, 0]);
    assert.deepEqual([...px.modelCentre.subarray(3, 6)], [50, 0, 55], 'the centre keeps z in 2D too');
    const disc = px.modelDisc.subarray(6, 12);
    if (mode === 1) assert.ok(disc[2] !== 0, 'a line running into the scene tilts its discs in 3D');
    else assert.equal(disc[2], 0, 'a 2D disc has no z');
  }
});
