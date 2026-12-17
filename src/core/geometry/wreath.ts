// Wreath model: every light of every string on one circle, placed by a boxed
// location.

import type { XmlElement } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import type { CommonModel } from './boxed.ts';
import {
  calcChannelsPerString,
  checkIndividualStartChannels,
  commonWarnings,
  finishBoxedModel,
  readCommonModel,
  readPositiveAttrWithParmFallback,
  stringStartChannels,
} from './boxed.ts';
import type { MatrixLayout } from './matrix.ts';
import { copyBufCoord2ScreenCoord, setNodeCount } from './matrix.ts';

// port of src-core/models/WreathModel.cpp:23 WreathModel::NodesPerString
function wreathNodesPerString(nodesPerString: number, cm: CommonModel): number {
  if (cm.singleNode) return 1;
  const ts = cm.smartTs;
  if (ts <= 1) return nodesPerString;
  return nodesPerString * ts;
}

// port of src-core/models/WreathModel.cpp:42 WreathModel::InitWreath
// x and y are ints in xLights, so the buffer positions are truncated.
export function initWreath(numStrings: number, nodesPerString: number, cm: CommonModel, stringStartChan: number[]): MatrixLayout {
  const nodes = setNodeCount(numStrings, nodesPerString, cm);
  const numlights = numStrings * nodesPerString;
  const layout: MatrixLayout = { nodes, bufferWi: numlights + 1, bufferHt: numlights + 1 };
  let LastStringNum = -1;
  const offset = Math.trunc(numlights / 2);
  const r = offset;
  let chan = 0;
  let pct = cm.isBotToTop ? 0.5 : 0.0; // % of circle, 0=top
  let pctIncr = 1.0 / numlights; // this is cw
  if (cm.isLtoR !== cm.isBotToTop) pctIncr *= -1.0; // adjust to ccw
  const ChanIncr = cm.ncc;
  for (let n = 0; n < nodes.length; n++) {
    // Model::SetNodeCount: a SingleNode string is one node, otherwise
    // nodesPerString nodes to a string.
    const stringNum = cm.singleNode ? n : Math.trunc(n / nodesPerString);
    if (stringNum !== LastStringNum) {
      LastStringNum = stringNum;
      chan = stringStartChan[LastStringNum];
    }
    nodes[n].actChan = chan;
    chan += ChanIncr;
    for (const c of nodes[n].coords) {
      c.bufX = Math.trunc(r * Math.sin(pct * 2.0 * Math.PI) + offset + 0.5);
      c.bufY = Math.trunc(r * Math.cos(pct * 2.0 * Math.PI) + offset + 0.5);
      pct += pctIncr;
      if (pct >= 1.0) pct -= 1.0;
      if (pct < 0.0) pct += 1.0;
    }
  }
  return layout;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1075 XmlDeserializingModelFactory::DeserializeWreath
// and src-core/models/WreathModel.cpp:35 WreathModel::InitModel
export const buildWreath: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const cm = readCommonModel(el, ctx);
  const warnings = commonWarnings(el);
  const numStrings = readPositiveAttrWithParmFallback(el, 'NumStrings', 'parm1', '1');
  const nodesPerString = readPositiveAttrWithParmFallback(el, 'NodesPerString', 'parm2', '50');
  checkIndividualStartChannels(el, cm, numStrings);
  const ssc = stringStartChannels(numStrings, calcChannelsPerString(wreathNodesPerString(nodesPerString, cm), cm));
  const layout = initWreath(numStrings, nodesPerString, cm, ssc);
  copyBufCoord2ScreenCoord(layout);
  return finishBoxedModel(el, ctx, layout.nodes, 0, warnings);
};
