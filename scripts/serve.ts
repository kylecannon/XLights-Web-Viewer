// Static file server for the built viewer. Binds to 127.0.0.1 only.
//
//   node scripts/serve.ts [--dir <dir>] [--port <n>]
//
// Defaults: --dir dist, --port 8770. No directory listings; a directory serves
// its index.html or 404. Sends COOP/COEP so the page is cross-origin isolated
// (needed later for SharedArrayBuffer in workers). Supports single byte ranges
// so <audio> can seek.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
};

export interface ServeOptions {
  dir: string;
  port: number;
}

function send(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function isInside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
}

// Maps a request path to a file inside root, or returns an HTTP status to send.
function resolveFile(root: string, rawUrl: string): string | number {
  const q = rawUrl.search(/[?#]/);
  const rawPath = q < 0 ? rawUrl : rawUrl.slice(0, q);
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return 400;
  }
  if (decoded.includes('\0') || !decoded.startsWith('/')) return 400;
  if (decoded.includes('\\')) return 400;
  let target = path.resolve(root, '.' + decoded);
  if (!isInside(target, root)) return 403;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(target);
  } catch {
    return 404;
  }
  if (stat.isDirectory()) {
    target = path.join(target, 'index.html');
    try {
      stat = fs.statSync(target);
    } catch {
      return 404;
    }
  }
  if (!stat.isFile()) return 404;
  // Follow symlinks only if they stay inside the root.
  let real: string;
  try {
    real = fs.realpathSync(target);
  } catch {
    return 404;
  }
  if (!isInside(real, fs.realpathSync(root))) return 403;
  return real;
}

export function createStaticServer(dir: string): http.Server {
  const root = path.resolve(dir);
  return http.createServer((req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    res.setHeader('Cache-Control', 'no-cache');

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      send(res, 405, 'method not allowed\n');
      return;
    }
    const file = resolveFile(root, req.url ?? '/');
    if (typeof file === 'number') {
      const text: Record<number, string> = { 400: 'bad request\n', 403: 'forbidden\n', 404: 'not found\n' };
      send(res, file, text[file] ?? 'error\n');
      return;
    }

    const size = fs.statSync(file).size;
    const type = CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    res.setHeader('Content-Type', type);
    res.setHeader('Accept-Ranges', 'bytes');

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
          send(res, 416, 'range not satisfiable\n');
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
  });
}

function parseArgs(argv: string[]): ServeOptions {
  const opts: ServeOptions = { dir: path.join(PROJECT_ROOT, 'dist'), port: 8770 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = argv[i + 1];
    if (a === '--dir') {
      if (val === undefined) throw new Error('--dir needs a directory');
      opts.dir = val;
      i++;
    } else if (a === '--port') {
      const n = Number(val);
      if (val === undefined || !Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`--port needs a port number, got ${val}`);
      opts.port = n;
      i++;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  return opts;
}

if (import.meta.main) {
  let opts: ServeOptions;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`serve: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const dir = path.resolve(opts.dir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    console.error(`serve: directory not found: ${dir} (run node scripts/build.ts first)`);
    process.exit(1);
  }
  const server = createStaticServer(dir);
  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`serve: ${err.code === 'EADDRINUSE' ? `port ${opts.port} is already in use` : err.message}`);
    process.exit(1);
  });
  server.listen(opts.port, '127.0.0.1', () => {
    const addr = server.address();
    const port = addr !== null && typeof addr === 'object' ? addr.port : opts.port;
    console.log(`serving ${dir} on http://127.0.0.1:${port}/ pid ${process.pid}`);
  });
}
