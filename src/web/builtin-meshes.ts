// xLights' own moving head, Skull and controller meshes (src/web/meshobjects,
// copied byte for byte from xLights' resources/meshobjects; src/core/dmx/
// mesh-files.ts lists them): each a file of its own in the build, fetched
// only when a show's Moving Head Adv, Servo 3D or Skull draws it, or a
// Controller view object in a 3D layout. The home page and the demo never
// ask for one (e2e/preview.spec.ts checks).

import { BUILTIN_MESH_FILES, meshPlaces } from '../core/dmx/mesh-files.ts';
import type { DmxMeshBounds } from '../core/dmx/draw.ts';
import { hasExtent } from '../core/dmx/mesh-draw.ts';
import { mat4Identity } from '../core/math.ts';
import { loadObjMaterials, meshBatch, parseObj } from './mesh.ts';
import type { ObjMaterials } from './mesh.ts';
import type { MeshBatch, MeshTexture } from './renderer.ts';
import type { FileResolver } from './types.ts';

// Written out one by one so the build emits each file as its own asset.
const URLS: Readonly<Record<string, URL>> = {
  'SimpleMovingHead/MovingHeadBase.obj': new URL('./meshobjects/SimpleMovingHead/MovingHeadBase.obj', import.meta.url),
  'SimpleMovingHead/MovingHeadBase.mtl': new URL('./meshobjects/SimpleMovingHead/MovingHeadBase.mtl', import.meta.url),
  'SimpleMovingHead/MovingHeadYoke.obj': new URL('./meshobjects/SimpleMovingHead/MovingHeadYoke.obj', import.meta.url),
  'SimpleMovingHead/MovingHeadYoke.mtl': new URL('./meshobjects/SimpleMovingHead/MovingHeadYoke.mtl', import.meta.url),
  'SimpleMovingHead/MovingHead.obj': new URL('./meshobjects/SimpleMovingHead/MovingHead.obj', import.meta.url),
  'SimpleMovingHead/MovingHead.mtl': new URL('./meshobjects/SimpleMovingHead/MovingHead.mtl', import.meta.url),
  'MovingHead3D/MovingHead3D_Base.obj': new URL('./meshobjects/MovingHead3D/MovingHead3D_Base.obj', import.meta.url),
  'MovingHead3D/MovingHead3D_Base.mtl': new URL('./meshobjects/MovingHead3D/MovingHead3D_Base.mtl', import.meta.url),
  'MovingHead3D/MovingHead3DX_Head.obj': new URL('./meshobjects/MovingHead3D/MovingHead3DX_Head.obj', import.meta.url),
  'MovingHead3D/MovingHead3D_Head.obj': new URL('./meshobjects/MovingHead3D/MovingHead3D_Head.obj', import.meta.url),
  'MovingHead3D/MovingHead3D_Head.mtl': new URL('./meshobjects/MovingHead3D/MovingHead3D_Head.mtl', import.meta.url),
  'Skull/SkullHead.obj': new URL('./meshobjects/Skull/SkullHead.obj', import.meta.url),
  'Skull/SkullHead.mtl': new URL('./meshobjects/Skull/SkullHead.mtl', import.meta.url),
  'Skull/SkullHead/Stone_Brushed_Khaki.jpg': new URL('./meshobjects/Skull/SkullHead/Stone_Brushed_Khaki.jpg', import.meta.url),
  'Skull/SkullJaw.obj': new URL('./meshobjects/Skull/SkullJaw.obj', import.meta.url),
  'Skull/SkullJaw.mtl': new URL('./meshobjects/Skull/SkullJaw.mtl', import.meta.url),
  'Skull/SkullJaw/Stone_Brushed_Khaki.jpg': new URL('./meshobjects/Skull/SkullJaw/Stone_Brushed_Khaki.jpg', import.meta.url),
  'Skull/Eyeball.obj': new URL('./meshobjects/Skull/Eyeball.obj', import.meta.url),
  'Skull/Eyeball.mtl': new URL('./meshobjects/Skull/Eyeball.mtl', import.meta.url),
  'controller/controller.obj': new URL('./meshobjects/controller/controller.obj', import.meta.url),
  'controller/controller.mtl': new URL('./meshobjects/controller/controller.mtl', import.meta.url),
};

// Every file the core lists has its URL here (test/dmx-adv.test.ts checks).
export const BUILTIN_MESH_URL_KEYS: readonly string[] = Object.keys(URLS);

// The bytes of a built-in mesh file, by its path under meshobjects/.
export async function fetchBuiltinMesh(rel: string, fetcher: typeof fetch = fetch): Promise<Uint8Array> {
  const url = BUILTIN_MESH_FILES.includes(rel) ? URLS[rel] : undefined;
  if (url === undefined) throw new Error(`${rel}: not a mesh the viewer ships`);
  const r = await fetcher(url);
  if (!r.ok) throw new Error(`${rel}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

// A DMX mesh file as the layout names it, found in meshPlaces' order: in
// the show folder through inShow, or the built-in through builtin (given
// its path under meshobjects/). The file, the path its .mtl files are
// looked up beside and the resolver that finds them there; null when it is
// nowhere. The resolvers' own errors are not caught.
export interface FoundMesh {
  blob: Blob;
  path: string;
  resolve: FileResolver;
}
export async function findDmxMesh(file: string, inShow: FileResolver, builtin: FileResolver): Promise<FoundMesh | null> {
  for (const place of meshPlaces(file)) {
    const [path, resolve] = 'builtin' in place ? [place.builtin, builtin] : [place.show, inShow];
    const blob = await resolve(path);
    if (blob) return { blob, path, resolve };
  }
  return null;
}

// One DMX mesh file read: its triangles and materials, its extent, and what
// parsing it and its .mtl files warned of.
export interface ReadDmxMesh {
  batch: MeshBatch;
  bounds: DmxMeshBounds;
  warnings: string[];
}

// Each mesh file a layout names, as findDmxMesh finds it, read: in the
// order of files, the file read, null when it is nowhere, or what reading
// it threw. The files are fetched together, each built-in once and each
// file found read once: layouts saved on different machines name the same
// built-in by different paths, and every name of it gets the same batch
// (so one GPU upload, render/dmxgpu.ts).
export async function readDmxMeshes(
  files: readonly string[],
  inShow: FileResolver,
  fetcher: typeof fetch = fetch,
  decode?: (blob: Blob) => Promise<MeshTexture>,
): Promise<({ read: ReadDmxMesh | null } | { err: unknown })[]> {
  const fetched = new Map<string, Promise<Uint8Array>>();
  const builtin: FileResolver = async (p) => {
    if (!BUILTIN_MESH_FILES.includes(p)) return undefined;
    let bytes = fetched.get(p);
    if (bytes === undefined) {
      bytes = fetchBuiltinMesh(p, fetcher);
      fetched.set(p, bytes);
    }
    return new Blob([(await bytes).slice()]);
  };
  const reads = new Map<string, Promise<ReadDmxMesh>>();
  const read = async (found: FoundMesh): Promise<ReadDmxMesh> => {
    const obj = parseObj(await found.blob.text());
    const warnings = [...obj.warnings];
    if (obj.positions.length === 0 && obj.lines.length === 0) {
      // parseObj may have said why.
      if (warnings.length === 0) warnings.push('it has no faces or lines, so nothing of it is drawn');
    } else if (!hasExtent(obj.bounds)) warnings.push('a vertex is past the range of a float, so the view is not framed by this mesh');
    let materials: ObjMaterials | undefined;
    if (obj.mtllibs.length > 0) {
      materials = await loadObjMaterials(obj, found.path, found.resolve, decode);
      warnings.push(...materials.warnings);
    }
    return { batch: meshBatch(obj, mat4Identity(), 100, false, materials), bounds: obj.bounds, warnings };
  };
  const load = async (file: string): Promise<ReadDmxMesh | null> => {
    const found = await findDmxMesh(file, inShow, builtin);
    if (found === null) return null;
    const place = `${found.resolve === builtin ? 'builtin' : 'show'}:${found.path}`;
    let r = reads.get(place);
    if (r === undefined) {
      r = read(found);
      reads.set(place, r);
    }
    return r;
  };
  return Promise.all(files.map((file) => load(file).then((r) => ({ read: r }), (err: unknown) => ({ err }))));
}
