// The box the renderer grows round what it draws (src/web/render/extent.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Extent } from '../src/web/render/extent.ts';

test('extent: grows over points, a ball and a moved box, leaves out what is not finite, and clears', () => {
  const e = new Extent();
  assert.ok(e.empty);
  e.add(NaN, 0, 0);
  e.add(0, Infinity, 0);
  assert.ok(e.empty, 'nothing finite yet');
  e.addPoints([9, 9, 9, 1, 2, 3, -1, 5, 0, 8, 8, 8], 1, 2);
  assert.deepEqual([e.min, e.max], [[-1, 2, 0], [1, 5, 3]]);
  e.add(0, 3, 0, 4);
  assert.deepEqual([e.min, e.max], [[-4, -1, -4], [4, 7, 4]]);
  // A quarter turn about z, x to y, then 100 along x.
  e.clear();
  e.addBox({ min: [0, 0, 0], max: [10, 1, 2] }, [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 100, 0, 0, 1]);
  assert.deepEqual([e.min, e.max], [[99, 0, 0], [100, 10, 2]]);
  e.clear();
  assert.ok(e.empty);
});
