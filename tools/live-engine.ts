// The live output's sender, in a worker thread of the dev server
// (tools/live-output.ts starts it): reads the sequence's frames from the .fseq
// on disk, keeps the lights' clock from the page's samples, and sends each
// frame to the DDP controllers as it comes due. A worker, so the dev server's
// own work (module transforms, the song and sequence it serves the page) never
// delays a frame.
//
// Messages in (EngineIn) and out (EngineOut) are below. Times are ms on
// process.hrtime, which the dev server's thread shares, so the receive times it
// stamps on the page's samples are on this clock too.
//
// Every packet goes through sendTarget(), on a socket connected to
// destinationFor's answer (tools/ddp-socket.ts says what that guarantees).
// A packet counts as sent once the system took it. A destination whose sends
// are refused for good (macOS Local Network privacy refuses every one) stops
// all sending at once, as the watchdog does, and says why: there is no probe
// before the start, the first frame's sends are the probe.
// (Connected sockets are also quicker: a send to an address string waits a
// turn for its lookup, which spread a frame's packets over about 3 ms.)
//
// Runs under Node's type stripping, like tools/show-route.ts.

import fs from 'node:fs';
import zlib from 'node:zlib';
import { parentPort } from 'node:worker_threads';
import { openFseq } from '../src/core/fseq.ts';
import type { BlockDecoder, FseqFile } from '../src/core/fseq.ts';
import { openFileAccess } from '../src/node/file.ts';
import type { FileAccess } from '../src/node/file.ts';
import { limitedError, limitedOptions } from '../src/node/decoder.ts';
import { blockLimit, checkZstdFrames } from '../src/core/decode-limit.ts';
import { copyRuns, ddpPackets, destinationFor, fillTarget } from '../src/core/ddp.ts';
import type { CopyRun, DdpTarget, Destination } from '../src/core/ddp.ts';
import { BLACKOUT_GAP_MS, BLACKOUT_REPEATS, destinationKey, failureHint, openLink, resetCounts, sendOn, settled } from './ddp-socket.ts';
import type { Link } from './ddp-socket.ts';
import { ClockOffset, FrameSlots, KEEPALIVE_MS, MediaLine, SendStats, Watchdog } from '../src/core/live-clock.ts';
import { FrameCache } from '../src/web/frames.ts';
import type { DestinationReport, LiveStats } from '../src/web/live-protocol.ts';

export type EngineIn =
  | { type: 'config'; targets: DdpTarget[]; override?: Destination; logFile?: string; watchdogMs?: number }
  | { type: 'start' }
  | { type: 'stop'; reason: string }
  // file: absolute path, null for none; load: the page's load count for it.
  | { type: 'sequence'; file: string | null; load: number }
  | { type: 'hold' } // the .fseq is being written: keep sending what was sent
  // It has settled: read it again. Whether or not the page reloads it, the
  // file open before was rewritten in place: read with its old header, its
  // frames come out torn (measured: frames matching neither render, then all
  // zeros past the new end).
  | { type: 'reopen' }
  | { type: 'sample'; epoch: number; playing: boolean; rate: number; t: number; at: number; recvAt: number; offsetMs: number; moving?: number; stillMs?: number };

export type EngineOut =
  // counts: packets the system took per destination, since the engine began;
  // destinations: how each went since the last start.
  | { type: 'stats'; stats: LiveStats; counts: Record<string, number>; destinations?: DestinationReport[] }
  | { type: 'stopped'; reason: string } // stopped by itself (watchdog, read error, sends refused)
  | { type: 'sequence'; file: string | null; stepMs?: number; frameCount?: number; problem?: string }
  | { type: 'sent'; counts: Record<string, number>; destinations?: DestinationReport[] }; // after every stop

export function nowMs(): number {
  return Number(process.hrtime.bigint()) / 1e6;
}

// zstd and zlib on node:zlib's thread pool, so decoding a block never holds up a
// send. A block that would decode to more than blockLimit(rawSize) is refused,
// as src/node/decoder.ts refuses it.
export const asyncDecoder: BlockDecoder = (compressed, rawSize, kind) =>
  new Promise((resolve, reject) => {
    const limit = blockLimit(rawSize);
    const what = `A ${rawSize}-byte block`;
    const done = (err: Error | null, out: Buffer): void => {
      if (err) {
        reject(limitedError(err, what, limit));
        return;
      }
      const d = new Uint8Array(out.buffer, out.byteOffset, out.length);
      if (d.length === rawSize) resolve(d);
      else {
        // A copy: a view of a long decode would keep all of it in the cache.
        const o = new Uint8Array(rawSize);
        o.set(d.subarray(0, rawSize));
        resolve(o);
      }
    };
    if (rawSize === 0) resolve(new Uint8Array(0));
    else if (kind === 'zstd') {
      checkZstdFrames(compressed, limit, what); // throws inside the executor: rejects
      zlib.zstdDecompress(compressed, limitedOptions(kind, limit), done);
    }
    else zlib.inflate(compressed, limitedOptions(kind, limit), done);
  });

// How long before a slot the timer wakes; the rest is waited out a turn of the
// event loop at a time.
export const WAKE_EARLY_MS = 2;
const STATS_MS = 500;
// The most the frames read ahead may hold (8 frames is the least read ahead
// whatever their size; with MAX_CHANNELS, 32 MiB). Every show measured reads
// its 400 ms ahead well under it: 16 frames of 2.27 million channels is 36 MB.
const AHEAD_BYTES = 64 * 1024 * 1024;
const SYNC_SETTLE_MS = 1000;

interface OpenSequence {
  file: string;
  load: number;
  stamp: string; // size and mtime when opened
  access: FileAccess;
  fseq: FseqFile;
  cache: FrameCache;
  runs: CopyRun[][]; // per target
}

class Engine {
  private targets: DdpTarget[] = [];
  private override: Destination | undefined;
  private links = new Map<string, Link>();
  private seqNum: number[] = [];
  private buffers: Uint8Array[] = [];
  // Packets taken on links since closed or counted afresh; with each open
  // link's own count, the counts posted.
  private readonly counted = new Map<string, number>();
  private log: fs.WriteStream | null = null;

  private sending = false;
  private seq: OpenSequence | null = null;
  private wanted: { file: string | null; load: number } = { file: null, load: -1 };
  private opening = 0;
  private held = false;
  private lastSent: Uint8Array[] | null = null; // per target, the last frame's bytes

  private offset = new ClockOffset();
  private line = new MediaLine();
  private readonly slots = new FrameSlots();
  private readonly stats = new SendStats();
  private watchdog = new Watchdog(1000);
  private offsetMs = 0;
  private lastFrame = -1;
  private readonly syncErrors: number[] = [];
  private lastSnapAt = -Infinity;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private immediate: ReturnType<typeof setImmediate> | null = null;
  private waitingFor = -1; // a frame being read for a slot that is due
  private readonly statsTimer: ReturnType<typeof setInterval>;
  private readonly dogTimer: ReturnType<typeof setInterval>;
  private readonly post: (m: EngineOut) => void;

  constructor(post: (m: EngineOut) => void) {
    this.post = post;
    this.statsTimer = setInterval(() => this.postStats(), STATS_MS);
    this.dogTimer = setInterval(() => {
      if (this.sending && this.watchdog.lapsed(nowMs())) void this.stop('The page stopped answering, so the lights were blacked out.', true);
    }, 100);
  }

  handle(m: EngineIn): void {
    switch (m.type) {
      case 'config':
        this.targets = m.targets;
        this.override = m.override;
        this.seqNum = m.targets.map(() => 1);
        this.buffers = m.targets.map((t) => new Uint8Array(t.channels));
        this.watchdog = new Watchdog(m.watchdogMs ?? 1000);
        if (m.logFile && !this.log) {
          const log = fs.createWriteStream(m.logFile, { flags: 'a' });
          // A log that cannot be written (its folder missing, say) is dropped
          // and sending goes on; unheard, the error would end the engine.
          log.on('error', (err) => {
            console.error(`[xlwv live output] XLWV_LIVE_LOG not written: ${err.message}`);
            if (this.log === log) this.log = null;
          });
          this.log = log;
        }
        if (this.seq) this.seq.runs = this.targets.map((t) => copyRuns(t, (abs) => this.seq!.fseq.storedOffset(abs)));
        return;
      case 'start':
        this.begin();
        return;
      case 'stop':
        void this.stop(m.reason, false);
        return;
      case 'sequence':
        void this.setSequence(m.file, m.load);
        return;
      case 'hold':
        this.held = true;
        return;
      case 'reopen':
        if (this.wanted.file !== null) void this.open(this.wanted.file, this.wanted.load, true);
        return;
      case 'sample':
        this.sample(m);
        return;
    }
  }

  private begin(): void {
    if (this.sending) return;
    this.sending = true;
    // A new page may be the one sending: its clock and epochs start afresh.
    this.offset = new ClockOffset();
    this.line = new MediaLine();
    this.watchdog.feed(nowMs());
    this.lastFrame = -1;
    this.lastSent = null;
    this.stats.stop();
    this.stats.totals = { sent: 0, late: 0, skipped: 0 };
    this.syncErrors.length = 0;
    this.slots.restart(nowMs());
    // The first slot waits for the sockets, which connect within a turn or two.
    // One that cannot connect (no route to it) stops sending and says why; it
    // stays, dead, so the destinations posted name it.
    void this.connectAll().then(() => {
      if (!this.sending) return;
      const failed = [...this.links.values()].find((l) => !l.ready);
      if (failed) {
        failed.dead = true;
        this.refused(failed);
      } else this.schedule();
    });
  }

  // A connected socket for each destination the targets have, its counts
  // from zero. Any left from an older setup are closed, and so are any that
  // could not connect or went dead: those are opened again.
  private connectAll(): Promise<unknown> {
    const want = new Map<string, Destination>();
    for (const t of this.targets) {
      const d = destinationFor(t, this.override);
      want.set(destinationKey(d), d);
    }
    for (const [key, link] of this.links) {
      this.fold(link);
      if (!want.has(key) || link.dead || !link.ready) {
        link.socket.close();
        this.links.delete(key);
      } else resetCounts(link);
    }
    const waits: Promise<void>[] = [];
    for (const [key, dest] of want) {
      if (this.links.has(key)) continue;
      const { link, connected } = openLink(dest);
      link.onDead = (l): void => this.refused(l);
      this.links.set(key, link);
      waits.push(connected);
    }
    return Promise.all(waits);
  }

  // A link's packets go into the counts kept, before its own start again.
  private fold(link: Link): void {
    if (link.sent > 0) this.counted.set(link.key, (this.counted.get(link.key) ?? 0) + link.sent);
    link.sent = 0;
  }

  private counts(): Record<string, number> {
    const out = Object.fromEntries(this.counted);
    for (const l of this.links.values()) if (l.sent > 0) out[l.key] = (out[l.key] ?? 0) + l.sent;
    return out;
  }

  private controllersAt(key: string): string[] {
    return this.targets.filter((t) => destinationKey(destinationFor(t, this.override)) === key).map((t) => t.controller);
  }

  // How sending to each destination went since the start.
  private destinations(): DestinationReport[] {
    return [...this.links.values()].map((l) => {
      const f = !l.ready ? l.error : l.last;
      const r: DestinationReport = { destination: l.key, controllers: this.controllersAt(l.key), sent: l.sent, failed: l.failed };
      if (f) r.error = f.message;
      const hint = failureHint(f, l.host);
      if (hint) r.hint = hint;
      return r;
    });
  }

  // A destination refused a send for good, or could not be connected to:
  // nothing more goes there (its link is dead), and sending stops. What it
  // says is written once the blackout has gone, from what each link did.
  private refused(first: Link): void {
    if (!this.sending) return;
    void this.stop((blacked) => this.refusedText(first, blacked), true);
  }

  // first: the destination that stopped it; blacked: those that took the
  // blackout's packets. Every destination that refused is named, and the
  // blackout claimed only where it went.
  private refusedText(first: Link, blacked: ReadonlySet<string>): string {
    const name = (l: Link): string => `${l.key} (${this.controllersAt(l.key).join(', ')})`;
    const why = (l: Link): string => (l.last ?? l.error ?? { message: 'refused' }).message;
    const all = [...this.links.values()];
    const refused = [first, ...all.filter((l) => l !== first && (l.dead || !l.ready))];
    const parts = [first.ready ? `Sending to ${name(first)} failed: ${why(first)}, so sending stopped.` : `Could not connect to ${name(first)}: ${why(first)}, so sending stopped.`];
    if (first.ready && first.sent === 0) parts.push('Nothing was sent there.');
    for (const l of refused.slice(1)) parts.push(`${name(l)} failed too: ${why(l)}.`);
    const rest = all.filter((l) => !refused.includes(l));
    const dark = rest.filter((l) => blacked.has(l.key));
    const lit = rest.filter((l) => !blacked.has(l.key));
    if (dark.length > 0) parts.push(`${dark.map(name).join(', ')} ${dark.length === 1 ? 'was' : 'were'} blacked out.`);
    if (lit.length > 0) parts.push(`${lit.map(name).join(', ')} could not be blacked out.`);
    const hint = refused.map((l) => failureHint(l.last ?? l.error, l.host)).find(Boolean);
    if (hint) parts.push(hint);
    return parts.join(' ');
  }

  // Sending stops: all channels to zero, a few times over, then nothing.
  // reason: why, for 'stopped'; a function is asked once the blackout went,
  // with the destinations that took its packets.
  async stop(reason: string | ((blacked: ReadonlySet<string>) => string), byItself: boolean): Promise<void> {
    if (!this.sending) return;
    this.sending = false;
    this.cancel();
    this.stats.stop();
    // The next start reads the sequence afresh: the file may change while
    // nothing is sent, and the next page counts its loads from 1 again.
    this.wanted = { file: null, load: -1 };
    this.opening++;
    this.closeSeq();
    // The destinations that took a packet of the blackout itself; the last
    // frame's sends, still being answered, are not one.
    const blacked = new Set<string>();
    await this.blackout(blacked);
    // The blackout's last sends answered, so the counts hold them.
    await settled(this.links.values());
    this.post({ type: 'sent', counts: this.counts(), destinations: this.destinations() });
    if (!byItself) return;
    this.post({ type: 'stopped', reason: typeof reason === 'string' ? reason : reason(blacked) });
  }

  // taken: gets the key of each destination that took a blackout packet.
  private async blackout(taken?: Set<string>): Promise<void> {
    for (let i = 0; i < BLACKOUT_REPEATS; i++) {
      this.targets.forEach((t, k) => this.sendTarget(k, new Uint8Array(t.channels), -1, taken));
      await new Promise((r) => setTimeout(r, BLACKOUT_GAP_MS));
    }
  }

  private async setSequence(file: string | null, load: number): Promise<void> {
    if (file === this.wanted.file && load === this.wanted.load) return;
    const changed = file !== this.wanted.file;
    this.wanted = { file, load };
    if (changed) {
      // Nothing of the old sequence goes out after this: with no sequence
      // open, a slot only waits, until the new one is open.
      this.closeSeq();
      if (this.sending) await this.blackout();
    }
    if (file === null) {
      this.closeSeq();
      this.post({ type: 'sequence', file: null });
      return;
    }
    await this.open(file, load, !changed);
  }

  private closeSeq(): void {
    const s = this.seq;
    this.seq = null;
    this.lastSent = null;
    if (s) void s.access.close();
  }

  // Opens the file, unless it is the one open and unchanged on disk (a reload
  // of the page with nothing new to read).
  private async open(file: string, load: number, same: boolean): Promise<void> {
    const token = ++this.opening;
    let stamp = '';
    try {
      const st = await fs.promises.stat(file);
      stamp = `${st.size}:${st.mtimeMs}`;
    } catch {
      // reported by the open below
    }
    if (same && this.seq && this.seq.file === file && this.seq.stamp === stamp && !this.seq.cache.error) {
      this.seq.load = load;
      this.held = false;
      return;
    }
    let access: FileAccess | null = null;
    try {
      access = await openFileAccess(file);
      const fseq = await openFseq(access, asyncDecoder);
      if (token !== this.opening) {
        await access.close();
        return;
      }
      // 400 ms of frames read ahead, at most AHEAD_BYTES of them: the step
      // comes from the header, and a 1 ms one would hold 400 frames.
      const ahead = Math.max(8, Math.min(Math.ceil(400 / fseq.info.stepMs), Math.floor(AHEAD_BYTES / Math.max(1, fseq.info.channelCount))));
      const cache = new FrameCache(fseq, ahead, 6);
      cache.onArrive = (n): void => {
        if (n === this.waitingFor) {
          this.waitingFor = -1;
          this.schedule(true);
        }
      };
      cache.onError = (err): void => {
        if (this.seq?.cache !== cache) return;
        // A file half written: hold what was sent until it is read again (the
        // watcher's settle, or the page's reload).
        this.held = true;
        this.post({ type: 'sequence', file, problem: `Reading the sequence failed: ${err.message}` });
        if (this.waitingFor >= 0) {
          this.waitingFor = -1;
          this.schedule(true);
        }
      };
      const runs = this.targets.map((t) => copyRuns(t, (abs) => fseq.storedOffset(abs)));
      this.closeSeq();
      this.seq = { file, load, stamp, access, fseq, cache, runs };
      this.held = false;
      this.slots.forget();
      this.post({ type: 'sequence', file, stepMs: fseq.info.stepMs, frameCount: fseq.info.frameCount });
      if (this.sending) {
        this.slots.restart(nowMs());
        this.schedule();
      }
    } catch (err) {
      if (access) await access.close().catch(() => undefined);
      if (token !== this.opening) return;
      // The sequence before stays (held) while the file is being written.
      this.held = this.seq !== null;
      this.post({ type: 'sequence', file, problem: err instanceof Error ? err.message : String(err) });
    }
  }

  private sample(m: Extract<EngineIn, { type: 'sample' }>): void {
    this.watchdog.feed(m.recvAt);
    this.offset.add(m.at, m.recvAt);
    const at = this.offset.toServer(m.at);
    const offsetChanged = m.offsetMs !== this.offsetMs;
    this.offsetMs = m.offsetMs;
    const r = this.line.sample({ epoch: m.epoch, playing: m.playing, rate: m.rate, at, t: m.t, moving: m.moving, stillMs: m.stillMs });
    if (r === 'stale') return;
    // How far the song's clock was from the lights', once settled: the second
    // after a jump (a play, seek or speed change, when the song element can
    // hold still or run on at 1x a moment) is left out.
    if (r === 'slew' && m.playing && m.recvAt - this.lastSnapAt > SYNC_SETTLE_MS) {
      this.syncErrors.push(this.line.lastError * 1000);
      if (this.syncErrors.length > 2000) this.syncErrors.shift();
    }
    if (r === 'snap') this.lastSnapAt = m.recvAt;
    if (r === 'snap' || offsetChanged) {
      // The new frame goes out at once, and the frame-rate window starts again.
      const now = nowMs();
      if (m.playing) this.stats.reset(now);
      else this.stats.stop();
      this.slots.restart(now);
      if (this.sending) this.schedule();
    }
  }

  private cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.immediate) clearImmediate(this.immediate);
    this.timer = null;
    this.immediate = null;
  }

  // Sleeps until just before the next slot, then waits it out a turn at a time.
  private schedule(now = false): void {
    this.cancel();
    if (!this.sending) return;
    const wait = this.slots.deadline - nowMs();
    if (now || wait <= WAKE_EARLY_MS) this.immediate = setImmediate(this.tick);
    else this.timer = setTimeout(this.tick, wait - WAKE_EARLY_MS);
  }

  private readonly tick = (): void => {
    this.timer = null;
    this.immediate = null;
    if (!this.sending) return;
    const now = nowMs();
    if (now < this.slots.deadline) {
      this.schedule();
      return;
    }
    const seq = this.seq;
    const playing = this.line.playing;
    const stepMs = seq?.fseq.info.stepMs ?? 50;
    const period = playing ? stepMs : KEEPALIVE_MS;
    const slot = this.slots.serve(now, period);
    if (!seq || this.line.epoch < 0) {
      // Nothing to send yet: wait for the sequence and the first sample.
      this.slots.deadline = now + KEEPALIVE_MS;
      this.schedule();
      return;
    }
    if (this.held || seq.cache.error) {
      // The file is being written, or could not be read: what was sent last
      // goes out again (controllers keep it), until the file is opened again.
      const last = this.lastSent;
      const all = last ? last.map((d, k) => this.sendTarget(k, d, this.lastFrame)).every(Boolean) : false;
      if (all && playing) this.stats.record(now, slot.deadline, stepMs, slot.skipped);
      if (last && this.log) this.logSend(this.lastFrame, slot.deadline, now, ' held');
      this.slots.deadline = slot.deadline + period;
      this.schedule();
      return;
    }
    const info = seq.fseq.info;
    const frame = this.slots.pick(this.line, slot.deadline, this.offsetMs, stepMs, info.frameCount);
    const data = seq.cache.get(frame);
    if (!data) {
      // Not read yet: this slot waits for it (and counts as late), looking
      // again after a step in case the read never comes back.
      if (this.log && this.waitingFor !== frame) this.log.write(`wait ${frame} ${now.toFixed(3)} ${slot.deadline.toFixed(3)}\n`);
      this.waitingFor = frame;
      this.timer = setTimeout(this.tick, stepMs);
      return;
    }
    const sentAt = nowMs();
    const sent: Uint8Array[] = [];
    let all = true;
    this.targets.forEach((t, k) => {
      const out = this.buffers[k];
      fillTarget(data, seq.runs[k], out);
      if (!this.sendTarget(k, out, frame)) all = false;
      sent.push(out.slice());
    });
    this.lastSent = sent;
    this.lastFrame = frame;
    // A slot whose packets could not all go out is not counted as sent. Its
    // time is when the last packet was handed over (a big frame takes a while).
    if (playing && all) this.stats.record(nowMs(), slot.deadline, stepMs, slot.skipped);
    if (this.log) this.logSend(frame, slot.deadline, sentAt, '');
    this.slots.advance(this.line, slot.deadline, frame, this.offsetMs, stepMs, period);
    this.schedule();
  };

  // XLWV_LIVE_LOG, one line a send: frame, slot time, send time, play or
  // pause, epoch, the song's time then (ms, as the page reported it, before the
  // offset), the speed, and how long the frame's sends took to hand over (ms).
  private logSend(frame: number, deadline: number, at: number, note: string): void {
    const l = this.line;
    this.log?.write(`${frame} ${deadline.toFixed(3)} ${at.toFixed(3)} ${l.playing ? 'play' : 'pause'} ${l.epoch} ${(l.timeAt(at) * 1000).toFixed(3)} ${l.rate} ${(nowMs() - at).toFixed(3)}${note}\n`);
  }

  // frame -1: a blackout.
  // false: no connected socket for it, or its sends are refused for good:
  // nothing went out. The packets count once the system took them; taken
  // gets the key when one of these did.
  private sendTarget(k: number, data: Uint8Array, frame: number, taken?: Set<string>): boolean {
    const t = this.targets[k];
    if (!t) return false;
    const key = destinationKey(destinationFor(t, this.override));
    const link = this.links.get(key);
    if (!link || !link.ready || link.dead) return false;
    const { packets, nextSeq } = ddpPackets(data, t.offset, t.channelsPerPacket, this.seqNum[k]);
    this.seqNum[k] = nextSeq;
    sendOn(link, packets, taken && ((): void => void taken.add(key)));
    if (frame < 0 && this.log) this.log.write(`blackout ${nowMs().toFixed(3)} ${key}\n`);
    return true;
  }

  private postStats(): void {
    if (!this.sending) return;
    const now = nowMs();
    const stepMs = this.seq?.fseq.info.stepMs ?? 50;
    const errs = [...this.syncErrors].map(Math.abs).sort((a, b) => a - b);
    const stats: LiveStats = {
      window: this.line.playing ? this.stats.window(now, stepMs) : undefined,
      totals: { ...this.stats.totals },
      paused: !this.line.playing,
      frame: this.lastFrame,
    };
    if (errs.length > 0) {
      stats.syncErrorMs = {
        p50: errs[Math.floor(errs.length * 0.5)],
        p95: errs[Math.min(errs.length - 1, Math.floor(errs.length * 0.95))],
        mean: this.syncErrors.reduce((a, b) => a + b, 0) / this.syncErrors.length,
        count: errs.length,
      };
    }
    this.post({ type: 'stats', stats, counts: this.counts(), destinations: this.destinations() });
  }
}

if (parentPort) {
  const port = parentPort;
  const engine = new Engine((m) => port.postMessage(m));
  port.on('message', (m: EngineIn) => engine.handle(m));
}
