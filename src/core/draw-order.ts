// How the house preview orders and shapes what it draws, model by model:
// which of its two programs a model goes to, the order models are drawn in,
// and the triangles of a circle-style light. The renderer (src/web/renderer.ts)
// draws from these; the oracle test checks them against xLights.
//
// Browser-safe: no node: imports.

import type { Mat4, Vec3 } from './math.ts';

const f = Math.fround;

// Whether a model is drawn by the preview's transparent program, which runs
// after the solid one (and in 3D after the meshes' solid submeshes): a
// blended circle, or any Transparency or BlackTransparency.
// port of src-core/models/Model.cpp:3137 Model::DisplayModelOnWindow (needTransparent, at :3225)
export function drawsTransparent(m: { pixelStyle: number; transparency: number; blackTransparency: number }): boolean {
  return m.pixelStyle === 3 || m.transparency !== 0 || m.blackTransparency !== 0;
}

// std::round on a float: halves away from zero.
function roundAway(v: number): number {
  return v < 0 ? -Math.round(-v) : Math.round(v);
}

// The keys ModelPreview::Render sorts models by, one per model from its
// centre (3 floats per model): round(100 * z) of the centre through the
// projection-view matrix, in float32 as glm computes it. projView is null in
// 2D, where the projection is glm::ortho(0, w, 0, h) with the default depth
// range and the view leaves z alone, so z out is minus the centre's z.
// port of src-ui-wx/layout/ModelPreview.cpp:1302 ModelPreview::Render (the sort, at :1313)
export function modelSortKeys(centres: Float32Array, projView: Mat4 | Float64Array | null, out: Int32Array): void {
  const n = Math.min(out.length, Math.floor(centres.length / 3));
  for (let i = 0; i < n; i++) {
    const x = centres[i * 3];
    const y = centres[i * 3 + 1];
    const z = centres[i * 3 + 2];
    let pz: number;
    if (projView === null) {
      pz = f(-z);
    } else {
      const m = projView;
      pz = f(f(f(f(f(m[2]) * x) + f(f(m[6]) * y)) + f(f(m[10]) * z)) + f(m[14]));
    }
    const k = roundAway(f(pz * 100));
    out[i] = Number.isFinite(k) ? Math.max(-0x80000000, Math.min(0x7fffffff, k)) : 0;
  }
}

// The order ModelPreview::Render draws models in: a std::map from key to the
// models with that key, walked from the largest key down, each key's models
// in the order the preview lists them: by rank, the model's place in that
// list, or with no rank by index. Writes model indices into out, sorted in
// place.
export function modelDrawOrder(keys: Int32Array, out: Uint32Array, rank?: ArrayLike<number>): void {
  const n = Math.min(keys.length, out.length);
  for (let i = 0; i < n; i++) out[i] = i;
  const r = rank !== undefined && rank.length >= n ? rank : null;
  out.subarray(0, n).sort((a, b) => keys[b] - keys[a] || (r === null ? 0 : r[a] - r[b]) || a - b);
}

// The disc a circle-style light is drawn as lies in the model's local XY
// plane: its rim is the light's position plus cos * u + sin * v times the
// light's calcPixelSize, where u and v are the model matrix's X and Y columns
// over the model's span (Model::DisplayModelOnWindow's modelPixelSize / 2 is
// calcPixelSize / span, in model units). In 2D the preview drops z, so u and
// v lose theirs. Writes 6 floats: u, then v.
// port of src-core/models/Model.cpp:3137 Model::DisplayModelOnWindow (modelPixelSize, at :3237)
export function discAxes(matrix: Mat4, span: number, flat: boolean, out: Float32Array, at: number): void {
  const s = span > 0 && Number.isFinite(span) ? 1 / span : 0;
  for (let k = 0; k < 3; k++) {
    out[at + k] = flat && k === 2 ? 0 : matrix[k] * s;
    out[at + 3 + k] = flat && k === 2 ? 0 : matrix[4 + k] * s;
  }
}

// Segments of a circle-style light's disc: its PixelSize, at least 16.
// port of src-core/graphics/xlGraphicsAccumulators.cpp:213 xlVertexIndexedColorAccumulator::AddCircleAsTriangles
export function circleSegments(pixelSize: number): number {
  const n = Math.trunc(pixelSize);
  return n < 16 ? 16 : n;
}

// The triangles of one circle-style light, 9 floats each (rim k, rim k + 1,
// centre), as the renderer's circle vertex shader places them. calcPixelSize
// is max(PixelSize, 1): the 3D preview draws at a pixel scale of 1. The rim
// steps round by 2 * 3.1415926 / segments from angle 0, which
// AddCircleAsTriangles reaches by repeated tangent steps.
// port of src-core/graphics/xlGraphicsAccumulators.cpp:213 xlVertexIndexedColorAccumulator::AddCircleAsTriangles
export function circleTriangles(pos: Vec3, pixelSize: number, u: Vec3, v: Vec3): number[] {
  const n = circleSegments(pixelSize);
  const r = Math.max(pixelSize, 1);
  const theta = f((2 * 3.1415926) / n);
  const rim = (k: number): Vec3 => {
    const c = Math.cos(k * theta) * r;
    const s = Math.sin(k * theta) * r;
    return [pos[0] + c * u[0] + s * v[0], pos[1] + c * u[1] + s * v[1], pos[2] + c * u[2] + s * v[2]];
  };
  const out: number[] = [];
  for (let k = 0; k < n; k++) out.push(...rim(k), ...rim(k + 1), ...pos);
  return out;
}
