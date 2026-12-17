// "Send to lights": the page's side of live output (the dev server sends;
// tools/live-output.ts). The page says which sequence is on screen and reports
// its song clock; the server keeps the lights' clock from those reports and
// sends each frame as it comes due.
//
// The switch is off every time the page opens and is never remembered on.
// Turning it on opens a confirmation (requestOn), every time: another player
// sending to the same controllers fights this one. Nothing goes to the
// server but a 'check' (what each FPP is doing, shown in the confirmation)
// until the person confirms (confirmOn); Cancel (cancelOn) leaves it off.
// While on, the page sends a sample of its clock:
//   - at once on every play, pause, seek, step, speed change and load (each
//     one a new epoch), then every DENSE_MS for DENSE_FOR_MS, so the server
//     sees how the song clock moves after it (it can hold still a moment
//     after a play at a speed other than 1x, and after a speed change it can
//     run on at 1x for 700 ms before the song element takes the new speed);
//   - in answer to each status the server sends while this page sends to the
//     lights (every 250 ms). Those answers keep the lights on: the server
//     blacks them out when it has heard nothing for a second. A websocket
//     message wakes even a background tab, where timers are slowed down.
// As the page goes (pagehide) it says goodbye over the websocket and with
// navigator.sendBeacon, and the server blacks the lights out. When the
// websocket is lost (the dev server stopped or crashed) the page counts itself
// off at once.
//
// The lights offset (ms, kept in this browser) shifts the lights against the
// sound: positive makes the lights later.

import type { DdpTarget, NotSent } from '../core/ddp.ts';
import type { DestinationReport, FppCheck, LiveStats, LiveStatus, PageMessage, PlaybackSample, RoutedDestination } from './live-protocol.ts';
import { fpsText, Latch, lightsBehind } from './frame-rate.ts';
import { readStored, writeStored } from './stored.ts';
import type { SettingsStore } from './stored.ts';

export const DENSE_MS = 25;
export const DENSE_FOR_MS = 1200;
export const OFFSET_STORAGE_KEY = 'xlwv.lightsOffsetMs';
export const OFFSET_LIMIT_MS = 2000;

export interface LiveTransport {
  send(m: PageMessage): void;
  onStatus(fn: (s: LiveStatus) => void): void;
  // fn() when the websocket to the dev server is lost (it stopped, restarted
  // or crashed); Vite reloads the page when it is back.
  onLost(fn: () => void): void;
  beacon(m: PageMessage): void;
}

// The player's clock as it is now (not its last notification). motion: how its
// time moves now (src/web/audio.ts Clock.motion).
export interface LivePlayback {
  playback(): { time: number; playing: boolean; speed: number; motion?: { rate: number; stillMs: number } };
}

// After the player puts a new sequence on screen, samples wait for its
// setSequence (which follows at once) at most this long.
const NEW_SEQUENCE_WAIT_MS = 500;

// What the Lights drawer, the bar and Status show.
export interface LiveView {
  available: boolean; // the server can send (a show folder with a DDP controller)
  reason?: string; // why it cannot
  on: boolean; // this page sends to the lights
  pending: boolean; // switched on, waiting for the server (the FPP check)
  // The confirmation is open: nothing is sent until it is confirmed.
  // confirmCheck: its FPP check, asked or answered (fpp is then that answer).
  confirming: boolean;
  confirmCheck?: 'asking' | 'answered';
  otherPage: boolean; // another tab sends to the lights
  targets: DdpTarget[];
  notSent: NotSent[];
  override?: string; // XLWV_DDP_TARGET
  fpp?: FppCheck[];
  needsConfirm: boolean; // an FPP is playing: go on anyway?
  notice?: string; // why sending stopped by itself, until dismissed or switched on again
  sequence: string | null; // the show path of the sequence on screen, null when it cannot be sent
  sequenceProblem?: string; // what the server says is wrong with it
  stats?: LiveStats;
  // Per destination, packets sent and refused since the last switch-on (any
  // page's), and the last refusal: kept after sending stops.
  destinations?: DestinationReport[];
  // The destinations reached through a router, as the server sees its
  // networks now.
  routed?: RoutedDestination[];
  // The amber chip, latched: the last reading that was behind.
  behind?: { achievedFps: number; targetFps: number; late: number; skipped: number; windowMs: number };
  offsetMs: number;
}

// The red frame and label over the view: only while this page sends to the
// lights (the server made it the owner), never while the confirmation is open
// or the start waits on the server, and gone the moment anything ends it.
export function showsSending(v: LiveView): boolean {
  return v.on;
}

// The confirmation: open until confirmed or cancelled, and never once this
// page sends.
export function showsConfirm(v: LiveView): boolean {
  return v.confirming && !v.on;
}

// For the drawer and the confirmation: a destination reached through a router,
// where a packet the computer sent tells nothing about the lights getting it.
export function routedText(r: RoutedDestination): string {
  const on = r.networks.length > 0 ? `this computer's ${r.networks.length === 1 ? 'network' : 'networks'} (${r.networks.join(', ')})` : 'any network this computer is on';
  return (
    `${r.destination} (${r.controllers.join(', ')}) is not on ${on}, so packets go through your router and "sent" only means this computer sent them. ` +
    "If the lights stay dark, connect this computer to the controller's network."
  );
}

// An FPP the confirmation saw playing: confirming is going on anyway.
function confirmedOverFpp(v: LiveView): boolean {
  return v.confirmCheck === 'answered' && (v.fpp ?? []).some((f) => f.state === 'playing');
}

export function cleanOffset(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.max(-OFFSET_LIMIT_MS, Math.min(OFFSET_LIMIT_MS, n)));
}

export function loadOffset(store: SettingsStore | undefined): number {
  return readStored(store, OFFSET_STORAGE_KEY, cleanOffset, () => 0);
}

// "Lights 54 of 60 fps": the rate reached in whole frames, rounded down, so a
// chip never reads "60 of 60".
export function lightsChipText(b: { achievedFps: number; targetFps: number }): string {
  return `Lights ${Math.floor(Math.min(b.achievedFps, b.targetFps - 0.01))} of ${fpsText(b.targetFps)} fps`;
}

function pageId(): string {
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class LiveLink {
  readonly page: string;
  private readonly transport: LiveTransport;
  private readonly player: LivePlayback;
  private readonly store: SettingsStore | undefined;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private readonly latch = new Latch();
  private epoch = 0;
  private load = 0;
  private dense: ReturnType<typeof setInterval> | null = null;
  private denseUntil = 0;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  // A new sequence is on screen and the server has not been told yet.
  private newSequenceTimer: ReturnType<typeof setTimeout> | null = null;
  // The confirmation's FPP check; a status answering an older one is not it.
  private checkId = 0;
  // Switched off, and the server has not answered the stop yet: a status it
  // sent before it read the stop (a ping) still names this page the owner,
  // and is not this page sending again.
  private stopping = false;
  view: LiveView;

  constructor(transport: LiveTransport, player: LivePlayback, store: SettingsStore | undefined, now: () => number = () => performance.now(), page = pageId()) {
    this.transport = transport;
    this.player = player;
    this.store = store;
    this.now = now;
    this.page = page;
    this.view = {
      available: false,
      on: false,
      pending: false,
      confirming: false,
      otherPage: false,
      targets: [],
      notSent: [],
      needsConfirm: false,
      sequence: null,
      offsetMs: loadOffset(store),
    };
    transport.onStatus((s) => this.status(s));
    transport.onLost(() => this.lost());
    transport.send({ kind: 'hello', page: this.page });
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(changes: Partial<LiveView>): void {
    this.view = { ...this.view, ...changes };
    for (const fn of this.listeners) fn();
  }

  // Asks the server again what it would send to (the drawer opening).
  refresh(): void {
    this.transport.send({ kind: 'hello', page: this.page });
  }

  // The sequence on screen after each load: its path in the dev server's show
  // folder, or null when it came from anywhere else (it cannot be sent).
  setSequence(path: string | null): void {
    this.load++;
    this.endNewSequence();
    this.set({ sequence: path, sequenceProblem: undefined });
    this.sendSequence();
    this.changed();
  }

  private sendSequence(): void {
    this.transport.send({ kind: 'sequence', page: this.page, path: this.view.sequence, load: this.load });
  }

  // The player put a new sequence on screen. Its time is the new sequence's
  // from now on, and the server must hear which sequence that is before it
  // hears that time, or it sends the old sequence's frames at it: samples
  // wait for setSequence.
  sequenceSwapped(): void {
    this.epoch++;
    if (this.newSequenceTimer) clearTimeout(this.newSequenceTimer);
    this.newSequenceTimer = setTimeout(() => {
      this.newSequenceTimer = null;
      if (this.view.on) this.sendSample();
    }, NEW_SEQUENCE_WAIT_MS);
  }

  private endNewSequence(): void {
    if (this.newSequenceTimer) clearTimeout(this.newSequenceTimer);
    this.newSequenceTimer = null;
  }

  private canStart(): boolean {
    return this.view.available && !this.view.otherPage && !this.view.on && !this.view.pending;
  }

  // The switch turned on: the confirmation opens and asks the server what
  // each FPP is doing. Nothing that starts sending goes out.
  requestOn(): void {
    if (!this.canStart() || this.view.confirming) return;
    this.checkId++;
    this.set({ confirming: true, confirmCheck: 'asking', notice: undefined, needsConfirm: false });
    this.transport.send({ kind: 'check', page: this.page, id: this.checkId });
  }

  // Confirmed: sending starts. An FPP the confirmation showed playing was
  // seen, so the server does not ask again; one it had not heard about yet
  // holds the start as before (needsConfirm, then sendAnyway).
  confirmOn(): void {
    if (!showsConfirm(this.view)) return;
    const force = confirmedOverFpp(this.view);
    this.set({ confirming: false, confirmCheck: undefined });
    this.start(force);
  }

  cancelOn(): void {
    if (!this.view.confirming) return;
    this.set({ confirming: false, confirmCheck: undefined });
  }

  // The server held the start because an FPP is playing; the person goes on.
  sendAnyway(): void {
    if (!this.view.needsConfirm) return;
    this.start(true);
  }

  // force: the person said to go on although an FPP is playing.
  private start(force: boolean): void {
    if (!this.view.available || this.view.otherPage || this.view.on) return;
    this.set({ pending: true, notice: undefined, needsConfirm: false });
    this.sendSequence();
    this.transport.send({ kind: 'start', page: this.page, force });
    // The server answers within the FPP check's time; a lost answer does not
    // leave the switch half on.
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      if (this.view.pending) this.set({ pending: false });
    }, 5000);
  }

  switchOff(): void {
    this.stopDense();
    this.clearPending();
    this.latch.clear();
    this.stopping = true;
    this.set({ pending: false, needsConfirm: false, confirming: false, confirmCheck: undefined, on: false, behind: undefined, stats: undefined });
    this.transport.send({ kind: 'stop', page: this.page, reason: 'switch' });
  }

  dismissNotice(): void {
    this.set({ notice: undefined });
  }

  setOffset(ms: number): void {
    const offsetMs = cleanOffset(ms);
    if (offsetMs === this.view.offsetMs) return;
    writeStored(this.store, OFFSET_STORAGE_KEY, offsetMs, offsetMs === 0);
    this.set({ offsetMs });
    if (this.view.on) this.sendSample();
  }

  // The playback changed other than by running on: play, pause, seek, step,
  // speed, a load. The lights jump with it.
  changed(): void {
    this.epoch++;
    if (!this.view.on) return;
    this.sendSample();
    this.denseUntil = this.now() + DENSE_FOR_MS;
    if (!this.dense) {
      this.dense = setInterval(() => {
        if (!this.view.on || this.now() > this.denseUntil) {
          this.stopDense();
          return;
        }
        this.sendSample();
      }, DENSE_MS);
    }
  }

  private stopDense(): void {
    if (this.dense) clearInterval(this.dense);
    this.dense = null;
  }

  sample(): PlaybackSample {
    const p = this.player.playback();
    const s: PlaybackSample = { epoch: this.epoch, playing: p.playing, rate: p.speed, t: p.time, at: this.now() };
    if (p.motion) {
      s.moving = p.motion.rate;
      s.stillMs = p.motion.stillMs;
    }
    return s;
  }

  private sendSample(): void {
    if (this.newSequenceTimer) return;
    this.transport.send({ kind: 'sample', page: this.page, offsetMs: this.view.offsetMs, ...this.sample() });
  }

  // The page is going away.
  pageHide(): void {
    if (!this.view.on && !this.view.pending) return;
    const bye: PageMessage = { kind: 'bye', page: this.page };
    this.transport.send(bye);
    this.transport.beacon(bye);
  }

  private status(s: LiveStatus): void {
    // The stop's answer (the websocket keeps order) ends the wait.
    if (s.owner !== this.page) this.stopping = false;
    const mine = s.owner === this.page && !this.stopping;
    const other = s.owner !== null && s.owner !== this.page;
    // The answer to a check is about the FPP alone: never a start's answer.
    // One answering an older check (cancelled, and slow) is not news.
    const isCheck = s.check !== undefined;
    const staleCheck = isCheck && s.check !== this.checkId;
    const wasOn = this.view.on;
    // A status while this page sends is also the server asking for a sample.
    // Just switched on: a new epoch, so the lights start where the page is.
    if (mine) {
      if (!wasOn) this.epoch++;
      this.sendSample();
    }
    const changes: Partial<LiveView> = {
      available: s.available,
      reason: s.reason,
      targets: s.targets,
      notSent: s.notSent,
      override: s.override,
      otherPage: other,
      fpp: staleCheck ? this.view.fpp : (s.fpp ?? this.view.fpp),
      destinations: s.destinations,
      routed: s.routed,
      on: mine,
    };
    if (mine) {
      changes.pending = false;
      changes.needsConfirm = false;
      changes.stats = s.stats;
      changes.sequenceProblem = s.sequence?.problem;
      const w = s.stats?.window;
      const bad = w !== undefined && lightsBehind(w);
      const shown = w !== undefined && this.latch.update(bad, this.now());
      if (w === undefined) this.latch.clear();
      // While the chip waits out its 3 s, it keeps the numbers that raised it.
      const reading = w && { achievedFps: w.achievedFps, targetFps: w.targetFps, late: w.late, skipped: w.skipped, windowMs: w.windowMs };
      changes.behind = shown ? (bad ? reading : (this.view.behind ?? reading)) : undefined;
    } else {
      changes.stats = undefined;
      changes.behind = undefined;
      this.latch.clear();
      if (this.view.pending && !isCheck) {
        if (s.needsConfirm) {
          // An FPP is playing: the drawer asks whether to go on.
          changes.pending = false;
          changes.needsConfirm = true;
        } else if (!s.available || other) {
          // Refused: nothing to send to, or another tab sends.
          changes.pending = false;
        }
      }
      if (wasOn) this.stopDense();
      if (this.view.confirming) {
        // Nothing to send to now, or another tab took the lights: the
        // confirmation closes, and the drawer says why.
        if (!s.available || other) {
          changes.confirming = false;
          changes.confirmCheck = undefined;
        } else if (s.check === this.checkId) {
          changes.confirmCheck = 'answered';
        }
      }
    }
    if (s.stopped) changes.notice = s.stopped;
    if (changes.pending === false) this.clearPending();
    this.set(changes);
  }

  // The dev server is gone: this page sends nothing now, and nothing can be
  // switched on until the page reloads with the server back.
  private lost(): void {
    const was = this.view.on || this.view.pending;
    this.stopDense();
    this.clearPending();
    this.latch.clear();
    this.stopping = false;
    this.set({
      available: false,
      reason: 'The connection to the dev server was lost. The page reloads when it is back.',
      on: false,
      pending: false,
      confirming: false,
      confirmCheck: undefined,
      needsConfirm: false,
      otherPage: false,
      stats: undefined,
      behind: undefined,
      notice: was
        ? 'The connection to the dev server was lost, so this page stopped sending. A dev server that stops normally blacks the lights out first; one that crashed may leave them on the last frame.'
        : this.view.notice,
    });
  }

  private clearPending(): void {
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
  }
}
