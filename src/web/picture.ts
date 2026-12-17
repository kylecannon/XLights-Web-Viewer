// Pictures decoded as xLights' xlImage reads them, the one decoder for every
// picture the viewer draws: an Image model's, an Image or Terrain view
// object's, a Custom model's background, a DMX servo's and a mesh texture.
// xLights loads each of them through xlImage::LoadFromFile
// (src-core/utils/xlImage.cpp:354; ImageModel.cpp:273, ImageObject.cpp:70,
// CustomModel.cpp:158, DmxImage.cpp:89, xlMesh.cpp:128).

import { pictureAsStored } from '../core/exif-orientation.ts';

// The kind of a picture that starts with these bytes (16 are enough) when it
// is one xLights cannot read and some browser decodes, else null.
// xlImage::LoadFromMemory (src-core/utils/xlImage.cpp:337) is stb_image with
// every format compiled in (xlImage.cpp:25-26): JPEG, PNG, BMP, PSD, TGA,
// GIF, HDR, PIC and PNM, told apart by their bytes, whatever the file's name.
// TGA has no signature, so this names only kinds stb has no reader for; any
// other file goes to the browser, and one it cannot decode is named as that.
export function pictureXlightsCannotRead(head: Uint8Array): string | null {
  const at = (offset: number, text: string): boolean => [...text].every((c, i) => head[offset + i] === c.charCodeAt(0));
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'WebP';
  if (at(4, 'ftyp')) {
    const brand = String.fromCharCode(...head.subarray(8, 12));
    if (brand === 'avif' || brand === 'avis') return 'AVIF';
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return 'HEIF';
  }
  // An icon: a TGA cannot start 00 00 01 00 (image type 1 needs a colour map).
  if (head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0) return 'ICO';
  if (at(0, '\xff\x0a') || (at(4, 'JXL ') && head[3] === 0x0c)) return 'JPEG XL';
  let i = 0;
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x09 || head[i] === 0x0a || head[i] === 0x0d || head[i] === 0xef || head[i] === 0xbb || head[i] === 0xbf)) i++;
  if (at(i, '<svg') || at(i, '<?xml')) return 'SVG';
  return null;
}

// A picture decoded as xlImage reads it: as stored, its EXIF orientation not
// applied (src/core/exif-orientation.ts drops it from the bytes, since
// imageOrientation 'none' is not in every browser), no premultiplied alpha,
// no colour-space conversion. Throws when xLights cannot read the picture
// (pictureXlightsCannotRead), so it is left out or drawn as xLights draws a
// missing one, and when the browser cannot decode it. A browser that rejects
// an option (imageOrientation 'none' is newer than the others) throws a
// TypeError; it gets a second try with the options it has.
export async function decodeAsStored(blob: Blob): Promise<ImageBitmap> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const kind = pictureXlightsCannotRead(bytes.subarray(0, 16));
  if (kind !== null) throw new Error(`a ${kind} picture, which xLights cannot read`);
  const stored = pictureAsStored(bytes);
  const src = stored === bytes ? blob : new Blob([stored]);
  const plain: ImageBitmapOptions = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
  try {
    return await createImageBitmap(src, { ...plain, imageOrientation: 'none' });
  } catch (e) {
    if (!(e instanceof TypeError)) throw e;
  }
  return createImageBitmap(src, plain);
}

// decodeAsStored, or null when xLights or the browser cannot read the picture.
export async function decodePicture(blob: Blob): Promise<ImageBitmap | null> {
  try {
    return await decodeAsStored(blob);
  } catch {
    return null;
  }
}
