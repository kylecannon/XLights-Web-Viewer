// The settings file (../prop-settings.ts) in each kind of show folder: reading
// it when the show opens, and the target its saves go to.
//
//   dev server route   GET and PUT /__show/xlights-web-viewer.json
//   picked folder      the handle, asked once for write access on the first save
//   anything else      (a dropped folder, loose or picked files) a download
//
// Imports no DOM-only globals at module level, so Node runs it.

import type { FetchLike } from './http.ts';
import type { ShowFolder, WritableDirectoryLike } from './folder.ts';
import { SETTINGS_FILE, SaveRefused } from '../prop-settings.ts';
import type { SaveTarget } from '../prop-settings.ts';

// The file's text, undefined when there is none, or null when there may be
// one that could not be read (the store then never writes over it). The show
// opens with the defaults either way. Read once per opened folder: the dev
// server's folder lists its files once (http.ts showRouteFolder), so a file
// saved since is seen by the next open, which makes a new folder.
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

// PUT to the dev server's route. A small file goes as a keepalive request, so
// a save started as the page closes still lands.
export function routeWriter(base: string, fetchFn: FetchLike = (u, i) => globalThis.fetch(u, i)): (text: string) => Promise<void> {
  return async (text) => {
    const res = await fetchFn(base + SETTINGS_FILE, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: text,
      keepalive: keepsAlive(text),
    });
    if (!res.ok) {
      const why = (await res.text().catch(() => '')).trim();
      throw new Error(`The dev server would not save ${SETTINGS_FILE} (HTTP ${res.status}${why !== '' ? `: ${why}` : ''}).`);
    }
  };
}

function errorName(err: unknown): string {
  return typeof err === 'object' && err !== null ? String((err as { name?: unknown }).name ?? '') : '';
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
  if (folder.kind === 'http' && folder.routeBase !== undefined) {
    return { kind: 'write', write: routeWriter(folder.routeBase, fetchFn), survivesUnload: keepsAlive };
  }
  if (folder.writable) return { kind: 'write', write: handleWriter(folder.writable) };
  return { kind: 'download' };
}
