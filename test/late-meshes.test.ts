// The meshes that come after a show's first frame: which they are
// (src/web/builtin-meshes.ts planDmxMeshes) and how they are brought
// (src/web/late-meshes.ts): progress that never goes back, one mesh handed
// over at a time, one retry by itself and then a failure to try again from
// where it stopped, a stall, a pack that is not what it should be, waiting for
// something else first, Data Saver, and stopping at once when another show
// opens. What the player does with them is in test/late-load.test.ts.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { forgetDownloads } from '../src/web/download.ts';
import { lateBounds, planDmxMeshes, siteMeshes } from '../src/web/builtin-meshes.ts';
import type { DmxMeshPlan } from '../src/web/builtin-meshes.ts';
import { builtinsAmong, readDmxMeshes } from '../src/web/dmx-meshes.ts';
import { LateMeshes } from '../src/web/late-meshes.ts';
import type { LateMesh, LateOptions, UnpackJob, UnpackReply } from '../src/web/late-meshes.ts';
import { unpackMesh } from '../src/web/mesh-unpack.ts';
import { MESH_PACKS, MESH_TEXTURES } from '../src/web/meshpacks/index.ts';
import { parseObj } from '../src/web/mesh.ts';
import type { FileResolver } from '../src/web/types.ts';

// What planDmxMeshes asks for early goes nowhere here.
globalThis.fetch = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;
beforeEach(forgetDownloads);

const HEAD = 'Skull/SkullHead.obj';
const JAW = 'Skull/SkullJaw.obj';
const EYE = 'Skull/Eyeball.obj';
const SKULL = [HEAD, JAW, EYE];
const nameOf = (url: URL): string => url.pathname.split('/').pop()!;
const SKULL_BYTES = MESH_PACKS[HEAD].bytes + MESH_PACKS[JAW].bytes + MESH_PACKS[EYE].bytes + MESH_TEXTURES['Skull/SkullHead/Stone_Brushed_Khaki.jpg'].bytes * 2;

// The site: each file from the repository, in pieces of 32 KB, unless answer
// says otherwise for the nth request of it.
function site(answer: (name: string, nth: number, signal: AbortSignal) => Response | Promise<Response> | undefined = () => undefined) {
  const asked: string[] = [];
  const reloaded: string[] = [];
  const fetcher = (async (url: URL, init: RequestInit) => {
    const name = nameOf(url);
    asked.push(name);
    if (init.cache === 'reload') reloaded.push(name);
    init.signal?.throwIfAborted();
    const other = answer(name, asked.filter((n) => n === name).length, init.signal!);
    if (other) return other;
    return stream(new Uint8Array(fs.readFileSync(url)));
  }) as unknown as typeof fetch;
  return { fetcher, asked, reloaded };
}

function stream(bytes: Uint8Array, stopAt = bytes.length, then: 'close' | 'error' | 'hang' = 'close', signal?: AbortSignal): Response {
  let at = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(c) {
        if (at < stopAt) {
          c.enqueue(bytes.slice(at, (at = Math.min(stopAt, at + 32_768))));
          return;
        }
        if (then === 'close') c.close();
        else if (then === 'error') c.error(new TypeError('network lost'));
        else return new Promise<void>((done) => signal?.addEventListener('abort', () => (c.error(signal.reason), done())));
      },
    }),
  );
}

const packBytes = (rel: string): Uint8Array => new Uint8Array(fs.readFileSync(MESH_PACKS[rel].url));
const decode = async () => ({ width: 4, height: 4 }) as unknown as ImageBitmap;

// The meshes with what each change showed, and settled() for the end of it.
function bring(rels: string[], o: Partial<LateOptions> & { fetcher: typeof fetch }) {
  const seen: { state: string; got: number }[] = [];
  let wake = (): void => undefined;
  const late: LateMeshes = new LateMeshes(rels, {
    decode,
    retryMs: 5,
    changed: () => {
      seen.push({ state: late.state, got: late.got });
      wake();
    },
    ...o,
  });
  const until = async (done: () => boolean): Promise<void> => {
    while (!done()) await new Promise<void>((r) => (wake = r));
  };
  return { late, seen, until };
}

test('which meshes come late: a Skull\'s, and only where nothing drawn at once needs them', async () => {
  const none = async () => undefined;
  const plan = async (models: string[][], inShow: FileResolver): Promise<DmxMeshPlan> => planDmxMeshes(models, await builtinsAmong(models.flat(), inShow));
  const skull = SKULL.map((r) => `/meshobjects/${r}`);
  const head = ['MovingHeadBase', 'MovingHeadYoke', 'MovingHead'].map((n) => `/meshobjects/SimpleMovingHead/${n}.obj`);
  const both = await plan([skull, head], none);
  assert.deepEqual(both.now, head);
  assert.deepEqual([...both.late], SKULL.map((r) => [r, [`/meshobjects/${r}`]]));
  // The bounds are what parseObj reads from each .obj.
  const bounds = lateBounds(both.late);
  assert.deepEqual([...bounds.keys()], skull);
  const jaw = parseObj(fs.readFileSync(new URL('../src/web/meshobjects/Skull/SkullJaw.obj', import.meta.url), 'utf8')).bounds;
  assert.deepEqual(bounds.get(`/meshobjects/${JAW}`), jaw);

  // A Servo 3D that draws the eyeball on its own needs it at once.
  assert.deepEqual((await plan([skull, [`/meshobjects/${EYE}`]], none)).now, [`/meshobjects/${EYE}`]);
  // The show folder's own SkullHead.obj is read as any of its files is; the
  // built-in jaw still comes late, and the eyes with it.
  const own = await plan([['C:\\Show\\SkullHead.obj', 'D:\\x\\SkullJaw.obj', `/meshobjects/${EYE}`]], async (p) => (p.startsWith('C:') ? new Blob(['v 0 0 0']) : undefined));
  assert.deepEqual(own.now, ['C:\\Show\\SkullHead.obj']);
  assert.deepEqual([...own.late], [[JAW, ['D:\\x\\SkullJaw.obj']], [EYE, [`/meshobjects/${EYE}`]]]);
  // One it has and cannot open is read now, which says so.
  const shut = await plan([['SkullHead.obj']], async () => Promise.reject(new Error('gone')));
  assert.deepEqual([shut.now, shut.late.size], [['SkullHead.obj'], 0]);
  // Two names for one file are one download.
  const twice = await plan([[`/a/meshobjects/${HEAD}`], [`/b/meshobjects/${HEAD}`]], none);
  assert.deepEqual([...twice.late], [[HEAD, [`/a/meshobjects/${HEAD}`, `/b/meshobjects/${HEAD}`]]]);
  // A built-in that is no .obj has nothing to draw, so nothing waits for it.
  const mtl = await plan([[`/meshobjects/${HEAD}`, 'C:\\Show\\SkullJaw.mtl', '/meshobjects/Skull/SkullJaw/Stone_Brushed_Khaki.jpg']], none);
  assert.deepEqual([mtl.now, [...mtl.late.keys()]], [['C:\\Show\\SkullJaw.mtl', '/meshobjects/Skull/SkullJaw/Stone_Brushed_Khaki.jpg'], [HEAD]]);
  assert.deepEqual(await plan([], none), { now: [], late: new Map(), kept: new Map() });
});

test('a Skull\'s meshes arrive with their progress and are handed over one at a time, as readDmxMeshes reads them', async () => {
  const s = site();
  const { late, seen, until } = bring(SKULL, s);
  assert.deepEqual([late.label, late.total, late.got, late.state], ['the skull', SKULL_BYTES, 0, 'loading']);
  assert.equal(s.asked.length, 0, 'nothing before start()');
  late.start();
  late.start();
  const got: string[] = [];
  while (got.length < 3) {
    await until(() => {
      const m = late.take();
      if (m) got.push(m.rel);
      return m !== undefined;
    });
    assert.equal(late.state, got.length < 3 ? 'loading' : 'done', 'done once the last is taken');
  }
  assert.deepEqual([...got].sort(), [...SKULL].sort());
  assert.equal(late.take(), undefined);
  assert.equal(late.got, late.total);
  // The head's and the jaw's texture are one asset in the build (Vite), two files here.
  assert.deepEqual([...s.asked].sort(), ['Eyeball.mesh', 'SkullHead.mesh', 'SkullJaw.mesh', 'Stone_Brushed_Khaki.jpg', 'Stone_Brushed_Khaki.jpg'], 'each file once');
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].got >= seen[i - 1].got);
  assert.ok(new Set(seen.map((x) => x.got)).size > 10, 'told as it comes');

  // The same meshes the first frame would have waited for, and what it keeps
  // draws them again with nothing fetched.
  const names = SKULL.map((r) => `/meshobjects/${r}`);
  const read = await readDmxMeshes(names, async () => undefined, async () => siteMeshes(undefined, site().fetcher), decode);
  const again = await readDmxMeshes(names, async () => undefined, async () => siteMeshes(late.kept, (() => assert.fail('fetched')) as unknown as typeof fetch), decode);
  names.forEach((name, i) => {
    const [a, b] = [read[i], again[i]].map((r) => ('read' in r && r.read ? r.read : assert.fail(name)));
    assert.deepEqual(b.warnings, []);
    for (const k of ['positions', 'normals', 'uvs'] as const) assert.ok(Buffer.from(a.batch[k]!.buffer).equals(Buffer.from(b.batch[k]!.buffer)), `${name} ${k}`);
    assert.deepEqual(b.batch.groups, a.batch.groups);
    assert.deepEqual(b.batch.materials, a.batch.materials);
    assert.deepEqual(b.bounds, a.bounds);
  });
});

test('a failure is tried once more by itself, asking the server and only for what is missing; then it fails, and Try again goes on from there', async () => {
  let up = false;
  const s = site((name) => (name === 'SkullHead.mesh' && !up ? new Response('busy', { status: 503 }) : undefined));
  const { late, seen, until } = bring([HEAD, JAW], s);
  late.start();
  await until(() => late.state === 'failed');
  assert.equal(late.error, 'HTTP 503');
  assert.deepEqual(s.asked.filter((n) => n === 'SkullHead.mesh').length, 2);
  assert.equal(s.asked.filter((n) => n === 'SkullJaw.mesh').length, 1);
  assert.deepEqual(s.reloaded, ['SkullHead.mesh']);
  assert.equal(late.take()?.rel, JAW, 'the jaw did arrive');
  const before = late.got;
  assert.ok(before > MESH_PACKS[JAW].bytes);

  late.start(); // not a retry
  assert.equal(late.state, 'failed');
  up = true;
  late.retry();
  assert.deepEqual([late.state, late.error, late.got], ['loading', '', before]);
  await until(() => late.take() !== undefined);
  assert.equal(late.state, 'done');
  assert.equal(s.asked.filter((n) => n === 'SkullJaw.mesh').length, 1);
  assert.equal(s.reloaded.filter((n) => n === 'SkullHead.mesh').length, 2);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].got >= seen[i - 1].got, 'progress never goes back');
});

test('a mesh whose picture alone does not come is handed over plain after the last try, once, and again whole when Try again brings it', async () => {
  let up = false;
  const s = site((name) => (name.endsWith('.jpg') && !up ? new Response('', { status: 404 }) : undefined));
  const { late, until } = bring([JAW], s);
  const textured = (m: LateMesh | undefined): (boolean | undefined)[] => [m?.batch.materials?.some((x) => x.texture !== null)];
  late.start();
  await until(() => late.state === 'failed');
  assert.deepEqual([late.error, late.label], ['HTTP 404', 'part of the skull']);
  assert.deepEqual([textured(late.take()), late.take(), late.kept.size, late.state], [[false], undefined, 0, 'failed']);
  // Not once more for every Try again that fails.
  late.retry();
  assert.equal(late.label, 'the skull');
  await until(() => late.state === 'failed');
  assert.equal(late.take(), undefined);
  up = true;
  late.retry();
  let whole: LateMesh | undefined;
  await until(() => (whole = late.take()) !== undefined);
  assert.deepEqual([textured(whole), late.state, [...late.kept.keys()]], [[true], 'done', [JAW]]);
  assert.equal(s.asked.filter((n) => n === 'SkullJaw.mesh').length, 1, 'the mesh is asked for once');
});

test('a connection lost half way, and one where nothing comes, both fail and say why', async () => {
  const lost = bring([JAW], { ...site((name) => (name.endsWith('.mesh') ? stream(packBytes(JAW), 65_536, 'error') : undefined)) });
  lost.late.start();
  await lost.until(() => lost.late.state === 'failed');
  assert.equal(lost.late.error, 'the connection failed');
  assert.equal(lost.late.got, 65_536 + MESH_TEXTURES['Skull/SkullJaw/Stone_Brushed_Khaki.jpg'].bytes);

  const stuck = bring([JAW], { ...site((name, _n, signal) => (name.endsWith('.mesh') ? stream(packBytes(JAW), 32_768, 'hang', signal) : undefined)), stallMs: 30 });
  stuck.late.start();
  await stuck.until(() => stuck.late.state === 'failed');
  assert.match(stuck.late.error, /^no data for \d+ seconds$/);
});

test('a pack that came whole and does not unpack is asked of the server again, and never drawn', async () => {
  const wrong = packBytes(EYE);
  wrong[10_000] ^= 0xff;
  const s = site((name, nth) => (name === 'Eyeball.mesh' && nth === 1 ? stream(wrong) : undefined));
  const { late, until } = bring([EYE], s);
  late.start();
  await until(() => late.take() !== undefined);
  assert.equal(late.state, 'done');
  assert.deepEqual([s.asked, s.reloaded], [['Eyeball.mesh', 'Eyeball.mesh'], ['Eyeball.mesh']]);
});

test('nothing is asked for before what it waits for, even one that fails', async () => {
  for (const ends of ['well', 'badly']) {
    let done = (): void => undefined;
    const after = new Promise<void>((resolve, reject) => (done = ends === 'well' ? resolve : () => reject(new Error('no song'))));
    const s = site();
    const { late, until } = bring([JAW], { ...s, after });
    late.start();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual([s.asked.length, late.state], [0, 'loading'], ends);
    done();
    await until(() => late.take() !== undefined);
  }
});

test('Data Saver holds them back until asked', async () => {
  const s = site();
  const { late, until } = bring([JAW], { ...s, held: true });
  late.start();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([late.state, s.asked.length], ['held', 0]);
  late.retry();
  assert.equal(late.state, 'loading');
  await until(() => late.take() !== undefined);
  assert.equal(late.state, 'done');
});

test('cancel stops the download, the wait and the retry, and nothing more is handed over', async () => {
  let aborted = 0;
  const s = site((_name, _nth, signal) => {
    signal.addEventListener('abort', () => aborted++);
    return stream(packBytes(HEAD), 32_768, 'hang', signal);
  });
  const { late, seen } = bring([HEAD], s);
  late.start();
  while (late.got === 0) await new Promise((r) => setTimeout(r, 1));
  late.cancel();
  const n = seen.length;
  await new Promise((r) => setTimeout(r, 20)); // past retryMs
  assert.deepEqual([aborted, s.asked.length, seen.length, late.take()], [2, 2, n, undefined], 'the pack and its texture, once');

  const waiting = site();
  const w = bring([JAW], { ...waiting, after: new Promise((r) => setTimeout(r, 5)) });
  w.late.start();
  w.late.cancel();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(waiting.asked.length, 0);

  const failing = site(() => new Response('', { status: 500 }));
  const f = bring([JAW], { ...failing, retryMs: 10 });
  f.late.start();
  await new Promise((r) => setTimeout(r, 5));
  f.late.cancel();
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual([failing.asked.length, f.late.state], [2, 'loading'], 'no second try, and no failure told');
});

// A worker as the browser runs mesh-worker.ts, in this thread.
class StandInWorker {
  static made: StandInWorker[] = [];
  onmessage: ((e: { data: UnpackReply }) => void) | null = null;
  onerror: ((e: { preventDefault(): void }) => void) | null = null;
  jobs: string[] = [];
  ended = false;
  private readonly fate: 'works' | 'breaks';
  constructor(fate: 'works' | 'breaks') {
    this.fate = fate;
    StandInWorker.made.push(this);
  }
  postMessage(job: UnpackJob): void {
    this.jobs.push(job.kind);
    if (this.fate === 'breaks') setTimeout(() => this.onerror?.({ preventDefault: () => undefined }), 1);
    else void unpackMesh(job.pack, job.kind).then((obj) => this.ended || this.onmessage?.({ data: { id: job.id, obj } }));
  }
  terminate(): void {
    this.ended = true;
  }
}

test('one web worker unpacks them and ends after the last; where none can start, the page does it', async () => {
  for (const fate of ['works', 'breaks', 'throws'] as const) {
    StandInWorker.made = [];
    const makeWorker = (): Worker => {
      if (fate === 'throws') throw new Error('no workers here');
      return new StandInWorker(fate) as unknown as Worker;
    };
    const { late, until } = bring([JAW, EYE], { ...site(), makeWorker });
    late.start();
    for (let k = 0; k < 2; k++) await until(() => late.take() !== undefined);
    assert.equal(late.state, 'done', fate);
    await new Promise((r) => setTimeout(r, 1));
    if (fate === 'works') assert.deepEqual([StandInWorker.made.length, StandInWorker.made[0].jobs.length, StandInWorker.made[0].ended], [1, 2, true]);
    if (fate === 'breaks') assert.ok(StandInWorker.made.length === 1 && StandInWorker.made[0].ended, 'not started again');
  }
  // Cancelled at work: the worker is ended and the page does not take over.
  StandInWorker.made = [];
  const { late, seen } = bring([HEAD], { ...site(), makeWorker: () => new StandInWorker('works') as unknown as Worker });
  late.start();
  while (StandInWorker.made.length === 0) await new Promise((r) => setTimeout(r, 1));
  late.cancel();
  const n = seen.length;
  assert.equal(StandInWorker.made[0].ended, true);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([seen.length, late.take()], [n, undefined]);
});
