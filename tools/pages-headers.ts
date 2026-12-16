// Cloudflare's `_headers` file (src/web/public/_headers, copied to dist/), read
// the same way by Pages and by a Worker's static assets: parsed, and the
// headers a request path gets from it, by the rules Cloudflare documents. Every rule whose pattern matches applies, in file order: the first
// to set a header sets it, a later one appends its value after a comma, and
// "! Name" removes it. A pattern is a path, or an absolute URL that also names
// the host; `*` matches anything (slashes too), `:name` one path segment.
//
// Three users, so the file is the one home of these headers:
// - the preview server (pagesPreview, below) sends them on dist/, with Pages'
//   404 page, so a policy the page breaks shows up locally before a deploy;
// - the dev server sends the isolation pair (isolationHeaders) from the same
//   file: it cannot send the policy, because Vite's dev client runs inline code;
// - the build check (tools/check-dist.ts) reads the built file with it.
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

export interface HeaderRule {
  pattern: string;
  set: [string, string][]; // in file order, names as written
  detach: string[];
  host: RegExp | undefined; // only for an absolute-URL pattern
  path: RegExp;
}

function patternRe(p: string): RegExp {
  const body = p
    .split(/(\*|:[A-Za-z]\w*)/)
    .map((part) => (part === '*' ? '.*' : part.startsWith(':') && part.length > 1 ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${body}$`);
}

export function parseHeaders(text: string): HeaderRule[] {
  const rules: HeaderRule[] = [];
  let cur: HeaderRule | undefined;
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    if (!/^\s/.test(raw)) {
      let host: RegExp | undefined;
      let p = line;
      const abs = /^https?:\/\/([^/]+)(\/.*)?$/.exec(line);
      if (abs) {
        host = patternRe(abs[1]);
        p = abs[2] ?? '/';
      } else if (!line.startsWith('/')) {
        throw new Error(`_headers line ${i + 1}: a rule starts with / or https://: ${line}`);
      }
      cur = { pattern: line, set: [], detach: [], host, path: patternRe(p) };
      rules.push(cur);
      return;
    }
    if (!cur) throw new Error(`_headers line ${i + 1}: a header before any rule`);
    if (line.startsWith('!')) {
      cur.detach.push(line.slice(1).trim());
      return;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) throw new Error(`_headers line ${i + 1}: not "Name: value": ${line}`);
    cur.set.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  });
  return rules;
}

// The headers for one request, by lower-case name.
export function headersFor(rules: HeaderRule[], pathname: string, host = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rules) {
    if (r.host && !r.host.test(host)) continue;
    if (!r.path.test(pathname)) continue;
    for (const [name, value] of r.set) {
      const k = name.toLowerCase();
      const had = out.get(k);
      out.set(k, had === undefined ? value : `${had}, ${value}`);
    }
    for (const name of r.detach) out.delete(name.toLowerCase());
  }
  return out;
}

export const SOURCE_HEADERS = path.join(import.meta.dirname, '..', 'src/web/public/_headers');

// COOP and COEP as the hosted page gets them: the dev server's headers.
export function isolationHeaders(file = SOURCE_HEADERS): Record<string, string> {
  const all = headersFor(parseHeaders(fs.readFileSync(file, 'utf8')), '/');
  const coop = all.get('cross-origin-opener-policy');
  const coep = all.get('cross-origin-embedder-policy');
  if (!coop || !coep) throw new Error(`${file}: / gets no Cross-Origin-Opener-Policy or Cross-Origin-Embedder-Policy`);
  return { 'Cross-Origin-Opener-Policy': coop, 'Cross-Origin-Embedder-Policy': coep };
}

// What Pages answers for a path in a build folder: the file, or 404 with the
// top-level 404.html. Pages never serves _headers or _redirects.
export function pagesFile(dir: string, pathname: string): string | undefined {
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (rel === '/_headers' || rel === '/_redirects') return undefined;
  if (rel.endsWith('/')) rel += 'index.html';
  const abs = path.join(dir, rel);
  if (abs !== dir && !abs.startsWith(dir + path.sep)) return undefined;
  try {
    return fs.statSync(abs).isFile() ? abs : undefined;
  } catch {
    return undefined;
  }
}

// `vite preview` as Pages serves dist/: dist/_headers on every answer, and a
// path that is not a file gets 404.html with status 404 and no-store, where
// Vite would answer index.html. With the show route on (XLWV_SHOW), the policy
// also allows connect-src 'self', which the page needs to read /__show/; the
// hosted page never asks. Registered after showRoute, so /__show/ is its own.
export function pagesPreview(showDir: string | undefined): Plugin {
  return {
    name: 'xlwv-pages-preview',
    configurePreviewServer(server) {
      const dir = path.resolve(server.config.root, server.config.build.outDir);
      server.middlewares.use((req, res, next) => {
        const file = path.join(dir, '_headers');
        if (!fs.existsSync(file)) {
          next();
          return;
        }
        const url = new URL(req.url ?? '/', 'http://preview.invalid');
        const headers = headersFor(parseHeaders(fs.readFileSync(file, 'utf8')), url.pathname, req.headers.host ?? '');
        const csp = headers.get('content-security-policy');
        if (showDir && csp !== undefined) headers.set('content-security-policy', `${csp}; connect-src 'self'`);
        // Pages' own default where _headers sets none.
        if (!headers.has('cache-control')) headers.set('cache-control', 'public, max-age=0, must-revalidate');
        for (const [k, v] of headers) res.setHeader(k, v);
        // These win over what Vite's static server sets later (its
        // Cache-Control: no-cache), as Pages' own rules give way to _headers.
        const ours = new Set(headers.keys());
        const setHeader = res.setHeader.bind(res);
        res.setHeader = (name, value) => (ours.has(name.toLowerCase()) ? res : setHeader(name, value));
        const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => typeof res;
        res.writeHead = ((status: number, ...rest: unknown[]) => {
          const last = rest[rest.length - 1];
          if (last && typeof last === 'object' && !Array.isArray(last)) {
            rest[rest.length - 1] = Object.fromEntries(Object.entries(last).filter(([k]) => !ours.has(k.toLowerCase())));
          }
          return writeHead(status, ...rest);
        }) as typeof res.writeHead;
        if ((req.method === 'GET' || req.method === 'HEAD') && !pagesFile(dir, url.pathname)) {
          const page = path.join(dir, '404.html');
          res.statusCode = 404;
          // Pages never caches a 404, whatever _headers says.
          setHeader('Cache-Control', 'no-store');
          setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(req.method === 'HEAD' ? undefined : fs.existsSync(page) ? fs.readFileSync(page) : 'Not found');
          return;
        }
        next();
      });
    },
  };
}
