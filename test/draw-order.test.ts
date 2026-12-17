// src/core/draw-order.ts: which program draws a model, the order the house
// preview draws models in, and the shape of a circle light. The oracle test
// (test/xlights-oracle.test.ts) checks programs and circle triangles against
// xLights; these check the order, which it does not dump, and the batch that
// buildShow hands the renderer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  circleSegments,
  circleTriangles,
  drawPart,
  drawsTransparent,
  modelDrawOrder,
  modelSortKeys,
  planProgram,
  PART_BACKGROUND,
  PART_CIRCLES,
  PART_ITEM,
  PART_POINTS,
  PART_SHAPES,
} from '../src/core/draw-order.ts';
import type { DrawPart } from '../src/core/draw-order.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { mat4Multiply, mat4MulVec4, mat4Perspective, mat4Translate, mat4Identity, radians } from '../src/core/math.ts';
import { cameraMatrices } from '../src/web/camera.ts';
import type { LayoutCamera } from '../src/core/layout.ts';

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

// The order through the viewer's own camera (src/web/camera.ts). The keys are
// worked out here by hand (clip z, times 100, rounded), not through
// modelSortKeys' own arithmetic.
function camera(over: Partial<LayoutCamera>): LayoutCamera {
  return {
    name: 'test',
    is3d: true,
    posX: 0,
    posY: 0,
    posZ: 0,
    angleX: 0,
    angleY: 0,
    angleZ: 0,
    distance: -1000,
    zoom: 1,
    panX: 0,
    panY: 0,
    panZ: 0,
    ...over,
  };
}

function projView(cam: LayoutCamera): Float64Array {
  const { view, proj } = cameraMatrices(cam, 1280, 720);
  return mat4Multiply(proj, view);
}

// Draw order of the models for these centres; pv null in 2D.
function drawOrder(pv: Float64Array | null, centres: number[][]): number[] {
  const keys = new Int32Array(centres.length);
  modelSortKeys(Float32Array.from(centres.flat()), pv, keys);
  const order = new Uint32Array(centres.length);
  modelDrawOrder(keys, order);
  return [...order];
}

test('through the viewer camera, models draw far to near from either side', () => {
  // Layout order: near, middle, far for a camera on +z looking at -z.
  const centres = [
    [0, 0, 200],
    [0, 0, 0],
    [0, 0, -200],
  ];
  assert.deepEqual(drawOrder(projView(camera({})), centres), [2, 1, 0]);
  // Turned round (angleY 180): the camera is on -z, so the order flips.
  assert.deepEqual(drawOrder(projView(camera({ angleY: 180 })), centres), [0, 1, 2]);
});

test('the key is clip z times 100, rounded; equal keys keep model order', () => {
  const pv = projView(camera({ angleX: 8 }));
  const centres = [
    [10, 50, 0],
    [-30, 50, 0.001], // within 1/100 of the first in clip z: the same key
    [0, 0, -5],
  ];
  const keys = new Int32Array(3);
  modelSortKeys(Float32Array.from(centres.flat()), pv, keys);
  for (let m = 0; m < 3; m++) {
    const p = mat4MulVec4(pv, [centres[m][0], centres[m][1], centres[m][2], 1]);
    assert.equal(keys[m], Math.round(p[2] * 100), `model ${m}`);
  }
  assert.equal(keys[0], keys[1]);
  assert.deepEqual(drawOrder(pv, centres), [2, 0, 1]);
  // Listed the other way round, the tie keeps the new model order.
  assert.deepEqual(drawOrder(pv, [centres[1], centres[0], centres[2]]), [2, 0, 1]);
});

test('a 2D layout sorts on the centre z alone, whatever x and y', () => {
  const centres = [
    [0, 0, 5],
    [900, -400, -3],
    [-50, 20, 5],
    [0, 0, 0],
  ];
  assert.deepEqual(drawOrder(null, centres), [1, 3, 0, 2]);
});

test('modelDrawOrder reports whether the order moved, and leaves a sorted order alone', () => {
  const keys = Int32Array.of(5, 9, 9, 1);
  const order = Uint32Array.of(0, 1, 2, 3);
  assert.equal(modelDrawOrder(keys, order), true);
  assert.deepEqual([...order], [1, 2, 0, 3]);
  assert.equal(modelDrawOrder(keys, order), false);
  assert.deepEqual([...order], [1, 2, 0, 3]);
  // A stale order with an index out of range is sorted again.
  const stale = Uint32Array.of(7, 1, 2, 3);
  assert.equal(modelDrawOrder(keys, stale), true);
  assert.deepEqual([...stale], [1, 2, 0, 3]);
});

// What planProgram wrote, as [kind, index, from, to] rows.
function plan(order: number[], parts: DrawPart[][]): number[][] {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = Array.from({ length: total }, () => drawPart(PART_POINTS, 0));
  const k = planProgram(order, order.length, parts, out);
  return out.slice(0, k).map((p) => [p.kind, p.index, p.from, p.to]);
}

// Four models in the solid program: 0 points (instances 0-2), 1 an Image
// (item 0), 2 circles (instances 2-5), 3 points (instances 5-7).
function solidScene(): DrawPart[][] {
  return [
    [drawPart(PART_POINTS, 0, 0, 2)],
    [drawPart(PART_ITEM, 0)],
    [drawPart(PART_CIRCLES, 1, 2, 5)],
    [drawPart(PART_POINTS, 2, 5, 7)],
  ];
}

test('planProgram puts an Image or Label at its model place among the lights', () => {
  assert.deepEqual(plan([1, 0, 2, 3], solidScene()), [
    [PART_ITEM, 0, 0, 0],
    [PART_POINTS, 0, 0, 2],
    [PART_CIRCLES, 1, 2, 5],
    [PART_POINTS, 2, 5, 7],
  ]);
  assert.deepEqual(plan([3, 2, 0, 1], solidScene()), [
    [PART_POINTS, 2, 5, 7],
    [PART_CIRCLES, 1, 2, 5],
    [PART_POINTS, 0, 0, 2],
    [PART_ITEM, 0, 0, 0],
  ]);
});

test('planProgram joins point runs that follow on, and splits them round anything between', () => {
  const parts = [[drawPart(PART_POINTS, 0, 0, 3)], [drawPart(PART_POINTS, 1, 3, 5)], [drawPart(PART_ITEM, 0)], [drawPart(PART_POINTS, 2, 5, 7)]];
  // In instance order: one draw for 0 and 1, the item, then 2.
  assert.deepEqual(plan([0, 1, 2, 3], parts), [
    [PART_POINTS, 0, 0, 5],
    [PART_ITEM, 0, 0, 0],
    [PART_POINTS, 2, 5, 7],
  ]);
  // 1 before 0, and 3 after 0, do not follow on in the buffer: three draws.
  assert.deepEqual(plan([1, 0, 3, 2], parts), [
    [PART_POINTS, 1, 3, 5],
    [PART_POINTS, 0, 0, 3],
    [PART_POINTS, 2, 5, 7],
    [PART_ITEM, 0, 0, 0],
  ]);
});

test('planProgram reuses its entries and leaves the parts it read alone', () => {
  const parts = [[drawPart(PART_POINTS, 0, 0, 3)], [drawPart(PART_POINTS, 1, 3, 5)]];
  const out = [drawPart(PART_POINTS, 0), drawPart(PART_POINTS, 0)];
  const first = out[0];
  assert.equal(planProgram([0, 1], 2, parts, out), 1);
  assert.equal(out[0], first);
  assert.deepEqual([first.from, first.to], [0, 5]);
  assert.equal(planProgram([1, 0], 2, parts, out), 2);
  assert.deepEqual([out[0].from, out[0].to, out[1].from, out[1].to], [3, 5, 0, 3]);
  assert.deepEqual([parts[0][0].to, parts[1][0].from], [3, 3], 'the parts are copied, never joined in place');
});

test('planProgram: a Custom background before its lights, an inactive one in its own slot, DMX shapes in model order', () => {
  // Slot 0: a Custom model, background 0 then its points. Slot 1: a DMX
  // model's shapes. Slot 2: an inactive Custom model's background 1 alone.
  // Slot 3: points.
  const parts = [
    [drawPart(PART_BACKGROUND, 0), drawPart(PART_POINTS, 0, 0, 4)],
    [drawPart(PART_SHAPES, 1)],
    [drawPart(PART_BACKGROUND, 1)],
    [drawPart(PART_POINTS, 1, 4, 6)],
  ];
  assert.deepEqual(plan([2, 1, 0, 3], parts), [
    [PART_BACKGROUND, 1, 0, 0],
    [PART_SHAPES, 1, 0, 0],
    [PART_BACKGROUND, 0, 0, 0],
    [PART_POINTS, 0, 0, 6],
  ]);
  assert.deepEqual(plan([3, 0, 2, 1], parts), [
    [PART_POINTS, 1, 4, 6],
    [PART_BACKGROUND, 0, 0, 0],
    [PART_POINTS, 0, 0, 4],
    [PART_BACKGROUND, 1, 0, 0],
    [PART_SHAPES, 1, 0, 0],
  ]);
});
