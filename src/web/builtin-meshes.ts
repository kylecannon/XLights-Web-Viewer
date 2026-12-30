// xLights' own moving head, Skull and controller meshes, which the viewer
// ships (src/core/dmx/mesh-files.ts lists them), for a show whose DMX models or
// Controller view objects draw them (dmx-meshes.ts says which do).
//
// They are fetched as packs (src/web/meshpacks), each a file of its own in the
// build: a small one before the show goes on screen (siteMeshes), a large one
// after it (planDmxMeshes says which, late-meshes.ts brings them). Part of the
// script site-code.ts loads.

import { BUILTIN_MESH_FILES } from '../core/dmx/mesh-files.ts';
import type { DmxMeshBounds } from '../core/dmx/draw.ts';
import type { SiteMeshes } from './dmx-meshes.ts';
import { parseObj } from './mesh.ts';
import { unpackMesh } from './mesh-unpack.ts';
import { MESH_MTLS, MESH_PACKS, MESH_TEXTURES } from './meshpacks/index.ts';
import { downloadError, readKept, readSite } from './download.ts';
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

// The built-ins as readDmxMeshes (dmx-meshes.ts) reads them, each file fetched
// once. kept: the ones already unpacked, not fetched again.
export function siteMeshes(kept: ReadonlyMap<string, KeptMesh> = new Map(), fetcher?: typeof fetch): SiteMeshes {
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
  return {
    file: async (rel) => {
      if (!BUILTIN_MESH_FILES.includes(rel)) return undefined;
      return new Blob(kept.has(rel) ? [] : [(await bytesOf(rel)).slice()]);
    },
    obj: async (rel) => {
      const here = kept.get(rel);
      if (here) return here.obj;
      const bytes = await bytesOf(rel);
      // A layout may name a .mtl or a picture as a mesh: read as any .obj is.
      return MESH_PACKS[rel] ? unpackMesh(bytes, MESH_PACKS[rel].kind) : parseObj(new TextDecoder().decode(bytes));
    },
  };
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
// per DMX model, the files it names. builtins: the built-in each of those is
// (dmx-meshes.ts builtinsAmong); a file of the show folder is in it under no
// name and never late, nor is a built-in that is no .obj, which has nothing to
// draw. kept: the built-ins already unpacked, which are never late either.
// Starts fetching the small ones that are not.
export function planDmxMeshes(models: readonly (readonly string[])[], builtins: ReadonlyMap<string, string>, kept: ReadonlyMap<string, KeptMesh> = new Map()): DmxMeshPlan {
  const files = [...new Set(models.flat())];
  const packOf = (file: string): string | undefined => {
    const rel = builtins.get(file);
    return rel !== undefined && MESH_PACKS[rel] ? rel : undefined;
  };
  const waits = (file: string): boolean => {
    const rel = packOf(file);
    return rel !== undefined && isLarge(rel) && !kept.has(rel);
  };
  // What the models that do not wait draw.
  const needed = new Set(models.filter((m) => !m.some(waits)).flatMap((m) => m.map(packOf)));
  const drawn = new Set(files.map(packOf));
  const plan: DmxMeshPlan = { now: [], late: new Map(), kept: new Map([...kept].filter(([rel]) => drawn.has(rel))) };
  for (const file of files) {
    const rel = packOf(file);
    if (rel === undefined || kept.has(rel) || needed.has(rel)) plan.now.push(file);
    else plan.late.set(rel, [...(plan.late.get(rel) ?? []), file]);
  }
  prefetchBuiltins(plan.now.flatMap((f) => packOf(f) ?? []).filter((rel) => !kept.has(rel)));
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
