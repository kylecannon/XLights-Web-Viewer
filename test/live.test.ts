// The page's side of Send to lights (src/web/live.ts) against a stand-in
// transport: the switch, the samples it sends and when, the FPP question, the
// Lights chip, the goodbye, and the offset kept in the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveLink, OFFSET_STORAGE_KEY } from '../src/web/live.ts';
import type { LiveTransport } from '../src/web/live.ts';
import type { LiveStatus, PageMessage } from '../src/web/live-protocol.ts';

class Transport implements LiveTransport {
  sent: PageMessage[] = [];
  beacons: PageMessage[] = [];
  fn: ((s: LiveStatus) => void) | null = null;
  send(m: PageMessage): void {
    this.sent.push(m);
  }
  onStatus(fn: (s: LiveStatus) => void): void {
    this.fn = fn;
  }
  beacon(m: PageMessage): void {
    this.beacons.push(m);
  }
  status(s: Partial<LiveStatus>): void {
    this.fn?.({ kind: 'status', available: true, targets: [], notSent: [], owner: null, sending: false, ...s });
  }
  kinds(): string[] {
    return this.sent.map((m) => m.kind);
  }
}

class Store {
  map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

function setup(store = new Store()) {
  const t = new Transport();
  let clock = 1000;
  const playback = { time: 12.5, playing: true, speed: 1 };
  const link = new LiveLink(t, { playback: () => ({ ...playback }) }, store, () => clock, 'page1');
  return { t, link, playback, store, advance: (ms: number) => (clock += ms) };
}

test('hello on start; the switch sends the sequence and a start; the server making it owner turns it on', () => {
  const { t, link } = setup();
  assert.deepEqual(t.kinds(), ['hello']);
  t.status({ available: true, targets: [{ controller: 'Tree DDP', ip: '192.0.2.10', start1: 1, channels: 30, offset: 0, channelsPerPacket: 1440 }] });
  assert.equal(link.view.available, true);
  assert.equal(link.view.on, false);
  link.setSequence('Seq/A.fseq');
  link.switchOn();
  assert.equal(link.view.pending, true);
  assert.deepEqual(t.kinds().slice(-2), ['sequence', 'start']);
  t.status({ owner: 'page1', sending: true });
  assert.equal(link.view.on, true);
  assert.equal(link.view.pending, false);
  // Every status while on is answered with a sample of the clock.
  const s = t.sent.at(-1);
  assert.ok(s && s.kind === 'sample');
  assert.equal(s.t, 12.5);
  assert.equal(s.playing, true);
  t.status({ owner: 'page1', sending: true });
  assert.equal(t.sent.filter((m) => m.kind === 'sample').length, 2);
});

test('each change of playback is a new epoch, sent at once', () => {
  const { t, link, playback } = setup();
  link.switchOn();
  t.status({ owner: 'page1', sending: true });
  const e0 = (t.sent.at(-1) as Extract<PageMessage, { kind: 'sample' }>).epoch;
  playback.time = 40;
  playback.playing = false;
  link.changed();
  const s = t.sent.at(-1) as Extract<PageMessage, { kind: 'sample' }>;
  assert.equal(s.kind, 'sample');
  assert.equal(s.epoch, e0 + 1);
  assert.equal(s.t, 40);
  assert.equal(s.playing, false);
  link.switchOff();
});

test('a new sequence on screen: no sample until the server is told which sequence, then its new epoch', () => {
  const { t, link, playback } = setup();
  link.setSequence('Seq/A.fseq');
  link.switchOn();
  t.status({ owner: 'page1', sending: true });
  const e0 = (t.sent.at(-1) as Extract<PageMessage, { kind: 'sample' }>).epoch;
  const n = t.sent.length;
  // The player swapped in B: its time is B's now. A ping answer or a change
  // before setSequence would send B's time against A.
  playback.time = 0;
  link.sequenceSwapped();
  t.status({ owner: 'page1', sending: true });
  link.changed();
  assert.equal(t.sent.length, n);
  link.setSequence('Seq/B.fseq');
  assert.deepEqual(t.kinds().slice(n), ['sequence', 'sample']);
  const s = t.sent.at(-1) as Extract<PageMessage, { kind: 'sample' }>;
  assert.ok(s.epoch > e0);
  assert.equal(s.t, 0);
  link.switchOff();
});

test('samples carry how the clock moves (held for the output lag after a play)', () => {
  const t = new Transport();
  const link = new LiveLink(t, { playback: () => ({ time: 30, playing: true, speed: 1, motion: { rate: 0, stillMs: 165 } }) }, new Store(), () => 1000, 'page1');
  link.setSequence('Seq/A.fseq');
  link.switchOn();
  t.status({ owner: 'page1', sending: true });
  const s = t.sent.at(-1) as Extract<PageMessage, { kind: 'sample' }>;
  assert.equal(s.moving, 0);
  assert.equal(s.stillMs, 165);
  link.switchOff();
});

test('an FPP playing: the switch waits for the person; Send anyway starts with force', () => {
  const { t, link } = setup();
  t.status({});
  link.switchOn();
  t.status({ needsConfirm: true, fpp: [{ controller: 'Show Player', ip: '192.0.2.20', state: 'playing', detail: 'playing A.fseq' }] });
  assert.equal(link.view.needsConfirm, true);
  assert.equal(link.view.pending, false);
  assert.equal(link.view.on, false);
  link.switchOn(true);
  const start = t.sent.at(-1);
  assert.deepEqual(start, { kind: 'start', page: 'page1', force: true });
  link.switchOff();
});

test('another tab sends: the switch is refused', () => {
  const { t, link } = setup();
  t.status({ owner: 'other', sending: true });
  assert.equal(link.view.otherPage, true);
  const n = t.sent.length;
  link.switchOn();
  assert.equal(t.sent.length, n);
});

test('the Lights chip: shown when the server reports falling behind, cleared after 3 s of good output, never while paused', () => {
  const { t, link, advance } = setup();
  link.switchOn();
  const window = (achievedFps: number, skipped = 0) => ({ targetFps: 60, achievedFps, sent: 100, late: 0, skipped, jitterP95Ms: 1, windowMs: 2000 });
  const stats = (w: ReturnType<typeof window> | undefined) => ({ window: w, totals: { sent: 0, late: 0, skipped: 0 }, paused: w === undefined, frame: 1 });
  t.status({ owner: 'page1', sending: true, stats: stats(window(60)) });
  assert.equal(link.view.behind, undefined);
  t.status({ owner: 'page1', sending: true, stats: stats(window(54)) });
  assert.deepEqual(link.view.behind, { achievedFps: 54, targetFps: 60, late: 0, skipped: 0, windowMs: 2000 });
  advance(1000);
  t.status({ owner: 'page1', sending: true, stats: stats(window(60)) });
  // Still shown, with the numbers that raised it.
  assert.equal(link.view.behind?.achievedFps, 54);
  advance(3000);
  t.status({ owner: 'page1', sending: true, stats: stats(window(60)) });
  assert.equal(link.view.behind, undefined);
  t.status({ owner: 'page1', sending: true, stats: stats(window(60, 1)) });
  assert.ok(link.view.behind);
  t.status({ owner: 'page1', sending: true, stats: stats(undefined) });
  assert.equal(link.view.behind, undefined);
});

test('going away while on: goodbye over the websocket and as a beacon', () => {
  const { t, link } = setup();
  link.pageHide();
  assert.equal(t.beacons.length, 0);
  link.switchOn();
  t.status({ owner: 'page1', sending: true });
  link.pageHide();
  assert.deepEqual(t.sent.at(-1), { kind: 'bye', page: 'page1' });
  assert.deepEqual(t.beacons, [{ kind: 'bye', page: 'page1' }]);
});

test('a stop by the server shows why, and the switch is off', () => {
  const { t, link } = setup();
  link.switchOn();
  t.status({ owner: 'page1', sending: true });
  t.status({ owner: null, sending: false, stopped: 'The page stopped answering, so the lights were blacked out.' });
  assert.equal(link.view.on, false);
  assert.equal(link.view.notice, 'The page stopped answering, so the lights were blacked out.');
});

test('the lights offset: kept in the browser, held to ±2000 ms, sent with every sample', () => {
  const store = new Store();
  const { t, link } = setup(store);
  assert.equal(link.view.offsetMs, 0);
  link.setOffset(120.4);
  assert.equal(link.view.offsetMs, 120);
  assert.equal(store.getItem(OFFSET_STORAGE_KEY), '120');
  link.setOffset(-9000);
  assert.equal(link.view.offsetMs, -2000);
  link.switchOn();
  t.status({ owner: 'page1', sending: true });
  const s = t.sent.at(-1) as Extract<PageMessage, { kind: 'sample' }>;
  assert.equal(s.offsetMs, -2000);
  link.setOffset(0);
  assert.equal(store.getItem(OFFSET_STORAGE_KEY), null);
  // A new page reads it back.
  store.setItem(OFFSET_STORAGE_KEY, '35');
  assert.equal(setup(store).link.view.offsetMs, 35);
  link.switchOff();
});
