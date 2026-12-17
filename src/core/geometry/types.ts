// Shared contract between the model builders and everything that consumes them.

import type { XmlElement } from '../xml.ts';
import type { Vec3 } from '../math.ts';

// offset: channel offset of the node's first channel from the model's first
// channel, 0-based (xLights ActChan minus the model start). It can be
// negative: a MultiPoint with Dir="R" counts its channels down from the start.
// coords: world-space position of each light of the node (xLights Coords after
// the screen-location transform, 3D).
export interface BuiltNode {
  offset: number;
  coords: Vec3[];
}

// nodes: in xLights node index order.
// channelCount: the highest offset plus the channels of one node, the same for
// every node of a model. layout.ts reads '>Model' chaining and the controller
// port's end channel from it.
export interface BuiltModel {
  nodes: BuiltNode[];
  channelCount: number;
  warnings: string[];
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
