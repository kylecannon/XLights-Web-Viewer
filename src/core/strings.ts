// Node string types and the channels each node occupies.

// port of src-core/models/Model.cpp:2460 Model::GetNodeChannelCount
// superStringColourCount stands in for superStringColours.size().
// Index past the end of a short string reads as '\0' in std::string, so a
// short nodeType never matches the 'W' checks; charAt returns '' to the same effect.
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
