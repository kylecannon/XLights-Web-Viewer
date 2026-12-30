// The order the xLights look draws the lights of one model in
// (src/web/renderer.ts depthSort): back to front, sorted again when the line
// of sight has turned far enough in the model's own axes. xLights asks that
// of each model by itself (Model.cpp:3181, the third row of view times model
// matrix), so one stretched along an axis is sorted at other camera turns
// than its neighbour.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mat4Identity, mat4Multiply, mat4Rotate, mat4Scale, mat4Translate, transformPoint } from '../src/core/math.ts';
import type { Mat4, Vec3 } from '../src/core/math.ts';
import { cameraChoices, projectionMatrix, viewMatrix } from '../src/web/camera.ts';
import type { PixelBatch } from '../src/web/renderer.ts';
import { Renderer } from '../src/web/renderer.ts';

const ACROSS = 6; // lights along each side of a model's cube
const PER_MODEL = ACROSS ** 3 / 2; // two lights a node, drawn together

// A cube of nodes per matrix, each node's second light a little off its first.
function batch(matrices: Mat4[], style: number): PixelBatch {
  const lights = PER_MODEL * 2;
  const n = matrices.length * lights;
  const b = {
    positions: new Float32Array(n * 3),
    nodeIndex: Uint32Array.from({ length: n }, (_, i) => i >> 1),
    sizePx: new Float32Array(n).fill(2),
    style: new Uint8Array(n).fill(style),
    nodeCount: n / 2,
    modelStart: Uint32Array.from(matrices, (_, m) => m * lights),
    modelCentre: new Float32Array(matrices.length * 3),
    modelMatrix: matrices,
  };
  matrices.forEach((m, mi) => {
    b.modelCentre.set(transformPoint(m, [0, 0, 0]), mi * 3);
    for (let i = 0; i < lights; i++) {
      const k = i >> 1;
      const at: Vec3 = [(k % ACROSS) - 2.5, (Math.floor(k / ACROSS) % ACROSS) - 2.5 + (i % 2) * 0.4, Math.floor(k / ACROSS ** 2) - 1];
      b.positions.set(transformPoint(m, at), (mi * lights + i) * 3);
    }
  });
  return b;
}

// A WebGL2 stand-in that keeps the instance buffers: node reads the one the
// lights' node numbers are in, sent counts the bytes written since it was last 0.
function recorder(): { canvas: HTMLCanvasElement; seen: { sent: number; node: () => Uint32Array } } {
  let bound: object | null = null;
  let nodes: object | null = null;
  const data = new Map<object, Uint8Array>();
  const seen = { sent: 0, node: (): Uint32Array => new Uint32Array((data.get(nodes as object) as Uint8Array).slice().buffer) };
  const bytes = (a: ArrayBufferView): Uint8Array => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const gl: unknown = new Proxy({} as Record<string, unknown>, {
    get(_t, prop) {
      if (typeof prop !== 'string') return undefined;
      if (/^[A-Z0-9_]+$/.test(prop)) return prop;
      if (prop === 'drawingBufferWidth' || prop === 'drawingBufferHeight') return 800;
      return (...a: unknown[]) => {
        if (prop === 'bindBuffer') bound = a[1] as object;
        if (prop === 'bufferData' && bound && a[2] === 'DYNAMIC_DRAW') {
          data.set(bound, bytes(a[1] as ArrayBufferView).slice());
          seen.sent += (a[1] as ArrayBufferView).byteLength;
        }
        if (prop === 'bufferSubData') {
          const [, at, from, first, count] = a as [string, number, Uint32Array, number, number];
          const part = bytes(from.subarray(first, first + count));
          (data.get(bound as object) as Uint8Array).set(part, at);
          seen.sent += part.length;
        }
        if (prop === 'vertexAttribIPointer' && a[0] === 3) nodes = bound;
        if (prop === 'getParameter') return a[0] === 'MAX_TEXTURE_SIZE' ? 16384 : 0;
        if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return true;
        if (prop === 'isContextLost') return false;
        if (prop.startsWith('create') || prop === 'getUniformLocation') return {};
        return undefined;
      };
    },
  });
  const canvas = { clientWidth: 800, clientHeight: 800, width: 0, height: 0, getContext: () => gl, addEventListener: () => undefined };
  return { canvas: canvas as unknown as HTMLCanvasElement, seen };
}

// port of src-core/models/Model.cpp:3181 Model::DisplayModelOnWindow (depth sort)
// What xLights draws a model's nodes in, as the camera turns from one view to
// the next: the axis it sorted by last, and the order it made then.
class XLightsOrder {
  private axis: Vec3 | null = null;
  order: number[] = [];
  sorts = 0;
  private readonly b: PixelBatch;
  private readonly model: number;
  constructor(b: PixelBatch, model: number) {
    this.b = b;
    this.model = model;
  }
  see(view: Mat4): void {
    const mv = mat4Multiply(view, (this.b.modelMatrix as Mat4[])[this.model]);
    const axis: Vec3 = [mv[2], mv[6], mv[10]];
    if (this.axis) {
      const p = this.axis;
      const dot = (u: Vec3, v: Vec3): number => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
      if (!(dot(p, axis) / Math.sqrt(dot(p, p) * dot(axis, axis)) < 0.97)) return;
    }
    this.axis = axis;
    this.sorts++;
    const nodes = Array.from({ length: PER_MODEL }, (_, k) => this.model * PER_MODEL + k);
    const z = (node: number): number => {
      const at = node * 2 * 3; // its first light
      return Math.fround(view[2] * this.b.positions[at] + view[6] * this.b.positions[at + 1] + view[10] * this.b.positions[at + 2]);
    };
    this.order = nodes.sort((p, q) => z(p) - z(q) || p - q);
  }
}

for (const [style, name] of [[1, 'smooth'], [2, 'circle']] as const) {
  test(`the lights of a stretched model are sorted when xLights sorts them, ${name}`, () => {
    const place = (x: number, scale: Vec3): Mat4 => mat4Scale(mat4Rotate(mat4Translate(mat4Identity(), [x, 0, 0]), 0.3, [0.2, 1, 0.1]), scale);
    const b = batch([place(-200, [9, 9, 9]), place(0, [40, 9, 3]), place(200, [4, 9, 60])], style);
    const { canvas, seen } = recorder();
    const r = new Renderer(canvas);
    r.setPixels(b);
    const proj = projectionMatrix(800, 800);
    const cam = { ...cameraChoices([])[0], angleY: 0.3 };
    const models = [0, 1, 2].map((m) => new XLightsOrder(b, m));
    let alone = 0;
    for (let step = 0; step < 180; step++) {
      cam.angleY += 1;
      const view = viewMatrix(cam);
      const before = models.map((m) => m.sorts);
      for (const m of models) m.see(view);
      seen.sent = 0;
      r.render(view, proj);
      const node = seen.node();
      for (const [m, x] of models.entries()) {
        // Whichever place the model's lights have in the buffer, their order there.
        const got = [...node].filter((k, i) => Math.floor(k / PER_MODEL) === m && node[i - 1] !== k);
        assert.deepEqual(got, x.order, `model ${m} at ${cam.angleY.toFixed(1)} degrees`);
      }
      const sorted = models.filter((m, i) => m.sorts > before[i]).length;
      if (step > 0 && sorted === 1 && seen.sent > 0 && seen.sent < b.nodeIndex.length * 29) alone++;
    }
    // The even one turns as the camera does, the others at their own pace.
    assert.ok(new Set(models.map((m) => m.sorts)).size > 1, `sorted ${models.map((m) => m.sorts).join(', ')} times`);
    assert.ok(alone > 5, `one model sorted wrote its own lights alone ${alone} times`);
  });
}
