// Shared contract between the model builders and everything that consumes them.

import type { XmlElement } from '../xml.ts';
import type { Mat4, Vec3 } from '../math.ts';
import type { DmxSpec } from '../dmx/model.ts';

// offset: channel offset of the node's first channel from the model's first
// channel, 0-based (xLights ActChan minus the model start). It can be
// negative: a MultiPoint with Dir="R" counts its channels down from the start.
// coords: world-space position of each light of the node (xLights Coords after
// the screen-location transform, 3D).
// absolute: offset is the node's 0-based absolute channel rather than an offset
// from the model's first channel. A node xLights' InitModel never assigns keeps
// ActChan 0 whatever the model's start (Arches, Circle and Star nodes no layer
// reaches, the one node of a Poly Line with no lights). Such a node counts for
// Model::GetFirstChannel but not for the builder's channelCount. In a Tree
// with exportFirstStrand above 1 every node is absolute: xLights takes the
// model's start off again (matrix.ts initVMatrix).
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

// Where the house preview draws a model from, beyond its lights' positions
// (the model's screen location in xLights, src-core/models/*ScreenLocation.cpp).
// matrix: model-local to world, the matrix ApplyModelViewMatrices applies to
// the node vertices, which the coords went through; in a 2D layout the
// preview then drops z. centre: GetHcenterPos, GetVcenterPos and
// GetDcenterPos, which ModelPreview sorts models by (unflattened in 2D).
// span: the largest absolute component of TranslatePoint(1, 1, 1) less
// TranslatePoint(-1, -1, -1), which Model::DisplayModelOnWindow divides a
// circle light's size by. TranslatePoint is the drawn matrix except for a
// boxed model (see boxed.ts boxedSpan).
export interface ModelPlacement {
  matrix: Mat4;
  centre: Vec3;
  span: number;
}

// The span of a location whose TranslatePoint is the drawn matrix.
// port of src-core/models/Model.cpp:3137 Model::DisplayModelOnWindow (the circle size's length, at :3243)
export function matrixSpan(m: Mat4): number {
  const a = [0, 1, 2].map((r) => 2 * (m[r] + m[4 + r] + m[8 + r]));
  return Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2]));
}

// A Custom model's background image: file as the layout names it
// (CustomBkgImage); the six vertices of its textured quad, x, y, z, u, v
// each, in world space (z kept in 2D); its brightness in percent; its alpha,
// 0..255.
export interface ModelBackground {
  file: string;
  vertices: number[];
  brightness: number;
  alpha: number;
}

// BuiltModel.channelCount of nodes that read nodeChannels channels each: the
// highest offset plus one node's channels, absolute nodes left out; when every
// node is absolute, the highest channel of any, counted from channel 0.
export function channelSpan(nodes: readonly BuiltNode[], nodeChannels: number): number {
  let top = -Infinity;
  let absolute = -nodeChannels;
  for (const n of nodes) {
    if (n.absolute === true) absolute = Math.max(absolute, n.offset);
    else if (n.offset > top) top = n.offset;
  }
  return (top === -Infinity ? absolute : top) + nodeChannels;
}

// nodes: in xLights node index order.
// channelCount: channelSpan of the nodes, which the builders' tests check. The
// layout takes a model's first and last channel from its nodes (endsOf).
export interface BuiltModel {
  nodes: BuiltNode[];
  channelCount: number;
  warnings: string[];
  // placement.centre is world space and never flattened: the house preview
  // sorts its models on it every frame (src/core/draw-order.ts).
  placement: ModelPlacement;
  background?: ModelBackground;
  // Set by a model whose InitModel replaces the StringType the file gives
  // (Channel Block): the string type its nodes have, and the custom colour
  // of each node in node order, in a form src/core/color.ts parseXlColor reads.
  // channelsPerNode, when set, is the channel count of each node
  // (Model::GetChanCountPerNode) where it is not 1, the forced types' own.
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

// channelsPerNode: the channels a builder counts between one node and the next
// (Model::GetNodeChannelCount). nodeChannels: the channels each node reads
// (GetChanCount of its class), which the model's last channel is counted by.
// They differ for the string types strings.ts nodeClassChannels names.
export interface BuildContext {
  channelsPerNode: number;
  nodeChannels: number;
  is3d: boolean;
  xlightsVersion: string;
  // Set for a model whose strings have start channels of their own
  // (Advanced="1"), which only the whole show can resolve. The builder hands
  // over where its strings start without them (offsets from the model's first
  // channel) and lays its nodes out from the starts it gets back. layout.ts
  // tells from those which string a node is on, and puts the string where it
  // starts. A model of one string need not call it.
  // own: the String<n> values xLights reads, for a type that counts them
  // itself (PolyStrings); by default the count every type shares.
  // lowest: every node counts from the lowest of the starts (Custom).
  stringStarts?: (starts: number[], own?: number, lowest?: boolean) => number[];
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
