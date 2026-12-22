// A PNG writer for the tools, the tests and the browser tests' made-up shows
// and pictures (an Image model's, a DMX servo's): 8 bits a channel, grey
// (1 channel), RGB (3) or RGBA (4), each row Sub-filtered and the whole
// deflated at level 9.
//
//   node tools/png.ts   writes test/fixtures/xlights-oracle/images/*.png

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const COLOUR_TYPE: Record<number, number> = { 1: 0, 3: 2, 4: 6 };

// data: width * height * channels bytes, top row first.
export function encodePng(width: number, height: number, channels: 1 | 3 | 4, data: Uint8Array): Buffer {
  if (data.length !== width * height * channels) throw new Error(`encodePng: ${data.length} bytes for ${width}x${height}x${channels}`);
  const stride = width * channels;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1);
    raw[o] = 1; // Sub
    for (let x = 0; x < stride; x++) {
      const v = data[y * stride + x];
      const left = x >= channels ? data[y * stride + x - channels] : 0;
      raw[o + 1 + x] = (v - left) & 0xff;
    }
  }
  const chunk = (type: string, body: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = COLOUR_TYPE[channels];
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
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
  return encodePng(width, height, 4, px);
}

if (import.meta.main) {
  const dir = path.join(import.meta.dirname, '..', 'test', 'fixtures', 'xlights-oracle', 'images');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'base.png'), framedBox(8, 8, [90, 90, 110], [240, 200, 40]));
  fs.writeFileSync(path.join(dir, 'arm.png'), framedBox(16, 4, [40, 160, 220], [250, 250, 250]));
  console.log(`wrote ${dir}/base.png and arm.png`);
}
