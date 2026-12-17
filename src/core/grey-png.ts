// Reads the 8-bit greyscale PNGs tools/label-fonts.ts writes (the Label
// fonts' atlases) to their bytes, so the page has each atlas's exact alpha
// without decoding through an image element. Only what that tool writes is
// read: bit depth 8, colour type 0, no interlace; any of the five row filters.
//
// Browser-safe: inflate is given (DecompressionStream('deflate') in the page,
// node:zlib in tests).

export type Inflate = (zlib: Uint8Array) => Promise<Uint8Array>;

export async function decodeGreyPng(bytes: Uint8Array, inflate: Inflate): Promise<{ width: number; height: number; grey: Uint8Array }> {
  const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 8 || SIG.some((b, i) => bytes[i] !== b)) throw new Error('not a PNG');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 8 <= bytes.length; ) {
    const len = dv.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(at + 8);
      height = dv.getUint32(at + 12);
      if (data[8] !== 8 || data[9] !== 0 || data[12] !== 0) throw new Error('not an 8-bit greyscale PNG without interlace');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    at += 12 + len;
  }
  if (width <= 0 || height <= 0) throw new Error('PNG has no IHDR');
  const z = new Uint8Array(idat.reduce((n, d) => n + d.length, 0));
  let o = 0;
  for (const d of idat) {
    z.set(d, o);
    o += d.length;
  }
  const raw = await inflate(z);
  if (raw.length < height * (width + 1)) throw new Error('PNG data is short');
  const grey = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (width + 1)];
    const src = y * (width + 1) + 1;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const a = x > 0 ? grey[row + x - 1] : 0;
      const b = y > 0 ? grey[row - width + x] : 0;
      const c = x > 0 && y > 0 ? grey[row - width + x - 1] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`PNG row filter ${filter}`);
      grey[row + x] = (raw[src + x] + pred) & 0xff;
    }
  }
  return { width, height, grey };
}
