// A picture's bytes with its EXIF orientation set to "as stored", so a
// browser decodes it the way xLights does. xlImage::LoadFromMemory
// (src-core/utils/xlImage.cpp:337), which ImageModel loads its picture with,
// is stbi_load_from_memory: it never reads EXIF and gives the pixels as they
// are stored. A browser's decoder turns the picture by its EXIF orientation
// (createImageBitmap has no option to stop it), so a phone photo stored on
// its side would be drawn upright where xLights draws it sideways.
//
// JPEG keeps EXIF in an APP1 segment ("Exif\0\0" then a TIFF header): the
// Orientation tag (0x0112) of its first IFD is set to 1, in a copy. PNG can
// carry EXIF in an eXIf chunk (PNG 1.5); the chunk is dropped from a copy,
// which changes no other chunk and no checksum.
//
// Browser-safe: no node: imports.

const ORIENTATION = 0x0112;
const SHORT = 3;

// The bytes as given when nothing needs changing, else a changed copy.
export function pictureAsStored(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return jpegAsStored(bytes);
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return pngAsStored(bytes);
  return bytes;
}

function jpegAsStored(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  let out = bytes;
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) break;
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break; // end of image, start of scan
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    const end = i + 2 + len;
    if (len < 2 || end > bytes.length) break;
    const exif = marker === 0xe1 && len >= 8 && bytes[i + 4] === 0x45 && bytes[i + 5] === 0x78 && bytes[i + 6] === 0x69 && bytes[i + 7] === 0x66 && bytes[i + 8] === 0 && bytes[i + 9] === 0;
    if (exif) {
      const at = orientationAt(bytes, i + 10, end);
      if (at !== null) {
        if (out === bytes) out = bytes.slice();
        const little = bytes[i + 10] === 0x49;
        out[at] = little ? 1 : 0;
        out[at + 1] = little ? 0 : 1;
      }
    }
    i = end;
  }
  return out;
}

// The byte offset of the Orientation value in the TIFF structure at
// tiff..end (its first IFD), or null when it is missing, already 1, or not
// one of the turns 2..8.
function orientationAt(b: Uint8Array, tiff: number, end: number): number | null {
  if (tiff + 8 > end) return null;
  const little = b[tiff] === 0x49 && b[tiff + 1] === 0x49;
  const big = b[tiff] === 0x4d && b[tiff + 1] === 0x4d;
  if (!little && !big) return null;
  const u16 = (p: number): number => (little ? b[p] | (b[p + 1] << 8) : (b[p] << 8) | b[p + 1]);
  const u32 = (p: number): number => (little ? (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 0x1000000 : b[p] * 0x1000000 + ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]));
  if (u16(tiff + 2) !== 42) return null;
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return null;
  const count = u16(ifd);
  for (let e = 0; e < count; e++) {
    const p = ifd + 2 + e * 12;
    if (p + 12 > end) return null;
    if (u16(p) !== ORIENTATION) continue;
    if (u16(p + 2) !== SHORT || u32(p + 4) < 1) return null;
    const v = u16(p + 8);
    return v >= 2 && v <= 8 ? p + 8 : null;
  }
  return null;
}

function pngAsStored(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  let from = 0;
  let i = 8;
  while (i + 12 <= bytes.length) {
    const len = ((bytes[i] << 24) >>> 0) + ((bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]);
    const end = i + 12 + len;
    if (end > bytes.length) break;
    const type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
    if (type === 'eXIf') {
      parts.push(bytes.subarray(from, i));
      from = end;
    }
    if (type === 'IEND') break;
    i = end;
  }
  if (parts.length === 0) return bytes;
  parts.push(bytes.subarray(from));
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let k = 0;
  for (const p of parts) {
    out.set(p, k);
    k += p.length;
  }
  return out;
}
