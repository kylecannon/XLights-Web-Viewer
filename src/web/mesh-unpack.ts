// A mesh pack (src/web/meshpacks, made by tools/mesh-packs.ts) read back to
// what parseObj makes of the .obj it was packed from. Both kinds are zlib
// streams, inflated by the browser. Loaded by mesh-worker.ts, and by the page
// itself only where that worker cannot start; builtin-meshes.ts reads the
// small packs of kind 'text' with parseObj directly.

import { parseObj } from './mesh.ts';
import type { ParsedObj } from './mesh.ts';
import { decodeFaces } from './mesh-pack-faces.ts';
import { inflate } from './inflate.ts';

export async function unpackMesh(pack: Uint8Array, kind: 'text' | 'faces'): Promise<ParsedObj> {
  const raw = await inflate(pack);
  return kind === 'faces' ? decodeFaces(raw) : parseObj(new TextDecoder().decode(raw));
}
