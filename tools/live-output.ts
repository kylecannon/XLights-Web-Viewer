// Vite plugin: live output to the lights over DDP, on the dev server only.
// Browsers cannot send UDP, so the page tells the server what it plays and the
// server sends the frames (tools/live-engine.ts, in a worker thread).
//
// Over Vite's HMR websocket (src/web/live-protocol.ts): the page sends
// LIVE_EVENT messages (hello, check, start, stop, sequence, sample, bye), and the
// server answers the page that sent them with a LiveStatus as
// LIVE_STATUS_EVENT. While a page sends to the lights (its owner; one page at
// a time) the server sends it a status every PING_MS, with the sending
// figures, and the page answers each with a sample of its song clock. Those
// answers are what keeps the lights on: the engine blacks them out when none
// has come for WATCHDOG_MS. When the engine cannot (its thread died, hung with
// nothing posted for ENGINE_SILENT_MS, or did not answer a close in time),
// this thread ends it and sends the blackout itself, to the same destinations
// (tools/ddp-socket.ts).
//
//   POST /__live/bye     the page going away (navigator.sendBeacon): the same
//                        as a 'bye' message; 204. Same-origin only.
//   GET  /__live/status  what the server is doing, as JSON, for checks.
//
// Where packets go comes from the show folder's xlights_networks.xml (every
// active DDP controller, src/core/ddp.ts), sized as xLights sizes them with
// the show's xlights_rgbeffects.xml open. Both are read again when they
// change; a networks change stops sending, a layout change only when the
// plan moves. Environment:
//   XLWV_DDP_TARGET=host:port  every packet goes there instead, for every
//                              controller (a test receiver); the FPP check then
//                              asks no FPP unless XLWV_FPP_URL is set too
//   XLWV_FPP_URL=http://...    the FPP check asks this server, for every FPP
//   XLWV_LIVE_LOG=<file>       one line per frame sent (debug)
//
// Before the first send the server asks each FPP in the networks file (Vendor
// FPP, another maker's board that runs FPP, or Protocol "Player Only") for
// GET /api/fppd/status; a player that is not idle holds the start until the
// page says to go on. A 'check' asks the same and starts nothing: the page's
// confirmation shows the answer.
//
// Runs under Node's type stripping, like tools/show-route.ts.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { networkControllers } from '../src/core/layout.ts';
import type { ControllerInfo } from '../src/core/layout.ts';
import { showControllers } from '../src/core/show.ts';
import { parseXml } from '../src/core/xml.ts';
import { destinationFor, networksOf, parseDestination, planOutputs, throughRouter } from '../src/core/ddp.ts';
import type { Destination, LocalAddress, OutputPlan, ShowPlayer } from '../src/core/ddp.ts';
import { isPageMessage, LIVE_BYE_PATH, LIVE_EVENT, LIVE_STATUS_EVENT } from '../src/web/live-protocol.ts';
import type { DestinationReport, FppCheck, LiveStats, LiveStatus, PageMessage, RoutedDestination } from '../src/web/live-protocol.ts';
import { watchShow } from './show-route.ts';
import { destinationKey, sendBlackout } from './ddp-socket.ts';
import type { EngineIn, EngineOut } from './live-engine.ts';

export const PING_MS = 250;
export const WATCHDOG_MS = 1000;
export const FPP_TIMEOUT_MS = 1500;
// The longest a close waits for the engine's blackout (3 sends 30 ms apart).
const SENT_WAIT_MS = 500;
// While the lights are lit, an engine that has posted nothing for this long
// (6 of its 500 ms figures) has hung: it is ended and this thread blacks the
// lights out, as when it dies. It counts from the start too, which covers the
// thread's own start-up.
export const ENGINE_SILENT_MS = 3000;
const NETWORKS_FILE = 'xlights_networks.xml';
const RGBEFFECTS_FILE = 'xlights_rgbeffects.xml';
const STATUS_PATH = '/__live/status';

export interface LiveOutputOptions {
  showDir: string | undefined;
  ddpTarget?: string; // XLWV_DDP_TARGET
  fppUrl?: string; // XLWV_FPP_URL
  logFile?: string; // XLWV_LIVE_LOG
  engineSilentMs?: number; // ENGINE_SILENT_MS, for tests
  localAddresses?: () => LocalAddress[]; // this computer's IPv4 addresses, for tests
}

// This computer's IPv4 addresses off loopback, read afresh each time: the
// network it is on can change while the dev server runs.
function ipv4Addresses(): LocalAddress[] {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a !== undefined && a.family === 'IPv4' && !a.internal)
    .map((a) => ({ address: a!.address, netmask: a!.netmask }));
}

// The part of Vite's HotChannelClient used here.
export interface PageClient {
  send(event: string, payload: unknown): void;
}

// The part of a Worker used here, so tests can stand in for the engine.
export interface EngineHandle {
  post(m: EngineIn): void;
  onMessage(fn: (m: EngineOut) => void): void;
  // fn(why) once if the engine ends by itself (an error it did not catch, or
  // its thread exiting), not when close() ends it. why: what happened, for
  // the page, as "the lights' sender failed (...)".
  onEnd?(fn: (why: string) => void): void;
  close(): Promise<void>;
}

// script: the engine's module; tests pass another.
export function workerEngine(script: URL = new URL('./live-engine.ts', import.meta.url)): EngineHandle {
  const w = new Worker(script);
  w.unref();
  const ends: ((why: string) => void)[] = [];
  let over = false;
  const end = (why: string): void => {
    if (over) return;
    over = true;
    for (const fn of ends) fn(why);
  };
  // Without an error listener, an error the worker does not catch is thrown
  // again on this thread and ends the dev server, with no blackout sent.
  w.on('error', (err: unknown) => {
    const text = err instanceof Error ? err.message : String(err);
    console.error(`[xlwv live output] the sender failed: ${text}`);
    end(`the lights' sender failed (${text})`);
  });
  w.on('exit', (code: number) => end(`the lights' sender ended (exit code ${code})`));
  return {
    post: (m) => w.postMessage(m),
    onMessage: (fn) => w.on('message', fn),
    onEnd: (fn) => {
      ends.push(fn);
    },
    close: async () => {
      over = true;
      await w.terminate();
    },
  };
}

// ------------------------------------------------------------------ FPP check

// What an FPP's /api/fppd/status says about it: idle, or busy with something
// that sends to the lights (playing, paused on a frame, test mode).
export function readFppStatus(body: unknown): { state: 'idle' | 'playing'; detail: string } {
  const s = (body ?? {}) as Record<string, unknown>;
  const name = typeof s.status_name === 'string' ? s.status_name : typeof s.status === 'number' && s.status === 0 ? 'idle' : 'unknown';
  if (name === 'idle') return { state: 'idle', detail: 'idle' };
  const seq = typeof s.current_sequence === 'string' && s.current_sequence !== '' ? s.current_sequence : '';
  if (name === 'playing') return { state: 'playing', detail: seq ? `playing ${seq}` : 'playing' };
  if (name === 'paused') return { state: 'playing', detail: seq ? `paused on ${seq}` : 'paused' };
  if (name === 'testing') return { state: 'playing', detail: 'in test mode' };
  return { state: 'playing', detail: name };
}

// Asks each player for its status. fppUrl: ask that server instead of each
// player's own address. guarded: XLWV_DDP_TARGET is set without XLWV_FPP_URL,
// so nothing on the network is asked.
export async function checkPlayers(players: readonly ShowPlayer[], fppUrl: string | undefined, guarded: boolean, timeoutMs = FPP_TIMEOUT_MS): Promise<FppCheck[]> {
  return Promise.all(
    players.map(async (p): Promise<FppCheck> => {
      if (guarded && fppUrl === undefined) {
        return { controller: p.controller, ip: p.ip, state: 'not checked', detail: 'XLWV_DDP_TARGET is set, so no FPP on the network was asked' };
      }
      const base = fppUrl ?? `http://${p.ip}`;
      try {
        const res = await fetch(new URL('/api/fppd/status', base), { signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) return { controller: p.controller, ip: p.ip, state: 'unreachable', detail: `it answered ${res.status}` };
        return { controller: p.controller, ip: p.ip, ...readFppStatus(await res.json()) };
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        return { controller: p.controller, ip: p.ip, state: 'unreachable', detail: timedOut ? 'no answer in time' : 'could not connect' };
      }
    }),
  );
}

// ------------------------------------------------------------------ paths

function isInside(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

// The .fseq a page names by its path in the show folder, or why it cannot be sent.
export function resolveSequence(root: string, rel: string): { file: string } | { problem: string } {
  if (!/\.fseq$/i.test(rel) || rel.includes('\0') || rel.includes('\\')) return { problem: 'not an .fseq in the show folder' };
  const target = path.resolve(root, rel);
  if (!isInside(target, root)) return { problem: 'not in the show folder' };
  let real: string;
  try {
    real = fs.realpathSync(target);
  } catch {
    return { problem: 'not found in the show folder' };
  }
  if (!isInside(real, root)) return { problem: 'not in the show folder' };
  return { file: real };
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ the server side

export class LiveOutput {
  private readonly root: string | undefined;
  private readonly override: Destination | undefined;
  private readonly overrideText: string | undefined;
  private readonly fppUrl: string | undefined;
  private readonly logFile: string | undefined;
  private readonly makeEngine: () => EngineHandle;
  private engine: EngineHandle | null = null;
  // When the engine last posted anything (it posts its figures every 500 ms
  // while its thread runs), and the timer that watches for its silence while
  // the lights are lit.
  private heardAt = 0;
  private readonly silentMs: number;
  private silenceTimer: ReturnType<typeof setInterval> | null = null;
  private plan: OutputPlan = { targets: [], notSent: [], players: [] };
  private problem: string | undefined;

  private owner: { page: string; client: PageClient } | null = null;
  // The page whose start waits on the FPP check, and whether it switched off
  // or went away meanwhile (the start then ends there).
  private starting: { page: string; cancelled: boolean } | null = null;
  private readonly sequences = new Map<string, { path: string | null; load: number }>();
  // The pages that asked, so each hears when the lights change hands.
  private readonly pages = new Map<string, PageClient>();
  private sentWaiters: (() => void)[] = [];
  // Where the engine was told to send, from its start until it says its
  // blackout went: what this thread blacks out if the engine cannot.
  private lit: { targets: OutputPlan['targets']; override: Destination | undefined } | null = null;
  // This thread's blackout, while it goes; nothing starts meanwhile.
  private blacking: Promise<void> | null = null;
  private closing: Promise<void> | null = null;
  private seqInfo: LiveStatus['sequence'];
  private openFile: string | null = null;
  private fpp: FppCheck[] | undefined;
  // Counts the times each FPP was asked (a start or a check): an answer that
  // comes back after a newer one was asked for is not what the FPP does now.
  private fppAsked = 0;
  private needsConfirm = false;
  private stopped: { page: string; text: string } | null = null;
  private stats: LiveStats | undefined;
  // How each destination went since the last start, as the engine last said;
  // kept after a stop, for the drawer, the confirmation and /__live/status.
  private destinations: DestinationReport[] | undefined;
  private readonly localAddresses: () => LocalAddress[];
  counts: Record<string, number> = {};
  private ping: ReturnType<typeof setInterval> | null = null;

  constructor(opts: LiveOutputOptions, makeEngine: () => EngineHandle = workerEngine) {
    this.makeEngine = makeEngine;
    this.localAddresses = opts.localAddresses ?? ipv4Addresses;
    this.silentMs = opts.engineSilentMs ?? ENGINE_SILENT_MS;
    this.fppUrl = opts.fppUrl === undefined || opts.fppUrl === '' ? undefined : opts.fppUrl;
    this.logFile = opts.logFile === undefined || opts.logFile === '' ? undefined : opts.logFile;
    if (opts.ddpTarget !== undefined && opts.ddpTarget !== '') {
      this.override = parseDestination(opts.ddpTarget);
      this.overrideText = opts.ddpTarget;
      // A test target that cannot be read must not fall back to the real controllers.
      if (!this.override) this.problem = `XLWV_DDP_TARGET is "${opts.ddpTarget}", which is not host:port, so nothing is sent.`;
    }
    if (opts.showDir) {
      try {
        this.root = fs.realpathSync(opts.showDir);
      } catch {
        this.root = undefined;
      }
    }
    this.loadNetworks();
  }

  get networksPath(): string | undefined {
    return this.root === undefined ? undefined : path.join(this.root, NETWORKS_FILE);
  }

  // Reads the networks file again (at start and when it or the layout changes
  // on disk). The controllers are sized as xLights sizes them once the show
  // is open (showControllers: an AutoSize controller holds its models, and the
  // ones after it move), which needs the layout; without a layout that can be
  // read, they keep the sizes the networks file gives.
  loadNetworks(): void {
    const file = this.networksPath;
    if (file === undefined || this.root === undefined) {
      this.plan = { targets: [], notSent: [], players: [] };
      return;
    }
    try {
      const networks = fs.readFileSync(file, 'utf8');
      let controllers: ControllerInfo[] | undefined;
      try {
        controllers = showControllers(fs.readFileSync(path.join(this.root, RGBEFFECTS_FILE), 'utf8'), networks);
      } catch {
        controllers = undefined;
      }
      this.plan = planOutputs(controllers ?? networkControllers(parseXml(networks)));
    } catch {
      this.plan = { targets: [], notSent: [], players: [] };
    }
  }

  private unavailable(): string | undefined {
    if (this.problem) return this.problem;
    if (this.root === undefined) return 'The dev server was started without a show folder (XLWV_SHOW).';
    if (this.plan.targets.length === 0) return `The show's ${NETWORKS_FILE} has no active DDP controller to send to.`;
    return undefined;
  }

  status(page: string | null): LiveStatus {
    const reason = this.unavailable();
    const st: LiveStatus = {
      kind: 'status',
      available: reason === undefined,
      reason,
      targets: this.plan.targets,
      notSent: this.plan.notSent,
      override: this.override ? `${this.override.host}:${this.override.port}` : this.overrideText,
      owner: this.owner?.page ?? null,
      sending: this.owner !== null,
      fpp: this.fpp,
      needsConfirm: this.needsConfirm || undefined,
      sequence: this.owner && this.owner.page === page ? this.seqInfo : undefined,
      stats: this.owner && this.owner.page === page ? this.stats : undefined,
      destinations: this.destinations,
      routed: reason === undefined ? this.routed() : undefined,
    };
    if (this.stopped && this.stopped.page === page) {
      st.stopped = this.stopped.text;
      this.stopped = null;
    }
    return st;
  }

  // The destinations a switch-on sends to that are on none of this computer's
  // networks: undefined when there are none. Read from the interfaces, no
  // packet sent.
  private routed(): RoutedDestination[] | undefined {
    const addresses = this.localAddresses();
    const out = new Map<string, RoutedDestination>();
    for (const t of this.plan.targets) {
      const d = destinationFor(t, this.override);
      if (!throughRouter(d.host, addresses)) continue;
      const key = destinationKey(d);
      const r = out.get(key) ?? { destination: key, controllers: [], networks: networksOf(addresses) };
      r.controllers.push(t.controller);
      out.set(key, r);
    }
    return out.size > 0 ? [...out.values()] : undefined;
  }

  // Asks each FPP in the networks file what it is doing. The answer becomes
  // the FPP's state (fpp in every status) unless a newer one was asked for.
  private async askPlayers(): Promise<FppCheck[]> {
    const asked = ++this.fppAsked;
    const fpp = await checkPlayers(this.plan.players, this.fppUrl, this.override !== undefined);
    if (asked === this.fppAsked) this.fpp = fpp;
    return fpp;
  }

  private ensureEngine(): EngineHandle {
    if (this.engine) return this.engine;
    const e = this.makeEngine();
    e.onMessage((m) => {
      if (this.engine === e) this.heardAt = nowMs();
      this.fromEngine(m);
    });
    // An engine that died is let go, so the next start makes a new one. If
    // the lights were on, this thread blacks them out; then the page sending
    // is told it stopped, and why, and the lights are free.
    e.onEnd?.((why) => {
      if (this.engine !== e) return;
      this.engine = null;
      for (const w of this.sentWaiters.splice(0)) w();
      if (!this.lit) {
        this.fromEngine({ type: 'stopped', reason: `Sending stopped: ${why}.` });
        return;
      }
      void this.blackoutHere(e, why);
    });
    this.engine = e;
    return e;
  }

  // From a start until the lights are dark again (lit cleared): an engine
  // that posts nothing for silentMs has hung, its own watchdog with it, and
  // the lights would hold the last frame it sent. It is ended, as one that
  // died, and this thread blacks them out. Whether or not a page still sends:
  // a stop whose blackout never came leaves them lit as well.
  private watchSilence(): void {
    this.heardAt = nowMs();
    if (this.silenceTimer) return;
    this.silenceTimer = setInterval(() => {
      const e = this.engine;
      if (!this.lit || !e) {
        if (this.silenceTimer) clearInterval(this.silenceTimer);
        this.silenceTimer = null;
        return;
      }
      if (nowMs() - this.heardAt < this.silentMs) return;
      // After this thread itself was held up, the engine's figures may still
      // wait on the port when this timer runs: looked at again after the
      // loop's next poll, which reads them.
      setImmediate(() => {
        const quiet = nowMs() - this.heardAt;
        if (this.engine !== e || !this.lit || quiet < this.silentMs) return;
        this.engine = null;
        for (const w of this.sentWaiters.splice(0)) w();
        console.error(`[xlwv live output] the sender posted nothing for ${Math.round(quiet)} ms: ending it`);
        void this.blackoutHere(e, `the lights' sender stopped answering (nothing from it for ${(quiet / 1000).toFixed(1)} s)`);
      });
    }, Math.min(250, this.silentMs));
    this.silenceTimer.unref?.();
  }

  // The engine could not black the lights out: it is ended, so nothing of it
  // goes out after, and this thread sends the blackout to where it sent.
  // why: the engine died (the page is told after); undefined: a close.
  private blackoutHere(e: EngineHandle | null, why?: string): Promise<void> {
    const lit = this.lit;
    this.lit = null;
    if (!lit) return Promise.resolve();
    const blacking = (async () => {
      let failed: string[];
      let hint: string | undefined;
      try {
        if (e) await e.close().catch(() => undefined);
        const r = await sendBlackout(lit.targets, lit.override);
        for (const [key, n] of Object.entries(r.counts)) this.counts[key] = (this.counts[key] ?? 0) + n;
        failed = r.failed;
        hint = r.hint;
        const to = Object.keys(r.counts).join(', ') || 'nowhere';
        console.error(`[xlwv live output] ${why ?? 'the sender did not answer the close'}: blacked out from the server thread, to ${to}${failed.length ? `; not to ${failed.join(', ')}` : ''}`);
      } catch (err) {
        failed = [err instanceof Error ? err.message : String(err)];
        console.error(`[xlwv live output] the blackout from the server thread failed: ${failed[0]}`);
      } finally {
        this.blacking = null;
      }
      if (why !== undefined) {
        const outcome =
          failed.length === 0
            ? 'The lights were blacked out.'
            : `The lights could not all be blacked out (${failed.join('; ')}), so they may still show the last frame sent.${hint ? ` ${hint}` : ''}`;
        this.fromEngine({ type: 'stopped', reason: `Sending stopped: ${why}. ${outcome}` });
      }
    })();
    this.blacking = blacking;
    return blacking;
  }

  private fromEngine(m: EngineOut): void {
    switch (m.type) {
      case 'stats':
        this.stats = m.stats;
        this.counts = m.counts;
        if (m.destinations) this.destinations = m.destinations;
        return;
      case 'sent':
        this.counts = m.counts;
        if (m.destinations) this.destinations = m.destinations;
        // The engine's blackout went. A page that started again since keeps
        // the lights on: this one was for the stop before.
        if (!this.owner) this.lit = null;
        for (const w of this.sentWaiters.splice(0)) w();
        return;
      case 'stopped': {
        // Stopped by itself, after its own blackout ('sent' comes first).
        this.lit = null;
        const owner = this.owner;
        this.release(owner?.page);
        if (owner) {
          this.stopped = { page: owner.page, text: m.reason };
          owner.client.send(LIVE_STATUS_EVENT, this.status(owner.page));
        }
        return;
      }
      case 'sequence':
        this.seqInfo = { path: this.ownerPath(), problem: m.problem, stepMs: m.stepMs, frameCount: m.frameCount };
        return;
    }
  }

  private ownerPath(): string | null {
    return this.owner ? (this.sequences.get(this.owner.page)?.path ?? null) : null;
  }

  // A message from a page; reply answers that page.
  async message(m: PageMessage, client: PageClient, now: number): Promise<void> {
    const isOwner = this.owner?.page === m.page;
    if (m.kind !== 'bye') this.remember(m.page, client);
    switch (m.kind) {
      case 'hello':
        client.send(LIVE_STATUS_EVENT, this.status(m.page));
        return;
      case 'sequence':
        this.sequences.delete(m.page);
        this.sequences.set(m.page, { path: m.path, load: m.load });
        while (this.sequences.size > 32) this.sequences.delete(this.sequences.keys().next().value as string);
        if (isOwner) this.sendSequence();
        return;
      case 'sample':
        if (!isOwner) return;
        this.engine?.post({ type: 'sample', epoch: m.epoch, playing: m.playing, rate: m.rate, t: m.t, at: m.at, recvAt: now, offsetMs: m.offsetMs, moving: m.moving, stillMs: m.stillMs });
        return;
      case 'start':
        await this.start(m.page, m.force, client);
        return;
      case 'check': {
        // The page's confirmation shows what each FPP is doing; nothing
        // starts. It opened again, so a start held earlier is not waiting.
        this.needsConfirm = false;
        const fpp = await this.askPlayers();
        // Its own answer, whatever came back first; never a start's question.
        client.send(LIVE_STATUS_EVENT, { ...this.status(m.page), fpp, check: m.id, needsConfirm: undefined });
        return;
      }
      case 'stop':
        this.cancelStart(m.page);
        if (isOwner) this.stop(m.reason);
        // Switched off at the FPP question: it is not asked again.
        else this.needsConfirm = false;
        client.send(LIVE_STATUS_EVENT, this.status(m.page));
        return;
      case 'bye':
        this.bye(m.page);
        return;
    }
  }

  // The page went away (a 'bye' over the websocket or as a beacon).
  bye(page: string): void {
    this.pages.delete(page);
    this.cancelStart(page);
    if (this.owner?.page === page) this.stop('closed');
  }

  // A start waiting on the FPP check ends there: the page switched off or went.
  private cancelStart(page: string): void {
    if (this.starting?.page === page) this.starting.cancelled = true;
  }

  private remember(page: string, client: PageClient): void {
    this.pages.delete(page);
    this.pages.set(page, client);
    while (this.pages.size > 32) this.pages.delete(this.pages.keys().next().value as string);
  }

  // The lights changed hands: every other page that asked hears it, so a
  // switch another tab held is free again (or taken) without asking.
  private tellOthers(except: string | undefined): void {
    for (const [page, client] of this.pages) {
      if (page === except) continue;
      try {
        client.send(LIVE_STATUS_EVENT, this.status(page));
      } catch {
        this.pages.delete(page); // its socket is gone
      }
    }
  }

  private async start(page: string, force: boolean, client: PageClient): Promise<void> {
    // Nothing starts while this thread blacks the lights out.
    if (this.unavailable() !== undefined || (this.owner && this.owner.page !== page) || this.starting !== null || this.blacking !== null) {
      client.send(LIVE_STATUS_EVENT, this.status(page));
      return;
    }
    if (this.owner) {
      client.send(LIVE_STATUS_EVENT, this.status(page));
      return;
    }
    const starting = { page, cancelled: false };
    this.starting = starting;
    try {
      if (!force) {
        const fpp = await this.askPlayers();
        // Switched off or gone while the FPP was asked: nothing starts.
        if (starting.cancelled) return;
        if (fpp.some((f) => f.state === 'playing')) {
          this.needsConfirm = true;
          client.send(LIVE_STATUS_EVENT, { ...this.status(page), fpp });
          return;
        }
      }
      // The networks file may have changed meanwhile, another page taken the
      // lights, or this thread begun a blackout.
      if (this.unavailable() !== undefined || this.owner !== null || this.blacking !== null) {
        client.send(LIVE_STATUS_EVENT, this.status(page));
        return;
      }
      this.needsConfirm = false;
      this.owner = { page, client };
      this.stats = undefined;
      this.destinations = undefined;
      const e = this.ensureEngine();
      e.post({ type: 'config', targets: this.plan.targets, override: this.override, logFile: this.logFile, watchdogMs: WATCHDOG_MS });
      this.lit = { targets: this.plan.targets, override: this.override };
      this.watchSilence();
      this.sendSequence();
      e.post({ type: 'start' });
      this.ping = setInterval(() => {
        const o = this.owner;
        if (o) o.client.send(LIVE_STATUS_EVENT, this.status(o.page));
      }, PING_MS);
      client.send(LIVE_STATUS_EVENT, this.status(page));
      this.tellOthers(page);
    } finally {
      if (this.starting === starting) this.starting = null;
    }
  }

  private sendSequence(): void {
    const owner = this.owner;
    if (!owner || this.root === undefined) return;
    const s = this.sequences.get(owner.page);
    let file: string | null = null;
    if (s?.path) {
      const r = resolveSequence(this.root, s.path);
      if ('file' in r) file = r.file;
      else this.seqInfo = { path: s.path, problem: r.problem };
    } else {
      this.seqInfo = { path: null, problem: 'No sequence from the show folder is open.' };
    }
    this.openFile = file;
    this.engine?.post({ type: 'sequence', file, load: s?.load ?? 0 });
  }

  stop(reason: string): void {
    const owner = this.owner;
    if (!owner) return;
    this.engine?.post({ type: 'stop', reason });
    this.release(owner.page);
  }

  // except: the page that was sending, which gets its own answer.
  private release(except: string | undefined): void {
    this.owner = null;
    this.openFile = null;
    this.seqInfo = undefined;
    if (this.ping) clearInterval(this.ping);
    this.ping = null;
    this.tellOthers(except);
  }

  // The show folder changed on disk (the dev server's watcher): rel paths.
  filesChanging(paths: string[]): void {
    if (this.openFile && this.root && paths.some((p) => path.join(this.root as string, p) === this.openFile)) this.engine?.post({ type: 'hold' });
  }

  filesSettled(paths: string[]): void {
    const changed = [NETWORKS_FILE, RGBEFFECTS_FILE].filter((f) => paths.includes(f));
    if (changed.length > 0) {
      // Where the channels go, and the players that are asked before sending starts.
      const sendsTo = (): string => JSON.stringify([this.plan.targets, this.plan.players]);
      const before = sendsTo();
      this.loadNetworks();
      // xLights writes both files on every save of the layout
      // (LayoutPanel.cpp:4817 and :4839). A save that leaves those two as they
      // were does not stop the lights.
      const owner = this.owner;
      if (owner && sendsTo() !== before) {
        this.stop('networks');
        this.stopped = { page: owner.page, text: `The show's ${changed.join(' and ')} changed, so sending stopped. Switch it on again to send with the new one.` };
        owner.client.send(LIVE_STATUS_EVENT, this.status(owner.page));
      }
    }
    if (this.openFile && this.root && paths.some((p) => path.join(this.root as string, p) === this.openFile)) this.engine?.post({ type: 'reopen' });
  }

  // The dev server is closing or restarting, or the process is going (a
  // signal): blacks the lights out when they are on and waits for that, at
  // most SENT_WAIT_MS, then ends the engine. An engine that did not say its
  // blackout went (it hung, or a stop just before had not finished) is ended
  // first, and this thread sends the blackout. Once; later calls get the same.
  close(): Promise<void> {
    this.closing ??= (async () => {
      const e = this.engine;
      if (this.owner && e) {
        const sent = new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, SENT_WAIT_MS);
          this.sentWaiters.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
        this.stop('closed');
        await sent;
      }
      this.engine = null;
      if (this.lit) await this.blackoutHere(e);
      else if (e) await e.close();
      // A blackout this thread began when the engine died.
      await this.blacking;
    })();
    return this.closing;
  }

  // POST /__live/bye and GET /__live/status.
  middleware(): (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void {
    return (req, res, next) => {
      const url = (req.url ?? '').split('?')[0];
      if (url === STATUS_PATH && req.method === 'GET') {
        const body = JSON.stringify({
          sending: this.owner !== null,
          owner: this.owner?.page ?? null,
          counts: this.counts,
          destinations: this.destinations ?? null,
          routed: this.routed() ?? null,
          stats: this.stats,
          override: this.override ?? null,
          targets: this.plan.targets.length,
          sequence: this.seqInfo ?? null,
        });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(body);
        return;
      }
      if (url !== LIVE_BYE_PATH) {
        next();
        return;
      }
      if (req.method !== 'POST' || !sameOrigin(req)) {
        req.resume();
        res.writeHead(req.method !== 'POST' ? 405 : 403);
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size <= 4096) chunks.push(c);
      });
      req.on('end', () => {
        let m: unknown;
        try {
          m = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          m = undefined;
        }
        if (isPageMessage(m) && m.kind === 'bye') this.bye(m.page);
        res.writeHead(204);
        res.end();
      });
    };
  }
}

function nowMs(): number {
  return Number(process.hrtime.bigint()) / 1e6;
}

// The plugin. Only the dev server has it: preview and the build serve no page
// that could drive the lights, and the page offers no switch there.
export function liveOutput(opts: LiveOutputOptions): Plugin {
  return {
    name: 'xlwv-live-output',
    apply: 'serve',
    configureServer(server) {
      const live = new LiveOutput(opts);
      server.middlewares.use(live.middleware());
      server.ws.on(LIVE_EVENT, (data: unknown, client: PageClient) => {
        const now = nowMs();
        if (isPageMessage(data)) void live.message(data, client, now);
      });
      let watch: { close(): void } | undefined;
      if (opts.showDir) {
        watch = watchShow(opts.showDir, (m) => (m.kind === 'changing' ? live.filesChanging(m.paths) : live.filesSettled(m.paths)));
      }
      current?.end();
      current = { live, end: (): void => watch?.close(), signals: blackoutOnSignals(live) };
    },
    // server.close(), which Vite awaits on SIGTERM (and a closed stdin) before
    // it exits, and on a restart.
    async closeServer() {
      const c = current;
      current = undefined;
      if (!c) return;
      c.end();
      await c.live.close();
      c.signals();
    },
  };
}

let current: { live: LiveOutput; end(): void; signals(): void } | undefined;

// Ctrl-C (SIGINT) and a closed terminal (SIGHUP) end the dev server without
// server.close(): Vite's own SIGINT handler raises the signal again at once.
// While the lights are on, this holds the process (a listener keeps the signal
// from ending it) until they are blacked out, then raises the signal again
// with nothing left listening. Returns the remover.
function blackoutOnSignals(live: LiveOutput): () => void {
  const signals = ['SIGINT', 'SIGHUP'] as const;
  let going = false;
  const remove = (): void => {
    for (const s of signals) process.off(s, onSignal);
  };
  function onSignal(signal: NodeJS.Signals): void {
    if (going) return;
    going = true;
    void live.close().finally(() => {
      remove();
      process.kill(process.pid, signal);
    });
  }
  for (const s of signals) process.on(s, onSignal);
  return remove;
}
