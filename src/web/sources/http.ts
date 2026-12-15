// The dev server's show route (tools/show-route.ts) as a ShowFolder, and
// random access over HTTP byte ranges, so a 130 MB sequence is read a block at
// a time instead of downloaded whole.

import type { RandomAccess } from '../../core/fseq.ts';
import type { FolderEntry, ShowFolder, SourceFile } from './folder.ts';
import { baseName, joinPath, splitPath } from './folder.ts';

// The subset of fetch used here; tests pass their own.
export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; keepalive?: boolean; cache?: RequestCache },
) => Promise<Response>;

export const SHOW_ROUTE = '/__show/';

// Reads are served from aligned chunks of this size, so a read pulls in the
// bytes after it (the read-ahead) and the next frames' block is already here.
export const DEFAULT_CHUNK_BYTES = 256 * 1024;
const DEFAULT_MAX_CHUNKS = 16;

export interface HttpAccessOptions {
  fetch?: FetchLike;
  chunkBytes?: number;
  maxChunks?: number; // chunks kept; the least recently used go first
}

function defaultFetch(): FetchLike {
  return (url, init) => globalThis.fetch(url, init);
}

// RandomAccess over a URL that answers single byte ranges with 206. A server
// that answers 200 (ignores the range) is refused rather than downloaded whole.
export function httpAccess(url: string, size: number, options: HttpAccessOptions = {}): RandomAccess {
  const fetchFn = options.fetch ?? defaultFetch();
  const chunk = Math.max(1, options.chunkBytes ?? DEFAULT_CHUNK_BYTES);
  const maxChunks = Math.max(1, options.maxChunks ?? DEFAULT_MAX_CHUNKS);
  const chunks = new Map<number, Promise<Uint8Array>>();

  async function fetchRange(start: number, end: number): Promise<Uint8Array> {
    const res = await fetchFn(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
    if (res.status !== 206) {
      const why =
        res.status === 200
          ? 'the server ignored the byte range (it would send the whole file)'
          : res.status === 404
            ? 'the file is gone'
            : `HTTP ${res.status}`;
      // Free the connection without reading a body we refuse.
      res.body?.cancel().catch(() => {});
      throw new Error(`Reading ${baseName(decodeURIComponent(url))} failed: ${why}.`);
    }
    const cr = res.headers.get('Content-Range');
    const m = cr ? /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(cr.trim()) : null;
    if (m && Number(m[1]) !== start) throw new Error(`Reading ${url} failed: asked for byte ${start}, got ${m[1]}.`);
    const body = new Uint8Array(await res.arrayBuffer());
    if (body.length !== end - start) throw new Error(`Reading ${url} failed: ${body.length} of ${end - start} bytes arrived.`);
    return body;
  }

  // Fetches chunks first..last as one range and files each under its index.
  function load(first: number, last: number): void {
    const start = first * chunk;
    const end = Math.min(size, (last + 1) * chunk);
    const run = fetchRange(start, end);
    for (let c = first; c <= last; c++) {
      const from = c * chunk - start;
      const p = run.then((b) => b.subarray(from, Math.min(b.length, from + chunk)));
      p.catch(() => {
        if (chunks.get(c) === p) chunks.delete(c);
      });
      chunks.set(c, p);
    }
  }

  function evict(keepFrom: number, keepTo: number): void {
    for (const c of chunks.keys()) {
      if (chunks.size <= maxChunks) return;
      if (c >= keepFrom && c <= keepTo) continue;
      chunks.delete(c);
    }
  }

  return {
    size,
    async read(offset: number, length: number): Promise<Uint8Array> {
      const end = Math.min(size, offset + Math.max(0, length));
      if (offset < 0 || end <= offset) return new Uint8Array(0);
      const first = Math.floor(offset / chunk);
      const last = Math.floor((end - 1) / chunk);
      let missingFrom = -1;
      for (let c = first; c <= last + 1; c++) {
        const have = c <= last && chunks.has(c);
        if (c <= last && !have) {
          if (missingFrom < 0) missingFrom = c;
        } else if (missingFrom >= 0) {
          load(missingFrom, c - 1);
          missingFrom = -1;
        }
        if (have) {
          // Most recently used goes to the back of the map.
          const p = chunks.get(c) as Promise<Uint8Array>;
          chunks.delete(c);
          chunks.set(c, p);
        }
      }
      const parts: Promise<Uint8Array>[] = [];
      for (let c = first; c <= last; c++) parts.push(chunks.get(c) as Promise<Uint8Array>);
      evict(first, last);
      const got = await Promise.all(parts);
      if (got.length === 1) {
        const from = offset - first * chunk;
        return got[0].slice(from, from + (end - offset));
      }
      const out = new Uint8Array(end - offset);
      let pos = 0;
      got.forEach((b, i) => {
        const c = first + i;
        const from = c === first ? offset - c * chunk : 0;
        const to = Math.min(b.length, end - c * chunk);
        out.set(b.subarray(from, to), pos);
        pos += to - from;
      });
      return out;
    },
  };
}

// ------------------------------------------------------------------ the show route

interface IndexFile {
  path: string;
  size: number;
  mtime: number;
}

function encodePath(p: string): string {
  return p.split('/').map(encodeURIComponent).join('/');
}

// The show route's folder. The index (__index.json, which the server builds
// with the same skip rules and depth as walkFolder) is fetched on first use.
export function showRouteFolder(base: string = SHOW_ROUTE, options: HttpAccessOptions = {}): ShowFolder {
  const fetchFn = options.fetch ?? defaultFetch();
  const root = base.endsWith('/') ? base : `${base}/`;
  let index: Promise<{ files: Map<string, IndexFile>; dirs: Map<string, Map<string, FolderEntry>> }> | undefined;
  const getIndex = (): NonNullable<typeof index> => {
    if (index) return index;
    index = (async () => {
      const res = await fetchFn(`${root}__index.json`);
      if (!res.ok) throw new Error(`The dev server would not list the show folder (HTTP ${res.status}).`);
      const body = (await res.json()) as { files?: IndexFile[] };
      const files = new Map<string, IndexFile>();
      const dirs = new Map<string, Map<string, FolderEntry>>([['', new Map()]]);
      for (const f of body.files ?? []) {
        const parts = splitPath(f.path);
        if (!parts || parts.length === 0) continue;
        const path = parts.join('/');
        files.set(path, { path, size: f.size, mtime: f.mtime });
        let dir = '';
        parts.forEach((name, k) => {
          let m = dirs.get(dir);
          if (!m) dirs.set(dir, (m = new Map()));
          m.set(name, { name, kind: k === parts.length - 1 ? 'file' : 'directory' });
          dir = joinPath(dir, name);
        });
      }
      return { files, dirs };
    })();
    index.catch(() => {
      index = undefined;
    });
    return index;
  };
  return {
    name: '',
    kind: 'http',
    routeBase: root,
    fresh: () => showRouteFolder(base, options),
    forget: () => {
      index = undefined;
    },
    async list(dir) {
      const parts = splitPath(dir);
      if (!parts) return undefined;
      const m = (await getIndex()).dirs.get(parts.join('/'));
      return m ? [...m.values()] : undefined;
    },
    async file(path): Promise<SourceFile | undefined> {
      const parts = splitPath(path);
      if (!parts) return undefined;
      const entry = (await getIndex()).files.get(parts.join('/'));
      if (!entry) return undefined;
      const url = root + encodePath(entry.path);
      return {
        path: entry.path,
        name: baseName(entry.path),
        size: entry.size,
        modified: entry.mtime,
        access: (readAheadBytes) => httpAccess(url, entry.size, { ...options, chunkBytes: readAheadBytes ?? options.chunkBytes }),
        blob: async () => {
          const res = await fetchFn(url);
          if (!res.ok) throw new Error(`Reading ${entry.path} failed: HTTP ${res.status}.`);
          return res.blob();
        },
      };
    },
  };
}

// The show folder the dev server was started with (XLWV_SHOW), or undefined
// when it has none or this page is not served by it.
export async function openShowRoute(base: string = SHOW_ROUTE, options: HttpAccessOptions = {}): Promise<ShowFolder | undefined> {
  const fetchFn = options.fetch ?? defaultFetch();
  const root = base.endsWith('/') ? base : `${base}/`;
  let res: Response;
  try {
    res = await fetchFn(`${root}__info.json`);
  } catch {
    return undefined;
  }
  if (!res.ok) return undefined;
  let info: { available?: boolean };
  try {
    info = (await res.json()) as { available?: boolean };
  } catch {
    return undefined; // an HTML fallback page, not the route
  }
  return info.available === true ? showRouteFolder(root, options) : undefined;
}
