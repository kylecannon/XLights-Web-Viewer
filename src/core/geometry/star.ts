// Star model: one or more layers of a star outline, each layer's nodes spread
// by arc length along its 2 * StarPoints segments, placed by a boxed location.
// Line numbers are of the xLights commit tools/xlights-oracle/XLIGHTS_COMMIT pins.

import type { XmlElement } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import type { CommonModel, LocalNode } from './boxed.ts';
import {
  calcChannelsPerString,
  checkIndividualStartChannels,
  commonWarnings,
  finishBoxedModel,
  newCoord,
  pugiFloat,
  pugiInt,
  pugiStr,
  readAttrWithParmFallback,
  readCommonModel,
  readPositiveAttrWithParmFallback,
  stringStartChannels,
} from './boxed.ts';
import { parseLayerSizes } from './arches.ts';

const f32 = Math.fround;

export interface StarParams {
  numStrings: number; // _numStrings
  nodesPerString: number; // _nodesPerString
  starPoints: number; // _starPoints, as read (InitModel raises it to 2)
  layerSizes: number[]; // layerSizes, as read
  startLocation: string; // _starStartLocation
  starRatio: number; // _starRatio (float)
  innerPercent: number; // _innerPercent (int; -1 means 100 / layers)
}

// port of src-core/models/StarModel.cpp:31 StarModel::ConvertFromDirStartSide
// dir and startSide are the strings Model keeps (Model.h:340 _startSide "B",
// :341 _dir "L"), compared as strings: Dir="X" is not "L" here although
// IsLtoR reads it as left to right.
export function convertFromDirStartSide(dir: string, startSide: string): string {
  if (dir === 'L' && startSide === 'B') {
    return 'Bottom Ctr-CW';
  }
  if (dir === 'L') {
    return 'Top Ctr-CCW';
  }
  if (startSide === 'B') {
    return 'Bottom Ctr-CCW';
  }
  return 'Top Ctr-CW';
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:994 XmlDeserializingModelFactory::DeserializeStar
// with the Dir and StartSide strings src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:354
// DeserializeCommonModelAttributes sets.
export function readStarParams(el: XmlElement): StarParams {
  const numStrings = readPositiveAttrWithParmFallback(el, 'NumStrings', 'parm1', '1');
  const nodesPerString = readPositiveAttrWithParmFallback(el, 'NodesPerString', 'parm2', '1');
  const starPoints = readAttrWithParmFallback(el, 'StarPoints', 'parm3', '5');

  // convert old star sizes to new Layer sizes setting
  let layerSizesText: string;
  if (el.attrs.starSizes !== undefined) {
    layerSizesText = pugiStr(el, 'starSizes', '');
  } else {
    layerSizesText = pugiStr(el, 'LayerSizes', '');
  }
  const layerSizes = parseLayerSizes(layerSizesText);

  let startLocation = pugiStr(el, 'StarStartLocation', '');
  if (startLocation === '') {
    const startSide = el.attrs.StartSide !== undefined ? pugiStr(el, 'StartSide', 'B') : 'B';
    startLocation = convertFromDirStartSide(pugiStr(el, 'Dir', 'L'), startSide);
  }

  return {
    numStrings,
    nodesPerString,
    starPoints,
    layerSizes,
    startLocation,
    starRatio: pugiFloat(el, 'starRatio', 2.618034),
    innerPercent: pugiInt(el, 'starCenterPercent', -1),
  };
}

// port of src-core/models/StarModel.cpp:222 StarModel::NodesPerString
function starNodesPerString(cm: CommonModel, p: StarParams): number {
  if (cm.singleNode) {
    return 1;
  }
  const ts = cm.smartTs;
  if (ts <= 1) {
    return p.nodesPerString;
  }
  return p.nodesPerString * ts;
}

// port of src-core/models/Model.cpp:2355 Model::SetNodeCount
// Geometry only: a SingleNode string type makes one node per string holding
// nodesPerString lights; every other type makes one node per light.
function setNodeCount(numStrings: number, nodesPerString: number, cm: CommonModel): LocalNode[] {
  const nodes: LocalNode[] = [];
  if (cm.singleNode) {
    for (let n = 0; n < numStrings; ++n) {
      const node: LocalNode = { actChan: 0, chanCnt: cm.ncc, coords: [] };
      for (let c = 0; c < nodesPerString; c++) node.coords.push(newCoord());
      nodes.push(node);
    }
  } else {
    const numnodes = numStrings * nodesPerString;
    for (let n = 0; n < numnodes; ++n) nodes.push({ actChan: 0, chanCnt: cm.ncc, coords: [newCoord()] });
  }
  return nodes;
}

interface RealPoint {
  x: number;
  y: number;
}

// port of src-core/models/StarModel.cpp:205 StarModel::GetPointOnCircle
function getPointOnCircle(radius: number, angle: number): RealPoint {
  return { x: radius * Math.sin(angle), y: radius * Math.cos(angle) };
}

// port of src-core/models/StarModel.cpp:210 StarModel::LineLength
function lineLength(start: RealPoint, end: RealPoint): number {
  return Math.sqrt((end.x - start.x) * (end.x - start.x) + (end.y - start.y) * (end.y - start.y));
}

// port of src-core/models/StarModel.cpp:215 StarModel::GetPositionOnLine
function getPositionOnLine(start: RealPoint, end: RealPoint, distance: number): RealPoint {
  if (lineLength(start, end) === 0) return start;
  const t = distance / lineLength(start, end);
  return { x: (1.0 - t) * start.x + t * end.x, y: (1.0 - t) * start.y + t * end.y };
}

export interface StarLayout {
  nodes: LocalNode[];
  // SingleNode strings the layer loop never reached (more strings than
  // layers, which includes NumStrings=2 with no LayerSizes). xLights leaves
  // their ActChan at 0 and their lights at the local origin, then reports the
  // model's first channel as 0. ActChan 0 is an absolute channel this builder
  // cannot express relative to the model, so they are dropped from the tail
  // on purpose; docs/compatibility.md lists it under Known limits.
  unassigned: number;
}

// port of src-core/models/StarModel.cpp:234 StarModel::InitModel
// The members InitModel changes (_starPoints, _starRatio, _innerPercent and
// the layer sizes) are changed on local copies. bufX/bufY are ints in
// xLights' CoordStruct, so a double stored there truncates toward zero.
export function initStarModel(p: StarParams, cm: CommonModel, stringStartChan: number[]): StarLayout {
  let starPoints = p.starPoints;
  if (starPoints < 2) starPoints = 2; // need at least 2 arms
  const Nodes = setNodeCount(p.numStrings, p.nodesPerString, cm);

  // stars are drawn using pairs of circles. The outer radius touches the edge of the grid.
  // the inside is proportionate to the ratio
  // each layer is then applied inside the prior one by some factor
  // the radius of the outer circle starts are bufferWi / 2

  const numlights = p.numStrings * p.nodesPerString;
  if (numlights === 0) return { nodes: Nodes, unassigned: 0 };
  const layerSizes = p.layerSizes.slice();
  if (layerSizes.length === 0) {
    layerSizes.push(1); // SetLayerSizeCount(1) fills new layers with 1
  }
  if (layerSizes.length === 1) {
    layerSizes[0] = numlights; // SetLayerSize(0, numlights); numlights is never 0 here
  }
  const layerSizeCount = layerSizes.length;
  const getLayerSize = (l: number): number => (l >= 0 && l < layerSizeCount ? layerSizes[l] : 0);

  let maxLightsOnLayer = 0;
  for (let l = 0; l < layerSizeCount; l++) {
    // we inflate a layer for every layer outside it by 1 / number of layers ... so 5th layer of 10 should be inflated by 50%
    const layersoutside = layerSizeCount - l - 1;
    const inflate = 1.0 + f32(f32(layersoutside) / f32(layerSizeCount));
    maxLightsOnLayer = Math.max(maxLightsOnLayer, 1 + Math.trunc(f32(getLayerSize(l)) * inflate));
  }
  // SetBufferSize(maxLightsOnLayer, maxLightsOnLayer)
  const BufferWi = maxLightsOnLayer;
  const BufferHt = maxLightsOnLayer;

  let outerRadius = BufferWi / 2.0; // stars are 2 circles ... and inner and an outer with lines travelling between them
  let starRatio = f32(p.starRatio);
  if (starRatio < 1) starRatio = 1;
  let innerRadius = outerRadius / starRatio;
  const layerCount = layerSizeCount;
  let layerRadiusDelta = 0;
  if (layerCount > 1) {
    let innerPercent = p.innerPercent;
    if (innerPercent === -1) {
      innerPercent = Math.trunc(f32(100.0 / layerCount)); // float assigned to the int member
    }
    // space between the outer layer radii
    layerRadiusDelta = (outerRadius * f32(100.0 - innerPercent)) / f32(100.0 * f32(layerCount - 1.0));
  }
  const pointAngleGap = (Math.PI * 2.0) / starPoints;
  const loc = p.startLocation;
  const directionUnit = loc.includes('-CCW') ? -1.0 : 1.0; // which way the angle should be applied
  let startAngle: number;
  if (loc.includes('Top')) {
    // head
    startAngle = (Math.PI * 2.0 * 0.0) / 4.0;
  } else if (loc.includes('Bottom Ctr')) {
    // crotch
    startAngle = (Math.PI * 2.0 * 2.0) / 4.0;
  } else if (loc.includes('Left')) {
    // left leg
    startAngle = (Math.PI * 2.0 * 2.0) / 4.0;
    if (starPoints % 2 === 1) {
      startAngle += pointAngleGap / 2.0;
    }
  } else {
    // Right leg
    startAngle = (Math.PI * 2.0 * 2.0) / 4.0;
    if (starPoints % 2 === 1) {
      startAngle -= pointAngleGap / 2.0;
    }
  }
  const starSegments = 2 * starPoints;
  const channelsPerNode = cm.ncc;
  const coordsPerNode0 = Nodes[0].coords.length; // GetCoordCount(0)
  if (coordsPerNode0 === 0) return { nodes: Nodes, unassigned: 0 };

  let startLayer = layerSizeCount - 1;
  let endLayer = -1;
  let layerIncr = -1;
  const inside = loc.includes('Inside');
  if (inside) {
    // when inside we process the layers in reverse
    startLayer = 0;
    endLayer = layerSizeCount;
    layerIncr = 1;
    outerRadius -= layerRadiusDelta * (layerSizeCount - 1);
    innerRadius = outerRadius / starRatio;
    layerRadiusDelta *= -1;
  }

  let chan = 0;
  let currentNode = 0;
  const startsOuter = !loc.includes('Bottom Ctr');

  if (!cm.singleNode) {
    const coordsPerNode = coordsPerNode0;
    for (let l = startLayer; l !== endLayer; l += layerIncr) {
      if (currentNode >= Nodes.length) break;

      const layerNodes = getLayerSize(l);
      const endNodeForLayer = currentNode + layerNodes;

      if (layerNodes === 0) continue;

      let startOuter = startsOuter;

      // segments are all the same length so i can calculate length once
      let start = getPointOnCircle(startOuter ? outerRadius : innerRadius, startAngle);
      let end = getPointOnCircle(startOuter ? innerRadius : outerRadius, startAngle + pointAngleGap / 2.0);
      const segmentLength = lineLength(start, end);
      const totalSegmentLength = starSegments * segmentLength;
      const coordGap = totalSegmentLength / (layerNodes * coordsPerNode);

      let curPos = 0; // This is our position along the stretched out lines of the star
      let curAngle = startAngle; // This is the angle on the circle of the starting point for each segment
      let segStartLen = 0;
      let segEndLen = 0;
      for (let s = 0; s < starSegments; s++) {
        if (currentNode >= Nodes.length) break;

        start = getPointOnCircle(startOuter ? outerRadius : innerRadius, curAngle);
        end = getPointOnCircle(startOuter ? innerRadius : outerRadius, curAngle + (pointAngleGap * directionUnit) / 2.0);
        segStartLen = segEndLen;
        segEndLen = segStartLen + segmentLength;
        if (s === starSegments - 1) {
          // last segment so beware rounding issues ... so bump it slightly
          segEndLen += 0.001;
        }

        while (curPos < segEndLen && currentNode < endNodeForLayer) {
          const currentString = Math.trunc(currentNode / p.nodesPerString);
          const nodeInString = currentNode % p.nodesPerString;
          if (nodeInString === 0 && currentString < p.numStrings) {
            chan = stringStartChan[currentString];
          }
          Nodes[currentNode].actChan = chan;

          for (let c = 0; c < coordsPerNode; c++) {
            const point = getPositionOnLine(start, end, curPos - segStartLen);
            const co = Nodes[currentNode].coords[c];
            co.bufX = Math.trunc(point.x + Math.trunc(BufferWi / 2));
            co.bufY = Math.trunc(point.y + Math.trunc(BufferHt / 2) - 1);
            co.x = f32(point.x);
            co.y = f32(point.y);

            curPos += coordGap;
          }

          chan += channelsPerNode;

          currentNode++;
          if (currentNode >= Nodes.length) break;
        }

        // move to the next arm
        curAngle += (pointAngleGap * directionUnit) / 2.0;
        startOuter = !startOuter;
      }

      // step in
      outerRadius -= layerRadiusDelta;
      innerRadius = outerRadius / starRatio;
    }

    // handle any left over nodes
    for (let n = currentNode; n < Nodes.length; n++) {
      const currentString = Math.trunc(n / p.nodesPerString);
      const nodeInString = n % p.nodesPerString;
      if (nodeInString === 0) {
        chan = stringStartChan[currentString];
      }
      Nodes[n].actChan = chan;

      for (let c = 0; c < coordsPerNode; c++) {
        Nodes[n].coords[c].bufX = 0;
        Nodes[n].coords[c].bufY = 0;
      }

      chan += channelsPerNode;
    }
    return { nodes: Nodes, unassigned: 0 };
  }

  for (let l = startLayer; l !== endLayer; l += layerIncr) {
    let lastCoord = { x: 0, y: 0 }; // we remember this so any excess coords are placed with the last coord (an int xlPoint)

    if (currentNode >= Nodes.length) break;

    const layerNodes = 1;

    // we need to use the min of layer size and string length
    let coordsPerNode = Math.min(getLayerSize(l), Nodes[currentNode].coords.length);
    if (coordsPerNode === 0) continue;

    chan = stringStartChan[currentNode];

    let startOuter = startsOuter;

    // segments are all the same length so i can calculate length once
    let start = getPointOnCircle(startOuter ? outerRadius : innerRadius, startAngle);
    let end = getPointOnCircle(startOuter ? innerRadius : outerRadius, startAngle + pointAngleGap / 2.0);
    const segmentLength = lineLength(start, end);
    const totalSegmentLength = starSegments * segmentLength;
    const coordGap = totalSegmentLength / (layerNodes * coordsPerNode);

    let currentCoord = 0;
    let curPos = 0; // This is our position along the stretched out lines of the star
    let curAngle = startAngle; // This is the angle on the circle of the starting point for each segment
    for (let s = 0; s < starSegments; s++) {
      if (currentCoord >= coordsPerNode) break;

      start = getPointOnCircle(startOuter ? outerRadius : innerRadius, curAngle);
      end = getPointOnCircle(startOuter ? innerRadius : outerRadius, curAngle + (pointAngleGap * directionUnit) / 2.0);
      const segStartLen = s * segmentLength;
      const segEndLen = segStartLen + segmentLength;

      while (curPos < segEndLen) {
        Nodes[currentNode].actChan = chan;

        const point = getPositionOnLine(start, end, curPos - segStartLen);
        const co = Nodes[currentNode].coords[currentCoord];
        co.bufX = Math.trunc(point.x + Math.trunc(BufferWi / 2));
        co.bufY = Math.trunc(point.y + Math.trunc(BufferHt / 2) - 1);
        co.x = f32(point.x);
        co.y = f32(point.y);
        lastCoord = { x: co.bufX, y: co.bufY };

        curPos += coordGap;

        currentCoord++;
        if (currentCoord >= coordsPerNode) break;
      }

      // move to the next arm
      curAngle += (pointAngleGap * directionUnit) / 2.0;
      startOuter = !startOuter;
    }

    coordsPerNode = Nodes[currentNode].coords.length;

    // handle any left over nodes
    for (let c = currentCoord; c < coordsPerNode; c++) {
      Nodes[currentNode].actChan = chan;

      const co = Nodes[currentNode].coords[c];
      co.bufX = lastCoord.x;
      co.bufY = lastCoord.y;
      co.x = lastCoord.x - Math.trunc(BufferWi / 2);
      co.y = lastCoord.y - Math.trunc(BufferHt / 2);
    }

    currentNode++;

    // step in
    outerRadius -= layerRadiusDelta;
    innerRadius = outerRadius / starRatio;
  }
  return { nodes: Nodes, unassigned: Nodes.length - currentNode };
}

// Model::Setup -> UpdateChannels -> StarModel::InitModel, then the boxed
// transform the preview draws with.
// port of src-core/models/Model.cpp:1085 Model::UpdateChannels
export const buildStar: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const cm = readCommonModel(el, ctx);
  const warnings = commonWarnings(el);
  const p = readStarParams(el);
  checkIndividualStartChannels(el, cm, p.numStrings);
  const ssc = stringStartChannels(p.numStrings, calcChannelsPerString(starNodesPerString(cm, p), cm));
  const layout = initStarModel(p, cm, ssc);
  let nodes = layout.nodes;
  if (layout.unassigned > 0) {
    warnings.push(
      `${p.numStrings} single-node strings but ${Math.max(1, p.layerSizes.length)} layer(s): ` +
        `the last ${layout.unassigned} string(s) have no place on the star in xLights (ActChan 0) and were dropped`,
    );
    nodes = nodes.slice(0, nodes.length - layout.unassigned);
  }
  return finishBoxedModel(el, ctx, nodes, 0, warnings);
};
