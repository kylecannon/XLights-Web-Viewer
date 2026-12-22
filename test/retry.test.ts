// Try again: the last open the page remembers (src/web/retry.ts), the point a
// failed frame read leaves (src/web/resume.ts), and the stand-in player's
// version of both (src/web/ui/fake-player.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LastOpen } from '../src/web/retry.ts';
import { resumeFor, resumePlaying, resumeTime, takeResumePoint, withCamera } from '../src/web/resume.ts';
import { showRouteFolder } from '../src/web/sources/http.ts';
import { FakePlayer } from '../src/web/ui/fake-player.ts';
import type { ShowInputs } from '../src/web/types.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function inputs(label: string): ShowInputs {
  return { sequence: Object.assign(new Blob([]), { name: `${label}.fseq` }), label };
}

test('LastOpen runs the last open remembered, and tells when there is one', async () => {
  const seen: boolean[] = [];
  const last = new LastOpen((a) => seen.push(a));
  assert.equal(last.available, false);
  last.run(); // nothing to run: no error
  const ran: string[] = [];
  last.remember(() => void ran.push('folder'));
  last.remember(async () => {
    ran.push('entry');
  });
  assert.deepEqual(seen, [true], 'told once, when the first open is remembered');
  last.run();
  last.run();
  await Promise.resolve();
  assert.deepEqual(ran, ['entry', 'entry'], 'the latest open, again each time');
  last.forget();
  last.forget();
  assert.deepEqual(seen, [true, false]);
  last.run();
  assert.equal(ran.length, 2, 'a forgotten open is not run');
});

test('LastOpen: an open that fails and remembers itself again can be retried again', () => {
  const last = new LastOpen(() => undefined);
  let tries = 0;
  const open = (): void => {
    tries++;
    last.remember(open); // as openEntry does at its start
  };
  last.remember(open);
  last.run();
  last.run();
  last.run();
  assert.equal(tries, 3);
});

test('a resume point goes only to the same sequence, and only when asked', () => {
  const point = takeResumePoint('A', 12.5, true, 'Wide');
  assert.equal(resumeFor(point, 'A', true), point);
  assert.equal(resumeFor(point, 'A', false), null);
  assert.equal(resumeFor(point, 'A', undefined), null);
  assert.equal(resumeFor(point, 'B', true), null);
  assert.equal(resumeFor(null, 'A', true), null);
});

test('a resume point keyed by path does not go to a sequence with the same title', () => {
  const point = takeResumePoint('2024/Song.fseq', 42, true, 'Wide');
  assert.equal(resumeFor(point, '2025/Song.fseq', true), null);
  assert.equal(resumeFor(point, '2024/Song.fseq', true), point);
});

test('the camera is taken again when Try again is clicked', () => {
  const point = withCamera(takeResumePoint('A', 5, false, 'Wide'), 'Roof');
  assert.equal(point.cameraName, 'Roof');
  assert.equal(point.movedCamera, undefined);
  assert.equal(point.time, 5);
});

test('resume time is clamped to a file that came back shorter, and play stays off at its end', () => {
  const point = takeResumePoint('A', 30, true, 'Wide');
  assert.equal(resumeTime(point, 100), 30);
  assert.equal(resumeTime(point, 20), 20);
  assert.equal(resumePlaying(point, 100), true);
  assert.equal(resumePlaying(point, 20), false, 'at the end it stays paused');
  assert.equal(resumePlaying({ ...point, playing: false }, 100), false);
  assert.equal(takeResumePoint('A', Number.NaN, false, 'Wide').time, 0);
  assert.equal(takeResumePoint('A', -3, false, 'Wide').time, 0);
});

test('FakePlayer: a failed read then Try again puts the same time back, paused', async () => {
  const p = new FakePlayer({ label: 'Demo' });
  p.loadDelayMs = 0;
  p.seek(42);
  p.setSpeed(2);
  p.setLook('faithful');
  p.setCamera('Close');
  p.failRead('the file ended early');
  let s = p.getState();
  assert.equal(s.status, 'error');
  assert.equal(s.message, 'Reading the sequence failed: the file ended early', 'the message carries no instruction');
  await p.load(inputs('Demo'), { resume: true });
  s = p.getState();
  assert.equal(s.status, 'ready');
  assert.ok(Math.abs(s.time - 42) < 0.001, `time ${s.time}`);
  assert.equal(s.playing, false);
  assert.equal(s.cameraName, 'Close');
  assert.equal(s.speed, 2);
  assert.equal(s.look, 'faithful');
  p.dispose();
});

test('FakePlayer: Try again resumes playing when it was playing', async () => {
  const p = new FakePlayer({ label: 'Demo' });
  p.loadDelayMs = 0;
  p.seek(10);
  p.play();
  p.failRead();
  assert.equal(p.getState().playing, false);
  await p.load(inputs('Demo'), { resume: true });
  assert.equal(p.getState().playing, true);
  p.dispose();
});

test('FakePlayer: a Try again that fails again keeps the point for the next one', async () => {
  const p = new FakePlayer({ label: 'Demo' });
  p.loadDelayMs = 0;
  p.seek(77);
  p.failRead();
  p.failNextLoad('Demo.fseq is no longer in the folder.');
  await p.load(inputs('Demo'), { resume: true });
  assert.equal(p.getState().status, 'error');
  assert.equal(p.getState().message, 'Demo.fseq is no longer in the folder.');
  await p.load(inputs('Demo'), { resume: true });
  assert.equal(p.getState().status, 'ready');
  assert.ok(Math.abs(p.getState().time - 77) < 0.001);
  p.dispose();
});

test('FakePlayer: a plain load, or another sequence, starts at the beginning', async () => {
  const p = new FakePlayer({ label: 'Demo' });
  p.loadDelayMs = 0;
  p.seek(60);
  p.failRead();
  await p.load(inputs('Demo'));
  assert.equal(p.getState().time, 0);
  p.seek(60);
  p.failRead();
  await p.load(inputs('Other'), { resume: true });
  assert.equal(p.getState().time, 0);
  p.dispose();
});

test('every error display has a Try again, and the player message gives no instruction', () => {
  const read = (f: string): string => fs.readFileSync(path.join(ROOT, f), 'utf8');
  for (const f of ['src/web/ui/OpenScreen.tsx', 'src/web/ui/SequenceList.tsx']) {
    assert.match(read(f), /p\.onRetry && \(\s*<button[^>]*onClick=\{p\.onRetry\}>\s*Try again/, f);
  }
  const app = read('src/web/ui/App.tsx');
  assert.match(app, /toastRetry && \(\s*<button[^>]*onClick=\{toastRetry\}>\s*Try again/, 'the error toast');
  assert.equal([...app.matchAll(/onRetry=\{deps\.onRetry\}/g)].length, 2, 'the open screen and the list');
  assert.doesNotMatch(read('src/web/player.ts'), /Load the sequence again/);
  // One home for what to retry: every open in app.tsx remembers itself there.
  const page = read('src/web/app.tsx');
  // The sequence on screen is opened again in place (its time and camera kept,
  // its files still watched); any other from its start.
  for (const open of ['openFolder(folder, from)', "openEntry(entry, undefined, true, origin, onScreen ? 'retry' : undefined)", 'openDevShow', 'pickFolder']) {
    assert.ok(page.includes(`lastOpen.remember(${open.includes('(') ? '() => ' : ''}${open})`), `${open} is remembered`);
  }
  assert.match(page, /player\.load\(\{ \.\.\.opened\.inputs, songFeed \}, \{ resume: retry, reload: again !== undefined, key: entry\.path \}\)/);
  // Reloading when files change opens the sequence the same way, in place.
  assert.match(page, /startWatching\(shown, opened, \(\) => openEntry\(entry, undefined, true, shown, 'changed'\), openedAt\)/);
  // A read error in the sequence on screen reopens that sequence, from its own
  // catalogue, not whatever was opened last; picked files keep no such way.
  assert.match(page, /shownRetry = shown\.folder\.kind === 'files' \? null : \(\) => openEntry\(entry, undefined, true, shown, 'retry'\)/);
  assert.match(page, /onRetryPlayer: shownRetry \|\| lastOpen\.available \? retryShown : undefined/);
  assert.match(app, /sourceError !== undefined \? deps\.onRetry : deps\.onRetryPlayer/);
});

test('the show route folder lists its files again for Try again, so a sequence rendered again has its new size', async () => {
  let size = 300;
  const fetchFn = (async (u: string | URL | Request): Promise<Response> => {
    const url = String(u);
    if (url.endsWith('__index.json')) return new Response(JSON.stringify({ files: [{ path: 'a.fseq', size, mtime: 1 }] }));
    return new Response('', { status: 404 });
  }) as typeof fetch;
  const folder = showRouteFolder('/__show/', { fetch: fetchFn });
  assert.equal((await folder.file('a.fseq'))?.size, 300);
  size = 9000;
  assert.equal((await folder.file('a.fseq'))?.size, 300, 'the first folder keeps the list it read');
  assert.ok(folder.fresh);
  assert.equal((await folder.fresh().file('a.fseq'))?.size, 9000);
});
