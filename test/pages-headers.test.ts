// tools/pages-headers.ts: the _headers rules as Pages applies them, which the
// preview server sends and the dev server takes its isolation headers from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { headersFor, isolationHeaders, pagesFile, parseHeaders, SOURCE_HEADERS } from '../tools/pages-headers.ts';

test('every matching rule applies in order: the first sets, a later one appends, ! removes', () => {
  const rules = parseHeaders(
    ['# a comment', '/*', '  X-A: one', '  X-B: keep', '/docs/:page', '  X-A: two', '  ! X-B', '/assets/*', '  Cache-Control: max-age=1', ''].join('\n'),
  );
  assert.deepEqual(Object.fromEntries(headersFor(rules, '/')), { 'x-a': 'one', 'x-b': 'keep' });
  assert.deepEqual(Object.fromEntries(headersFor(rules, '/docs/intro')), { 'x-a': 'one, two' });
  // :page is one segment; * runs across slashes.
  assert.equal(headersFor(rules, '/docs/a/b').get('x-a'), 'one');
  assert.equal(headersFor(rules, '/assets/a/b.js').get('cache-control'), 'max-age=1');
  assert.equal(headersFor(rules, '/assets').get('cache-control'), undefined);
  // A dot in a pattern is a dot.
  assert.equal(headersFor(parseHeaders('/a.txt\n  X: 1'), '/abtxt').get('x'), undefined);
});

test('a rule naming a host applies on that host only', () => {
  const rules = parseHeaders('https://:project.pages.dev/*\n  X-Robots-Tag: noindex\n/*\n  X-A: 1');
  assert.equal(headersFor(rules, '/', 'viewer.pages.dev').get('x-robots-tag'), 'noindex');
  assert.equal(headersFor(rules, '/', 'example.org').get('x-robots-tag'), undefined);
  assert.equal(headersFor(rules, '/', '127.0.0.1:5181').get('x-a'), '1');
});

test('a malformed file is an error, not a silently different set of headers', () => {
  assert.throws(() => parseHeaders('  X-A: 1'), /before any rule/);
  assert.throws(() => parseHeaders('/*\n  no colon'), /Name: value/);
  assert.throws(() => parseHeaders('assets/*\n  X: 1'), /starts with \//);
});

test('the site: the policy and isolation on every path, caching per path', () => {
  const rules = parseHeaders(fs.readFileSync(SOURCE_HEADERS, 'utf8'));
  for (const p of ['/', '/assets/index-abcdefgh.js', '/assets/jingle-bells-abcdefgh.mp3', '/LICENSE.txt', '/a/b']) {
    const h = headersFor(rules, p);
    const csp = h.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'none'/, p);
    // The demo show fetches its song from the site, and nothing else.
    assert.match(csp, /(^|; )connect-src 'self'(;|$)/, p);
    const names = csp.split(';').map((d) => d.trim().split(' ')[0]);
    assert.equal(new Set(names).size, names.length, `${p}: each directive once`);
    assert.equal(h.get('cross-origin-embedder-policy'), 'require-corp', p);
  }
  assert.match(headersFor(rules, '/').get('cache-control') ?? '', /must-revalidate/);
  assert.match(headersFor(rules, '/assets/x-abcdefgh.css').get('cache-control') ?? '', /immutable/);
  assert.equal(headersFor(rules, '/LICENSE.txt').get('cache-control'), undefined);
  // No rule for a source archive: the site ships none and links the repository.
  assert.deepEqual(
    rules.map((r) => r.pattern),
    ['/*', '/assets/*', '/'],
  );
  assert.equal(headersFor(rules, '/xlights-web-viewer-source.tgz').get('content-type'), undefined);
  assert.equal(headersFor(rules, '/').get('content-type'), undefined);
});

test('the dev server sends the isolation pair from _headers', () => {
  assert.deepEqual(isolationHeaders(), { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
});

test('pagesFile: a file in the folder, / as index.html, and nothing for _headers, a folder or a path out of it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-pages-'));
  try {
    fs.mkdirSync(path.join(dir, 'assets'));
    for (const f of ['index.html', '_headers', 'assets/a.js']) fs.writeFileSync(path.join(dir, f), 'x');
    assert.equal(pagesFile(dir, '/'), path.join(dir, 'index.html'));
    assert.equal(pagesFile(dir, '/assets/a.js'), path.join(dir, 'assets/a.js'));
    assert.equal(pagesFile(dir, '/assets'), undefined);
    assert.equal(pagesFile(dir, '/_headers'), undefined);
    assert.equal(pagesFile(dir, '/missing.js'), undefined);
    assert.equal(pagesFile(dir, '/%2e%2e/etc/passwd'), undefined);
    assert.equal(pagesFile(dir, '/%E0%A4%A'), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
