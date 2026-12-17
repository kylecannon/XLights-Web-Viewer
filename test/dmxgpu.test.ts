// The DMX models' GPU side (src/web/render/dmxgpu.ts) against a WebGL2
// stand-in: mesh uploads report a texture too large for the GPU before the
// first frame, and a model's meshes go to the mesh program a run at a time,
// with none handed to the transparent pass that would draw nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { dmxMovingHeadAdvShape, modelXml, rgbeffectsXml } from '../src/core/show-writer.ts';
import { DmxGeometry } from '../src/core/dmx/draw.ts';
import { builtinMeshByPath } from '../src/core/dmx/mesh-files.ts';
import { loadObjMaterials, meshBatch, parseObj } from '../src/web/mesh.ts';
import type { MeshBatch, MeshGpu, MeshTexture } from '../src/web/render/meshgpu.ts';
import { DmxGpu } from '../src/web/render/dmxgpu.ts';
import { mat4Identity } from '../src/core/math.ts';

const MESHES = path.join(import.meta.dirname, '..', 'src', 'web', 'meshobjects');

// Constants are their own names, objects are fresh {}, every call is logged.
function stubGl(maxTexture: number): { gl: WebGL2RenderingContext; calls: string[] } {
  const calls: string[] = [];
  const gl = new Proxy({} as Record<string, unknown>, {
    get(_t, prop) {
      if (typeof prop !== 'string') return undefined;
      if (/^[A-Z0-9_]+$/.test(prop)) return prop;
      return (...args: unknown[]) => {
        calls.push(prop);
        if (prop === 'getParameter') return args[0] === 'MAX_TEXTURE_SIZE' ? maxTexture : 0;
        if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return true;
        if (prop.startsWith('create') || prop === 'getUniformLocation') return {};
        return undefined;
      };
    },
  });
  return { gl: gl as unknown as WebGL2RenderingContext, calls };
}

test('a DMX mesh texture too large for the GPU is reported when the meshes are set, before any frame', () => {
  const { gl, calls } = stubGl(16);
  const dmx = new DmxGpu(gl);
  const tri = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
  const big: MeshBatch = {
    ...meshBatch(tri, mat4Identity(), 100),
    groups: [{ first: 0, count: 3, material: 0 }],
    materials: [{ name: 'Label', color: [255, 255, 255, 255], texture: { width: 32, height: 32 } as unknown as MeshTexture }],
  };
  const before = calls.filter((c) => c === 'createVertexArray').length;
  dmx.setMeshes(gl, new Map([['Vendor.obj', big], ['Plain.obj', meshBatch(tri, mat4Identity(), 100)]]));
  assert.deepEqual(dmx.meshWarnings, ['Vendor.obj: material "Label": its 32x32 texture exceeds this GPU\'s 16 limit; drawn in its Kd colour']);
  // Both files, as solids; the next set releases them and starts again.
  assert.equal(calls.filter((c) => c === 'createVertexArray').length - before, 2);
  dmx.setMeshes(gl, new Map());
  assert.deepEqual(dmx.meshWarnings, []);
});

test('a head\'s three meshes go to the mesh program as one run; the transparent pass gets only the base, which has glass', async () => {
  let xml = rgbeffectsXml({ models: modelXml({ shape: dmxMovingHeadAdvShape([0, 60, 0], 8), name: 'Head', xlId: 'h', pixelSize: 2, startChannel: '1' }) });
  xml = xml.replace('<xrgb>', '<xrgb><settings><LayoutMode3D value="1"/></settings>');
  const show = buildShow(loadShowLayout(xml, undefined), { storedOffset: (c) => c });
  const batches = new Map<string, MeshBatch>();
  const bounds = new Map<string, ReturnType<typeof parseObj>['bounds']>();
  const resolve = async (p: string) => {
    const f = path.join(MESHES, p);
    return fs.existsSync(f) ? new Blob([fs.readFileSync(f)]) : undefined;
  };
  for (const file of show.dmxMeshes) {
    const rel = builtinMeshByPath(file);
    assert.ok(rel);
    const obj = parseObj(fs.readFileSync(path.join(MESHES, rel), 'utf8'));
    batches.set(file, meshBatch(obj, mat4Identity(), 100, false, await loadObjMaterials(obj, rel, resolve)));
    bounds.set(file, obj.bounds);
  }
  const g = new DmxGeometry();
  show.fillDmx(Uint8Array.of(0, 0, 0, 0, 255, 255, 255, 255, 255, 255), g, () => true, 0, (f) => bounds.get(f) ?? null);

  const { gl } = stubGl(4096);
  const dmx = new DmxGpu(gl);
  dmx.setMeshes(gl, batches);
  dmx.upload(gl, g);
  dmx.begin(mat4Identity(), mat4Identity(), false);
  const runs: { pass: string; files: number }[] = [];
  const draw = (meshes: MeshGpu[], pass: 'solid' | 'transparent'): void => {
    runs.push({ pass, files: meshes.length });
  };
  dmx.drawModel(gl, 0, false, draw);
  dmx.drawModel(gl, 0, true, draw);
  assert.deepEqual(runs, [{ pass: 'solid', files: 3 }, { pass: 'transparent', files: 1 }]);
});
