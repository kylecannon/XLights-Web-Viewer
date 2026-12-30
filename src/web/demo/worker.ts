// A web worker making part of the demo show (index.ts starts a few of them):
// blocks of the sequence, the yard's files with the cameras fitted, or the
// pictures, each of which would hold the page up for about 300 ms. The work and
// the messages are build.ts jobRunner's; this file only wires it to the
// worker's scope. Same origin, so the page's script-src 'self' covers it (with no
// worker-src the policy falls back to script-src).

import { jobRunner } from './build.ts';
import type { WorkerJob, WorkerReply } from './plan.ts';

// The worker's global scope, as much of it as is used here (the project's
// types are the page's, which give self a window's postMessage).
interface Scope {
  onmessage: ((e: MessageEvent<WorkerJob>) => void) | null;
  postMessage(reply: WorkerReply, transfer?: Transferable[]): void;
}
const scope = self as unknown as Scope;

const run = jobRunner();
scope.onmessage = (e) => {
  void run(e.data, (reply, transfer) => scope.postMessage(reply, transfer ?? []));
};
