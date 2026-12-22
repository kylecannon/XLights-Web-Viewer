// TwoPointScreenLocation: a model placed by a start point (WorldPosX/Y/Z) and an
// end point offset (X2/Y2/Z2). Single Line uses it directly; ThreePoint (Arches)
// extends it.
//
// xLights builds the location matrix only in PrepareToDraw. Here it is built
// explicitly by prepareTwoPoint() and applied with translatePoint(), so a node
// position never depends on a matrix that was not computed.
//
// Precision: the location fields are C++ floats. Attribute values are rounded
// to float32 on read and the point2 sum is rounded too, so exact float
// comparisons in VectorMath (o.y != p.y, x2 == 0.0f) take the branch xLights
// takes. Everything else runs in float64 and agrees to float32 precision.

import type { XmlElement } from '../xml.ts';
import { attrStr, child } from '../xml.ts';
import type { Mat4, Vec3 } from '../math.ts';
import {
  mat4Identity,
  mat4Multiply,
  mat4Scale,
  mat4Translate,
  rotationMatrixFromXAxisToVector2,
  transformPoint,
  vec3Length,
  vec3Sub,
} from '../math.ts';

const f32 = Math.fround;

// ---------------------------------------------------------------- pugixml attribute readers

// pugixml xml_attribute::as_float(def): def when the attribute is missing,
// otherwise (float)strtod(value). A present but non-numeric value reads as 0.
export function xmlAsFloat(el: XmlElement, name: string, def: number): number {
  const s = attrStr(el, name);
  if (s === undefined) return f32(def);
  const v = parseFloat(s);
  return Number.isNaN(v) ? 0 : f32(v);
}

// pugixml xml_attribute::as_int(def): def when missing; otherwise an optional
// sign then decimal digits, or 0x-prefixed hex digits, stopping at the first
// other character. No digits reads as 0.
export function xmlAsInt(el: XmlElement, name: string, def: number): number {
  const s = attrStr(el, name);
  if (s === undefined) return def;
  const m = /^\s*([+-]?)(0[xX][0-9a-fA-F]+|[0-9]*)/.exec(s);
  if (!m || m[2] === '') return 0;
  const neg = m[1] === '-';
  const v = m[2].startsWith('0x') || m[2].startsWith('0X') ? parseInt(m[2].slice(2), 16) : parseInt(m[2], 10);
  if (Number.isNaN(v)) return 0;
  return neg ? -v : v;
}

// std::strtol(s, nullptr, 10): leading whitespace, optional sign, decimal digits.
export function strtol10(s: string): number {
  const m = /^\s*([+-]?[0-9]+)/.exec(s);
  return m ? parseInt(m[1], 10) : 0;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:86 ReadAttrWithParmFallback
export function readAttrWithParmFallback(el: XmlElement, newAttr: string, parmAttr: string, defaultVal: string): number {
  const nv = attrStr(el, newAttr);
  if (nv !== undefined) return strtol10(nv);
  return strtol10(attrStr(el, parmAttr) ?? defaultVal);
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:94 ReadPositiveAttrWithParmFallback
export function readPositiveAttrWithParmFallback(el: XmlElement, newAttr: string, parmAttr: string, defaultVal: string): number {
  return Math.max(1, readAttrWithParmFallback(el, newAttr, parmAttr, defaultVal));
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:104 ReadLightsPerNodeAttr
export function readLightsPerNodeAttr(el: XmlElement): number {
  return Math.min(1000, readPositiveAttrWithParmFallback(el, 'LightsPerNode', 'parm3', '1'));
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:119 IsPre2026Serializer
export function isPre2026Serializer(el: XmlElement): boolean {
  const ver = attrStr(el, 'SourceVersion') ?? '';
  return ver === '' || ver < '2026.04';
}

// The SmartRemoteTs ("ts") value from the model's <ControllerConnection> child,
// as XmlDeserializingModelFactory::DeserializeControllerConnection reads it
// (src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:332). 0 when absent.
export function readSmartTs(el: XmlElement): number {
  const cc = child(el, 'ControllerConnection');
  return cc ? xmlAsInt(cc, 'ts', 0) : 0;
}

// ---------------------------------------------------------------- the location

export interface TwoPointLocation {
  worldPos: Vec3; // worldPos_x/y/z, float32
  x2: number;
  y2: number;
  z2: number;
  rotateX: number; // degrees; ThreePoint uses it, TwoPoint ignores it
}

// port of src-core/XmlSerializer/XmlSerializeFunctions.cpp:27 DeserializeModelScreenLocationAttributes (world position and RotateX)
// port of src-core/XmlSerializer/XmlSerializeFunctions.cpp:49 DeserializeTwoPointScreenLocationAttributes
export function readTwoPointLocation(el: XmlElement): TwoPointLocation {
  return {
    worldPos: [xmlAsFloat(el, 'WorldPosX', 0), xmlAsFloat(el, 'WorldPosY', 0), xmlAsFloat(el, 'WorldPosZ', 0)],
    x2: xmlAsFloat(el, 'X2', 0),
    y2: xmlAsFloat(el, 'Y2', 0),
    z2: xmlAsFloat(el, 'Z2', 0),
    rotateX: xmlAsFloat(el, 'RotateX', 0),
  };
}

// The centre ModelPreview sorts a two- or three-point model by.
// port of src-core/models/TwoPointScreenLocation.cpp:632 TwoPointScreenLocation::GetHcenterPos (and
// :636, :640); ThreePointScreenLocation inherits them.
export function twoPointCentre(loc: TwoPointLocation): Vec3 {
  const [wx, wy, wz] = loc.worldPos;
  return [f32(wx + f32(loc.x2 / 2)), f32(wy + f32(loc.y2 / 2)), f32(wz + f32(loc.z2 / 2))];
}

export interface PreparedTwoPoint {
  matrix: Mat4; // model space (screenX/Y/Z) -> world space
  origin: Vec3;
  point2: Vec3;
  length: number;
  scale: number; // scalex = scaley = scalez
}

// The end point as PrepareToDraw computes it: a zero-length line gets x = 0.001
// so the scaling matrix is not zero. Shared with ThreePointScreenLocation.
export function twoPointEnds(loc: TwoPointLocation): { origin: Vec3; point2: Vec3 } {
  const [wx, wy, wz] = loc.worldPos;
  const origin: Vec3 = [wx, wy, wz];
  let x = loc.x2;
  if (loc.x2 === 0 && loc.y2 === 0 && loc.z2 === 0) {
    x = f32(0.001);
  }
  const point2: Vec3 = [f32(x + wx), f32(loc.y2 + wy), f32(loc.z2 + wz)];
  return { origin, point2 };
}

// port of src-core/models/TwoPointScreenLocation.cpp:53 TwoPointScreenLocation::PrepareToDraw
// is_3d = true, allow_selected = false. is_3d only sets draw_3d in xLights and
// does not change the matrix, so it is not a parameter. renderWi is the
// RenderWi the model's InitModel set through SetRenderSize.
export function prepareTwoPoint(loc: TwoPointLocation, renderWi: number): PreparedTwoPoint {
  const { origin, point2 } = twoPointEnds(loc);
  const a = vec3Sub(point2, origin);
  const rotationMatrix = rotationMatrixFromXAxisToVector2(origin, point2);
  const length = f32(vec3Length(a));
  const scale = f32(length / f32(renderWi));
  const scalingMatrix = mat4Scale(mat4Identity(), [scale, scale, scale]);
  const translateMatrix = mat4Translate(mat4Identity(), origin);
  const matrix = mat4Multiply(mat4Multiply(translateMatrix, rotationMatrix), scalingMatrix);
  return { matrix, origin, point2, length, scale };
}

// port of src-core/models/TwoPointScreenLocation.cpp:85 TwoPointScreenLocation::TranslatePoint
// matrix * vec4(x, y, z, 1). ThreePointScreenLocation inherits it unchanged.
export function translatePoint(matrix: Mat4, p: Vec3): Vec3 {
  return transformPoint(matrix, p);
}
