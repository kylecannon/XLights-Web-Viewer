// Live output on the dev server (tools/live-output.ts, tools/live-engine.ts):
// the FPP check against a local stand-in, the start and stop flow with a
// stand-in engine, and the real engine in its worker sending to a receiver on
// 127.0.0.1. Every address in the networks files here is a documentation
// address (192.0.2.x) and every send goes to the loopback override.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Worker } from 'node:worker_threads';
import type { AddressInfo } from 'node:net';
import { checkPlayers, LiveOutput, readFppStatus, resolveSequence, workerEngine } from '../tools/live-output.ts';
import type { EngineHandle, PageClient } from '../tools/live-output.ts';
import type { EngineIn, EngineOut } from '../tools/live-engine.ts';
import { LIVE_STATUS_EVENT } from '../src/web/live-protocol.ts';
import type { LiveStatus } from '../src/web/live-protocol.ts';

// ------------------------------------------------------------------ a stand-in FPP

let fpp: http.Server;
let fppUrl = '';
let fppMode = 'idle';

before(async () => {
  fpp = http.createServer((req, res) => {
    if (req.url !== '/api/fppd/status') {
      res.writeHead(404);
      res.end();
      return;
    }
    if (fppMode === 'slow') return;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(fppMode === 'idle' ? { status: 0, status_name: 'idle' } : { status: 1, status_name: fppMode, current_sequence: 'Song.fseq' }));
  });
  await new Promise<void>((r) => fpp.listen(0, '127.0.0.1', () => r()));
  fppUrl = `http://127.0.0.1:${(fpp.address() as AddressInfo).port}`;
});

after(async () => {
  fpp.closeAllConnections();
  await new Promise<void>((r) => fpp.close(() => r()));
});

const PLAYER = [{ controller: 'Show Player', ip: '192.0.2.20' }];

test('what an FPP status says', () => {
  assert.deepEqual(readFppStatus({ status_name: 'idle' }), { state: 'idle', detail: 'idle' });
  assert.deepEqual(readFppStatus({ status: 0 }), { state: 'idle', detail: 'idle' });
  assert.deepEqual(readFppStatus({ status_name: 'playing', current_sequence: 'A.fseq' }), { state: 'playing', detail: 'playing A.fseq' });
  assert.deepEqual(readFppStatus({ status_name: 'paused', current_sequence: 'A.fseq' }), { state: 'playing', detail: 'paused on A.fseq' });
  assert.deepEqual(readFppStatus({ status_name: 'testing' }), { state: 'playing', detail: 'in test mode' });
});

test('the FPP check: playing, idle, no answer, and not asked under a test target', async () => {
  fppMode = 'playing';
  assert.deepEqual(await checkPlayers(PLAYER, fppUrl, true), [{ controller: 'Show Player', ip: '192.0.2.20', state: 'playing', detail: 'playing Song.fseq' }]);
  fppMode = 'idle';
  assert.equal((await checkPlayers(PLAYER, fppUrl, true))[0].state, 'idle');
  fppMode = 'slow';
  const slow = await checkPlayers(PLAYER, fppUrl, true, 200);
  assert.deepEqual(slow[0], { controller: 'Show Player', ip: '192.0.2.20', state: 'unreachable', detail: 'no answer in time' });
  // A closed port on this machine.
  const closed = await checkPlayers(PLAYER, 'http://127.0.0.1:9', true, 500);
  assert.equal(closed[0].state, 'unreachable');
  // XLWV_DDP_TARGET without XLWV_FPP_URL: the player's own address is never asked.
  const guarded = await checkPlayers(PLAYER, undefined, true);
  assert.equal(guarded[0].state, 'not checked');
  fppMode = 'idle';
});

// ------------------------------------------------------------------ a show folder

const NETWORKS = `<?xml version="1.0" encoding="UTF-8"?>
<Networks>
  <Controller Id="1" Name="Tree DDP" Type="Ethernet" ActiveState="Active" IP="192.0.2.10" Protocol="DDP">
    <network ChannelsPerPacket="1440" KeepChannelNumbers="1" ComPort="192.0.2.10" BaudRate="1" NetworkType="DDP" MaxChannels="3000"/>
  </Controller>
  <Controller Id="2" Name="Yard DDP" Type="Ethernet" ActiveState="Active" IP="192.0.2.11" Protocol="DDP">
    <network ChannelsPerPacket="500" KeepChannelNumbers="0" ComPort="192.0.2.11" BaudRate="1" NetworkType="DDP" MaxChannels="1200"/>
  </Controller>
  <Controller Id="3" Name="Show Player" Type="Ethernet" Vendor="FPP" ActiveState="Active" IP="192.0.2.20" Protocol="Player Only"/>
</Networks>`;

// An fseq v2.2 of `frames` frames of `channels` bytes, zstd blocks of 4 frames:
// frame n's byte i is (i * 3 + n * 7 + salt) & 255.
function writeFseq(file: string, channels: number, frames: number, stepMs: number, salt = 0): void {
  const blocks: Buffer[] = [];
  for (let f = 0; f < frames; f += 4) {
    const n = Math.min(4, frames - f);
    const raw = Buffer.alloc(n * channels);
    for (let k = 0; k < n; k++) for (let i = 0; i < channels; i++) raw[k * channels + i] = (i * 3 + (f + k) * 7 + salt) & 255;
    blocks.push(zlib.zstdCompressSync(raw));
  }
  const headerLen = 32 + blocks.length * 8;
  const h = Buffer.alloc(headerLen);
  h.write('PSEQ', 0, 'latin1');
  h.writeUInt16LE(headerLen, 4);
  h[6] = 2;
  h[7] = 2;
  h.writeUInt16LE(headerLen, 8);
  h.writeUInt32LE(channels, 10);
  h.writeUInt32LE(frames, 14);
  h[18] = stepMs;
  h[20] = 1 | ((blocks.length >> 4) & 0xf0);
  h[21] = blocks.length & 0xff;
  blocks.forEach((b, i) => {
    h.writeUInt32LE(i * 4, 32 + i * 8);
    h.writeUInt32LE(b.length, 36 + i * 8);
  });
  fs.writeFileSync(file, Buffer.concat([h, ...blocks]));
}

function frameBytes(n: number, from: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => ((from + i) * 3 + n * 7) & 255);
}

function showFolder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-live-'));
  fs.writeFileSync(path.join(dir, 'xlights_networks.xml'), NETWORKS);
  fs.mkdirSync(path.join(dir, 'Seq'));
  writeFseq(path.join(dir, 'Seq', 'Test.fseq'), 4200, 200, 25);
  return dir;
}

test('the sequence a page names must be an .fseq inside the show folder', () => {
  const dir = showFolder();
  try {
    const root = fs.realpathSync(dir);
    assert.deepEqual(resolveSequence(root, 'Seq/Test.fseq'), { file: path.join(root, 'Seq', 'Test.fseq') });
    assert.ok('problem' in resolveSequence(root, '../x.fseq'));
    assert.ok('problem' in resolveSequence(root, 'xlights_networks.xml'));
    assert.ok('problem' in resolveSequence(root, 'Seq/Missing.fseq'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ the flow, with a stand-in engine

class FakeEngine implements EngineHandle {
  got: EngineIn[] = [];
  fn: ((m: EngineOut) => void) | null = null;
  post(m: EngineIn): void {
    this.got.push(m);
  }
  onMessage(fn: (m: EngineOut) => void): void {
    this.fn = fn;
  }
  async close(): Promise<void> {}
}

class FakeClient implements PageClient {
  statuses: LiveStatus[] = [];
  send(event: string, payload: unknown): void {
    if (event === LIVE_STATUS_EVENT) this.statuses.push(payload as LiveStatus);
  }
  get last(): LiveStatus {
    return this.statuses[this.statuses.length - 1];
  }
}

test('start: the FPP is asked first; playing holds the start until the page says go on', async () => {
  const dir = showFolder();
  const engine = new FakeEngine();
  const live = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999', fppUrl }, () => engine);
  const a = new FakeClient();
  try {
    await live.message({ kind: 'hello', page: 'a' }, a, 0);
    assert.equal(a.last.available, true);
    assert.deepEqual(
      a.last.targets.map((t) => [t.controller, t.ip]),
      [
        ['Tree DDP', '192.0.2.10'],
        ['Yard DDP', '192.0.2.11'],
      ],
    );
    assert.equal(a.last.override, '127.0.0.1:14999');
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, 0);
    fppMode = 'playing';
    await live.message({ kind: 'start', page: 'a', force: false }, a, 0);
    assert.equal(a.last.needsConfirm, true);
    assert.equal(a.last.sending, false);
    assert.equal(a.last.fpp?.[0].state, 'playing');
    assert.equal(engine.got.length, 0);
    await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
    assert.equal(a.last.sending, true);
    assert.equal(a.last.owner, 'a');
    assert.deepEqual(
      engine.got.map((m) => m.type),
      ['config', 'sequence', 'start'],
    );
    const seq = engine.got[1] as Extract<EngineIn, { type: 'sequence' }>;
    assert.equal(seq.file, path.join(fs.realpathSync(dir), 'Seq', 'Test.fseq'));

    // Another tab cannot take over, and its samples are not heard.
    const b = new FakeClient();
    await live.message({ kind: 'start', page: 'b', force: true }, b, 0);
    assert.equal(b.last.sending, true);
    assert.equal(b.last.owner, 'a');
    await live.message({ kind: 'sample', page: 'b', epoch: 1, playing: true, rate: 1, t: 1, at: 1, offsetMs: 0 }, b, 5);
    assert.equal(engine.got.filter((m) => m.type === 'sample').length, 0);
    await live.message({ kind: 'sample', page: 'a', epoch: 1, playing: true, rate: 1, t: 1, at: 1, offsetMs: 20, moving: 0, stillMs: 160 }, a, 5);
    assert.deepEqual(engine.got.at(-1), { type: 'sample', epoch: 1, playing: true, rate: 1, t: 1, at: 1, recvAt: 5, offsetMs: 20, moving: 0, stillMs: 160 });

    // The engine's watchdog stops it: the owner is told why, once; b hears the lights are free.
    const bHeard = b.statuses.length;
    engine.fn?.({ type: 'stopped', reason: 'The page stopped answering, so the lights were blacked out.' });
    assert.equal(b.statuses.length, bHeard + 1);
    assert.equal(b.last.owner, null);
    assert.equal(b.last.stopped, undefined);
    assert.equal(a.last.sending, false);
    assert.equal(a.last.stopped, 'The page stopped answering, so the lights were blacked out.');
    await live.message({ kind: 'hello', page: 'a' }, a, 0);
    assert.equal(a.last.stopped, undefined);

    // Idle FPP: starts straight away; the switch stops it; a goodbye stops it too.
    fppMode = 'idle';
    await live.message({ kind: 'start', page: 'a', force: false }, a, 0);
    assert.equal(a.last.sending, true);
    await live.message({ kind: 'stop', page: 'a', reason: 'switch' }, a, 0);
    assert.equal(a.last.sending, false);
    assert.deepEqual(engine.got.at(-1), { type: 'stop', reason: 'switch' });
    await live.message({ kind: 'start', page: 'a', force: false }, a, 0);
    await live.message({ kind: 'bye', page: 'a' }, a, 0);
    assert.deepEqual(engine.got.at(-1), { type: 'stop', reason: 'closed' });
  } finally {
    await live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('switched off or gone while the FPP is asked: nothing starts', async () => {
  const dir = showFolder();
  const engine = new FakeEngine();
  const live = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999', fppUrl }, () => engine);
  const a = new FakeClient();
  const other = new FakeClient();
  try {
    await live.message({ kind: 'hello', page: 'other' }, other, 0);
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, 0);
    fppMode = 'slow'; // no answer: the check waits its full time
    for (const off of ['stop', 'bye', 'beacon'] as const) {
      const started = live.message({ kind: 'start', page: 'a', force: false }, a, 0);
      await new Promise((r) => setTimeout(r, 100));
      if (off === 'stop') await live.message({ kind: 'stop', page: 'a', reason: 'switch' }, a, 0);
      else if (off === 'bye') await live.message({ kind: 'bye', page: 'a' }, a, 0);
      else live.bye('a'); // POST /__live/bye
      await started;
      assert.equal(engine.got.length, 0, off);
      assert.equal(a.last.owner, null, off);
      assert.equal(a.last.sending, false, off);
      assert.equal(other.last.owner, null, off);
    }
    // Not cancelled: it starts once the check gives up.
    await live.message({ kind: 'start', page: 'a', force: false }, a, 0);
    assert.equal(a.last.owner, 'a');
    assert.equal(other.last.owner, 'a', 'the other page heard the lights were taken');
  } finally {
    fppMode = 'idle';
    await live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('closing the server blacks the lights out first: it waits for the engine to say the blackout went', async () => {
  const dir = showFolder();
  const engine = new FakeEngine();
  let closedAt = -1;
  let sentAt = -1;
  engine.close = async (): Promise<void> => {
    closedAt = performance.now();
  };
  const post = engine.post.bind(engine);
  engine.post = (m: EngineIn): void => {
    post(m);
    if (m.type === 'stop') {
      setTimeout(() => {
        sentAt = performance.now();
        engine.fn?.({ type: 'sent', counts: {} });
      }, 90);
    }
  };
  const live = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999', fppUrl }, () => engine);
  const a = new FakeClient();
  try {
    await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
    assert.equal(a.last.owner, 'a');
    const closing = live.close();
    assert.equal(live.close(), closing, 'once');
    await closing;
    assert.deepEqual(engine.got.at(-1), { type: 'stop', reason: 'closed' });
    assert.ok(sentAt > 0 && closedAt >= sentAt, `blackout at ${sentAt}, engine ended at ${closedAt}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a test target that cannot be read sends nothing, rather than falling back to the controllers', async () => {
  const dir = showFolder();
  const engine = new FakeEngine();
  const live = new LiveOutput({ showDir: dir, ddpTarget: 'not an address', fppUrl }, () => engine);
  const a = new FakeClient();
  try {
    await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
    assert.equal(a.last.available, false);
    assert.match(a.last.reason ?? '', /XLWV_DDP_TARGET/);
    assert.equal(engine.got.length, 0);
  } finally {
    await live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ the real engine

interface Got {
  at: number;
  data: Buffer;
}

test('the engine in its worker: frames to the override only, header bytes, a blackout on stop, and the watchdog', async () => {
  const dir = showFolder();
  const file = path.join(fs.realpathSync(dir), 'Seq', 'Test.fseq');
  const sock = dgram.createSocket('udp4');
  const got: Got[] = [];
  sock.on('message', (m) => got.push({ at: Date.now(), data: m }));
  await new Promise<void>((r) => sock.bind({ address: '127.0.0.1', port: 0 }, () => r()));
  const port = sock.address().port;
  const worker = new Worker(new URL('../tools/live-engine.ts', import.meta.url));
  const out: EngineOut[] = [];
  worker.on('message', (m: EngineOut) => out.push(m));
  const post = (m: EngineIn): void => worker.postMessage(m);
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const now = (): number => Number(process.hrtime.bigint()) / 1e6;
  try {
    post({
      type: 'config',
      targets: [
        { controller: 'Tree DDP', ip: '192.0.2.10', start1: 1, channels: 3000, offset: 0, channelsPerPacket: 1440 },
        { controller: 'Yard DDP', ip: '192.0.2.11', start1: 3001, channels: 1200, offset: 0, channelsPerPacket: 500 },
      ],
      override: { host: '127.0.0.1', port },
      watchdogMs: 400,
    });
    post({ type: 'sequence', file, load: 1 });
    post({ type: 'start' });
    // Paused on frame 40 (1.0 s at 25 ms).
    post({ type: 'sample', epoch: 1, playing: false, rate: 1, t: 1.0, at: 0, recvAt: now(), offsetMs: 0 });
    await wait(250);
    post({ type: 'sample', epoch: 1, playing: false, rate: 1, t: 1.0, at: 250, recvAt: now(), offsetMs: 0 });
    await wait(100);
    assert.ok(got.length >= 6, `packets ${got.length}`);
    // One frame: 3 packets for the first target (1440, 1440, 120), then 3 of 500/500/200 for the second.
    const first = got.slice(0, 6).map((g) => g.data);
    assert.deepEqual(
      first.map((p) => p.length - 10),
      [1440, 1440, 120, 500, 500, 200],
    );
    assert.deepEqual([...first[0].subarray(0, 10)], [0x40, 1, 0, 1, 0, 0, 0, 0, 0x05, 0xa0]);
    assert.deepEqual([...first[2].subarray(0, 4)], [0x41, 3, 0, 1]);
    assert.deepEqual([...first[3].subarray(0, 10)], [0x40, 1, 0, 1, 0, 0, 0, 0, 0x01, 0xf4]);
    assert.deepEqual([...first[5].subarray(4, 10)], [0, 0, 0x03, 0xe8, 0, 200]);
    assert.deepEqual([...first[0].subarray(10, 20)], frameBytes(40, 0, 10));
    assert.deepEqual([...first[3].subarray(10, 20)], frameBytes(40, 3000, 10));

    // The switch goes off: all zeros, three times.
    const before = got.length;
    post({ type: 'stop', reason: 'switch' });
    await wait(200);
    const blackout = got.slice(before);
    assert.equal(blackout.length, 18);
    assert.ok(blackout.every((g) => g.data.subarray(10).every((b) => b === 0)));
    const sent = out.filter((m) => m.type === 'sent').at(-1);
    assert.ok(sent && sent.type === 'sent');
    assert.deepEqual(Object.keys(sent.counts), [`127.0.0.1:${port}`]);

    // Started again, then no samples: the watchdog blacks the lights out by itself.
    post({ type: 'start' });
    post({ type: 'sample', epoch: 1, playing: true, rate: 1, t: 2.0, at: 0, recvAt: now(), offsetMs: 0 });
    await wait(900);
    const stopped = out.find((m) => m.type === 'stopped');
    assert.ok(stopped, 'the watchdog stopped it');
    const tail = got.slice(-6);
    assert.ok(tail.every((g) => g.data.subarray(10).every((b) => b === 0)), 'it ended on a blackout');
  } finally {
    await worker.terminate();
    sock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the engine, switched on again by a new page whose load count starts over: the file is looked at again', async () => {
  const dir = showFolder();
  const file = path.join(fs.realpathSync(dir), 'Seq', 'Test.fseq');
  const sock = dgram.createSocket('udp4');
  const got: Got[] = [];
  sock.on('message', (m) => got.push({ at: Date.now(), data: m }));
  await new Promise<void>((r) => sock.bind({ address: '127.0.0.1', port: 0 }, () => r()));
  const port = sock.address().port;
  const worker = new Worker(new URL('../tools/live-engine.ts', import.meta.url));
  const post = (m: EngineIn): void => worker.postMessage(m);
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const now = (): number => Number(process.hrtime.bigint()) / 1e6;
  try {
    post({ type: 'config', targets: [{ controller: 'Tree DDP', ip: '192.0.2.10', start1: 1, channels: 100, offset: 0, channelsPerPacket: 1440 }], override: { host: '127.0.0.1', port }, watchdogMs: 2000 });
    post({ type: 'sequence', file, load: 1 });
    post({ type: 'start' });
    post({ type: 'sample', epoch: 1, playing: false, rate: 1, t: 0.25, at: 0, recvAt: now(), offsetMs: 0 });
    await wait(150);
    assert.deepEqual([...got[0].data.subarray(10, 14)], frameBytes(10, 0, 4));
    post({ type: 'stop', reason: 'switch' });
    await wait(200);
    // Saved again (a new file put in its place) while nothing was sent.
    const tmp = path.join(path.dirname(file), 'next.tmp');
    writeFseq(tmp, 4200, 200, 25, 50);
    fs.renameSync(tmp, file);
    const before = got.length;
    post({ type: 'config', targets: [{ controller: 'Tree DDP', ip: '192.0.2.10', start1: 1, channels: 100, offset: 0, channelsPerPacket: 1440 }], override: { host: '127.0.0.1', port }, watchdogMs: 2000 });
    post({ type: 'sequence', file, load: 1 });
    post({ type: 'start' });
    post({ type: 'sample', epoch: 1, playing: false, rate: 1, t: 0.25, at: 0, recvAt: now(), offsetMs: 0 });
    await wait(200);
    const first = got.slice(before).find((g) => !g.data.subarray(10).every((b) => b === 0));
    assert.ok(first, 'a frame went out');
    assert.deepEqual([...first.data.subarray(10, 14)], frameBytes(10, 0, 4).map((b) => (b + 50) & 255));
  } finally {
    await worker.terminate();
    sock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the engine, another sequence opened while playing: the old one stops at once, a clean blackout, then the new one', async () => {
  const dir = showFolder();
  const root = fs.realpathSync(dir);
  const fileA = path.join(root, 'Seq', 'Test.fseq');
  const fileB = path.join(root, 'Seq', 'Other.fseq');
  writeFseq(fileB, 4200, 200, 25, 100);
  const sock = dgram.createSocket('udp4');
  const got: Got[] = [];
  sock.on('message', (m) => got.push({ at: Date.now(), data: m }));
  await new Promise<void>((r) => sock.bind({ address: '127.0.0.1', port: 0 }, () => r()));
  const port = sock.address().port;
  const worker = new Worker(new URL('../tools/live-engine.ts', import.meta.url));
  const post = (m: EngineIn): void => worker.postMessage(m);
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const now = (): number => Number(process.hrtime.bigint()) / 1e6;
  try {
    // One target, one packet a frame.
    post({ type: 'config', targets: [{ controller: 'Tree DDP', ip: '192.0.2.10', start1: 1, channels: 1000, offset: 0, channelsPerPacket: 1440 }], override: { host: '127.0.0.1', port }, watchdogMs: 2000 });
    post({ type: 'sequence', file: fileA, load: 1 });
    post({ type: 'start' });
    post({ type: 'sample', epoch: 1, playing: true, rate: 1, t: 0.5, at: 0, recvAt: now(), offsetMs: 0 });
    await wait(300);
    // As the page does it: the sequence first, then its first sample (a new epoch, at 0).
    post({ type: 'sequence', file: fileB, load: 2 });
    post({ type: 'sample', epoch: 2, playing: true, rate: 1, t: 0, at: 300, recvAt: now(), offsetMs: 0 });
    await wait(300);
    const kind = (g: Got): 'A' | 'B' | 'zero' | '?' => {
      const d = g.data.subarray(10);
      if (d.every((b) => b === 0)) return 'zero';
      // Byte 0 of frame n: n * 7 (A) or n * 7 + 100 (B), mod 256; byte 1 is 3 more.
      if (((d[1] - d[0]) & 255) !== 3) return '?';
      for (let n = 0; n < 200; n++) {
        if (d[0] === ((n * 7) & 255) && [...d.subarray(0, 8)].join() === frameBytes(n, 0, 8).join()) return 'A';
        if (d[0] === ((n * 7 + 100) & 255) && [...d.subarray(0, 8)].join() === frameBytes(n, 0, 8).map((b) => (b + 100) & 255).join()) return 'B';
      }
      return '?';
    };
    const kinds = got.map(kind);
    const firstZero = kinds.indexOf('zero');
    assert.ok(firstZero > 0, `kinds ${kinds.join(' ')}`);
    assert.ok(kinds.slice(0, firstZero).every((k) => k === 'A'));
    const after = kinds.slice(firstZero);
    const firstB = after.indexOf('B');
    assert.ok(firstB > 0, `after ${after.join(' ')}`);
    assert.deepEqual(after.slice(0, firstB), ['zero', 'zero', 'zero'], 'three blackouts, nothing of A between or after');
    assert.ok(after.slice(firstB).every((k) => k === 'B'), `after ${after.join(' ')}`);
  } finally {
    await worker.terminate();
    sock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ the engine failing

async function until(ok: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`not so after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('an engine that throws ends sending, tells the page why, and leaves the server running', async () => {
  const dir = showFolder();
  const throwing = new URL(
    `data:text/javascript,${encodeURIComponent("import { parentPort } from 'node:worker_threads'; parentPort.on('message', (m) => { if (m.type === 'start') throw new Error('sender broke'); });")}`,
  );
  let made = 0;
  const live = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999' }, () => {
    made++;
    return workerEngine(throwing);
  });
  const a = new FakeClient();
  const b = new FakeClient();
  try {
    await live.message({ kind: 'hello', page: 'b' }, b, 0);
    await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
    assert.equal(a.last.owner, 'a');
    await until(() => a.last.stopped !== undefined);
    assert.match(a.last.stopped ?? '', /sender broke/);
    assert.equal(a.last.sending, false);
    assert.equal(b.last.owner, null, 'the other page hears the lights are free');
    // The next start makes a new engine rather than posting to the dead one.
    await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
    assert.equal(made, 2);
  } finally {
    await live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a live log that cannot be written is dropped, and sending goes on', async () => {
  const dir = showFolder();
  const live = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999', logFile: path.join(dir, 'no such folder', 'live.log') });
  const a = new FakeClient();
  try {
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, 0);
    await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
    assert.equal(a.last.owner, 'a');
    // Long enough for the log's open to fail, short of the 1 s watchdog.
    await new Promise((r) => setTimeout(r, 300));
    await live.message({ kind: 'hello', page: 'a' }, a, 0);
    assert.equal(a.last.sending, true);
    assert.equal(a.last.stopped, undefined);
  } finally {
    await live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
