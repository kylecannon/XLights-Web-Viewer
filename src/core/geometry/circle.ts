// Circle model: concentric rings (layers) of lights, placed by a boxed
// location.

import type { XmlElement } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import type { CommonModel, LocalNode } from './boxed.ts';
import {
  calcChannelsPerString,
  checkIndividualStartChannels,
  commonWarnings,
  finishBoxedModel,
  pugiStr,
  readAttrWithParmFallback,
  readCommonModel,
  readPositiveAttrWithParmFallback,
  stringStartChannels,
} from './boxed.ts';
import { setNodeCount } from './matrix.ts';
import { parseLayerSizes } from './arches.ts';

export interface CircleParams {
  numStrings: number; // _numStrings
  nodesPerString: number; // _nodesPerString
  centerPercent: number; // _centerPercent
  insideOut: boolean; // _insideOut
  layerSizes: number[]; // inside -> outside
}

// The layer sizes with Model's setters, which InitModel and InitCircle use
// to fill and clamp them.
class LayerSizes {
  sizes: number[];
  constructor(sizes: number[]) {
    this.sizes = [...sizes];
  }
  // port of src-core/models/Model.h:682 Model::SetLayerSizeCount
  setCount(count: number): void {
    const oldCount = this.sizes.length;
    this.sizes.length = count;
    for (let i = oldCount; i < count; i++) this.sizes[i] = 1;
  }
  // port of src-core/models/Model.h:724 Model::SetLayerSize (a size of 0 is ignored)
  set(layer: number, size: number): void {
    if (this.sizes.length > layer && size !== 0) this.sizes[layer] = size;
  }
  // port of src-core/models/Model.h:730 Model::GetLayerSize
  get(layer: number): number {
    return this.sizes.length > layer ? this.sizes[layer] : 0;
  }
  get count(): number {
    return this.sizes.length;
  }
}

// port of src-core/utils/UtilFunctions.cpp:1010 ReverseCSV
function reverseCsv(csv: string): string {
  return csv.split(',').reverse().join(',');
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:675 XmlDeserializingModelFactory::DeserializeCircle
// (all but the common attributes; the StartSide default is applied in buildCircle)
export function readCircleParams(el: XmlElement): CircleParams {
  const numStrings = readPositiveAttrWithParmFallback(el, 'NumStrings', 'parm1', '1');
  const nodesPerString = readPositiveAttrWithParmFallback(el, 'NodesPerString', 'parm2', '1');
  // convert old circle sizes to new Layer sizes setting - this also reverses the order
  const circleSizes = pugiStr(el, 'circleSizes', '');
  const ls = circleSizes !== '' ? reverseCsv(circleSizes) : pugiStr(el, 'LayerSizes', '');
  const centerPercent = readAttrWithParmFallback(el, 'centerPercent', 'parm3', '0');
  const insideOut = pugiStr(el, 'InsideOut', '0') === '1';
  return { numStrings, nodesPerString, centerPercent, insideOut, layerSizes: parseLayerSizes(ls) };
}

// port of src-core/models/CircleModel.cpp:59 CircleModel::NodesPerString
function circleNodesPerString(p: CircleParams, cm: CommonModel): number {
  if (cm.singleNode) return 1;
  const ts = cm.smartTs;
  if (ts <= 1) return p.nodesPerString;
  return p.nodesPerString * ts;
}

export interface CircleLayout {
  nodes: LocalNode[];
  // Nodes no layer reached, at the tail: the layer sizes add up to fewer
  // lights than the model has, or a SingleNode Circle has more strings than
  // layers (GetStrandLength gives one node a layer). InitCircle and
  // SetCircleCoord skip them, so they keep ActChan 0, an absolute channel,
  // and every coord at the model's centre.
  unassigned: number;
}

// port of src-core/models/CircleModel.cpp:71 CircleModel::InitModel
// with :95 InitCircle and :165 SetCircleCoord.
export function initCircleModel(p: CircleParams, cm: CommonModel, stringStartChan: number[]): CircleLayout {
  const layers = new LayerSizes(p.layerSizes);
  if (layers.count === 0) layers.setCount(1);
  if (layers.count === 1) layers.set(0, p.numStrings * p.nodesPerString);

  // port of src-core/models/CircleModel.cpp:26 CircleModel::GetStrandLength
  // strands are in wiring order; layer sizes are stored inside -> outside
  const strandLength = (strand: number): number => {
    if (cm.singleNode) return 1;
    return layers.get(p.insideOut ? strand : layers.count - strand - 1);
  };

  // ---- InitCircle
  let maxLights = 0;
  const numLights = p.numStrings * p.nodesPerString;
  let cnt = 0;
  for (let x = 0; x < layers.count; x++) {
    if (cnt + layers.get(x) > numLights) {
      if (cnt > numLights) {
        layers.set(x, 0);
      } else {
        layers.set(x, numLights - cnt);
      }
    }
    cnt += layers.get(x);
    if (layers.get(x) > maxLights) maxLights = layers.get(x);
  }

  const nodes = setNodeCount(p.numStrings, p.nodesPerString, cm);
  let LastStringNum = -1;
  let chan = 0;
  const ChanIncr = cm.ncc;
  let node = 0;
  let nodesToMap = nodes.length;
  for (let circle = 0; circle < layers.count; circle++) {
    let idx = 0;
    const strandLen = strandLength(circle);
    const loopCount = Math.min(nodesToMap, strandLen);
    // int division, as in xLights
    const fudge = Math.trunc((-1 * maxLights) / strandLen) + 1;
    for (let n = 0; n < loopCount; n++) {
      // Model::SetNodeCount: a SingleNode string is one node, otherwise
      // nodesPerString nodes to a string.
      const stringNum = cm.singleNode ? node : Math.trunc(node / p.nodesPerString);
      if (stringNum !== LastStringNum) {
        LastStringNum = stringNum;
        chan = stringStartChan[LastStringNum];
      }
      nodes[node].actChan = chan;
      chan += ChanIncr;
      const pct = loopCount === 1 ? n : n / (loopCount - 1);
      for (const c of nodes[node].coords) {
        const bufY = p.insideOut ? layers.count - circle - 1 : circle;
        if (loopCount === 1) {
          c.bufX = idx;
          c.bufY = bufY;
        } else {
          c.bufX = strandLength(circle) === maxLights ? idx : Math.floor(pct * (maxLights - 1.0 + fudge));
          c.bufY = bufY;
          idx++;
        }
      }
      node++;
    }
    nodesToMap -= loopCount;
  }
  const assigned = node;

  // ---- SetCircleCoord
  let maxSize = 0;
  for (const x of layers.sizes) if (x > maxSize) maxSize = x;
  nodesToMap = nodes.length;
  node = 0;
  const maxRadius = maxSize / 2.0;
  const minRadius = (p.centerPercent / 100.0) * maxRadius;
  const count = layers.count;
  for (let circle = 0; circle < count; circle++) {
    const loopCount = Math.min(nodesToMap, strandLength(circle));
    const radius =
      count === 1
        ? maxRadius
        : p.insideOut
          ? minRadius + (maxRadius - minRadius) * (1.0 - (count - circle - 1) / (count - 1))
          : minRadius + (maxRadius - minRadius) * (1.0 - circle / (count - 1));
    for (let n = 0; n < loopCount; n++) {
      const coords = nodes[node].coords;
      const coordCount = coords.length;
      for (let c = 0; c < coordCount; c++) {
        let angle = (cm.isBotToTop ? -Math.PI : 0) + Math.PI * (loopCount === 1 ? c / coordCount : n / loopCount) * 2.0;
        if (!cm.isLtoR) angle *= -1;
        coords[c].x = Math.sin(angle) * radius;
        coords[c].y = Math.cos(angle) * radius;
      }
      node++;
    }
    nodesToMap -= loopCount;
  }
  for (let n = assigned; n < nodes.length; n++) nodes[n].absolute = true;
  return { nodes, unassigned: nodes.length - assigned };
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:675 XmlDeserializingModelFactory::DeserializeCircle
// then Model::Setup -> UpdateChannels -> CircleModel::InitModel.
export const buildCircle: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const cm = readCommonModel(el, ctx);
  // A Circle with no StartSide starts at the top (SetStartSide("T") sets
  // isBotToTop false, XmlDeserializingModelFactory.cpp:689).
  if (el.attrs.StartSide === undefined) cm.isBotToTop = false;
  const warnings = commonWarnings(el);
  const p = readCircleParams(el);
  checkIndividualStartChannels(el, cm, p.numStrings);
  const ssc = stringStartChannels(p.numStrings, calcChannelsPerString(circleNodesPerString(p, cm), cm));
  const layout = initCircleModel(p, cm, ssc);
  if (layout.unassigned > 0) {
    const cause = cm.singleNode
      ? `a single-node Circle places one string per layer, and its ${Math.max(1, p.layerSizes.length)} layer(s) are fewer than its ${p.numStrings} strings`
      : `LayerSizes="${p.layerSizes.join(',')}" adds up to fewer than the model's ${p.numStrings * p.nodesPerString} lights`;
    warnings.push(
      `${cause}; the last ${layout.unassigned} node(s) sit at the model's centre on channel 1, as xLights leaves them (ActChan 0)`,
    );
  }
  return finishBoxedModel(el, ctx, layout.nodes, 0, warnings);
};
