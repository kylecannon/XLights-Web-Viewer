// The DMX models' GPU side (src/web/render/dmxgpu.ts) against a WebGL2
// stand-in: mesh uploads report a texture too large for the GPU before the
// first frame, and a model's meshes go to the mesh program a run at a time,
// with none handed to the transparent pass that would draw nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { dmxMovingHeadAdvShape, dmxMovingHeadShape, modelXml, rgbeffectsXml } from '../src/core/show-writer.ts';
import { DmxGeometry } from '../src/core/dmx/draw.ts';
import { builtinMeshByPath } from '../src/core/dmx/mesh-files.ts';
import { loadObjMaterials, meshBatch, parseObj } from '../src/web/mesh.ts';
import type { CinematicShading, FloodShadowBinding, MeshBatch, MeshGpu, MeshTexture, SunShadowBinding } from '../src/web/render/meshgpu.ts';
import { CinematicMeshProgram, FaithfulMeshProgram } from '../src/web/render/meshgpu.ts';
import { MAX_FLOODS } from '../src/web/render/floods.ts';
import { DmxGpu } from '../src/web/render/dmxgpu.ts';
import { mat4Identity } from '../src/core/math.ts';

const MESHES = path.join(import.meta.dirname, '..', 'src', 'web', 'meshobjects');

// Constants are their own names, objects are fresh {}, a uniform's location
// is its name, every call is logged, by name in calls and with its
// arguments in args.
function stubGl(maxTexture: number): { gl: WebGL2RenderingContext; calls: string[]; args: unknown[][] } {
  const calls: string[] = [];
  const args: unknown[][] = [];
  const gl = new Proxy({} as Record<string, unknown>, {
    get(_t, prop) {
      if (typeof prop !== 'string') return undefined;
      if (/^[A-Z0-9_]+$/.test(prop)) return prop;
      return (...a: unknown[]) => {
        calls.push(prop);
        args.push([prop, ...a]);
        if (prop === 'getParameter') return a[0] === 'MAX_TEXTURE_SIZE' ? maxTexture : 0;
        if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return true;
        if (prop === 'getUniformLocation') return a[1];
        if (prop.startsWith('create')) return {};
        return undefined;
      };
    },
  });
  return { gl: gl as unknown as WebGL2RenderingContext, calls, args };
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

test('names that the player found as the same file share its batch, and the GPU holds it once', () => {
  const { gl, calls } = stubGl(4096);
  const dmx = new DmxGpu(gl);
  const one = meshBatch(parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'), mat4Identity(), 100);
  const count = (name: string): number => calls.filter((c) => c === name).length;
  const before = count('createVertexArray');
  dmx.setMeshes(gl, new Map([['/meshobjects/Skull/SkullHead.obj', one], ['C:\\xLights\\meshobjects\\Skull\\SkullHead.obj', one], ['/opt/xLights/resources/meshobjects/Skull/SkullHead.obj', one]]));
  assert.equal(count('createVertexArray') - before, 1);
  dmx.setMeshes(gl, new Map());
  assert.equal(count('deleteVertexArray'), 1, 'released once');
});

// A mesh whose picture failed is drawn in its plain colour until Try again
// brings the whole one (src/web/late-meshes.ts).
test('a mesh that takes another\'s place frees it, and leaves one still named alone', () => {
  const { gl, calls } = stubGl(4096);
  const dmx = new DmxGpu(gl);
  const tri = (): MeshBatch => meshBatch(parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'), mat4Identity(), 100);
  const count = (name: string): number => calls.filter((c) => c === name).length;
  const [plain, whole, eye] = [tri(), tri(), tri()];
  dmx.setMeshes(gl, new Map([['Head.obj', plain], ['Eye.obj', eye]]));
  const before = [count('createVertexArray'), count('createBuffer')];
  dmx.addMeshes(gl, new Map([['Head.obj', whole], ['Eye.obj', eye]]));
  const made = [count('createVertexArray') - before[0], count('createBuffer') - before[1]];
  assert.equal(made[0], 1);
  assert.deepEqual([count('deleteVertexArray'), count('deleteBuffer')], made, 'the plain one, and nothing else');
});

test('meshes that come after the others are uploaded once, and a model waiting for one draws none of its own while the rest of it shows', () => {
  let xml = rgbeffectsXml({ models: modelXml({ shape: dmxMovingHeadAdvShape([0, 60, 0], 8), name: 'Head', xlId: 'h', pixelSize: 2, startChannel: '1' }) });
  xml = xml.replace('<xrgb>', '<xrgb><settings><LayoutMode3D value="1"/></settings>');
  const show = buildShow(loadShowLayout(xml, undefined), { storedOffset: (c) => c });
  const tri = (): MeshBatch => meshBatch(parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'), mat4Identity(), 100);
  const all = show.dmxMeshes.map((file) => [file, tri()] as const);
  const g = new DmxGeometry();
  // Lit, so it has a beam too, which is not a mesh; its sizes are known before its meshes are here.
  show.fillDmx(Uint8Array.of(0, 0, 0, 0, 255, 255, 255, 255, 255, 255), g, () => true, 0, () => ({ min: [-1, -1, -1], max: [1, 1, 1] }));

  const { gl, calls } = stubGl(4096);
  const dmx = new DmxGpu(gl);
  const uploads = (): number => calls.filter((c) => c === 'createVertexArray').length - 1; // less the shapes' own
  const drawn = (): { meshes: number; shapes: number } => {
    const before = calls.filter((c) => c === 'drawArrays').length;
    let meshes = 0;
    for (const transparent of [false, true]) dmx.drawModel(gl, 0, transparent, (m, pass) => (meshes += pass === 'solid' ? m.length : 0));
    return { meshes, shapes: calls.filter((c) => c === 'drawArrays').length - before };
  };
  dmx.setMeshes(gl, new Map(all.slice(0, 1)));
  dmx.setHidden(new Set([0]));
  dmx.upload(gl, g);
  dmx.begin(mat4Identity(), mat4Identity(), false);
  const waiting = drawn();
  assert.deepEqual([uploads(), waiting.meshes, waiting.shapes > 0], [1, 0, true], 'the beam shows, the base alone does not');
  dmx.addMeshes(gl, new Map(all.slice(0, 2)));
  dmx.addMeshes(gl, new Map(all));
  assert.equal(uploads(), 3, 'each once');
  assert.equal(calls.filter((c) => c === 'deleteVertexArray').length, 0);
  assert.equal(drawn().meshes, 0);
  dmx.setHidden(new Set());
  assert.deepEqual(drawn(), { meshes: 3, shapes: waiting.shapes });
});

// The Cinematic look's beams (begin's seeThrough) write no depth, so the bulbs
// drawn after them show behind them (e2e/drawing.spec.ts "a beam hides no
// light" draws it). The depth test stays the caller's, and with seeThrough off,
// as the xLights look has it, the depth writes are the caller's too.
test('a beam writes no depth when it is see-through, and its head and every other draw still do', () => {
  let xml = rgbeffectsXml({ models: modelXml({ shape: dmxMovingHeadShape('Moving Head 3D', [0, 60, 0], [90, 90, 90]), name: 'Head', xlId: 'h', pixelSize: 2, startChannel: '1' }) });
  xml = xml.replace('<xrgb>', '<xrgb><settings><LayoutMode3D value="1"/></settings>');
  const show = buildShow(loadShowLayout(xml, undefined), { storedOffset: (c) => c });
  const g = new DmxGeometry();
  show.fillDmx(Uint8Array.of(0, 0, 128, 0, 255, 255, 255, 0, 0, 0), g, () => true, 0, () => null);
  const drawn = (seeThrough: boolean, transparent: boolean): unknown[][] => {
    const { gl, args } = stubGl(4096);
    const dmx = new DmxGpu(gl);
    dmx.upload(gl, g);
    dmx.begin(mat4Identity(), mat4Identity(), true, seeThrough);
    const from = args.length;
    dmx.drawModel(gl, 0, transparent);
    return args.slice(from).flatMap((a) => (['depthMask', 'depthFunc', 'enable', 'disable'].includes(a[0] as string) ? [a] : a[0] === 'drawArrays' ? [['drawArrays']] : []));
  };
  assert.deepEqual(drawn(true, true), [['depthMask', false], ['drawArrays'], ['depthMask', true]], 'the beam');
  assert.deepEqual(drawn(true, false), [['drawArrays']], 'the head');
  assert.deepEqual(drawn(false, true), [['drawArrays']], 'the beam in the xLights look');
});

// The Cinematic look draws the pictures and text of a 3D layout between a
// model's other shapes and its beams (e2e/drawing.spec.ts "a beam shines over a
// picture" draws it).
test('a model\'s beams can be drawn apart from the rest of it, each once', () => {
  let xml = rgbeffectsXml({ models: modelXml({ shape: dmxMovingHeadAdvShape([0, 60, 0], 8), name: 'Head', xlId: 'h', pixelSize: 2, startChannel: '1' }) });
  xml = xml.replace('<xrgb>', '<xrgb><settings><LayoutMode3D value="1"/></settings>');
  const show = buildShow(loadShowLayout(xml, undefined), { storedOffset: (c) => c });
  const glass: MeshBatch = { ...meshBatch(parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'), mat4Identity(), 100), groups: [{ first: 0, count: 3, material: 0 }], materials: [{ name: 'Glass', color: [255, 255, 255, 128], texture: null }] };
  const g = new DmxGeometry();
  show.fillDmx(Uint8Array.of(0, 0, 0, 0, 255, 255, 255, 255, 255, 255), g, () => true, 0, () => ({ min: [-1, -1, -1], max: [1, 1, 1] }));
  const { gl, calls } = stubGl(4096);
  const dmx = new DmxGpu(gl);
  dmx.setMeshes(gl, new Map([[show.dmxMeshes[0], glass]]));
  dmx.upload(gl, g);
  dmx.begin(mat4Identity(), mat4Identity(), true, true);
  const drawn = (transparent: boolean, beams?: boolean): { meshes: number; shapes: number } => {
    const before = calls.filter((c) => c === 'drawArrays').length;
    let meshes = 0;
    dmx.drawModel(gl, 0, transparent, (m) => (meshes += m.length), beams);
    return { meshes, shapes: calls.filter((c) => c === 'drawArrays').length - before };
  };
  assert.deepEqual([drawn(true), drawn(true, false), drawn(true, true)], [{ meshes: 1, shapes: 1 }, { meshes: 1, shapes: 0 }, { meshes: 0, shapes: 1 }]);
  assert.deepEqual(drawn(false, false), drawn(false), 'the solid program has none');
});

// A GPU mesh of one triangle in one material with a texture.
const TEX = { texture: 'the texture' } as unknown as WebGLTexture;
function texturedMesh(alpha: number, forceColor: boolean): MeshGpu {
  return {
    vao: {} as WebGLVertexArrayObject,
    buffers: [],
    count: 3,
    wireframe: false,
    model: mat4Identity(),
    brightness: 100,
    groups: [{ first: 0, count: 3, material: 0 }],
    materials: [{ color: [0.1, 0.8, 0.2, alpha], texture: TEX, opaque: alpha === 1, forceColor }],
    textures: [TEX],
    hasTransparent: alpha !== 1,
  };
}

test('a colour forced on a textured material draws in its colour in the solid pass and the texture in the transparent one, in both looks', () => {
  const shading: CinematicShading = {
    ambient: [0, 0, 0],
    lightCount: 0,
    lightPos: new Float32Array(4),
    lightCol: new Float32Array(4),
    lightGain: 1,
    fogColor: [0, 0, 0],
    fog: [0, 0, 0, 0],
    sunDir: [0, 0, 1],
    sunColour: [0, 0, 0],
    floods: { count: 0 } as CinematicShading['floods'],
  };
  const shadow: SunShadowBinding = { texture: null, on: false, viewProj: new Float32Array(16), texel: 0, lift: 0 };
  const floods: FloodShadowBinding = { textures: new Array<WebGLTexture>(MAX_FLOODS).fill({} as WebGLTexture), viewProj: new Float32Array(16 * MAX_FLOODS), params: new Float32Array(4 * MAX_FLOODS) };
  for (const look of ['faithful', 'cinematic'] as const) {
    // Whether the pass bound the material's texture, and the u_textured it drew with.
    const drawn = (mesh: MeshGpu, pass: 'solid' | 'transparent'): { bound: boolean; textured: unknown } => {
      const { gl, args } = stubGl(4096);
      const id = mat4Identity();
      if (look === 'faithful') new FaithfulMeshProgram(gl).draw(gl, [mesh], id, id, pass, null);
      else new CinematicMeshProgram(gl).draw(gl, [mesh], id, id, pass, null, shading, shadow, floods);
      const textured = args.filter((a) => a[0] === 'uniform1i' && a[1] === 'u_textured').pop()?.[2];
      return { bound: args.some((a) => a[0] === 'bindTexture' && a[2] === TEX), textured };
    };
    assert.deepEqual(drawn(texturedMesh(1, false), 'solid'), { bound: true, textured: 1 }, `${look}: a texture`);
    assert.deepEqual(drawn(texturedMesh(1, true), 'solid'), { bound: false, textured: 0 }, `${look}: a forced opaque colour`);
    assert.deepEqual(drawn(texturedMesh(0.5, true), 'transparent'), { bound: true, textured: 1 }, `${look}: a forced translucent colour`);
  }
});
