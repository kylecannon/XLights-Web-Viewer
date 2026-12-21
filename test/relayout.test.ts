// When the xLights look lays its lights out again in the GPU's buffers
// (src/web/renderer.ts relayInstances). The layout follows the order the
// models are drawn in, so that neighbours join into one draw, and writing it
// costs about 30 bytes a light: a camera turned slowly, with frames between
// its steps, must not write it at every step. Whatever the layout, the models
// draw in the preview's order.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { modelDrawOrder, modelSortKeys } from '../src/core/draw-order.ts';
import { mat4Multiply } from '../src/core/math.ts';
import { cameraChoices, projectionMatrix, viewMatrix } from '../src/web/camera.ts';
import type { PixelBatch } from '../src/web/renderer.ts';
import { Renderer } from '../src/web/renderer.ts';

const MODELS = 400;
const HALF = MODELS * 5; // half the yard's width
const LIGHTS = 5; // per model
const FRAME = 1000 / 60;

// Square lights in models spread through a yard: each model's lights sit at
// its centre, x telling which model a light is of.
function batch(): PixelBatch {
  const n = MODELS * LIGHTS;
  const b = {
    positions: new Float32Array(n * 3),
    nodeIndex: Uint32Array.from({ length: n }, (_, i) => i),
    sizePx: new Float32Array(n).fill(2),
    style: new Uint8Array(n),
    nodeCount: n,
    modelStart: Uint32Array.from({ length: MODELS }, (_, m) => m * LIGHTS),
    modelCentre: new Float32Array(MODELS * 3),
  };
  for (let m = 0; m < MODELS; m++) {
    const at = [m * 10 - HALF, 50, ((m * 157) % MODELS) * 1.2 - 240];
    b.modelCentre.set(at, m * 3);
    for (let i = 0; i < LIGHTS; i++) b.positions.set(at, (m * LIGHTS + i) * 3);
  }
  return b;
}

// A WebGL2 stand-in that keeps the position buffer as last written, and per
// frame the models drawn, in order, and how many draws and writes it took.
function recorder(): { canvas: HTMLCanvasElement; frame: { models: number[]; draws: number; writes: number } } {
  const frame = { models: [] as number[], draws: 0, writes: 0 };
  let bound: object | null = null;
  const data = new Map<object, ArrayLike<number>>();
  let first = 0;
  let from: object | null = null;
  const gl: unknown = new Proxy({} as Record<string, unknown>, {
    get(_t, prop) {
      if (typeof prop !== 'string') return undefined;
      if (/^[A-Z0-9_]+$/.test(prop)) return prop;
      if (prop === 'drawingBufferWidth' || prop === 'drawingBufferHeight') return 800;
      return (...a: unknown[]) => {
        if (prop === 'bindBuffer') bound = a[1] as object;
        if (prop === 'bufferData' && bound) {
          if (a[2] === 'DYNAMIC_DRAW') frame.writes++;
          data.set(bound, a[1] as ArrayLike<number>);
        }
        if (prop === 'vertexAttribPointer' && a[0] === 1) {
          from = bound;
          first = (a[5] as number) / 12;
        }
        if (prop === 'drawArraysInstanced') {
          frame.draws++;
          const pos = data.get(from as object) as ArrayLike<number>;
          for (let i = first; i < first + (a[3] as number); i++) {
            const m = Math.round((pos[i * 3] + HALF) / 10);
            if (frame.models.at(-1) !== m) frame.models.push(m);
          }
        }
        if (prop === 'getParameter') return a[0] === 'MAX_TEXTURE_SIZE' ? 16384 : 0;
        if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return true;
        if (prop === 'isContextLost') return false;
        if (prop.startsWith('create') || prop === 'getUniformLocation') return {};
        return undefined;
      };
    },
  });
  const canvas = { clientWidth: 800, clientHeight: 800, width: 0, height: 0, getContext: () => gl, addEventListener: () => undefined };
  return { canvas: canvas as unknown as HTMLCanvasElement, frame };
}

test('a slow drag does not write the lights at every step, and they draw in the preview\'s order throughout', (t) => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const b = batch();
  const { canvas, frame } = recorder();
  const r = new Renderer(canvas);
  r.setPixels(b);
  const proj = projectionMatrix(800, 800);
  const cam = { ...cameraChoices([])[0], angleY: 0 };

  // Draws one frame, checks its order and returns its draws and writes.
  let view = viewMatrix(cam);
  const draw = (): { draws: number; writes: number } => {
    Object.assign(frame, { models: [], draws: 0, writes: 0 });
    now += FRAME;
    r.render(view, proj);
    const keys = new Int32Array(MODELS);
    modelSortKeys(b.modelCentre as Float32Array, mat4Multiply(proj, view), keys);
    const want = Uint32Array.from({ length: MODELS }, (_, i) => i);
    modelDrawOrder(keys, want);
    assert.deepEqual(frame.models, [...want], `at ${cam.angleY.toFixed(1)} degrees`);
    return { draws: frame.draws, writes: frame.writes };
  };
  const rest = (ms: number): { draws: number; writes: number }[] => Array.from({ length: Math.round(ms / FRAME) }, draw);
  const writes = (frames: { writes: number }[]): number => frames.reduce((n, f) => n + f.writes, 0);

  // Opened and left alone: one draw for the lot.
  rest(1000);
  assert.deepEqual(draw(), { draws: 1, writes: 0 });

  // Playing while the camera is dragged, 0.2 degrees every fourth frame.
  const drag: { draws: number; writes: number }[] = [];
  let moved = 0;
  for (let step = 0; step < 100; step++) {
    cam.angleY += 0.2;
    view = viewMatrix(cam);
    for (let k = 0; k < 4; k++) drag.push(draw());
    if (drag.at(-4)!.draws > 1) moved++;
  }
  assert.ok(moved > 50, `the order changed in the drag (${moved} of 100 steps drew the models apart)`);
  // All six buffers go up at once. A turn of 20 degrees sorts nothing here
  // (square lights), so any write is the layout's.
  assert.equal(writes(drag) / 6, 0, 'layouts written during the drag');

  // The camera rests while the show plays: laid out once, then one draw again.
  const after = rest(1000);
  assert.equal(writes(after) / 6, 1);
  assert.equal(after.at(-1)!.draws, 1);

  // Paused, a frame is drawn only when something changes: the last frame of a
  // drag is right as it stands, and so is the next one, however much later.
  cam.angleY += 30;
  view = viewMatrix(cam);
  assert.ok(draw().draws > 1);
  now += 60_000;
  assert.deepEqual(draw(), { draws: 1, writes: 6 });
});
