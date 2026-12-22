// Packs xLights' own meshes (src/web/meshobjects, the source files) into the
// files the page fetches for a show that draws them:
//
//   src/web/meshpacks/<folder>/<name>.mesh  one per .obj, a zlib stream:
//       kind 'text'   the .obj's own bytes, read by parseObj
//       kind 'faces'  for an .obj over FACES_OVER bytes (the Skull's head and
//                     jaw), src/web/mesh-pack-faces.ts: smaller than any
//                     general compression of the text, and quicker to read
//   src/web/meshpacks/index.ts  each pack's address, size, bounds and
//       textures, and the text of every .mtl
//
//   node tools/mesh-packs.ts
//
// Cloudflare sends a .obj uncompressed (docs/deploying.md "What every build
// checks"), so the packs carry their own compression. Each is checked as it is
// made to unpack to exactly what parseObj makes of its .obj, and again by
// every build (tools/check-dist.ts) and by test/mesh-pack.test.ts. Run again
// after changing src/web/meshobjects. The bytes of a pack can differ between
// machines (Node's zlib picks its matches by processor); what it unpacks to
// does not, so compare that and never the bytes.

import fs from 'node:fs';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { COLUMNS, decimalsOf, decodeFaces, faceAxes, faceNormal, faceSum, POSITION_DECIMALS, TENS } from '../src/web/mesh-pack-faces.ts';
import type { Column, FacesGroup, FacesHeader } from '../src/web/mesh-pack-faces.ts';
import { parseMtl, parseObj, textureCandidates } from '../src/web/mesh.ts';
import type { ParsedObj } from '../src/web/mesh.ts';
import { BUILTIN_MESH_FILES } from '../src/core/dmx/mesh-files.ts';

const ROOT = path.join(import.meta.dirname, '..');
const SOURCE = path.join(ROOT, 'src', 'web', 'meshobjects');
const OUT = path.join(ROOT, 'src', 'web', 'meshpacks');

// An .obj over this many bytes is packed as 'faces'.
const FACES_OVER = 1024 * 1024;

// What the page calls the meshes of a folder while they load.
const WHAT: Readonly<Record<string, string>> = {
  SimpleMovingHead: 'moving head',
  MovingHead3D: 'moving head',
  Skull: 'skull',
  controller: 'controller',
};

// The texture of the Skull's files: how often it repeats per unit, by
// material (the khaki stone is 24 units wide), and the height it is laid from.
const TEXTURE_SCALE: Readonly<Record<string, number>> = { Color_M00: 1, Stone_Brushed_Khaki: 1 / 24 };
const TEXTURE_CENTRE_Y = 2.75591;

// ------------------------------------------------------------------ 'faces'

interface Read {
  v: number[];
  vt: number[];
  vn: number[];
  // Per triangle: three position indices, three texture ones, one normal.
  corners: number[][];
  groups: { material: string | null; at: number }[];
}

// The records of an .obj made only of triangles with one normal each. Throws
// on anything else, which 'faces' cannot hold.
function readTriangles(text: string): Read {
  const r: Read = { v: [], vt: [], vn: [], corners: [], groups: [] };
  let material: string | null = null;
  for (const line of text.split(/\r\n|\n|\r/)) {
    const [key, ...rest] = line.trim().split(/\s+/);
    if (key === '' || key.startsWith('#') || key === 'g' || key === 'mtllib') continue;
    if (key === 'v') r.v.push(...rest.map(Number));
    else if (key === 'vt') r.vt.push(...rest.map(Number));
    else if (key === 'vn') r.vn.push(...rest.map(Number));
    else if (key === 'usemtl') material = rest[0];
    else if (key === 'f') {
      const c = rest.map((t) => t.split('/').map((x) => Number(x) - 1));
      if (c.length !== 3 || c.some((x) => x.length !== 3 || x.some((i) => !(i >= 0)))) throw new Error(`not a triangle with all three indices: ${line}`);
      if (c[0][2] !== c[1][2] || c[0][2] !== c[2][2]) throw new Error(`a triangle with several normals: ${line}`);
      if (r.groups.length === 0 || r.groups[r.groups.length - 1].material !== material) r.groups.push({ material, at: r.corners.length });
      r.corners.push([c[0][0], c[1][0], c[2][0], c[0][1], c[1][1], c[2][1], c[0][2]]);
    } else throw new Error(`a ${key} record`);
  }
  if (r.v.length % 3 !== 0 || r.vn.length % 3 !== 0 || r.vt.length % 2 !== 0) throw new Error('a record of another length');
  return r;
}

// Each number zigzagged (small either way becomes small), split into byte
// planes, as many as the largest needs.
function bytePlanes(numbers: readonly number[]): { bytes: Uint8Array; width: number } {
  const zigzag = numbers.map((x) => (x >= 0 ? x * 2 : -x * 2 - 1));
  const top = zigzag.reduce((a, b) => Math.max(a, b), 0);
  let width = 1;
  while (top >= 2 ** (8 * width)) width++;
  if (width > 4) throw new Error(`a number too large for a pack: ${top}`);
  const bytes = new Uint8Array(numbers.length * width);
  for (let b = 0; b < width; b++) for (let i = 0; i < zigzag.length; i++) bytes[b * zigzag.length + i] = Math.floor(zigzag[i] / 2 ** (8 * b)) & 255;
  return { bytes, width };
}

// The pack of an .obj, before it is deflated; mesh is parseObj's reading of it.
export function encodeFaces(text: string, mesh: ParsedObj): Uint8Array {
  const o = readTriangles(text);
  const column = Object.fromEntries(COLUMNS.map((c) => [c, [] as number[]])) as Record<Column, number[]>;
  const odd = Object.fromEntries(COLUMNS.map((c) => [c, [] as [number, number][]])) as Record<Column, [number, number][]>;
  // value as whole steps of 10^-decimals from the guess, or as it is.
  const put = (name: Column, value: number, guess: number, decimals: number): void => {
    const ten = TENS[decimals];
    const whole = Math.round(value * ten);
    if (whole / ten === value) column[name].push(whole - Math.round(guess * ten));
    else {
      odd[name].push([column[name].length, value]);
      column[name].push(0);
    }
  };
  const unit = TENS[POSITION_DECIMALS];
  (['vx', 'vy', 'vz'] as const).forEach((name, c) => {
    let last = 0;
    for (let i = c; i < o.v.length; i += 3) {
      put(name, o.v[i], last, POSITION_DECIMALS);
      last = Math.round(o.v[i] * unit) / unit;
    }
  });
  const groups: FacesGroup[] = o.groups.map((g) => {
    const scale = TEXTURE_SCALE[g.material ?? ''];
    if (scale === undefined) throw new Error(`no texture scale for ${g.material}`);
    return { ...g, scale };
  });
  const guess = new Float64Array(3);
  const axes = new Float64Array(5);
  let topV = -1;
  let topN = -1;
  let topT = -1;
  let g = 0;
  o.corners.forEach((f, k) => {
    while (g + 1 < groups.length && groups[g + 1].at <= k) g++;
    const { scale } = groups[g];
    for (let c = 0; c < 3; c++) {
      column.fv.push(topV + 1 - f[c]);
      topV = Math.max(topV, f[c]);
    }
    const n = f[6];
    column.fn.push(topN + 1 - n);
    // Records that no triangle names in turn could not be told apart.
    if (n > topN + 1) throw new Error('a normal no triangle has named yet');
    if (n > topN) {
      topN = n;
      faceNormal(o.v, f[0] * 3, f[1] * 3, f[2] * 3, guess);
      (['nx', 'ny', 'nz'] as const).forEach((name, c) => put(name, o.vn[n * 3 + c], guess[c], decimalsOf(guess[c])));
    }
    faceAxes(o.vn[n * 3], o.vn[n * 3 + 1], o.vn[n * 3 + 2], axes);
    for (let c = 0; c < 3; c++) {
      const t = f[3 + c];
      column.ft.push(topT + 1 - t);
      if (t > topT + 1) throw new Error('a texture coordinate no triangle has named yet');
      if (t > topT) {
        topT = t;
        const x = o.v[f[c] * 3];
        const y = o.v[f[c] * 3 + 1] - TEXTURE_CENTRE_Y;
        const z = o.v[f[c] * 3 + 2];
        const u = scale * (axes[0] * x + axes[1] * z);
        const w = scale * (axes[2] * x + axes[3] * y + axes[4] * z);
        put('tu', o.vt[t * 2], u, decimalsOf(u));
        put('tv', o.vt[t * 2 + 1], w, decimalsOf(w));
      }
    }
  });
  if (topV !== o.v.length / 3 - 1 || topN !== o.vn.length / 3 - 1 || topT !== o.vt.length / 2 - 1) throw new Error('a record no triangle names');

  const planes = COLUMNS.map((c) => bytePlanes(column[c]));
  const places = COLUMNS.flatMap((c) => odd[c].map(([i], k) => i - (k > 0 ? odd[c][k - 1][0] : 0)));
  const values = COLUMNS.flatMap((c) => odd[c].map(([, value]) => value));
  const header: FacesHeader = {
    triangles: o.corners.length,
    columns: COLUMNS.map((c, k) => [column[c].length, planes[k].width]),
    exceptions: COLUMNS.map((c) => odd[c].length),
    groups,
    centreY: TEXTURE_CENTRE_Y,
    mtllibs: mesh.mtllibs,
    bounds: mesh.bounds,
    sum: faceSum([mesh.positions, mesh.normals, mesh.uvs]),
  };
  const head = Buffer.from(JSON.stringify(header));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(head.length);
  return Buffer.concat([length, head, Buffer.from(Uint32Array.from(places).buffer), Buffer.from(Float64Array.from(values).buffer), ...planes.map((p) => p.bytes)]);
}

// ------------------------------------------------------------------ comparing

// Whether two meshes are the same, bit for bit in their arrays: '' or what
// differs. Used by the build's check and the tests too.
export function meshDifference(a: ParsedObj, b: ParsedObj): string {
  for (const k of ['positions', 'normals', 'uvs', 'lines'] as const) {
    const [x, y] = [a[k], b[k]].map((f) => Buffer.from(f.buffer, f.byteOffset, f.byteLength));
    if (!x.equals(y)) return k;
  }
  for (const k of ['groups', 'mtllibs', 'warnings', 'bounds'] as const) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) return k;
  return '';
}

// ------------------------------------------------------------------ the files

export interface PackedMesh {
  rel: string; // the .obj, under meshobjects/
  kind: 'text' | 'faces';
  pack: Uint8Array;
  mesh: ParsedObj;
  textures: string[]; // under meshobjects/
}

export function packMesh(rel: string): PackedMesh {
  const bytes = fs.readFileSync(path.join(SOURCE, rel));
  const text = bytes.toString('utf8');
  const mesh = parseObj(text);
  const kind = bytes.length > FACES_OVER ? 'faces' : 'text';
  const pack = deflateSync(kind === 'faces' ? encodeFaces(text, mesh) : bytes, { level: 9 });
  if (kind === 'faces') {
    const differs = meshDifference(decodeFaces(new Uint8Array(inflateSync(pack))), mesh);
    if (differs !== '') throw new Error(`${rel}: its pack does not give back its ${differs}`);
  }
  // The textures its .mtl files name, where the page looks for them (mesh.ts
  // loadObjMaterials).
  const dir = path.posix.dirname(rel);
  const textures = new Set<string>();
  for (const names of mesh.mtllibs) {
    const lib = names.map((n) => path.posix.join(dir, n)).find((n) => BUILTIN_MESH_FILES.includes(n));
    if (lib === undefined) throw new Error(`${rel}: no ${names.join(' ')}`);
    for (const m of parseMtl(fs.readFileSync(path.join(SOURCE, lib), 'utf8')).materials) {
      if (m.diffuseTexname === '') continue;
      const at = textureCandidates(rel, m.diffuseTexname).find((c) => BUILTIN_MESH_FILES.includes(c));
      if (at === undefined) throw new Error(`${rel}: no ${m.diffuseTexname}`);
      textures.add(at);
    }
  }
  return { rel, kind, pack, mesh, textures: [...textures] };
}

function indexText(packs: readonly PackedMesh[]): string {
  const q = (x: unknown): string => (typeof x === 'string' ? `'${x.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n')}'` : JSON.stringify(x));
  const out = [
    "// Made by tools/mesh-packs.ts from src/web/meshobjects, xLights' own meshes:",
    '// what the page fetches in place of them. Run the tool again rather than',
    '// changing this file.',
    '',
    'export interface MeshPack {',
    '  url: URL;',
    '  bytes: number; // the length of the file at url',
    "  kind: 'text' | 'faces'; // how mesh-unpack.ts reads it",
    '  what: string; // what the page calls it while it loads',
    "  // What parseObj gives as the mesh's bounds: known before the pack is here.",
    '  bounds: { min: [number, number, number]; max: [number, number, number] };',
    '  textures: readonly string[]; // the pictures its materials name, in MESH_TEXTURES',
    '}',
    '',
    '// By path under meshobjects/. Each address is written out so the build ships',
    '// each file as an asset of its own.',
    'export const MESH_PACKS: Readonly<Record<string, MeshPack>> = {',
  ];
  for (const p of packs) {
    out.push(
      `  ${q(p.rel)}: {`,
      `    url: new URL(${q(`./${p.rel.replace(/\.obj$/, '.mesh')}`)}, import.meta.url),`,
      `    bytes: ${p.pack.length},`,
      `    kind: ${q(p.kind)},`,
      `    what: ${q(WHAT[p.rel.split('/')[0]])},`,
      `    bounds: { min: [${p.mesh.bounds.min.join(', ')}], max: [${p.mesh.bounds.max.join(', ')}] },`,
      `    textures: [${p.textures.map(q).join(', ')}],`,
      '  },',
    );
  }
  out.push('};', '', '// The pictures the materials name, the files in meshobjects/ themselves.', 'export const MESH_TEXTURES: Readonly<Record<string, { url: URL; bytes: number }>> = {');
  for (const rel of BUILTIN_MESH_FILES.filter((f) => !/\.(obj|mtl)$/.test(f))) {
    out.push(`  ${q(rel)}: { url: new URL(${q(`../meshobjects/${rel}`)}, import.meta.url), bytes: ${fs.statSync(path.join(SOURCE, rel)).size} },`);
  }
  out.push('};', '', '// The .mtl files, as their lines: 4 KB between them, so none is fetched on its own.', 'export const MESH_MTLS: Readonly<Record<string, readonly string[]>> = {');
  for (const rel of BUILTIN_MESH_FILES.filter((f) => f.endsWith('.mtl'))) out.push(`  ${q(rel)}: [${fs.readFileSync(path.join(SOURCE, rel), 'utf8').split('\n').map(q).join(', ')}],`);
  out.push('};', '');
  return out.join('\n');
}

if (import.meta.main) {
  const packs = BUILTIN_MESH_FILES.filter((f) => f.endsWith('.obj')).map(packMesh);
  fs.rmSync(OUT, { recursive: true, force: true });
  for (const p of packs) {
    const file = path.join(OUT, p.rel.replace(/\.obj$/, '.mesh'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, p.pack);
    console.log(`${p.rel}: ${fs.statSync(path.join(SOURCE, p.rel)).size} bytes, packed as ${p.kind} to ${p.pack.length}`);
  }
  fs.writeFileSync(path.join(OUT, 'index.ts'), indexText(packs));
  console.log(`${packs.length} packs, ${packs.reduce((n, p) => n + p.pack.length, 0)} bytes`);
}
