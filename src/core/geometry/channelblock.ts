// Channel Block model: NumChannels single-channel nodes in a row on a
// TwoPoint location, each in its own colour.

import type { XmlElement } from '../xml.ts';
import { attrStr } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import type { WorkNode } from './singleline.ts';
import { stringStartChannels } from './boxed.ts';
import { finishModel } from './singleline.ts';
import { prepareTwoPoint, readPositiveAttrWithParmFallback, readTwoPointLocation, twoPointCentre } from './twopoint.ts';

const f32 = Math.fround;

// ChannelBlockModel::InitModel sets these whatever the file says.
export const CHANNEL_BLOCK_STRING_TYPE = 'Single Color Custom';

// A ChannelColor value. xLights writes '#rrggbb' (ChannelBlockPropertyAdapter.cpp:60),
// reads a missing one as "white", and InitChannelBlock turns an empty one into
// "white" (ChannelBlockModel.cpp:112). Any other value goes to
// xlColor::SetFromString as written (parseXlColor in src/core/color.ts): a
// colour name is looked up, and a value it cannot read is black. The node
// draws only the hue and saturation of its colour, at the channel's value
// (NodeClassCustom::GetColor, Node.h:459), so black, with no saturation, lights
// as grey to white, as white does.
function channelColour(value: string): string {
  return value === '' ? 'white' : value;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:661 XmlDeserializingModelFactory::DeserializeChannelBlock
// then src-core/models/ChannelBlockModel.cpp:68 ChannelBlockModel::InitModel and
// :99 InitChannelBlock, as ModelManager::RecalcStartChannels leaves them: the
// load ends with UpdateChannels on every model (ModelManager.cpp:917), by which
// time StringType is Single Color Custom, so every node is one channel
// (CalcChannelsPerString is GetNodeChannelCount(StringType)) and takes the
// colour its ChannelColor attribute names.
export const buildChannelBlock: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const warnings: string[] = [];
  const numChannels = readPositiveAttrWithParmFallback(el, 'NumChannels', 'parm1', '1');
  const loc = readTwoPointLocation(el);
  // One string on a controller (ChannelBlockModel.h:28).
  const ssc = stringStartChannels(ctx, numChannels, 1, { wired: 1 });

  const nodes: WorkNode[] = [];
  const nodeColours: string[] = [];
  for (let n = 0; n < numChannels; n++) {
    // SetNodeCount(_numChannels, 1) with SingleNode: one node, one light, per
    // channel, which is a string of its own.
    nodes.push({ actChan: ssc[n], stringNum: n, coords: [{ bufX: n, bufY: 0, screenX: f32(n + 0.5), screenY: 0, screenZ: 0 }] });
    nodeColours.push(channelColour(attrStr(el, `ChannelProperties.ChannelColor${n + 1}`) ?? 'white'));
  }

  // SetBufferSize(1, _numChannels), then SetRenderSize(BufferWi, 1).
  const prepared = prepareTwoPoint(loc, numChannels);
  const built = finishModel(nodes, prepared.matrix, 1, warnings, twoPointCentre(loc));
  built.forcedString = { stringType: CHANNEL_BLOCK_STRING_TYPE, nodeColours };
  return built;
};
