// A show folder, read lazily: one directory listing or one file at a time,
// never the whole tree up front. Four ways in, one interface:
//   directoryHandleFolder  a FileSystemDirectoryHandle (showDirectoryPicker, or a
//                          folder dropped where getAsFileSystemHandle exists)
//   directoryEntryFolder   a FileSystemDirectoryEntry (webkitGetAsEntry on drop)
//   filesFolder            plain File objects (<input type=file multiple>, a drop
//                          of loose files, or <input webkitdirectory>)
//   showRouteFolder        the dev server's /__show/ route (./http.ts)
//   memoryFolder           files made in the page (the demo show), by path
// The catalogue, the song and mesh lookups and the resolver sit on top of it
// (./catalogue.ts). Imports no DOM-only globals at module level, so Node runs it.

import type { RandomAccess } from '../../core/fseq.ts';
import { browserFileAccess } from '../../core/fseq.ts';

// Folders below the root the walk enters at most: root/a/b/c/d/file is seen,
// one level deeper is not (the same rule as tools/show-route.ts listShow).
export const MAX_DEPTH = 4;

// Folders the walk never enters, compared without case: xLights' own backups
// and render cache. Names starting with '.' (folders and files) are skipped too.
const SKIP_DIRS = new Set(['backup', 'rendercache']);

export interface FolderEntry {
  name: string;
  kind: 'file' | 'directory';
}

// One file of the show folder. Nothing is read until access() or blob() is used.
export interface SourceFile {
  path: string; // relative to the show root, '/'-separated
  name: string;
  size: number;
  // When it was last written, in ms since the epoch, when the source says
  // (File.lastModified, or the dev server's index); src/web/sources/watch.ts
  // compares it.
  modified?: number;
  // Random reads: File.slice, or HTTP ranges fetched readAheadBytes at a time
  // (http.ts DEFAULT_CHUNK_BYTES when not given; files ignore it).
  access(readAheadBytes?: number): RandomAccess;
  blob(): Promise<Blob>; // the whole file
}

export interface ShowFolder {
  name: string; // the folder's own name, '' when unknown
  kind: 'directory' | 'entry' | 'files' | 'http';
  // Set only for a folder chosen with the folder picker: its handle, through
  // which the settings file is written (settings-file.ts). A dropped folder has
  // none; the person is offered the file as a download instead.
  writable?: WritableDirectoryLike;
  // The dev server's show route ('/__show/'), for the http kind only.
  routeBase?: string;
  // The entries of a folder ('' is the root), or undefined when there is none.
  list(dir: string): Promise<FolderEntry[] | undefined>;
  // The file at exactly this path (case as given), or undefined.
  file(path: string): Promise<SourceFile | undefined>;
  // For a folder that lists its files once and keeps the list (the http kind):
  // the same folder with that list read again, so a file rendered again since
  // has its size now. The others read each file as it is when asked.
  fresh?(): ShowFolder;
  // For the same kind of folder: its files changed on disk (the dev server
  // said so), so the list is read again at the next look. Files already
  // handed out keep the size they had.
  forget?(): void;
}

// A file the walk found. Only names: no file is opened.
export interface WalkedFile {
  path: string;
  name: string;
  dir: string; // '' for the root
  depth: number; // folders below the root
}

// ------------------------------------------------------------------ paths

// The segments of a relative path ('/' or '\' separated), or undefined when it
// climbs out of the folder.
export function splitPath(p: string): string[] | undefined {
  const parts = p.replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.');
  if (parts.some((s) => s === '..')) return undefined;
  return parts;
}

export function joinPath(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`;
}

export function baseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1];
}

export function dirName(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

// Names compare as xLights' FixFile compares on a case-insensitive file system,
// and macOS's decomposed names equal the composed ones an XML file holds.
export function nameKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

export function skipName(name: string, kind: 'file' | 'directory'): boolean {
  if (name.startsWith('.')) return true;
  return kind === 'directory' && SKIP_DIRS.has(name.toLowerCase());
}

function fileFromBlob(path: string, blob: Blob): SourceFile {
  return {
    path,
    name: baseName(path),
    size: blob.size,
    modified: typeof File !== 'undefined' && blob instanceof File ? blob.lastModified : undefined,
    access: () => browserFileAccess(blob),
    blob: async () => blob,
  };
}

// ------------------------------------------------------------------ walk and lookup

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// Every file at most MAX_DEPTH folders below the root, skipping Backup,
// RenderCache and dot-names, sorted by path. Lists folders, opens no file.
// The root failing to list is an error; a subfolder failing is skipped.
export async function walkFolder(folder: ShowFolder, concurrency = 8): Promise<WalkedFile[]> {
  const out: WalkedFile[] = [];
  let level: string[] = [''];
  for (let depth = 0; level.length > 0; depth++) {
    const nextLevel: string[] = [];
    await pool(level, concurrency, async (dir) => {
      // A folder that cannot be listed (no permission) is passed over, not fatal.
      const listing = folder.list(dir);
      const entries = (await (depth === 0 ? listing : listing.catch(() => undefined))) ?? [];
      for (const e of entries) {
        if (skipName(e.name, e.kind)) continue;
        const path = joinPath(dir, e.name);
        if (e.kind === 'file') out.push({ path, name: e.name, dir, depth });
        else if (depth < MAX_DEPTH) nextLevel.push(path);
      }
    });
    level = nextLevel;
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

// The file at a path relative to the root, matching each segment exactly first
// and then without case. Lists only the folders along the path.
export async function findFile(folder: ShowFolder, path: string): Promise<SourceFile | undefined> {
  const parts = splitPath(path);
  if (!parts || parts.length === 0) return undefined;
  const exact = await folder.file(parts.join('/'));
  if (exact) return exact;
  let dir = '';
  for (let i = 0; i < parts.length; i++) {
    const entries = await folder.list(dir);
    if (!entries) return undefined;
    const kind = i === parts.length - 1 ? 'file' : 'directory';
    const want = nameKey(parts[i]);
    const hit = entries.find((e) => e.kind === kind && e.name === parts[i]) ?? entries.find((e) => e.kind === kind && nameKey(e.name) === want);
    if (!hit) return undefined;
    dir = joinPath(dir, hit.name);
  }
  return folder.file(dir);
}

// ------------------------------------------------------------------ FileSystemDirectoryHandle

// The parts of the File System Access API used here (Chrome, Edge). Declared
// here because the DOM lib this project checks against lacks the async
// iterators and the Chromium-only entry points.
export interface FileHandleLike {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
}

export interface DirectoryHandleLike {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<FileHandleLike | DirectoryHandleLike>;
  getDirectoryHandle(name: string): Promise<DirectoryHandleLike>;
  getFileHandle(name: string): Promise<FileHandleLike>;
}

// The writing half of a FileSystemDirectoryHandle, for the one file the viewer
// writes, which it reads back before each write. Permission calls are
// optional: a handle without them may write.
export interface WritableFileLike {
  getFile(): Promise<Blob>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }>;
}

export interface WritableDirectoryLike {
  queryPermission?(descriptor: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(descriptor: { mode: 'readwrite' }): Promise<PermissionState>;
  getFileHandle(name: string, options: { create: boolean }): Promise<WritableFileLike>;
  isSameEntry?(other: WritableDirectoryLike): Promise<boolean>;
}

export function directoryHandleFolder(root: DirectoryHandleLike): ShowFolder {
  const dirs = new Map<string, Promise<DirectoryHandleLike | undefined>>([['', Promise.resolve(root)]]);
  const dirAt = (path: string): Promise<DirectoryHandleLike | undefined> => {
    const hit = dirs.get(path);
    if (hit) return hit;
    const p = (async () => {
      const parent = await dirAt(dirName(path));
      if (!parent) return undefined;
      try {
        return await parent.getDirectoryHandle(baseName(path));
      } catch {
        return undefined; // NotFoundError, TypeMismatchError
      }
    })();
    dirs.set(path, p);
    return p;
  };
  return {
    name: root.name,
    kind: 'directory',
    async list(dir) {
      const parts = splitPath(dir);
      if (!parts) return undefined;
      const h = await dirAt(parts.join('/'));
      if (!h) return undefined;
      const out: FolderEntry[] = [];
      for await (const e of h.values()) out.push({ name: e.name, kind: e.kind === 'directory' ? 'directory' : 'file' });
      return out;
    },
    async file(path) {
      const parts = splitPath(path);
      if (!parts || parts.length === 0) return undefined;
      const rel = parts.join('/');
      const dir = await dirAt(dirName(rel));
      if (!dir) return undefined;
      try {
        const fh = await dir.getFileHandle(baseName(rel));
        return fileFromBlob(rel, await fh.getFile());
      } catch {
        return undefined;
      }
    },
  };
}

// ------------------------------------------------------------------ FileSystemDirectoryEntry

// The parts of the File and Directory Entries API (webkitGetAsEntry) used here.
export interface EntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
}

export interface FileEntryLike extends EntryLike {
  file(ok: (f: File) => void, err?: (e: unknown) => void): void;
}

export interface DirectoryEntryLike extends EntryLike {
  createReader(): { readEntries(ok: (entries: EntryLike[]) => void, err?: (e: unknown) => void): void };
}

// All of a directory's entries: readEntries hands them out in batches and
// signals the end with an empty one.
async function readAllEntries(dir: DirectoryEntryLike): Promise<EntryLike[]> {
  const reader = dir.createReader();
  const out: EntryLike[] = [];
  for (;;) {
    const batch = await new Promise<EntryLike[]>((ok, err) => reader.readEntries(ok, err));
    if (batch.length === 0) return out;
    out.push(...batch);
  }
}

export function directoryEntryFolder(root: DirectoryEntryLike): ShowFolder {
  const listings = new Map<string, Promise<Map<string, EntryLike> | undefined>>();
  const listing = (path: string): Promise<Map<string, EntryLike> | undefined> => {
    const hit = listings.get(path);
    if (hit) return hit;
    const p = (async () => {
      let dir: EntryLike | undefined = root;
      if (path !== '') {
        const parent = await listing(dirName(path));
        dir = parent?.get(baseName(path));
      }
      if (!dir || !dir.isDirectory) return undefined;
      const m = new Map<string, EntryLike>();
      for (const e of await readAllEntries(dir as DirectoryEntryLike)) m.set(e.name, e);
      return m;
    })();
    p.catch(() => listings.delete(path));
    listings.set(path, p);
    return p;
  };
  return {
    name: root.name,
    kind: 'entry',
    async list(dir) {
      const parts = splitPath(dir);
      if (!parts) return undefined;
      const m = await listing(parts.join('/'));
      if (!m) return undefined;
      return [...m.values()].map((e) => ({ name: e.name, kind: e.isDirectory ? ('directory' as const) : ('file' as const) }));
    },
    async file(path) {
      const parts = splitPath(path);
      if (!parts || parts.length === 0) return undefined;
      const rel = parts.join('/');
      const m = await listing(dirName(rel));
      const e = m?.get(baseName(rel));
      if (!e || !e.isFile) return undefined;
      const f = await new Promise<File>((ok, err) => (e as FileEntryLike).file(ok, err));
      return fileFromBlob(rel, f);
    },
  };
}

// ------------------------------------------------------------------ plain files

// Files picked or dropped one by one. A file with a webkitRelativePath
// (<input webkitdirectory>) keeps its folders, less the picked folder's own
// name; anything else sits in the root.
export function filesFolder(files: ArrayLike<File>): ShowFolder {
  const list = Array.from(files);
  const rel = list.map((f) => (f as File & { webkitRelativePath?: string }).webkitRelativePath ?? '');
  let rootName = '';
  const firsts = new Set(rel.map((r) => (r.includes('/') ? r.slice(0, r.indexOf('/')) : '')));
  if (firsts.size === 1 && !firsts.has('')) rootName = [...firsts][0];
  const byPath = new Map<string, File>();
  const dirs = new Map<string, Map<string, FolderEntry>>([['', new Map()]]);
  list.forEach((f, i) => {
    const r = rootName !== '' ? rel[i].slice(rootName.length + 1) : f.name;
    const parts = splitPath(r);
    if (!parts || parts.length === 0) return;
    const path = parts.join('/');
    byPath.set(path, f);
    let dir = '';
    for (let k = 0; k < parts.length; k++) {
      const kind = k === parts.length - 1 ? 'file' : 'directory';
      let m = dirs.get(dir);
      if (!m) dirs.set(dir, (m = new Map()));
      m.set(parts[k], { name: parts[k], kind });
      dir = joinPath(dir, parts[k]);
    }
  });
  return {
    name: rootName,
    kind: 'files',
    async list(dir) {
      const parts = splitPath(dir);
      const m = parts && dirs.get(parts.join('/'));
      return m ? [...m.values()] : undefined;
    },
    async file(path) {
      const parts = splitPath(path);
      if (!parts) return undefined;
      const p = parts.join('/');
      const f = byPath.get(p);
      return f ? fileFromBlob(p, f) : undefined;
    },
  };
}

// ------------------------------------------------------------------ in memory

// Files made in the page, by '/'-separated path. The 'files' kind, so it opens
// as picked files do: not watched, not sent to the lights, and Try again
// repeats the open. Unlike picked files it has a writable that puts what is
// written back into the same map, so the settings file saves (and reads back)
// for the rest of the visit.
export function memoryFolder(name: string, files: Map<string, Blob>): ShowFolder {
  const notFound = (path: string): Error => Object.assign(new Error(`${path} is not in ${name}`), { name: 'NotFoundError' });
  const writable: WritableDirectoryLike = {
    async getFileHandle(fileName, { create }) {
      if (!files.has(fileName)) {
        if (!create) throw notFound(fileName);
        files.set(fileName, new Blob([]));
      }
      return {
        getFile: async () => files.get(fileName) ?? new Blob([]),
        createWritable: async () => {
          let parts: string[] = [];
          return {
            write: async (data: string) => {
              parts.push(data);
            },
            close: async () => {
              files.set(fileName, new Blob(parts));
            },
            abort: async () => {
              parts = [];
            },
          };
        },
      };
    },
  };
  return {
    name,
    kind: 'files',
    writable,
    async list(dir) {
      const parts = splitPath(dir);
      if (!parts) return undefined;
      const prefix = parts.length > 0 ? `${parts.join('/')}/` : '';
      const out = new Map<string, FolderEntry>();
      for (const key of files.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length).split('/');
        out.set(rest[0], { name: rest[0], kind: rest.length > 1 ? 'directory' : 'file' });
      }
      return out.size > 0 || parts.length === 0 ? [...out.values()] : undefined;
    },
    async file(path) {
      const parts = splitPath(path);
      if (!parts || parts.length === 0) return undefined;
      const p = parts.join('/');
      const b = files.get(p);
      return b ? fileFromBlob(p, b) : undefined;
    },
  };
}
