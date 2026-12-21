// BoxedScreenLocation: the location class of the models placed by a centre,
// scale and rotation (Custom, Window Frame, Matrix, Tree and others), plus the
// shared pieces of xLights' Model class those builders need: the pugixml
// attribute readers, the common model attributes (StartSide, Dir, StringType),
// the string start channels, and the hand-off from model-local node
// coordinates to world space.
//
// World positions follow what the xLights preview draws: the node's local
// screenX/Y/Z multiplied by GetModelViewMatrix (the matrix ApplyModelViewMatrices
// applies to the node vertices). In 3D this equals TranslatePoint with draw_3d
// true, except for one quirk ported as it is: Init() zeroes an Euler angle
// outside -180..180 but the rotate_quat TranslatePoint uses was built before
// that, so only the drawn matrix sees the zeroed angle. The viewer uses the
// drawn matrix.

import type { XmlElement } from '../xml.ts';
import { child } from '../xml.ts';
import type { Mat4, Vec3 } from '../math.ts';
import { mat4Identity, mat4Multiply, mat4Rotate, mat4Scale, mat4Translate, radians, transformPoint } from '../math.ts';
import type { BuildContext, BuiltModel, BuiltNode } from './types.ts';
import { UnsupportedModelError } from './types.ts';

// ---------------------------------------------------------------- pugixml attribute semantics

// C strtol(s, nullptr, 10): leading whitespace, optional sign, decimal digits;
// no digits gives 0.
export function strtol(s: string): number {
  const m = /^[ \t\n\v\f\r]*([+-]?)(\d*)/.exec(s);
  if (!m || m[2] === '') return 0;
  const v = parseInt(m[2], 10);
  return m[1] === '-' ? -v : v;
}

// pugi::xml_attribute::as_string(def): the value when the attribute exists
// (even if empty), def when it does not.
export function pugiStr(el: XmlElement, name: string, def: string): string {
  const v = el.attrs[name];
  return v === undefined ? def : v;
}

// pugi::xml_attribute::as_int(def): def when missing; otherwise pugixml's
// string_to_integer, which reads like strtol and also takes a 0x prefix.
export function pugiInt(el: XmlElement, name: string, def: number): number {
  const v = el.attrs[name];
  if (v === undefined) return def;
  const hex = /^[ \t\n\r]*([+-]?)0[xX]([0-9a-fA-F]+)/.exec(v);
  if (hex) {
    const h = parseInt(hex[2], 16);
    return hex[1] === '-' ? -h : h;
  }
  return strtol(v);
}

// pugi::xml_attribute::as_float(def): def when missing; otherwise strtod cast
// to float (an unparsable value reads as 0).
export function pugiFloat(el: XmlElement, name: string, def: number): number {
  const v = el.attrs[name];
  if (v === undefined) return Math.fround(def);
  const f = parseFloat(v);
  return Math.fround(Number.isNaN(f) ? 0 : f);
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:86 ReadAttrWithParmFallback
export function readAttrWithParmFallback(el: XmlElement, newAttr: string, parmAttr: string, def: string): number {
  if (el.attrs[newAttr] !== undefined) {
    return strtol(pugiStr(el, newAttr, def));
  }
  return strtol(pugiStr(el, parmAttr, def));
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:94 ReadPositiveAttrWithParmFallback
export function readPositiveAttrWithParmFallback(el: XmlElement, newAttr: string, parmAttr: string, def: string): number {
  return Math.max(1, readAttrWithParmFallback(el, newAttr, parmAttr, def));
}

// ---------------------------------------------------------------- location

export interface BoxedLocation {
  worldPos: Vec3;
  scale: Vec3;
  // Euler angles in degrees after BoxedScreenLocation::Init (what the drawn matrix uses).
  rotate: Vec3;
}

// port of src-core/XmlSerializer/XmlSerializeFunctions.cpp:27 DeserializeModelScreenLocationAttributes
// followed by src-core/models/BoxedScreenLocation.cpp:61 BoxedScreenLocation::Init
// The current serializer reads only WorldPosX/Y/Z, ScaleX/Y/Z and RotateX/Y/Z.
// The pre-2017 offsetXpct/offsetYpct/PreviewScale/PreviewRotation attributes
// are no longer read by xLights, so a model with only those sits at the origin
// there too.
export function readBoxedLocation(el: XmlElement): BoxedLocation {
  return initBoxedLocation(readBoxedLocationAttrs(el));
}

// The location as the deserializer stores it, before Init; a model's
// deserializer may change it in between (Sphere rescales it).
export function readBoxedLocationAttrs(el: XmlElement): BoxedLocation {
  return {
    worldPos: [pugiFloat(el, 'WorldPosX', 0), pugiFloat(el, 'WorldPosY', 0), pugiFloat(el, 'WorldPosZ', 0)],
    scale: [pugiFloat(el, 'ScaleX', 1), pugiFloat(el, 'ScaleY', 1), pugiFloat(el, 'ScaleZ', 1)],
    rotate: [pugiFloat(el, 'RotateX', 0), pugiFloat(el, 'RotateY', 0), pugiFloat(el, 'RotateZ', 0)],
  };
}

// port of src-core/models/BoxedScreenLocation.cpp:61 BoxedScreenLocation::Init
export function initBoxedLocation(raw: BoxedLocation): BoxedLocation {
  let [wx, wy, wz] = raw.worldPos;
  let [sx, sy, sz] = raw.scale;
  let [rx, ry, rz] = raw.rotate;

  if (!Number.isFinite(wx)) wx = 0;
  if (!Number.isFinite(wy)) wy = 0;
  if (!Number.isFinite(wz)) wz = 0;
  if (sx < 0) sx = 1;
  if (sy < 0) sy = 1;
  if (sz < 0) sz = 1;
  if (rx < -180 || rx > 180) rx = 0;
  if (ry < -180 || ry > 180) ry = 0;
  if (rz < -180 || rz > 180) rz = 0;
  return { worldPos: [wx, wy, wz], scale: [sx, sy, sz], rotate: [rx, ry, rz] };
}

// port of src-core/models/BoxedScreenLocation.cpp:148 BoxedScreenLocation::GetModelViewMatrix
// The model-local to world matrix the preview draws a boxed model's nodes with.
// perspective (radians) is the 2D-only tilt Tree and deep Custom models set; it
// is ignored when is3d is true, as in xLights.
export function boxedMatrix(loc: BoxedLocation, is3d: boolean, perspective: number): Mat4 {
  let m = mat4Translate(mat4Identity(), [loc.worldPos[0], loc.worldPos[1], is3d ? loc.worldPos[2] : 0]);
  m = mat4Rotate(m, radians(loc.rotate[2]), [0, 0, 1]);
  m = mat4Rotate(m, radians(loc.rotate[1]), [0, 1, 0]);
  m = mat4Rotate(m, radians(loc.rotate[0]), [1, 0, 0]);
  m = mat4Scale(m, loc.scale);
  if (!is3d && perspective !== 0) {
    m = mat4Rotate(m, perspective, [1, 0, 0]);
  }
  return m;
}

// The world matrix of any boxed object (a model or a view object such as the
// house Mesh) read straight from its XML element. Defaults to the 3D layout.
export function boxedWorldMatrix(el: XmlElement, is3d: boolean = true, perspective: number = 0): Mat4 {
  return boxedMatrix(readBoxedLocation(el), is3d, perspective);
}

// ---------------------------------------------------------------- common model attributes

// port of src-core/models/Model.h:663 Model::HasSingleNode
// True for dumb strings and traditional strings (one node per string).
export function hasSingleNode(stringType: string): boolean {
  if (stringType === 'Node Single Color') return false;
  if (stringType === 'Superstring') return true;
  const nodes = ' Nodes';
  if (nodes.length > stringType.length) return false;
  return stringType.indexOf(nodes) < 0;
}

export interface CommonModel {
  stringType: string;
  isBotToTop: boolean;
  isLtoR: boolean;
  singleNode: boolean;
  singleChannel: boolean;
  ncc: number; // channels per node, GetNodeChannelCount(StringType)
  smartTs: number; // ControllerConnection ts
  hasIndivChans: boolean;
  lowDefFactor: number;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:354 DeserializeCommonModelAttributes
// (the parts that shape node layout) and the flags src-core/models/Model.cpp:1148
// Model::Setup derives from StringType.
export function readCommonModel(el: XmlElement, ctx: BuildContext): CommonModel {
  let isBotToTop: boolean;
  if (el.attrs.StartSide !== undefined) {
    isBotToTop = pugiStr(el, 'StartSide', 'B') === 'B';
  } else {
    isBotToTop = true;
  }
  const isLtoR = pugiStr(el, 'Dir', 'L') !== 'R';
  const stringType = pugiStr(el, 'StringType', 'RGB Nodes');
  const ncc = ctx.channelsPerNode;
  const singleNode = hasSingleNode(stringType);
  const singleChannel = ncc === 1 && stringType !== 'Node Single Color';
  const cc = child(el, 'ControllerConnection');
  const smartTs = cc ? pugiInt(cc, 'ts', 0) : 0;
  const hasIndivChans = pugiInt(el, 'Advanced', 0) !== 0;
  const lowDefFactor = pugiInt(el, 'LowDefinition', 100);
  return { stringType, isBotToTop, isLtoR, singleNode, singleChannel, ncc, smartTs, hasIndivChans, lowDefFactor };
}

// port of src-core/models/Model.cpp:1364 Model::CalcChannelsPerString
export function calcChannelsPerString(nodesPerString: number, cm: CommonModel): number {
  let channelsPerString = nodesPerString * cm.ncc;
  if (cm.singleChannel) channelsPerString = 1;
  else if (cm.singleNode) channelsPerString = cm.ncc;
  return channelsPerString;
}

// Individual start channels (Advanced="1") put each string at an absolute
// channel resolved against the controllers, which a builder cannot express as
// an offset from the model start. One string whose String1 equals StartChannel
// lands where the plain start channel would, so that case builds; any other
// use throws, as readModelCommon (singleline.ts) does. That includes a missing
// or empty String1, which xLights reads as channel 1.
export function checkIndividualStartChannels(el: XmlElement, cm: CommonModel, numStrings: number): void {
  if (!cm.hasIndivChans) return;
  const start = pugiStr(el, 'StartChannel', '1');
  const s1 = pugiStr(el, 'String1', '');
  if (numStrings > 1 || s1 !== start) {
    throw new UnsupportedModelError(
      `Advanced="1" (individual start channels) with ${numStrings} string(s), String1="${s1}", StartChannel="${start}" is not supported`,
    );
  }
}

// port of src-core/models/Model.cpp:1375 Model::SetStringStartChannels
// With StartChannel taken as 1, so every value is relative to the model's
// first channel (0-based). Individual start channels are screened out by
// checkIndividualStartChannels; individual start nodes belong to Custom, which
// overrides this.
export function stringStartChannels(numberOfStrings: number, channelsPerString: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < numberOfStrings; ++i) {
    out.push(i * channelsPerString);
  }
  return out;
}

// ---------------------------------------------------------------- local nodes to BuiltModel

// xLights NodeBaseClass::CoordStruct: buffer position and model-local screen position.
export interface LocalCoord {
  bufX: number;
  bufY: number;
  x: number;
  y: number;
  z: number;
}

export interface LocalNode {
  actChan: number; // relative to the model's first channel, unless absolute
  chanCnt: number;
  coords: LocalCoord[];
  absolute?: true; // actChan is absolute (see BuiltNode.absolute)
}

export function newCoord(): LocalCoord {
  return { bufX: 0, bufY: 0, x: 0, y: 0, z: 0 };
}

// Common warnings for options a boxed builder sees but the house preview does
// not apply the way the builder does.
export function commonWarnings(el: XmlElement): string[] {
  const w: string[] = [];
  const mp = pugiStr(el, 'MotionParent', '');
  if (mp !== '') w.push(`MotionParent="${mp}" is ignored: the model is placed at its saved position`);
  if (el.attrs.WorldPosX === undefined && el.attrs.offsetXpct !== undefined) {
    w.push('legacy offsetXpct/offsetYpct position without WorldPosX: current xLights ignores it and places the model at the origin');
  }
  return w;
}

// The span (types.ts ModelPlacement) of a boxed model. Its TranslatePoint is
// not the drawn matrix: it scales, turns by rotate_quat, which
// DeserializeModelScreenLocationAttributes builds from the Euler angles as
// the file gives them (before Init zeroes one outside -180..180), and in 2D
// tilts by the perspective after turning, where the drawn matrix tilts first.
// port of src-core/models/BoxedScreenLocation.cpp:104 BoxedScreenLocation::TranslatePoint
// with src-core/XmlSerializer/XmlSerializeFunctions.cpp:27 DeserializeModelScreenLocationAttributes (SetRotation)
export function boxedSpan(loc: BoxedLocation, rotateAsRead: Vec3, is3d: boolean, perspective: number): number {
  let r = mat4Rotate(mat4Identity(), radians(rotateAsRead[2]), [0, 0, 1]);
  r = mat4Rotate(r, radians(rotateAsRead[1]), [0, 1, 0]);
  r = mat4Rotate(r, radians(rotateAsRead[0]), [1, 0, 0]);
  if (!is3d) r = mat4Multiply(mat4Rotate(mat4Identity(), perspective, [1, 0, 0]), r);
  const a = transformPoint(r, [2 * loc.scale[0], 2 * loc.scale[1], 2 * loc.scale[2]]);
  return Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2]));
}

// Applies the boxed transform to every node and produces the contract's
// BuiltModel. Local screen coordinates are float in xLights (CoordStruct), so
// they are rounded to float32 before the transform.
export function finishBoxedModel(
  el: XmlElement,
  ctx: BuildContext,
  nodes: LocalNode[],
  perspective: number,
  warnings: string[],
): BuiltModel {
  return finishBoxedModelAt(readBoxedLocation(el), ctx, nodes, perspective, warnings, readBoxedLocationAttrs(el).rotate);
}

// finishBoxedModel with the location given rather than read from the element.
// rotateAsRead: the Euler angles as the file gives them (boxedSpan).
export function finishBoxedModelAt(
  loc: BoxedLocation,
  ctx: BuildContext,
  nodes: LocalNode[],
  perspective: number,
  warnings: string[],
  rotateAsRead: Vec3 = loc.rotate,
): BuiltModel {
  const m = boxedMatrix(loc, ctx.is3d, perspective);
  // centre: port of src-core/models/BoxedScreenLocation.h:68 GetHcenterPos (and :71, :74)
  const centre: Vec3 = [loc.worldPos[0], loc.worldPos[1], loc.worldPos[2]];
  const placement = { matrix: m, centre, span: boxedSpan(loc, rotateAsRead, ctx.is3d, perspective) };
  const built: BuiltNode[] = [];
  let channelCount = 0;
  for (const n of nodes) {
    const coords: Vec3[] = n.coords.map((c) => transformPoint(m, [Math.fround(c.x), Math.fround(c.y), Math.fround(c.z)]));
    if (n.absolute === true) {
      built.push({ offset: n.actChan, coords, absolute: true });
      continue;
    }
    built.push({ offset: n.actChan, coords });
    channelCount = Math.max(channelCount, n.actChan + n.chanCnt);
  }
  return { nodes: built, channelCount, warnings, placement };
}
