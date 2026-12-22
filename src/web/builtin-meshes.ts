// The meshes a show's DMX models and Controller view objects draw: found as
// xLights finds them, in the show folder or among xLights' own moving head,
// Skull and controller meshes, which the viewer ships (src/core/dmx/
// mesh-files.ts lists them).
//
// xLights' own are fetched as packs (src/web/meshpacks), each a file of its
// own in the build: a small one before the show goes on screen
// (readDmxMeshes), a large one after it (planDmxMeshes says which,
// late-meshes.ts brings them). A show that draws none never loads this
// module (site-parts.ts).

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
import { LateMeshes } from './late-meshes.ts';
import type { KeptMesh, LateOptions } from './late-meshes.ts';

export type { KeptMesh, LateMesh, LateMeshes } from './late-meshes.ts';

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

// Starts fetching built-in files, all at once, so a later read of them finds
// them here or on their way. Large ones are left to late-meshes.ts. One that
// fails is asked for again by that read, which says what went wrong.
export function prefetchBuiltins(rels: Iterable<string>): void {
  for (const rel of rels) if (MESH_PACKS[rel] !== undefined && !isLarge(rel)) fetchBuiltinMesh(rel).catch(() => undefined);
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

// ------------------------------------------------------------------ which come late

// A pack over this many bytes comes after the first frame: the Skull's head
// and jaw. The others are 32 KB at most, and a show opens with them drawn.
export const LATE_BYTES = 64 * 1024;

const isLarge = (rel: string): boolean => (MESH_PACKS[rel]?.bytes ?? 0) > LATE_BYTES;

export interface DmxMeshPlan {
  now: string[]; // the files to read before the show goes on screen
  // The built-ins that come after it, by path under meshobjects/, each with
  // the names the layout has for it.
  late: Map<string, string[]>;
  kept: Map<string, KeptMesh>; // the ones already unpacked that this show draws
}

// Which of the files a show's DMX models name come after its first frame: a
// large built-in, and any built-in drawn only by models that wait for one (a
// Skull's eyes), so nothing is downloaded that nothing can show yet. models:
// per DMX model, the files it names. kept: the built-ins already unpacked,
// which are never late. A file of the show folder is never late either.
// Starts fetching the small ones that are not.
export async function planDmxMeshes(models: readonly (readonly string[])[], inShow: FileResolver, kept: ReadonlyMap<string, KeptMesh> = new Map()): Promise<DmxMeshPlan> {
  const files = [...new Set(models.flat())];
  // The built-in each file is, null for one that is not.
  const rels = new Map<string, string | null>();
  for (const file of files) {
    let rel: string | null = null;
    for (const place of meshPlaces(file)) {
      if ('builtin' in place) rel = place.builtin;
      // One that cannot be opened is read now, which says so.
      else if ((await inShow(place.show).catch(() => null)) === undefined) continue;
      break;
    }
    rels.set(file, rel);
  }
  const waits = (file: string): boolean => {
    const rel = rels.get(file);
    return typeof rel === 'string' && isLarge(rel) && !kept.has(rel);
  };
  // What the models that do not wait draw.
  const needed = new Set(models.filter((m) => !m.some(waits)).flatMap((m) => m.map((f) => rels.get(f))));
  const drawn = new Set(rels.values());
  const plan: DmxMeshPlan = { now: [], late: new Map(), kept: new Map([...kept].filter(([rel]) => drawn.has(rel))) };
  for (const file of files) {
    const rel = rels.get(file);
    if (typeof rel !== 'string' || kept.has(rel) || needed.has(rel)) plan.now.push(file);
    else plan.late.set(rel, [...(plan.late.get(rel) ?? []), file]);
  }
  prefetchBuiltins(plan.now.flatMap((f) => rels.get(f) ?? []).filter((rel) => !kept.has(rel)));
  return plan;
}

// The bounds of a plan's late files, by the names the layout has for them:
// known before the files are here, so where everything stands is final at the
// first frame.
export function lateBounds(late: DmxMeshPlan['late']): Map<string, DmxMeshBounds> {
  return new Map([...late].flatMap(([rel, names]) => names.map((name) => [name, MESH_PACKS[rel].bounds] as const)));
}

// Brings a plan's late files, once started.
export function lateMeshes(late: DmxMeshPlan['late'], o: LateOptions): LateMeshes {
  return new LateMeshes([...late.keys()], o);
}

// ------------------------------------------------------------------ reading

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
// (so one GPU upload, render/dmxgpu.ts). kept: built-ins already unpacked,
// not fetched again.
export async function readDmxMeshes(
  files: readonly string[],
  inShow: FileResolver,
  fetcher?: typeof fetch,
  decode?: (blob: Blob) => Promise<MeshTexture>,
  kept: ReadonlyMap<string, KeptMesh> = new Map(),
): Promise<({ read: ReadDmxMesh | null } | { err: unknown })[]> {
  const textures = new Map([...kept.values()].flatMap((k) => [...k.textures]));
  const fetched = new Map<string, Promise<Uint8Array>>();
  const bytesOf = (rel: string): Promise<Uint8Array> => {
    let bytes = fetched.get(rel);
    if (bytes === undefined) {
      const here = textures.get(rel);
      bytes = here ? Promise.resolve(here) : fetchBuiltinMesh(rel, fetcher);
      fetched.set(rel, bytes);
    }
    return bytes;
  };
  const builtin: FileResolver = async (p) => {
    if (!BUILTIN_MESH_FILES.includes(p)) return undefined;
    return new Blob(kept.has(p) ? [] : [(await bytesOf(p)).slice()]);
  };
  const reads = new Map<string, Promise<ReadDmxMesh>>();
  const objOf = async (found: FoundMesh): Promise<ParsedObj> => {
    if (found.resolve !== builtin) return parseObj(await found.blob.text());
    return kept.get(found.path)?.obj ?? unpack(found.path, await bytesOf(found.path));
  };
  const read = async (found: FoundMesh): Promise<ReadDmxMesh> => {
    const obj = await objOf(found);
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
