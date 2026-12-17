// The faithful look's model order (src/web/render/model-order.ts): the house
// preview's far-to-near sort on each model's centre, and where an Image or
// Label item goes among its program's lights. The keys are worked out here
// from the camera's matrices by hand (clip z, times 100, rounded), not
// through modelSortKeys' own arithmetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelSortKeys, newDrawPlan, planDraws, sortModels } from '../src/web/render/model-order.ts';
import type { ModelRuns } from '../src/web/render/model-order.ts';
import { cameraMatrices } from '../src/web/camera.ts';
import { mat4Multiply, mat4MulVec4 } from '../src/core/math.ts';
import type { LayoutCamera } from '../src/core/layout.ts';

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

// Draw order of the models for these centres and camera.
function drawOrder(pv: Float64Array, centres: number[][], flat = false): number[] {
  const n = centres.length;
  const keys = new Int32Array(n);
  modelSortKeys(pv, Float32Array.from(centres.flat()), n, flat, keys);
  const rank = Uint32Array.from({ length: n }, (_, i) => i);
  sortModels(keys, rank, n);
  return [...rank];
}

test('models are drawn far to near from the camera, from either side', () => {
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
  modelSortKeys(pv, Float32Array.from(centres.flat()), 3, false, keys);
  for (let m = 0; m < 3; m++) {
    const p = mat4MulVec4(pv, [centres[m][0], centres[m][1], centres[m][2], 1]);
    assert.equal(keys[m], Math.round(p[2] * 100), `model ${m}`);
  }
  assert.equal(keys[0], keys[1]);
  assert.deepEqual(drawOrder(pv, centres), [2, 0, 1]);
  // Listed the other way round, the tie keeps the new model order.
  assert.deepEqual(drawOrder(pv, [centres[1], centres[0], centres[2]]), [2, 0, 1]);
});

test('a 2D layout sorts on the centre z alone, as its orthographic view does', () => {
  // ModelPreview's 2D ProjViewMatrix leaves p.z = -z: the lowest z first,
  // whatever x and y, and the viewer's own 2D camera plays no part.
  const pv = projView(camera({}));
  const centres = [
    [0, 0, 5],
    [900, -400, -3],
    [-50, 20, 5],
    [0, 0, 0],
  ];
  assert.deepEqual(drawOrder(pv, centres, true), [1, 3, 0, 2]);
  const keys = new Int32Array(1);
  modelSortKeys(pv, Float32Array.of(0, 0, 0.125), 1, true, keys);
  assert.equal(keys[0], -13, 'std::round: -12.5 rounds away from zero');
});

test('sortModels reports whether the order moved', () => {
  const keys = Int32Array.of(5, 9, 9, 1);
  const rank = Uint32Array.of(0, 1, 2, 3);
  assert.equal(sortModels(keys, rank, 4), true);
  assert.deepEqual([...rank], [1, 2, 0, 3]);
  assert.equal(sortModels(keys, rank, 4), false);
  assert.deepEqual([...rank], [1, 2, 0, 3]);
});

// Four models: 0 solid lights (instances 0-1), 1 an Image (solid program),
// 2 blended circles (instances 2-4), 3 a Label (transparent program).
function scene(): { runs: ModelRuns; itemOf: Int32Array; itemProgram: Uint8Array } {
  return {
    runs: {
      from: [Uint32Array.of(0, 2, 2, 2), Uint32Array.of(2, 2, 2, 5)],
      to: [Uint32Array.of(2, 2, 2, 2), Uint32Array.of(2, 2, 5, 5)],
    },
    itemOf: Int32Array.of(-1, 0, -1, 1),
    itemProgram: Uint8Array.of(0, 1),
  };
}

test('planDraws puts each item at its model place among its program', () => {
  const { runs, itemOf, itemProgram } = scene();
  const src = Uint32Array.of(10, 11, 20, 21, 22);
  const dst = new Uint32Array(5);
  const plan = newDrawPlan(2);

  // Model order: the Image before the solid lights, the Label after the circles.
  planDraws(Uint32Array.of(1, 0, 2, 3), 4, runs, src, dst, itemOf, itemProgram, plan);
  assert.deepEqual([...dst], [10, 11, 20, 21, 22]);
  assert.deepEqual([plan.itemCount[0], plan.items[0][0], plan.at[0][0]], [1, 0, 0]);
  assert.deepEqual([plan.itemCount[1], plan.items[1][0], plan.at[1][0]], [1, 1, 5]);

  // Reversed: the Image after the solid lights, the Label before the circles.
  planDraws(Uint32Array.of(3, 2, 0, 1), 4, runs, src, dst, itemOf, itemProgram, plan);
  assert.deepEqual([plan.items[0][0], plan.at[0][0]], [0, 2]);
  assert.deepEqual([plan.items[1][0], plan.at[1][0]], [1, 2]);
});

test('planDraws lays the lights out in model order, each model keeping its own run', () => {
  // Two solid models (0: instances 0-2, 1: 3-4) and one blended (2: 5-6).
  const runs: ModelRuns = {
    from: [Uint32Array.of(0, 3, 5), Uint32Array.of(5, 5, 5)],
    to: [Uint32Array.of(3, 5, 5), Uint32Array.of(5, 5, 7)],
  };
  const src = Uint32Array.of(0, 1, 2, 3, 4, 5, 6);
  const dst = new Uint32Array(7);
  const plan = newDrawPlan(0);
  planDraws(Uint32Array.of(2, 1, 0), 3, runs, src, dst, new Int32Array(3).fill(-1), new Uint8Array(0), plan);
  assert.deepEqual([...dst], [3, 4, 0, 1, 2, 5, 6], 'the solid program first, whatever the model order');
  assert.deepEqual(plan.itemCount, [0, 0]);
});
