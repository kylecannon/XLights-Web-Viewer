// A web worker that unpacks mesh packs (mesh-unpack.ts) for late-meshes.ts,
// which starts it for one show's meshes and ends it after the last: the
// Skull's head and jaw take about 80 ms, a stutter in the page's own thread.
// The arrays go back without a copy. Same origin, so the page's script-src
// 'self' covers it.

import { unpackMesh } from './mesh-unpack.ts';
import type { UnpackJob, UnpackReply } from './late-meshes.ts';

// The worker's global scope, as much of it as is used here (the project's
// types are the page's, which give self a window's postMessage).
interface Scope {
  onmessage: ((e: MessageEvent<UnpackJob>) => void) | null;
  postMessage(reply: UnpackReply, transfer?: Transferable[]): void;
}
const scope = self as unknown as Scope;

scope.onmessage = (e) => {
  const { id, kind, pack } = e.data;
  unpackMesh(pack, kind).then(
    (obj) => scope.postMessage({ id, obj }, [obj.positions.buffer, obj.normals.buffer, obj.uvs.buffer, obj.lines.buffer]),
    (err: unknown) => scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) }),
  );
};
