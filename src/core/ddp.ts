// Sending a sequence's channels to DDP controllers, as xLights does when it
// outputs to the lights (src-core/outputs/DDPOutput.cpp). Pure: the packets
// are built here and sent elsewhere (tools/live-engine.ts).
//
// A DDP packet is a 10-byte header and up to ChannelsPerPacket channel bytes
// (DDPOutput.cpp:446 EndFrame):
//   byte 0     flags: version 1 (0x40), with PUSH (0x01) on a frame's last packet
//   byte 1     sequence number, 1 to 15 in the low nibble; it moves on with
//              every packet, not every frame, and goes from 15 back to 1
//   byte 2     data type, 0 (DDPOutput.cpp:402 Open)
//   byte 3     destination id, 1 (DDP_ID_DISPLAY)
//   bytes 4-7  offset of the first channel in the packet, big-endian
//   bytes 8-9  how many channel bytes follow, big-endian
// The offset of a controller's first channel is its absolute channel less one
// when its output keeps channel numbers (KeepChannelNumbers="1"), else 0.
// xLights' sync packet (one broadcast PUSH after all controllers) is not used:
// it goes to 255.255.255.255, so every packet here is addressed to its
// controller and each frame's last packet carries the PUSH.

import type { ControllerInfo } from './layout.ts';

export const DDP_PORT = 4048;
export const DDP_HEADER_LEN = 10;
export const DDP_MAX_CHANNELS_PER_PACKET = 1440;
export const DDP_FLAGS_VER1 = 0x40;
export const DDP_FLAGS_PUSH = 0x01;
export const DDP_ID_DISPLAY = 1;

// One DDP output the sequence goes to.
export interface DdpTarget {
  controller: string; // the controller's name in xLights
  ip: string;
  start1: number; // its first absolute channel, 1-based
  channels: number;
  offset: number; // the DDP offset of its first channel
  channelsPerPacket: number;
}

// A controller with channels that is not sent to, and why.
export interface NotSent {
  controller: string;
  ip: string;
  protocol: string;
  reason: string;
}

// An FPP that can play the show itself: a controller that runs FPP
// (ControllerInfo.runsFpp), or one with Protocol "Player Only".
export interface ShowPlayer {
  controller: string;
  ip: string;
}

export interface OutputPlan {
  targets: DdpTarget[];
  notSent: NotSent[];
  players: ShowPlayer[];
}

// Where each controller's channels go: every output of an active DDP
// controller with an IP and channels. Other controllers with channels are
// listed as not sent.
export function planOutputs(controllers: readonly ControllerInfo[]): OutputPlan {
  const targets: DdpTarget[] = [];
  const notSent: NotSent[] = [];
  const players: ShowPlayer[] = [];
  for (const c of controllers) {
    if ((c.runsFpp || c.protocol === 'Player Only') && c.ip !== '') players.push({ controller: c.name, ip: c.ip });
    const channels = c.outputs.reduce((n, o) => n + o.channels, 0);
    if (channels === 0) continue;
    const ddp = c.outputs.filter((o) => o.type === 'DDP');
    const ip = ddp[0]?.ip ?? c.outputs[0]?.ip ?? c.ip;
    if (ddp.length === 0) {
      const protocol = c.protocol !== '' ? c.protocol : c.outputs[0].type;
      notSent.push({ controller: c.name, ip, protocol, reason: `${protocol} is not supported here, only DDP` });
      continue;
    }
    if (!c.active) {
      notSent.push({ controller: c.name, ip, protocol: 'DDP', reason: 'inactive in xLights' });
      continue;
    }
    for (const o of c.outputs) {
      if (o.type !== 'DDP' || o.channels === 0) continue;
      if (o.ip === '') {
        notSent.push({ controller: c.name, ip: '', protocol: 'DDP', reason: 'no IP address' });
        continue;
      }
      targets.push({
        controller: c.name,
        ip: o.ip,
        start1: o.start1,
        channels: o.channels,
        offset: o.keepChannelNumbers ? o.start1 - 1 : 0,
        channelsPerPacket: o.channelsPerPacket > 0 ? o.channelsPerPacket : DDP_MAX_CHANNELS_PER_PACKET,
      });
    }
  }
  return { targets, notSent, players };
}

// A stretch of a target's channels that a stored frame holds: `len` bytes
// from stored frame index `src` go to target byte `dst`.
export interface CopyRun {
  dst: number;
  src: number;
  len: number;
}

// The runs that fill a target from a stored frame. storedOffset is the fseq
// reader's (src/core/fseq.ts FseqFile.storedOffset): -1 for a channel the
// sequence does not store, which is sent as 0, as FPP sends it.
export function copyRuns(target: Pick<DdpTarget, 'start1' | 'channels'>, storedOffset: (absChannel: number) => number): CopyRun[] {
  const runs: CopyRun[] = [];
  let cur: CopyRun | null = null;
  for (let i = 0; i < target.channels; i++) {
    const src = storedOffset(target.start1 - 1 + i);
    if (src < 0) {
      cur = null;
      continue;
    }
    if (cur && cur.src + cur.len === src && cur.dst + cur.len === i) {
      cur.len++;
    } else {
      cur = { dst: i, src, len: 1 };
      runs.push(cur);
    }
  }
  return runs;
}

// The target's channel bytes from one stored frame, into out (target.channels
// long): stored channels copied, the rest 0.
export function fillTarget(stored: Uint8Array, runs: readonly CopyRun[], out: Uint8Array): void {
  out.fill(0);
  for (const r of runs) out.set(stored.subarray(r.src, r.src + r.len), r.dst);
}

// The packets of one frame for one target, as views into one new buffer, and
// the sequence number the next packet takes. seq is the number this frame's
// first packet carries (1..15).
export function ddpPackets(data: Uint8Array, offset: number, perPacket: number, seq: number): { packets: Uint8Array[]; nextSeq: number } {
  const per = Math.min(DDP_MAX_CHANNELS_PER_PACKET, Math.max(1, Math.floor(perPacket)));
  const count = Math.max(1, Math.ceil(data.length / per));
  const buf = new Uint8Array(data.length + count * DDP_HEADER_LEN);
  const packets: Uint8Array[] = [];
  let s = seq >= 1 && seq <= 15 ? seq : 1;
  let pos = 0;
  let chan = offset;
  for (let i = 0; i < count; i++) {
    const n = Math.min(per, data.length - i * per);
    const p = buf.subarray(pos, pos + DDP_HEADER_LEN + n);
    p[0] = i === count - 1 ? DDP_FLAGS_VER1 | DDP_FLAGS_PUSH : DDP_FLAGS_VER1;
    p[1] = s;
    p[2] = 0;
    p[3] = DDP_ID_DISPLAY;
    p[4] = (chan >>> 24) & 0xff;
    p[5] = (chan >>> 16) & 0xff;
    p[6] = (chan >>> 8) & 0xff;
    p[7] = chan & 0xff;
    p[8] = (n >>> 8) & 0xff;
    p[9] = n & 0xff;
    p.set(data.subarray(i * per, i * per + n), DDP_HEADER_LEN);
    packets.push(p);
    pos += p.length;
    chan += n;
    s = s === 15 ? 1 : s + 1;
  }
  return { packets, nextSeq: s };
}

export interface Destination {
  host: string;
  port: number;
}

// "host:port" (an IPv4 address or localhost, and a port), or undefined when
// the text is not one.
export function parseDestination(text: string | undefined): Destination | undefined {
  if (text === undefined) return undefined;
  const m = /^\s*(\d{1,3}(?:\.\d{1,3}){3}|localhost):(\d{1,5})\s*$/.exec(text);
  if (!m) return undefined;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return undefined;
  const host = m[1] === 'localhost' ? '127.0.0.1' : m[1];
  if (host.split('.').some((p) => Number(p) > 255)) return undefined;
  return { host, port };
}

export function isLoopback(host: string): boolean {
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

// Where a target's packets go. With an override (XLWV_DDP_TARGET) every
// packet goes there and nowhere else, whatever the networks file says.
export function destinationFor(target: Pick<DdpTarget, 'ip'>, override: Destination | undefined): Destination {
  if (override) return { host: override.host, port: override.port };
  return { host: target.ip, port: DDP_PORT };
}

// One of this computer's IPv4 addresses, with its netmask (as
// os.networkInterfaces gives them).
export interface LocalAddress {
  address: string;
  netmask: string;
}

function ipv4(text: string): number | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return undefined;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return undefined;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function ipText(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

// The networks the addresses are on, as "198.51.100.0/24".
export function networksOf(addresses: readonly LocalAddress[]): string[] {
  const out: string[] = [];
  for (const a of addresses) {
    const ip = ipv4(a.address);
    const mask = ipv4(a.netmask);
    if (ip === undefined || mask === undefined || isLoopback(a.address)) continue;
    const bits = mask.toString(2).replace(/0+$/, '').length;
    const net = `${ipText((ip & mask) >>> 0)}/${bits}`;
    if (!out.includes(net)) out.push(net);
  }
  return out;
}

// Whether a packet to host goes through a router: an IPv4 address that is
// not loopback and on none of the networks this computer is on. Such a
// packet leaves the computer whatever the router does with it, so a send that
// goes says nothing about the lights getting it. false when it cannot tell
// (host not an IPv4 address).
export function throughRouter(host: string, addresses: readonly LocalAddress[]): boolean {
  const h = ipv4(host);
  if (h === undefined || isLoopback(host)) return false;
  return !addresses.some((a) => {
    const ip = ipv4(a.address);
    const mask = ipv4(a.netmask);
    return ip !== undefined && mask !== undefined && ((ip & mask) >>> 0) === ((h & mask) >>> 0);
  });
}
