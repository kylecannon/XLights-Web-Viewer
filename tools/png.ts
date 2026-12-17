// Writes an RGBA PNG with node:zlib, for the made-up pictures the tests and
// the browser tests draw (a DMX servo's images). 8 bits per channel, colour
// type 6, no filtering.
//
//   node tools/png.ts   writes test/fixtures/xlights-oracle/images/*.png

import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// rgba: width * height * 4 bytes, top row first.
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  if (rgba.length !== width * height * 4) throw new Error(`${width}x${height} needs ${width * height * 4} bytes, got ${rgba.length}`);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0; // filter: none
    Buffer.from(rgba.subarray(y * width * 4, (y + 1) * width * 4)).copy(raw, y * (1 + width * 4) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

// A made-up picture: a filled box with a frame of another colour, and the
// corners left fully transparent so the drawn picture shows where alpha 0 is
// thrown away. With mark, the top-left quarter inside the frame is that
// colour, so the picture drawn upside down or mirrored looks different.
export function framedBox(
  width: number,
  height: number,
  fill: [number, number, number],
  frame: [number, number, number],
  mark?: [number, number, number],
): Buffer {
  const px = new Uint8Array(width * height * 4);
  const markW = Math.max(1, Math.floor(width / 4));
  const markH = Math.max(1, Math.floor(height / 4));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const corner = (x === 0 || x === width - 1) && (y === 0 || y === height - 1);
      const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const marked = mark !== undefined && x >= 1 && x <= markW && y >= 1 && y <= markH;
      const c = edge ? frame : marked ? mark : fill;
      px[i] = c[0];
      px[i + 1] = c[1];
      px[i + 2] = c[2];
      px[i + 3] = corner ? 0 : 255;
    }
  }
  return encodePng(width, height, px);
}

if (import.meta.main) {
  const dir = path.join(import.meta.dirname, '..', 'test', 'fixtures', 'xlights-oracle', 'images');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'base.png'), framedBox(8, 8, [90, 90, 110], [240, 200, 40]));
  fs.writeFileSync(path.join(dir, 'arm.png'), framedBox(16, 4, [40, 160, 220], [250, 250, 250]));
  console.log(`wrote ${dir}/base.png and arm.png`);
}
