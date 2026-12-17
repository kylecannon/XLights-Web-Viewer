// The outline of the selected model: its world bounding box, padded as picking
// pads it (pick.ts padBox), drawn as a thin wireframe with brighter corner
// brackets on a 2D canvas laid over the WebGL one. It is never drawn into the
// WebGL canvas, so recordings (recorder.ts copies that canvas) and the
// exact-colour gate never see it.
//
// outlineSegments is the pure part (node-tested in test/outline.test.ts): the
// box's edges and brackets projected with the player's own view and projection
// into drawing-buffer pixels, each edge clipped to the near plane in clip
// space first, so a box partly behind the camera draws only what is in front.
// drawOutline paints them; Player calls it when the view, the size or the
// selection changes. While a flood prop is aimed the same layer carries the
// aim guide (aimGuide, drawAimGuide below).

import type { Mat4 } from '../core/math.ts';
import { padBox } from './pick.ts';
import type { ModelInfo } from './types.ts';

// The 12 box edges as corner index pairs; corner i has x from bit 0, y from
// bit 1 and z from bit 2 (0: min, 1: max).
const EDGES: readonly (readonly [number, number])[] = [
  [0, 1], [2, 3], [4, 5], [6, 7], // along x
  [0, 2], [1, 3], [4, 6], [5, 7], // along y
  [0, 4], [1, 5], [2, 6], [3, 7], // along z
];

// A corner bracket runs this share of each edge from the corner.
export const BRACKET_FRACTION = 0.22;

// Floats per segment in the output: x0, y0, x1, y1 in drawing-buffer pixels,
// y down from the top (pick.ts's convention).
export const SEGMENT_FLOATS = 4;

// Room for every edge and every bracket.
export const MAX_SEGMENTS = EDGES.length * 3;

// Whether a model has a box to outline, frame or pick: lights, or a fixed box.
export function modelHasBox(model: Pick<ModelInfo, 'nodeCount' | 'fixedBox'>): boolean {
  return model.nodeCount > 0 || model.fixedBox === true;
}

export interface OutlineCounts {
  edges: number; // segments [0, edges) are box edges
  brackets: number; // segments [edges, edges + brackets) are corner brackets
}

// Clip-space points are rejected or cut at z + w >= NEAR_EPS: the near plane of
// glm's right-handed, -1..1 depth perspective, with a hair of margin so w stays
// well above 0 at the divide.
const NEAR_EPS = 1e-6;

// Scratch, reused per call.
const corners = new Float64Array(8 * 3);
const clipA = new Float64Array(4);
const clipB = new Float64Array(4);
const lo = [0, 0, 0];
const hi = [0, 0, 0];
const pv: Mat4 = new Float64Array(16);
// The model the corners are of (its box is read once: ModelInfo does not change).
let cornersOf: object | undefined;

function toClip(m: Mat4, x: number, y: number, z: number, out: Float64Array): void {
  out[0] = m[0] * x + m[4] * y + m[8] * z + m[12];
  out[1] = m[1] * x + m[5] * y + m[9] * z + m[13];
  out[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  out[3] = m[3] * x + m[7] * y + m[11] * z + m[15];
}

// Clips the world segment a-b against the near plane and writes it, projected,
// at out[at..at+4). False when all of it is behind the near plane.
function segment(m: Mat4, ax: number, ay: number, az: number, bx: number, by: number, bz: number, width: number, height: number, out: Float64Array, at: number): boolean {
  toClip(m, ax, ay, az, clipA);
  toClip(m, bx, by, bz, clipB);
  const da = clipA[2] + clipA[3] - NEAR_EPS;
  const db = clipB[2] + clipB[3] - NEAR_EPS;
  if (da < 0 && db < 0) return false;
  if (da < 0 || db < 0) {
    const t = da / (da - db); // where the segment crosses the plane, from a
    const from = da < 0 ? clipA : clipB;
    for (let k = 0; k < 4; k++) from[k] = clipA[k] + (clipB[k] - clipA[k]) * t;
  }
  const halfW = width / 2;
  const halfH = height / 2;
  out[at] = (1 + clipA[0] / clipA[3]) * halfW;
  out[at + 1] = (1 - clipA[1] / clipA[3]) * halfH;
  out[at + 2] = (1 + clipB[0] / clipB[3]) * halfW;
  out[at + 3] = (1 - clipB[1] / clipB[3]) * halfH;
  return true;
}

// proj * view into the scratch matrix (column-major, as mat4Multiply).
function multiplyInto(a: Mat4, b: Mat4, out: Mat4): void {
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] = a[row] * b[col * 4] + a[4 + row] * b[col * 4 + 1] + a[8 + row] * b[col * 4 + 2] + a[12 + row] * b[col * 4 + 3];
    }
  }
}

// The bracket at corner c along its edge towards corner d.
function bracket(m: Mat4, c: number, d: number, width: number, height: number, out: Float64Array, at: number): boolean {
  const a = c * 3;
  const b = d * 3;
  const x = corners[a];
  const y = corners[a + 1];
  const z = corners[a + 2];
  const tx = x + (corners[b] - x) * BRACKET_FRACTION;
  const ty = y + (corners[b + 1] - y) * BRACKET_FRACTION;
  const tz = z + (corners[b + 2] - z) * BRACKET_FRACTION;
  return segment(m, x, y, z, tx, ty, tz, width, height, out, at);
}

// The selected model's outline projected into a width x height drawing buffer
// (canvas.width/height, the units of proj): box edges first, then corner
// brackets, SEGMENT_FLOATS per segment in out (at least MAX_SEGMENTS long).
// Nothing for no model, or for a model with no box (modelHasBox). Writes
// the counts into counts and returns it; allocates nothing, so the player can
// run it every frame of a flight.
export function outlineSegments(
  model: Pick<ModelInfo, 'nodeCount' | 'bboxMin' | 'bboxMax' | 'fixedBox'> | undefined,
  view: Mat4,
  proj: Mat4,
  width: number,
  height: number,
  out: Float64Array,
  counts: OutlineCounts = { edges: 0, brackets: 0 },
): OutlineCounts {
  counts.edges = 0;
  counts.brackets = 0;
  if (!model || !modelHasBox(model) || width <= 0 || height <= 0) return counts;
  // The corners change only with the model (padBox allocates): a flight
  // re-projects the same ones every frame.
  if (model !== cornersOf) {
    padBox(model.bboxMin, model.bboxMax, lo, hi);
    for (let i = 0; i < 8; i++) {
      corners[i * 3] = i & 1 ? hi[0] : lo[0];
      corners[i * 3 + 1] = i & 2 ? hi[1] : lo[1];
      corners[i * 3 + 2] = i & 4 ? hi[2] : lo[2];
    }
    cornersOf = model;
  }
  multiplyInto(proj, view, pv);
  let n = 0;
  for (let e = 0; e < EDGES.length; e++) {
    const a = EDGES[e][0] * 3;
    const b = EDGES[e][1] * 3;
    if (segment(pv, corners[a], corners[a + 1], corners[a + 2], corners[b], corners[b + 1], corners[b + 2], width, height, out, n * SEGMENT_FLOATS)) n++;
  }
  counts.edges = n;
  // Each edge gives a bracket at both of its corners.
  for (let e = 0; e < EDGES.length; e++) {
    const [i, j] = EDGES[e];
    if (bracket(pv, i, j, width, height, out, n * SEGMENT_FLOATS)) n++;
    if (bracket(pv, j, i, width, height, out, n * SEGMENT_FLOATS)) n++;
  }
  counts.brackets = n - counts.edges;
  return counts;
}

// Paints an outline: the edges thin and faint, the brackets bright, in the
// interface's filament amber. scale is drawing-buffer pixels per CSS pixel.
// Clears the canvas first; with no segments it is left clear.
export function drawOutline(g: CanvasRenderingContext2D, segs: Float64Array, counts: OutlineCounts, scale: number): void {
  g.clearRect(0, 0, g.canvas.width, g.canvas.height);
  if (counts.edges + counts.brackets === 0) return;
  const all = counts.edges + counts.brackets;
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  // A dark halo under both, so the amber reads over bright lights too.
  g.strokeStyle = 'rgba(6, 9, 18, 0.55)';
  g.lineWidth = 3 * scale;
  stroke(g, segs, 0, counts.edges);
  g.lineWidth = 5 * scale;
  stroke(g, segs, counts.edges, all);
  g.strokeStyle = 'rgba(255, 189, 90, 0.55)';
  g.lineWidth = 1 * scale;
  stroke(g, segs, 0, counts.edges);
  g.strokeStyle = 'rgb(255, 189, 90)';
  g.lineWidth = 2.5 * scale;
  stroke(g, segs, counts.edges, all);
  g.restore();
}

// ------------------------------------------------------------------ aiming

// While a flood prop is being aimed (Player.startAim), the same layer marks
// its lamps: a ring and the lamp's number at each, the one the next click
// aims brighter, with a dashed line from it to the point it aims at now. In
// drawing-buffer pixels; anything behind the camera is left out.
export interface AimGuide {
  lamps: { x: number; y: number; n: number; current: boolean }[];
  line: [number, number, number, number] | null; // the current lamp to its aim point
  aim: [number, number] | null; // the current lamp's aim point
}

// A world point in drawing-buffer pixels, or null behind the near plane.
function project(m: Mat4, p: readonly number[], width: number, height: number): [number, number] | null {
  toClip(m, p[0], p[1], p[2], clipA);
  if (clipA[2] + clipA[3] - NEAR_EPS < 0) return null;
  return [(1 + clipA[0] / clipA[3]) * (width / 2), (1 - clipA[1] / clipA[3]) * (height / 2)];
}

// The guide for lamps (in aiming order) whose current'th the next click aims,
// at aim. Null when there is nothing to draw.
export function aimGuide(
  lamps: readonly (readonly number[])[],
  current: number,
  aim: readonly number[] | null,
  view: Mat4,
  proj: Mat4,
  width: number,
  height: number,
): AimGuide | null {
  if (lamps.length === 0 || width <= 0 || height <= 0) return null;
  multiplyInto(proj, view, pv);
  const out: AimGuide = { lamps: [], line: null, aim: null };
  lamps.forEach((p, i) => {
    const s = project(pv, p, width, height);
    if (s) out.lamps.push({ x: s[0], y: s[1], n: i + 1, current: i === current });
  });
  const from = lamps[current];
  if (from && aim) {
    const seg = new Float64Array(SEGMENT_FLOATS);
    if (segment(pv, from[0], from[1], from[2], aim[0], aim[1], aim[2], width, height, seg, 0)) out.line = [seg[0], seg[1], seg[2], seg[3]];
    out.aim = project(pv, aim, width, height);
  }
  return out;
}

// Paints the guide over whatever drawOutline left. scale is drawing-buffer
// pixels per CSS pixel.
export function drawAimGuide(g: CanvasRenderingContext2D, guide: AimGuide, scale: number): void {
  g.save();
  g.lineCap = 'round';
  if (guide.line) {
    const [x0, y0, x1, y1] = guide.line;
    g.setLineDash([6 * scale, 5 * scale]);
    g.strokeStyle = 'rgba(6, 9, 18, 0.6)';
    g.lineWidth = 4 * scale;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
    g.strokeStyle = 'rgb(255, 189, 90)';
    g.lineWidth = 1.5 * scale;
    g.stroke();
    g.setLineDash([]);
  }
  if (guide.aim) {
    const [x, y] = guide.aim;
    const r = 7 * scale;
    g.beginPath();
    g.moveTo(x - r, y);
    g.lineTo(x + r, y);
    g.moveTo(x, y - r);
    g.lineTo(x, y + r);
    g.strokeStyle = 'rgba(6, 9, 18, 0.6)';
    g.lineWidth = 4 * scale;
    g.stroke();
    g.strokeStyle = 'rgb(255, 189, 90)';
    g.lineWidth = 1.5 * scale;
    g.stroke();
  }
  g.font = `600 ${12 * scale}px system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const l of guide.lamps) {
    const r = (l.current ? 13 : 9) * scale;
    g.beginPath();
    g.arc(l.x, l.y, r, 0, Math.PI * 2);
    g.strokeStyle = 'rgba(6, 9, 18, 0.6)';
    g.lineWidth = (l.current ? 5 : 3) * scale;
    g.stroke();
    g.strokeStyle = l.current ? 'rgb(255, 189, 90)' : 'rgba(255, 189, 90, 0.55)';
    g.lineWidth = (l.current ? 2.5 : 1) * scale;
    g.stroke();
    // The lamp's number above its ring, on a dark plate so it reads over light.
    const ty = l.y - r - 9 * scale;
    g.fillStyle = 'rgba(6, 9, 18, 0.7)';
    g.beginPath();
    g.arc(l.x, ty, 8 * scale, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = l.current ? 'rgb(255, 189, 90)' : 'rgba(255, 220, 170, 0.8)';
    g.fillText(String(l.n), l.x, ty + 0.5 * scale);
  }
  g.restore();
}

function stroke(g: CanvasRenderingContext2D, segs: Float64Array, from: number, to: number): void {
  if (from >= to) return;
  g.beginPath();
  for (let s = from; s < to; s++) {
    const at = s * SEGMENT_FLOATS;
    g.moveTo(segs[at], segs[at + 1]);
    g.lineTo(segs[at + 2], segs[at + 3]);
  }
  g.stroke();
}
