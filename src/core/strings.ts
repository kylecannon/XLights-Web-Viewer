// Node string types and the channels each node occupies.

// port of src-core/models/Model.h:554 Model::SetStringType: a string type too
// short for the helpers below, which read its fourth character, is RGB Nodes.
export function stringTypeOr(value: string | undefined): string {
  return value === undefined || value.length < 3 ? 'RGB Nodes' : value;
}

// port of src-core/models/Model.h:663 Model::HasSingleNode
// True for dumb strings and traditional strings (one node per string).
export function hasSingleNode(stringType: string): boolean {
  if (stringType === 'Node Single Color') return false;
  return stringType === 'Superstring' || (stringType.length > 5 && !stringType.includes(' Nodes'));
}

// port of src-core/models/Model.cpp:2460 Model::GetNodeChannelCount
// superStringColourCount stands in for superStringColours.size().
// Index past the end of a short string reads as '\0' in std::string, so a
// short nodeType never matches the 'W' checks; charAt returns '' to the same effect.
// The channels between one node and the next in every model but a Custom one;
// what a node reads and where the model ends is nodeClassChannels.
export function nodeChannelCount(stringType: string, superStringColourCount: number): number {
  if (stringType.startsWith('Single Color')) {
    return 1;
  } else if (stringType === 'Strobes White 3fps') {
    return 1;
  } else if (stringType === 'Strobes') {
    return 1;
  } else if (stringType === '4 Channel RGBW') {
    return 4;
  } else if (stringType === '4 Channel WRGB') {
    return 4;
  } else if (stringType === 'RGBWW Nodes') {
    return 5;
  } else if (stringType.charAt(0) === 'W' || stringType.charAt(3) === 'W') {
    // various WRGB and RGBW types
    return 4;
  } else if (stringType === 'Superstring') {
    return Math.max(1, Math.trunc(superStringColourCount));
  } else if (stringType === 'Node Single Color') {
    return 1;
  }
  return 3;
}

// The class Model::SetNodeCount makes the nodes of a string type of when each
// light has one (not hasSingleNode), told by its channels: 1 NodeClassCustom,
// 3 NodeBaseClass, 4 NodeClassRGBW, 5 NodeClassRGBWW. A Custom model asks for
// its nodes one by one, with no nodes to a string, and those go by what the
// name contains; so does the one node of a Window Frame or Poly Line with no
// lights. The two agree on every name xLights offers.
// port of src-core/models/Model.cpp:2417 (NodesPerString == 0) and below it,
// with src-core/models/Model.cpp:2325 FiveChannelNodes and FourChannelNodes
export function pixelClass(stringType: string, oneByOne: boolean): 1 | 3 | 4 | 5 {
  if (stringType === 'Node Single Color') return 1;
  if (oneByOne ? stringType.includes('RGBWW') : stringType === 'RGBWW Nodes') return 5;
  return (oneByOne ? /W(RGB|RBG|GRB|GBR|BRG|BGR)|(RGB|RBG|GRB|GBR|BRG|BGR)W/.test(stringType) : stringType.charAt(3) !== ' ') ? 4 : 3;
}

// The single-node types SetNodeCount gives a node class of one channel.
const ONE_CHANNEL = /^(Single Color (Red|Green|Blue|White|Custom|Intensity)|Strobes( White 3fps)?)$/;

// GetChanCount of the nodes Model::SetNodeCount makes for a string type. It
// differs from nodeChannelCount for a single-node type SetNodeCount has no
// class for (a plain Single Color, or one named after another colour), which
// gets a 3-channel node, for a Superstring with no colours (0), and for a
// name that is no type at all (pixelClass).
// port of src-core/models/Model.cpp:2355 Model::SetNodeCount
export function nodeClassChannels(stringType: string, superStringColourCount: number, oneByOne = false): number {
  if (stringType === 'Superstring') return superStringColourCount;
  if (ONE_CHANNEL.test(stringType)) return 1;
  if (hasSingleNode(stringType)) return /^4 Channel (RGBW|WRGB)$/.test(stringType) ? 4 : 3;
  return pixelClass(stringType, oneByOne);
}
