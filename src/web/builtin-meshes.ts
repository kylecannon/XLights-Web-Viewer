// The meshes a show's DMX models and Controller view objects draw: found as
// xLights finds them, in the show folder or among xLights' own moving head,
// Skull and controller meshes, which the viewer ships (src/core/dmx/
// mesh-files.ts lists them).
//
// xLights' own are fetched as packs (src/web/meshpacks), each a file of its
// own in the build. A show that draws none never loads this module: the
// player imports it only then (player.ts).

import { BUILTIN_MESH_FILES, meshPlaces } from '../core/dmx/mesh-files.ts';
import type { DmxMeshBounds } from '../core/dmx/draw.ts';
import { hasExtent } from '../core/dmx/mesh-draw.ts';
import { mat4Identity } from '../core/math.ts';
import { loadObjMaterials, meshBatch, parseObj } from './mesh.ts';
import type { ObjMaterials, ParsedObj } from './mesh.ts';
import { MESH_MTLS, MESH_PACKS, MESH_TEXTURES } from './meshpacks/index.ts';
import type { MeshBatch, MeshTexture } from './renderer.ts';
import type { FileResolver } from './types.ts';
import { downloadError, readKept, readSite } from './download.ts';
import { inflate } from './inflate.ts';

// The bytes of a built-in mesh file as the site has it, by its path under
// meshobjects/: an .obj's pack, a .mtl's text, a texture. With no fetcher a
// file is asked for once and kept (download.ts readKept).
export async function fetchBuiltinMesh(rel: string, fetcher?: typeof fetch): Promise<Uint8Array> {
  const mtl = MESH_MTLS[rel];
  if (mtl !== undefined) return new TextEncoder().encode(mtl.join('\n'));
  const file = MESH_PACKS[rel] ?? MESH_TEXTURES[rel];
  if (file === undefined) throw new Error(`${rel}: not a mesh the viewer ships`);
  try {
    return await (fetcher ? readSite(file.url, { bytes: file.bytes, fetcher }) : readKept(file.url, file.bytes));
  } catch (err) {
    throw new Error(`${rel}: ${downloadError(err)}`);
  }
}

async function unpack(rel: string, pack: Uint8Array): Promise<ParsedObj> {
  const { kind } = MESH_PACKS[rel];
  if (kind === 'text') return parseObj(new TextDecoder().decode(await inflate(pack)));
  const { unpackMesh } = await import('./mesh-unpack.ts');
  return unpackMesh(pack, kind);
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
  fetcher?: typeof fetch,
  decode?: (blob: Blob) => Promise<MeshTexture>,
): Promise<({ read: ReadDmxMesh | null } | { err: unknown })[]> {
  const fetched = new Map<string, Promise<Uint8Array>>();
  const bytesOf = (rel: string): Promise<Uint8Array> => {
    let bytes = fetched.get(rel);
    if (bytes === undefined) {
      bytes = fetchBuiltinMesh(rel, fetcher);
      fetched.set(rel, bytes);
    }
    return bytes;
  };
  const builtin: FileResolver = async (p) => (BUILTIN_MESH_FILES.includes(p) ? new Blob([(await bytesOf(p)).slice()]) : undefined);
  const reads = new Map<string, Promise<ReadDmxMesh>>();
  const read = async (found: FoundMesh): Promise<ReadDmxMesh> => {
    const obj = found.resolve === builtin ? await unpack(found.path, await bytesOf(found.path)) : parseObj(await found.blob.text());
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
