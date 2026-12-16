// The notice a 2D show gets when it opens: the viewer is built for xLights'
// 3D layouts, and says what that means for a 2D one. It never blocks: it sits
// with the page's other notes (app.tsx) until "Got it", and once dismissed it
// does not show again for that show in this browser. The Status drawer keeps
// its own line about it either way (player.ts LAYOUT_2D_NOTE).
//
// A show is known by its models' xlIds, which xLights gives each model once
// and keeps through renames and moves. Nothing from the show is stored as it
// is: only a digest of each of a few of its ids, so the browser's storage
// holds no model name or id. A show counts as dismissed when any of its ids'
// digests was stored, so adding or removing models does not bring the notice
// back (removing every model whose digest was kept would). Models without an
// xlId (layouts older than xlIds) are known by their names, digested alike.
// Pure but for the storage passed in; test/layout-notice.test.ts.

import { readStored, writeStored } from './stored.ts';
import type { SettingsStore } from './stored.ts';

export const LAYOUT_2D_STORAGE_KEY = 'xlwv.layout2d.v1';

export const LAYOUT_2D_NOTICE =
  "This show is laid out in 2D. The viewer is built for xLights' 3D layouts. Your sequences play and the timing, colours and Send to lights are exact, but the view won't match xLights' 2D preview and the background image isn't shown yet.";

// How many of a show's ids are kept when it is dismissed, and how many digests
// the store holds at most (the oldest go first).
export const IDS_KEPT = 3;
export const MAX_DIGESTS = 300;

// 64-bit FNV-1a over the UTF-16 code units, as 16 hex digits. Not a secret:
// it keeps ids and names out of the store, and two shows' ids colliding is as
// likely as two random 64-bit numbers matching.
export function digest(text: string): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

// What a show's models are known by: each xlId, or for a model without one
// its name, in a fixed order (sorted), without repeats.
export function showIds(models: readonly { xlId: string; name: string }[]): string[] {
  const ids = new Set<string>();
  for (const m of models) ids.add(m.xlId !== '' ? `id:${m.xlId}` : `name:${m.name}`);
  return [...ids].sort();
}

// The digests kept, cleaned: hex strings of 16 digits, at most MAX_DIGESTS.
function cleanDigests(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((d): d is string => typeof d === 'string' && /^[0-9a-f]{16}$/.test(d)).slice(-MAX_DIGESTS);
}

export function loadDismissed(store: SettingsStore | undefined): string[] {
  return readStored(store, LAYOUT_2D_STORAGE_KEY, cleanDigests, () => []);
}

// Whether the notice shows for a show: a 2D layout with models, none of
// whose ids' digests was stored.
export function noticeDue(layout2d: boolean, ids: readonly string[], dismissed: readonly string[]): boolean {
  if (!layout2d || ids.length === 0) return false;
  const kept = new Set(dismissed);
  return !ids.some((id) => kept.has(digest(id)));
}

// The store after "Got it" on a show: the digests of its first IDS_KEPT ids
// added at the end, each once, the oldest dropped past MAX_DIGESTS.
export function withDismissed(dismissed: readonly string[], ids: readonly string[]): string[] {
  const add = ids.slice(0, IDS_KEPT).map(digest);
  const kept = dismissed.filter((d) => !add.includes(d));
  return [...kept, ...add].slice(-MAX_DIGESTS);
}

export function saveDismissed(store: SettingsStore | undefined, dismissed: readonly string[]): void {
  writeStored(store, LAYOUT_2D_STORAGE_KEY, dismissed, dismissed.length === 0);
}
