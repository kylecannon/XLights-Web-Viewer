// Matrix model (horizontal or vertical strands), and the matrix layout the
// Tree model builds on.

import type { XmlElement } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import type { CommonModel, LocalNode } from './boxed.ts';
import { UnsupportedModelError } from './types.ts';
import {
  calcChannelsPerString,
  commonWarnings,
  finishBoxedModel,
  newCoord,
  pugiStr,
  readCommonModel,
  readPositiveAttrWithParmFallback,
  stringStartChannels,
} from './boxed.ts';

export interface MatrixParams {
  numStrings: number;
  nodesPerString: number;
  strandsPerString: number;
  alternateNodes: boolean;
  noZigZag: boolean;
  vMatrix: boolean;
  cm: CommonModel;
}

// The node list plus the model's render buffer size, which CopyBufCoord2ScreenCoord
// and TreeModel::SetTreeCoord read.
export interface MatrixLayout {
  nodes: LocalNode[];
  bufferWi: number;
  bufferHt: number;
}

// The named attributes with parm fallback, as
// src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:816 DeserializeMatrix
// and :1023 DeserializeTree read them.
export function readMatrixAttrs(el: XmlElement, cm: CommonModel): Omit<MatrixParams, 'vMatrix'> {
  return {
    numStrings: readPositiveAttrWithParmFallback(el, 'NumStrings', 'parm1', '1'),
    nodesPerString: readPositiveAttrWithParmFallback(el, 'NodesPerString', 'parm2', '1'),
    strandsPerString: readPositiveAttrWithParmFallback(el, 'StrandsPerString', 'parm3', '1'),
    alternateNodes: pugiStr(el, 'AlternateNodes', 'false') === 'true',
    noZigZag: pugiStr(el, 'NoZig', 'false') === 'true',
    cm,
  };
}

// port of src-core/models/MatrixModel.cpp:52 MatrixModel::NodesPerString
function matrixNodesPerString(p: MatrixParams): number {
  if (p.cm.singleNode) return 1;
  const ts = p.cm.smartTs;
  if (ts <= 1) return p.nodesPerString;
  return p.nodesPerString * ts;
}

// port of src-core/models/Model.cpp:1085 Model::UpdateChannels (the start channel part)
// Values are relative to the model start.
export function matrixStringStartChannels(ctx: BuildContext, p: MatrixParams): number[] {
  return stringStartChannels(ctx, p.numStrings, calcChannelsPerString(matrixNodesPerString(p), p.cm));
}

// port of src-core/models/Model.cpp:2355 Model::SetNodeCount
// For the string types a Matrix/Tree builds: a SingleNode type makes one node
// per string holding nodesPerString lights; every other type makes one node
// per light.
export function setNodeCount(numStrings: number, nodesPerString: number, cm: CommonModel): LocalNode[] {
  const nodes: LocalNode[] = [];
  if (cm.singleNode) {
    for (let n = 0; n < numStrings; ++n) {
      const node: LocalNode = { actChan: 0, coords: [] };
      for (let c = 0; c < nodesPerString; c++) node.coords.push(newCoord());
      nodes.push(node);
    }
  } else {
    const numnodes = numStrings * nodesPerString;
    for (let n = 0; n < numnodes; ++n) nodes.push({ actChan: 0, coords: [newCoord()] });
  }
  return nodes;
}

// port of src-core/models/Model.cpp:3082 Model::CopyBufCoord2ScreenCoord
export function copyBufCoord2ScreenCoord(layout: MatrixLayout): void {
  const xoffset = Math.trunc(layout.bufferWi / 2);
  const yoffset = Math.trunc(layout.bufferHt / 2);
  for (const n of layout.nodes) {
    for (const c of n.coords) {
      c.x = c.bufX - xoffset;
      c.y = c.bufY - yoffset;
    }
  }
}

function strandGeometry(p: MatrixParams): { strandsPerString: number; NumStrands: number; PixelsPerStrand: number; PixelsPerString: number } {
  let strandsPerString = p.strandsPerString;
  if (strandsPerString < 1) strandsPerString = 1;
  if (strandsPerString > p.nodesPerString) strandsPerString = p.nodesPerString;
  const NumStrands = p.numStrings * strandsPerString;
  const PixelsPerStrand = Math.trunc(p.nodesPerString / strandsPerString);
  const PixelsPerString = PixelsPerStrand * strandsPerString;
  return { strandsPerString, NumStrands, PixelsPerStrand, PixelsPerString };
}

// port of src-core/models/MatrixModel.cpp:146 MatrixModel::InitVMatrix
// The low definition branch is not ported. It runs when LowDefinition is below
// 100 and xLights' Low Definition Render preference is on
// (xLightsLowDefinitionRender, xLightsMain.cpp:1682; Model::ApplyLowDefinition,
// Model.cpp:378), which the viewer cannot read. A Matrix's lights do not move
// with it: it takes the screen positions before it shrinks the buffer
// (MatrixModel.cpp:285-292). A Sphere's do (see sphere.ts).
export function initVMatrix(p: MatrixParams, stringStartChan: number[], firstExportStrand: number = 0): MatrixLayout {
  const { strandsPerString, NumStrands, PixelsPerStrand, PixelsPerString } = strandGeometry(p);
  const isBotToTop = p.cm.isBotToTop;
  const IsLtoR = p.cm.isLtoR;
  const layout: MatrixLayout = {
    nodes: setNodeCount(p.numStrings, PixelsPerString, p.cm),
    bufferWi: NumStrands,
    bufferHt: PixelsPerStrand,
  };
  const Nodes = layout.nodes;
  const chanPerNode = p.cm.ncc;

  if (p.cm.singleNode) {
    let x = 0;
    let sx = 0;
    for (let n = 0; n < Nodes.length; n++) {
      Nodes[n].actChan = stringStartChan[n];
      let sy = 0;
      for (const c of Nodes[n].coords) {
        c.x = isBotToTop ? sx : NumStrands - sx - 1;
        c.x -= (NumStrands - 1.0) / 2.0;
        c.y = sy - (PixelsPerStrand - 1.0) / 2.0 - 0.5;
        c.z = 0;
        sy++;
        if (sy >= PixelsPerStrand) {
          sy = 0;
          sx++;
        }
      }
      let y = 0;
      let yincr = 1;
      for (let c = 0; c < PixelsPerString; c++) {
        Nodes[n].coords[c].bufX = IsLtoR ? x : NumStrands - x - 1;
        Nodes[n].coords[c].bufY = y;
        y += yincr;
        if (y < 0 || y >= PixelsPerStrand) {
          yincr = -yincr;
          y += yincr;
          x++;
        }
      }
    }
    return layout;
  }

  const strandStartChan: number[] = new Array<number>(NumStrands).fill(0);
  for (let x2 = 0; x2 < NumStrands; x2++) {
    const stringnum = Math.trunc(x2 / strandsPerString);
    const segmentnum = x2 % strandsPerString;
    strandStartChan[x2] = stringStartChan[stringnum] + segmentnum * PixelsPerStrand * chanPerNode;
  }
  // Counting from the first export strand takes the model's own start off
  // every node, so the channels that are left are absolute.
  const exported = firstExportStrand > 0 && firstExportStrand < NumStrands;
  if (exported) {
    if (p.cm.hasIndivChans) {
      throw new UnsupportedModelError(`exportFirstStrand="${firstExportStrand + 1}" with Advanced="1" (individual start channels) is not supported`);
    }
    const offset = strandStartChan[firstExportStrand];
    for (let x2 = 0; x2 < NumStrands; x2++) {
      strandStartChan[x2] -= offset;
      if (strandStartChan[x2] < 0) strandStartChan[x2] += PixelsPerStrand * NumStrands * chanPerNode;
    }
  }

  for (let x = 0; x < NumStrands; x++) {
    const stringnum = Math.trunc(x / strandsPerString);
    const segmentnum = x % strandsPerString;
    for (let y = 0; y < PixelsPerStrand; y++) {
      const idx = stringnum * PixelsPerString + segmentnum * PixelsPerStrand + y;
      const c0 = Nodes[idx].coords[0];
      if (exported) Nodes[idx].absolute = true;
      Nodes[idx].actChan = strandStartChan[x] + y * chanPerNode;
      c0.bufX = IsLtoR ? x : NumStrands - x - 1;
      if (p.alternateNodes) {
        if (isBotToTop) {
          if (y + 1 <= Math.trunc((PixelsPerStrand + 1) / 2)) {
            c0.bufY = y * 2;
          } else {
            c0.bufY = (PixelsPerStrand - (y + 1)) * 2 + 1;
          }
        } else {
          if (y + 1 <= Math.trunc((PixelsPerStrand + 1) / 2)) {
            c0.bufY = PixelsPerStrand - 1 - y * 2;
          } else {
            c0.bufY = PixelsPerStrand - 1 - ((PixelsPerStrand - (y + 1)) * 2 + 1);
          }
        }
      } else if (p.noZigZag) {
        c0.bufY = isBotToTop === true ? y : PixelsPerStrand - y - 1;
      } else {
        c0.bufY = isBotToTop === (segmentnum % 2 === 0) ? y : PixelsPerStrand - y - 1;
      }
    }
  }
  copyBufCoord2ScreenCoord(layout);
  return layout;
}

// port of src-core/models/MatrixModel.cpp:303 MatrixModel::InitHMatrix
// The low definition branch is not ported (see initVMatrix; here
// MatrixModel.cpp:432-433 take the screen positions first).
export function initHMatrix(p: MatrixParams, stringStartChan: number[]): MatrixLayout {
  const { strandsPerString, NumStrands, PixelsPerStrand, PixelsPerString } = strandGeometry(p);
  const isBotToTop = p.cm.isBotToTop;
  const IsLtoR = p.cm.isLtoR;
  const layout: MatrixLayout = {
    nodes: setNodeCount(p.numStrings, PixelsPerString, p.cm),
    bufferWi: PixelsPerStrand,
    bufferHt: NumStrands,
  };
  const Nodes = layout.nodes;
  const chanPerNode = p.cm.ncc;

  if (p.cm.singleNode) {
    let y = 0;
    let sy = 0;
    for (let n = 0; n < Nodes.length; n++) {
      Nodes[n].actChan = stringStartChan[n];
      let sx = 0;
      for (const c of Nodes[n].coords) {
        c.y = isBotToTop ? sy : NumStrands - sy - 1;
        c.y -= (NumStrands - 1.0) / 2.0;
        c.x = sx - (PixelsPerStrand - 1.0) / 2.0 - 0.5;
        c.z = 0;
        sx++;
        if (sx >= PixelsPerStrand) {
          sx = 0;
          sy++;
        }
      }
      let x = 0;
      let xincr = 1;
      for (let c = 0; c < PixelsPerString; c++) {
        Nodes[n].coords[c].bufX = x;
        Nodes[n].coords[c].bufY = isBotToTop ? y : NumStrands - y - 1;
        x += xincr;
        if (x < 0 || x >= PixelsPerStrand) {
          xincr = -xincr;
          x += xincr;
          y++;
        }
      }
    }
    return layout;
  }

  for (let y = 0; y < NumStrands; y++) {
    const stringnum = Math.trunc(y / strandsPerString);
    const segmentnum = y % strandsPerString;
    for (let x = 0; x < PixelsPerStrand; x++) {
      const idx = stringnum * PixelsPerString + segmentnum * PixelsPerStrand + x;
      const c0 = Nodes[idx].coords[0];
      Nodes[idx].actChan = stringStartChan[stringnum] + segmentnum * PixelsPerStrand * chanPerNode + x * chanPerNode;
      c0.bufY = isBotToTop ? y : NumStrands - y - 1;
      if (p.alternateNodes) {
        if (IsLtoR) {
          if (x + 1 <= Math.trunc((PixelsPerStrand + 1) / 2)) {
            c0.bufX = x * 2;
          } else {
            c0.bufX = (PixelsPerStrand - (x + 1)) * 2 + 1;
          }
        } else {
          if (x + 1 <= Math.trunc((PixelsPerStrand + 1) / 2)) {
            c0.bufX = PixelsPerStrand - 1 - x * 2;
          } else {
            c0.bufX = PixelsPerStrand - 1 - ((PixelsPerStrand - (x + 1)) * 2 + 1);
          }
        }
      } else if (p.noZigZag) {
        c0.bufX = IsLtoR !== true ? PixelsPerStrand - x - 1 : x;
      } else {
        c0.bufX = IsLtoR !== (segmentnum % 2 === 0) ? PixelsPerStrand - x - 1 : x;
      }
    }
  }
  copyBufCoord2ScreenCoord(layout);
  return layout;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:816 XmlDeserializingModelFactory::DeserializeMatrix
// and src-core/models/MatrixModel.cpp:132 MatrixModel::InitModel
// InitSingleChannelModel only rewrites buffer coordinates, so it does not move nodes.
export const buildMatrix: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const cm = readCommonModel(el, ctx);
  const warnings = commonWarnings(el);
  const displayAs = pugiStr(el, 'DisplayAs', 'Matrix');
  let vMatrix = false;
  if (displayAs === 'Vert Matrix') {
    vMatrix = true;
  } else if (pugiStr(el, 'Vertical', 'false') === 'true') {
    vMatrix = true;
  }
  const p: MatrixParams = { ...readMatrixAttrs(el, cm), vMatrix };
  // LowDefinition moves no Matrix light (see initVMatrix), so it is not read here.
  const ssc = matrixStringStartChannels(ctx, p);
  const layout = vMatrix ? initVMatrix(p, ssc) : initHMatrix(p, ssc);
  return finishBoxedModel(el, ctx, layout.nodes, 0, warnings);
};
