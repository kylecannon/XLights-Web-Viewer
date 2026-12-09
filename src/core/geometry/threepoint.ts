// ThreePointScreenLocation: a TwoPoint line plus a height (the third point),
// an angle, a shear and RotateX. Arches use it with modelHandleHeight = true
// (the height scales the model's own Y in SetArchCoord, not the matrix) and
// supportsAngle = true, supportsShear = false.

import type { XmlElement } from '../xml.ts';
import type { Mat4, Vec3 } from '../math.ts';
import {
  mat4Identity,
  mat4Multiply,
  mat4Rotate,
  mat4Scale,
  mat4ShearY,
  mat4Translate,
  radians,
  rotationMatrixFromXAxisToVector,
  vec3Length,
  vec3Sub,
} from '../math.ts';
import type { TwoPointLocation } from './twopoint.ts';
import { readTwoPointLocation, twoPointEnds, xmlAsFloat, xmlAsInt } from './twopoint.ts';

const f32 = Math.fround;

export interface ThreePointLocation extends TwoPointLocation {
  height: number; // ThreePointScreenLocation::height (GetMHeight)
  angle: number; // int degrees
  shear: number;
}

// The per-model switches the model's constructor sets on its screen location.
export interface ThreePointOptions {
  modelHandleHeight: boolean;
  supportsShear: boolean;
}

// port of src-core/XmlSerializer/XmlSerializeFunctions.cpp:59 DeserializeThreePointScreenLocationAttributes
export function readThreePointLocation(el: XmlElement): ThreePointLocation {
  return {
    ...readTwoPointLocation(el),
    angle: xmlAsInt(el, 'Angle', 0),
    height: xmlAsFloat(el, 'Height', 1.0),
    shear: xmlAsFloat(el, 'Shear', 0.0),
  };
}

export interface PreparedThreePoint {
  matrix: Mat4;
  origin: Vec3;
  point2: Vec3;
  scale: number;
  swapped: boolean;
}

// port of src-core/models/ThreePointScreenLocation.h:40ThreePointScreenLocation::GetYShear
export function threePointYShear(loc: ThreePointLocation, opts: ThreePointOptions): number {
  return opts.supportsShear ? loc.shear : 0.0;
}

// port of src-core/models/ThreePointScreenLocation.cpp:101 ThreePointScreenLocation::PrepareToDraw
// is_3d = true, allow_selected = false (is_3d does not change the matrix).
// renderWi is the RenderWi the model's InitModel set through SetRenderSize.
export function prepareThreePoint(loc: ThreePointLocation, renderWi: number, opts: ThreePointOptions): PreparedThreePoint {
  const { origin, point2 } = twoPointEnds(loc);

  let point2Calc = point2;
  let originCalc = origin;
  let swapped = false;
  if (loc.x2 < 0) {
    // green square right of blue square
    point2Calc = origin;
    originCalc = point2;
    swapped = true;
  }

  const a = vec3Sub(point2Calc, originCalc);
  const scale = f32(f32(vec3Length(a)) / f32(renderWi));
  let rotationMatrix = rotationMatrixFromXAxisToVector(a);

  const scalingMatrix = opts.modelHandleHeight
    ? mat4Scale(mat4Identity(), [scale, scale, scale])
    : mat4Scale(mat4Identity(), [scale, f32(scale * loc.height), scale]);
  let shearMatrix = mat4Identity();
  if (opts.supportsShear) {
    shearMatrix = mat4ShearY(threePointYShear(loc, opts));
  }
  const rotateY = mat4Rotate(mat4Identity(), radians(180), [0, 1, 0]);
  const rotateX = mat4Rotate(mat4Identity(), radians(loc.rotateX), [1, 0, 0]);
  const translateMatrix = mat4Translate(mat4Identity(), origin);
  if (swapped) {
    rotationMatrix = mat4Multiply(rotationMatrix, rotateY);
  }
  let matrix = mat4Multiply(translateMatrix, rotationMatrix);
  matrix = mat4Multiply(matrix, rotateX);
  matrix = mat4Multiply(matrix, shearMatrix);
  matrix = mat4Multiply(matrix, scalingMatrix);
  return { matrix, origin, point2, scale, swapped };
}
