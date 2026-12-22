import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseObj,
  parseMtl,
  materialColour,
  textureCandidates,
  loadObjMaterials,
  meshRenderSize,
  meshModelMatrix,
  meshBatch,
  clampBrightness,
} from '../src/web/mesh.ts';
import { BULB, MAX_CLUSTERS, bulbRadii, buildClusters, pixelSizeFactor } from '../src/web/render/bulbs.ts';
import { child, children, parseXml } from '../src/core/xml.ts';

type V3 = [number, number, number];

function tri(pos: Float32Array, t: number): V3[] {
  const out: V3[] = [];
  for (let c = 0; c < 3; c++) {
    const o = (t * 3 + c) * 3;
    out.push([pos[o], pos[o + 1], pos[o + 2]]);
  }
  return out;
}

function area(t: V3[]): number {
  const u = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]];
  const v = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]];
  const c = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  return Math.hypot(c[0], c[1], c[2]) / 2;
}

function apply(m: Float64Array, p: V3): V3 {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

function nearVec(a: ArrayLike<number>, e: number[], tol: number, what: string): void {
  for (let i = 0; i < e.length; i++) assert.ok(Math.abs(a[i] - e[i]) <= tol, `${what}[${i}]: got ${a[i]}, expected ${e[i]}`);
}

test('triangle with v//vn keeps the file normals', () => {
  const r = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 0 0 1\nf 1//1 2//1 3//1\n');
  assert.equal(r.positions.length, 9);
  assert.deepEqual(Array.from(r.positions), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual(Array.from(r.normals), [0, 0, 1, 0, 0, 1, 0, 0, 1]);
  assert.deepEqual(r.warnings, []);
});

test('v, v/vt and v/vt/vn corner forms; negative indices', () => {
  const src = [
    'v 0 0 0',
    'v 2 0 0',
    'v 0 2 0',
    'vt 0 0',
    'vt 1 0',
    'vt 0 1',
    'vn 0 0 -1',
    'f 1/1 2/2 3/3',
    'f 1/1/1 2/2/1 3/3/1',
    'f -3 -2 -1',
  ].join('\n');
  const r = parseObj(src);
  assert.equal(r.positions.length, 27);
  for (let t = 0; t < 3; t++) assert.deepEqual(tri(r.positions, t), [[0, 0, 0], [2, 0, 0], [0, 2, 0]]);
  // faces 1 and 3 have no vn: flat normal (0, 0, 1) from (p1 - p0) x (p2 - p0)
  nearVec(r.normals.subarray(0, 9), [0, 0, 1, 0, 0, 1, 0, 0, 1], 1e-7, 'flat');
  nearVec(r.normals.subarray(9, 18), [0, 0, -1, 0, 0, -1, 0, 0, -1], 0, 'file');
  assert.ok(r.warnings.some((w) => w.includes('no normal')));
});

test('quads split on the shorter diagonal, as tinyobj', () => {
  // e02 = (5,3) -> 34, e13 = (0,1)-(4,0) = (-4,1) -> 17; 34 >= 17 -> [0,1,3], [1,2,3]
  const a = parseObj('v 0 0 0\nv 4 0 0\nv 5 3 0\nv 0 1 0\nf 1 2 3 4\n');
  assert.deepEqual(tri(a.positions, 0), [[0, 0, 0], [4, 0, 0], [0, 1, 0]]);
  assert.deepEqual(tri(a.positions, 1), [[4, 0, 0], [5, 3, 0], [0, 1, 0]]);
  // e02 = (1,1) -> 2, e13 = (0,4)-(4,0) -> 32; 2 < 32 -> [0,1,2], [0,2,3]
  const b = parseObj('v 0 0 0\nv 4 0 0\nv 1 1 0\nv 0 4 0\nf 1 2 3 4\n');
  assert.deepEqual(tri(b.positions, 0), [[0, 0, 0], [4, 0, 0], [1, 1, 0]]);
  assert.deepEqual(tri(b.positions, 1), [[0, 0, 0], [1, 1, 0], [0, 4, 0]]);
});

test('concave polygons triangulate without spilling outside', () => {
  // An L-shaped hexagon in the y = 5 plane (area 3: a 2x2 square minus a 1x1 corner).
  // A fan from vertex 0 would cover area outside the L.
  const src = ['v 0 5 0', 'v 2 5 0', 'v 2 5 1', 'v 1 5 1', 'v 1 5 2', 'v 0 5 2', 'f 4 5 6 1 2 3'].join('\n');
  const r = parseObj(src);
  const n = r.positions.length / 9;
  assert.equal(n, 4);
  let sum = 0;
  for (let t = 0; t < n; t++) sum += area(tri(r.positions, t));
  assert.ok(Math.abs(sum - 3) < 1e-9, `area ${sum}`);
  for (let i = 0; i < r.normals.length; i += 3) assert.equal(Math.abs(r.normals[i + 1]), 1);
});

test('out-of-range face indices reject the whole mesh, as xLights', () => {
  const r = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 4\n');
  assert.equal(r.positions.length, 0);
  assert.ok(r.warnings[0].includes('missing vertices'));
  assert.equal(parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 0 1 2\n').positions.length, 0);
});

test('points and degenerate faces are reported; lines are kept', () => {
  const r = parseObj('mtllib a.mtl\nusemtl red\nv 0 0 0\nv 1 0 0\nv 0 1 0\nl 1 2\np 3\nf 1 2\nf 1 2 3\n');
  assert.equal(r.positions.length, 9);
  assert.deepEqual([...r.lines], [0, 0, 0, 1, 0, 0]);
  assert.ok(!r.warnings.some((w) => w.includes('line')));
  assert.ok(r.warnings.some((w) => w.includes('point')));
  assert.ok(r.warnings.some((w) => w.includes('fewer than 3')));
  assert.deepEqual(r.groups, [{ first: 0, count: 3, material: 'red' }]);
  assert.deepEqual(r.mtllibs, [['a.mtl']]);
});

test('vt: uvs per corner with V flipped; no vt reads as (0, 0) before the flip', () => {
  const r = parseObj(['v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'vt 0.25 0.75', 'vt 1 0', 'vt 0 1', 'f 1/1 2/2 3/3', 'f 1 2 3'].join('\n'));
  assert.equal(r.uvs.length, 12);
  nearVec(r.uvs, [0.25, 0.25, 1, 1, 0, 0, 0, 1, 0, 1, 0, 1], 1e-6, 'uv');
  // Quads keep the right uv per corner after the split.
  const q = parseObj(['v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0', 'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1', 'f 1/1 2/2 3/3 4/4'].join('\n'));
  for (let i = 0; i < 6; i++) {
    const x = q.positions[i * 3];
    const y = q.positions[i * 3 + 1];
    assert.equal(q.uvs[i * 2], x, 'u follows x');
    assert.equal(q.uvs[i * 2 + 1], 1 - y, 'v is flipped');
  }
});

test('usemtl runs: consecutive faces of one material merge, in file order; g does not reset the material', () => {
  const src = [
    'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'v 1 1 0',
    'f 1 2 3', // before any usemtl
    'usemtl a', 'f 1 2 3', 'g other', 'f 2 4 3', // same material across a group change
    'usemtl b', 'f 1 2 4 3', // a quad: two triangles
    'usemtl a', 'f 1 2 3',
    'usemtl   c  extra words', 'f 1 2 3', // the first word only
  ].join('\n');
  const r = parseObj(src);
  assert.deepEqual(r.groups, [
    { first: 0, count: 3, material: null },
    { first: 3, count: 6, material: 'a' },
    { first: 9, count: 6, material: 'b' },
    { first: 15, count: 3, material: 'a' },
    { first: 18, count: 3, material: 'c' },
  ]);
  const total = r.groups.reduce((s, g) => s + g.count, 0);
  assert.equal(total * 3, r.positions.length);
});

test('mtllib lists several names; a backslash escapes a space', () => {
  const r = parseObj('mtllib one.mtl two\\ words.mtl\nmtllib three.mtl\n');
  assert.deepEqual(r.mtllibs, [['one.mtl', 'two words.mtl'], ['three.mtl']]);
});

test('parseMtl: Kd, d, Tr, map_Kd as tinyobj reads them', () => {
  const src = [
    '# comment',
    'newmtl first',
    'Ka 0 0 0',
    'Kd 0.529412 0.545098 0.552941',
    'Ks 0.33 0.33 0.33',
    'map_Kd sub/dir/tex one.jpg   ',
    '',
    'newmtl glass',
    'Kd 0.5 0.5 0.5',
    'd 0.961988',
    'Tr 0.2', // d wins
    '',
    'newmtl tr only',
    'Tr 0.25',
    '',
    'newmtl optioned',
    'map_Kd -s 1 1 1 -clamp on plain.png',
    '',
    'newmtl nothing',
  ].join('\r\n');
  const { materials, warnings } = parseMtl(src);
  assert.deepEqual(
    materials.map((m) => m.name),
    ['first', 'glass', 'tr only', 'optioned', 'nothing'],
  );
  assert.equal(materials[0].diffuseTexname, 'sub/dir/tex one.jpg');
  assert.equal(materials[1].dissolve, Math.fround(0.961988));
  assert.ok(warnings.some((w) => w.includes('both d and Tr')));
  assert.equal(materials[2].dissolve, Math.fround(0.75));
  assert.equal(materials[3].diffuseTexname, 'plain.png');
  // A Kd was seen earlier in the file, so map_Kd without Kd keeps the default 0 (tinyobj's has_kd is never reset).
  assert.deepEqual(materials[3].diffuse, [0, 0, 0]);
  assert.deepEqual(materials[4].diffuse, [0, 0, 0]);
  // xlMesh's bytes: (uint8_t)(x * 255.0f), truncated in float: 0.545098f * 255 = 138.99998.
  assert.deepEqual(materialColour(materials[0]), [135, 138, 140, 255]);
  assert.deepEqual(materialColour(materials[1]), [127, 127, 127, 245]);
  // map_Kd before any Kd in the file: 0.6 grey.
  const grey = parseMtl('newmtl t\nmap_Kd a.png\n').materials[0];
  assert.deepEqual(grey.diffuse, [Math.fround(0.6), Math.fround(0.6), Math.fround(0.6)]);
  assert.deepEqual(materialColour(grey), [153, 153, 153, 255]);
});

test('texture lookup order follows xlMesh: as written, next to the OBJ, then the bare name next to the OBJ', () => {
  assert.deepEqual(textureCandidates('meshes/house.obj', 'tex/a.png'), ['tex/a.png', 'meshes/tex/a.png', 'meshes/a.png']);
  assert.deepEqual(textureCandidates('house.obj', 'a.png'), ['a.png']);
});

function blobOf(text: string): Blob {
  return new Blob([text]);
}

test('loadObjMaterials: resolves .mtl next to the OBJ, decodes textures once, falls back to Kd with a warning', async () => {
  const obj = parseObj(
    [
      'mtllib missing.mtl found.mtl',
      'v 0 0 0', 'v 1 0 0', 'v 0 1 0',
      'usemtl brick', 'f 1 2 3',
      'usemtl brick2', 'f 1 2 3',
      'usemtl lost', 'f 1 2 3',
      'usemtl plain', 'f 1 2 3',
      'usemtl nosuch', 'f 1 2 3',
    ].join('\n'),
  );
  const files: Record<string, Blob> = {
    'meshes/found.mtl': blobOf(
      ['newmtl brick', 'Kd 1 0 0', 'map_Kd tex/brick.png', 'newmtl brick2', 'Kd 0 1 0', 'map_Kd other/brick.png', 'newmtl lost', 'Kd 0 0 1', 'map_Kd gone.png', 'newmtl plain', 'Kd 0.2 0.4 0.6', 'newmtl unused', 'map_Kd never.png'].join('\n'),
    ),
    'meshes/tex/brick.png': blobOf('png bytes'),
    'meshes/brick.png': blobOf('png bytes 2'),
  };
  const asked: string[] = [];
  const resolve = async (p: string): Promise<Blob | undefined> => {
    asked.push(p);
    return files[p];
  };
  let decoded = 0;
  const decode = async (b: Blob): Promise<{ width: number; height: number; tag: string }> => {
    decoded++;
    return { width: 4, height: 4, tag: await b.text() };
  };
  // @ts-expect-error the fake decoder stands in for createImageBitmap
  const r = await loadObjMaterials(obj, 'meshes/house.obj', resolve, decode);
  assert.deepEqual(r.materials.map((m) => m.name), ['brick', 'brick2', 'lost', 'plain', 'unused']);
  assert.deepEqual(r.groupMaterial, [0, 1, 2, 3, -1]);
  assert.equal((r.materials[0].texture as unknown as { tag: string }).tag, 'png bytes');
  // brick2's other/brick.png is not there; the bare name next to the OBJ is.
  assert.equal((r.materials[1].texture as unknown as { tag: string }).tag, 'png bytes 2');
  assert.equal(r.materials[2].texture, null);
  assert.deepEqual(r.materials[2].color, [0, 0, 255, 255]);
  assert.equal(r.materials[3].texture, null);
  assert.equal(r.materials[4].texture, null, 'unused materials load no texture');
  assert.equal(decoded, 2);
  assert.ok(!asked.includes('never.png') && !asked.some((p) => p.endsWith('never.png')));
  assert.ok(asked.indexOf('meshes/missing.mtl') < asked.indexOf('meshes/found.mtl'));
  assert.ok(r.warnings.some((w) => w.includes('gone.png') && w.includes('Kd')));
  assert.ok(r.warnings.some((w) => w.includes('usemtl')));

  // A texture that is there and cannot be opened is a missing one, not a failed load.
  const shut = async (p: string): Promise<Blob | undefined> => (p.endsWith('.png') ? Promise.reject(new Error('gone')) : files[p]);
  // @ts-expect-error the fake decoder stands in for createImageBitmap
  const s = await loadObjMaterials(obj, 'meshes/house.obj', shut, decode);
  assert.deepEqual(s.materials.map((m) => m.texture), [null, null, null, null, null]);
  assert.ok(s.warnings.includes('texture brick.png could not be read (gone); material "brick" uses its Kd colour'), s.warnings.join('\n'));

  const batch = meshBatch(obj, meshModelMatrix([0, 0, 0], [0, 0, 0], [1, 1, 1]), 100, false, r);
  assert.equal(batch.groups?.length, 5);
  assert.deepEqual(batch.groups?.map((g) => g.material), [0, 1, 2, 3, -1]);
  assert.equal(batch.uvs?.length, (batch.positions.length / 3) * 2);
  assert.equal(batch.materials, r.materials);
});

test('loadObjMaterials: no material file at all draws white, with a warning', async () => {
  const obj = parseObj('mtllib none.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl x\nf 1 2 3\n');
  const r = await loadObjMaterials(obj, 'a.obj', async () => undefined);
  assert.deepEqual(r.groupMaterial, [-1]);
  assert.ok(r.warnings.some((w) => w.includes('none.mtl')));
});

test('a texture that fails to decode keeps the Kd colour', async () => {
  const obj = parseObj('mtllib m.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl t\nf 1 2 3\n');
  const files: Record<string, Blob> = { 'm.mtl': blobOf('newmtl t\nKd 1 1 0\nmap_Kd t.png\n'), 't.png': blobOf('not an image') };
  const r = await loadObjMaterials(obj, 'x.obj', async (p) => files[p], async () => {
    throw new Error('bad image');
  });
  assert.equal(r.materials[0].texture, null);
  assert.deepEqual(r.materials[0].color, [255, 255, 0, 255]);
  assert.ok(r.warnings.some((w) => w.includes('bad image')));
});

test('cinematic bulb sizes follow the model spacing and PixelSize', () => {
  // Model 0: 10 lights 3 units apart, PixelSize 10. Model 1: 5 lights 30 apart, PixelSize 40.
  // Model 2: one light (no spacing of its own), PixelSize 10.
  const pos: number[] = [];
  const size: number[] = [];
  for (let i = 0; i < 10; i++) {
    pos.push(i * 3, 0, 0);
    size.push(10);
  }
  for (let i = 0; i < 5; i++) {
    pos.push(i * 30, 100, 0);
    size.push(40);
  }
  pos.push(0, 200, 0);
  size.push(10);
  const n = size.length;
  const { radii, spacing } = bulbRadii({
    positions: new Float32Array(pos),
    sizePx: new Float32Array(size),
    nodeIndex: Uint32Array.from({ length: n }, (_, i) => i),
    modelStart: new Uint32Array([0, 10, 15]),
  });
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-4;
  assert.ok(near(radii[0], 3 * BULB.coreOfSpacing), `model 0: ${radii[0]}`);
  assert.ok(near(radii[10], 30 * BULB.coreOfSpacing * pixelSizeFactor(40)), `model 1: ${radii[10]}`);
  assert.ok(near(pixelSizeFactor(40), 2));
  assert.ok(near(pixelSizeFactor(2), BULB.minFactor));
  // The single light takes the median of the models' spacings (3 and 30 -> 16.5).
  assert.ok(near(spacing, 16.5));
  assert.ok(near(radii[15], 16.5 * BULB.coreOfSpacing), `single: ${radii[15]}`);
  const cl = buildClusters(new Float32Array(pos), n, new Uint32Array([0, 10, 15]), spacing);
  assert.ok(cl.count >= 3 && cl.count <= MAX_CLUSTERS);
  const covered = cl.ranges.reduce((s, [a, b]) => s + (b - a), 0);
  assert.equal(covered, n);
});

test('a model whose lights are all skipped (a DMX shape) leaves the bulb spacing to the others', () => {
  // Model 0: 4 lights 3 apart. Model 1: a DMX model's two nodes 500 apart.
  const pos = [0, 0, 0, 3, 0, 0, 6, 0, 0, 9, 0, 0, -250, -250, 0, 250, 250, 0];
  const b = {
    positions: new Float32Array(pos),
    sizePx: new Float32Array(6).fill(10),
    nodeIndex: Uint32Array.from({ length: 6 }, (_, i) => i),
    modelStart: new Uint32Array([0, 4]),
  };
  assert.ok(bulbRadii(b).spacing > 3, 'without skip the DMX model counts');
  const skip = Uint8Array.of(0, 0, 0, 0, 1, 1);
  assert.equal(bulbRadii(b, skip).spacing, 3);
});

test('bounds include every v and size the box as MeshObject::loadObject', () => {
  const r = parseObj('v -3 1 2\nv 1 -7 0.5\nv 0 0 -1\nv 9 9 9\nf 1 2 3\n');
  assert.deepEqual(r.bounds, { min: [-3, -7, -1], max: [9, 9, 9] });
  // width = max(|9|, |-3|) * 2 = 18, height = max(9, 7) * 2 = 18, depth = max(9, 1) * 2 = 18
  assert.deepEqual(meshRenderSize(r.bounds), { width: 18, height: 18, depth: 18 });
  const s = meshRenderSize({ min: [-3, -7, -1], max: [2, 4, 0.5] });
  assert.deepEqual(s, { width: 6, height: 14, depth: 2 });
});

test('meshModelMatrix is T * Rz * Ry * Rx * S', () => {
  // Scale (2,3,4): (1,0,0) -> (2,0,0); Ry(-90): x' = x cos + z sin = 0, z' = -x sin + z cos = 2
  // -> (0,0,2); + centre (10,20,30) -> (10,20,32)
  const m = meshModelMatrix([10, 20, 30], [0, -90, 0], [2, 3, 4]);
  nearVec(apply(m, [1, 0, 0]), [10, 20, 32], 1e-4, 'p');
  // Order: Rx first, then Ry. (0,1,0) -Rx(90)-> (0,0,1) -Ry(90)-> (1,0,0).
  // The reverse order would give (0,0,1).
  const r = meshModelMatrix([0, 0, 0], [90, 90, 0], [1, 1, 1]);
  nearVec(apply(r, [0, 1, 0]), [1, 0, 0], 1e-4, 'order');
});

test('l records: every vertex in file order, taken two at a time as xLights draws them', () => {
  const v = 'v 0 0 0\nv 1 0 0\nv 0 1 0\n';
  // "l 1 2 3" is not a strip: its 3 pairs with the next record's first.
  const r = parseObj(`${v}l 1 2 3\nl 3 1\n`);
  assert.deepEqual([...r.lines], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0]);
  assert.deepEqual(r.warnings, []);
  // Negative indices count back from the vertices read so far; v/vt/vn forms read the v.
  assert.deepEqual([...parseObj(`${v}l -1 -3\nl 2/1 3//1\nvt 0 0\nvn 0 0 1\n`).lines], [0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0]);
  // A lone end is left over; one with no vertex drops its pair, with a warning.
  assert.equal(parseObj(`${v}l 1\n`).lines.length, 0);
  const bad = parseObj('v 0 0 0\nl -3 1\nv 1 0 0\nv 0 1 0\nl 1 abc\nl 1 2\n');
  assert.deepEqual([...bad.lines], [0, 0, 0, 1, 0, 0]);
  assert.deepEqual(bad.warnings, ['2 line(s) with an invalid vertex index skipped']);
  // An index past the file's vertices rejects the mesh, as xLights; 0 too.
  assert.equal(parseObj(`${v}f 1 2 3\nl 1 99999999999\n`).lines.length, 0);
  assert.equal(parseObj(`${v}f 1 2 3\nl 1 99999999999\n`).positions.length, 0);
  assert.equal(parseObj(`${v}f 1 2 3\nl 0 1\n`).positions.length, 0);
  // A huge record is read in time proportional to the file.
  const started = Date.now();
  assert.equal(parseObj(`${v}l${' 1 2'.repeat(200000)}\n`).lines.length, 200000 * 6);
  assert.ok(Date.now() - started < 2000);
  // meshBatch hands them on; a file with none has none.
  const m = meshModelMatrix([0, 0, 0], [0, 0, 0], [1, 1, 1]);
  assert.equal(meshBatch(r, m, 100).lines, r.lines);
  assert.equal(meshBatch(parseObj(`${v}f 1 2 3\n`), m, 100).lines, undefined);
});

test('meshBatch clamps brightness like MeshObject::InitModel', () => {
  const obj = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
  const m = meshModelMatrix([0, 0, 0], [0, 0, 0], [1, 1, 1]);
  assert.equal(meshBatch(obj, m, 140).brightness, 100);
  assert.equal(meshBatch(obj, m, -5).brightness, 0);
  assert.equal(clampBrightness(55), 55);
  assert.equal(meshBatch(obj, m, 50, true).meshOnly, true);
});

test("the show's Mesh view object .obj (XLWV_SHOW)", (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  // The file the layout's Mesh view object names, relative to the show folder
  // unless the layout holds an absolute path.
  const root = parseXml(fs.readFileSync(path.join(show, 'xlights_rgbeffects.xml'), 'utf8'));
  const vo = child(root, 'view_objects');
  assert.ok(vo, 'the layout has view objects');
  const mesh = children(vo, 'view_object').find((e) => e.attrs.DisplayAs === 'Mesh' && e.attrs.ObjFile);
  assert.ok(mesh, 'the layout has a Mesh view object with an ObjFile');
  const objFile = mesh.attrs.ObjFile.replace(/\\/g, '/');
  const file = path.isAbsolute(objFile) && fs.existsSync(objFile) ? objFile : path.join(show, objFile);
  const text = fs.readFileSync(file, 'utf8');
  const r = parseObj(text);
  const triangles = r.positions.length / 9;
  const size = meshRenderSize(r.bounds);
  t.diagnostic(`triangles=${triangles}`);
  t.diagnostic(`bounds min=${r.bounds.min.map((v) => v.toFixed(3)).join(',')} max=${r.bounds.max.map((v) => v.toFixed(3)).join(',')}`);
  t.diagnostic(`render size w=${size.width.toFixed(3)} h=${size.height.toFixed(3)} d=${size.depth.toFixed(3)}`);
  t.diagnostic(`warnings=${JSON.stringify(r.warnings)}`);
  assert.ok(triangles > 0);
  assert.equal(r.normals.length, r.positions.length);
  for (let i = 0; i < r.positions.length; i++) assert.ok(Number.isFinite(r.positions[i]));
  for (let i = 0; i < r.normals.length; i++) assert.ok(Number.isFinite(r.normals[i]));
  assert.equal(r.uvs.length, (r.positions.length / 3) * 2);
  assert.equal(r.groups.reduce((s, g) => s + g.count, 0) * 3, r.positions.length);
});

test("the show's mesh materials and textures resolve (XLWV_SHOW)", async (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  const root = parseXml(fs.readFileSync(path.join(show, 'xlights_rgbeffects.xml'), 'utf8'));
  const vo = child(root, 'view_objects');
  assert.ok(vo);
  const mesh = children(vo, 'view_object').find((e) => e.attrs.DisplayAs === 'Mesh' && e.attrs.ObjFile);
  assert.ok(mesh);
  const objFile = mesh.attrs.ObjFile.replace(/\\/g, '/');
  const rel = path.isAbsolute(objFile) ? path.relative(show, objFile) : objFile;
  const r = parseObj(fs.readFileSync(path.join(show, rel), 'utf8'));
  // Paths relative to the show folder, as the page's resolver takes them.
  const resolve = async (p: string): Promise<Blob | undefined> => {
    const abs = path.join(show, p);
    return fs.existsSync(abs) && fs.statSync(abs).isFile() ? new Blob([fs.readFileSync(abs)]) : undefined;
  };
  let decoded = 0;
  const decode = async (b: Blob): Promise<{ width: number; height: number }> => {
    decoded++;
    assert.ok(b.size > 0);
    return { width: 1, height: 1 };
  };
  // @ts-expect-error the fake decoder stands in for createImageBitmap
  const m = await loadObjMaterials(r, rel, resolve, decode);
  const textured = m.materials.filter((x) => x.texture).length;
  const translucent = m.materials.filter((x) => x.color[3] !== 255).length;
  t.diagnostic(`materials=${m.materials.length} textured=${textured} translucent=${translucent} groups=${r.groups.length} decoded=${decoded}`);
  t.diagnostic(`warnings=${m.warnings.length}`);
  assert.ok(m.materials.length > 0, 'the mesh has materials');
  assert.ok(!m.warnings.some((w) => w.includes('not found')), m.warnings.join('; '));
  assert.ok(m.groupMaterial.every((i) => i >= 0), 'every run names a known material');
});
