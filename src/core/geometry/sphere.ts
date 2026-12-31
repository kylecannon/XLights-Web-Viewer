// Sphere model: a vertical matrix whose strands run from pole to pole round
// a sphere, placed by a boxed location.

import type { XmlElement } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import type { BoxedLocation } from './boxed.ts';
import {
  commonWarnings,
  finishBoxedModelAt,
  initBoxedLocation,
  pugiInt,
  pugiStr,
  readBoxedLocationAttrs,
  readCommonModel,
  strtol,
} from './boxed.ts';
import type { MatrixLayout, MatrixParams } from './matrix.ts';
import { initVMatrix, matrixStringStartChannels, readMatrixAttrs } from './matrix.ts';

const f32 = Math.fround;

// SphereModel::InitModel: screenLocation.SetPerspective2D(0.1f)
const SPHERE_PERSPECTIVE_2D = f32(0.1);

export interface SphereParams {
  startLatitude: number;
  endLatitude: number;
  degrees: number;
}

// port of src-core/utils/UtilFunctions.h:153 toRadians (the argument is a float)
function toRadians(degrees: number): number {
  return (2.0 * Math.PI * f32(degrees)) / 360.0;
}

// port of src-core/models/SphereModel.cpp:43 SphereModel::SetSphereCoord
// Mutates the coordinates of layout.nodes in place.
export function setSphereCoord(layout: MatrixLayout, s: SphereParams): void {
  const BufferWi = layout.bufferWi;
  const BufferHt = layout.bufferHt;
  if (BufferWi < 1) return;
  if (BufferHt < 1) return;
  // BufferWi is the number of "spokes" and thus should not have any impact on the
  // shape of the sphere. We'll use the "max" of the two so we have
  // the highest number of pixels to work with
  const RenderMx = Math.max(BufferHt, BufferWi) / 1.8;
  const radians = toRadians(360);
  const radius = RenderMx / 2.0;
  const remove = toRadians(360.0 - s.degrees);
  const fudge = toRadians((360.0 - s.degrees) / BufferWi);
  const HStartAngle = radians / 4.0 + 0.003 - remove / 2.0;
  const HAngleIncr = (-radians + remove - fudge) / BufferWi;
  const VStartAngle = toRadians(s.startLatitude - 90);
  const VAngleIncr = (toRadians(-1 * s.startLatitude) + toRadians(s.endLatitude)) / (BufferHt - 1);
  for (const n of layout.nodes) {
    for (const c of n.coords) {
      const hangle = HStartAngle + c.bufX * HAngleIncr;
      const vangle = VStartAngle + c.bufY * VAngleIncr;
      const sv = Math.sin(vangle);
      c.x = radius * Math.cos(hangle) * sv;
      c.z = radius * Math.sin(hangle) * sv;
      c.y = radius * Math.cos(vangle);
    }
  }
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:946 (the versionNumber check in DeserializeSphere)
// Spheres saved before model position version 8 had a flatter shape; xLights
// scales their saved size so they keep the size they had. Applied to the
// location as read, before BoxedScreenLocation::Init.
function legacySphereScale(el: XmlElement, p: MatrixParams, loc: BoxedLocation): BoxedLocation {
  const version = pugiStr(el, 'versionNumber', '');
  if (version !== '' && strtol(version) >= 8) return loc;
  const nodesPerString = p.nodesPerString;
  let strandsPerString = p.strandsPerString;
  if (strandsPerString < 1) strandsPerString = 1;
  if (strandsPerString > nodesPerString) strandsPerString = nodesPerString;
  const pixelsPerStrand = strandsPerString > 0 ? Math.trunc(nodesPerString / strandsPerString) : nodesPerString;
  const numStrands = p.numStrings * strandsPerString;
  const bufferHt = pixelsPerStrand;
  const bufferWi = numStrands;
  const mx = Math.max(bufferHt, bufferWi);
  if (mx <= 0) return loc;
  const htOverMax = f32(f32(bufferHt) / f32(mx));
  const xz = f32(htOverMax / f32(1.8));
  const [sx, sy, sz] = loc.scale;
  return { ...loc, scale: [f32(sx * xz), f32(sy * htOverMax), f32(sz * xz)] };
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:935 XmlDeserializingModelFactory::DeserializeSphere
// and src-core/models/SphereModel.cpp:36 SphereModel::InitModel
// InitSingleChannelModel only rewrites buffer coordinates, so it does not move
// nodes. LowDefinition does: when xLights' Low Definition Render preference is
// on, InitVMatrix shrinks BufferWi/BufferHt and every bufX/bufY
// (MatrixModel.cpp:157, :291-292), and SetSphereCoord places the lights from
// those (SphereModel.cpp:43-90). The viewer cannot read that preference, so it
// draws the full definition sphere and says so.
export const buildSphere: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const cm = readCommonModel(el, ctx);
  const warnings = commonWarnings(el);
  // Model::ApplyLowDefinition (Model.cpp:378): SupportsLowDefinitionRender is
  // !SingleNode for a Sphere (MatrixModel.h:30).
  if (cm.lowDefFactor !== 100 && !cm.singleNode) {
    warnings.push(
      `LowDefinition="${cm.lowDefFactor}" is drawn at full definition; with xLights' Low Definition Render preference on, xLights draws this Sphere with fewer meridians and rings, lights doubled up`,
    );
  }
  const p: MatrixParams = { ...readMatrixAttrs(el, cm), vMatrix: true };
  const s: SphereParams = {
    startLatitude: pugiInt(el, 'StartLatitude', -86),
    endLatitude: pugiInt(el, 'EndLatitude', 86),
    degrees: pugiInt(el, 'Degrees', 360),
  };
  const loc = initBoxedLocation(legacySphereScale(el, p, readBoxedLocationAttrs(el)));
  const ssc = matrixStringStartChannels(ctx, p);
  const layout = initVMatrix(p, ssc);
  setSphereCoord(layout, s);
  return finishBoxedModelAt(loc, ctx, layout.nodes, SPHERE_PERSPECTIVE_2D, warnings, readBoxedLocationAttrs(el).rotate);
};
