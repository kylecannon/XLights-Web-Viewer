// The 'faces' kind of mesh pack: xLights' Skull head and jaw, two .obj files
// of 11.5 MB between them, in 500 KB. tools/mesh-packs.ts writes them;
// decodeFaces gives back what parseObj makes of the .obj, bit for bit, and
// checks that it did (a sum over the three arrays, in the header).
//
// The files say less than their size suggests, so each number is kept as its
// distance from a guess, which is mostly 0 or close to it:
//
// - a position from the vertex before it;
// - an index from the highest seen so far;
// - a normal from the one its triangle's own corners give;
// - a texture coordinate from its corner's position laid flat on the face,
//   as SketchUp's exporter worked it out.
//
// The guesses use only +, -, *, / and square roots, which every engine
// rounds the same way. How many decimals a number was printed with (six
// significant digits) is picked by comparing, never by a logarithm, which
// engines may round differently. A number the guess and a whole step do not
// give back exactly is kept as it is.
//
// Unpacked (inflated) a pack is, little-endian:
//   u32        the header's length
//   header     JSON, FacesHeader
//   u32[]      per exception, how far it is from the last in its column
//   f64[]      the exceptions' values
//   u8[]       the columns (COLUMNS), each number zigzagged and split into
//              `width` planes, the low byte of every number first
//
// Loaded by the web worker that unpacks a pack (mesh-worker.ts), and by the
// page only where the worker cannot start (late-meshes.ts).

import type { ObjGroup, ParsedObj } from './mesh.ts';

export interface FacesGroup {
  material: string | null;
  at: number; // its first triangle
  scale: number; // texture repeats per unit of length
}

export interface FacesHeader {
  triangles: number;
  columns: [count: number, width: number][]; // in COLUMNS order
  exceptions: number[]; // how many, in COLUMNS order
  groups: FacesGroup[];
  centreY: number; // the height the texture is laid from
  mtllibs: string[][];
  bounds: { min: [number, number, number]; max: [number, number, number] };
  sum: number; // faceSum of the arrays it decodes to
}

// Positions (x, y, z), per corner its position's index, per triangle its
// normal's, the normals, per corner its texture coordinate's index, and the
// texture coordinates.
export const COLUMNS = ['vx', 'vy', 'vz', 'fv', 'fn', 'nx', 'ny', 'nz', 'ft', 'tu', 'tv'] as const;
export type Column = (typeof COLUMNS)[number];

// Powers of ten, all exact.
export const TENS: readonly number[] = [1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10];
// A position is printed to 5 decimals at most.
export const POSITION_DECIMALS = 5;

// The decimals six significant digits of a number this size have.
export function decimalsOf(x: number): number {
  const a = Math.abs(x);
  if (a >= 1000) return 2;
  if (a >= 100) return 3;
  if (a >= 10) return 4;
  if (a >= 1) return 5;
  if (a >= 0.1) return 6;
  if (a >= 0.01) return 7;
  if (a >= 0.001) return 8;
  if (a >= 0.0001) return 9;
  return 10;
}

// The normal of the triangle at offsets a, b and c of v, into out.
export function faceNormal(v: ArrayLike<number>, a: number, b: number, c: number, out: Float64Array): void {
  const ux = v[b] - v[a];
  const uy = v[b + 1] - v[a + 1];
  const uz = v[b + 2] - v[a + 2];
  const wx = v[c] - v[a];
  const wy = v[c + 1] - v[a + 1];
  const wz = v[c + 2] - v[a + 2];
  const x = uy * wz - uz * wy;
  const y = uz * wx - ux * wz;
  const z = ux * wy - uy * wx;
  const length = Math.sqrt(x * x + y * y + z * z) || 1;
  out[0] = x / length;
  out[1] = y / length;
  out[2] = z / length;
}

// The two directions a texture runs in on a face of normal n, into out: X
// level (up cross n), then Y = n cross X. A face looking straight up or down
// has none level, and takes the world's x.
export function faceAxes(nx: number, ny: number, nz: number, out: Float64Array): void {
  const level = Math.sqrt(nx * nx + nz * nz);
  const x0 = level > 0 ? nz / level : 1;
  const x2 = level > 0 ? -nx / level : 0;
  out[0] = x0;
  out[1] = x2;
  out[2] = ny * x2;
  out[3] = nz * x0 - nx * x2;
  out[4] = -ny * x0;
}

// FNV-1a over the arrays' 32-bit words.
export function faceSum(arrays: readonly Float32Array[]): number {
  let h = 0x811c9dc5;
  for (const a of arrays) {
    const words = new Uint32Array(a.buffer, a.byteOffset, a.length);
    for (let i = 0; i < words.length; i++) h = Math.imul(h ^ words[i], 0x01000193);
  }
  return h >>> 0;
}

// A column's exceptions, in order: at() says whether number i is one.
class Exceptions {
  private readonly places: Uint32Array;
  private readonly values: Float64Array;
  private next = 0;
  value = 0;

  constructor(places: Uint32Array, values: Float64Array) {
    this.places = places;
    this.values = values;
  }

  at(i: number): boolean {
    if (this.next >= this.places.length || this.places[this.next] !== i) return false;
    this.value = this.values[this.next++];
    return true;
  }
}

// raw: the pack, inflated. Throws when it is not one or does not decode to
// the mesh it was made from.
export function decodeFaces(raw: Uint8Array): ParsedObj {
  const broken = (what: string): Error => new Error(`the mesh pack is damaged (${what})`);
  if (raw.length < 4) throw broken('no header');
  const headEnd = 4 + new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0, true);
  if (headEnd > raw.length) throw broken('its header is cut short');
  let h: FacesHeader;
  try {
    h = JSON.parse(new TextDecoder().decode(raw.subarray(4, headEnd))) as FacesHeader;
  } catch {
    throw broken('its header cannot be read');
  }
  const odd = h.exceptions.reduce((a, b) => a + b, 0);
  const planes = h.columns.reduce((a, [n, w]) => a + n * w, 0);
  let at = headEnd;
  if (raw.length !== at + odd * 12 + planes) throw broken(`${raw.length} bytes, not ${at + odd * 12 + planes}`);

  const steps = new Uint32Array(raw.slice(at, at + odd * 4).buffer);
  at += odd * 4;
  const values = new Float64Array(raw.slice(at, at + odd * 8).buffer);
  at += odd * 8;
  const column = {} as Record<Column, Int32Array>;
  const except = {} as Record<Column, Exceptions>;
  let e = 0;
  COLUMNS.forEach((name, k) => {
    const [n, width] = h.columns[k];
    const out = new Int32Array(n);
    for (let b = 0; b < width; b++) {
      const shift = 8 * b;
      for (let i = 0; i < n; i++) out[i] |= raw[at + i] << shift;
      at += n;
    }
    for (let i = 0; i < n; i++) out[i] = (out[i] >>> 1) ^ -(out[i] & 1);
    column[name] = out;
    const count = h.exceptions[k];
    const places = steps.slice(e, e + count);
    for (let i = 1; i < count; i++) places[i] += places[i - 1];
    except[name] = new Exceptions(places, values.subarray(e, e + count));
    e += count;
  });

  const nv = column.vx.length;
  const v = new Float64Array(nv * 3);
  const unit = TENS[POSITION_DECIMALS];
  (['vx', 'vy', 'vz'] as const).forEach((name, c) => {
    const step = column[name];
    const odd = except[name];
    let last = 0;
    for (let i = 0; i < nv; i++) {
      if (odd.at(i)) {
        v[i * 3 + c] = odd.value;
        last = Math.round(odd.value * unit);
      } else {
        last += step[i];
        v[i * 3 + c] = last / unit;
      }
    }
  });

  // Number i of a column, from its guess.
  const from = (name: Column, i: number, guess: number): number => {
    const odd = except[name];
    if (odd.at(i)) return odd.value;
    const ten = TENS[decimalsOf(guess)];
    return (column[name][i] + Math.round(guess * ten)) / ten;
  };
  const vn = new Float64Array(column.nx.length * 3);
  const vt = new Float64Array(column.tu.length * 2);
  const positions = new Float32Array(h.triangles * 9);
  const normals = new Float32Array(h.triangles * 9);
  const uvs = new Float32Array(h.triangles * 6);
  const { fv, fn, ft } = column;
  const guess = new Float64Array(3);
  const axes = new Float64Array(5);
  const corner = [0, 0, 0];
  let topV = -1;
  let topN = -1;
  let topT = -1;
  let g = 0;
  for (let k = 0; k < h.triangles; k++) {
    while (g + 1 < h.groups.length && h.groups[g + 1].at <= k) g++;
    const scale = h.groups[g].scale;
    for (let c = 0; c < 3; c++) {
      const i = topV + 1 - fv[k * 3 + c];
      if (i > topV) topV = i;
      corner[c] = i * 3;
      const p = k * 9 + c * 3;
      positions[p] = v[i * 3];
      positions[p + 1] = v[i * 3 + 1];
      positions[p + 2] = v[i * 3 + 2];
    }
    const n = topN + 1 - fn[k];
    if (n > topN) {
      topN = n;
      faceNormal(v, corner[0], corner[1], corner[2], guess);
      vn[n * 3] = from('nx', n, guess[0]);
      vn[n * 3 + 1] = from('ny', n, guess[1]);
      vn[n * 3 + 2] = from('nz', n, guess[2]);
    }
    const nx = vn[n * 3];
    const ny = vn[n * 3 + 1];
    const nz = vn[n * 3 + 2];
    faceAxes(nx, ny, nz, axes);
    for (let c = 0; c < 3; c++) {
      const p = k * 9 + c * 3;
      normals[p] = nx;
      normals[p + 1] = ny;
      normals[p + 2] = nz;
      const t = topT + 1 - ft[k * 3 + c];
      if (t > topT) {
        topT = t;
        const x = v[corner[c]];
        const y = v[corner[c] + 1] - h.centreY;
        const z = v[corner[c] + 2];
        vt[t * 2] = from('tu', t, scale * (axes[0] * x + axes[1] * z));
        vt[t * 2 + 1] = from('tv', t, scale * (axes[2] * x + axes[3] * y + axes[4] * z));
      }
      uvs[k * 6 + c * 2] = vt[t * 2];
      // V flipped, as parseObj flips it.
      uvs[k * 6 + c * 2 + 1] = Math.fround(1 - Math.fround(vt[t * 2 + 1]));
    }
  }
  if (faceSum([positions, normals, uvs]) !== h.sum) throw broken('it does not give back its mesh');
  const groups: ObjGroup[] = h.groups.map((x, i) => ({
    first: x.at * 3,
    count: ((i + 1 < h.groups.length ? h.groups[i + 1].at : h.triangles) - x.at) * 3,
    material: x.material,
  }));
  return { positions, normals, uvs, groups, lines: new Float32Array(0), mtllibs: h.mtllibs, warnings: [], bounds: h.bounds };
}
