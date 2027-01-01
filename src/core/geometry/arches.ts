// Arches model: classic arches (NumArches x NodesPerArch, SetArchCoord) and
// layered arches (LayerSizes, SetLayerdArchCoord), placed by a ThreePoint
// location. Behaviour is the current source (the owner saves with 2026.21).

import type { XmlElement } from '../xml.ts';
import { attrStr } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import { checkLights } from './limits.ts';
import type { ThreePointLocation, ThreePointOptions } from './threepoint.ts';
import { prepareThreePoint, readThreePointLocation } from './threepoint.ts';
import {
  isPre2026Serializer,
  readLightsPerNodeAttr,
  readPositiveAttrWithParmFallback,
  strtol10,
  twoPointCentre,
  xmlAsInt,
} from './twopoint.ts';
import type { WorkNode } from './singleline.ts';
import { finishModel, resizeCoords, setNodeCount } from './singleline.ts';
import type { CommonModel } from './boxed.ts';
import { readCommonModel, stringStartChannels } from './boxed.ts';

const f32 = Math.fround;

// ArchesModel's constructor: SetModelHandleHeight(true), SetSupportsAngle(true);
// shear stays unsupported.
export const ARCHES_LOCATION_OPTIONS: ThreePointOptions = { modelHandleHeight: true, supportsShear: false };

export interface ArchesParams {
  numArches: number; // _numArches
  nodesPerArch: number; // _nodesPerArch
  lightsPerNode: number; // _lightsPerNode
  zigzag: boolean; // _zigzag
  hollow: number; // _hollow (percent)
  gap: number; // _gap
  arc: number; // _arc (degrees)
  layerSizes: number[];
}

// port of src-core/models/Model.h:755 Model::DeserializeLayerSizes (reverse = false)
// Split on ',' then strtol each piece; values <= 0 are dropped.
export function parseLayerSizes(ls: string): number[] {
  const out: number[] = [];
  if (ls === '') return out;
  for (const piece of ls.split(',')) {
    const l = strtol10(piece);
    if (l > 0) out.push(l);
  }
  return out;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:616 DeserializeArches
// Returns the parameters and the location with ArchesSkew applied to the angle.
export function readArchesParams(el: XmlElement): { params: ArchesParams; loc: ThreePointLocation } {
  const numArches = readPositiveAttrWithParmFallback(el, 'NumArches', 'parm1', '1');
  const nodesPerArch = readPositiveAttrWithParmFallback(el, 'NodesPerArch', 'parm2', '1');
  const lightsPerNode = readLightsPerNodeAttr(el);
  const loc = readThreePointLocation(el);
  // Pre-2026 files omit ZigZag when never toggled and treated that as on; 2026.04+ omitted it when off
  const zigZagDefault = isPre2026Serializer(el) ? 'true' : 'false';
  const zigzag = (attrStr(el, 'ZigZag') ?? zigZagDefault) === 'true';
  // ArchesModel.h member defaults, replaced only when the attribute is present.
  let hollow = 70;
  let gap = 0;
  let arc = 180;
  if (attrStr(el, 'Hollow') !== undefined) hollow = xmlAsInt(el, 'Hollow', 0);
  if (attrStr(el, 'Gap') !== undefined) gap = xmlAsInt(el, 'Gap', 0);
  const arcNew = attrStr(el, 'Arc');
  const arcLegacy = attrStr(el, 'arc');
  if (arcNew !== undefined || arcLegacy !== undefined) {
    arc = strtol10(arcNew ?? arcLegacy ?? '');
  }
  const layerSizes = parseLayerSizes(attrStr(el, 'LayerSizes') ?? '');
  if (attrStr(el, 'ArchesSkew') !== undefined) {
    loc.angle = xmlAsInt(el, 'ArchesSkew', 0);
  }
  return { params: { numArches, nodesPerArch, lightsPerNode, zigzag, hollow, gap, arc, layerSizes }, loc };
}

// port of src-core/utils/UtilFunctions.h:153 toRadians
export function toRadians(degrees: number): number {
  return (2.0 * Math.PI * f32(degrees)) / 360.0;
}

// port of src-core/models/ArchesModel.cpp:239 rotate_point
// All float in C++; cx is passed a double and narrowed.
export function rotatePoint(cxIn: number, cyIn: number, angle: number, x: number, y: number): [number, number] {
  const cx = f32(cxIn);
  const cy = f32(cyIn);
  const s = f32(Math.sin(angle));
  const c = f32(Math.cos(angle));
  // translate point back to origin:
  const px = f32(x - cx);
  const py = f32(y - cy);
  // rotate point
  const xnew = f32(f32(px * c) - f32(py * s));
  const ynew = f32(f32(px * s) + f32(py * c));
  // translate point back:
  return [f32(xnew + cx), f32(ynew + cy)];
}

// port of src-core/models/ArchesModel.cpp:233 ArchesModel::CalcChannelsPerString
export function archesChannelsPerString(common: CommonModel, p: ArchesParams): number {
  return common.ncc * p.nodesPerArch;
}

// std::round: half away from zero.
function roundHalfAway(v: number): number {
  return v < 0 ? -Math.round(-v) : Math.round(v);
}

export interface ArchesLayout {
  nodes: WorkNode[];
  renderWi: number;
  renderHt: number;
  // Nodes at the end that the layered loop never reached (LayerSizes add up to
  // less than NodesPerArch). They keep ActChan 0, an absolute channel, and
  // buffer position 0, 0, the left end of the inner layer. With several lights
  // to a node xLights leaves the buffer positions after the first
  // uninitialised (Node.h CoordVec::resize), so where it draws those lights is
  // arbitrary; here they are 0, 0 too.
  unassigned: number;
}

// port of src-core/models/ArchesModel.cpp:307 ArchesModel::SetArchCoord
function setArchCoord(nodes: WorkNode[], p: ArchesParams, loc: ThreePointLocation): { renderWi: number; renderHt: number } {
  const nodeCount = nodes.length;
  let midpt = p.nodesPerArch * p.lightsPerNode;
  midpt -= 1.0;
  midpt /= 2.0;
  const total = toRadians(p.arc);
  const start = (Math.PI - total) / 2.0;
  const skewAngle = f32(toRadians(loc.angle));

  const angle = -Math.PI / 2.0 + start;
  let x = midpt * Math.sin(angle) * 2.0 + p.nodesPerArch * p.lightsPerNode;
  const width = p.nodesPerArch * p.lightsPerNode * 2 - x;

  let minY = 999999;
  let gaps = 0;
  for (let n = 0; n < nodeCount; n++) {
    const xoffset = nodes[n].stringNum * width;
    const coords = nodes[n].coords;
    for (let c = 0; c < coords.length; c++) {
      // An arch of a single light has no span to spread over (midpt is 0); it sits at the top.
      const along = midpt > 0 ? (coords[c].bufX * p.lightsPerNode + c) / midpt / 2.0 : 0.5;
      const angle2 = -Math.PI / 2.0 + start + total * along;
      x = xoffset + midpt * Math.sin(angle2) * 2.0 + p.nodesPerArch * p.lightsPerNode + gaps * p.gap;
      const y = p.nodesPerArch * p.lightsPerNode * Math.cos(angle2);
      const sx = f32(x);
      const sy = f32(y * loc.height);
      [coords[c].screenX, coords[c].screenY] = rotatePoint(x, 0, skewAngle, sx, sy);
      minY = Math.min(minY, y);
    }
    if ((n + 1) % p.nodesPerArch === 0) {
      gaps++;
    }
  }
  let renderHt = f32(p.nodesPerArch * p.lightsPerNode);
  if (minY > 1) {
    renderHt = f32(renderHt - minY);
    for (const node of nodes) {
      for (const coord of node.coords) {
        coord.screenY = f32(coord.screenY - minY);
      }
    }
  }
  return { renderWi: f32(width * p.numArches + (p.numArches - 1) * p.gap), renderHt };
}

// port of src-core/models/ArchesModel.cpp:257 ArchesModel::SetLayerdArchCoord
function setLayerdArchCoord(
  nodes: WorkNode[],
  p: ArchesParams,
  loc: ThreePointLocation,
  arches: number,
  maxLen: number,
): { renderWi: number; renderHt: number } {
  const nodeCount = nodes.length;
  let midpt = maxLen * p.lightsPerNode;
  midpt -= 1.0;
  midpt /= 2.0;
  const total = toRadians(p.arc);
  const start = (Math.PI - total) / 2.0;
  const skewAngle = f32(toRadians(loc.angle));

  const angle = -Math.PI / 2.0 + start;
  let x = midpt * Math.sin(angle) * 2.0 + maxLen * p.lightsPerNode;
  const width = maxLen * p.lightsPerNode * 2 - x;

  let archgap = 0;
  if (arches > 1) {
    archgap = (1.0 - p.hollow / 100.0) / (arches - 1);
  }

  let minY = 999999;
  for (let n = 0; n < nodeCount; n++) {
    const coords = nodes[n].coords;
    const adj = 1.0 - archgap * (arches - 1 - coords[0].bufY);
    for (let c = 0; c < coords.length; c++) {
      // An arch of a single light has no span to spread over (midpt is 0); it sits at the top.
      const along = midpt > 0 ? (coords[c].bufX * p.lightsPerNode + c) / midpt / 2.0 : 0.5;
      const angle2 = -Math.PI / 2.0 + start + total * along;
      x = midpt * Math.sin(angle2) * 2.0 * adj + maxLen * p.lightsPerNode;
      const y = maxLen * p.lightsPerNode * Math.cos(angle2);
      const sx = f32(x);
      const sy = f32(y * loc.height * adj);
      [coords[c].screenX, coords[c].screenY] = rotatePoint(x, 0, skewAngle, sx, sy);
      minY = Math.min(minY, y);
    }
  }
  let renderHt = f32(p.nodesPerArch * p.lightsPerNode);
  if (minY > 1) {
    renderHt = f32(renderHt - minY);
    for (const node of nodes) {
      for (const coord of node.coords) {
        coord.screenY = f32(coord.screenY - minY);
      }
    }
  }
  return { renderWi: f32(width), renderHt };
}

// port of src-core/models/ArchesModel.cpp:75 ArchesModel::InitModel
export function initArchesModel(
  common: CommonModel,
  p: ArchesParams,
  loc: ThreePointLocation,
  stringStartChan: number[],
): ArchesLayout {
  const ncc = common.ncc;
  if (p.layerSizes.length === 0) {
    const numArches = p.numArches;
    const segmentsPerArch = p.nodesPerArch;
    checkLights(numArches * segmentsPerArch * p.lightsPerNode);

    let nodes: WorkNode[];
    if (common.singleNode) {
      nodes = setNodeCount(common, numArches * segmentsPerArch, p.lightsPerNode);
    } else {
      nodes = setNodeCount(common, numArches, segmentsPerArch);
      if (p.lightsPerNode > 1) {
        for (const node of nodes) resizeCoords(node, p.lightsPerNode);
      }
    }

    for (let y = 0; y < numArches; y++) {
      for (let x = 0; x < segmentsPerArch; x++) {
        const idx = y * segmentsPerArch + x;
        let startChan = stringStartChan[y] + x * ncc;
        if (!common.isLtoR) {
          startChan = stringStartChan[numArches - y - 1] + (segmentsPerArch - x - 1) * ncc;
        }

        nodes[idx].actChan = startChan;
        nodes[idx].stringNum = y;

        for (const c of nodes[idx].coords) {
          c.bufX = x;
          c.bufY = y;
        }
      }
    }
    const size = setArchCoord(nodes, p, loc);
    return { nodes, renderWi: size.renderWi, renderHt: size.renderHt, unassigned: 0 };
  }

  checkLights(p.nodesPerArch * p.lightsPerNode);
  let maxLen = 0;
  let lcount = 0;
  for (const it of p.layerSizes) {
    maxLen = Math.max(maxLen, it);
    lcount++;
  }
  checkLights(maxLen);
  let nodes: WorkNode[];
  if (common.singleNode) {
    nodes = setNodeCount(common, p.nodesPerArch, p.lightsPerNode);
  } else {
    nodes = setNodeCount(common, 1, p.nodesPerArch);
    if (p.lightsPerNode > 1) {
      for (const node of nodes) resizeCoords(node, p.lightsPerNode);
    }
  }

  let idx = 0;
  let dir = common.isLtoR;
  const inOut = common.isBotToTop;
  const layerCount = p.layerSizes.length;
  for (let layer = 0; layer < layerCount; layer++) {
    let yy = layer;
    if (inOut) yy = layerCount - layer - 1;
    const it = p.layerSizes[yy];
    if (idx < nodes.length) {
      if (it === 1) {
        const startChan = stringStartChan[0] + idx * ncc;
        nodes[idx].actChan = startChan;
        nodes[idx].stringNum = yy;
        for (const c of nodes[idx].coords) {
          c.bufX = Math.trunc(maxLen / 2);
          c.bufY = yy;
        }
        idx++;
      } else {
        const gap = f32(f32(maxLen - 1) / f32(it - 1));
        for (let x = 0; x < it; x++) {
          if (idx < nodes.length) {
            let xx = roundHalfAway(f32(f32(x) * gap));
            if (!dir) {
              xx = maxLen - 1 - xx;
            }
            const startChan = stringStartChan[0] + idx * ncc;

            nodes[idx].actChan = startChan;
            nodes[idx].stringNum = 0;

            for (const c of nodes[idx].coords) {
              c.bufX = xx;
              c.bufY = yy;
            }
          }
          idx++;
        }
      }
      if (p.zigzag) dir = !dir;
    }
  }
  const unassigned = Math.max(0, nodes.length - idx);
  for (let n = nodes.length - unassigned; n < nodes.length; n++) nodes[n].absolute = true;
  const size = setLayerdArchCoord(nodes, p, loc, lcount, maxLen);
  return { nodes, renderWi: size.renderWi, renderHt: size.renderHt, unassigned };
}

// Model::Setup -> UpdateChannels -> InitModel for Arches, then
// PrepareToDraw(true, false) and TranslatePoint on every light.
// port of src-core/models/Model.cpp:1085 Model::UpdateChannels
export const buildArches: ModelBuilder = (model: XmlElement, ctx: BuildContext): BuiltModel => {
  const warnings: string[] = [];
  const common = readCommonModel(model, ctx);
  const { params, loc } = readArchesParams(model);

  // GetNumStrings() is _numArches; CalcChannelsPerString is the Arches override.
  // One string on a controller (ArchesModel.h:25).
  const stringStartChan = stringStartChannels(ctx, params.numArches, archesChannelsPerString(common, params), { wired: 1 });
  const layout = initArchesModel(common, params, loc, stringStartChan);

  if (layout.unassigned > 0) {
    warnings.push(
      `LayerSizes="${params.layerSizes.join(',')}" adds up to fewer than NodesPerArch=${params.nodesPerArch}; ` +
        `the last ${layout.unassigned} node(s) sit at the left end of the inner layer on channel 1, as xLights leaves them (ActChan 0)`,
    );
  }

  const prepared = prepareThreePoint(loc, layout.renderWi, ARCHES_LOCATION_OPTIONS);
  return finishModel(layout.nodes, prepared.matrix, ctx.nodeChannels, warnings, twoPointCentre(loc));
};
