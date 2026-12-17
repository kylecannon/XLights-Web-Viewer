// Shared contract between the model builders and everything that consumes them.

import type { XmlElement } from '../xml.ts';
import type { Vec3 } from '../math.ts';

// offset: channel offset of the node's first channel from the model's first
// channel, 0-based (xLights ActChan minus the model start).
// coords: world-space position of each light of the node (xLights Coords after
// the screen-location transform, 3D).
export interface BuiltNode {
  offset: number;
  coords: Vec3[];
}

// nodes: in xLights node index order.
// channelCount: channels the model occupies (used for '>Model' chaining).
export interface BuiltModel {
  nodes: BuiltNode[];
  channelCount: number;
  warnings: string[];
  // Set by a model whose InitModel replaces the StringType the file gives
  // (Channel Block): the string type its nodes have, and the custom colour
  // of each node in node order, in a form src/core/color.ts parseXlColor reads.
  forcedString?: { stringType: string; nodeColours: string[] };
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
