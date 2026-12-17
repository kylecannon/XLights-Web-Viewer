// xLights' own moving head and Skull meshes (src/web/meshobjects, copied
// byte for byte from xLights' resources/meshobjects; src/core/dmx/
// mesh-files.ts lists them): each a file of its own in the build, fetched
// only when a show's Moving Head Adv, Servo 3D or Skull draws it. The home
// page and the demo never ask for one (e2e/preview.spec.ts checks).

import { BUILTIN_MESH_FILES, meshPlaces } from '../core/dmx/mesh-files.ts';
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
  'MovingHead3D/MovingHead3D_Head.mtl': new URL('./meshobjects/MovingHead3D/MovingHead3D_Head.mtl', import.meta.url),
  'Skull/SkullHead.obj': new URL('./meshobjects/Skull/SkullHead.obj', import.meta.url),
  'Skull/SkullHead.mtl': new URL('./meshobjects/Skull/SkullHead.mtl', import.meta.url),
  'Skull/SkullHead/Stone_Brushed_Khaki.jpg': new URL('./meshobjects/Skull/SkullHead/Stone_Brushed_Khaki.jpg', import.meta.url),
  'Skull/SkullJaw.obj': new URL('./meshobjects/Skull/SkullJaw.obj', import.meta.url),
  'Skull/SkullJaw.mtl': new URL('./meshobjects/Skull/SkullJaw.mtl', import.meta.url),
  'Skull/SkullJaw/Stone_Brushed_Khaki.jpg': new URL('./meshobjects/Skull/SkullJaw/Stone_Brushed_Khaki.jpg', import.meta.url),
  'Skull/Eyeball.obj': new URL('./meshobjects/Skull/Eyeball.obj', import.meta.url),
  'Skull/Eyeball.mtl': new URL('./meshobjects/Skull/Eyeball.mtl', import.meta.url),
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
