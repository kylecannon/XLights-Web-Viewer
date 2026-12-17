// Wavefront OBJ and MTL loading and the MeshObject placement xLights uses for a
// Mesh view object. parseObj is synchronous and reads geometry, texture
// coordinates and the usemtl runs; loadObjMaterials then reads the .mtl files
// and textures the OBJ names through a FileResolver, and meshBatch puts both
// into the renderer's MeshBatch.

import type { Mat4, Vec3 } from '../core/math.ts';
import { mat4Identity, mat4Rotate, mat4Scale, mat4Translate } from '../core/math.ts';
import type { MeshBatch, MeshGroup, MeshMaterial, MeshTexture } from './renderer.ts';
import type { FileResolver } from './types.ts';
import { decodeAsStored } from './picture.ts';

// A run of consecutive triangles that share one usemtl name, in file order.
export interface ObjGroup {
  first: number; // first vertex (a multiple of 3)
  count: number; // vertices
  material: string | null; // the usemtl name in force, null before any usemtl
}

export interface ParsedObj {
  positions: Float32Array; // xyz per vertex, three vertices per triangle (not indexed)
  normals: Float32Array; // xyz per vertex, parallel to positions
  // uv per vertex, parallel to positions, with V flipped (1 - v) so that a
  // texture uploaded top row first samples the way xLights samples its
  // vertically mirrored copy (xlMesh.cpp:129 image.Mirror(false)). A corner with
  // no vt gets (0, 0) before the flip, as xlMetalMesh::getOrAddIndex.
  uvs: Float32Array;
  groups: ObjGroup[]; // covers every triangle, in file order
  // xyz per end, two ends per line: every vertex the l records name, in file
  // order, taken two at a time (an odd last one is left over), as
  // xlMetalMesh::LoadBuffers flattens them and drawMeshSolids draws them.
  lines: Float32Array;
  mtllibs: string[][]; // per mtllib line, the file names it lists (tinyobj tries them in order)
  warnings: string[];
  // Bounds of every "v" record in the file, as xlMesh computes them (unused
  // vertices included). min = [9999999 x3] and max = [-9999999 x3] when there are none.
  bounds: { min: Vec3; max: Vec3 };
}

interface Corner {
  v: number; // 0-based, -1 when invalid
  vt: number; // 0-based, -1 when absent
  vn: number; // 0-based, -1 when absent
}

interface Face {
  corners: Corner[];
  material: string | null;
}

// Splits "f" tokens. v, v/vt, v//vn, v/vt/vn. Returns the raw integers (0 when absent).
function parseCornerToken(tok: string): [number, number, number] {
  const parts = tok.split('/');
  const v = parts.length > 0 && parts[0] !== '' ? parseInt(parts[0], 10) : 0;
  const vt = parts.length > 1 && parts[1] !== '' ? parseInt(parts[1], 10) : 0;
  const vn = parts.length > 2 && parts[2] !== '' ? parseInt(parts[2], 10) : 0;
  return [Number.isNaN(v) ? 0 : v, Number.isNaN(vt) ? 0 : vt, Number.isNaN(vn) ? 0 : vn];
}

// port of src-core/graphics/xlMesh.cpp:22 ObjFacesAreInRange
// xLights refuses to load a mesh whose f/l/p records name an index of 0 or past
// the end of the file's v/vt/vn lists (counted over the whole file).
function objFacesAreInRange(lines: string[]): boolean {
  const counts = [0, 0, 0];
  for (const line of lines) {
    const t = line.trimStart();
    if (/^v[ \t]/.test(t)) counts[0]++;
    else if (/^vt[ \t]/.test(t)) counts[1]++;
    else if (/^vn[ \t]/.test(t)) counts[2]++;
  }
  for (const line of lines) {
    const t = line.trimStart();
    if (!/^[flp][ \t]/.test(t)) continue;
    const toks = t.slice(1).trim().split(/[ \t\r]+/);
    for (const tok of toks) {
      if (tok === '') continue;
      const parts = tok.split('/');
      for (let k = 0; k < 3 && k < parts.length; k++) {
        if (parts[k] === '') continue;
        const v = parseInt(parts[k], 10);
        if (Number.isNaN(v)) break;
        const a = Math.abs(v);
        if (v === 0 || a > counts[k]) return false;
      }
    }
  }
  return true;
}

// tinyobj fixIndex: 1-based positive, negative relative to the count so far.
function fixIndex(idx: number, n: number): number {
  if (idx > 0) return idx - 1;
  if (idx === 0) return -1;
  return n + idx;
}

// Twice the signed area of a 2D polygon; positive when counter-clockwise.
function signedArea(xs: number[], ys: number[], order: number[]): number {
  let a = 0;
  for (let i = 0, j = order.length - 1; i < order.length; j = i++) {
    a += (xs[order[j]] - xs[order[i]]) * (ys[order[j]] + ys[order[i]]);
  }
  return a;
}

function pointInTriangle(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

// Ear clipping of a simple polygon given in 2D; returns triples of indices into
// xs/ys. xLights uses mapbox earcut here; for a planar simple polygon any valid
// triangulation covers the same surface, so the drawn result is the same.
function earClip(xs: number[], ys: number[]): number[] {
  const n = xs.length;
  const remaining: number[] = [];
  for (let i = 0; i < n; i++) remaining.push(i);
  const out: number[] = [];
  // Orientation: make the polygon counter-clockwise in the working copy.
  const ccw = signedArea(xs, ys, remaining) > 0;
  let guard = n * n + 10;
  while (remaining.length > 3 && guard-- > 0) {
    let clipped = false;
    const m = remaining.length;
    for (let i = 0; i < m; i++) {
      const ia = remaining[(i + m - 1) % m];
      const ib = remaining[i];
      const ic = remaining[(i + 1) % m];
      const cross = (xs[ib] - xs[ia]) * (ys[ic] - ys[ia]) - (ys[ib] - ys[ia]) * (xs[ic] - xs[ia]);
      const convex = ccw ? cross > 0 : cross < 0;
      if (!convex) continue;
      let inside = false;
      for (let k = 0; k < m; k++) {
        const ip = remaining[k];
        if (ip === ia || ip === ib || ip === ic) continue;
        if (pointInTriangle(xs[ip], ys[ip], xs[ia], ys[ia], xs[ib], ys[ib], xs[ic], ys[ic])) {
          inside = true;
          break;
        }
      }
      if (inside) continue;
      out.push(ia, ib, ic);
      remaining.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break; // degenerate polygon: fan what is left
  }
  for (let i = 1; i + 1 < remaining.length; i++) out.push(remaining[0], remaining[i], remaining[i + 1]);
  return out;
}

// port of src-core/graphics/tiny_obj_loader.h:1403 exportGroupsToShape (triangulate == true)
// Quads split on the shorter diagonal; other polygons are projected onto the two
// axes tinyobj picks from the first corner with a non-zero cross product, then
// triangulated (earcut in xLights, ear clipping here). Returns triples of
// positions within the face.
function triangulateFace(face: Corner[], v: number[]): number[] {
  const npolys = face.length;
  const px = (c: Corner, k: number): number => v[c.v * 3 + k];
  if (npolys === 4) {
    const [c0, c1, c2, c3] = face;
    const e02x = px(c2, 0) - px(c0, 0);
    const e02y = px(c2, 1) - px(c0, 1);
    const e02z = px(c2, 2) - px(c0, 2);
    const e13x = px(c3, 0) - px(c1, 0);
    const e13y = px(c3, 1) - px(c1, 1);
    const e13z = px(c3, 2) - px(c1, 2);
    const sqr02 = e02x * e02x + e02y * e02y + e02z * e02z;
    const sqr13 = e13x * e13x + e13y * e13y + e13z * e13z;
    if (sqr02 < sqr13) return [0, 1, 2, 0, 2, 3];
    return [0, 1, 3, 1, 2, 3];
  }
  if (npolys === 3) return [0, 1, 2];
  // find the two axes to work in
  const axes = [1, 2];
  const eps = 1.1920928955078125e-7; // std::numeric_limits<float>::epsilon()
  for (let k = 0; k < npolys; ++k) {
    const i0 = face[(k + 0) % npolys];
    const i1 = face[(k + 1) % npolys];
    const i2 = face[(k + 2) % npolys];
    const e0x = px(i1, 0) - px(i0, 0);
    const e0y = px(i1, 1) - px(i0, 1);
    const e0z = px(i1, 2) - px(i0, 2);
    const e1x = px(i2, 0) - px(i1, 0);
    const e1y = px(i2, 1) - px(i1, 1);
    const e1z = px(i2, 2) - px(i1, 2);
    const cx = Math.abs(e0y * e1z - e0z * e1y);
    const cy = Math.abs(e0z * e1x - e0x * e1z);
    const cz = Math.abs(e0x * e1y - e0y * e1x);
    if (cx > eps || cy > eps || cz > eps) {
      if (!(cx > cy && cx > cz)) {
        axes[0] = 0;
        if (cz > cx && cz > cy) axes[1] = 1;
      }
      break;
    }
  }
  const xs: number[] = [];
  const ys: number[] = [];
  for (const c of face) {
    xs.push(px(c, axes[0]));
    ys.push(px(c, axes[1]));
  }
  return earClip(xs, ys);
}

// port of src-core/graphics/tiny_obj_loader.h:1888 SplitString (mtllib file names:
// split on spaces, a backslash escapes the next character)
function splitEscaped(s: string): string[] {
  const out: string[] = [];
  let tok = '';
  let escaping = false;
  for (const ch of s) {
    if (escaping) {
      escaping = false;
    } else if (ch === '\\') {
      escaping = true;
      continue;
    } else if (ch === ' ') {
      if (tok !== '') out.push(tok);
      tok = '';
      continue;
    }
    tok += ch;
  }
  out.push(tok);
  return out;
}

// Parses an OBJ file into a flat triangle list.
// port of src-core/graphics/xlMesh.cpp:76 xlMesh::xlMesh (tinyobj with triangulate = true,
// the range check, and the v bounds) and of the vertex fetch in
// src-core/graphics/metal/xlMetalGraphicsContext.mm:1113 xlMetalMesh::getOrAddIndex.
// usemtl: tinyobj_loader.h:2701 (the name is the first word after usemtl and
// stays in force across g and o records); the runs follow
// xlMetalGraphicsContext.mm:1186 xlMetalMesh::LoadBuffers, which starts a new
// submesh whenever the material changes.
// Differences from xLights, all deliberate:
// - a face corner with no vn gets the face's flat normal. xLights passes a zero
//   normal to the shader, which normalises it to NaN;
// - polygons of five or more corners are ear clipped, where xLights runs mapbox earcut;
// - p records are ignored (xLights draws them as points);
// - a line end whose vertex is missing drops its pair, where xLights reads
//   past its vertex list;
// - usemtl names are matched to materials after the .mtl files are read
//   (loadObjMaterials), not as each line is read, so a usemtl that comes before
//   its mtllib line still finds its material.
export function parseObj(text: string): ParsedObj {
  const warnings: string[] = [];
  const lines = text.split(/\r\n|\n|\r/);
  const min: Vec3 = [9999999, 9999999, 9999999];
  const max: Vec3 = [-9999999, -9999999, -9999999];
  const mtllibs: string[][] = [];
  const empty = (): ParsedObj => ({
    positions: new Float32Array(0),
    normals: new Float32Array(0),
    uvs: new Float32Array(0),
    groups: [],
    lines: new Float32Array(0),
    mtllibs,
    warnings,
    bounds: { min, max },
  });

  if (!objFacesAreInRange(lines)) {
    warnings.push('faces reference missing vertices; xLights does not load this mesh');
    return empty();
  }

  const v: number[] = [];
  const vt: number[] = [];
  const vn: number[] = [];
  const faces: Face[] = [];
  let material: string | null = null;
  // The l records' vertices, 0-based (fixIndex), in file order.
  const lineEnds: number[] = [];
  let ignoredPoints = 0;
  let degenerate = 0;

  for (let ln = 0; ln < lines.length; ln++) {
    let line = lines[ln];
    // tinyobj joins a trailing backslash with the next line
    while (line.endsWith('\\') && ln + 1 < lines.length) {
      line = line.slice(0, -1) + lines[++ln];
    }
    const t = line.trim();
    if (t === '' || t[0] === '#') continue;
    const sp = t.search(/[ \t]/);
    const key = sp < 0 ? t : t.slice(0, sp);
    const rest = sp < 0 ? '' : t.slice(sp + 1).trim();
    if (key === 'v') {
      const p = rest.split(/[ \t]+/).map(parseFloat);
      const x = Number.isNaN(p[0]) || p[0] === undefined ? 0 : p[0];
      const y = Number.isNaN(p[1]) || p[1] === undefined ? 0 : p[1];
      const z = Number.isNaN(p[2]) || p[2] === undefined ? 0 : p[2];
      const fx = Math.fround(x);
      const fy = Math.fround(y);
      const fz = Math.fround(z);
      v.push(fx, fy, fz);
      if (fx < min[0]) min[0] = fx;
      if (fx > max[0]) max[0] = fx;
      if (fy < min[1]) min[1] = fy;
      if (fy > max[1]) max[1] = fy;
      if (fz < min[2]) min[2] = fz;
      if (fz > max[2]) max[2] = fz;
    } else if (key === 'vn') {
      const p = rest.split(/[ \t]+/).map(parseFloat);
      vn.push(Math.fround(p[0] || 0), Math.fround(p[1] || 0), Math.fround(p[2] || 0));
    } else if (key === 'vt') {
      const p = rest.split(/[ \t]+/).map(parseFloat);
      vt.push(Math.fround(p[0] || 0), Math.fround(p[1] || 0));
    } else if (key === 'f') {
      const nv = v.length / 3;
      const nt = vt.length / 2;
      const nn = vn.length / 3;
      const face: Corner[] = [];
      for (const tok of rest.split(/[ \t]+/)) {
        if (tok === '') continue;
        const [iv, ivt, ivn] = parseCornerToken(tok);
        const vi = fixIndex(iv, nv);
        const ti = ivt === 0 ? -1 : fixIndex(ivt, nt);
        const ni = ivn === 0 ? -1 : fixIndex(ivn, nn);
        face.push({ v: vi >= 0 && vi < nv ? vi : -1, vt: ti >= 0 && ti < nt ? ti : -1, vn: ni >= 0 && ni < nn ? ni : -1 });
      }
      if (face.length < 3) {
        degenerate++;
        continue;
      }
      faces.push({ corners: face, material });
    } else if (key.startsWith('usemtl')) {
      // tinyobj matches the first six characters and reads one word.
      const name = (key.length > 6 ? key.slice(6) + (rest ? ' ' + rest : '') : rest).trim().split(/[ \t\r]+/)[0] ?? '';
      material = name;
    } else if (key === 'mtllib') {
      mtllibs.push(splitEscaped(rest));
    } else if (key === 'l') {
      // port of src-core/graphics/tiny_obj_loader.h:2596 (the l record) and
      // :1844 (its indices flattened)
      const nv = v.length / 3;
      for (const tok of rest.split(/[ \t]+/)) {
        if (tok === '') continue;
        lineEnds.push(fixIndex(parseCornerToken(tok)[0], nv));
      }
    } else if (key === 'p') {
      ignoredPoints++;
    }
  }
  if (degenerate) warnings.push(`${degenerate} face(s) with fewer than 3 vertices skipped`);
  // port of src-core/graphics/metal/xlMetalGraphicsContext.mm:1250 (the
  // lines drawn as a line list, after the triangles)
  const nv = v.length / 3;
  const ends: number[] = [];
  let badLines = 0;
  for (let i = 0; i + 1 < lineEnds.length; i += 2) {
    const a = lineEnds[i];
    const b = lineEnds[i + 1];
    if (!(a >= 0 && a < nv && b >= 0 && b < nv)) {
      badLines++;
      continue;
    }
    ends.push(v[a * 3], v[a * 3 + 1], v[a * 3 + 2], v[b * 3], v[b * 3 + 1], v[b * 3 + 2]);
  }
  if (badLines) warnings.push(`${badLines} line(s) with an invalid vertex index skipped`);
  if (ignoredPoints) warnings.push(`${ignoredPoints} point (p) record(s) ignored`);

  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const groups: ObjGroup[] = [];
  let skippedInvalid = 0;
  let flatCorners = 0;
  for (const { corners: face, material: mat } of faces) {
    if (face.some((c) => c.v < 0)) {
      skippedInvalid++;
      continue;
    }
    const tri = triangulateFace(face, v);
    const before = pos.length / 3;
    for (let k = 0; k + 2 < tri.length; k += 3) {
      const cs = [face[tri[k]], face[tri[k + 1]], face[tri[k + 2]]];
      const p0: Vec3 = [v[cs[0].v * 3], v[cs[0].v * 3 + 1], v[cs[0].v * 3 + 2]];
      const p1: Vec3 = [v[cs[1].v * 3], v[cs[1].v * 3 + 1], v[cs[1].v * 3 + 2]];
      const p2: Vec3 = [v[cs[2].v * 3], v[cs[2].v * 3 + 1], v[cs[2].v * 3 + 2]];
      let flat: Vec3 | null = null;
      const ps = [p0, p1, p2];
      for (let c = 0; c < 3; c++) {
        pos.push(ps[c][0], ps[c][1], ps[c][2]);
        const ni = cs[c].vn;
        if (ni >= 0) {
          nrm.push(vn[ni * 3], vn[ni * 3 + 1], vn[ni * 3 + 2]);
        } else {
          if (!flat) flat = flatNormal(p0, p1, p2);
          nrm.push(flat[0], flat[1], flat[2]);
          flatCorners++;
        }
        const ti = cs[c].vt;
        const u = ti >= 0 ? vt[ti * 2] : 0;
        const w = ti >= 0 ? vt[ti * 2 + 1] : 0;
        uv.push(u, Math.fround(1 - w));
      }
    }
    const added = pos.length / 3 - before;
    if (added === 0) continue;
    const last = groups[groups.length - 1];
    if (last && last.material === mat) last.count += added;
    else groups.push({ first: before, count: added, material: mat });
  }
  if (skippedInvalid) warnings.push(`${skippedInvalid} face(s) with an invalid vertex index skipped`);
  if (flatCorners) warnings.push(`${flatCorners} vertex(es) had no normal; flat face normals used`);
  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(nrm),
    uvs: new Float32Array(uv),
    groups,
    lines: new Float32Array(ends),
    mtllibs,
    warnings,
    bounds: { min, max },
  };
}

// ------------------------------------------------------------------ MTL

export interface MtlMaterial {
  name: string;
  diffuse: Vec3; // Kd, as read (float)
  dissolve: number; // d, or 1 - Tr; 1 is opaque
  diffuseTexname: string; // map_Kd file name, '' when none
}

// Skips the options tinyobj understands before a map_Kd file name and returns
// the rest of the line, which tinyobj takes whole as the file name (spaces kept).
// port of src-core/graphics/tiny_obj_loader.h:1224 ParseTextureNameAndOption
function textureName(rest: string): string {
  // option -> number of value words it takes
  const opts: [string, number][] = [
    ['-blendu', 1], ['-blendv', 1], ['-clamp', 1], ['-boost', 1], ['-bm', 1], ['-o', 3], ['-s', 3], ['-t', 3],
    ['-type', 1], ['-texres', 1], ['-imfchan', 1], ['-mm', 2], ['-colorspace', 1],
  ];
  let s = rest.replace(/^[ \t]+/, '');
  for (;;) {
    const hit = opts.find(([o]) => s.startsWith(o) && (s[o.length] === ' ' || s[o.length] === '\t'));
    if (!hit) break;
    s = s.slice(hit[0].length).replace(/^[ \t]+/, '');
    // Value words: numbers (or on/off); tinyobj reads up to the count, stopping at a non-number.
    for (let k = 0; k < hit[1]; k++) {
      const m = /^(\S+)[ \t]*/.exec(s);
      if (!m) break;
      const word = m[1];
      const numeric = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(word);
      const isValue = numeric || word === 'on' || word === 'off' || hit[0] === '-type' || hit[0] === '-imfchan' || hit[0] === '-colorspace';
      if (!isValue) break;
      s = s.slice(m[0].length);
    }
  }
  return s;
}

// Parses an MTL file: newmtl, Kd, d, Tr and map_Kd. Everything else is ignored.
// port of src-core/graphics/tiny_obj_loader.h:1928 LoadMtl, including its quirks:
// - d wins over Tr whichever comes first, and Tr is read as 1 - d;
// - map_Kd with no Kd seen yet sets Kd to 0.6 grey; the "Kd seen" flag is never
//   reset by newmtl, so after the first Kd in the file it never applies again;
// - the material name is the rest of the newmtl line; a material with an empty
//   name is dropped unless it is the last;
// - lines are trimmed of trailing spaces, tabs and the line break.
export function parseMtl(text: string): { materials: MtlMaterial[]; warnings: string[] } {
  const warnings: string[] = [];
  const materials: MtlMaterial[] = [];
  const init = (): MtlMaterial => ({ name: '', diffuse: [0, 0, 0], dissolve: 1, diffuseTexname: '' });
  let m = init();
  let hasD = false;
  let hasTr = false;
  let hasKd = false;
  const real = (s: string | undefined, def = 0): number => {
    const x = parseFloat(s ?? '');
    return Number.isFinite(x) ? Math.fround(x) : def;
  };
  for (const raw of text.split(/\r\n|\n|\r/)) {
    const line = raw.replace(/[ \t]+$/, '');
    const t = line.replace(/^[ \t]+/, '');
    if (t === '' || t[0] === '#') continue;
    if (/^newmtl[ \t]/.test(t)) {
      if (m.name !== '') materials.push(m);
      m = init();
      hasD = false;
      hasTr = false;
      m.name = t.slice(7);
      continue;
    }
    if (/^Kd[ \t]/.test(t)) {
      const p = t.slice(2).trim().split(/[ \t]+/);
      m.diffuse = [real(p[0]), real(p[1]), real(p[2])];
      hasKd = true;
      continue;
    }
    if (/^d[ \t]/.test(t)) {
      m.dissolve = real(t.slice(1).trim().split(/[ \t]+/)[0]);
      if (hasTr) warnings.push(`material "${m.name}" has both d and Tr; d is used`);
      hasD = true;
      continue;
    }
    if (/^Tr[ \t]/.test(t)) {
      if (hasD) warnings.push(`material "${m.name}" has both d and Tr; d is used`);
      else m.dissolve = Math.fround(1 - real(t.slice(2).trim().split(/[ \t]+/)[0]));
      hasTr = true;
      continue;
    }
    if (/^map_Kd[ \t]/.test(t)) {
      m.diffuseTexname = textureName(t.slice(7));
      if (!hasKd) m.diffuse = [Math.fround(0.6), Math.fround(0.6), Math.fround(0.6)];
      continue;
    }
  }
  materials.push(m);
  return { materials, warnings };
}

// (uint8_t)(x * 255.0f), clamped: the byte xlMesh stores for a 0..1 float.
function toByte(x: number): number {
  const f = Math.fround(Math.fround(x) * 255);
  if (!(f > 0)) return 0;
  if (f >= 255) return 255;
  return Math.trunc(f);
}

// The colour xlMesh gives a material: Kd and d as bytes.
// port of src-core/graphics/xlMesh.cpp:105 xlMesh::xlMesh (materials loop)
export function materialColour(m: MtlMaterial): [number, number, number, number] {
  return [toByte(m.diffuse[0]), toByte(m.diffuse[1]), toByte(m.diffuse[2]), toByte(m.dissolve)];
}

function dirName(p: string): string {
  const s = p.replace(/\\/g, '/');
  const i = s.lastIndexOf('/');
  return i < 0 ? '' : s.slice(0, i);
}

function joinPath(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`;
}

// Where xLights looks for a map_Kd texture, in order: the name as written, the
// OBJ's folder joined with it, and the OBJ's folder joined with its last part.
// port of src-core/graphics/xlMesh.cpp:112 xlMesh::xlMesh (texture lookup)
export function textureCandidates(objPath: string, texname: string): string[] {
  const dir = dirName(objPath);
  const slash = texname.lastIndexOf('/');
  const base = slash < 0 ? texname : texname.slice(slash + 1);
  const out: string[] = [];
  for (const c of [texname, joinPath(dir, texname), joinPath(dir, base)]) if (c !== '' && !out.includes(c)) out.push(c);
  return out;
}

export interface ObjMaterials {
  materials: MeshMaterial[];
  groupMaterial: number[]; // per ParsedObj group: index into materials, -1 for none (drawn white)
  warnings: string[];
}

// Reads the .mtl files an OBJ names and their map_Kd textures. objPath is the
// OBJ's path as the layout names it; the .mtl files are looked up next to it
// (tinyobj's mtl_search_path is the OBJ's folder, xlMesh.cpp:89) and each
// mtllib line loads the first of its files that exists
// (tiny_obj_loader.h:2731). resolve should accept those relative paths the way
// it accepts the OBJ's own path. Textures are decoded as xlImage reads them
// (src/web/picture.ts decodeAsStored: no EXIF turn, and a WebP or other kind
// xLights cannot read does not decode). A texture that is missing or does
// not decode leaves its material on the Kd colour, as xLights does, with a
// warning.
export async function loadObjMaterials(
  obj: ParsedObj,
  objPath: string,
  resolve: FileResolver,
  decode: (blob: Blob) => Promise<MeshTexture> = decodeAsStored,
): Promise<ObjMaterials> {
  const warnings: string[] = [];
  const dir = dirName(objPath);
  const mtl: MtlMaterial[] = [];
  for (const names of obj.mtllibs) {
    let found = false;
    for (const n of names) {
      if (n === '') continue;
      const blob = await resolve(joinPath(dir, n));
      if (!blob) continue;
      const r = parseMtl(await blob.text());
      mtl.push(...r.materials);
      warnings.push(...r.warnings);
      found = true;
      break;
    }
    if (!found) warnings.push(`material file ${names.join(' ')} not found; its materials draw white`);
  }
  // tinyobj's material_map keeps the first material of a name (std::map::insert).
  const byName = new Map<string, number>();
  mtl.forEach((m, i) => {
    if (!byName.has(m.name)) byName.set(m.name, i);
  });
  const used = new Set<number>();
  const missingNames = new Set<string>();
  const groupMaterial = obj.groups.map((g) => {
    if (g.material === null) return -1;
    const i = byName.get(g.material);
    if (i === undefined) {
      missingNames.add(g.material);
      return -1;
    }
    used.add(i);
    return i;
  });
  if (missingNames.size) warnings.push(`${missingNames.size} usemtl name(s) not found in the material files; drawn white`);

  const textureCache = new Map<string, MeshTexture | null>();
  const materials: MeshMaterial[] = [];
  for (let i = 0; i < mtl.length; i++) {
    const m = mtl[i];
    let texture: MeshTexture | null = null;
    if (m.diffuseTexname !== '' && used.has(i)) {
      const key = m.diffuseTexname;
      if (textureCache.has(key)) {
        texture = textureCache.get(key) ?? null;
      } else {
        let blob: Blob | undefined;
        for (const c of textureCandidates(objPath, m.diffuseTexname)) {
          blob = await resolve(c);
          if (blob) break;
        }
        if (!blob) {
          warnings.push(`texture ${baseOf(m.diffuseTexname)} not found; material "${m.name}" uses its Kd colour`);
        } else {
          try {
            texture = await decode(blob);
          } catch (err) {
            warnings.push(`texture ${baseOf(m.diffuseTexname)} could not be decoded (${err instanceof Error ? err.message : String(err)}); material "${m.name}" uses its Kd colour`);
          }
        }
        textureCache.set(key, texture);
      }
    }
    materials.push({ name: m.name, color: materialColour(m), texture });
  }
  return { materials, groupMaterial, warnings };
}

function baseOf(p: string): string {
  const s = p.replace(/\\/g, '/');
  return s.slice(s.lastIndexOf('/') + 1);
}

function flatNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (len === 0) return [0, 0, 1];
  return [nx / len, ny / len, nz / len];
}

// port of src-core/models/MeshObject.cpp:194 MeshObject::loadObject (render size)
// The boxed screen location of a Mesh is sized from the OBJ bounds, symmetric
// about the origin: width = max(|xMax|, |xMin|) * 2, and so on.
export function meshRenderSize(bounds: { min: Vec3; max: Vec3 }): { width: number; height: number; depth: number } {
  const f = Math.fround;
  return {
    width: f(Math.max(Math.abs(bounds.max[0]), Math.abs(bounds.min[0])) * 2),
    height: f(Math.max(Math.abs(bounds.max[1]), Math.abs(bounds.min[1])) * 2),
    depth: f(Math.max(Math.abs(bounds.max[2]), Math.abs(bounds.min[2])) * 2),
  };
}

// The degree-to-radian factor xlMetalGraphicsContext::Rotate uses (3.14159f / 180).
const METAL_DEG = Math.fround(3.14159) / 180;

// port of src-core/models/MeshObject.cpp:226 MeshObject::Draw (the matrix pushed before drawMeshSolids)
// Translate(center) * Rotate(rz, Z) * Rotate(ry, Y) * Rotate(rx, X) * Scale(scale),
// where center is the boxed location's H/V/D centre, rotationDeg its RotateX/Y/Z
// and scale its ScaleX/Y/Z (BoxedScreenLocation::GetScaleMatrix). The rotation
// uses xlMetalGraphicsContext::Rotate's 3.14159f approximation of pi
// (src-core/graphics/metal/xlMetalGraphicsContext.mm:1900).
// Use this to cross-check boxedWorldMatrix(); the boxed location is the
// authority for where the mesh sits.
export function meshModelMatrix(center: Vec3, rotationDeg: Vec3, scale: Vec3): Mat4 {
  let m = mat4Translate(mat4Identity(), center);
  m = mat4Rotate(m, rotationDeg[2] * METAL_DEG, [0, 0, 1]);
  m = mat4Rotate(m, rotationDeg[1] * METAL_DEG, [0, 1, 0]);
  m = mat4Rotate(m, rotationDeg[0] * METAL_DEG, [1, 0, 0]);
  return mat4Scale(m, scale);
}

// port of src-core/models/MeshObject.cpp:43 MeshObject::InitModel (brightness clamp)
export function clampBrightness(b: number): number {
  if (b > 100) return 100;
  if (b < 0) return 0;
  return b;
}

// Builds the renderer's batch for one Mesh view object. meshOnly is the
// MeshOnly attribute: xLights then draws the triangle edges as a green
// wireframe (xlMetalGraphicsContext::drawMeshWireframe) instead of lit solids.
// Without materials (loadObjMaterials) every triangle draws as a face with no
// material: white and lit.
export function meshBatch(obj: ParsedObj, model: Mat4, brightness: number, meshOnly = false, materials?: ObjMaterials): MeshBatch {
  const b: MeshBatch = { positions: obj.positions, normals: obj.normals, model, brightness: clampBrightness(brightness), meshOnly };
  if (obj.uvs && obj.uvs.length * 3 === obj.positions.length * 2) b.uvs = obj.uvs;
  if (obj.lines && obj.lines.length >= 6) b.lines = obj.lines;
  if (materials && obj.groups) {
    const groups: MeshGroup[] = obj.groups.map((g, i) => ({ first: g.first, count: g.count, material: materials.groupMaterial[i] ?? -1 }));
    b.groups = groups;
    b.materials = materials.materials;
  }
  return b;
}
