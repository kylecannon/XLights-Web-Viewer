// Shared contract between the model builders and everything that consumes them.

import type { XmlElement } from '../xml.ts';
import type { Mat4, Vec3 } from '../math.ts';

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
  // The model's centre, world space and never flattened, as
  // ModelScreenLocation::GetHcenterPos/GetVcenterPos/GetDcenterPos give it:
  // the house preview sorts its models on it every frame
  // (src-ui-wx/layout/ModelPreview.cpp:1306 ModelPreview::Render).
  centre: Vec3;
  // Set by a model whose InitModel replaces the StringType the file gives
  // (Channel Block): the string type its nodes have, and the custom colour
  // of each node in node order, in a form src/core/color.ts parseXlColor reads.
  forcedString?: { stringType: string; nodeColours: string[] };
  // Set by a model xLights draws as a picture rather than as lights (Image,
  // Label). Its node keeps its channels, colour slot and the two corner
  // coords xLights gives it, but src/core/show.ts places no light for it.
  surface?: ModelSurface;
}

// What an Image or Label model draws, in model-local units: the square
// -0.5..0.5 in x and y at z = 0, through matrix (model-local to world, the
// matrix BoxedScreenLocation::ApplyModelViewMatrices applies).
export type ModelSurface = ImageSurface | LabelSurface;

export interface ImageSurface {
  kind: 'image';
  matrix: Mat4;
  file: string; // the Image attribute as written
  whiteAsAlpha: boolean;
  offBrightness: number;
}

export interface LabelSurface {
  kind: 'label';
  matrix: Mat4;
  text: string;
  fontSize: number; // as set (LabelModel::SetLabelFontSize), before the 8..40 clamp
  colour: [number, number, number, number]; // r, g, b, a bytes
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
