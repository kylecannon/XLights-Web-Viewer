// Spinner model: NumStrings strings of ArmsPerString arms, NodesPerArm nodes
// on each arm, spread around a circle (or an Arc of it) from StartAngle, on a
// Boxed location. Behaviour is the pinned xLights source.

import type { XmlElement } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import type { CommonModel, LocalNode } from './boxed.ts';
import {
  checkIndividualStartChannels,
  commonWarnings,
  finishBoxedModel,
  newCoord,
  pugiInt,
  pugiStr,
  readCommonModel,
  readPositiveAttrWithParmFallback,
  stringStartChannels,
} from './boxed.ts';

const f32 = Math.fround;

export interface SpinnerParams {
  numStrings: number; // _numStrings
  nodesPerArm: number; // _nodesPerArm
  armsPerString: number; // _armsPerString
  hollow: number; // _hollow (percent)
  startAngle: number; // _startAngle (degrees)
  arc: number; // _arc (degrees)
  zigzag: boolean; // _zigzag
  alternate: boolean; // _alternate
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:979 DeserializeSpinner
export function readSpinnerParams(el: XmlElement): SpinnerParams {
  return {
    numStrings: readPositiveAttrWithParmFallback(el, 'NumStrings', 'parm1', '1'),
    nodesPerArm: readPositiveAttrWithParmFallback(el, 'NodesPerArm', 'parm2', '1'),
    armsPerString: readPositiveAttrWithParmFallback(el, 'ArmsPerString', 'parm3', '1'),
    hollow: pugiInt(el, 'Hollow', 20),
    startAngle: pugiInt(el, 'StartAngle', 0),
    arc: pugiInt(el, 'Arc', 360),
    zigzag: pugiStr(el, 'ZigZag', 'false') === 'true',
    alternate: pugiStr(el, 'Alternate', 'false') === 'true',
  };
}

// port of src-core/models/SpinnerModel.cpp:375 SpinnerModel::CalcChannelsPerString
export function spinnerChannelsPerString(cm: CommonModel, p: SpinnerParams): number {
  if (cm.singleNode) {
    return cm.ncc;
  }
  return cm.ncc * p.nodesPerArm * p.armsPerString;
}

// port of src-core/models/SpinnerModel.cpp:249 SpinnerModel::SetSpinnerCoord
function setSpinnerCoord(nodes: LocalNode[], cm: CommonModel, p: SpinnerParams): void {
  const stringcount = p.numStrings;
  const nodesperarm = p.nodesPerArm;
  const armsperstring = p.armsPerString;
  const armcount = p.armsPerString * p.numStrings;

  let angle = f32(f32(f32(f32(Math.PI) * 2.0) * f32(270.0 + p.startAngle)) / 360.0);
  let angleincrement = f32((Math.PI * 2.0 * p.arc) / f32(f32(stringcount * armsperstring) * 360.0));
  if (p.arc < 360 && armsperstring * stringcount > 1) {
    angleincrement = f32((Math.PI * 2.0 * p.arc) / f32(f32(stringcount * armsperstring - 1) * 360.0));
  }

  const cw = !cm.isLtoR;
  const fromcentre = !cm.isBotToTop;
  // (0.5f + (float)n1 + ((float)_hollow * 2.0 * (float)nodesperarm) / 100.0): the hollow part is double
  const hollowOffset = (p.hollow * 2.0 * nodesperarm) / 100.0;

  // top = centre
  // bottom = end
  // left = ccw
  // right = cw

  for (let a = 0; a < armcount; a++) {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    if (cm.singleNode) {
      const a1 = Math.trunc(a / armsperstring);
      const start = a * nodesperarm - a1 * armsperstring * nodesperarm;
      const end = start + nodesperarm;
      for (let c = start; c < end; c++) {
        const c2 = c - start;
        let c1: number;
        if (!fromcentre) {
          c1 = nodesperarm - c2 - 1;
        } else {
          c1 = c2;
        }

        if (p.zigzag && a % 2 > 0) {
          if (!fromcentre) {
            c1 = c2;
          } else {
            c1 = nodesperarm - c2 - 1;
          }
        }

        const r = f32(0.5 + c1) + hollowOffset;
        nodes[a1].coords[c].x = r * cos;
        nodes[a1].coords[c].y = r * sin;
      }
    } else {
      for (let n = 0; n < nodesperarm; n++) {
        let n1: number;
        if (p.alternate) {
          if (n + 1 <= Math.trunc((nodesperarm + 1) / 2)) {
            n1 = 2 * n;
          } else {
            n1 = (nodesperarm - (n + 1)) * 2 + 1;
          }
        } else {
          if (!fromcentre) {
            n1 = nodesperarm - n - 1;
          } else {
            n1 = n;
          }

          if (p.zigzag && a % 2 > 0) {
            if (!fromcentre) {
              n1 = n;
            } else {
              n1 = nodesperarm - n - 1;
            }
          }
        }

        // process each node on each arm
        const r = f32(0.5 + n1) + hollowOffset;
        for (const coord of nodes[n + a * nodesperarm].coords) {
          coord.x = r * cos;
          coord.y = r * sin;
        }
      }
    }
    if (cw) {
      angle = f32(angle - angleincrement);
    } else {
      angle = f32(angle + angleincrement);
    }
  }
}

// port of src-core/models/SpinnerModel.cpp:135 SpinnerModel::InitModel
// RenderWi/RenderHt are left out: the boxed matrix does not use them.
export function initSpinnerModel(cm: CommonModel, p: SpinnerParams, stringStartChan: number[]): LocalNode[] {
  const stringcount = p.numStrings;
  const nodesperarm = p.nodesPerArm;
  const armsperstring = p.armsPerString;
  const pixelsperstring = p.armsPerString * p.nodesPerArm;
  const armcount = p.armsPerString * p.numStrings;

  // Model::SetNodeCount(stringcount, pixelsperstring): one node of
  // pixelsperstring lights per string for a single-colour string, else one
  // light per node.
  const nodes: LocalNode[] = [];
  const nodeTotal = cm.singleNode ? stringcount : stringcount * pixelsperstring;
  const coordsPerNode = cm.singleNode ? pixelsperstring : 1;
  for (let n = 0; n < nodeTotal; n++) {
    const coords = [];
    for (let c = 0; c < coordsPerNode; c++) coords.push(newCoord());
    nodes.push({ actChan: 0, chanCnt: cm.ncc, coords });
  }

  // create output mapping
  if (cm.singleNode) {
    for (let x = 0; x < nodes.length; x++) {
      nodes[x].actChan = stringStartChan[x];
      for (const c of nodes[x].coords) {
        c.bufX = cm.isLtoR ? nodes.length - x - 1 : x;
        c.bufY = 0;
      }
    }
  } else {
    const chanPerNode = cm.ncc;
    for (let x = 0; x < armcount; x++) {
      const stringnum = Math.trunc(x / armsperstring);
      const segmentnum = x % armsperstring;
      for (let y = 0; y < nodesperarm; y++) {
        const idx = x * nodesperarm + y;
        const coord = nodes[idx].coords[0];
        nodes[idx].actChan = stringStartChan[stringnum] + segmentnum * nodesperarm * chanPerNode + y * chanPerNode;
        coord.bufX = cm.isLtoR ? x : armcount - x - 1;
        if (p.alternate) {
          if (y + 1 <= Math.trunc((nodesperarm + 1) / 2)) {
            coord.bufY = 2 * y;
          } else {
            coord.bufY = (nodesperarm - (y + 1)) * 2 + 1;
          }
          coord.bufY = nodesperarm - coord.bufY - 1;
        } else if (!p.zigzag) {
          coord.bufY = cm.isBotToTop ? y : nodesperarm - y - 1;
        } else if (x % 2 === 0) {
          coord.bufY = cm.isBotToTop ? y : nodesperarm - y - 1;
        } else {
          coord.bufY = cm.isBotToTop ? nodesperarm - y - 1 : y;
        }
      }
    }
  }

  setSpinnerCoord(nodes, cm, p);
  return nodes;
}

// Model::Setup -> UpdateChannels -> InitModel for a Spinner, drawn through the
// boxed model-view matrix.
// port of src-core/models/Model.cpp:1085 Model::UpdateChannels
export const buildSpinner: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const cm = readCommonModel(el, ctx);
  const warnings = commonWarnings(el);
  const p = readSpinnerParams(el);
  checkIndividualStartChannels(el, cm, p.numStrings);
  // GetNumStrings() is _numStrings; CalcChannelsPerString is the Spinner override.
  const stringStartChan = stringStartChannels(p.numStrings, spinnerChannelsPerString(cm, p));
  const nodes = initSpinnerModel(cm, p, stringStartChan);
  return finishBoxedModel(el, ctx, nodes, 0, warnings);
};
