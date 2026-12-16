// The production build, as it is deployed (README "Deploying to Cloudflare
// Pages"): built once into a temporary folder with the project's own Vite
// config, then checked file by file. It holds the viewer page only, minified,
// with no source map, no dev page, no dev-server request or test hook, the
// Pages _headers and 404.html, and the licence files; and, with XLWV_SHOW set,
// nothing from the show folder.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';
import { findLeaks, showTerms, walkFiles } from '../tools/show-terms.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
let out = '';
let files: string[] = []; // relative to out, '/'-separated

const read = (rel: string): string => fs.readFileSync(path.join(out, rel), 'utf8');
const bundle = (): string => files.filter((f) => f.startsWith('assets/')).map(read).join('\n');

before(async () => {
  out = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'xlwv-dist-'));
  // The default build: source maps only when asked for.
  delete process.env.XLWV_SOURCEMAP;
  await build({ configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'silent', build: { outDir: out } });
  const abs: string[] = [];
  walkFiles(out, () => false, abs);
  files = abs.map((f) => path.relative(out, f).split(path.sep).join('/')).sort();
});

after(() => {
  if (out) fs.rmSync(out, { recursive: true, force: true });
});

test('the build is the viewer page, its assets, the Pages files and the licences: nothing else', () => {
  const top = files.filter((f) => !f.startsWith('assets/'));
  assert.deepEqual(top, ['404.html', 'LICENSE.txt', 'THIRD-PARTY-LICENSES.txt', '_headers', 'index.html'].sort());
  const assets = files.filter((f) => f.startsWith('assets/'));
  assert.ok(assets.length >= 2, assets.join(', '));
  // One folder deep, content-hashed names, scripts and styles only.
  for (const a of assets) assert.match(a, /^assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(js|css)$/, a);
  assert.ok(!files.some((f) => f.startsWith('dev/') || f.includes('/dev/')), 'no test page');
});

test('no source map and no reference to one', () => {
  assert.deepEqual(files.filter((f) => f.endsWith('.map')), []);
  for (const f of files) assert.doesNotMatch(read(f), /sourceMappingURL/, f);
});

test('the scripts and styles are minified', () => {
  for (const f of files.filter((x) => x.startsWith('assets/'))) {
    // Minified code runs together on a few very long lines; only template
    // strings (the shaders) keep theirs. Unminified, lines average under 40.
    const lines = read(f).split('\n');
    const longest = Math.max(...lines.map((l) => l.length));
    const average = lines.reduce((n, l) => n + l.length, 0) / lines.length;
    assert.ok(longest > 10_000 && average > 300, `${f}: longest line ${longest}, average ${Math.round(average)}`);
  }
});

test('the page holds no dev-server request and no test hook', () => {
  const js = bundle();
  for (const s of ['/__show/', '__info.json', '/__live', 'sendBeacon', '__xlwv', '/@vite', 'import.meta.hot']) {
    assert.ok(!js.includes(s), `found ${s}`);
  }
  const html = read('index.html');
  // Only the hashed assets, relative, and no inline script or style.
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) assert.match(m[1], /^(\.\/assets\/|data:,$)/, m[1]);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  assert.doesNotMatch(html, /<style|\sstyle=/);
});

test('no private path or address in the build', () => {
  for (const f of files) {
    const text = read(f);
    for (const re of [/\/Users\//, /\/Volumes\//, /\/home\//, /[A-Z]:\\\\Users/, /\b192\.168\.\d/, /\b10\.\d+\.\d+\.\d+\b/, /\b172\.(1[6-9]|2\d|3[01])\.\d+\.\d+\b/]) {
      assert.doesNotMatch(text, re, f);
    }
  }
});

test('no name, path or camera value from the show folder is in the build (XLWV_SHOW)', (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  const terms = showTerms(show);
  t.diagnostic(`${terms.words.size} names and ${terms.numbers.size} camera values checked`);
  const hits = findLeaks(terms, files.map((f) => path.join(out, f)), out);
  assert.deepEqual(hits, [], `show data in the build:\n${hits.join('\n')}`);
});

// One rule per pattern line, its indented "Name: value" lines below it.
function headerRules(text: string): Map<string, Map<string, string>> {
  const rules = new Map<string, Map<string, string>>();
  let cur: Map<string, string> | undefined;
  for (const line of text.split('\n')) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      cur = new Map();
      rules.set(line.trim(), cur);
    } else if (cur) {
      const i = line.indexOf(':');
      cur.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
    }
  }
  return rules;
}

test('_headers: a strict policy, isolation and hardening for every path; caching per path', () => {
  const rules = headerRules(read('_headers'));
  assert.deepEqual([...rules.keys()], ['/*', '/assets/*', '/']);
  const all = rules.get('/*')!;
  const csp = all.get('content-security-policy') ?? '';
  for (const d of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]) {
    assert.ok(csp.split(';').map((s) => s.trim()).includes(d), `CSP lacks ${d}`);
  }
  assert.doesNotMatch(csp, /unsafe-|\*|https?:/, 'nothing inline, no wildcard, no other origin');
  assert.equal(all.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(all.get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(all.get('x-content-type-options'), 'nosniff');
  assert.equal(all.get('x-frame-options'), 'DENY');
  assert.ok(all.get('referrer-policy'));
  assert.match(all.get('permissions-policy') ?? '', /camera=\(\)/);
  // Pages appends a second Cache-Control to the first, so /* sets none.
  assert.equal(all.get('cache-control'), undefined);
  assert.match(rules.get('/assets/*')!.get('cache-control') ?? '', /max-age=31536000.*immutable/);
  assert.match(rules.get('/')!.get('cache-control') ?? '', /max-age=0, must-revalidate/);
});

test('404.html stands alone: no script, no style, an absolute link home', () => {
  const html = read('404.html');
  assert.doesNotMatch(html, /<script|<style|\sstyle=|<link rel="stylesheet"/);
  const urls = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(urls.includes('/'), 'links to /');
  for (const u of urls) assert.match(u, /^(\/|data:,)$/, u);
});

test('the licences: the project GPL-3.0 text, and each bundled package with the version installed', () => {
  assert.equal(read('LICENSE.txt'), fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8'));
  assert.match(read('LICENSE.txt'), /GNU GENERAL PUBLIC LICENSE\s+Version 3/);
  const third = read('THIRD-PARTY-LICENSES.txt');
  const listed = [...third.matchAll(/^## (\S+) - (\S+) \((.+)\)$/gm)].map((m) => ({ name: m[1], version: m[2], license: m[3] }));
  const names = listed.map((p) => p.name).sort();
  for (const want of ['fzstd', 'react', 'react-dom', 'scheduler']) assert.ok(names.includes(want), `${want} is listed`);
  // A package's own package.json: in node_modules, or beside a listed package
  // that depends on it (pnpm links only direct dependencies at the top:
  // scheduler sits next to react-dom in pnpm's store).
  const top = (name: string): string => path.join(ROOT, 'node_modules', name);
  const manifest = (name: string): string => {
    const dirs = [top(name), ...listed.filter((p) => fs.existsSync(top(p.name))).map((p) => path.join(path.dirname(fs.realpathSync(top(p.name))), name))];
    const found = dirs.map((d) => path.join(d, 'package.json')).find((f) => fs.existsSync(f));
    if (!found) throw new Error(`${name} is not installed`);
    return found;
  };
  for (const p of listed) {
    const pkg = JSON.parse(fs.readFileSync(manifest(p.name), 'utf8')) as { version: string; license: string };
    assert.equal(p.version, pkg.version, p.name);
    assert.equal(p.license, pkg.license, p.name);
  }
  // Each with its licence text, copyright line included.
  assert.ok((third.match(/Permission is hereby granted/g) ?? []).length >= listed.length);
  assert.match(third, /Copyright \(c\) 2020 Arjun Barrett/);
  assert.match(third, /Copyright \(c\) Meta Platforms, Inc\. and affiliates\./);
});

test('the page links the licences and the source', () => {
  const js = bundle();
  assert.ok(js.includes('./LICENSE.txt'));
  assert.ok(js.includes('./THIRD-PARTY-LICENSES.txt'));
  const src = fs.readFileSync(path.join(ROOT, 'src/web/source-code.ts'), 'utf8');
  const url = /SOURCE_CODE_URL = '([^']+)'/.exec(src)?.[1];
  assert.ok(url?.startsWith('https://'), 'SOURCE_CODE_URL is an https URL');
  assert.ok(js.includes(url));
});
