// A mesh pack (src/web/meshpacks, made by tools/mesh-packs.ts) read back to
// what parseObj makes of the .obj it was packed from. Both kinds are zlib
// streams, inflated by the browser. Runs in mesh-worker.ts for the large ones,
// and in the page for the small ones (builtin-meshes.ts) and where that worker
// cannot start (late-meshes.ts).

import { parseObj } from './mesh.ts';
import type { ParsedObj } from './mesh.ts';
import { decodeFaces } from './mesh-pack-faces.ts';
import { inflate } from './inflate.ts';

export async function unpackMesh(pack: Uint8Array, kind: 'text' | 'faces'): Promise<ParsedObj> {
  const raw = await inflate(pack);
  return kind === 'faces' ? decodeFaces(raw) : parseObj(new TextDecoder().decode(raw));
}
