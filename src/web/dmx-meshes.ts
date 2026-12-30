// The meshes a show's DMX models and Controller view objects draw: found as
// xLights finds them, in the show folder or among xLights' own (src/core/dmx/
// mesh-files.ts), and read. In the page's own script, so a show's own files
// are read with nothing fetched, offline or in a page older than the site;
// only xLights' own need the script that fetches those (site-code.ts).

import { meshPlaces } from '../core/dmx/mesh-files.ts';
import type { DmxMeshBounds } from '../core/dmx/draw.ts';
import { hasExtent } from '../core/dmx/mesh-draw.ts';
import { mat4Identity } from '../core/math.ts';
import { loadObjMaterials, meshBatch, parseObj } from './mesh.ts';
import type { ObjMaterials, ParsedObj } from './mesh.ts';
import type { MeshBatch, MeshTexture } from './renderer.ts';
import type { FileResolver } from './types.ts';

// xLights' own meshes, by path under meshobjects/ (builtin-meshes.ts siteMeshes).
export interface SiteMeshes {
  file: FileResolver;
  obj(rel: string): Promise<ParsedObj>;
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

// Which of the files a layout names are xLights' own, each with its path under
// meshobjects/. One of the show folder that cannot be opened is the folder's:
// reading it says so.
export async function builtinsAmong(files: Iterable<string>, inShow: FileResolver): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const file of new Set(files)) {
    for (const place of meshPlaces(file)) {
      if ('builtin' in place) out.set(file, place.builtin);
      else if ((await inShow(place.show).catch(() => null)) === undefined) continue;
      break;
    }
  }
  return out;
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
// it threw. The files are read together, and each file found once: layouts
// saved on different machines name the same built-in by different paths, and
// every name of it gets the same batch (so one GPU upload, render/dmxgpu.ts).
// site: asked for only when one of them is xLights' own; its error is theirs.
export async function readDmxMeshes(
  files: readonly string[],
  inShow: FileResolver,
  site: () => Promise<SiteMeshes>,
  decode?: (blob: Blob) => Promise<MeshTexture>,
): Promise<({ read: ReadDmxMesh | null } | { err: unknown })[]> {
  let asked: Promise<SiteMeshes> | undefined;
  const builtin: FileResolver = async (p) => (await (asked ??= site())).file(p);
  const reads = new Map<string, Promise<ReadDmxMesh>>();
  const read = async ({ blob, path, resolve }: FoundMesh): Promise<ReadDmxMesh> => {
    const obj = resolve === builtin && asked ? await (await asked).obj(path) : parseObj(await blob.text());
    const warnings = [...obj.warnings];
    if (obj.positions.length === 0 && obj.lines.length === 0) {
      // parseObj may have said why.
      if (warnings.length === 0) warnings.push('it has no faces or lines, so nothing of it is drawn');
    } else if (!hasExtent(obj.bounds)) warnings.push('a vertex is past the range of a float, so the view is not framed by this mesh');
    let materials: ObjMaterials | undefined;
    if (obj.mtllibs.length > 0) {
      materials = await loadObjMaterials(obj, path, resolve, decode);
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
