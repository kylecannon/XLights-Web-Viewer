// pictureAsStored (src/core/exif-orientation.ts): the EXIF orientation of a
// JPEG set to 1 and a PNG's eXIf chunk dropped, in a copy, so the browser
// decodes the picture as stored, as xLights' stb_image does. The browser side
// (that the result really decodes unturned) is e2e/dev.spec.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pictureAsStored } from '../src/core/exif-orientation.ts';
import { encodePng } from '../tools/png.ts';

// A TIFF block whose first IFD holds Software (a string, offset elsewhere)
// then Orientation.
function tiff(little: boolean, orientation: number, type = 3): number[] {
  const u16 = (v: number): number[] => (little ? [v & 255, v >> 8] : [v >> 8, v & 255]);
  const u32 = (v: number): number[] => (little ? [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24] : [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
  const value = type === 3 ? [...u16(orientation), 0, 0] : u32(orientation);
  return [
    ...(little ? [0x49, 0x49] : [0x4d, 0x4d]),
    ...u16(42),
    ...u32(8),
    ...u16(2),
    ...u16(0x0131), ...u16(2), ...u32(4), ...u32(38),
    ...u16(0x0112), ...u16(type), ...u32(1), ...value,
    ...u32(0),
    0x78, 0x6c, 0x77, 0, // "xlw\0"
  ];
}

function segment(marker: number, data: number[]): number[] {
  return [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...data];
}

const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0];
const APP0 = segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const SCAN = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9];

function jpeg(...segments: number[][]): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([0xff, 0xd8, ...segments.flat(), ...SCAN]);
}

test('a JPEG turned by its EXIF orientation comes back as stored, in a copy', () => {
  for (const little of [true, false]) {
    const exif = segment(0xe1, [...EXIF, ...tiff(little, 6)]);
    const src = jpeg(APP0, exif);
    const before = src.slice();
    const out = pictureAsStored(src);
    assert.notEqual(out, src, 'a copy');
    assert.deepEqual([...src], [...before], 'the bytes given are left alone');
    // Orientation's value sits 2 (SOI) + APP0 + 4 (marker, length) + 6 (Exif) + 8 + 2 + 12 + 8 bytes in.
    const at = 2 + APP0.length + 4 + 6 + 8 + 2 + 12 + 8;
    assert.deepEqual([out[at], out[at + 1]], little ? [1, 0] : [0, 1], little ? 'II' : 'MM');
    out[at] = before[at];
    out[at + 1] = before[at + 1];
    assert.deepEqual([...out], [...before], 'nothing else changes');
  }
});

test('a JPEG with nothing to undo is returned as it is', () => {
  for (const src of [
    jpeg(APP0),
    jpeg(APP0, segment(0xe1, [...EXIF, ...tiff(true, 1)])), // already as stored
    jpeg(APP0, segment(0xe1, [...EXIF, ...tiff(true, 9)])), // not an orientation
    jpeg(APP0, segment(0xe1, [...EXIF, ...tiff(false, 6, 4)])), // LONG, not SHORT
    jpeg(APP0, segment(0xe1, [0x68, 0x74, 0x74, 0x70, 0x3a, 0x2f, ...tiff(true, 6)])), // XMP-like, not Exif
    Uint8Array.from([0xff, 0xd8, ...APP0, ...SCAN, ...segment(0xe1, [...EXIF, ...tiff(true, 6)])]), // after the scan
    Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x01, 0x00, ...EXIF, ...tiff(true, 6)]), // segment longer than the file
    Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10, ...EXIF, 0x49, 0x49, 42, 0, 0xff, 0xff, 0xff, 0x7f]), // IFD offset past the end
  ]) {
    assert.equal(pictureAsStored(src), src);
  }
});

test("a PNG's eXIf chunk is dropped; the other chunks are kept byte for byte", () => {
  const png = new Uint8Array(encodePng(2, 1, 4, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)));
  const ihdrEnd = 8 + 12 + 13;
  const data = tiff(false, 8);
  // The checksum is not checked by pictureAsStored, so any will do here.
  const chunk = [0, 0, 0, data.length, 0x65, 0x58, 0x49, 0x66, ...data, 1, 2, 3, 4];
  const withExif = Uint8Array.from([...png.subarray(0, ihdrEnd), ...chunk, ...png.subarray(ihdrEnd)]);
  assert.deepEqual([...pictureAsStored(withExif)], [...png]);
  assert.equal(pictureAsStored(png), png, 'no eXIf: as it is');
});

test('other files are returned as they are', () => {
  for (const s of ['GIF89a....', 'BM......', 'not a picture']) {
    const b = new TextEncoder().encode(s) as Uint8Array<ArrayBuffer>;
    assert.equal(pictureAsStored(b), b);
  }
  const empty = new Uint8Array(0);
  assert.equal(pictureAsStored(empty), empty);
});
