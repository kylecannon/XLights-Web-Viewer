// MultiPoint model: one node at each point of a PolyPoint location (a
// MultiPointScreenLocation is a PolyPointScreenLocation without curves). The
// points are scaled into the model's 0..1 box and drawn through the
// location's main matrix. Behaviour is the pinned xLights source.
//
// Channels: with Dir="R" xLights counts down from the first string's start
// (InitLine with the base Model::NodesPerString, which is 1 for one string),
// so node offsets can be negative relative to StartChannel. They are kept as
// xLights has them.

import type { XmlElement } from '../xml.ts';
import { pugiInt } from '../attributes.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import { UnsupportedModelError } from './types.ts';
import type { ModelCommon, WorkNode } from './singleline.ts';
import { calcChannelsPerString, computeStringStartNode, finishModel, readModelCommon, resizeCoords, setNodeCount } from './singleline.ts';
import type { PolyPointScreenLocation } from './polypoint.ts';
import { prepareToDraw, readPolyPointScreenLocation } from './polypoint.ts';

const f = Math.fround;

export interface MultiPointParams {
  strings: number; // _strings
  hasIndivNodes: boolean; // _hasIndivNodes
  indivStartNodes: number[]; // _indivStartNodes
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:834 DeserializeMultiPoint
// ModelHeight is read there but nothing in MultiPointModel uses it.
export function readMultiPointParams(el: XmlElement): MultiPointParams {
  const strings = pugiInt(el, 'MultiStrings', 1);
  if (strings < 1) {
    // xLights indexes stringStartChan[0] of an empty list here.
    throw new UnsupportedModelError(`MultiStrings="${el.attrs.MultiStrings}" (no strings) is not supported`);
  }
  const p: MultiPointParams = { strings, hasIndivNodes: false, indivStartNodes: [] };
  // Individual Start Nodes
  if (strings > 1 && Object.hasOwn(el.attrs, 'MultiNode1')) {
    p.hasIndivNodes = true;
    for (let i = 0; i < strings; i++) {
      p.indivStartNodes.push(pugiInt(el, `MultiNode${i + 1}`, 0));
    }
  }
  return p;
}

// port of src-core/models/Model.cpp:1375 Model::SetStringStartChannels
// With StartChannel taken as 1. readModelCommon lets individual start channels
// through only for one string that starts at StartChannel, where this gives the
// same 0; individual start nodes move a string's start.
function multiPointStringStartChannels(common: ModelCommon, p: MultiPointParams, channelsPerString: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < p.strings; ++i) {
    if (p.hasIndivNodes && i < p.indivStartNodes.length) {
      let node = p.indivStartNodes[i];
      if (node < 1) node = 1;
      out.push((node - 1) * common.nodeChannelCount);
    } else {
      out.push(i * channelsPerString);
    }
  }
  return out;
}

// port of src-core/models/Model.cpp:1714 Model::NodesPerString(int)
// MultiPointModel does not override NodesPerString(), so the base one
// (Model.cpp:1708, returning 1) applies.
function nodesPerStringN(common: ModelCommon, p: MultiPointParams, nodeCount: number, string: number): number {
  const numStrings = p.strings;
  if (numStrings <= 1) {
    return 1; // Model::NodesPerString()
  }
  if (common.singleNode) {
    return 1;
  }
  let v1: number;
  let v2 = 0;
  if (p.hasIndivNodes) {
    v1 = p.indivStartNodes[string];
    if (string < numStrings - 1) {
      v2 = p.indivStartNodes[string + 1];
    }
  } else {
    v1 = computeStringStartNode(common, numStrings, nodeCount, string);
    if (string < numStrings - 1) {
      v2 = computeStringStartNode(common, numStrings, nodeCount, string + 1);
    }
  }
  const numNodes = string < numStrings - 1 ? v2 - v1 : nodeCount - v1 + 1;
  const ts = common.smartTs;
  return ts <= 1 ? numNodes : numNodes * ts;
}

// port of src-core/models/MultiPointModel.cpp:111 MultiPointModel::InitLine
function initLine(common: ModelCommon, p: MultiPointParams, numPoints: number, stringStartChan: number[]): { nodes: WorkNode[]; bufferWi: number } {
  const numStrings = 1;
  const numLights = numStrings * numPoints;
  const nodes = setNodeCount(common, numStrings, numPoints);
  const bufferWi = common.singleNode ? numStrings : numLights;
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
        chan += nodesPerStringN(common, p, nodeCount, lastStringNum) * common.nodeChannelCount;
        chan += chanIncr;
      }
    }
    nodes[n].actChan = chan;
    chan += chanIncr;
    // GetLightsPerNode() is 1 for a MultiPoint
    resizeCoords(nodes[n], common.singleNode ? numPoints : 1);
    for (const c of nodes[n].coords) {
      c.bufX = idx;
      c.bufY = 0;
    }
    idx++;
  }
  return { nodes, bufferWi };
}

// port of src-core/models/MultiPointModel.cpp:36 MultiPointModel::InitModel
// Sets RenderWi and RenderHt to 1.
export function initMultiPointModel(
  common: ModelCommon,
  p: MultiPointParams,
  loc: PolyPointScreenLocation,
  stringStartChan: number[],
): WorkNode[] {
  const { nodes, bufferWi } = initLine(common, p, loc.numPoints, stringStartChan);

  // calculate min/max for the model
  let minX = 100000.0;
  let minY = 100000.0;
  let minZ = 100000.0;
  let maxX = 0.0;
  let maxY = 0.0;
  let maxZ = 0.0;
  const pts = loc.points;
  for (let i = 0; i < loc.numPoints; ++i) {
    if (pts[i].x < minX) minX = pts[i].x;
    if (pts[i].y < minY) minY = pts[i].y;
    if (pts[i].z < minZ) minZ = pts[i].z;
    if (pts[i].x > maxX) maxX = pts[i].x;
    if (pts[i].y > maxY) maxY = pts[i].y;
    if (pts[i].z > maxZ) maxZ = pts[i].z;
  }
  const deltax = f(maxX - minX);
  const deltay = f(maxY - minY);
  const deltaz = f(maxZ - minZ);

  // normalize all the point data
  const pPos = pts.slice(0, loc.numPoints).map((pt) => ({
    x: deltax === 0 ? 0 : f(f(pt.x - minX) / deltax),
    y: deltay === 0 ? 0 : f(f(pt.y - minY) / deltay),
    z: deltaz === 0 ? 0 : f(f(pt.z - minZ) / deltaz),
  }));

  // place the nodes/coords along each line segment
  if (nodes.length > 0 && (bufferWi > 1 || nodes[0].coords.length > 1)) {
    // One point per node: a single-colour string is one node, every light at the first point.
    let i = 0;
    for (const n of nodes) {
      for (const c of n.coords) {
        c.screenX = pPos[i].x;
        c.screenY = pPos[i].y;
        c.screenZ = pPos[i].z;
      }
      i++;
    }
  } else if (nodes.length > 0) {
    // 1 node 1 light
    nodes[0].coords[0].screenY = 0.0;
    nodes[0].coords[0].screenX = 0.5;
  }
  return nodes;
}

// Model::Setup -> UpdateChannels -> InitModel for a MultiPoint, then
// PrepareToDraw and TranslatePoint on every light.
// port of src-core/models/Model.cpp:1085 Model::UpdateChannels
export const buildMultiPoint: ModelBuilder = (model: XmlElement, ctx: BuildContext): BuiltModel => {
  const warnings: string[] = [];
  const p = readMultiPointParams(model);
  // DeserializeMultiPoint reads MultiStrings String<n> values; InitLine uses
  // only the first string's start, but every one decides CouldComputeStartChannel.
  const common = readModelCommon(model, ctx, p.strings);
  // DeserializePolyPointScreenLocationAttributes with the default minPoints of 1.
  const loc = readPolyPointScreenLocation(model, 1);

  // GetNumStrings() is _strings; CalcChannelsPerString is the base one, over NodesPerString() = 1.
  const stringStartChan = multiPointStringStartChannels(common, p, calcChannelsPerString(common, 1));
  const nodes = initMultiPointModel(common, p, loc, stringStartChan);

  const { mainMatrix, centre } = prepareToDraw(loc, ctx.is3d, 1);
  return finishModel(nodes, mainMatrix, ctx.nodeChannels, warnings, centre);
};
