// Messages between the page (src/web/live.ts) and the dev server's live output
// (tools/live-output.ts), over Vite's HMR websocket: the page sends
// LIVE_EVENT with import.meta.hot.send, the server answers its owner with
// LIVE_STATUS_EVENT. Imports nothing at run time, so the dev server's plugin,
// which Node runs by stripping types, can import it too.

import type { DdpTarget, NotSent } from '../core/ddp.ts';
import type { SendWindow } from '../core/live-clock.ts';

export const LIVE_EVENT = 'xlwv:live';
export const LIVE_STATUS_EVENT = 'xlwv:live-status';
// POST, with a PageMessage 'bye' as its body: sent with navigator.sendBeacon as
// the page goes, in case the websocket message does not get out.
export const LIVE_BYE_PATH = '/__live/bye';

// The playback state the lights follow. epoch goes up on every play, pause,
// seek, step, speed change and load, so a sample from before one cannot undo it.
export interface PlaybackSample {
  epoch: number;
  playing: boolean;
  rate: number; // speed, song seconds per real second
  t: number; // the song time audible now, seconds
  at: number; // the page's performance.now() when t was read
  // How t moves now (src/web/audio.ts Clock.motion): song seconds per real
  // second, 0 while it holds still; while it holds, for how many ms more (-1
  // not known).
  moving?: number;
  stillMs?: number;
}

export type PageMessage =
  // Who sends to the lights and where; answered with a status.
  | { kind: 'hello'; page: string }
  // Start sending: the server asks each FPP in the networks file whether it is
  // playing first, unless force (the person said to go on anyway).
  | { kind: 'start'; page: string; force: boolean }
  // Ask each FPP in the networks file whether it is playing, and start
  // nothing (the confirmation before sending opens). Answered with a status
  // whose check is this id.
  | { kind: 'check'; page: string; id: number }
  | { kind: 'stop'; page: string; reason: 'switch' | 'closed' }
  // The sequence on screen, by its path in the show folder, and a count that
  // goes up every time the page loads it (a reload after the file changed).
  // path null: nothing that can be sent is on screen.
  | { kind: 'sequence'; page: string; path: string | null; load: number }
  | ({ kind: 'sample'; page: string; offsetMs: number } & PlaybackSample)
  | { kind: 'bye'; page: string };

export type FppState = 'idle' | 'playing' | 'unreachable' | 'not checked';

export interface FppCheck {
  controller: string;
  ip: string;
  state: FppState;
  detail: string; // what it plays, its own status word, or why it could not be asked
}

export interface LiveStats {
  window?: SendWindow; // the last 2 s of playing; absent while paused
  totals: { sent: number; late: number; skipped: number };
  paused: boolean;
  frame: number; // the frame sent last, -1 before the first
  syncErrorMs?: { p50: number; p95: number; mean: number; count: number }; // page's song clock against the lights' clock
}

// How sending to one destination (host:port) went, since the last switch-on.
// sent: packets the computer sent; that is as far as it can tell, the lights
// may still not have them. failed: sends refused. error: the last refusal, as
// the system put it ("send EHOSTUNREACH 192.0.2.1:4048"); hint: its fix in
// plain words, where one is known.
export interface DestinationReport {
  destination: string;
  controllers: string[];
  sent: number;
  failed: number;
  error?: string;
  hint?: string;
}

// A destination on none of the networks this computer is on: its packets go
// to the router, which has to pass them on. A send there that goes only means
// the router got it. networks: the ones this computer is on ("198.51.100.0/24").
export interface RoutedDestination {
  destination: string;
  controllers: string[];
  networks: string[];
}

export interface LiveStatus {
  kind: 'status';
  // Whether this server can send: false with no show folder (XLWV_SHOW) or no
  // networks file. reason says why.
  available: boolean;
  reason?: string;
  targets: DdpTarget[];
  notSent: NotSent[];
  // Set when XLWV_DDP_TARGET sends everything to one address instead.
  override?: string;
  // The page sending to the lights now, if any.
  owner: string | null;
  sending: boolean;
  // The FPP check of the last start or check: absent until one ran.
  fpp?: FppCheck[];
  // The id of the page's 'check' this status answers, with its fpp.
  check?: number;
  // The last start was held because an FPP is playing: start again with force.
  needsConfirm?: boolean;
  // Why sending stopped by itself, once: the page went quiet, the sequence
  // could not be read, the networks file changed.
  stopped?: string;
  // What the sequence on screen is to the server: its path when it can be
  // sent, else why not.
  sequence?: { path: string | null; problem?: string; stepMs?: number; frameCount?: number };
  stats?: LiveStats;
  // Per destination, how the last switch-on's sending went (kept after it
  // stops, until the next switch-on); absent before the first.
  destinations?: DestinationReport[];
  // The destinations the next switch-on sends to that are reached through a
  // router, as this computer's networks are now; absent when none are.
  routed?: RoutedDestination[];
}

export function isPageMessage(v: unknown): v is PageMessage {
  if (v === null || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  if (typeof m.page !== 'string' || m.page.length === 0 || m.page.length > 64) return false;
  switch (m.kind) {
    case 'hello':
    case 'bye':
      return true;
    case 'start':
      return typeof m.force === 'boolean';
    case 'check':
      return typeof m.id === 'number' && Number.isFinite(m.id);
    case 'stop':
      return m.reason === 'switch' || m.reason === 'closed';
    case 'sequence':
      return (m.path === null || typeof m.path === 'string') && typeof m.load === 'number';
    case 'sample':
      return (
        typeof m.epoch === 'number' &&
        typeof m.playing === 'boolean' &&
        typeof m.rate === 'number' &&
        Number.isFinite(m.t) &&
        Number.isFinite(m.at) &&
        typeof m.offsetMs === 'number' &&
        Number.isFinite(m.offsetMs) &&
        (m.moving === undefined || (typeof m.moving === 'number' && Number.isFinite(m.moving))) &&
        (m.stillMs === undefined || (typeof m.stillMs === 'number' && Number.isFinite(m.stillMs)))
      );
    default:
      return false;
  }
}

export function isLiveStatus(v: unknown): v is LiveStatus {
  return v !== null && typeof v === 'object' && (v as { kind?: unknown }).kind === 'status';
}
