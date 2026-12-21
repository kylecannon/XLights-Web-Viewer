// Single Line model, plus the Model base-class pieces it and arches.ts share
// (node allocation, string start channels, the final model-to-world step).
//
// Channels: the model is built as if its StartChannel were 1, so every
// ActChan here is already the 0-based offset from the model's first channel
// that BuiltNode.offset wants.

import type { XmlElement } from '../xml.ts';
import { attrStr } from '../xml.ts';
import type { Mat4, Vec3 } from '../math.ts';
import type { BuildContext, BuiltModel, BuiltNode, ModelBuilder } from './types.ts';
import { UnsupportedModelError, matrixSpan } from './types.ts';
import {
  prepareTwoPoint,
  readAttrWithParmFallback,
  readLightsPerNodeAttr,
  readPositiveAttrWithParmFallback,
  readSmartTs,
  readTwoPointLocation,
  translatePoint,
  twoPointCentre,
  xmlAsInt,
} from './twopoint.ts';

const f32 = Math.fround;

// ---------------------------------------------------------------- Model base-class ports

// xLights Node::CoordStruct.
export interface WorkCoord {
  bufX: number;
  bufY: number;
  screenX: number;
  screenY: number;
  screenZ: number;
}

// The parts of xLights NodeBaseClass geometry needs.
export interface WorkNode {
  actChan: number; // relative to the model's first channel, unless absolute
  stringNum: number;
  coords: WorkCoord[];
  absolute?: true; // actChan is absolute (see BuiltNode.absolute)
}

// Model fields every builder here reads, after Model::Setup.
export interface ModelCommon {
  stringType: string;
  singleNode: boolean;
  singleChannel: boolean;
  isLtoR: boolean;
  isBtoT: boolean;
  smartTs: number;
  nodeChannelCount: number; // GetNodeChannelCount(StringType)
}

// port of src-core/models/Model.h:663 Model::HasSingleNode
export function hasSingleNode(strType: string): boolean {
  if (strType === 'Node Single Color') return false;
  if (strType === 'Superstring') return true;
  const nodes = ' Nodes';
  if (nodes.length > strType.length) return false;
  return !strType.includes(nodes);
}

// The common attributes as XmlDeserializingModelFactory::DeserializeCommonModelAttributes
// reads them, then the SingleNode/SingleChannel flags Model::Setup derives.
// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:354 DeserializeCommonModelAttributes (StartSide, Dir, StringType, Advanced)
// port of src-core/models/Model.cpp:1148 Model::Setup (SingleNode, SingleChannel)
//
// Individual start channels (Advanced="1") are absolute channel strings
// ("!Controller:N", ">Model:N", ...). Resolving them needs the whole show,
// which a builder does not see, so they are refused rather than silently
// ignored. The one exception: a builder that passes indivStartChannels, the
// number of String<n> values xLights reads for the model, accepts exactly one
// whose String1 is the same text as StartChannel. SetStringStartChannels then
// resolves string 0 to the model's start, as without Advanced.
export function readModelCommon(el: XmlElement, ctx: BuildContext, indivStartChannels?: number): ModelCommon {
  const startSide = attrStr(el, 'StartSide');
  const isBtoT = startSide === undefined ? true : startSide === 'B';
  const isLtoR = (attrStr(el, 'Dir') ?? 'L') !== 'R';
  const stringType = attrStr(el, 'StringType') ?? 'RGB Nodes';

  if (xmlAsInt(el, 'Advanced', 0) !== 0) {
    const start = attrStr(el, 'StartChannel') ?? '1';
    const s1 = attrStr(el, 'String1') ?? '';
    if (indivStartChannels === undefined) {
      throw new UnsupportedModelError(`Advanced="${attrStr(el, 'Advanced')}" (individual start channels) is not supported`);
    }
    if (indivStartChannels !== 1 || s1 !== start) {
      throw new UnsupportedModelError(
        `Advanced="1" (individual start channels) with ${indivStartChannels} string(s), String1="${s1}", StartChannel="${start}" is not supported`,
      );
    }
  }

  const ncc = ctx.channelsPerNode;
  return {
    stringType,
    singleNode: hasSingleNode(stringType),
    singleChannel: ncc === 1 && stringType !== 'Node Single Color',
    isLtoR,
    isBtoT,
    smartTs: readSmartTs(el),
    nodeChannelCount: ncc,
  };
}

// The number of String<n> values DeserializeCommonModelAttributes reads for a
// model with Advanced="1", for a model type that does not read them again.
// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:397
export function commonIndivStartChannelCount(el: XmlElement): number {
  let numStrings = readAttrWithParmFallback(el, 'NumStrings', 'parm1', '1');
  if (attrStr(el, 'NumStrings') === undefined && attrStr(el, 'parm1') === undefined) {
    for (const name of ['NumArches', 'NumCanes', 'NumChannels', 'DmxChannelCount']) {
      if (attrStr(el, name) !== undefined) {
        numStrings = xmlAsInt(el, name, 1);
        break;
      }
    }
  }
  return numStrings;
}

function newCoord(): WorkCoord {
  return { bufX: 0, bufY: 0, screenX: 0, screenY: 0, screenZ: 0 };
}

// Node::CoordVec::resize: keeps existing coords, default-initialises new ones.
export function resizeCoords(node: WorkNode, size: number): void {
  if (node.coords.length > size) {
    node.coords.length = size;
  }
  while (node.coords.length < size) {
    node.coords.push(newCoord());
  }
}

function newNode(stringNum: number, coordCount: number): WorkNode {
  const node: WorkNode = { actChan: 0, stringNum, coords: [] };
  resizeCoords(node, coordCount);
  return node;
}

// port of src-core/models/Model.cpp:2355 Model::SetNodeCount
// Geometry only: every node class built there has the same StringNum and Coords
// layout per branch, so the branches collapse to three.
export function setNodeCount(common: ModelCommon, numStrings: number, nodesPerString: number): WorkNode[] {
  const nodes: WorkNode[] = [];
  if (common.singleNode) {
    for (let n = 0; n < numStrings; ++n) {
      nodes.push(newNode(n, nodesPerString));
    }
  } else if (nodesPerString === 0) {
    nodes.push(newNode(0, 0));
  } else {
    const numnodes = numStrings * nodesPerString;
    for (let n = 0; n < numnodes; ++n) {
      nodes.push(newNode(Math.trunc(n / nodesPerString), 1));
    }
  }
  return nodes;
}

// port of src-core/models/Model.cpp:393 Model::GetNumPhysicalStrings
export function getNumPhysicalStrings(common: ModelCommon, numStrings: number): number {
  const ts = common.smartTs;
  if (ts <= 1) {
    return numStrings;
  }
  let strings = Math.trunc(numStrings / ts);
  if (strings === 0) strings = 1;
  return strings;
}

// port of src-core/models/Model.cpp:1396 Model::ComputeStringStartNode
export function computeStringStartNode(common: ModelCommon, numStrings: number, nodeCount: number, x: number): number {
  if (x === 0) return 1;
  const strings = getNumPhysicalStrings(common, numStrings);
  const nodesPerString = f32(f32(nodeCount) / f32(strings));
  return Math.trunc(f32(f32(x * nodesPerString) + 1));
}

// port of src-core/models/Model.cpp:1714 Model::NodesPerString(int string)
// nodesPerStringAll is the model's NodesPerString() override. Models here never
// have individual start nodes (_hasIndivNodes is set only for Custom, MultiPoint
// and Poly Line), so that branch is not ported.
export function nodesPerStringOf(
  common: ModelCommon,
  numStrings: number,
  nodeCount: number,
  string: number,
  nodesPerStringAll: number,
): number {
  if (numStrings <= 1) {
    return nodesPerStringAll;
  }
  if (common.singleNode) {
    return 1;
  }
  const v1 = computeStringStartNode(common, numStrings, nodeCount, string);
  let v2 = 0;
  if (string < numStrings - 1) {
    v2 = computeStringStartNode(common, numStrings, nodeCount, string + 1);
  }
  const numNodes = string < numStrings - 1 ? v2 - v1 : nodeCount - v1 + 1;
  const ts = common.smartTs;
  return ts <= 1 ? numNodes : numNodes * ts;
}

// port of src-core/models/Model.cpp:1364 Model::CalcChannelsPerString
export function calcChannelsPerString(common: ModelCommon, nodesPerStringAll: number): number {
  let channelsPerString = nodesPerStringAll * common.nodeChannelCount;
  if (common.singleChannel) channelsPerString = 1;
  else if (common.singleNode) channelsPerString = common.nodeChannelCount;
  return channelsPerString;
}

// port of src-core/models/Model.cpp:1375 Model::SetStringStartChannels
// With StartChannel = 1 and no start nodes, so the result is relative to the
// model. Individual start channels reach here only as one string at
// StartChannel (readModelCommon), which gives the same 0.
export function setStringStartChannels(numberOfStrings: number, channelsPerString: number): number[] {
  const startChannel = 1;
  const stringStartChan: number[] = [];
  for (let i = 0; i < numberOfStrings; ++i) {
    stringStartChan.push(startChannel - 1 + i * channelsPerString);
  }
  return stringStartChan;
}

// Applies the location matrix to every coord, as the 3D preview does
// (ApplyModelViewMatrices sets it as the model matrix; TranslatePoint is the
// CPU form), and computes the channel span.
// channelCount ports src-core/models/Model.cpp:1633 Model::GetLastChannel: the
// next chained model starts at GetLastChannel() + 1, so the span is
// max(ActChan + chanCount) relative to the model start, absolute nodes left out.
// centre is the location's GetH/V/DcenterPos (types.ts ModelPlacement); the
// location's TranslatePoint is the matrix.
export function finishModel(nodes: WorkNode[], matrix: Mat4, chanPerNode: number, warnings: string[], centre: Vec3): BuiltModel {
  const built: BuiltNode[] = [];
  let channelCount = 0;
  for (const n of nodes) {
    const coords = n.coords.map((c) => translatePoint(matrix, [c.screenX, c.screenY, c.screenZ]));
    if (n.absolute === true) {
      built.push({ offset: n.actChan, coords, absolute: true });
      continue;
    }
    built.push({ offset: n.actChan, coords });
    channelCount = Math.max(channelCount, n.actChan + chanPerNode);
  }
  return { nodes: built, channelCount, warnings, placement: { matrix, centre, span: matrixSpan(matrix) } };
}

// ---------------------------------------------------------------- Single Line

export interface SingleLineParams {
  numStrings: number; // _numStrings
  nodesPerString: number; // _nodesPerString
  lightsPerNode: number; // _lightsPerNode
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:863 DeserializeSingleLine
export function readSingleLineParams(el: XmlElement): SingleLineParams {
  return {
    numStrings: readPositiveAttrWithParmFallback(el, 'NumStrings', 'parm1', '1'),
    nodesPerString: readPositiveAttrWithParmFallback(el, 'NodesPerString', 'parm2', '50'),
    lightsPerNode: readLightsPerNodeAttr(el),
  };
}

// port of src-core/models/SingleLineModel.cpp:144 SingleLineModel::NodesPerString
export function singleLineNodesPerString(common: ModelCommon, p: SingleLineParams): number {
  if (common.singleNode) {
    return 1;
  }
  const ts = common.smartTs;
  if (ts <= 1) {
    return p.nodesPerString;
  }
  return p.nodesPerString * ts;
}

export interface SingleLineLayout {
  nodes: WorkNode[];
  bufferWi: number;
  bufferHt: number;
}

// port of src-core/models/SingleLineModel.cpp:159 SingleLineModel::InitLine
export function initLine(common: ModelCommon, p: SingleLineParams, stringStartChan: number[]): SingleLineLayout {
  const numLights = p.numStrings * p.nodesPerString;
  const nodes = setNodeCount(common, p.numStrings, p.nodesPerString);
  const bufferHt = 1;
  const bufferWi = common.singleNode ? p.numStrings : numLights;
  let lastStringNum = -1;
  let chan = 0;
  let chanIncr = common.nodeChannelCount;
  const nodeCount = nodes.length;
  if (!common.isLtoR) {
    chanIncr = -chanIncr;
  }

  let idx = 0;
  for (let n = 0; n < nodeCount; n++) {
    if (nodes[n].stringNum !== lastStringNum) {
      lastStringNum = nodes[n].stringNum;
      chan = stringStartChan[lastStringNum];
      if (!common.isLtoR) {
        const nps = nodesPerStringOf(common, p.numStrings, nodeCount, lastStringNum, singleLineNodesPerString(common, p));
        chan += nps * common.nodeChannelCount;
        chan += chanIncr;
      }
    }
    nodes[n].actChan = chan;
    chan += chanIncr;
    resizeCoords(nodes[n], common.singleNode ? p.nodesPerString : p.lightsPerNode);
    for (const c of nodes[n].coords) {
      c.bufX = idx;
      c.bufY = 0;
    }
    idx++;
  }
  return { nodes, bufferWi, bufferHt };
}

// port of src-core/models/SingleLineModel.cpp:116 SingleLineModel::InitModel
// Returns the nodes with screen coords and the RenderWi it sets.
export function initSingleLineModel(
  common: ModelCommon,
  p: SingleLineParams,
  stringStartChan: number[],
): { nodes: WorkNode[]; renderWi: number; renderHt: number } {
  const { nodes, bufferWi } = initLine(common, p, stringStartChan);

  if (nodes.length > 0 && (bufferWi > 1 || nodes[0].coords.length > 1)) {
    const lightcount = bufferWi * nodes[0].coords.length;
    const bulbOffset = f32(bufferWi / (lightcount - 1.0));
    let currentX = 0;
    for (const n of nodes) {
      for (const c of n.coords) {
        c.screenY = 0;
        c.screenX = currentX;
        currentX = f32(currentX + bulbOffset);
      }
    }
  } else if (nodes.length > 0) {
    // 1 node 1 light
    nodes[0].coords[0].screenY = 0.0;
    nodes[0].coords[0].screenX = 0.5;
  }
  return { nodes, renderWi: bufferWi, renderHt: 1 };
}

// Model::Setup -> UpdateChannels -> InitModel for a Single Line, then
// PrepareToDraw(true, false) and TranslatePoint on every light.
// port of src-core/models/Model.cpp:1085 Model::UpdateChannels
export const buildSingleLine: ModelBuilder = (model: XmlElement, ctx: BuildContext): BuiltModel => {
  const warnings: string[] = [];
  const common = readModelCommon(model, ctx);
  const p = readSingleLineParams(model);
  const loc = readTwoPointLocation(model);

  const channelsPerString = calcChannelsPerString(common, singleLineNodesPerString(common, p));
  const stringStartChan = setStringStartChannels(p.numStrings, channelsPerString);
  const { nodes, renderWi } = initSingleLineModel(common, p, stringStartChan);

  const prepared = prepareTwoPoint(loc, renderWi);
  return finishModel(nodes, prepared.matrix, common.nodeChannelCount, warnings, twoPointCentre(loc));
};
