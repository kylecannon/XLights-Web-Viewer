// Reloading the open sequence when its files change: when a written file
// counts as settled (src/web/sources/watch.ts Settler, pollFiles), which
// changes reload it and when (src/web/hot-reload.ts), and the stand-in
// player's reload keeping its place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HotReload, READ_ERROR_GRACE_MS, RELOAD_STORAGE_KEY, loadReloadSwitch, saveReloadSwitch, watchedFiles } from '../src/web/hot-reload.ts';
import type { HeldBy, HotReloadDeps } from '../src/web/hot-reload.ts';
import { Settler, isShowFilesMessage, pollFiles, sameStamp } from '../src/web/sources/watch.ts';
import type { ShowFilesMessage } from '../src/web/sources/watch.ts';
import type { ShowFolder, SourceFile } from '../src/web/sources/folder.ts';
import { showRouteFolder } from '../src/web/sources/http.ts';
import type { FetchLike } from '../src/web/sources/http.ts';
import { FakePlayer } from '../src/web/ui/fake-player.ts';
import type { ShowInputs } from '../src/web/types.ts';

// A clock and timers the test moves by hand.
class Clock {
  t = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;
  now = (): number => this.t;
  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = this.next++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimeout = (h: unknown): void => {
    this.timers.delete(h as number);
  };
  // Moves time on, running each timer that falls due in order.
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    for (;;) {
      let due: [number, { at: number; fn: () => void }] | undefined;
      for (const e of this.timers) if (e[1].at <= end && (!due || e[1].at < due[1].at)) due = e;
      if (!due) break;
      this.timers.delete(due[0]);
      this.t = due[1].at;
      due[1].fn();
      await flush();
    }
    this.t = end;
    await flush();
  }
  get pending(): number {
    return this.timers.size;
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
}

// ------------------------------------------------------------------ Settler

test('a file settles once its size and date hold for the settle time', () => {
  const s = new Settler(600);
  assert.equal(s.changed('a.fseq', { size: 10, mtime: 1 }, 0), true, 'new');
  assert.equal(s.changed('a.fseq', { size: 20, mtime: 2 }, 100), false, 'already changing');
  assert.deepEqual(s.takeSettled(600), [], 'the second write restarted the wait');
  assert.deepEqual(s.takeSettled(700), [{ path: 'a.fseq', stamp: { size: 20, mtime: 2 } }]);
  assert.equal(s.size, 0, 'taken out');
  assert.deepEqual(s.takeSettled(5000), []);
});

test('a look that finds the file still growing keeps it unsettled; the same stamp does not', () => {
  const s = new Settler(600);
  s.changed('a.fseq', { size: 0, mtime: 1 }, 0);
  s.checked('a.fseq', { size: 1000, mtime: 2 }, 500);
  s.checked('a.fseq', { size: 2000, mtime: 3 }, 1000);
  assert.deepEqual(s.takeSettled(1500), [], 'still growing 500 ms ago');
  s.checked('a.fseq', { size: 2000, mtime: 3 }, 1500); // the same: the wait goes on from 1000
  assert.deepEqual(s.takeSettled(1600).map((x) => x.path), ['a.fseq']);
  s.checked('gone', null, 2000); // not changing: nothing
  assert.equal(s.size, 0);
});

test('a missing file is a stamp of its own', () => {
  assert.equal(sameStamp(null, null), true);
  assert.equal(sameStamp(null, { size: 0, mtime: 0 }), false);
  assert.equal(sameStamp({ size: 1, mtime: 2 }, { size: 1, mtime: 2 }), true);
  assert.equal(sameStamp({ size: 1, mtime: 2 }, { size: 1, mtime: 3 }), false);
  const s = new Settler(100);
  s.changed('x', { size: 5, mtime: 5 }, 0);
  s.checked('x', null, 50);
  assert.deepEqual(s.takeSettled(150), [{ path: 'x', stamp: null }]);
});

test('only well-formed show file messages are taken', () => {
  assert.equal(isShowFilesMessage({ kind: 'changing', paths: ['a'] }), true);
  assert.equal(isShowFilesMessage({ kind: 'settled', paths: [] }), true);
  assert.equal(isShowFilesMessage({ kind: 'other', paths: [] }), false);
  assert.equal(isShowFilesMessage({ kind: 'settled', paths: [1] }), false);
  assert.equal(isShowFilesMessage(null), false);
});

// ------------------------------------------------------------------ polling a folder handle

// A folder whose files' sizes and dates the test sets.
function stampFolder(files: Map<string, { size: number; modified: number }>): ShowFolder {
  return {
    name: 'show',
    kind: 'directory',
    async list() {
      return undefined;
    },
    async file(path): Promise<SourceFile | undefined> {
      const f = files.get(path);
      if (!f) return undefined;
      return { path, name: path, size: f.size, modified: f.modified, access: () => ({ size: f.size, read: async () => new Uint8Array(0) }), blob: async () => new Blob([]) };
    },
  };
}

test('pollFiles: a write over several looks is one changing and one settled, after it stops', async () => {
  const clock = new Clock();
  const files = new Map([['seq.fseq', { size: 100, modified: 1 }], ['layout.xml', { size: 5, modified: 1 }]]);
  const sent: ShowFilesMessage[] = [];
  const poll = pollFiles(stampFolder(files), ['seq.fseq', 'layout.xml', 'absent.xsq'], (m) => sent.push(m), {
    intervalMs: 1000,
    busyIntervalMs: 250,
    settleMs: 700,
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  });
  await clock.advance(3000);
  assert.deepEqual(sent, [], 'nothing changed');
  // A render: truncated, then growing every 400 ms for 2 s.
  files.set('seq.fseq', { size: 0, modified: 10 });
  for (let i = 1; i <= 5; i++) {
    await clock.advance(400);
    files.set('seq.fseq', { size: i * 1000, modified: 10 + i });
  }
  assert.deepEqual(sent, [{ kind: 'changing', paths: ['seq.fseq'] }], 'changing once, not settled while growing');
  await clock.advance(2000);
  assert.deepEqual(sent, [
    { kind: 'changing', paths: ['seq.fseq'] },
    { kind: 'settled', paths: ['seq.fseq'] },
  ]);
  await clock.advance(5000);
  assert.equal(sent.length, 2, 'the settled stamp is the new baseline');
  // A file that appears where none was.
  files.set('absent.xsq', { size: 3, modified: 50 });
  await clock.advance(3000);
  assert.deepEqual(sent.slice(2), [
    { kind: 'changing', paths: ['absent.xsq'] },
    { kind: 'settled', paths: ['absent.xsq'] },
  ]);
  poll.stop();
  assert.equal(clock.pending, 0, 'stop clears its timer');
});

test('pollFiles: a write between the read and the first look is seen against the stamps read', async () => {
  const clock = new Clock();
  // Written while the sequence loaded: the folder has the new stamp already.
  const files = new Map([['seq.fseq', { size: 200, modified: 9 }], ['layout.xml', { size: 5, modified: 1 }]]);
  const sent: ShowFilesMessage[] = [];
  const poll = pollFiles(stampFolder(files), ['seq.fseq', 'layout.xml'], (m) => sent.push(m), {
    settleMs: 700,
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    baseline: new Map([
      ['seq.fseq', { size: 100, mtime: 1 }],
      ['layout.xml', { size: 5, mtime: 1 }],
    ]),
  });
  await flush(); // the first look
  assert.deepEqual(sent, [{ kind: 'changing', paths: ['seq.fseq'] }]);
  await clock.advance(3000);
  assert.deepEqual(sent, [
    { kind: 'changing', paths: ['seq.fseq'] },
    { kind: 'settled', paths: ['seq.fseq'] },
  ]);
  poll.stop();
});

test('pollFiles: no looks while the page is hidden, one as soon as it shows again', async () => {
  const clock = new Clock();
  const files = new Map([['seq.fseq', { size: 100, modified: 1 }]]);
  const sent: ShowFilesMessage[] = [];
  let visible = true;
  let onVis: (() => void) | undefined;
  const poll = pollFiles(stampFolder(files), ['seq.fseq'], (m) => sent.push(m), {
    settleMs: 700,
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    visible: () => visible,
    onVisibility: (fn) => {
      onVis = fn;
      return () => (onVis = undefined);
    },
  });
  await clock.advance(1500);
  visible = false;
  await clock.advance(1000); // the look scheduled before hiding runs, schedules none
  assert.equal(clock.pending, 0, 'nothing scheduled while hidden');
  files.set('seq.fseq', { size: 200, modified: 2 });
  await clock.advance(10_000);
  assert.deepEqual(sent, []);
  visible = true;
  onVis?.();
  await flush();
  assert.deepEqual(sent, [{ kind: 'changing', paths: ['seq.fseq'] }], 'looked at once');
  await clock.advance(2000);
  assert.equal(sent.at(-1)?.kind, 'settled');
  poll.stop();
  assert.equal(onVis, undefined, 'stop stops listening');
});

// ------------------------------------------------------------------ HotReload

// finish(false): the reload under way says it was held back after all.
function hotReload(over: Partial<HotReloadDeps> = {}): { hot: HotReload; clock: Clock; reloads: string[][]; finish: (done?: boolean) => void; held: { by: HeldBy | undefined } } {
  const clock = new Clock();
  const reloads: string[][] = [];
  const held: { by: HeldBy | undefined } = { by: undefined };
  let finishOne: ((done: boolean) => void) | undefined;
  const hot = new HotReload({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    heldBy: () => held.by,
    reload: (paths) =>
      new Promise<boolean>((resolve) => {
        reloads.push(paths);
        finishOne = resolve;
      }),
    ...over,
  });
  return { hot, clock, reloads, finish: (done = true) => finishOne?.(done), held };
}

const FILES = ['Songs/Tune.fseq', 'Songs/Tune.xsq', 'xlights_rgbeffects.xml', 'xlights_networks.xml', 'Audio/Tune.mp3'];

test('only the open sequence\'s files and the layout reload it, names compared as xLights does', async () => {
  const { hot, reloads, finish } = hotReload();
  hot.watch(FILES, FILES[0]);
  hot.filesSettled(['Songs/Other.fseq', 'xlights-web-viewer.json', 'Backup/xlights_rgbeffects.xml', 'Songs/Tune.fseq.tmp']);
  assert.deepEqual(reloads, [], 'another sequence, the settings file, a backup and a temp file do not');
  hot.filesSettled(['XLIGHTS_RGBEFFECTS.XML']);
  assert.deepEqual(reloads, [['xlights_rgbeffects.xml']], 'the layout does, in any case');
  finish();
  await flush();
  hot.filesSettled(['Songs/Tune.xsq']);
  assert.deepEqual(reloads[1], ['Songs/Tune.xsq']);
});

test('one reload once every changing file has settled; changes during it make one more', async () => {
  const { hot, reloads, finish } = hotReload();
  hot.watch(FILES, FILES[0]);
  hot.filesChanging(['Songs/Tune.xsq', 'Songs/Tune.fseq']);
  assert.equal(hot.sequenceChanging, true);
  hot.filesSettled(['Songs/Tune.xsq']);
  assert.deepEqual(reloads, [], 'the .fseq is still being written');
  hot.filesSettled(['Songs/Tune.fseq']);
  assert.equal(reloads.length, 1);
  assert.deepEqual([...reloads[0]].sort(), ['Songs/Tune.fseq', 'Songs/Tune.xsq']);
  assert.equal(hot.sequenceChanging, false, 'being read again: the player holds frames until the new copy is on screen');
  hot.filesChanging(['Songs/Tune.fseq']);
  assert.equal(hot.sequenceChanging, true, 'written again during the reload');
  hot.filesSettled(['Songs/Tune.fseq']);
  hot.filesSettled(['Songs/Tune.xsq']);
  assert.equal(reloads.length, 1, 'not while one runs');
  hot.watch(FILES, FILES[0]); // the reload loaded: the same files, watched again
  assert.equal(hot.sequenceChanging, true, 'still written since: frames held again after the load');
  finish();
  await flush();
  assert.equal(reloads.length, 2, 'the changes during it, kept across watch(), in one more');
  finish();
  await flush();
  assert.equal(hot.sequenceChanging, false);
  assert.equal(reloads.length, 2);
});

test('a recording, then aiming, holds the reload back until it ends', async () => {
  const changes: number[] = [];
  const { hot, reloads, held } = hotReload({ changed: () => changes.push(1) });
  hot.watch(FILES, FILES[0]);
  held.by = 'recording';
  hot.filesSettled(['Songs/Tune.fseq']);
  assert.deepEqual(reloads, []);
  assert.equal(hot.waitingOn, 'recording');
  assert.equal(hot.sequenceChanging, true, 'frames stay held: the copy open is the old one');
  held.by = 'aiming'; // the recording stopped, and a flood is being aimed
  hot.holdEnded();
  assert.deepEqual(reloads, []);
  assert.equal(hot.waitingOn, 'aiming');
  held.by = undefined;
  hot.holdEnded();
  assert.equal(reloads.length, 1);
  assert.equal(hot.waitingOn, undefined);
  assert.ok(changes.length > 0, 'the page heard each change');
});

test('a recording started while the reload read the files: it hands them back and waits', async () => {
  const { hot, reloads, finish, held } = hotReload();
  hot.watch(FILES, FILES[0]);
  hot.filesSettled(['Songs/Tune.fseq', 'Songs/Tune.xsq']);
  assert.equal(reloads.length, 1);
  held.by = 'recording';
  finish(false);
  await flush();
  assert.equal(reloads.length, 1, 'not again while recording');
  assert.equal(hot.waitingOn, 'recording');
  assert.equal(hot.sequenceChanging, true);
  held.by = undefined;
  hot.holdEnded();
  assert.equal(reloads.length, 2);
  assert.deepEqual([...reloads[1]].sort(), ['Songs/Tune.fseq', 'Songs/Tune.xsq'], 'the same files');
});

test('while the person opens something else the one on screen waits, and reloads if that open fails', async () => {
  const { hot, reloads, finish } = hotReload();
  hot.watch(FILES, FILES[0]);
  hot.setOpening(true);
  hot.filesChanging(['Songs/Tune.fseq']);
  hot.filesSettled(['Songs/Tune.fseq']);
  assert.deepEqual(reloads, [], 'a reload now would cancel the open');
  assert.equal(hot.watching, true, 'still watched: the open may fail');
  assert.equal(await hot.readFailed(), true, 'its read errors are still held');
  hot.setOpening(false); // the open failed: what is on screen did not change
  assert.equal(reloads.length, 1, 'the change seen meanwhile reloads it now');
  finish();
  await flush();
  // An open that succeeds watches the new sequence's files instead.
  hot.setOpening(true);
  hot.filesSettled(['Songs/Tune.fseq']);
  hot.watch(['Songs/Other.fseq', 'xlights_rgbeffects.xml'], 'Songs/Other.fseq');
  hot.setOpening(false);
  assert.equal(reloads.length, 1, 'the one before\'s change is dropped');
  assert.equal(hot.sequenceChanging, false);
});

test('a reload that fails is quiet when another change is coming, and shown when none comes', async () => {
  const { hot, clock, reloads, finish } = hotReload();
  assert.equal(await hot.loadFailed(), false, 'nothing watched');
  hot.watch(FILES, FILES[0]);
  hot.filesSettled(['Songs/Tune.xsq']);
  assert.equal(reloads.length, 1);
  // The reload read the .fseq as xLights began rendering it.
  hot.filesChanging(['Songs/Tune.fseq']);
  assert.equal(await hot.loadFailed(), true, 'being written: another reload follows');
  finish();
  await flush();
  hot.filesSettled(['Songs/Tune.fseq']);
  assert.equal(reloads.length, 2);
  // The change shows up just after the failure.
  const soon = hot.loadFailed();
  await clock.advance(400);
  hot.filesChanging(['Songs/Tune.fseq']);
  assert.equal(await soon, true);
  hot.filesSettled(['Songs/Tune.fseq']);
  finish();
  await flush();
  assert.equal(reloads.length, 3);
  // A file that settled unreadable: nothing more changes, the error is real.
  const real = hot.loadFailed();
  await clock.advance(READ_ERROR_GRACE_MS);
  assert.equal(await real, false);
  // A frame read during a reload is always held (the reload replaces it); a
  // failed reload itself is not.
  assert.equal(await hot.readFailed(), true);
  finish();
  await flush();
  // Not a reload of its own (Try again): shown at once, whatever is changing.
  hot.filesChanging(['Songs/Tune.fseq']);
  assert.equal(await hot.loadFailed(), false);
});

test('turned off, changes are ignored and what was seen is dropped', async () => {
  const { hot, reloads } = hotReload();
  hot.watch(FILES, FILES[0]);
  hot.filesChanging(['Songs/Tune.fseq']);
  hot.setEnabled(false);
  assert.equal(hot.sequenceChanging, false);
  hot.filesSettled(['Songs/Tune.fseq']);
  hot.filesSettled(['xlights_rgbeffects.xml']);
  assert.deepEqual(reloads, []);
  assert.equal(await hot.readFailed(), false, 'a read error shows at once');
  hot.setEnabled(true);
  hot.filesSettled(['Songs/Tune.fseq']);
  assert.equal(reloads.length, 1);
});

test('opening another sequence drops what was seen for the one before', () => {
  const { hot, reloads } = hotReload();
  hot.watch(FILES, FILES[0]);
  hot.filesChanging(['Songs/Tune.fseq']);
  hot.watch([]);
  hot.filesSettled(['Songs/Tune.fseq']);
  assert.deepEqual(reloads, []);
  assert.equal(hot.watching, false);
});

test('a read error is held while a file is changing, and waits a moment for a change otherwise', async () => {
  let checks = 0;
  const { hot, clock } = hotReload({ checkNow: () => checks++ });
  assert.equal(await hot.readFailed(), false, 'nothing watched');
  hot.watch(FILES, FILES[0]);
  hot.filesChanging(['Songs/Tune.fseq']);
  assert.equal(await hot.readFailed(), true, 'being written');
  hot.watch(FILES, FILES[0]);
  hot.watch([]);
  hot.watch(FILES, FILES[0]);
  // The read beat the watcher: the change shows up within the grace.
  const early = hot.readFailed();
  assert.equal(checks, 1, 'a poll asked to look now');
  await clock.advance(300);
  hot.filesChanging(['Songs/Tune.fseq']);
  assert.equal(await early, true);
  // Nothing changes: the error is real.
  hot.watch([]);
  hot.watch(FILES, FILES[0]);
  const real = hot.readFailed();
  await clock.advance(READ_ERROR_GRACE_MS);
  assert.equal(await real, false);
  // A change to another file does not explain it... unless it is watched.
  const other = hot.readFailed();
  hot.filesChanging(['Songs/Other.fseq']);
  await clock.advance(READ_ERROR_GRACE_MS);
  assert.equal(await other, false);
});

test('the files watched: the sequence, its .xsq, song, layout and networks', () => {
  const cat = { rgbeffects: 'xlights_rgbeffects.xml', networks: 'xlights_networks.xml' };
  const entry = { path: 'Songs/Tune.fseq', name: 'Tune.fseq', title: 'Tune', folder: 'Songs', size: 1, song: { status: 'none' as const } };
  assert.deepEqual(
    watchedFiles(cat, { entry, xsqPath: 'Songs/Tune.xsq', layoutPath: 'xlights_rgbeffects.xml', networksPath: 'xlights_networks.xml', song: { status: 'found', path: 'Audio/Tune.mp3', mediaFile: 'C:\\x\\Tune.mp3' } }),
    ['Songs/Tune.fseq', 'Songs/Tune.xsq', 'xlights_rgbeffects.xml', 'xlights_networks.xml', 'Audio/Tune.mp3'],
  );
  // Embedded .xsq and layout: where a first save would put them.
  assert.deepEqual(watchedFiles({}, { entry, song: { status: 'missing', mediaFile: 'Tune.mp3' } }), [
    'Songs/Tune.fseq',
    'Songs/Tune.xsq',
    'xlights_rgbeffects.xml',
    'xlights_networks.xml',
  ]);
});

test('the switch is on unless turned off, and on clears the saved copy', () => {
  const m = new Map<string, string>();
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  assert.equal(loadReloadSwitch(store), true);
  assert.equal(loadReloadSwitch(undefined), true);
  saveReloadSwitch(store, false);
  assert.equal(m.get(RELOAD_STORAGE_KEY), 'false');
  assert.equal(loadReloadSwitch(store), false);
  saveReloadSwitch(store, true);
  assert.equal(m.has(RELOAD_STORAGE_KEY), false);
  m.set(RELOAD_STORAGE_KEY, 'not json');
  assert.equal(loadReloadSwitch(store), true);
});

// ------------------------------------------------------------------ the route's listing

test('the dev server folder lists its files again for a reload, with the new size and date', async () => {
  let size = 1000;
  let mtime = 1;
  let indexFetches = 0;
  const fetchFn: FetchLike = async (url) => {
    if (url.endsWith('__index.json')) {
      indexFetches++;
      return new Response(JSON.stringify({ files: [{ path: 'Songs/Tune.fseq', size, mtime }] }));
    }
    return new Response('', { status: 404 });
  };
  const folder = showRouteFolder('/__show/', { fetch: fetchFn });
  const before = await folder.file('Songs/Tune.fseq');
  size = 2000;
  mtime = 2;
  const stale = await folder.file('Songs/Tune.fseq');
  assert.equal(stale?.size, 1000, 'the listing is kept between reads');
  assert.equal(indexFetches, 1);
  const fresh = folder.fresh?.();
  assert.ok(fresh);
  const after = await fresh.file('Songs/Tune.fseq');
  assert.equal(indexFetches, 2);
  assert.deepEqual([before?.size, before?.modified, after?.size, after?.modified], [1000, 1, 2000, 2]);
});

test('the dev server folder told its files changed lists them again at the next look', async () => {
  const sizes = new Map([['Songs/Tune.fseq', 1000], ['Songs/Other.fseq', 3000]]);
  let indexFetches = 0;
  const fetchFn: FetchLike = async (url) => {
    if (url.endsWith('__index.json')) {
      indexFetches++;
      return new Response(JSON.stringify({ files: [...sizes].map(([path, size]) => ({ path, size, mtime: size })) }));
    }
    return new Response('', { status: 404 });
  };
  const folder = showRouteFolder('/__show/', { fetch: fetchFn });
  const tune = await folder.file('Songs/Tune.fseq');
  // Another sequence is rendered again while this one is open.
  sizes.set('Songs/Other.fseq', 4000);
  folder.forget?.();
  const other = await folder.file('Songs/Other.fseq');
  assert.equal(other?.size, 4000, 'the size now, so its reads are not cut short');
  assert.equal(indexFetches, 2);
  assert.equal(tune?.size, 1000, 'a file already handed out keeps its size');
  await folder.file('Songs/Tune.fseq');
  assert.equal(indexFetches, 2, 'listed once per change');
});

// ------------------------------------------------------------------ the stand-in player

function inputs(label: string): ShowInputs {
  return { sequence: Object.assign(new Blob([]), { name: `${label}.fseq` }), label };
}

test('FakePlayer: a reload keeps the time, play state and camera; another sequence does not', async () => {
  const p = new FakePlayer({ label: 'Demo' });
  p.loadDelayMs = 0;
  p.seek(42);
  p.setCamera('Close');
  await p.load(inputs('Demo'), { reload: true });
  let s = p.getState();
  assert.ok(Math.abs(s.time - 42) < 0.001, `time ${s.time}`);
  assert.equal(s.cameraName, 'Close');
  assert.equal(s.playing, false);
  p.play();
  await p.load(inputs('Demo'), { reload: true });
  assert.equal(p.getState().playing, true);
  await p.load(inputs('Other'), { reload: true });
  s = p.getState();
  assert.equal(s.time, 0);
  assert.equal(s.playing, false);
  p.dispose();
});
