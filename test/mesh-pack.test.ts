// The packed copies of xLights' meshes the page fetches (src/web/meshpacks,
// made by tools/mesh-packs.ts): each gives back exactly what parseObj makes of
// the .obj it was packed from, index.ts says the truth about each, and a pack
// that is damaged is refused rather than drawn. Packs are compared by what
// they unpack to, never by their bytes, which Node's zlib may choose
// differently on another processor. test/xlights-oracle.test.ts checks the
// .obj files themselves against xLights'.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { BUILTIN_MESH_FILES } from '../src/core/dmx/mesh-files.ts';
import { parseObj } from '../src/web/mesh.ts';
import type { ParsedObj } from '../src/web/mesh.ts';
import { decimalsOf, decodeFaces } from '../src/web/mesh-pack-faces.ts';
import { unpackMesh } from '../src/web/mesh-unpack.ts';
import { MESH_MTLS, MESH_PACKS, MESH_TEXTURES } from '../src/web/meshpacks/index.ts';
import { meshDifference, packMesh } from '../tools/mesh-packs.ts';

const SOURCE = path.join(import.meta.dirname, '..', 'src', 'web', 'meshobjects');
const PACKS = path.join(import.meta.dirname, '..', 'src', 'web', 'meshpacks');
const source = (rel: string): Buffer => fs.readFileSync(path.join(SOURCE, rel));
const pack = (rel: string): Uint8Array => new Uint8Array(fs.readFileSync(MESH_PACKS[rel].url));

const parsed = new Map<string, ParsedObj>();
function parse(rel: string): ParsedObj {
  let obj = parsed.get(rel);
  if (obj === undefined) parsed.set(rel, (obj = parseObj(source(rel).toString('utf8'))));
  return obj;
}

test('the index has every mesh, texture and material file the core names, and every pack in the folder', () => {
  const by = (re: RegExp): string[] => BUILTIN_MESH_FILES.filter((f) => re.test(f)).sort();
  assert.deepEqual(Object.keys(MESH_PACKS).sort(), by(/\.obj$/));
  assert.deepEqual(Object.keys(MESH_MTLS).sort(), by(/\.mtl$/));
  assert.deepEqual(Object.keys(MESH_TEXTURES).sort(), by(/\.jpg$/));
  const files = (fs.readdirSync(PACKS, { recursive: true }) as string[]).map((f) => f.split(path.sep).join('/')).filter((f) => f.endsWith('.mesh'));
  assert.deepEqual(files.sort(), Object.values(MESH_PACKS).map((p) => path.relative(PACKS, fileURLToPath(p.url)).split(path.sep).join('/')).sort());
  for (const [rel, lines] of Object.entries(MESH_MTLS)) assert.equal(lines.join('\n'), source(rel).toString('utf8'), rel);
  for (const [rel, t] of Object.entries(MESH_TEXTURES)) {
    assert.equal(fs.statSync(t.url).size, t.bytes, rel);
    assert.ok(fs.readFileSync(t.url).equals(source(rel)), rel);
  }
});

for (const [rel, p] of Object.entries(MESH_PACKS)) {
  test(`${rel}: its pack gives back the mesh, bit for bit, and the index its size, bounds and textures`, async () => {
    const bytes = pack(rel);
    assert.equal(bytes.length, p.bytes);
    const got = await unpackMesh(bytes, p.kind);
    assert.equal(meshDifference(got, parse(rel)), '');
    assert.deepEqual(p.bounds, parse(rel).bounds);
    // A 'text' pack is the .obj itself.
    if (p.kind === 'text') assert.equal(createHash('sha256').update(inflateSync(bytes)).digest('hex'), createHash('sha256').update(source(rel)).digest('hex'));
    for (const t of p.textures) assert.ok(MESH_TEXTURES[t], t);
    assert.equal(p.textures.length, rel.startsWith('Skull/Skull') ? 1 : 0);
  });
}

test('the packs are what tools/mesh-packs.ts makes now', () => {
  for (const rel of ['Skull/SkullJaw.obj', 'controller/controller.obj']) {
    const made = packMesh(rel);
    assert.equal(made.kind, MESH_PACKS[rel].kind);
    // The same content, whatever matches zlib chose.
    assert.ok(Buffer.from(inflateSync(made.pack)).equals(inflateSync(pack(rel))), rel);
  }
});

test('the Skull\'s two large meshes are under 502,000 bytes packed, and under 5% of their text', () => {
  const large = Object.entries(MESH_PACKS).filter(([, p]) => p.kind === 'faces');
  assert.deepEqual(large.map(([rel]) => rel), ['Skull/SkullHead.obj', 'Skull/SkullJaw.obj']);
  const packed = large.reduce((n, [, p]) => n + p.bytes, 0);
  const text = large.reduce((n, [rel]) => n + source(rel).length, 0);
  assert.equal(text, 11_455_061);
  assert.ok(packed < 502_000 && packed < text * 0.05, `${packed} bytes`);
});

test('a damaged pack is refused, never a wrong mesh', async () => {
  const rel = 'Skull/SkullJaw.obj';
  const good = pack(rel);
  await assert.rejects(unpackMesh(good.slice(0, good.length - 1000), 'faces'), 'cut short');
  await assert.rejects(unpackMesh(new Uint8Array(0), 'faces'), 'empty');
  const flipped = good.slice();
  flipped[good.length >> 1] ^= 0x10;
  await assert.rejects(unpackMesh(flipped, 'faces'), 'a byte changed');

  // Past zlib's own checks: the numbers inside changed, or missing.
  const raw = new Uint8Array(inflateSync(good));
  assert.equal(meshDifference(decodeFaces(raw), parse(rel)), '');
  const header = 4 + new DataView(raw.buffer, raw.byteOffset).getUint32(0, true);
  for (const at of [header + 5993, raw.length >> 1, raw.length - 1]) {
    const bad = raw.slice();
    bad[at] ^= 1;
    assert.throws(() => decodeFaces(bad), /the mesh pack is damaged/, `byte ${at}`);
  }
  assert.throws(() => decodeFaces(raw.slice(0, raw.length - 1)), /the mesh pack is damaged/);
  assert.throws(() => decodeFaces(raw.slice(0, 3)), /the mesh pack is damaged \(no header\)/);
  assert.throws(() => decodeFaces(raw.slice(0, header - 1)), /its header is cut short/);
  await assert.rejects(unpackMesh(new Uint8Array(deflateSync(Buffer.from('not a pack'))), 'faces'), /the mesh pack is damaged/);
});

test('decimalsOf: the decimals of a number printed with six significant digits', () => {
  for (const [x, digits] of [
    [123456, 2], [1234.56, 2], [999.999, 3], [100, 3], [99.9999, 4], [10, 4], [9.99999, 5], [-1, 5], [0.999999, 6], [0.1, 6], [0.0999999, 7],
    [0.01, 7], [0.001, 8], [0.0001, 9], [0.0000999, 10], [0, 10],
  ]) assert.equal(decimalsOf(x), digits, String(x));
});
