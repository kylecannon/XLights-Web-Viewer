// Shared contract between the model builders and everything that consumes them.

import type { XmlElement } from '../xml.ts';
import type { Vec3 } from '../math.ts';
import type { DmxSpec } from '../dmx/model.ts';

// offset: channel offset of the node's first channel from the model's first
// channel, 0-based (xLights ActChan minus the model start). It can be
// negative: a MultiPoint with Dir="R" counts its channels down from the start.
// coords: world-space position of each light of the node (xLights Coords after
// the screen-location transform, 3D).
// absolute: offset is the node's 0-based absolute channel rather than an offset
// from the model's first channel. A node xLights' InitModel never assigns keeps
// ActChan 0 whatever the model's start (Circle nodes no layer reaches). Such a
// node counts for Model::GetFirstChannel but not for the builder's channelCount.
export interface BuiltNode {
  offset: number;
  coords: Vec3[];
  absolute?: true;
}

// The node's 0-based absolute channel in a model whose first channel is
// startChannel (0-based).
export function nodeChannel(startChannel: number, node: BuiltNode): number {
  return node.absolute === true ? node.offset : startChannel + node.offset;
}

// nodes: in xLights node index order.
// channelCount: the highest offset plus the channels of one node, the same for
// every node of a model, absolute nodes left out. layout.ts reads '>Model'
// chaining and the controller port's end channel from it.
export interface BuiltModel {
  nodes: BuiltNode[];
  channelCount: number;
  warnings: string[];
  // Set by a model whose InitModel replaces the StringType the file gives
  // (Channel Block): the string type its nodes have, and the custom colour
  // of each node in node order, in a form src/core/color.ts parseXlColor reads.
  // channelsPerNode, when set, is the channel count of each node
  // (Model::GetChanCountPerNode) where it differs from the forced type's.
  forcedString?: { stringType: string; nodeColours: string[]; channelsPerNode?: number };
  // Set by a DMX model (src/core/geometry/dmx.ts): what the house preview
  // draws in place of its nodes, which are then not drawn as lights.
  dmx?: DmxSpec;
  // Set by a model the house preview selects by a fixed model-space box
  // rather than by its nodes (a DMX model: -0.5..0.5 on each axis): that box
  // through the model's matrix, as a world-axis-aligned box. Picking,
  // outlining and flying to the model use it, so a model whose nodes sit at a
  // corner, or that has none, is still found where it is drawn.
  box?: { min: Vec3; max: Vec3 };
}

export interface BuildContext {
  channelsPerNode: number;
  is3d: boolean;
  xlightsVersion: string;
}

export type ModelBuilder = (model: XmlElement, ctx: BuildContext) => BuiltModel;

// A builder throws this for an option it does not implement; the message names
// the attribute and value.
export class UnsupportedModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedModelError';
  }
}
