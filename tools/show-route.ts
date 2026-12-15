// Vite plugin: the show folder named by XLWV_SHOW, read only, under /__show/
// on the dev and preview servers. The page opens the show the server was
// started with from here, and browser tests drive the real folder without a
// native file picker.
//
//   GET /__show/__info.json   {"available":true} or {"available":false}
//   GET /__show/__index.json  {"files":[{"path","size","mtime"}]}, every file
//                             at most 4 folders below the root, leaving out
//                             Backup/, RenderCache/, anything whose name
//                             starts with "." and folders it cannot read
//   GET /__show/<path>        the file, with single byte ranges (206), sent
//                             with a sandboxing CSP and nosniff
//
//   PATCH /__show/xlights-web-viewer.json
//                             the viewer's settings file (src/web/prop-settings.ts):
//                             {"props":{"<xlId>": entry or null}}, the props a
//                             tab changed, merged into the file as it is then
//                             (an entry replaces the prop's, null removes it;
//                             everything else is kept), written to a temporary
//                             file in the root and renamed over the old one;
//                             200 with the file written. One at a time, so two
//                             tabs saving at once each keep the other's props.
//
// GET and HEAD read; PATCH writes that one file at the root and nothing else:
// a PATCH to any other path, however spelled, is 403, and so is one from
// another site (an Origin that is not this server) or over a settings file
// that is a symlink or folder. Too large (the request or the file it makes) is
// 413, a request that is not of that shape 400, and a file there that this
// viewer could not read or of another version 409 ("broken" or
// "other-version"), left as it is. Other methods are 405. A path that leaves the folder, directly or through a
// symlink, is 403; directories are 404 (no listings). With XLWV_SHOW unset,
// everything under /__show/ except __info.json is 404.
//
// The dev server (not preview) also watches the folder (watchShow) and tells
// the page over Vite's HMR websocket, as the custom event SHOW_FILES_EVENT,
// which files are being written and which have settled, so the page can
// reload the sequence open in it. Nothing else is sent; the page is never
// reloaded by Vite for it.
//
// Runs under Node's type stripping too (test/show-route.test.ts), so it
// imports only node: modules and src/web/sources/watch.ts, which imports
// nothing at run time.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { SETTLE_MS, SHOW_FILES_EVENT, Settler } from '../src/web/sources/watch.ts';
import type { ShowFilesMessage, Stamp } from '../src/web/sources/watch.ts';

export const SHOW_PREFIX = '/__show/';
export const INDEX_MAX_DEPTH = 4;
// src/web/prop-settings.ts SETTINGS_FILE; test/show-route.test.ts checks they agree.
export const SETTINGS_FILE = 'xlights-web-viewer.json';
export const SETTINGS_MAX_BYTES = 4 * 1024 * 1024;
// src/web/prop-settings.ts SETTINGS_VERSION, checked the same way.
export const SETTINGS_VERSION = 1;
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
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (err) {
      // The root failing to list is an error; a folder below it that cannot be
      // read (no permission, or removed meanwhile) is passed over, as the
      // page's own walk does (src/web/sources/folder.ts walkFolder).
      if (depth === 0) throw err;
      return;
    }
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
  // The show's files are data for the page, never pages of this origin: an
  // .xml or .xsq holding an XHTML <script>, opened by its URL, would otherwise
  // run here with the whole folder and the settings PATCH in reach. The page's
  // fetch() reads are not affected by either header.
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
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

// Whether a request comes from a page of this server, or names no origin
// (curl, Node). Cross-site PATCHes are already stopped by the browser's preflight,
// which this server never answers; this is the second lock.
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

// The request body, or undefined once it passes max bytes (the rest is drained).
function readBody(req: IncomingMessage, max: number): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > max) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(over ? undefined : Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// The settings file with the changed props put in: an entry replaces the
// prop's, null removes it, and every other prop and top-level key stays as it
// is. current undefined is no file; an empty one counts as none, as the page
// reads it. A file the page could not read, or of another version, is not
// merged into (src/web/prop-settings.ts PropSettingsStore).
export function mergeSettings(current: string | undefined, changes: Record<string, unknown>): { text: string } | { blocked: 'broken' | 'other-version' } {
  let doc: Record<string, unknown> = { version: SETTINGS_VERSION, props: {} };
  if (current !== undefined && current.trim() !== '') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(current);
    } catch {
      return { blocked: 'broken' };
    }
    if (!isObject(parsed) || typeof parsed.version !== 'number') return { blocked: 'broken' };
    if (parsed.version !== SETTINGS_VERSION) return { blocked: 'other-version' };
    doc = parsed;
  }
  // Object.entries, Map and Object.fromEntries keep "__proto__" an ordinary key.
  const props = new Map(Object.entries(isObject(doc.props) ? doc.props : {}));
  for (const [id, entry] of Object.entries(changes)) {
    if (entry === null) props.delete(id);
    else props.set(id, entry);
  }
  const out = Object.fromEntries([...Object.entries(doc).filter(([k]) => k !== 'props'), ['props', Object.fromEntries(props)]]);
  return { text: `${JSON.stringify(out, null, 2)}\n` };
}

// One settings merge at a time for each file, each reading what the one
// before wrote.
const settingsTurns = new Map<string, Promise<void>>();
function inTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (settingsTurns.get(key) ?? Promise.resolve()).then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  settingsTurns.set(key, tail);
  void tail.then(() => {
    if (settingsTurns.get(key) === tail) settingsTurns.delete(key);
  });
  return run;
}

// PATCH /__show/xlights-web-viewer.json. rel is the path as sent, not decoded,
// so only the exact name passes: no %-escapes, folders, dots or case variants.
async function patchSettings(req: IncomingMessage, res: ServerResponse, root: string, rel: string): Promise<void> {
  if (rel !== SETTINGS_FILE || !sameOrigin(req)) {
    req.resume();
    sendText(res, 403, 'forbidden\n');
    return;
  }
  const declared = Number(req.headers['content-length'] ?? '0');
  if (declared > SETTINGS_MAX_BYTES) {
    req.resume(); // drained, not kept
    sendText(res, 413, 'too large\n');
    return;
  }
  const body = await readBody(req, SETTINGS_MAX_BYTES);
  if (body === undefined) {
    sendText(res, 413, 'too large\n');
    return;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(body.toString('utf8'));
  } catch {
    doc = undefined;
  }
  const changes = isObject(doc) ? doc.props : undefined;
  if (!isObject(changes) || !Object.values(changes).every((e) => e === null || isObject(e))) {
    sendText(res, 400, 'not {"props":{"<xlId>": an object or null}}\n');
    return;
  }
  const target = path.join(root, SETTINGS_FILE);
  await inTurn(target, async () => {
    const st = await fs.promises.lstat(target).catch(() => undefined);
    if (st && !st.isFile()) {
      sendText(res, 403, 'forbidden\n');
      return;
    }
    const current = st ? await fs.promises.readFile(target, 'utf8') : undefined;
    const merged = mergeSettings(current, changes);
    if ('blocked' in merged) {
      sendText(res, 409, `${merged.blocked}\n`);
      return;
    }
    const bytes = Buffer.from(merged.text, 'utf8');
    if (bytes.length > SETTINGS_MAX_BYTES) {
      sendText(res, 413, 'too large\n');
      return;
    }
    // A dot name: the index and the page's folder walk both pass it over.
    const tmp = path.join(root, `.${SETTINGS_FILE}.${randomUUID()}.tmp`);
    try {
      await fs.promises.writeFile(tmp, bytes, { flag: 'wx' });
      await fs.promises.rename(tmp, target);
    } catch (err) {
      await fs.promises.unlink(tmp).catch(() => {});
      throw err;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': bytes.length, 'Cache-Control': 'no-cache' });
    res.end(bytes);
  });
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
    const rel = urlPath.slice(SHOW_PREFIX.length);
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'PATCH') {
      req.resume();
      res.setHeader('Allow', rel === SETTINGS_FILE ? 'GET, HEAD, PATCH' : 'GET, HEAD');
      sendText(res, 405, 'method not allowed\n');
      return;
    }
    if (req.method === 'PATCH') {
      if (root === undefined) {
        req.resume();
        sendText(res, 404, 'not found\n');
        return;
      }
      patchSettings(req, res, root, rel).catch(() => {
        if (res.headersSent) res.destroy();
        else sendText(res, 500, 'server error\n');
      });
      return;
    }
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

// ------------------------------------------------------------------ watching

// The path of a watch event, relative to the root and '/'-separated, when it
// is one the index would list (the same skip rules and depth as listShow);
// else undefined.
export function watchedPath(rel: string): string | undefined {
  const parts = rel.split(/[\\/]/).filter((s) => s !== '' && s !== '.');
  if (parts.length === 0 || parts.length > INDEX_MAX_DEPTH + 1) return undefined;
  if (parts.some((s) => s === '..' || s.startsWith('.'))) return undefined;
  if (parts.slice(0, -1).some((s) => SKIP_DIRS.has(s))) return undefined;
  return parts.join('/');
}

export interface ShowWatch {
  close(): void;
}

export interface WatchOptions {
  settleMs?: number; // SETTLE_MS when absent
  checkMs?: number; // how often a changing file is looked at again (150 ms)
}

async function stampAt(file: string): Promise<Stamp | 'directory'> {
  try {
    const st = await fs.promises.stat(file);
    return st.isDirectory() ? 'directory' : { size: st.size, mtime: Math.floor(st.mtimeMs) };
  } catch {
    return null;
  }
}

// Watches the show folder and sends, for each file the index would list,
// 'changing' when writing to it starts and 'settled' once its size and date
// have held for settleMs. fs.watch is recursive where the platform has it;
// elsewhere the folders below the root are watched one by one, as they are
// when watching starts. close() stops it all.
export function watchShow(showDir: string, send: (m: ShowFilesMessage) => void, options: WatchOptions = {}): ShowWatch {
  const root = fs.realpathSync(showDir);
  const settler = new Settler(options.settleMs ?? SETTLE_MS);
  const checkMs = options.checkMs ?? 150;
  const watchers: fs.FSWatcher[] = [];
  let changing: string[] = [];
  let flush: NodeJS.Immediate | undefined;
  let timer: NodeJS.Timeout | undefined;
  let checking = false;
  let closed = false;

  const check = async (): Promise<void> => {
    if (checking || closed) return;
    checking = true;
    try {
      const paths = settler.paths();
      const stamps = await Promise.all(paths.map((p) => stampAt(path.join(root, p))));
      if (closed) return;
      const now = Date.now();
      paths.forEach((p, i) => {
        const s = stamps[i];
        settler.checked(p, s === 'directory' ? null : s, now);
      });
      const settled = settler.takeSettled(now).map((s) => s.path);
      if (settled.length > 0) send({ kind: 'settled', paths: settled });
    } finally {
      checking = false;
    }
    if (settler.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const onEvent = (dir: string, filename: string | Buffer | null): void => {
    if (closed || filename === null) return;
    const rel = watchedPath(path.relative(root, path.join(dir, filename.toString())));
    if (rel === undefined) return;
    void stampAt(path.join(root, rel)).then((stamp) => {
      if (closed || stamp === 'directory') return;
      // macOS reports the watched folder itself under its own name.
      if (stamp === null && rel === path.basename(root)) return;
      if (settler.changed(rel, stamp, Date.now())) {
        changing.push(rel);
        flush ??= setImmediate(() => {
          flush = undefined;
          const paths = changing;
          changing = [];
          if (!closed && paths.length > 0) send({ kind: 'changing', paths });
        });
      }
      timer ??= setInterval(() => void check(), checkMs);
    });
  };

  const watchDir = (dir: string, recursive: boolean): void => {
    const w = fs.watch(dir, { recursive, persistent: false }, (_type, filename) => onEvent(dir, filename));
    w.on('error', () => undefined); // a folder removed while watched
    watchers.push(w);
  };

  try {
    watchDir(root, true);
  } catch {
    // No recursive watching here: each folder the index would enter.
    const walk = (dir: string, depth: number): void => {
      watchDir(dir, false);
      if (depth >= INDEX_MAX_DEPTH) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), depth + 1);
      }
    };
    walk(root, 0);
  }

  return {
    close() {
      closed = true;
      for (const w of watchers) w.close();
      if (timer !== undefined) clearInterval(timer);
      if (flush !== undefined) clearImmediate(flush);
      settler.clear();
    },
  };
}

// The plugin, for both `vite` (dev) and `vite preview`; `vite build` never
// touches the folder. Registered directly, so it runs before Vite's own
// middlewares and the HTML fallback. Only the dev server watches the folder:
// preview has no HMR websocket to tell the page on.
export function showRoute(showDir: string | undefined): Plugin {
  return {
    name: 'xlwv-show-route',
    configureServer(server) {
      server.middlewares.use(createShowMiddleware(showDir));
      if (!showDir) return;
      const watch = watchShow(showDir, (m) => server.ws.send(SHOW_FILES_EVENT, m));
      server.httpServer?.once('close', () => watch.close());
    },
    configurePreviewServer(server) {
      server.middlewares.use(createShowMiddleware(showDir));
    },
  };
}
