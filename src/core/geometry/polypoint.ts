// PolyPointScreenLocation: the screen location of Poly Line (and Multi Point)
// models. A list of points in model-local space, an optional cubic Bezier
// curve per segment, a world offset and a per-axis scale. No rotation: xLights
// bakes rotations into the points themselves.
//
// glm runs in float32; this file computes in float64 but rounds the scalar
// state that drives branches (float loop counters, length comparisons) with
// Math.fround so the same branches are taken. Parsed inputs are rounded to
// float32 as strtof / pugixml as_float do.

import type { XmlElement } from '../xml.ts';
import type { Mat4, Vec3 } from '../math.ts';
import {
  mat4Identity,
  mat4Multiply,
  mat4Scale,
  mat4Translate,
  rotationMatrixFromXAxisToVector,
  transformPoint,
  vec3Length,
} from '../math.ts';

const f = Math.fround;

// ---------------------------------------------------------------- C parsing helpers

// std::strtof(s, nullptr): leading whitespace, longest numeric prefix, 0 when
// there is none. Rounded to float32.
export function strtof(s: string): number {
  const v = parseFloat(s);
  return Number.isNaN(v) ? 0 : f(v);
}

// std::strtol(s, nullptr, 10): leading whitespace, optional sign, decimal
// digits; 0 when there are none.
export function strtol(s: string): number {
  const v = parseInt(s, 10);
  return Number.isNaN(v) ? 0 : v;
}

// pugi::xml_attribute::as_int(def): def when the attribute is absent; otherwise
// leading whitespace, optional sign, decimal or 0x hex digits, 0 when there are
// none. Clamped to the int range.
export function pugiInt(el: XmlElement, name: string, def: number): number {
  if (!Object.hasOwn(el.attrs, name)) return def;
  const m = /^\s*([+-]?)(0[xX][0-9a-fA-F]+|\d+)/.exec(el.attrs[name]);
  if (m === null) return 0;
  const mag = m[2].startsWith('0x') || m[2].startsWith('0X') ? parseInt(m[2].slice(2), 16) : parseInt(m[2], 10);
  const v = m[1] === '-' ? -mag : mag;
  return Math.max(-2147483648, Math.min(2147483647, v));
}

// pugi::xml_attribute::as_float(def): def when the attribute is absent;
// otherwise strtod of the value, as float.
export function pugiFloat(el: XmlElement, name: string, def: number): number {
  if (!Object.hasOwn(el.attrs, name)) return f(def);
  return strtof(el.attrs[name]);
}

// pugi::xml_attribute::as_string(def): def when the attribute is absent.
export function pugiString(el: XmlElement, name: string, def: string): string {
  return Object.hasOwn(el.attrs, name) ? el.attrs[name] : def;
}

// ---------------------------------------------------------------- Bezier curve

export interface CurvePoint {
  x: number;
  y: number;
  z: number;
  length: number;
  matrix: Mat4 | null;
}

// BezierCurveCubic3D (src-core/models/Shapes.h:199) with the parts of its base
// class BezierCurve3D that place nodes. Hit testing and bounding boxes are not
// ported.
export class BezierCurveCubic3D {
  p0: Vec3 = [0, 0, 0];
  p1: Vec3 = [0, 0, 0];
  cp0: Vec3 = [0, 0, 0];
  cp1: Vec3 = [0, 0, 0];
  steps = 25;
  points: CurvePoint[] = [];
  matrixValid = false;
  scale: Vec3 = [100, 100, 100];
  worldPos: Vec3 = [0, 0, 0];

  // port of src-core/models/Shapes.h:155 BezierCurve3D::SetPositioning
  setPositioning(scale: Vec3, position: Vec3): void {
    this.worldPos = [position[0], position[1], position[2]];
    this.scale = [scale[0], scale[1], scale[2]];
  }

  // port of src-core/models/Shapes.cpp:342 BezierCurve3D::interpPt
  static interpPt(n1: number, n2: number, perc: number): number {
    const diff = f(n2 - n1);
    return f(n1 + f(diff * perc));
  }

  // port of src-core/models/Shapes.cpp:405 BezierCurveCubic3D::UpdatePoints
  // The unchanged-input early return is omitted: callers here always build a
  // fresh curve. The sample counter is a float32 accumulator, as in C++, which
  // yields 25 samples for steps = 25, then the end point.
  updatePoints(): void {
    const ip = BezierCurveCubic3D.interpPt;
    const { p0, p1, cp0, cp1 } = this;
    this.points = [];
    this.matrixValid = false;
    const step = f(1 / this.steps);
    for (let i = 0; i < 1; i = f(i + step)) {
      // Control Line Segments
      const xa = ip(p0[0], cp0[0], i);
      const ya = ip(p0[1], cp0[1], i);
      const za = ip(p0[2], cp0[2], i);
      const xb = ip(cp0[0], cp1[0], i);
      const yb = ip(cp0[1], cp1[1], i);
      const zb = ip(cp0[2], cp1[2], i);
      const xc = ip(cp1[0], p1[0], i);
      const yc = ip(cp1[1], p1[1], i);
      const zc = ip(cp1[2], p1[2], i);
      // Between Control Lines
      const xd = ip(xa, xb, i);
      const yd = ip(ya, yb, i);
      const zd = ip(za, zb, i);
      const xe = ip(xb, xc, i);
      const ye = ip(yb, yc, i);
      const ze = ip(zb, zc, i);
      // the curve points
      this.points.push({ x: ip(xd, xe, i), y: ip(yd, ye, i), z: ip(zd, ze, i), length: 0, matrix: null });
    }
    // add final point
    this.points.push({ x: p1[0], y: p1[1], z: p1[2], length: 0, matrix: null });
  }

  get numPoints(): number {
    return this.points.length;
  }

  // port of src-core/models/Shapes.h:141 BezierCurve3D::GetNumSegments
  getNumSegments(): number {
    return this.points.length - 1;
  }

  // port of src-core/models/Shapes.cpp:500 BezierCurve3D::UpdateMatrices
  // Only the length and the placement matrix; the hit-test matrices are not
  // ported.
  updateMatrices(): void {
    const s = this.scale;
    const w = this.worldPos;
    const pts = this.points;
    for (let i = 0; i < pts.length - 1; ++i) {
      const x1p = f(pts[i].x * s[0] + w[0]);
      const x2p = f(pts[i + 1].x * s[0] + w[0]);
      const y1p = f(pts[i].y * s[1] + w[1]);
      const y2p = f(pts[i + 1].y * s[1] + w[1]);
      const z1p = f(pts[i].z * s[2] + w[2]);
      const z2p = f(pts[i + 1].z * s[2] + w[2]);
      const a: Vec3 = [x2p - x1p, y2p - y1p, z2p - z1p];
      pts[i].length = f(f(vec3Length(a)) / s[0]);
      const rotationMatrix = rotationMatrixFromXAxisToVector(a);
      const scalingMatrix = mat4Scale(mat4Identity(), [pts[i].length * s[0], 1, 1]);
      const translateMatrix = mat4Translate(mat4Identity(), [x1p, y1p, z1p]);
      pts[i].matrix = mat4Multiply(mat4Multiply(translateMatrix, rotationMatrix), scalingMatrix);
    }
    this.matrixValid = true;
  }

  // port of src-core/models/Shapes.cpp:477 BezierCurve3D::GetLength
  getLength(): number {
    if (!this.matrixValid) this.updateMatrices();
    let total = 0;
    for (let i = 0; i < this.points.length - 1; ++i) {
      total = f(total + this.points[i].length);
    }
    return total;
  }

  // port of src-core/models/Shapes.cpp:488 BezierCurve3D::GetSegLength
  getSegLength(segment: number): number {
    if (!this.matrixValid) this.updateMatrices();
    if (segment >= 0 && segment < this.points.length - 1) {
      return this.points[segment].length;
    }
    return 0;
  }

  // port of src-core/models/Shapes.h:142 BezierCurve3D::GetMatrix
  // C++ indexes the vector unchecked; past the end is undefined behaviour
  // there and null here.
  getMatrix(segment: number): Mat4 | null {
    const p = this.points[segment];
    return p === undefined ? null : p.matrix;
  }

  // port of src-core/models/Shapes.cpp:663 BezierCurve3D::check_min_max
  checkMinMax(mm: MinMax): void {
    for (const p of this.points) {
      if (p.x < mm.minX) mm.minX = p.x;
      if (p.y < mm.minY) mm.minY = p.y;
      if (p.z < mm.minZ) mm.minZ = p.z;
      if (p.x > mm.maxX) mm.maxX = p.x;
      if (p.y > mm.maxY) mm.maxY = p.y;
      if (p.z > mm.maxZ) mm.maxZ = p.z;
    }
  }

  // port of src-core/models/Shapes.cpp:547 BezierCurve3D::CreateNormalizedMatrix
  // Replaces each sub-segment matrix with one in the model's 0..1 space. Unlike
  // PolyLineModel::InitModel, every axis here tests its range with == 0.
  createNormalizedMatrix(mm: MinMax): void {
    const deltax = f(mm.maxX - mm.minX);
    const deltay = f(mm.maxY - mm.minY);
    const deltaz = f(mm.maxZ - mm.minZ);
    const pts = this.points;
    for (let i = 0; i < pts.length - 1; ++i) {
      let x1p: number, y1p: number, z1p: number, x2p: number, y2p: number, z2p: number;
      if (deltax === 0) {
        x1p = 0;
        x2p = 0;
      } else {
        x1p = f(f(pts[i].x - mm.minX) / deltax);
        x2p = f(f(pts[i + 1].x - mm.minX) / deltax);
      }
      if (deltay === 0) {
        y1p = 0;
        y2p = 0;
      } else {
        y1p = f(f(pts[i].y - mm.minY) / deltay);
        y2p = f(f(pts[i + 1].y - mm.minY) / deltay);
      }
      if (deltaz === 0) {
        z1p = 0;
        z2p = 0;
      } else {
        z1p = f(f(pts[i].z - mm.minZ) / deltaz);
        z2p = f(f(pts[i + 1].z - mm.minZ) / deltaz);
      }
      const a: Vec3 = [x2p - x1p, y2p - y1p, z2p - z1p];
      const scalex = f(vec3Length(a));
      const rotationMatrix = rotationMatrixFromXAxisToVector(a);
      const scalingMatrix = mat4Scale(mat4Identity(), [scalex, 1, 1]);
      const translateMatrix = mat4Translate(mat4Identity(), [x1p, y1p, z1p]);
      pts[i].matrix = mat4Multiply(mat4Multiply(translateMatrix, rotationMatrix), scalingMatrix);
    }
  }
}

export interface MinMax {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

// ---------------------------------------------------------------- screen location

export interface PolyPoint {
  x: number;
  y: number;
  z: number;
  // has_curve is curve !== null
  curve: BezierCurveCubic3D | null;
}

export interface PolyPointScreenLocation {
  numPoints: number;
  points: PolyPoint[];
  worldPos: Vec3;
  scale: Vec3;
}

// port of src-core/models/PolyPointScreenLocation.cpp:1319 PolyPointScreenLocation::SetDataFromString
function setDataFromString(numPoints: number, pointData: string): PolyPoint[] {
  const arr = pointData.split(',');
  while (arr.length < numPoints * 3) arr.push('0.0');
  const pts: PolyPoint[] = [];
  for (let i = 0; i < numPoints; ++i) {
    pts.push({ x: strtof(arr[i * 3]), y: strtof(arr[i * 3 + 1]), z: strtof(arr[i * 3 + 2]), curve: null });
  }
  return pts;
}

// port of src-core/models/PolyPointScreenLocation.cpp:1350 PolyPointScreenLocation::SetCurveDataFromString
// Each curve is 7 values: segment index, cp0 xyz, cp1 xyz, in the same local
// space as the points.
function setCurveDataFromString(loc: PolyPointScreenLocation, cpointData: string): void {
  const arr = cpointData.split(',');
  const numCurves = Math.trunc(arr.length / 7);
  for (let i = 0; i < numCurves; ++i) {
    const seg = strtol(arr[i * 7]);
    if (seg < 0 || seg + 1 >= loc.points.length) continue;
    const p = loc.points[seg];
    const q = loc.points[seg + 1];
    const curve = new BezierCurveCubic3D();
    curve.p0 = [p.x, p.y, p.z];
    curve.p1 = [q.x, q.y, q.z];
    curve.cp0 = [strtof(arr[i * 7 + 1]), strtof(arr[i * 7 + 2]), strtof(arr[i * 7 + 3])];
    curve.cp1 = [strtof(arr[i * 7 + 4]), strtof(arr[i * 7 + 5]), strtof(arr[i * 7 + 6])];
    curve.setPositioning(loc.scale, loc.worldPos);
    curve.updatePoints();
    curve.updateMatrices();
    p.curve = curve;
  }
}

// port of src-core/XmlSerializer/XmlSerializeFunctions.cpp:70 DeserializePolyPointScreenLocationAttributes
// port of src-core/XmlSerializer/XmlSerializeFunctions.cpp:27 DeserializeModelScreenLocationAttributes
// port of src-core/models/PolyPointScreenLocation.cpp:114 PolyPointScreenLocation::Init
// Only the WorldPos/Scale part of DeserializeModelScreenLocationAttributes:
// Rotate* attributes are read by xLights but unused by this location.
export function readPolyPointScreenLocation(model: XmlElement, minPoints: number): PolyPointScreenLocation {
  let wx = pugiFloat(model, 'WorldPosX', 0);
  let wy = pugiFloat(model, 'WorldPosY', 0);
  let wz = pugiFloat(model, 'WorldPosZ', 0);
  let sx = pugiFloat(model, 'ScaleX', 1);
  let sy = pugiFloat(model, 'ScaleY', 1);
  let sz = pugiFloat(model, 'ScaleZ', 1);
  // Init(): NaN world position -> 0; non-positive or non-finite scale -> 1
  if (Number.isNaN(wx)) wx = 0;
  if (Number.isNaN(wy)) wy = 0;
  if (Number.isNaN(wz)) wz = 0;
  if (!(sx > 0) || !Number.isFinite(sx)) sx = 1;
  if (!(sy > 0) || !Number.isFinite(sy)) sy = 1;
  if (!(sz > 0) || !Number.isFinite(sz)) sz = 1;

  // SetNumPoints clamps to at least 1; the Poly Line deserializer passes minPoints 2.
  const numPoints = Math.max(Math.max(pugiInt(model, 'NumPoints', 2), minPoints), 1);
  const loc: PolyPointScreenLocation = {
    numPoints,
    points: setDataFromString(numPoints, pugiString(model, 'PointData', '0.0, 0.0, 0.0, 0.0, 0.0, 0.0')),
    worldPos: [wx, wy, wz],
    scale: [sx, sy, sz],
  };
  setCurveDataFromString(loc, pugiString(model, 'cPointData', ''));
  return loc;
}

export interface PreparedPolyPoint {
  mainMatrix: Mat4;
  minMax: MinMax;
  // GetHcenterPos, GetVcenterPos, GetDcenterPos from this min/max
  // port of src-core/models/PolyPointScreenLocation.cpp:1119 PolyPointScreenLocation::GetHcenterPos (and :1123, :1127)
  centre: Vec3;
}

// port of src-core/models/PolyPointScreenLocation.cpp:139 PolyPointScreenLocation::PrepareToDraw
// Only the min/max and main_matrix, which TranslatePoint and the preview's model
// matrix use. The per-segment matrices it also builds feed hit testing and
// handles, and are not ported. The min/max start at 100000 and 0 as in C++, so
// a model whose coordinates are all negative on an axis keeps max = 0 there.
// renderHt is ModelScreenLocation::RenderHt, which PolyLineModel::InitModel
// sets to its drop height (_maxH). is3d only zeroes z in the per-segment
// matrices, so it does not change main_matrix.
export function prepareToDraw(loc: PolyPointScreenLocation, _is3d: boolean, renderHt: number): PreparedPolyPoint {
  const mm: MinMax = { minX: 100000, minY: 100000, minZ: 100000, maxX: 0, maxY: 0, maxZ: 0 };
  const [scalex, scaley, scalez] = loc.scale;
  const [wx, wy, wz] = loc.worldPos;
  const pts = loc.points;
  for (let i = 0; i < loc.numPoints - 1; ++i) {
    if (pts[i].x < mm.minX) mm.minX = pts[i].x;
    if (pts[i].y < mm.minY) mm.minY = pts[i].y;
    if (pts[i].z < mm.minZ) mm.minZ = pts[i].z;
    if (pts[i].x > mm.maxX) mm.maxX = pts[i].x;
    if (pts[i].y > mm.maxY) mm.maxY = pts[i].y;
    if (pts[i].z > mm.maxZ) mm.maxZ = pts[i].z;

    const curve = pts[i].curve;
    if (curve !== null) {
      // SetPositioning + UpdatePoints regenerate the same samples: only the
      // scale and world position changed, and the samples do not use them.
      curve.checkMinMax(mm);
    }

    if (i === loc.numPoints - 2) {
      const q = pts[i + 1];
      if (q.x < mm.minX) mm.minX = q.x;
      if (q.y < mm.minY) mm.minY = q.y;
      if (q.z < mm.minZ) mm.minZ = q.z;
      if (q.x > mm.maxX) mm.maxX = q.x;
      if (q.y > mm.maxY) mm.maxY = q.y;
      if (q.z > mm.maxZ) mm.maxZ = q.z;
    }
  }
  let yscale = f(f(mm.maxY - mm.minY) * scaley);
  if (renderHt > 1 && f(mm.maxY - mm.minY) < renderHt) {
    yscale = renderHt;
  }
  const scalingMatrix = mat4Scale(mat4Identity(), [
    f(f(mm.maxX - mm.minX) * scalex),
    yscale,
    f(f(mm.maxZ - mm.minZ) * scalez),
  ]);
  const translateMatrix = mat4Translate(mat4Identity(), [
    f(f(mm.minX * scalex) + wx),
    f(f(mm.minY * scaley) + wy),
    f(f(mm.minZ * scalez) + wz),
  ]);
  const centre: Vec3 = [
    f(f(f(f(mm.maxX + mm.minX) * scalex) / 2) + wx),
    f(f(f(f(mm.maxY + mm.minY) * scaley) / 2) + wy),
    f(f(f(f(mm.maxZ + mm.minZ) * scalez) / 2) + wz),
  ];
  return { mainMatrix: mat4Multiply(translateMatrix, scalingMatrix), minMax: mm, centre };
}

// port of src-core/models/PolyPointScreenLocation.cpp:234 PolyPointScreenLocation::TranslatePoint
export function translatePoint(mainMatrix: Mat4, p: Vec3): Vec3 {
  return transformPoint(mainMatrix, p);
}
