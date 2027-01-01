// Candy Canes model: NumCanes canes of NodesPerCane nodes, each an upright
// with a half-circle hook (or a straight stick), placed by a ThreePoint
// location. Behaviour is the pinned xLights source.
//
// The C++ keeps the cane state in float and double as written; the casts that
// round to float32 are kept with Math.fround so each light lands where
// xLights puts it.

import type { XmlElement } from '../xml.ts';
import { attrStr } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import { checkLights } from './limits.ts';
import type { ThreePointLocation, ThreePointOptions } from './threepoint.ts';
import { prepareThreePoint, readThreePointLocation } from './threepoint.ts';
import { readLightsPerNodeAttr, readPositiveAttrWithParmFallback, twoPointCentre, xmlAsFloat, xmlAsInt } from './twopoint.ts';
import type { WorkNode } from './singleline.ts';
import { finishModel, resizeCoords, setNodeCount } from './singleline.ts';
import type { CommonModel } from './boxed.ts';
import { readCommonModel, stringStartChannels } from './boxed.ts';
import { rotatePoint, toRadians } from './arches.ts';

const f32 = Math.fround;

// CandyCaneModel's constructor: SetModelHandleHeight(true), SetSupportsAngle(true);
// shear stays unsupported.
export const CANDY_CANE_LOCATION_OPTIONS: ThreePointOptions = { modelHandleHeight: true, supportsShear: false };

// The model's own fields. InitModel rewrites nodesPerCane and lightsPerNode
// for a single-colour string, so they are state, not inputs.
export interface CandyCaneState {
  numCanes: number; // _numCanes
  nodesPerCane: number; // _nodesPerCane
  lightsPerNode: number; // _lightsPerNode
  reverse: boolean; // _reverse
  sticks: boolean; // _sticks
  alternateNodes: boolean; // _alternateNodes
  caneHeight: number; // _caneheight (float)
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:641 DeserializeCandyCane
// Returns the state and the location with CandyCaneSkew applied to the angle.
export function readCandyCaneState(el: XmlElement): { state: CandyCaneState; loc: ThreePointLocation } {
  const numCanes = readPositiveAttrWithParmFallback(el, 'NumCanes', 'parm1', '1');
  const nodesPerCane = readPositiveAttrWithParmFallback(el, 'NodesPerCane', 'parm2', '1');
  const lightsPerNode = readLightsPerNodeAttr(el);
  const loc = readThreePointLocation(el);
  const reverse = (attrStr(el, 'CandyCaneReverse') ?? 'false') === 'true';
  const sticks = (attrStr(el, 'CandyCaneSticks') ?? 'false') === 'true';
  const alternateNodes = (attrStr(el, 'AlternateNodes') ?? 'false') === 'true';
  if (attrStr(el, 'CandyCaneSkew') !== undefined) {
    loc.angle = xmlAsInt(el, 'CandyCaneSkew', 0);
  }
  const caneHeight = xmlAsFloat(el, 'CandyCaneHeight', 1.0);
  return { state: { numCanes, nodesPerCane, lightsPerNode, reverse, sticks, alternateNodes, caneHeight }, loc };
}

// port of src-core/models/CandyCaneModel.cpp:154 CandyCaneModel::CalcChannelsPerString
export function candyCaneChannelsPerString(common: CommonModel, st: CandyCaneState): number {
  if (common.singleNode) {
    return common.ncc;
  }
  return common.ncc * st.nodesPerCane;
}

// port of src-core/models/Model.cpp:1407 Model::FindNodeAtXY
// The first node whose first coord sits at the buffer position; -1 when none.
function findNodeAtXY(nodes: WorkNode[], bufx: number, bufy: number): number {
  for (let i = 0; i < nodes.length; ++i) {
    const c = nodes[i].coords[0];
    if ((bufx === -1 || c.bufX === bufx) && (bufy === -1 || c.bufY === bufy)) {
      return i;
    }
  }
  return -1;
}

// port of src-core/models/CandyCaneModel.cpp:190 CandyCaneModel::SetCaneCoord
// Returns the RenderWi it sets through SetRenderSize.
function setCaneCoord(nodes: WorkNode[], st: CandyCaneState, loc: ThreePointLocation, singleNode: boolean, warnings: string[]): number {
  const numCanes = st.numCanes;
  const segmentsPerCane = st.nodesPerCane;
  const lightsPerNode = st.lightsPerNode;
  const mheight = loc.height; // screenLocation.GetMHeight()
  const ch = st.caneHeight;

  const lightspercane = segmentsPerCane * lightsPerNode;
  const angle = f32(toRadians(loc.angle));

  const caneGap = 2.0;
  let upright = Math.trunc((segmentsPerCane * 6.0) / 9.0);
  upright *= st.lightsPerNode;
  if (singleNode) {
    upright = Math.trunc((st.lightsPerNode * 6.0) / 9.0);
  }
  const widthPerCane = (lightspercane * 3.0) / 9.0;
  const width = numCanes * widthPerCane + (numCanes - 1) * caneGap;

  const notFound = (i: number, y: number): void => {
    warnings.push(`Candy Cane buffer x,y ${i}, ${y} not found`);
  };
  // screenX = x; screenY = <float>; rotate_point(cx, 0, angle, screenX, screenY)
  // port of src-core/models/CandyCaneModel.cpp:172 rotate_point, the same
  // float code as ArchesModel's, so arches.ts's port serves both.
  const place = (node: WorkNode, c: number, x: number, sy: number, cx: number): void => {
    [node.coords[c].screenX, node.coords[c].screenY] = rotatePoint(cx, 0, angle, f32(x), sy);
  };

  if (st.sticks) {
    for (let i = 0; i < numCanes; i++) {
      let y = 0;
      const x = i * (widthPerCane + caneGap) + widthPerCane / 2.0;
      for (let n = 0; n < segmentsPerCane; n++) {
        const coordCount = nodes[n].coords.length;
        if (singleNode) {
          const node = n + i * segmentsPerCane;
          for (let c = 0; c < coordCount; c++) {
            place(nodes[node], c, x, f32(f32(ch * f32(y)) * mheight), x);
            y++;
          }
        } else {
          const node = findNodeAtXY(nodes, i, Math.trunc(y / lightsPerNode));
          for (let c = 0; c < coordCount; c++) {
            if (node === -1) {
              notFound(i, y);
            } else {
              place(nodes[node], c, x, f32(f32(ch * f32(y)) * mheight), x);
            }
            y++;
          }
        }
      }
    }
  } else {
    const arclights = lightspercane - upright;
    for (let i = 0; i < numCanes; i++) {
      // draw the uprights
      let x = i * (widthPerCane + caneGap);
      if (st.reverse) {
        x += widthPerCane;
      }
      let y = 0;
      let curLight = 0;
      let curNode = 0;
      let cx = x;
      if (st.reverse) {
        cx -= (widthPerCane / 2) * mheight;
      } else {
        cx += (widthPerCane / 2) * mheight;
      }

      const ox = x;
      while (curLight < upright) {
        let coordCount = curNode < nodes.length ? nodes[curNode].coords.length : 0;
        if (singleNode) {
          coordCount = upright;
          const node = curNode + i * segmentsPerCane;
          for (let c = 0; c < coordCount; c++) {
            place(nodes[node], c, x, f32(f32(ch * f32(y)) * mheight), x);
            y++;
            curLight++;
          }
        } else {
          // y is a double: the int parameter truncates y / _lightsPerNode
          const node = findNodeAtXY(nodes, i, Math.trunc(y / lightsPerNode));
          for (let c = 0; c < coordCount; c++) {
            if (node === -1) {
              notFound(i, y);
            } else {
              place(nodes[node], c, x, f32(f32(ch * f32(y)) * mheight), x);
            }
            y++;
            curLight++;
          }
          curNode++;
        }
        if (coordCount === 0) break; // xLights would spin here; nothing left to place
      }
      y--;
      x = cx;
      while (curLight < lightspercane) {
        let coordCount = curNode < nodes.length ? nodes[curNode].coords.length : 0;
        let c = 0;
        let node: number;
        if (singleNode) {
          coordCount = lightspercane;
          c = curLight;
          node = curNode + i * segmentsPerCane;
        } else {
          node = findNodeAtXY(nodes, i, Math.trunc(curLight / lightsPerNode));
        }
        const before = curLight;
        for (; c < coordCount; c++) {
          // drawing left to right
          const aangle = Math.PI - (Math.PI * (curLight - upright + 1)) / arclights;
          const y2 = ((Math.sin(aangle) * widthPerCane) / 2) * mheight;
          const x2 = ((Math.cos(aangle) * widthPerCane) / 2) * mheight;
          if (node === -1) {
            notFound(i, curLight);
          } else {
            const sx = st.reverse ? x - x2 : x + x2;
            place(nodes[node], c, sx, f32(ch * f32(y * mheight + y2)), ox);
          }
          curLight++;
        }
        curNode++;
        if (curLight === before) break; // xLights would spin here; nothing left to place
      }
    }
  }
  return f32(width);
}

export interface CandyCaneLayout {
  nodes: WorkNode[];
  renderWi: number;
}

// port of src-core/models/CandyCaneModel.cpp:83 CandyCaneModel::InitModel
export function initCandyCaneModel(
  common: CommonModel,
  st: CandyCaneState,
  loc: ThreePointLocation,
  stringStartChan: number[],
  warnings: string[],
): CandyCaneLayout {
  const numCanes = st.numCanes;
  let segmentsPerCane = st.nodesPerCane;

  // When a SingleNode model is saved, _nodesPerCane is stored as 1 and _lightsPerNode holds lights per cane.
  // On reload, restore _nodesPerCane from _lightsPerNode so SetNodeCount gets the correct count.
  if (common.singleNode && st.nodesPerCane <= 1 && st.lightsPerNode > 1) {
    segmentsPerCane = st.lightsPerNode;
    st.nodesPerCane = st.lightsPerNode;
  }

  const nodes = setNodeCount(common, numCanes, segmentsPerCane);
  if (common.singleNode) {
    segmentsPerCane = 1;
    st.lightsPerNode = st.nodesPerCane;
    st.nodesPerCane = 1;
  } else if (st.lightsPerNode > 1) {
    checkLights(nodes.length * st.lightsPerNode);
    for (const node of nodes) resizeCoords(node, st.lightsPerNode);
  }

  const ssc = stringStartChan.slice();
  if (!common.isLtoR) {
    for (let y = 0; y < Math.trunc(numCanes / 2); y++) {
      const i = ssc[y];
      ssc[y] = ssc[numCanes - 1 - y];
      ssc[numCanes - 1 - y] = i;
    }
  }

  for (let y = 0; y < numCanes; y++) {
    for (let x = 0; x < segmentsPerCane; x++) {
      const idx = y * segmentsPerCane + x;
      nodes[idx].actChan = ssc[y] + x * common.ncc;
      nodes[idx].stringNum = y;
      for (const c of nodes[idx].coords) {
        c.bufX = y;
        if (st.alternateNodes) {
          if (x + 1 <= Math.trunc((segmentsPerCane + 1) / 2)) {
            c.bufY = 2 * x;
          } else {
            c.bufY = (segmentsPerCane - (x + 1)) * 2 + 1;
          }
        } else {
          c.bufY = x;
        }
      }
    }
  }
  const renderWi = setCaneCoord(nodes, st, loc, common.singleNode, warnings);
  return { nodes, renderWi };
}

// Model::Setup -> UpdateChannels -> InitModel for Candy Canes, run again as
// ModelManager::RecalcStartChannels does after a layout loads (InitModel
// rewrites the per-cane counts of a single-colour string, and the second pass
// must land on the same lights), then PrepareToDraw(true, false) and
// TranslatePoint on every light.
// port of src-core/models/Model.cpp:1085 Model::UpdateChannels
export const buildCandyCanes: ModelBuilder = (model: XmlElement, ctx: BuildContext): BuiltModel => {
  const common = readCommonModel(model, ctx);
  const { state, loc } = readCandyCaneState(model);

  let layout: CandyCaneLayout | undefined;
  let warnings: string[] = [];
  for (let pass = 0; pass < 2; pass++) {
    warnings = [];
    // GetNumStrings() is _numCanes; CalcChannelsPerString is the Candy Cane override.
    // One string on a controller (CandyCaneModel.h:28).
    const stringStartChan = stringStartChannels(ctx, state.numCanes, candyCaneChannelsPerString(common, state), { wired: 1 });
    layout = initCandyCaneModel(common, state, loc, stringStartChan, warnings);
  }
  const { nodes, renderWi } = layout!;
  const prepared = prepareThreePoint(loc, renderWi, CANDY_CANE_LOCATION_OPTIONS);
  return finishModel(nodes, prepared.matrix, ctx.nodeChannels, warnings.filter((w, i, a) => a.indexOf(w) === i), twoPointCentre(loc));
};
