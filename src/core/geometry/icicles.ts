// Icicles model: strings of drops hanging from a ThreePoint line, the drop
// lengths repeating DropPattern.

import type { XmlElement } from '../xml.ts';
import { attrStr } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import { UnsupportedModelError } from './types.ts';
import type { ThreePointOptions } from './threepoint.ts';
import { prepareThreePoint, readThreePointLocation } from './threepoint.ts';
import { readPositiveAttrWithParmFallback, strtol10, twoPointCentre, xmlAsInt } from './twopoint.ts';
import { finishModel, readModelCommon, setNodeCount } from './singleline.ts';

// IciclesModel's constructor: SetSupportsShear(true); the height scales the
// location matrix. Its SetMHeight(-0.5) does not survive loading:
// DeserializeThreePointScreenLocationAttributes sets the height from the
// Height attribute, 1.0 when there is none, as readThreePointLocation does.
export const ICICLES_LOCATION_OPTIONS: ThreePointOptions = { modelHandleHeight: false, supportsShear: true };

// port of src-core/models/IciclesModel.cpp:120 IciclesModel::ParseDropSizes
export function parseDropSizes(pattern: string): { dropSizes: number[]; maxH: number } {
  let dropSizes: number[] = [];
  let maxH = 0;
  for (const piece of pattern.split(',')) {
    const d = strtol10(piece);
    if (d >= 0) {
      // we dont handle drops of less than zero
      dropSizes.push(d);
      maxH = Math.max(maxH, d);
    }
  }
  if (maxH === 0) {
    dropSizes = [5];
    maxH = 5;
  }
  return { dropSizes, maxH };
}

// Individual start channels (Advanced="1"): InitModel places every node from
// stringStartChan[0] (IciclesModel.cpp:69), so String1 is the only one read.
// String1 resolves to an absolute channel (Model.cpp:1384); written the same
// as StartChannel it lands where the plain start channel does, so that case
// builds. Any other String1, an empty one included (GetNumberFromChannelString
// reads "" as channel 1, not computable), is refused.
function checkIciclesStartChannel(el: XmlElement): void {
  if (xmlAsInt(el, 'Advanced', 0) === 0) return;
  const start = attrStr(el, 'StartChannel') ?? '1';
  const s1 = attrStr(el, 'String1') ?? '';
  if (s1 !== start) {
    throw new UnsupportedModelError(
      `Advanced="1" (individual start channels) with String1="${s1}" other than StartChannel="${start}" is not supported`,
    );
  }
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:782 XmlDeserializingModelFactory::DeserializeIcicles
// then src-core/models/IciclesModel.cpp:38 IciclesModel::InitModel, PrepareToDraw
// and TranslatePoint on every light.
export const buildIcicles: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const warnings: string[] = [];
  // checked first for its message; readModelCommon then counts String1 as the
  // one string start InitModel reads.
  checkIciclesStartChannel(el);
  const common = readModelCommon(el, ctx, 1);
  const numStrings = readPositiveAttrWithParmFallback(el, 'NumStrings', 'parm1', '1');
  const lightsPerString = readPositiveAttrWithParmFallback(el, 'NodesPerString', 'parm2', '1');
  const loc = readThreePointLocation(el);
  const { dropSizes, maxH } = parseDropSizes(attrStr(el, 'DropPattern') ?? '3,4,5,4');
  const alternateNodes = (attrStr(el, 'AlternateNodes') ?? 'false') === 'true';
  const ncc = common.nodeChannelCount;

  // Every string starts at stringStartChan[0], the model's first channel.
  const nodes = setNodeCount(common, numStrings, lightsPerString);
  let width = -1;
  let curNode = 0;
  let curCoord = 0;
  for (let x = 0; x < numStrings; x++) {
    let lights = lightsPerString;
    let y = 0;
    let curDrop = 0;
    let nodesInDrop = dropSizes[curDrop];
    width++;
    while (lights > 0) {
      if (curCoord >= nodes[curNode].coords.length) {
        curNode++;
        curCoord = 0;
      }
      while (y >= dropSizes[curDrop]) {
        width++;
        y = 0;
        curDrop++;
        if (curDrop >= dropSizes.length) curDrop = 0;
        nodesInDrop = dropSizes[curDrop];
      }
      const node = nodes[curNode];
      node.actChan = curNode * ncc;
      node.stringNum = x;
      const c = node.coords[curCoord];
      c.bufX = width;
      if (alternateNodes) {
        if (y + 1 <= Math.trunc((nodesInDrop + 1) / 2)) {
          c.bufY = maxH - 1 - 2 * y;
          c.screenY = 2 * y;
        } else {
          c.bufY = maxH - 1 - ((nodesInDrop - (y + 1)) * 2 + 1);
          c.screenY = (nodesInDrop - (y + 1)) * 2 + 1;
        }
      } else {
        c.bufY = maxH - y - 1;
        c.screenY = y;
      }
      c.screenX = width;
      lights--;
      y++;
      curCoord++;
    }
  }
  if (!common.isLtoR) {
    for (const n of nodes) {
      for (const cd of n.coords) {
        cd.bufX = width - cd.bufX;
        cd.screenX = width - cd.screenX;
      }
    }
  }
  // single icicle move to the center
  if (width === 0) {
    for (const n of nodes) {
      for (const c of n.coords) c.screenX = 0.5;
    }
    width++;
  }
  // screenLocation.SetRenderSize(width, _maxH)
  const prepared = prepareThreePoint(loc, width, ICICLES_LOCATION_OPTIONS);
  return { ...finishModel(nodes, prepared.matrix, ctx.nodeChannels, warnings, twoPointCentre(loc)), numStrings };
};
