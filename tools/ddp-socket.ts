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
// Runs under Node's type stripping, like tools/show-route.ts.

import dgram from 'node:dgram';
import { ddpPackets, destinationFor, isLoopback } from '../src/core/ddp.ts';
import type { DdpTarget, Destination } from '../src/core/ddp.ts';

// A blackout is all channels zero, this many times, this far apart.
export const BLACKOUT_REPEATS = 3;
export const BLACKOUT_GAP_MS = 30;

// A socket connected to one destination; ready once the connect has finished.
export interface Link {
  socket: dgram.Socket;
  ready: boolean;
  error?: string; // why the connect failed
}

export function destinationKey(d: Destination): string {
  return `${d.host}:${d.port}`;
}

// A socket for dest; connected resolves when the connect has finished, well
// or not (link.error says why not). A send error (nothing listening, say) is
// dropped: unheard, it would end the thread.
export function openLink(dest: Destination): { link: Link; connected: Promise<void> } {
  const socket = dgram.createSocket('udp4');
  const link: Link = { socket, ready: false };
  socket.on('error', () => undefined);
  const connected = new Promise<void>((resolve) => {
    const connect = (): void =>
      socket.connect(dest.port, dest.host, (err?: Error) => {
        link.ready = !err;
        if (err) link.error = err.message;
        resolve();
      });
    if (isLoopback(dest.host)) socket.bind({ address: '127.0.0.1', port: 0 }, connect);
    else connect();
  });
  return { link, connected };
}

// The lights blacked out from sockets of its own: every target's channels to
// zero, BLACKOUT_REPEATS times. counts: packets per destination; failed: the
// destinations that could not be connected to, and why (nothing went there).
export async function sendBlackout(targets: readonly DdpTarget[], override: Destination | undefined): Promise<{ counts: Record<string, number>; failed: string[] }> {
  const links = new Map<string, Link>();
  const waits: Promise<void>[] = [];
  for (const t of targets) {
    const dest = destinationFor(t, override);
    const key = destinationKey(dest);
    if (links.has(key)) continue;
    const { link, connected } = openLink(dest);
    links.set(key, link);
    waits.push(connected);
  }
  await Promise.all(waits);
  const seq = targets.map(() => 1);
  const counts: Record<string, number> = {};
  for (let i = 0; i < BLACKOUT_REPEATS; i++) {
    targets.forEach((t, k) => {
      const key = destinationKey(destinationFor(t, override));
      const link = links.get(key);
      if (!link?.ready) return;
      const { packets, nextSeq } = ddpPackets(new Uint8Array(t.channels), t.offset, t.channelsPerPacket, seq[k]);
      seq[k] = nextSeq;
      for (const p of packets) link.socket.send(p);
      counts[key] = (counts[key] ?? 0) + packets.length;
    });
    await new Promise((r) => setTimeout(r, BLACKOUT_GAP_MS));
  }
  for (const link of links.values()) link.socket.close();
  return { counts, failed: [...links].filter(([, l]) => !l.ready).map(([key, l]) => `${key}: ${l.error ?? 'not connected'}`) };
}
