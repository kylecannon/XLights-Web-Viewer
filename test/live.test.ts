// The page's side of Send to lights (src/web/live.ts) against a stand-in
// transport: the switch and its confirmation, the red frame while sending, the
// samples it sends and when, the FPP question, the Lights chip, the goodbye,
// and the offset kept in the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveLink, OFFSET_STORAGE_KEY, routedText, showsConfirm, showsSending } from '../src/web/live.ts';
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
  lostFn: (() => void) | null = null;
  onLost(fn: () => void): void {
    this.lostFn = fn;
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

// The switch turned on and its confirmation confirmed, after the server said
// it can send.
function switchOn(link: LiveLink, t: Transport): void {
  t.status({});
  link.requestOn();
  link.confirmOn();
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
  switchOn(link, t);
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

const TREE = { controller: 'Tree DDP', ip: '192.0.2.10', start1: 1, channels: 30, offset: 0, channelsPerPacket: 1440 };
const FPP_PLAYING = { controller: 'Show Player', ip: '192.0.2.20', state: 'playing' as const, detail: 'playing A.fseq' };
const FPP_IDLE = { controller: 'Show Player', ip: '192.0.2.20', state: 'idle' as const, detail: 'idle' };

test('the switch asks first, every time: nothing that starts sending goes out until confirmed', () => {
  const { t, link } = setup();
  t.status({ targets: [TREE] });
  link.setSequence('Seq/A.fseq');
  const n = t.sent.length;
  link.requestOn();
  assert.equal(link.view.confirming, true);
  assert.equal(link.view.confirmCheck, 'asking');
  assert.equal(showsConfirm(link.view), true);
  assert.equal(showsSending(link.view), false);
  // Only the FPP question goes out: no sequence, no start, no sample.
  assert.deepEqual(t.sent.slice(n), [{ kind: 'check', page: 'page1', id: 1 }]);
  t.status({ targets: [TREE], fpp: [FPP_IDLE], check: 1 });
  assert.equal(link.view.confirmCheck, 'answered');
  assert.deepEqual(link.view.fpp, [FPP_IDLE]);
  // Statuses, playback changes and the page going while it waits send nothing.
  t.status({ targets: [TREE] });
  link.changed();
  link.pageHide();
  assert.equal(link.view.confirming, true);
  assert.deepEqual(t.kinds().slice(n), ['check']);
  assert.deepEqual(t.beacons, []);
  link.cancelOn();
  assert.equal(link.view.confirming, false);
  assert.equal(showsConfirm(link.view), false);
  assert.equal(link.view.on || link.view.pending, false);
  assert.deepEqual(t.kinds().slice(n), ['check']);
  // Confirm after a cancel does nothing.
  link.confirmOn();
  assert.deepEqual(t.kinds().slice(n), ['check']);
  // On again: asked again, with a new check; the old one's answer is not it.
  link.requestOn();
  assert.deepEqual(t.sent.at(-1), { kind: 'check', page: 'page1', id: 2 });
  t.status({ targets: [TREE], fpp: [FPP_IDLE], check: 1 });
  assert.equal(link.view.confirmCheck, 'asking');
  link.confirmOn();
  assert.equal(link.view.confirming, false);
  assert.equal(link.view.pending, true);
  assert.deepEqual(t.sent.slice(-2), [
    { kind: 'sequence', page: 'page1', path: 'Seq/A.fseq', load: 1 },
    { kind: 'start', page: 'page1', force: false },
  ]);
  t.status({ targets: [TREE], owner: 'page1', sending: true });
  assert.equal(link.view.on, true);
  // Off, then on: the confirmation again.
  link.switchOff();
  link.requestOn();
  assert.equal(showsConfirm(link.view), true);
  assert.equal(t.sent.at(-1)?.kind, 'check');
});

test('the confirmation closes and starts nothing when the lights cannot be had', () => {
  const { t, link } = setup();
  t.status({ targets: [TREE] });
  link.requestOn();
  const n = t.sent.length;
  // Another tab took the lights while it was open.
  t.status({ targets: [TREE], owner: 'other', sending: true });
  assert.equal(link.view.confirming, false);
  assert.equal(link.view.otherPage, true);
  link.confirmOn();
  assert.equal(t.sent.length, n);
  // The networks file lost its controllers while it was open.
  t.status({ targets: [TREE] });
  link.requestOn();
  t.status({ available: false, reason: 'no controller' });
  assert.equal(link.view.confirming, false);
  link.confirmOn();
  assert.deepEqual(t.kinds().slice(n), ['check']);
  // Switched off from the drawer: closed too, nothing more.
  t.status({ targets: [TREE] });
  link.requestOn();
  link.switchOff();
  assert.equal(link.view.confirming, false);
  link.confirmOn();
  assert.equal(t.sent.filter((m) => m.kind === 'start').length, 0);
});

test('an FPP the confirmation showed playing: confirming goes on with force; unanswered, the server asks again', () => {
  const shown = setup();
  shown.t.status({ targets: [TREE] });
  shown.link.requestOn();
  shown.t.status({ targets: [TREE], fpp: [FPP_PLAYING], check: 1 });
  shown.link.confirmOn();
  assert.deepEqual(shown.t.sent.at(-1), { kind: 'start', page: 'page1', force: true });

  const early = setup();
  early.t.status({ targets: [TREE], fpp: [FPP_PLAYING] }); // an older check's answer
  early.link.requestOn();
  early.link.confirmOn();
  assert.deepEqual(early.t.sent.at(-1), { kind: 'start', page: 'page1', force: false });
  // The server holds the start: the drawer's Send anyway goes on.
  early.t.status({ targets: [TREE], needsConfirm: true, fpp: [FPP_PLAYING] });
  assert.equal(early.link.view.needsConfirm, true);
  early.link.sendAnyway();
  assert.deepEqual(early.t.sent.at(-1), { kind: 'start', page: 'page1', force: true });
});

test("a check's answer never holds or settles a start: only the start's own answer does", () => {
  const { t, link } = setup();
  t.status({ targets: [TREE] });
  // Confirmed before the check answered; the server holds the start.
  link.requestOn();
  link.confirmOn();
  t.status({ targets: [TREE], needsConfirm: true, fpp: [FPP_PLAYING] });
  assert.equal(link.view.needsConfirm, true);
  // The switch again instead of the prompt; confirmed while still asking.
  link.requestOn();
  link.confirmOn();
  assert.equal(link.view.pending, true);
  assert.deepEqual(t.sent.at(-1), { kind: 'start', page: 'page1', force: false });
  // The check's answer comes first, still carrying the held start's flag.
  t.status({ targets: [TREE], needsConfirm: true, fpp: [FPP_IDLE], check: 2 });
  assert.equal(link.view.pending, true);
  assert.equal(link.view.needsConfirm, false);
  // The start's answer: on, and no Send anyway beside the red frame.
  t.status({ targets: [TREE], owner: 'page1', sending: true });
  assert.equal(showsSending(link.view), true);
  assert.equal(link.view.needsConfirm, false);
});

test("a cancelled check's late answer does not replace the open confirmation's", () => {
  const { t, link } = setup();
  t.status({ targets: [TREE] });
  link.requestOn(); // check 1: its FPP is slow
  link.cancelOn();
  link.requestOn(); // check 2
  t.status({ targets: [TREE], fpp: [FPP_PLAYING], check: 2 });
  assert.equal(link.view.confirmCheck, 'answered');
  const unreachable = { controller: 'Show Player', ip: '192.0.2.20', state: 'unreachable' as const, detail: 'no answer in time' };
  t.status({ targets: [TREE], fpp: [unreachable], check: 1 });
  assert.deepEqual(link.view.fpp, [FPP_PLAYING]);
  link.confirmOn();
  assert.deepEqual(t.sent.at(-1), { kind: 'start', page: 'page1', force: true });
});

test('a status already on its way when Stop was pressed does not bring the red frame back', () => {
  const { t, link } = setup();
  switchOn(link, t);
  t.status({ targets: [TREE], owner: 'page1', sending: true });
  assert.equal(showsSending(link.view), true);
  link.switchOff();
  const n = t.sent.length;
  // A ping the server sent just before it read the stop.
  t.status({ targets: [TREE], owner: 'page1', sending: true });
  assert.equal(showsSending(link.view), false);
  assert.equal(link.view.otherPage, false);
  assert.equal(t.sent.length, n, 'no sample answers it');
  // The stop's answer, then on again: the frame comes back with the new start.
  t.status({ targets: [TREE] });
  link.requestOn();
  link.confirmOn();
  t.status({ targets: [TREE], owner: 'page1', sending: true });
  assert.equal(showsSending(link.view), true);
  assert.equal(t.sent.at(-1)?.kind, 'sample');
});

test('the red frame: only while this page sends, and gone the moment anything ends it', () => {
  const { t, link } = setup();
  const on = (): void => {
    t.status({ targets: [TREE] });
    link.requestOn();
    assert.equal(showsSending(link.view), false); // the confirmation is open
    link.confirmOn();
    assert.equal(showsSending(link.view), false); // the server has not started it
    t.status({ targets: [TREE], owner: 'page1', sending: true });
    assert.equal(showsSending(link.view), true);
  };
  on();
  // Stop on the label (the switch going off): at once, before the server answers.
  link.switchOff();
  assert.equal(showsSending(link.view), false);
  assert.deepEqual(t.sent.at(-1), { kind: 'stop', page: 'page1', reason: 'switch' });
  // The sender died or hung, or the page went quiet: the server's notice.
  on();
  t.status({ targets: [TREE], owner: null, sending: false, stopped: "Sending stopped: the lights' sender failed (boom). The lights were blacked out." });
  assert.equal(showsSending(link.view), false);
  assert.match(link.view.notice ?? '', /sender failed/);
  // Another tab took the lights.
  on();
  t.status({ targets: [TREE], owner: 'other', sending: true });
  assert.equal(showsSending(link.view), false);
  assert.equal(link.view.otherPage, true);
  // The networks file changed: stopped, and nothing to send to.
  t.status({ targets: [TREE] });
  on();
  t.status({ available: false, owner: null, stopped: 'The networks file changed.' });
  assert.equal(showsSending(link.view), false);
  // The dev server stopped or crashed: no status will come, the page goes off itself.
  t.status({ targets: [TREE] });
  on();
  const n = t.sent.length;
  t.lostFn?.();
  assert.equal(showsSending(link.view), false);
  assert.equal(link.view.available, false);
  assert.match(link.view.notice ?? '', /connection to the dev server was lost/);
  link.changed();
  link.requestOn();
  assert.equal(showsConfirm(link.view), false);
  assert.equal(t.sent.length, n);
});

test('the connection lost while the confirmation is open: it closes', () => {
  const { t, link } = setup();
  t.status({ targets: [TREE] });
  link.requestOn();
  t.lostFn?.();
  assert.equal(showsConfirm(link.view), false);
  assert.equal(link.view.notice, undefined); // it was not sending
  link.confirmOn();
  assert.equal(t.sent.filter((m) => m.kind === 'start').length, 0);
});

test('each change of playback is a new epoch, sent at once', () => {
  const { t, link, playback } = setup();
  switchOn(link, t);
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
  switchOn(link, t);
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
  switchOn(link, t);
  t.status({ owner: 'page1', sending: true });
  const s = t.sent.at(-1) as Extract<PageMessage, { kind: 'sample' }>;
  assert.equal(s.moving, 0);
  assert.equal(s.stillMs, 165);
  link.switchOff();
});

test('an FPP playing: the switch waits for the person; Send anyway starts with force', () => {
  const { t, link } = setup();
  t.status({});
  switchOn(link, t);
  t.status({ needsConfirm: true, fpp: [{ controller: 'Show Player', ip: '192.0.2.20', state: 'playing', detail: 'playing A.fseq' }] });
  assert.equal(link.view.needsConfirm, true);
  assert.equal(link.view.pending, false);
  assert.equal(link.view.on, false);
  link.sendAnyway();
  const start = t.sent.at(-1);
  assert.deepEqual(start, { kind: 'start', page: 'page1', force: true });
  link.switchOff();
});

test('another tab sends: the switch is refused', () => {
  const { t, link } = setup();
  t.status({ owner: 'other', sending: true });
  assert.equal(link.view.otherPage, true);
  const n = t.sent.length;
  link.requestOn();
  assert.equal(link.view.confirming, false);
  link.confirmOn();
  assert.equal(t.sent.length, n);
});

test('the Lights chip: shown when the server reports falling behind, cleared after 3 s of good output, never while paused', () => {
  const { t, link, advance } = setup();
  switchOn(link, t);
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
  switchOn(link, t);
  t.status({ owner: 'page1', sending: true });
  link.pageHide();
  assert.deepEqual(t.sent.at(-1), { kind: 'bye', page: 'page1' });
  assert.deepEqual(t.beacons, [{ kind: 'bye', page: 'page1' }]);
});

test('a stop by the server shows why, and the switch is off', () => {
  const { t, link } = setup();
  switchOn(link, t);
  t.status({ owner: 'page1', sending: true });
  t.status({ owner: null, sending: false, stopped: 'The page stopped answering, so the lights were blacked out.' });
  assert.equal(link.view.on, false);
  assert.equal(link.view.notice, 'The page stopped answering, so the lights were blacked out.');
});

test('sends refused: the stop says why, the frame comes down, and the refusals stay in view after it', () => {
  const { t, link } = setup();
  switchOn(link, t);
  const sending = [{ destination: '192.0.2.1:4048', controllers: ['Tree DDP'], sent: 0, failed: 6, error: 'send EHOSTUNREACH 192.0.2.1:4048' }];
  t.status({ owner: 'page1', sending: true, destinations: sending });
  assert.deepEqual(link.view.destinations, sending);
  const why = 'Sending to 192.0.2.1:4048 (Tree DDP) failed: send EHOSTUNREACH 192.0.2.1:4048, so sending stopped.';
  t.status({ owner: null, sending: false, stopped: why, destinations: sending });
  assert.equal(showsSending(link.view), false);
  assert.equal(link.view.notice, why);
  // Not this page's sending any more, and still shown: the drawer and the
  // next confirmation say what happened.
  assert.deepEqual(link.view.destinations, sending);
  link.requestOn();
  assert.equal(showsConfirm(link.view), true);
  assert.deepEqual(link.view.destinations, sending);
});

test('a destination reached through a router: in view before switching on, and what it says', () => {
  const { t, link } = setup();
  const routed = [{ destination: '192.0.2.10:4048', controllers: ['Tree DDP'], networks: ['198.51.100.0/24'] }];
  t.status({ owner: null, sending: false, routed });
  assert.deepEqual(link.view.routed, routed);
  link.requestOn();
  assert.equal(showsConfirm(link.view), true);
  assert.deepEqual(link.view.routed, routed);
  assert.equal(
    routedText(routed[0]),
    '192.0.2.10:4048 (Tree DDP) is not on this computer\'s network (198.51.100.0/24), so packets go through your router and "sent" only means this computer sent them. ' +
      "If the lights stay dark, connect this computer to the controller's network.",
  );
  assert.match(routedText({ ...routed[0], networks: [] }), /is not on any network this computer is on, so/);
  assert.match(routedText({ ...routed[0], networks: ['198.51.100.0/24', '203.0.113.0/24'] }), /this computer's networks \(198\.51\.100\.0\/24, 203\.0\.113\.0\/24\)/);
  // On its network now: the server says none, and none shows.
  t.status({ owner: null, sending: false });
  assert.equal(link.view.routed, undefined);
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
  switchOn(link, t);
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
