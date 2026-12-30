// Fetching the site's own files (src/web/download.ts): the pieces told as they
// come, a length that is not the file's refused, a failure asked of the server
// and not of the browser's cache the next time, one request for two readers of
// a small file, and giving up on a download nothing comes from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distrust, downloadError, forgetDownloads, OutOfPatience, Patience, readKept, readSite } from '../src/web/download.ts';

const at = (name: string): URL => new URL(`https://viewer.example/assets/${name}`);

// A response whose body comes in these pieces.
function pieces(...sizes: number[]): Response {
  let k = 0;
  let n = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(c) {
        if (k === sizes.length) return c.close();
        c.enqueue(Uint8Array.from({ length: sizes[k++] }, () => n++ & 255));
      },
    }),
  );
}

function server(answers: (() => Response | Promise<Response>)[]): { fetcher: typeof fetch; caches: (string | undefined)[] } {
  const caches: (string | undefined)[] = [];
  let k = 0;
  const fetcher = (async (_url: URL, init?: RequestInit) => {
    caches.push(init?.cache);
    return answers[Math.min(k++, answers.length - 1)]();
  }) as unknown as typeof fetch;
  return { fetcher, caches };
}

test('readSite tells each piece and where it starts, and gives the whole file, its length known or not', async () => {
  for (const bytes of [undefined, 600]) {
    const told: [number, number][] = [];
    const got = await readSite(at('a.mesh'), { ...server([() => pieces(100, 300, 200)]), bytes, onPiece: (p, from) => told.push([from, p.length]) });
    assert.deepEqual(told, [[0, 100], [100, 300], [400, 200]]);
    assert.deepEqual([...got], Array.from({ length: 600 }, (_, i) => i & 255));
  }
});

test('a file longer or shorter than it should be is a failure, whatever Content-Length says', async () => {
  await assert.rejects(readSite(at('b.mesh'), { ...server([() => pieces(100, 50)]), bytes: 200 }), /it ended after 150 of 200 bytes/);
  await assert.rejects(readSite(at('b.mesh'), { ...server([() => pieces(100, 150)]), bytes: 200 }), /longer than its 200 bytes/);
  const lying = new Response(new Uint8Array(10), { headers: { 'content-length': '999' } });
  assert.equal((await readSite(at('b.mesh'), { ...server([() => lying]), bytes: 10 })).length, 10);
});

test('after a failure the server is asked, not the cache, until the file is right', async () => {
  const s = server([() => new Response('gone', { status: 404 }), () => pieces(3), () => pieces(4), () => pieces(4)]);
  const url = at('c.mesh');
  await assert.rejects(readSite(url, { ...s, bytes: 4 }), /^Error: HTTP 404$/);
  await assert.rejects(readSite(url, { ...s, bytes: 4 }), /ended after 3/);
  await readSite(url, { ...s, bytes: 4 });
  await readSite(url, { ...s, bytes: 4 });
  assert.deepEqual(s.caches, ['default', 'reload', 'reload', 'default']);
  distrust(url); // it came, and was not what it should be
  await readSite(url, { ...s, bytes: 4 });
  assert.equal(s.caches.at(-1), 'reload');
});

test('downloadError words a network failure the same in every browser', () => {
  for (const words of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.']) assert.equal(downloadError(new TypeError(words)), 'the connection failed');
  assert.equal(downloadError(new Error('HTTP 503')), 'HTTP 503');
  assert.equal(downloadError('odd'), 'odd');
});

test('readKept: two readers share one request, and one that failed is asked for again', async (t) => {
  const real = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = real;
    forgetDownloads();
  });
  const s = server([() => pieces(5), () => new Response('', { status: 500 }), () => pieces(5)]);
  globalThis.fetch = s.fetcher;
  const [a, b] = [readKept(at('d.mesh'), 5), readKept(at('d.mesh'), 5)];
  assert.equal(await a, await b);
  assert.equal(await readKept(at('d.mesh'), 5), await a);
  assert.equal(s.caches.length, 1);
  await assert.rejects(readKept(at('e.mesh'), 5), /HTTP 500/);
  assert.equal((await readKept(at('e.mesh'), 5)).length, 5);
  assert.deepEqual(s.caches, ['default', 'default', 'reload']);
});

test('Patience gives up when nothing comes for its time, counted from the last byte; an outer abort is that abort', async () => {
  // Never answers, and rejects as fetch does when aborted.
  const silent = ((_url: URL, init?: RequestInit) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as unknown as typeof fetch;
  const p = new Patience(undefined, 40);
  const started = performance.now();
  setTimeout(() => p.bytes(), 25);
  await assert.rejects(readSite(at('f.mesh'), { fetcher: silent, signal: p.signal }), (err: Error) => err instanceof OutOfPatience && /no data for 0 seconds/.test(err.message));
  assert.ok(performance.now() - started >= 60, 'the byte at 25 ms started the wait again');

  const outer = new AbortController();
  const q = new Patience(outer.signal, 10_000);
  const read = readSite(at('g.mesh'), { fetcher: silent, signal: q.signal });
  const why = new Error('another show');
  outer.abort(why);
  await assert.rejects(read, (err) => err === why);
  // The caller's own abort says nothing about the file.
  const s = server([() => pieces(1)]);
  await readSite(at('g.mesh'), s);
  assert.deepEqual(s.caches, ['default']);
  // One given up on may be stuck in the cache.
  const r = server([() => pieces(1)]);
  await readSite(at('f.mesh'), r);
  assert.deepEqual(r.caches, ['reload']);

  const ended = new Patience(undefined, 10);
  ended.end();
  await new Promise((done) => setTimeout(done, 25));
  assert.equal(ended.signal.aborted, false);
});
