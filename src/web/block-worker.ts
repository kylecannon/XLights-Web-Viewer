// A web worker that decodes a sequence's blocks for block-queue.ts, one at a
// time, with the page's own decoder (zstd.ts), so a block gives the same bytes
// or the same error either way. The bytes go back without a copy. Same origin,
// so the page's script-src 'self' covers it.

import type { BlockJob, BlockReply } from './block-queue.ts';
import { zstdBlockDecoder } from './zstd.ts';

// The worker's global scope, as much of it as is used here (the project's
// types are the page's, which give self a window's postMessage).
interface Scope {
  onmessage: ((e: MessageEvent<BlockJob>) => void) | null;
  onmessageerror: (() => void) | null;
  postMessage(reply: BlockReply, transfer?: Transferable[]): void;
}
const scope = self as unknown as Scope;

scope.onmessage = async (e) => {
  const { compressed, rawSize, kind } = e.data;
  try {
    const bytes = await zstdBlockDecoder(compressed, rawSize, kind);
    scope.postMessage({ bytes }, [bytes.buffer]);
  } catch (err) {
    scope.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};
// A block that arrives unreadable (no memory for it) is thrown out of the
// worker, which the page sees as its end: it decodes that block itself, and
// every one after it.
scope.onmessageerror = () => {
  throw new Error('a block could not be read');
};
scope.postMessage('ready');
