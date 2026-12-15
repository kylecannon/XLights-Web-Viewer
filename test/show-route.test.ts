// The /__show/ middleware (tools/show-route.ts) on a plain node:http server
// over a temporary folder: info, the index and what it leaves out, byte
// ranges, path escapes, methods, and the XLWV_SHOW-unset case.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createShowMiddleware, SETTINGS_FILE, SETTINGS_MAX_BYTES, SETTINGS_VERSION, watchedPath, watchShow } from '../tools/show-route.ts';
import type { IndexEntry } from '../tools/show-route.ts';
import type { ShowFilesMessage } from '../src/web/sources/watch.ts';
import { SETTINGS_FILE as PAGE_SETTINGS_FILE, SETTINGS_VERSION as PAGE_SETTINGS_VERSION } from '../src/web/prop-settings.ts';

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

// Raw request: the path goes out exactly as written, so ".." is not normalised away.
function request(port: number, rawPath: string, method = 'GET', headers: Record<string, string> = {}, body?: string | Buffer): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

function serve(showDir: string | undefined): Promise<http.Server> {
  const mw = createShowMiddleware(showDir);
  const server = http.createServer((req, res) => {
    mw(req, res, () => {
      res.writeHead(418, { 'Content-Type': 'text/plain' });
      res.end('next\n');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function portOf(s: http.Server): number {
  return (s.address() as AddressInfo).port;
}

function close(s: http.Server): Promise<void> {
  return new Promise((resolve) => s.close(() => resolve()));
}

let tmp: string;
let root: string;
let server: http.Server;
let port: number;
const BIG = Buffer.alloc(100_000);
for (let i = 0; i < BIG.length; i++) BIG[i] = (i * 7 + 3) & 0xff;

function write(rel: string, data: string | Buffer): void {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-show-route-'));
  root = path.join(tmp, 'show');
  fs.mkdirSync(root);
  write('layout.xml', '<xrgb/>\n');
  write('Sequences/a.fseq', BIG);
  write('Sequences/Backup/old.fseq', 'old');
  write('Backup/b.xml', 'b');
  write('RenderCache/c.bin', 'c');
  write('.hidden/h.txt', 'h');
  write('.DS_Store', 'x');
  write('d1/d2/d3/d4/deep.txt', 'four folders down');
  write('d1/d2/d3/d4/d5/deeper.txt', 'five folders down');
  write('empty.bin', '');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'outside the show');
  fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(root, 'link-out.txt'));
  fs.symlinkSync(path.join(root, 'layout.xml'), path.join(root, 'link-in.xml'));
  fs.symlinkSync(tmp, path.join(root, 'dir-out'));
  server = await serve(root);
  port = portOf(server);
});

after(async () => {
  await close(server);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('info says the show is available', async () => {
  const r = await request(port, '/__show/__info.json');
  assert.equal(r.status, 200);
  assert.match(String(r.headers['content-type']), /^application\/json/);
  assert.deepEqual(JSON.parse(r.body.toString()), { available: true });
});

test('the index lists files four folders deep, without Backup, RenderCache or dot names', async () => {
  const r = await request(port, '/__show/__index.json');
  assert.equal(r.status, 200);
  const files = (JSON.parse(r.body.toString()) as { files: IndexEntry[] }).files;
  assert.deepEqual(
    files.map((f) => f.path),
    ['Sequences/a.fseq', 'd1/d2/d3/d4/deep.txt', 'empty.bin', 'layout.xml', 'link-in.xml'],
  );
  const a = files.find((f) => f.path === 'Sequences/a.fseq');
  assert.ok(a);
  assert.equal(a.size, BIG.length);
  const mtime = Math.floor(fs.statSync(path.join(root, 'Sequences/a.fseq')).mtimeMs);
  assert.equal(a.mtime, mtime);
});

test('a folder the server cannot read is left out of the index, not a failure', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'chmod does not lock this user out' : false }, async () => {
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-show-locked-'));
  const locked = path.join(own, 'Locked');
  fs.mkdirSync(locked);
  fs.writeFileSync(path.join(locked, 'inside.txt'), 'x');
  fs.writeFileSync(path.join(own, 'layout.xml'), '<xrgb/>\n');
  fs.chmodSync(locked, 0o000);
  const s = await serve(own);
  try {
    const r = await request(portOf(s), '/__show/__index.json');
    assert.equal(r.status, 200);
    assert.deepEqual(
      (JSON.parse(r.body.toString()) as { files: IndexEntry[] }).files.map((f) => f.path),
      ['layout.xml'],
    );
  } finally {
    await close(s);
    fs.chmodSync(locked, 0o755);
    fs.rmSync(own, { recursive: true, force: true });
  }
});

test('a file is served whole, and HEAD sends its headers only', async () => {
  const r = await request(port, '/__show/Sequences/a.fseq');
  assert.equal(r.status, 200);
  assert.equal(r.headers['accept-ranges'], 'bytes');
  assert.equal(Number(r.headers['content-length']), BIG.length);
  assert.ok(r.body.equals(BIG));
  const h = await request(port, '/__show/Sequences/a.fseq', 'HEAD');
  assert.equal(h.status, 200);
  assert.equal(Number(h.headers['content-length']), BIG.length);
  assert.equal(h.body.length, 0);
  const x = await request(port, '/__show/layout.xml?v=1');
  assert.equal(x.status, 200);
  assert.match(String(x.headers['content-type']), /^application\/xml/);
  assert.equal(x.body.toString(), '<xrgb/>\n');
  // Opened by its URL, an XML file holding an XHTML script must not run on this origin.
  assert.equal(x.headers['content-security-policy'], "sandbox; default-src 'none'");
  assert.equal(x.headers['x-content-type-options'], 'nosniff');
  const e = await request(port, '/__show/empty.bin');
  assert.equal(e.status, 200);
  assert.equal(e.body.length, 0);
});

test('byte ranges answer 206 with the slice, and 416 past the end', async () => {
  const r = await request(port, '/__show/Sequences/a.fseq', 'GET', { Range: 'bytes=1000-1999' });
  assert.equal(r.status, 206);
  assert.equal(r.headers['content-range'], `bytes 1000-1999/${BIG.length}`);
  assert.ok(r.body.equals(BIG.subarray(1000, 2000)));
  const open = await request(port, '/__show/Sequences/a.fseq', 'GET', { Range: 'bytes=99990-' });
  assert.equal(open.status, 206);
  assert.ok(open.body.equals(BIG.subarray(99_990)));
  const suffix = await request(port, '/__show/Sequences/a.fseq', 'GET', { Range: 'bytes=-16' });
  assert.equal(suffix.status, 206);
  assert.ok(suffix.body.equals(BIG.subarray(BIG.length - 16)));
  const past = await request(port, '/__show/Sequences/a.fseq', 'GET', { Range: `bytes=${BIG.length}-` });
  assert.equal(past.status, 416);
  assert.equal(past.headers['content-range'], `bytes */${BIG.length}`);
});

test('paths and symlinks that leave the folder are 403', async () => {
  for (const p of [
    '/__show/../secret.txt',
    '/__show/Sequences/../../secret.txt',
    '/__show/%2e%2e/secret.txt',
    '/__show/..%2fsecret.txt',
    '/__show//etc/hosts',
    '/__show/link-out.txt',
    '/__show/dir-out/secret.txt',
  ]) {
    const r = await request(port, p);
    assert.equal(r.status, 403, p);
    assert.ok(!r.body.toString().includes('outside the show'), p);
  }
  const inside = await request(port, '/__show/link-in.xml');
  assert.equal(inside.status, 200);
  assert.equal(inside.body.toString(), '<xrgb/>\n');
});

test('excluded folders are still served; directories, missing files and bad escapes are not', async () => {
  assert.equal((await request(port, '/__show/Backup/b.xml')).status, 200);
  assert.equal((await request(port, '/__show/Sequences')).status, 404);
  assert.equal((await request(port, '/__show/')).status, 404);
  assert.equal((await request(port, '/__show/nope.bin')).status, 404);
  assert.equal((await request(port, '/__show/%E0%A4%A')).status, 400);
  assert.equal((await request(port, '/__show/a%00b')).status, 400);
});

test('only GET and HEAD, and PATCH of the settings file; other paths pass through', async () => {
  for (const m of ['POST', 'DELETE', 'PUT', 'OPTIONS']) {
    const r = await request(port, '/__show/layout.xml', m);
    assert.equal(r.status, 405, m);
    assert.equal(r.headers.allow, 'GET, HEAD');
    const s = await request(port, `/__show/${SETTINGS_FILE}`, m);
    assert.equal(s.status, 405, m);
    assert.equal(s.headers.allow, 'GET, HEAD, PATCH');
  }
  const patch = await request(port, '/__show/layout.xml', 'PATCH', {}, '{"props":{}}');
  assert.equal(patch.status, 403);
  assert.equal(fs.readFileSync(path.join(root, 'layout.xml'), 'utf8'), '<xrgb/>\n');
  assert.equal((await request(port, '/index.html')).status, 418);
  assert.equal((await request(port, '/__showcase')).status, 418);
});

test('with XLWV_SHOW unset, info says unavailable and everything else is 404', async () => {
  const s = await serve(undefined);
  try {
    const p = portOf(s);
    const info = await request(p, '/__show/__info.json');
    assert.equal(info.status, 200);
    assert.deepEqual(JSON.parse(info.body.toString()), { available: false });
    for (const q of ['/__show/__index.json', '/__show/layout.xml', '/__show/../secret.txt', '/__show/']) {
      assert.equal((await request(p, q)).status, 404, q);
    }
    assert.equal((await request(p, '/index.html')).status, 418);
  } finally {
    await close(s);
  }
  assert.throws(() => createShowMiddleware(path.join(tmp, 'no-such-folder')), /does not exist/);
});

// ------------------------------------------------------------------ PATCH of the settings file

// Each test gets its own folder (a temporary one, never XLWV_SHOW), with a
// file beside it that no write may reach.
async function withWritableShow(fn: (port: number, show: string, outside: string) => Promise<void>): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-show-put-'));
  const show = path.join(base, 'show');
  fs.mkdirSync(path.join(show, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(show, 'layout.xml'), '<xrgb/>\n');
  const s = await serve(show);
  try {
    await fn(portOf(s), show, base);
  } finally {
    await close(s);
    fs.rmSync(base, { recursive: true, force: true });
  }
}

// Every file under dir, relative, sorted.
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(dir, p));
    }
  };
  walk(dir);
  return out.sort();
}

const DOC = '{"version":1,"props":{"id-1":{"name":"a prop","lamp":"flood"}}}\n';
const pretty = (doc: unknown): string => `${JSON.stringify(doc, null, 2)}\n`;

test('the route and the page agree on the settings file name and version', () => {
  assert.equal(SETTINGS_FILE, PAGE_SETTINGS_FILE);
  assert.equal(SETTINGS_VERSION, PAGE_SETTINGS_VERSION);
});

test('PATCH makes the settings file at the root, merges into it, answers with it, and GET reads it back', async () => {
  await withWritableShow(async (p, show) => {
    const url = `/__show/${SETTINGS_FILE}`;
    const r = await request(p, url, 'PATCH', { 'Content-Type': 'application/json' }, DOC);
    assert.equal(r.status, 200);
    const first = pretty({ version: 1, props: { 'id-1': { name: 'a prop', lamp: 'flood' } } });
    assert.equal(fs.readFileSync(path.join(show, SETTINGS_FILE), 'utf8'), first);
    assert.equal(r.body.toString(), first);
    // Another prop is added beside it; then the first is removed (null). A
    // top-level key and a prop this request does not name stay as they were.
    fs.writeFileSync(path.join(show, SETTINGS_FILE), '{"version":1,"later":{"x":1},"props":{"id-1":{"lamp":"flood"},"__proto__":{"lamp":"flood"}}}');
    assert.equal((await request(p, url, 'PATCH', {}, '{"props":{"id-2":{"name":"b","lamp":"flood","future":[1]}}}')).status, 200);
    const again = await request(p, url, 'PATCH', {}, '{"props":{"id-1":null}}');
    assert.equal(again.status, 200);
    const want = pretty(JSON.parse('{"version":1,"later":{"x":1},"props":{"__proto__":{"lamp":"flood"},"id-2":{"name":"b","lamp":"flood","future":[1]}}}'));
    assert.equal(fs.readFileSync(path.join(show, SETTINGS_FILE), 'utf8'), want);
    assert.equal(again.body.toString(), want);
    const g = await request(p, url);
    assert.equal(g.status, 200);
    assert.equal(g.body.toString(), want);
    // No temporary file is left behind, and the index lists the file.
    assert.deepEqual(filesUnder(show), ['layout.xml', SETTINGS_FILE]);
    const index = JSON.parse((await request(p, '/__show/__index.json')).body.toString()) as { files: IndexEntry[] };
    assert.ok(index.files.some((f) => f.path === SETTINGS_FILE));
  });
});

test('PATCH to any other name or place is 403 and writes nothing', async () => {
  await withWritableShow(async (p, show, outside) => {
    const before = filesUnder(outside);
    for (const q of [
      '/__show/layout.xml',
      '/__show/other.json',
      `/__show/sub/${SETTINGS_FILE}`,
      `/__show/../${SETTINGS_FILE}`,
      `/__show/sub/../${SETTINGS_FILE}`,
      `/__show/./${SETTINGS_FILE}`,
      `/__show/%2e%2e/${SETTINGS_FILE}`,
      `/__show/..%2f${SETTINGS_FILE}`,
      `/__show/%78lights-web-viewer.json`,
      `/__show//${SETTINGS_FILE}`,
      `/__show/${SETTINGS_FILE}/`,
      `/__show/${SETTINGS_FILE}%00`,
      `/__show/${SETTINGS_FILE.toUpperCase()}`,
      '/__show/__index.json',
      '/__show/__info.json',
      '/__show/',
      '/__show',
    ]) {
      const r = await request(p, q, 'PATCH', {}, DOC);
      assert.equal(r.status, 403, q);
    }
    assert.deepEqual(filesUnder(outside), before);
    assert.equal(fs.readFileSync(path.join(show, 'layout.xml'), 'utf8'), '<xrgb/>\n');
  });
});

test('PATCH refuses a body that is too large or not of the shape, and a file it would make too large', async () => {
  await withWritableShow(async (p, show) => {
    const url = `/__show/${SETTINGS_FILE}`;
    for (const bad of ['not json', '[1,2]', '"text"', 'null', '', '{}', '{"props":[]}', '{"props":{"a":1}}', '{"props":{"a":[]}}', '{"props":{"a":"flood"}}']) {
      assert.equal((await request(p, url, 'PATCH', {}, bad)).status, 400, bad);
    }
    const big = Buffer.alloc(SETTINGS_MAX_BYTES + 10, 0x20);
    big.write('{}');
    assert.equal((await request(p, url, 'PATCH', {}, big)).status, 413);
    // Chunked, so no Content-Length: the bytes are counted as they come.
    assert.equal((await request(p, url, 'PATCH', { 'Transfer-Encoding': 'chunked' }, big)).status, 413);
    assert.ok(!fs.existsSync(path.join(show, SETTINGS_FILE)));
    // Each request fits; together the file would not.
    const half = JSON.stringify({ props: { a: { pad: 'x'.repeat(SETTINGS_MAX_BYTES / 2) } } });
    assert.equal((await request(p, url, 'PATCH', {}, half)).status, 200);
    const before = fs.readFileSync(path.join(show, SETTINGS_FILE), 'utf8');
    assert.equal((await request(p, url, 'PATCH', {}, half.replace('"a"', '"b"'))).status, 413);
    assert.equal(fs.readFileSync(path.join(show, SETTINGS_FILE), 'utf8'), before);
    assert.deepEqual(filesUnder(show), ['layout.xml', SETTINGS_FILE]);
  });
});

test('PATCH leaves a file the page could not read, or of another version, as it is: 409', async () => {
  await withWritableShow(async (p, show) => {
    const url = `/__show/${SETTINGS_FILE}`;
    for (const [text, why] of [
      ['{"version":1,', 'broken'],
      ['[1]', 'broken'],
      ['{"props":{}}', 'broken'],
      ['{"version":2,"props":{}}', 'other-version'],
    ] as const) {
      fs.writeFileSync(path.join(show, SETTINGS_FILE), text);
      const r = await request(p, url, 'PATCH', {}, DOC);
      assert.equal(r.status, 409, text);
      assert.equal(r.body.toString().trim(), why, text);
      assert.equal(fs.readFileSync(path.join(show, SETTINGS_FILE), 'utf8'), text);
    }
    // An empty file holds nothing: it is merged into as none.
    fs.writeFileSync(path.join(show, SETTINGS_FILE), '  \n');
    assert.equal((await request(p, url, 'PATCH', {}, DOC)).status, 200);
  });
});

test('PATCHes at the same moment (two tabs) each keep the others, and leave no temporary file', async () => {
  await withWritableShow(async (p, show) => {
    const url = `/__show/${SETTINGS_FILE}`;
    const ids = Array.from({ length: 16 }, (_, i) => `id-${i}`);
    const replies = await Promise.all(ids.map((id) => request(p, url, 'PATCH', {}, JSON.stringify({ props: { [id]: { lamp: 'flood' } } }))));
    assert.deepEqual(
      replies.map((r) => r.status),
      ids.map(() => 200),
    );
    const props = (JSON.parse(fs.readFileSync(path.join(show, SETTINGS_FILE), 'utf8')) as { props: Record<string, unknown> }).props;
    assert.deepEqual(Object.keys(props).sort(), [...ids].sort());
    assert.deepEqual(filesUnder(show), ['layout.xml', SETTINGS_FILE]);
  });
});

test('PATCH from another site, or over a symlink or folder, is 403', async () => {
  await withWritableShow(async (p, show, outside) => {
    const url = `/__show/${SETTINGS_FILE}`;
    assert.equal((await request(p, url, 'PATCH', { Origin: 'http://example.test' }, DOC)).status, 403);
    assert.equal((await request(p, url, 'PATCH', { Origin: `http://127.0.0.1:${p}` }, DOC)).status, 200);
    fs.rmSync(path.join(show, SETTINGS_FILE));
    const victim = path.join(outside, 'victim.json');
    fs.writeFileSync(victim, '{"version":1,"props":{}}');
    fs.symlinkSync(victim, path.join(show, SETTINGS_FILE));
    assert.equal((await request(p, url, 'PATCH', {}, DOC)).status, 403);
    assert.equal(fs.readFileSync(victim, 'utf8'), '{"version":1,"props":{}}');
    fs.rmSync(path.join(show, SETTINGS_FILE));
    fs.mkdirSync(path.join(show, SETTINGS_FILE));
    assert.equal((await request(p, url, 'PATCH', {}, DOC)).status, 403);
  });
});

test('PATCH with XLWV_SHOW unset is 404', async () => {
  const s = await serve(undefined);
  try {
    assert.equal((await request(portOf(s), `/__show/${SETTINGS_FILE}`, 'PATCH', {}, DOC)).status, 404);
  } finally {
    await close(s);
  }
});

// ------------------------------------------------------------------ watching

test('watch events count only for files the index would list', () => {
  assert.equal(watchedPath('Sequences/a.fseq'), 'Sequences/a.fseq');
  assert.equal(watchedPath('Sequences\\a.fseq'), 'Sequences/a.fseq');
  assert.equal(watchedPath('xlights_rgbeffects.xml'), 'xlights_rgbeffects.xml');
  assert.equal(watchedPath('d1/d2/d3/d4/deep.txt'), 'd1/d2/d3/d4/deep.txt');
  assert.equal(watchedPath('d1/d2/d3/d4/d5/deeper.txt'), undefined, 'five folders down');
  assert.equal(watchedPath('Backup/xlights_rgbeffects.xml'), undefined);
  assert.equal(watchedPath('Sequences/Backup/a.fseq'), undefined);
  assert.equal(watchedPath('RenderCache/a.bin'), undefined);
  assert.equal(watchedPath(`.${SETTINGS_FILE}.1234.tmp`), undefined, "the settings save's temporary file");
  assert.equal(watchedPath('.DS_Store'), undefined);
  assert.equal(watchedPath('../outside.txt'), undefined);
  assert.equal(watchedPath(''), undefined);
});

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

test('the watcher says a file is changing at once and settled once, after a slow write stops', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-watch-'));
  const show = path.join(dir, 'show');
  fs.mkdirSync(path.join(show, 'Sequences'), { recursive: true });
  fs.mkdirSync(path.join(show, 'Backup'));
  fs.writeFileSync(path.join(show, 'Sequences', 'a.fseq'), 'first');
  fs.writeFileSync(path.join(show, 'layout.xml'), '<xrgb/>');
  const got: { at: number; m: ShowFilesMessage }[] = [];
  const start = Date.now();
  const w = watchShow(show, (m) => got.push({ at: Date.now() - start, m }), { settleMs: 450, checkMs: 40 });
  const s = await serve(show);
  try {
    await sleep(1000); // the setup's own writes, if reported, have settled
    got.length = 0;
    // Truncated, then growing for about a second, each gap shorter than the settle.
    const file = path.join(show, 'Sequences', 'a.fseq');
    fs.writeFileSync(file, '');
    let lastWrite = 0;
    for (let i = 0; i < 6; i++) {
      await sleep(150);
      fs.appendFileSync(file, Buffer.alloc(777, i));
      lastWrite = Date.now() - start;
    }
    // The route lists the new size at once: it keeps no listing between requests.
    const listed = JSON.parse((await request(portOf(s), '/__show/__index.json')).body.toString()) as { files: IndexEntry[] };
    assert.equal(listed.files.find((f) => f.path === 'Sequences/a.fseq')?.size, 6 * 777);
    // Not listed, so not sent.
    fs.writeFileSync(path.join(show, 'Backup', 'old.fseq'), 'x');
    fs.writeFileSync(path.join(show, `.${SETTINGS_FILE}.tmp`), 'x');
    const deadline = Date.now() + 5000;
    while (!got.some((g) => g.m.kind === 'settled') && Date.now() < deadline) await sleep(50);
    await sleep(600);
    const forA = got.filter((g) => g.m.paths.includes('Sequences/a.fseq'));
    assert.deepEqual(
      forA.map((g) => g.m.kind),
      ['changing', 'settled'],
      JSON.stringify(got),
    );
    assert.ok(forA[1].at >= lastWrite + 450, `settled ${forA[1].at} ms, last write ${lastWrite} ms`);
    assert.deepEqual(
      got.flatMap((g) => g.m.paths).filter((p) => p !== 'Sequences/a.fseq'),
      [],
      'nothing else was sent',
    );
    // The layout touched: its date alone changes.
    got.length = 0;
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(show, 'layout.xml'), later, later);
    const until = Date.now() + 5000;
    while (!got.some((g) => g.m.kind === 'settled' && g.m.paths.includes('layout.xml')) && Date.now() < until) await sleep(50);
    assert.deepEqual(
      got.filter((g) => g.m.paths.includes('layout.xml')).map((g) => g.m),
      [
        { kind: 'changing', paths: ['layout.xml'] },
        { kind: 'settled', paths: ['layout.xml'] },
      ],
    );
  } finally {
    w.close();
    await close(s);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a closed watcher sends nothing more', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-watch-'));
  const got: ShowFilesMessage[] = [];
  const w = watchShow(dir, (m) => got.push(m), { settleMs: 100, checkMs: 20 });
  try {
    await sleep(200);
    w.close();
    fs.writeFileSync(path.join(dir, 'a.fseq'), 'x');
    await sleep(500);
    assert.deepEqual(got, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
