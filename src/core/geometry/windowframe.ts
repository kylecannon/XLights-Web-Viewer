// Window Frame model: one string running round a rectangle (left side, top,
// right side, bottom).

import type { XmlElement } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import { checkLights } from './limits.ts';
import type { LocalNode } from './boxed.ts';
import {
  commonWarnings,
  finishBoxedModel,
  newCoord,
  pugiStr,
  readAttrWithParmFallback,
  readCommonModel,
  stringStartChannels,
} from './boxed.ts';

const f = Math.fround;

export interface WindowFrameParams {
  topNodes: number;
  sideNodes: number;
  bottomNodes: number;
  rotation: number; // 0 = clockwise, 1 = counter-clockwise
  isBotToTop: boolean;
  isLtoR: boolean;
  singleNode: boolean;
  chanIncr: number; // GetNodeChannelCount(StringType)
  startChan: number; // stringStartChan[0], relative to the model start
}

// port of src-core/models/WindowFrameModel.cpp:108 WindowFrameModel::InitFrame
// Float locals of the C++ are kept in float32 with Math.fround.
export function initFrame(p: WindowFrameParams): LocalNode[] {
  const topNodes = Math.max(0, p.topNodes);
  const sideNodes = Math.max(0, p.sideNodes);
  const bottomNodes = Math.max(0, p.bottomNodes);
  const isBotToTop = p.isBotToTop;
  const IsLtoR = p.isLtoR;

  // SetNodeCount(1, top + 2 * side + bottom, rgbOrder)
  const total = topNodes + 2 * sideNodes + bottomNodes;
  checkLights(total);
  const nodes: LocalNode[] = [];
  if (p.singleNode) {
    const n: LocalNode = { actChan: 0, coords: [] };
    for (let i = 0; i < total; i++) n.coords.push(newCoord());
    nodes.push(n);
  } else {
    for (let i = 0; i < total; i++) nodes.push({ actChan: 0, coords: [newCoord()] });
  }

  const left = sideNodes;
  const top = topNodes;
  const bottom = bottomNodes;
  const width = Math.max(top, bottom) + 2;
  const height = sideNodes;

  // SetNodeCount makes one node even for no lights, and InitFrame returns
  // before it gives it a channel, so it keeps ActChan 0.
  if (left + top + bottom === 0) return [{ actChan: 0, coords: [], absolute: true }];

  let chan = p.startChan;
  const ChanIncr = p.chanIncr;
  const dir = p.rotation === 0 ? 1.0 : -1.0;

  let wadj = 0;
  let hadj = 0;
  if (dir === -1) {
    if ((isBotToTop && IsLtoR) || (!isBotToTop && !IsLtoR)) {
      wadj = 2;
      hadj = -2;
    }
  } else {
    if ((!isBotToTop && IsLtoR) || (isBotToTop && !IsLtoR)) {
      wadj = 2;
      hadj = -2;
    }
  }

  let top_screenincr = 1;
  if (top + wadj - 1 !== 0) top_screenincr = f(f(width) / f(top + 1));
  let bot_screenincr = 1;
  // -1.0 * (float)a / (float)b is evaluated in double, then stored as float
  if (bottom + wadj - 1 !== 0) bot_screenincr = f((-1.0 * width) / (bottom + 1));

  let top_incr = 1;
  if (top === 0) top_incr = width - 1;
  else if (top + wadj + 1 !== 0) top_incr = f(f(width + wadj) / f(top + wadj + 1));

  let bot_incr = 1;
  if (bottom === 0) bot_incr = -(width - 1);
  else if (bottom + wadj + 1 !== 0) bot_incr = f((-1.0 * (width + wadj)) / (bottom + wadj + 1));

  const lengths = [left + hadj, top + wadj, left + hadj, bottom + wadj];
  const xscreenincr = [0, top_screenincr, 0, bot_screenincr];
  const yscreenincr = [1, 0, -1, 0];
  const xincr = [0, top_incr, 0, bot_incr];
  const yincr = [1, 0, -1, 0];
  const xStart = [0, 0, 0, 0];
  const yStart = [0, 0, 0, 0];
  const xScreenStart = [0, 0, 0, 0];
  const yScreenStart = [0, 0, 0, 0];
  let indexes = [0, 1, 2, 3];

  if (dir === -1) {
    // handle bottom left and top right differently
    if ((isBotToTop && IsLtoR) || (!isBotToTop && !IsLtoR)) {
      xStart[0] = 0;
      xStart[1] = width - 1;
      xStart[2] = width - 1;
      xStart[3] = 0;
      yStart[0] = height - 2;
      yStart[1] = height - 1;
      yStart[2] = 1;
      yStart[3] = 0;

      xScreenStart[0] = f(-width / 2.0);
      xScreenStart[1] = f(width / 2.0);
      xScreenStart[2] = xScreenStart[1];
      xScreenStart[3] = xScreenStart[0];
      yScreenStart[0] = f((height - 1) / 2.0 - 1.0);
      yScreenStart[1] = f((height - 1) / 2.0);
      yScreenStart[2] = f(-(height - 1) / 2.0 + 1.0);
      yScreenStart[3] = f(-(height - 1) / 2.0);
    } else {
      xStart[0] = 0;
      xStart[1] = width - 2;
      xStart[2] = width - 1;
      xStart[3] = 1;
      yStart[0] = height - 1;
      yStart[1] = height - 1;
      yStart[2] = 0;
      yStart[3] = 0;

      xScreenStart[0] = f(-width / 2.0);
      xScreenStart[1] = f(width / 2.0 - top_screenincr);
      xScreenStart[2] = f(width / 2.0);
      xScreenStart[3] = f(xScreenStart[0] - bot_screenincr);
      yScreenStart[0] = f((height - 1) / 2.0);
      yScreenStart[1] = f((height - 1) / 2.0);
      yScreenStart[2] = f(-(height - 1) / 2.0);
      yScreenStart[3] = f(-(height - 1) / 2.0);
    }
  } else {
    // handle top left and bottom right differently
    if ((!isBotToTop && IsLtoR) || (isBotToTop && !IsLtoR)) {
      xStart[0] = 0;
      xStart[1] = 0;
      xStart[2] = width - 1;
      xStart[3] = width - 1;
      yStart[0] = 1;
      yStart[1] = height - 1;
      yStart[2] = height - 2;
      yStart[3] = 0;

      xScreenStart[0] = f(-width / 2.0);
      xScreenStart[1] = xScreenStart[0];
      xScreenStart[2] = f(width / 2.0);
      xScreenStart[3] = xScreenStart[2];
      yScreenStart[0] = f(-(height - 1) / 2.0 + 1);
      yScreenStart[1] = f((height - 1) / 2.0);
      yScreenStart[2] = f((height - 1) / 2.0 - 1);
      yScreenStart[3] = f(-(height - 1) / 2.0);
    } else {
      xStart[0] = 0;
      xStart[1] = 1;
      xStart[2] = width - 1;
      xStart[3] = width - 2;
      yStart[0] = 0;
      yStart[1] = height - 1;
      yStart[2] = height - 1;
      yStart[3] = 0;

      xScreenStart[0] = f(-width / 2);
      xScreenStart[1] = f(-width / 2 + top_screenincr);
      xScreenStart[2] = f(width / 2);
      xScreenStart[3] = f(width / 2 + bot_screenincr);
      // (float)(height - 1) / 2 with an int numerator promoted to float
      yScreenStart[0] = f(-(height - 1) / 2);
      yScreenStart[1] = f((height - 1) / 2);
      yScreenStart[2] = f((height - 1) / 2);
      yScreenStart[3] = f(-(height - 1) / 2);
    }
  }

  if (IsLtoR) {
    if (isBotToTop) {
      // Bottom left
      indexes = dir === 1.0 ? [0, 1, 2, 3] : [3, 2, 1, 0];
    } else {
      // Top left
      indexes = dir === 1.0 ? [1, 2, 3, 0] : [0, 3, 2, 1];
    }
  } else {
    if (isBotToTop) {
      // Bottom right
      indexes = dir === 1.0 ? [3, 0, 1, 2] : [2, 1, 0, 3];
    } else {
      // Top right
      indexes = dir === 1.0 ? [2, 3, 0, 1] : [1, 0, 3, 2];
    }
  }

  let side = 0;
  while (lengths[indexes[side]] === 0) side++;

  let x = f(xStart[indexes[side]]);
  let y = f(yStart[indexes[side]]);
  let screenx = xScreenStart[indexes[side]];
  let screeny = yScreenStart[indexes[side]];
  let curLen = lengths[indexes[side]];

  let nd = 0;
  let cd = 0;
  let loops = nodes.length;
  if (p.singleNode) {
    loops = nodes[0].coords.length;
  }

  for (let n = 0; n < loops; n++) {
    const node = nodes[nd];
    node.actChan = chan;
    const coord = node.coords[cd];
    if (p.singleNode) {
      coord.bufX = 0;
      coord.bufY = 0;
    } else {
      coord.bufX = xincr[indexes[side]] * dir > 0 ? Math.floor(x) : Math.ceil(x);
      coord.bufY = Math.trunc(y);
      chan += ChanIncr;
    }
    coord.x = screenx;
    coord.y = screeny;

    screenx = f(screenx + f(xscreenincr[indexes[side]] * dir));
    screeny = f(screeny + f(yscreenincr[indexes[side]] * dir));
    x = f(x + f(xincr[indexes[side]] * dir));
    y = f(y + f(yincr[indexes[side]] * dir));
    curLen--;
    if (curLen <= 0) {
      side++;
      if (side >= 4) side = 0;
      while (lengths[indexes[side]] === 0) {
        side++;
        if (side >= 4) side = 0;
      }
      x = f(xStart[indexes[side]]);
      y = f(yStart[indexes[side]]);
      screenx = xScreenStart[indexes[side]];
      screeny = yScreenStart[indexes[side]];
      curLen = lengths[indexes[side]];
    }

    if (p.singleNode) cd++;
    else nd++;
  }
  return nodes;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1063 XmlDeserializingModelFactory::DeserializeWindow
// and src-core/models/WindowFrameModel.cpp:28 WindowFrameModel::InitModel
export const buildWindowFrame: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const cm = readCommonModel(el, ctx);
  const warnings = commonWarnings(el);
  const rotation = pugiStr(el, 'Rotation', 'CW');
  stringStartChannels(ctx, 1, 0, { step: ctx.channelsPerNode });
  const nodes = initFrame({
    topNodes: readAttrWithParmFallback(el, 'TopNodes', 'parm1', '0'),
    sideNodes: readAttrWithParmFallback(el, 'SideNodes', 'parm2', '0'),
    bottomNodes: readAttrWithParmFallback(el, 'BottomNodes', 'parm3', '0'),
    rotation: rotation === 'Clockwise' || rotation === 'CW' ? 0 : 1,
    isBotToTop: cm.isBotToTop,
    isLtoR: cm.isLtoR,
    singleNode: cm.singleNode,
    chanIncr: cm.ncc,
    // Window Frame has one string, so stringStartChan[0] is the model start.
    startChan: 0,
  });
  return finishBoxedModel(el, ctx, nodes, 0, warnings);
};
