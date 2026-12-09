// Vite plugin: the show folder named by XLWV_SHOW, read only, under /__show/
// on the dev and preview servers. The page opens the show the server was
// started with from here, and browser tests drive the real folder without a
// native file picker.
//
//   GET /__show/__info.json   {"available":true} or {"available":false}
//   GET /__show/__index.json  {"files":[{"path","size","mtime"}]}, every file
//                             at most 4 folders below the root, leaving out
//                             Backup/, RenderCache/ and anything whose name
//                             starts with "."
//   GET /__show/<path>        the file, with single byte ranges (206)
//
// GET and HEAD only. A path that leaves the folder, directly or through a
// symlink, is 403; directories are 404 (no listings). With XLWV_SHOW unset,
// everything under /__show/ except __info.json is 404. Runs under Node's type
// stripping too (test/show-route.test.ts), so it imports only node: modules.

import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

export const SHOW_PREFIX = '/__show/';
export const INDEX_MAX_DEPTH = 4;
const SKIP_DIRS = new Set(['Backup', 'RenderCache']);

const CONTENT_TYPES: Record<string, string> = {
  '.xml': 'application/xml; charset=utf-8',
  '.xsq': 'application/xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.obj': 'text/plain; charset=utf-8',
  '.mtl': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
};

export type Next = (err?: unknown) => void;
export type ShowMiddleware = (req: IncomingMessage, res: ServerResponse, next: Next) => void;

export interface IndexEntry {
  path: string; // relative to the show folder, "/"-separated
  size: number; // bytes
  mtime: number; // ms since the epoch
}

function sendText(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function sendJson(req: IncomingMessage, res: ServerResponse, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function isInside(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

// Every file at most INDEX_MAX_DEPTH folders below root. Symlinks are listed
// only when they lead to a file inside root; linked folders are not entered.
export async function listShow(root: string): Promise<IndexEntry[]> {
  const out: IndexEntry[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || depth >= INDEX_MAX_DEPTH) continue;
        await walk(abs, depth + 1);
        continue;
      }
      let target = abs;
      if (e.isSymbolicLink()) {
        try {
          target = await fs.promises.realpath(abs);
        } catch {
          continue;
        }
        if (!isInside(target, root)) continue;
      } else if (!e.isFile()) {
        continue;
      }
      let st: fs.Stats;
      try {
        st = await fs.promises.stat(target);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      out.push({ path: path.relative(root, abs).split(path.sep).join('/'), size: st.size, mtime: Math.floor(st.mtimeMs) });
    }
  }
  await walk(root, 0);
  return out;
}

// The file a request names, or the status to answer with.
async function resolveFile(root: string, rel: string): Promise<string | number> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return 400;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return 400;
  const target = path.resolve(root, decoded);
  if (!isInside(target, root)) return 403;
  let real: string;
  try {
    real = await fs.promises.realpath(target);
  } catch {
    return 404;
  }
  if (!isInside(real, root)) return 403;
  const st = await fs.promises.stat(real);
  if (!st.isFile()) return 404;
  return real;
}

async function sendFile(req: IncomingMessage, res: ServerResponse, file: string): Promise<void> {
  const size = (await fs.promises.stat(file)).size;
  res.setHeader('Content-Type', CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-cache');
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = req.headers.range;
  if (range !== undefined) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') {
        start = Math.max(0, size - parseInt(m[2], 10));
      } else {
        start = parseInt(m[1], 10);
        if (m[2] !== '') end = Math.min(end, parseInt(m[2], 10));
      }
      if (start > end || start >= size) {
        res.setHeader('Content-Range', `bytes */${size}`);
        sendText(res, 416, 'range not satisfiable\n');
        return;
      }
      status = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    }
  }
  res.setHeader('Content-Length', size === 0 ? 0 : end - start + 1);
  res.writeHead(status);
  if (req.method === 'HEAD' || size === 0) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

// Connect-style middleware for /__show/. showDir undefined or empty: the show
// is unavailable. It matches the prefix itself, so mount it without a path.
export function createShowMiddleware(showDir: string | undefined): ShowMiddleware {
  let root: string | undefined;
  if (showDir) {
    try {
      root = fs.realpathSync(showDir);
    } catch {
      throw new Error('XLWV_SHOW names a folder that does not exist');
    }
    if (!fs.statSync(root).isDirectory()) throw new Error('XLWV_SHOW names a file, not a folder');
  }
  return (req, res, next) => {
    const url = req.url ?? '/';
    const q = url.search(/[?#]/);
    const urlPath = q < 0 ? url : url.slice(0, q);
    if (urlPath !== '/__show' && !urlPath.startsWith(SHOW_PREFIX)) {
      next();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendText(res, 405, 'method not allowed\n');
      return;
    }
    const rel = urlPath.slice(SHOW_PREFIX.length);
    if (rel === '__info.json') {
      sendJson(req, res, { available: root !== undefined });
      return;
    }
    if (root === undefined) {
      sendText(res, 404, 'not found\n');
      return;
    }
    const showRoot = root;
    const handle = async (): Promise<void> => {
      if (rel === '__index.json') {
        sendJson(req, res, { files: await listShow(showRoot) });
        return;
      }
      const file = await resolveFile(showRoot, rel);
      if (typeof file === 'number') {
        const text: Record<number, string> = { 400: 'bad request\n', 403: 'forbidden\n', 404: 'not found\n' };
        sendText(res, file, text[file] ?? 'error\n');
        return;
      }
      await sendFile(req, res, file);
    };
    handle().catch(() => {
      if (res.headersSent) res.destroy();
      else sendText(res, 500, 'server error\n');
    });
  };
}

// The plugin, for both `vite` (dev) and `vite preview`; `vite build` never
// touches the folder. Registered directly, so it runs before Vite's own
// middlewares and the HTML fallback.
export function showRoute(showDir: string | undefined): Plugin {
  return {
    name: 'xlwv-show-route',
    configureServer(server) {
      server.middlewares.use(createShowMiddleware(showDir));
    },
    configurePreviewServer(server) {
      server.middlewares.use(createShowMiddleware(showDir));
    },
  };
}
