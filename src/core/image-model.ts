// What an Image model draws, from its picture and its node's colour, as
// ImageModel::DisplayModelOnWindow works it out for the house preview
// (src-core/models/ImageModel.cpp:256). The preview calls it with no colour
// and allowSelected false (src-ui-wx/layout/ModelPreview.cpp:1319), so:
//
// - A model whose StringType does not start "Single Color" (and is not "Node
//   Single Color") draws in colour mode: the picture turned to a dim grey
//   (luminance / 3), then the same grey picture again, tinted with the node's
//   colour, its alpha the grey scaled so the brightest pixel is opaque.
// - Any other model draws the picture as it is.
// - Both scale the picture's colour by the brightness the node's channel
//   gives, between OffBrightness and 100%, and its alpha by the model's
//   transparency.
//
// Browser-safe: no node: imports.

// port of src-core/models/ImageModel.cpp:267 (drawColor with allowSelected false)
export function imageColourMode(stringType: string): boolean {
  return !stringType.startsWith('Single Color') && stringType !== 'Node Single Color';
}

export interface ImageTextures {
  base: Uint8Array; // RGBA, the picture drawn with the brightness
  overlay: Uint8Array | null; // RGBA, the picture tinted with the node's colour; colour mode only
}

// port of src-core/models/ImageModel.cpp:274-316 (the picture as loaded, with
// White As Alpha and colour mode applied). rgba is the file's pixels, straight
// alpha, row 0 at the top, as xlImage::LoadFromFile gives them; it is changed
// in place and becomes base.
export function imageTextures(rgba: Uint8Array, width: number, height: number, whiteAsAlpha: boolean, colourMode: boolean): ImageTextures {
  const n = width * height;
  if (whiteAsAlpha) {
    for (let i = 0; i < n; i++) {
      const r = rgba[i * 4];
      if (r === rgba[i * 4 + 1] && r === rgba[i * 4 + 2]) rgba[i * 4 + 3] = r;
    }
  }
  if (!colourMode) return { base: rgba, overlay: null };
  let maxBrightness = 0;
  for (let i = 0; i < n; i++) {
    // int c = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 3, in double
    const c = Math.trunc((rgba[i * 4] * 0.2126 + rgba[i * 4 + 1] * 0.7152 + rgba[i * 4 + 2] * 0.0722) / 3);
    maxBrightness = Math.max(c, maxBrightness);
    rgba[i * 4] = c;
    rgba[i * 4 + 1] = c;
    rgba[i * 4 + 2] = c;
  }
  const overlay = rgba.slice();
  for (let i = 0; i < n; i++) {
    const l = overlay[i * 4 + 1];
    const a = overlay[i * 4 + 3];
    const scaled = maxBrightness > 0 ? Math.trunc((l * 255) / maxBrightness) : 0;
    overlay[i * 4 + 3] = Math.min(a, scaled);
  }
  return { base: rgba, overlay };
}

// port of src-core/models/ImageModel.cpp:439 ImageModel::GetChannelValue: the
// brightest of the node colour's three bytes.
export function imageChannelValue(r: number, g: number, b: number): number {
  return Math.max(r, g, b);
}

// port of src-core/models/ImageModel.cpp:337: the picture's brightness in
// percent, int brightness = (float)_offBrightness + (float)(100 -
// _offBrightness) * (float)value / 255.0. The texture shader multiplies the
// picture's colour by brightness / 100 (xlMetalGraphicsContext.mm:1726).
export function imageBrightness(offBrightness: number, channelValue: number): number {
  const scaled = Math.fround(Math.fround(100 - offBrightness) * Math.fround(channelValue));
  return Math.trunc(Math.fround(offBrightness) + scaled / 255.0);
}

// port of src-core/models/ImageModel.cpp:336: int alpha = (100.0 - transparency) / 100.0 * 255.0
export function imageAlpha(transparency: number): number {
  return Math.trunc(((100.0 - transparency) / 100.0) * 255.0);
}
