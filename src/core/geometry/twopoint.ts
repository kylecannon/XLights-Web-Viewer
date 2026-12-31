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
import { attrStr, children } from '../xml.ts';
import { pugiFloat, pugiInt, readPositiveAttrWithParmFallback } from '../attributes.ts';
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

// The attribute readers, by the names the line-shaped builders call them.
export { pugiFloat as xmlAsFloat, pugiInt as xmlAsInt, readAttrWithParmFallback, readPositiveAttrWithParmFallback, strtol as strtol10 } from '../attributes.ts';

const f32 = Math.fround;

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:104 ReadLightsPerNodeAttr
export function readLightsPerNodeAttr(el: XmlElement): number {
  return Math.min(1000, readPositiveAttrWithParmFallback(el, 'LightsPerNode', 'parm3', '1'));
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:119 IsPre2026Serializer
export function isPre2026Serializer(el: XmlElement): boolean {
  const ver = attrStr(el, 'SourceVersion') ?? '';
  return ver === '' || ver < '2026.04';
}

// The SmartRemoteTs ("ts") value from the model's <ControllerConnection>
// children, as XmlDeserializingModelFactory::DeserializeControllerConnection
// reads it (src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:332) from
// each in turn, so the last one wins. 0 when absent.
export function readSmartTs(el: XmlElement): number {
  const cc = children(el, 'ControllerConnection').at(-1);
  return cc ? pugiInt(cc, 'ts', 0) : 0;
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
    worldPos: [pugiFloat(el, 'WorldPosX', 0), pugiFloat(el, 'WorldPosY', 0), pugiFloat(el, 'WorldPosZ', 0)],
    x2: pugiFloat(el, 'X2', 0),
    y2: pugiFloat(el, 'Y2', 0),
    z2: pugiFloat(el, 'Z2', 0),
    rotateX: pugiFloat(el, 'RotateX', 0),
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
