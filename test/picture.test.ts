// The one picture decoder (src/web/picture.ts): a picture of a kind xLights'
// xlImage cannot read is refused before the browser sees it, for every
// surface that decodes through it. createImageBitmap is not in Node, so these
// check only the refusal, which comes first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeAsStored, decodePicture } from '../src/web/picture.ts';
import { loadObjMaterials, parseObj } from '../src/web/mesh.ts';

const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
const AVIF = Uint8Array.from([0, 0, 0, 0x1c, ...[...'ftypavif'].map((c) => c.charCodeAt(0)), 0, 0, 0, 0]);

test('decodeAsStored refuses a WebP or AVIF picture, naming it, as xlImage cannot read one', async () => {
  await assert.rejects(decodeAsStored(new Blob([WEBP])), /a WebP picture, which xLights cannot read/);
  await assert.rejects(decodeAsStored(new Blob([AVIF])), /an? AVIF picture, which xLights cannot read/);
  assert.equal(await decodePicture(new Blob([WEBP])), null, 'a view object draws the red box for it');
});

test('a mesh texture that is a WebP leaves its material on Kd, as xlMesh does', async () => {
  const obj = parseObj(['mtllib m.mtl', 'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'usemtl wall', 'f 1 2 3'].join('\n'));
  const files: Record<string, Blob> = {
    'm.mtl': new Blob(['newmtl wall\nKd 0 1 0\nmap_Kd wall.png\n']),
    'wall.png': new Blob([WEBP]),
  };
  const r = await loadObjMaterials(obj, 'house.obj', async (p) => files[p]);
  assert.equal(r.materials[0].texture, null);
  assert.deepEqual(r.materials[0].color, [0, 255, 0, 255]);
  assert.ok(r.warnings.some((w) => w.includes('wall.png') && w.includes('WebP')), r.warnings.join('\n'));
});
