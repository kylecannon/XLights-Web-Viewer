// Sockets to DDP destinations, and the blackout, for the live output's two
// threads: the sender (tools/live-engine.ts) and the dev server's own thread
// (tools/live-output.ts), which blacks the lights out itself when the sender
// dies or will not answer.
//
// Every packet goes to destinationFor's answer: with XLWV_DDP_TARGET set that
// is the one address it names, for every controller. Each destination has its
// own socket, connected to it, so a packet cannot go anywhere else; when the
// address is a loopback one the socket is also bound to 127.0.0.1, so nothing
// could leave the machine.
//
// Every send says how it went. A packet counts as sent only when the system
// took it; a refused one counts as failed, with its error kept. A refusal
// that will not pass (no route, not permitted: macOS Local Network privacy
// refuses every packet with EHOSTUNREACH) ends the destination at once: the
// link goes dead and nothing more is sent there. Out of buffer space (ENOBUFS,
// EAGAIN) passes, unless nothing has gone for FAILING_LIMIT_MS. ECONNREFUSED,
// which comes after a send that went (nothing listened there), only counts:
// a controller restarting answers it for a moment.
//
// Runs under Node's type stripping, like tools/show-route.ts.

import dgram from 'node:dgram';
import { ddpPackets, destinationFor, isLoopback } from '../src/core/ddp.ts';
import type { DdpTarget, Destination } from '../src/core/ddp.ts';

// A blackout is all channels zero, this many times, this far apart.
export const BLACKOUT_REPEATS = 3;
export const BLACKOUT_GAP_MS = 30;
// Sends refused for want of buffer space this long, with none taken between,
// end the destination too.
export const FAILING_LIMIT_MS = 1000;

const PASSING = new Set(['ENOBUFS', 'EAGAIN', 'EWOULDBLOCK', 'EINTR']);
const COUNTED_ONLY = new Set(['ECONNREFUSED']);
// What macOS answers when Local Network privacy refuses the process.
const LOCAL_NETWORK_CODES = new Set(['EHOSTUNREACH', 'ENETUNREACH', 'EPERM', 'EACCES']);

export const MACOS_LOCAL_NETWORK_HINT =
  'macOS is blocking this app from your local network. In System Settings > Privacy & Security > Local Network, turn on the app that started the dev server (your terminal, your editor, or Claude Code), then restart the dev server.';

export interface SendFailure {
  code: string;
  message: string;
}

// A socket connected to one destination; ready once the connect has finished.
export interface Link {
  key: string; // host:port
  host: string;
  socket: dgram.Socket;
  ready: boolean;
  error?: SendFailure; // why the connect failed
  sent: number; // packets the system took
  failed: number; // sends refused, a failed connect, and ECONNREFUSED as it comes
  last?: SendFailure; // the last refusal
  dead: boolean; // a refusal that will not pass: nothing more goes here
  failingSince: number; // when refusals began with none taken since; -1 none
  pending: number; // sends not answered yet
  // Every send's callback: one per link, not one per packet.
  done(err: Error | null): void;
  // Called once, when the link goes dead.
  onDead?(link: Link): void;
}

export type SocketFactory = () => dgram.Socket;
const udp4: SocketFactory = () => dgram.createSocket('udp4');

export function destinationKey(d: Destination): string {
  return `${d.host}:${d.port}`;
}

function failureOf(err: unknown): SendFailure {
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === 'string' ? e.code : 'ERROR';
  const message = typeof e?.message === 'string' && e.message !== '' ? e.message : String(err);
  return { code, message };
}

// The fix, in plain words, when the refusal looks like macOS Local Network
// privacy: one of its codes, to an address off this machine, on macOS.
export function localNetworkHint(code: string, host: string, platform: string = process.platform): string | undefined {
  if (platform !== 'darwin' || !LOCAL_NETWORK_CODES.has(code) || isLoopback(host)) return undefined;
  return MACOS_LOCAL_NETWORK_HINT;
}

// A send refused, or an error the socket raised: counted, kept, and the link
// ended when it will not pass.
export function noteFailure(link: Link, err: unknown, now: number = Date.now()): void {
  const f = failureOf(err);
  link.failed++;
  link.last = f;
  if (link.dead || COUNTED_ONLY.has(f.code)) return;
  if (PASSING.has(f.code)) {
    if (link.failingSince < 0) link.failingSince = now;
    if (now - link.failingSince < FAILING_LIMIT_MS) return;
  }
  link.dead = true;
  link.onDead?.(link);
}

// The counts start again (a new start on a link kept from before).
export function resetCounts(link: Link): void {
  link.sent = 0;
  link.failed = 0;
  link.last = undefined;
  link.failingSince = -1;
}

// A socket for dest; connected resolves when the connect has finished, well
// or not (link.error says why not). An error the socket raises is noted
// against the link: unheard, it would end the thread.
export function openLink(dest: Destination, create: SocketFactory = udp4): { link: Link; connected: Promise<void> } {
  const socket = create();
  const link: Link = {
    key: destinationKey(dest),
    host: dest.host,
    socket,
    ready: false,
    sent: 0,
    failed: 0,
    dead: false,
    failingSince: -1,
    pending: 0,
    done: (err) => {
      link.pending = Math.max(0, link.pending - 1);
      if (err) noteFailure(link, err);
      else {
        link.sent++;
        link.failingSince = -1;
      }
    },
  };
  socket.on('error', (err) => noteFailure(link, err));
  const connected = new Promise<void>((resolve) => {
    const connect = (): void =>
      socket.connect(dest.port, dest.host, (err?: Error) => {
        link.ready = !err;
        if (err) {
          // Counted as a refusal too: nothing can be sent there.
          link.error = failureOf(err);
          link.last = link.error;
          link.failed++;
        }
        resolve();
      });
    if (isLoopback(dest.host)) socket.bind({ address: '127.0.0.1', port: 0 }, connect);
    else connect();
  });
  return { link, connected };
}

// Hands packets to the link's socket; false when the link cannot take them
// (not connected, or dead), and nothing went.
export function sendOn(link: Link, packets: readonly Uint8Array[]): boolean {
  if (!link.ready || link.dead) return false;
  for (const p of packets) {
    link.pending++;
    link.socket.send(p, link.done);
  }
  return true;
}

// Waits until every send handed to the links has been answered, at most
// limitMs.
export async function settled(links: Iterable<Link>, limitMs = 200): Promise<void> {
  const all = [...links];
  const until = Date.now() + limitMs;
  while (all.some((l) => l.pending > 0) && Date.now() < until) await new Promise((r) => setTimeout(r, 5));
}

// The lights blacked out from sockets of its own: every target's channels to
// zero, BLACKOUT_REPEATS times. counts: packets the system took, per
// destination; failed: the destinations that could not be connected to or
// whose sends were refused, and why; hint: the fix, when macOS refused them.
// A destination whose refusal will not pass gets nothing more after it.
export async function sendBlackout(
  targets: readonly DdpTarget[],
  override: Destination | undefined,
  create: SocketFactory = udp4,
): Promise<{ counts: Record<string, number>; failed: string[]; hint?: string }> {
  const links = new Map<string, Link>();
  const waits: Promise<void>[] = [];
  for (const t of targets) {
    const dest = destinationFor(t, override);
    const key = destinationKey(dest);
    if (links.has(key)) continue;
    const { link, connected } = openLink(dest, create);
    links.set(key, link);
    waits.push(connected);
  }
  await Promise.all(waits);
  const seq = targets.map(() => 1);
  for (let i = 0; i < BLACKOUT_REPEATS; i++) {
    targets.forEach((t, k) => {
      const link = links.get(destinationKey(destinationFor(t, override)));
      if (!link?.ready || link.dead) return;
      const { packets, nextSeq } = ddpPackets(new Uint8Array(t.channels), t.offset, t.channelsPerPacket, seq[k]);
      seq[k] = nextSeq;
      sendOn(link, packets);
    });
    await new Promise((r) => setTimeout(r, BLACKOUT_GAP_MS));
  }
  await settled(links.values());
  for (const link of links.values()) link.socket.close();
  const counts: Record<string, number> = {};
  const failed: string[] = [];
  let hint: string | undefined;
  for (const [key, l] of links) {
    if (l.sent > 0) counts[key] = l.sent;
    const f = !l.ready ? l.error : l.failed > 0 ? l.last : undefined;
    if (!l.ready && !f) failed.push(`${key}: not connected`);
    if (!f) continue;
    failed.push(`${key}: ${f.message}`);
    hint ??= localNetworkHint(f.code, l.host);
  }
  return { counts, failed, hint };
}
