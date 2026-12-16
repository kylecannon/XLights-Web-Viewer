// Which load puts its show on screen when opens overlap (Player.load in
// src/web/player.ts, and the stand-in in src/web/ui/fake-player.ts), and the
// page's account of the sequence on screen (src/web/opens.ts, as
// src/web/app.tsx openEntry uses it): what the lights send, what Try again
// repeats, the files watched. A newer open that fails, or that opens a folder
// of several sequences, never loads, so the older load still ends on screen
// and the account must follow it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../src/web/player.ts';
import { FakePlayer } from '../src/web/ui/fake-player.ts';
import { Opens } from '../src/web/opens.ts';
import type { Turn } from '../src/web/opens.ts';
import { openFseq } from '../src/core/fseq.ts';
import { zstdBlockDecoder } from '../src/web/zstd.ts';
import type { FseqFile } from '../src/core/fseq.ts';
import type { ShowInputs } from '../src/web/types.ts';
import { buildV2, makeFrames, memoryAccess } from './fixtures/make.ts';

const LAYOUT = '<xrgb><models type="rgb_effects"/></xrgb>';
const NETWORKS = '<Networks/>';

async function fseq(): Promise<FseqFile> {
  return openFseq(memoryAccess(buildV2({ channelCount: 3, frames: makeFrames(4, 3) }).bytes), zstdBlockDecoder);
}

// A layout file whose read waits until let go: the load is still under way
// (as one waiting for its song to decode is) until then.
function slowText(text: string): { blob: Blob; release: () => void; fail: (err: Error) => void } {
  let release = (): void => undefined;
  let fail = (_err: Error): void => undefined;
  const read = new Promise<string>((res, rej) => {
    release = () => res(text);
    fail = rej;
  });
  return { blob: { text: () => read } as unknown as Blob, release, fail };
}

async function inputs(label: string, rgbeffects: Blob = new Blob([LAYOUT])): Promise<ShowInputs> {
  return { sequence: { name: `${label}.fseq`, size: 1 }, fseq: await fseq(), rgbeffects, networks: new Blob([NETWORKS]), label };
}

// Player.load on its own: no canvas, renderer or song. start() is the moment
// a show goes on screen; it records the label and nothing else.
function bareLoader(): { load: Player['load']; started: string[]; status: () => string } {
  const started: string[] = [];
  const p = Object.create(Player.prototype) as Record<string, unknown>;
  let snapshot = { status: 'ready', message: undefined as string | undefined, label: 'S0' };
  Object.assign(p, {
    disposed: false,
    loadToken: 0,
    resumePoint: null,
    clock: null,
    shownKey: 'S0',
    loadingKey: '',
    blockDecoder: zstdBlockDecoder,
    holdLoadError: null,
    snapshot,
    endRecording: () => undefined,
    update: (changes: Partial<typeof snapshot>) => {
      snapshot = { ...snapshot, ...changes };
      p.snapshot = snapshot;
    },
    meshBatches: async () => [],
    start: (label: string) => {
      started.push(label);
    },
  });
  const load = (Player.prototype.load as Player['load']).bind(p as unknown as Player);
  return { load, started, status: () => snapshot.status };
}

test('a load no later load replaced puts its show on screen and says so, whatever the page opened meanwhile', async () => {
  const p = bareLoader();
  const a = slowText(LAYOUT);
  const loading = p.load(await inputs('A', a.blob));
  // Meanwhile the page opens B, which fails before it loads, or a folder of
  // several sequences, which shows the list: neither calls load.
  a.release();
  assert.equal(await loading, true, 'A is on screen, so A is what the page must keep');
  assert.deepEqual(p.started, ['A']);
});

test('a load a later load replaced resolves false and never shows', async () => {
  const p = bareLoader();
  const a = slowText(LAYOUT);
  const loadingA = p.load(await inputs('A', a.blob));
  const loadingB = p.load(await inputs('B'));
  assert.equal(await loadingB, true);
  a.release();
  assert.equal(await loadingA, false, 'A was replaced: the page keeps B');
  assert.deepEqual(p.started, ['B']);
});

test('a load that fails resolves false: the show on screen stays', async () => {
  const p = bareLoader();
  const a = slowText(LAYOUT);
  const loading = p.load(await inputs('A', a.blob));
  a.fail(new Error('the file ended early'));
  assert.equal(await loading, false);
  assert.deepEqual(p.started, []);
  assert.equal(p.status(), 'error');
});

test('the stand-in player resolves the same way: true on screen, false replaced or failed', async () => {
  const fake = new FakePlayer();
  fake.loadDelayMs = 5;
  const blob = (label: string): ShowInputs => ({ sequence: Object.assign(new Blob([]), { name: `${label}.fseq` }), label });
  assert.equal(await fake.load(blob('A')), true);
  const a = fake.load(blob('B'));
  const c = fake.load(blob('C'));
  assert.deepEqual(await Promise.all([a, c]), [false, true]);
  assert.equal(fake.getState().label, 'C');
  fake.failNextLoad('the file ended early');
  assert.equal(await fake.load(blob('D')), false);
  fake.dispose();
});

// ------------------------------------------------------------------ the page

// The page's opens as app.tsx runs them, over the stand-in player: an open
// reads the sequence's files (here a promise the test settles), stops if a
// newer open began meanwhile, else loads through its turn, and keeps the
// account of the sequence on screen only when that load put it there. The
// newest open's error is the one shown. A folder of one sequence opens it in
// the folder's turn; of several, it only lists them.
class Page {
  readonly player = new FakePlayer();
  readonly opens = new Opens();
  // What the lights send, what Try again repeats, the .fseq watched.
  lights = '';
  retry = '';
  watched = '';
  error: string | undefined;
  list: string[] = [];

  constructor() {
    this.player.loadDelayMs = 150; // long enough for the newer open to end first
  }

  async openEntry(name: string, read: Promise<unknown> = Promise.resolve(), turn: Turn = this.opens.begin()): Promise<void> {
    this.error = undefined;
    try {
      await read;
      if (!turn.latest) return;
      await turn.load(
        () => this.player.load({ sequence: Object.assign(new Blob([]), { name: `${name}.fseq` }), label: name }),
        () => {
          this.lights = name;
          this.retry = name;
          this.watched = `${name}.fseq`;
        },
      );
    } catch (err) {
      if (turn.latest) this.error = `${name}: ${(err as Error).message}`;
    }
  }

  async openFolder(sequences: string[]): Promise<void> {
    const turn = this.opens.begin();
    await Promise.resolve();
    if (!turn.latest) return;
    this.list = sequences;
    if (sequences.length === 1) await this.openEntry(sequences[0], Promise.resolve(), turn);
  }

  get onScreen(): string {
    const s = this.player.getState();
    return s.status === 'ready' ? s.label : `${s.status} ${s.label}`;
  }

  // Every part of the account names the sequence on screen.
  assertAgrees(name: string): void {
    assert.equal(this.onScreen, name);
    assert.deepEqual({ lights: this.lights, retry: this.retry, watched: this.watched }, { lights: name, retry: name, watched: `${name}.fseq` });
  }
}

// S0 on screen, then A picked: resolves once A's files are read and its load
// is under way (the song decoding, in the page), with A's open still pending.
// (Wrapped: an async function would wait for a promise it returns.)
async function pickWhileLoading(page: Page): Promise<{ opening: Promise<void> }> {
  await page.openEntry('S0');
  page.assertAgrees('S0');
  const opening = page.openEntry('A');
  while (page.player.getState().status !== 'loading') await new Promise((r) => setTimeout(r, 1));
  assert.equal(page.player.getState().label, 'A');
  return { opening };
}

test('page: A loading, a newer open fails before it loads: A goes on screen and the lights, Try again and the watch follow A', async () => {
  const page = new Page();
  const { opening } = await pickWhileLoading(page);
  await page.openEntry('B', Promise.reject(new Error('the file ended early')));
  assert.equal(page.error, 'B: the file ended early', "the newest open's error shows");
  assert.equal(page.onScreen, 'loading A');
  assert.equal(page.lights, 'S0', 'A is not on screen yet: the lights stay on S0');
  await opening;
  page.assertAgrees('A');
  assert.equal(page.error, 'B: the file ended early', 'A going on screen leaves B’s error up');
  page.player.dispose();
});

test('page: A loading, a folder of several sequences opens: A goes on screen and the account follows A', async () => {
  const page = new Page();
  const { opening } = await pickWhileLoading(page);
  await page.openFolder(['X', 'Y']);
  assert.deepEqual(page.list, ['X', 'Y']);
  await opening;
  page.assertAgrees('A');
  page.player.dispose();
});

test('page: A loading, a newer open loads B: B replaces A, whose load changes nothing', async () => {
  const page = new Page();
  const { opening } = await pickWhileLoading(page);
  await page.openEntry('B');
  page.assertAgrees('B');
  await opening;
  page.assertAgrees('B');
  page.player.dispose();
});

test('Opens: a newer open aborts the turn before it at once (the demo show stops its workers on it), and only that one', () => {
  const opens = new Opens();
  const a = opens.begin();
  assert.equal(a.signal.aborted, false);
  const b = opens.begin();
  assert.equal(a.signal.aborted, true);
  assert.equal((a.signal.reason as Error).name, 'AbortError');
  assert.equal(a.latest, false);
  assert.equal(b.signal.aborted, false);
  assert.equal(b.latest, true);
});

test('page: a newer open still reading when A goes on screen, then loading: the account follows each in turn', async () => {
  const page = new Page();
  const { opening } = await pickWhileLoading(page);
  let read = (): void => undefined;
  const reading = page.openEntry('B', new Promise<void>((r) => (read = r)));
  await opening;
  page.assertAgrees('A');
  read();
  await reading;
  page.assertAgrees('B');
  page.player.dispose();
});
