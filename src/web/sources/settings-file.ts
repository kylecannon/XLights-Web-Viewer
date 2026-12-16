// The settings file (../prop-settings.ts) in each kind of show folder: reading
// it when the show opens, and the target its saves go to.
//
//   dev server route   GET, and PATCH /__show/xlights-web-viewer.json with the
//                      props changed, which the server merges
//   picked folder      the handle, read again before each write and asked once
//                      for write access on the first save
//   made in the page   (the demo show) none: kept while it is open
//   anything else      (a dropped folder, loose or picked files) a download
//
// Imports no DOM-only globals at module level, so Node runs it.

import type { FetchLike } from './http.ts';
import type { ShowFolder, WritableDirectoryLike, WritableFileLike } from './folder.ts';
import { SETTINGS_FILE, SaveBlocked, SaveRefused } from '../prop-settings.ts';
import type { SaveTarget } from '../prop-settings.ts';

// The file's text, undefined when there is none, or null when there may be
// one that could not be read (the store then never writes over it). The show
// opens with the defaults either way. Read here once per opened folder: the
// dev server's folder lists its files once (http.ts showRouteFolder). Each
// save takes the file in again, past that list, so another tab's saves are
// seen: from the dev server's answer to its PATCH, or through a picked
// folder's handleReader.
export async function readSettingsText(folder: ShowFolder): Promise<string | undefined | null> {
  try {
    const f = await folder.file(SETTINGS_FILE);
    return f ? await (await f.blob()).text() : undefined;
  } catch {
    return null;
  }
}

// Whether two opened folders are the same show folder on disk: the dev
// server's, or one folder picked twice. Reopening it keeps the open settings
// while they have changes to save, so the file read anew never hides them.
export async function sameShowFolder(a: ShowFolder, b: ShowFolder): Promise<boolean> {
  if (a.kind === 'http' || b.kind === 'http') return a.kind === b.kind && a.routeBase !== undefined && a.routeBase === b.routeBase;
  if (!a.writable || !b.writable) return false;
  if (a.writable === b.writable) return true;
  try {
    return (await a.writable.isSameEntry?.(b.writable)) === true;
  } catch {
    return false;
  }
}

// Browsers let a keepalive request outlive the page only up to 64 KiB of body
// (all such requests in flight together); a little is left for headers.
export const KEEPALIVE_MAX_BYTES = 60 * 1024;

function keepsAlive(text: string): boolean {
  return new TextEncoder().encode(text).length <= KEEPALIVE_MAX_BYTES;
}

// PATCH to the dev server's route (tools/show-route.ts): the props this tab
// changed, which the server merges into the file as it is then. Answers with
// the file written. Small changes go as a keepalive request, so a save
// started as the page closes still lands. A file there that a save may not
// replace is SaveBlocked.
export function routePatcher(base: string, fetchFn: FetchLike = (u, i) => globalThis.fetch(u, i)): (changes: string) => Promise<string> {
  return async (changes) => {
    const res = await fetchFn(base + SETTINGS_FILE, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: changes,
      keepalive: keepsAlive(changes),
    });
    if (res.status === 409) {
      const why = (await res.text().catch(() => '')).trim();
      throw new SaveBlocked(why === 'other-version' ? 'other-version' : 'broken');
    }
    if (!res.ok) {
      const why = (await res.text().catch(() => '')).trim();
      throw new Error(`The dev server would not save ${SETTINGS_FILE} (HTTP ${res.status}${why !== '' ? `: ${why}` : ''}).`);
    }
    return res.text();
  };
}

function errorName(err: unknown): string {
  return typeof err === 'object' && err !== null ? String((err as { name?: unknown }).name ?? '') : '';
}

// The file as it is now in a picked folder, read before each save: undefined
// when there is none. Reading needs only the read access the folder was
// opened with. Throws when it cannot be read, and nothing is written.
export function handleReader(dir: WritableDirectoryLike): () => Promise<string | undefined> {
  return async () => {
    let file: WritableFileLike;
    try {
      file = await dir.getFileHandle(SETTINGS_FILE, { create: false });
    } catch (err) {
      if (errorName(err) === 'NotFoundError') return undefined;
      throw err;
    }
    return (await file.getFile()).text();
  };
}

// Writes through a picked folder's handle. The folder was opened for reading,
// so the first write asks for write access. Asked once: a refusal stands for
// the rest of the visit (SaveRefused 'denied', and the saver offers a download
// from then on). Browsers ask only from a click; asked from anywhere else the
// request throws, and SaveRefused 'needs-gesture' has the page put up a button
// that asks again.
export function handleWriter(dir: WritableDirectoryLike): (text: string) => Promise<void> {
  let granted = false;
  return async (text) => {
    if (!granted) {
      const mode = { mode: 'readwrite' as const };
      let state: PermissionState = (await dir.queryPermission?.(mode)) ?? 'granted';
      if (state === 'prompt' && dir.requestPermission) {
        try {
          state = await dir.requestPermission(mode);
        } catch (err) {
          if (errorName(err) === 'SecurityError' || errorName(err) === 'NotAllowedError') {
            throw new SaveRefused('needs-gesture', 'Saving to the show folder needs your permission.');
          }
          throw err;
        }
      }
      if (state !== 'granted') throw new SaveRefused('denied', 'Saving to the show folder was not allowed.');
      granted = true;
    }
    const file = await dir.getFileHandle(SETTINGS_FILE, { create: true });
    const w = await file.createWritable();
    try {
      await w.write(text);
      await w.close();
    } catch (err) {
      await w.abort?.().catch(() => {});
      throw err;
    }
  };
}

// Where this folder's saves go. A handle's write takes several steps, none of
// which finish once the page has gone, so it never survives an unload.
export function settingsTarget(folder: ShowFolder, fetchFn?: FetchLike): SaveTarget {
  if (folder.inMemory) return { kind: 'visit' };
  if (folder.kind === 'http' && folder.routeBase !== undefined) {
    return { kind: 'write', patch: routePatcher(folder.routeBase, fetchFn), survivesUnload: keepsAlive };
  }
  if (folder.writable) return { kind: 'write', read: handleReader(folder.writable), write: handleWriter(folder.writable) };
  // A dropped folder looks its files up again at each read, so the download
  // can take in what another tab saved there. Loose files are the ones
  // dropped or picked, as they were then: nothing to read again.
  if (folder.kind === 'directory' || folder.kind === 'entry') {
    return {
      kind: 'download',
      read: async () => {
        const f = await folder.file(SETTINGS_FILE);
        return f ? (await f.blob()).text() : undefined;
      },
    };
  }
  return { kind: 'download' };
}
