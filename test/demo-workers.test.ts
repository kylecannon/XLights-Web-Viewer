// The demo show as the page makes it: in a pool of web workers
// (src/web/demo/index.ts makeInWorkers), each running build.ts jobRunner.
// Node has no web workers, so globalThis.Worker is a stand-in that runs a
// handler in this thread and posts its replies back as tasks, as a worker
// would. A cheap handler checks the pool: every block asked for once, done
// with 1, 2 and 6 workers whichever brings the last piece, every worker
// terminated at the end, on abort, on an error and when the song fails to
// load (the page fetches it meanwhile; here a stand-in gives it). The real
// jobRunner then makes the whole show through six of them, with the song read
// from disk, and the frames read back as rendered. And the page's camera fit
// (Player.fitCamera), which the demo's saved camera follows when the window
// changes shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { browserFileAccess, openFseq } from '../src/core/fseq.ts';
import type { LayoutCamera } from '../src/core/layout.ts';
import { blockRenderer, FSEQ_PLAN, jobRunner } from '../src/web/demo/build.ts';
import type { PostReply, WorkerJob, WorkerReply } from '../src/web/demo/build.ts';
import { DEMO_CAMERA, DEMO_TITLE, demoFiles, demoProgress, demoShow, SONG_FILE, SONG_URL } from '../src/web/demo/index.ts';
import type { DemoProgress } from '../src/web/demo/index.ts';
import { SONG_BYTES } from '../src/web/demo/song.ts';
import { forgetDownloads } from '../src/web/download.ts';
import { cameraFor, CHANNEL_COUNT, yardFiles } from '../src/web/demo/yard.ts';
import { loadShowLayout } from '../src/core/show.ts';
import { Player } from '../src/web/player.ts';

type Handler = (job: WorkerJob, post: PostReply) => Promise<void>;

// The song: four bytes, at once; or the real file, as the page fetches it.
const cheapSong = (): Promise<Blob> => Promise.resolve(new Blob(['song']));
const songFile = async (url: URL): Promise<Blob> => new Blob([await fs.promises.readFile(url)], { type: 'audio/mpeg' });

class FakeWorker {
  static handler: () => Handler = () => cheap;
  static made: FakeWorker[] = [];
  onmessage: ((e: { data: WorkerReply }) => void) | null = null;
  onerror: ((e: { message: string; preventDefault(): void }) => void) | null = null;
  terminated = false;
  readonly jobs: WorkerJob[] = [];
  private readonly run = FakeWorker.handler();
  private queue: Promise<void> = Promise.resolve();

  readonly url: URL;
  readonly options: { type?: string; name?: string };

  constructor(url: URL, options: { type?: string; name?: string }) {
    this.url = url;
    this.options = options;
    FakeWorker.made.push(this);
  }

  // One job after another, each reply a task of its own, none after terminate().
  postMessage(job: WorkerJob): void {
    this.jobs.push(job);
    const post: PostReply = (reply) => {
      setTimeout(() => {
        if (!this.terminated) this.onmessage?.({ data: reply });
      });
    };
    this.queue = this.queue.then(() => (this.terminated ? undefined : this.run(job, post)));
  }

  terminate(): void {
    this.terminated = true;
  }
}

// Two bytes a block, saying which block it is.
const cheap: Handler = async (job, post) => {
  await Promise.resolve();
  if (job.type === 'yard') post({ type: 'yard', files: { rgbeffects: 'r', networks: 'n', obj: 'o', mtl: 'm', settings: 's' }, extents: [[0, 0, 0]] });
  else {
    for (let k = job.from; k < job.to; k++) post({ type: 'block', index: k, bytes: new Uint8Array([k & 255, k >> 8]) });
    post({ type: 'done' });
  }
};

async function withWorkers<T>(handler: () => Handler, body: () => Promise<T>): Promise<T> {
  const g = globalThis as { Worker?: unknown };
  const before = g.Worker;
  g.Worker = FakeWorker;
  FakeWorker.handler = handler;
  FakeWorker.made = [];
  try {
    return await body();
  } finally {
    g.Worker = before;
  }
}

const TOTAL = FSEQ_PLAN.blocks.length;

for (const count of [1, 2, 6]) {
  test(`demo workers: ${count} worker(s) make every block once and the yard, then all stop`, { timeout: 20000 }, async () => {
    const progress: number[] = [];
    const files = await withWorkers(
      () => cheap,
      () => demoFiles({ aspect: 1.5, workers: count, readSong: cheapSong, onProgress: (p) => progress.push(demoProgress(p).fraction) }),
    );
    const made = FakeWorker.made;
    assert.equal(made.length, count);
    for (const w of made) {
      assert.equal(w.terminated, true, 'terminated');
      assert.equal(w.options.type, 'module');
      assert.match(w.url.pathname, /\/demo\/worker\.ts$/);
    }
    const jobs = made.flatMap((w) => w.jobs);
    assert.equal(await files.get('Jingle Bells.mp3')!.text(), 'song');
    assert.deepEqual(
      jobs.filter((j) => j.type === 'yard'),
      [{ type: 'yard', aspect: 1.5 }],
    );
    const asked = new Array<number>(TOTAL).fill(0);
    for (const j of jobs) if (j.type === 'blocks') for (let k = j.from; k < j.to; k++) asked[k]++;
    assert.ok(
      asked.every((n) => n === 1),
      'every block asked for exactly once',
    );
    assert.ok(Math.abs(progress[progress.length - 1] - 1) < 1e-9, 'progress ends at 1');
    // The blocks in order after the header, each where its table entry says.
    const fseq = new Uint8Array(await files.get(`${DEMO_TITLE}.fseq`)!.arrayBuffer());
    const body = fseq.subarray(fseq.length - 2 * TOTAL);
    for (let k = 0; k < TOTAL; k++) assert.deepEqual([body[2 * k], body[2 * k + 1]], [k & 255, k >> 8], `block ${k}`);
    assert.equal(await files.get('xlights_rgbeffects.xml')!.text(), 'r');
  });
}

test('demo workers: aborting stops every worker at once, with an AbortError, and asks for nothing more', { timeout: 20000 }, async () => {
  const ac = new AbortController();
  let jobsAtAbort = -1;
  await withWorkers(
    () => cheap,
    async () => {
      const run = demoFiles({
        aspect: 1,
        workers: 6,
        readSong: cheapSong,
        signal: ac.signal,
        onProgress: (p) => {
          if (p.blocks > 0.3 * p.allBlocks && !ac.signal.aborted) {
            ac.abort();
            jobsAtAbort = FakeWorker.made.reduce((s, w) => s + w.jobs.length, 0);
          }
        },
      });
      await assert.rejects(run, (err: Error) => err.name === 'AbortError');
      await new Promise((r) => setTimeout(r, 50));
    },
  );
  assert.equal(FakeWorker.made.length, 6);
  assert.ok(FakeWorker.made.every((w) => w.terminated));
  assert.equal(
    FakeWorker.made.reduce((s, w) => s + w.jobs.length, 0),
    jobsAtAbort,
  );
});

test('demo workers: a worker that fails stops them all with its message', { timeout: 20000 }, async () => {
  const failing: Handler = async (job, post) => {
    if (job.type === 'blocks' && job.from > 100) post({ type: 'error', message: 'out of memory' });
    else await cheap(job, post);
  };
  await withWorkers(
    () => failing,
    () => assert.rejects(demoFiles({ aspect: 1, workers: 3, readSong: cheapSong }), /out of memory/),
  );
  assert.ok(FakeWorker.made.every((w) => w.terminated));
});

test('demo workers: a song that does not load stops them all with its reason; an abort reaches the song\'s fetch', { timeout: 20000 }, async () => {
  let songSignal: AbortSignal | undefined;
  await withWorkers(
    () => cheap,
    () =>
      assert.rejects(
        demoFiles({
          aspect: 1,
          workers: 3,
          readSong: (_url, signal) => {
            songSignal = signal;
            return new Promise((_, reject) => setTimeout(() => reject(new Error('its song did not load (HTTP 404)')), 5));
          },
        }),
        /HTTP 404/,
      ),
  );
  assert.ok(FakeWorker.made.every((w) => w.terminated));
  assert.equal(songSignal?.aborted, true, 'the shared signal is aborted once the show failed');
  const ac = new AbortController();
  let aborted = false;
  await withWorkers(
    () => cheap,
    async () => {
      const run = demoFiles({
        aspect: 1,
        workers: 2,
        signal: ac.signal,
        readSong: (_url, signal) =>
          new Promise((_, reject) =>
            signal.addEventListener('abort', () => {
              aborted = true;
              reject(signal.reason as Error);
            }),
          ),
      });
      ac.abort();
      await assert.rejects(run, (err: Error) => err.name === 'AbortError');
    },
  );
  assert.ok(aborted, 'the song fetch saw the abort');
  assert.ok(FakeWorker.made.every((w) => w.terminated));
});

// The site's song, handed over a part at a time: send(n) more bytes of it.
function slowSong(t: { after(fn: () => void): void }): { send(bytes: number): Promise<void>; aborted: () => boolean; asked: URL[] } {
  const file = new Uint8Array(fs.readFileSync(SONG_URL));
  const asked: URL[] = [];
  let to!: ReadableStreamDefaultController<Uint8Array>;
  let signal: AbortSignal | undefined;
  let at = 0;
  const real = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = real;
    forgetDownloads();
  });
  globalThis.fetch = (async (url: URL, init: RequestInit) => {
    asked.push(url);
    signal = init.signal ?? undefined;
    return new Response(new ReadableStream<Uint8Array>({ start: (c) => void (to = c) }));
  }) as unknown as typeof fetch;
  return {
    asked,
    aborted: () => signal?.aborted === true,
    send: async (bytes) => {
      to.enqueue(file.slice(at, (at += bytes)));
      if (at >= file.length) to.close();
      await new Promise((r) => setTimeout(r, 5));
    },
  };
}

test('demoShow: ready with the start of the song, whose rest goes on coming whatever the page opens next, and fills the folder in', { timeout: 20000 }, async (t) => {
  const s = slowSong(t);
  const turn = new AbortController();
  const told: DemoProgress[] = [];
  await withWorkers(
    () => cheap,
    async () => {
      let show: Awaited<ReturnType<typeof demoShow>> | undefined;
      const making = demoShow({ aspect: 1, workers: 2, signal: turn.signal, onProgress: (p) => told.push(p) }).then((x) => (show = x));
      while ((told.at(-1)?.blocks ?? 0) < TOTAL) await new Promise((r) => setTimeout(r, 5));
      await s.send(100_000);
      assert.equal(show, undefined, 'the blocks are all made and the song has hardly begun');
      assert.match(demoProgress(told.at(-1)!).text, /^Getting the song… 0\.1 of \d\.\d MB$/);
      await new Promise((r) => setTimeout(r, 300)); // long enough to know the rate
      await s.send(400_000);
      await making;
      const { folder, song } = show!;
      assert.ok(song && song.state === 'loading' && song.got === 500_000);
      const file = async (): Promise<Blob> => (await folder.file(SONG_FILE))!.blob();
      assert.equal((await file()).size, 500_000);
      // Another open: it stops a demo being made, and this one is.
      turn.abort();
      assert.equal(s.aborted(), false);
      await s.send(SONG_BYTES - 500_000);
      assert.equal(song.state, 'done');
      assert.equal((await file()).size, SONG_BYTES, 'opened again from the list, it has all of its song');
      assert.equal(s.asked.length, 1);
    },
  );
  const fractions = told.map((p) => demoProgress(p).fraction);
  assert.ok(Math.max(...fractions) === 1 && fractions[0] < 0.01);
});

test('demoShow: an open begun while it is being made stops the song too; demoFiles waits for all of it', { timeout: 20000 }, async (t) => {
  const s = slowSong(t);
  const turn = new AbortController();
  await withWorkers(
    () => cheap,
    async () => {
      const making = demoShow({ aspect: 1, workers: 2, signal: turn.signal });
      await new Promise((r) => setTimeout(r, 5));
      await s.send(10_000);
      turn.abort(new DOMException('A newer open began.', 'AbortError'));
      await assert.rejects(making, (err: Error) => err.name === 'AbortError');
      assert.equal(s.aborted(), true);
    },
  );
  const whole = slowSong(t);
  await withWorkers(
    () => cheap,
    async () => {
      let files: Map<string, Blob> | undefined;
      const making = demoFiles({ aspect: 1, workers: 2 }).then((f) => (files = f));
      await new Promise((r) => setTimeout(r, 300));
      await whole.send(500_000);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(files, undefined);
      await whole.send(SONG_BYTES - 500_000);
      await making;
      assert.equal(files!.get(SONG_FILE)!.size, SONG_BYTES);
    },
  );
});

test('demoProgress: tenths of the sequence, then the song in megabytes, and a bar of the two together', () => {
  const p = { blocks: 0, allBlocks: 200, song: 0, songNeeded: 2_000_000 };
  assert.deepEqual(demoProgress(p), { text: 'Building the demo show… 0%', fraction: 0 });
  assert.deepEqual(demoProgress({ ...p, blocks: 99, song: 500_000 }), { text: 'Building the demo show… 40%', fraction: (0.495 + 0.25) / 2 });
  assert.deepEqual(demoProgress({ ...p, blocks: 200, song: 100_000, songNeeded: 160_000 }), { text: 'Getting the song… 0.1 of 0.2 MB', fraction: (1 + 0.625) / 2 });
  assert.deepEqual(demoProgress({ ...p, blocks: 200, song: 900_000, songNeeded: 160_000 }), { text: 'Building the demo show… 100%', fraction: 1 });
});

test('demo workers: a worker that cannot start stops them all', { timeout: 20000 }, async () => {
  const run = withWorkers(
    () => cheap,
    async () => {
      const p = demoFiles({ aspect: 1, workers: 2, readSong: cheapSong });
      const w = FakeWorker.made[1];
      let prevented = false;
      w.onerror?.({ message: '', preventDefault: () => (prevented = true) });
      await assert.rejects(p, /failed to start/);
      assert.ok(prevented);
    },
  );
  await run;
  assert.ok(FakeWorker.made.every((w) => w.terminated));
});

test('demo workers: six real workers (jobRunner) make the show the page plays, frames as rendered, the camera fitted to any aspect', { timeout: 120000 }, async () => {
  const show = await withWorkers(jobRunner, () => demoShow({ aspect: 16 / 9, workers: 6, readSong: songFile }));
  assert.equal(FakeWorker.made.length, 6);
  assert.ok(FakeWorker.made.every((w) => w.terminated));
  const read = async (name: string): Promise<Blob> => {
    const f = await show.folder.file(name);
    assert.ok(f, name);
    return f.blob();
  };
  assert.equal((await read(SONG_FILE)).size, SONG_BYTES);
  const fseq = await openFseq(browserFileAccess(await read(`${DEMO_TITLE}.fseq`)));
  assert.equal(fseq.info.compression, 'zlib');
  assert.equal(fseq.info.channelCount, CHANNEL_COUNT);
  assert.deepEqual(
    fseq.info.framesPerBlock,
    FSEQ_PLAN.blocks.map(([, n]) => n),
  );
  const render = blockRenderer();
  for (const k of [0, 1, 23, 24, 500, TOTAL - 1]) {
    const raw = render(k);
    const [first, count] = FSEQ_PLAN.blocks[k];
    for (let j = 0; j < count; j++) {
      const frame = await fseq.readFrame(first + j);
      assert.ok(
        frame.every((v, i) => v === raw[j * CHANNEL_COUNT + i]),
        `frame ${first + j}`,
      );
    }
  }
  const yard = yardFiles(16 / 9);
  assert.equal(await (await read('xlights_rgbeffects.xml')).text(), yard.rgbeffects);
  assert.equal(await (await read('demo-house.obj')).text(), yard.obj);
  // The worker's corner points fit the camera as this thread's do.
  for (const aspect of [16 / 9, 390 / 844, 844 / 390, 1]) assert.deepEqual(show.camera(aspect), cameraFor(aspect));
  assert.equal(show.camera(0), null);
  const cams = loadShowLayout(yard.rgbeffects).cameras;
  assert.deepEqual(
    cams.map((c) => [c.name, c.angleX, c.panY, c.distance]),
    [[DEMO_CAMERA, ...Object.values(cameraFor(16 / 9)!)]],
  );
});

// ------------------------------------------------------------------ Player.fitCamera

const CAM: LayoutCamera = {
  name: DEMO_CAMERA,
  is3d: true,
  posX: 0,
  posY: 0,
  posZ: 0,
  angleX: 14,
  angleY: 0,
  angleZ: 0,
  distance: -4000,
  zoom: 1,
  panX: 0,
  panY: 100,
  panZ: 0,
  zoomCorrX: 0,
  zoomCorrY: 0,
};

// fitCamera and what it touches, on a Player with no canvas or renderer.
function bareFitter(at: LayoutCamera) {
  const p = Object.create(Player.prototype) as Record<string, unknown>;
  let view = { ...at };
  const states: Record<string, unknown>[] = [];
  const canvas = { width: 1400, height: 900 };
  Object.assign(p, {
    canvas,
    cameraList: [{ ...CAM }, { ...CAM, name: 'Default', distance: -2000 }],
    cameraIndex: 0,
    cameraFit: null,
    flight: { active: false },
    snapshot: { cameraMoved: false },
    controller: {
      current: () => view,
      set: (c: LayoutCamera) => {
        view = { ...c };
        (Player.prototype as unknown as { cameraChanged(): void }).cameraChanged.call(p);
      },
    },
    update: (s: Record<string, unknown>) => {
      states.push(s);
      Object.assign(p.snapshot as object, s);
    },
  });
  const player = p as unknown as Player;
  return {
    player,
    canvas,
    view: () => view,
    saved: () => (p.cameraList as LayoutCamera[])[0],
    states,
    refit: () => (Player.prototype as unknown as { refitCamera(): void }).refitCamera.call(p),
  };
}

const fit = (aspect: number): Partial<LayoutCamera> => ({ distance: Math.round(-4000 / Math.min(1, aspect)) });

test('Player.fitCamera: on the fitted camera the view follows the window; moved off it, only the saved camera changes', () => {
  const a = bareFitter(CAM);
  a.player.fitCamera(DEMO_CAMERA, fit);
  assert.equal(a.saved().distance, -4000, '1400x900 keeps the fit it had');
  a.canvas.width = 390;
  a.canvas.height = 844;
  a.refit();
  assert.equal(a.saved().distance, Math.round(-4000 / (390 / 844)));
  assert.deepEqual(a.view(), a.saved(), 'the view went with it');
  assert.ok(a.states.every((s) => s.cameraMoved !== true));

  const moved = { ...CAM, angleY: 30 };
  const b = bareFitter(moved);
  b.player.fitCamera(DEMO_CAMERA, fit);
  b.canvas.width = 390;
  b.canvas.height = 844;
  b.refit();
  assert.equal(b.saved().distance, Math.round(-4000 / (390 / 844)), 'Back to camera lands on the new fit');
  assert.deepEqual(b.view(), moved, 'the view the person moved to stays');
});
