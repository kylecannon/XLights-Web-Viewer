// Live output on the dev server (tools/live-output.ts, tools/live-engine.ts):
// the FPP check against a local stand-in, the start and stop flow with a
// stand-in engine, and the real engine in its worker sending to a receiver on
// 127.0.0.1. Every address in the networks files here is a documentation
// address (192.0.2.x) and every send goes to the loopback override.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Worker } from 'node:worker_threads';
import type { AddressInfo } from 'node:net';
import { checkPlayers, LiveOutput, readFppStatus, resolveSequence, workerEngine } from '../tools/live-output.ts';
import {
  FAILING_LIMIT_MS,
  failureHint,
  localNetworkHint,
  MACOS_LOCAL_NETWORK_HINT,
  NOT_LISTENING_HINT,
  noteFailure,
  openLink,
  REFUSAL_QUIET_MS,
  resetCounts,
  sendBlackout,
  sendOn,
  settled,
  UNREACHABLE_HINT,
} from '../tools/ddp-socket.ts';
import type { Link, SocketFactory } from '../tools/ddp-socket.ts';
import { networksOf, throughRouter } from '../src/core/ddp.ts';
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

test('the controllers are sized as xLights sizes them with the layout, and a layout change reloads them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-live-'));
  const live = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999' }, () => new FakeEngine());
  try {
    fs.writeFileSync(
      path.join(dir, 'xlights_networks.xml'),
      `<Networks>
        <Controller Name="A" Type="Ethernet" IP="192.0.2.50" Protocol="DDP" AutoSize="1"><network NetworkType="DDP" ComPort="192.0.2.50" MaxChannels="100"/></Controller>
        <Controller Name="B" Type="Ethernet" IP="192.0.2.51" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.51" MaxChannels="300"/></Controller>
      </Networks>`,
    );
    live.filesSettled(['xlights_networks.xml']);
    // no layout yet: the sizes the networks file gives
    assert.deepEqual(live.status(null).targets.map((t) => [t.controller, t.start1]), [['A', 1], ['B', 101]]);
    fs.writeFileSync(
      path.join(dir, 'xlights_rgbeffects.xml'),
      `<xrgb><models><model name="M1" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" Controller="A" StartChannel="!A:1" ` +
        `NumStrings="1" NodesPerString="200" X2="10" Y2="0" Z2="0"><ControllerConnection Port="1" Protocol="ws2811"/></model></models></xrgb>`,
    );
    live.filesSettled(['xlights_rgbeffects.xml']);
    // M1's 600 channels grow A, so B moves to 601
    assert.deepEqual(live.status(null).targets.map((t) => [t.controller, t.start1, t.channels]), [['A', 1, 600], ['B', 601, 300]]);
  } finally {
    await live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a layout with a DMX channel number in the millions neither stalls the dev server nor fills its memory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-live-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'xlights_networks.xml'),
      `<Networks>
        <Controller Name="A" Type="Ethernet" IP="192.0.2.50" Protocol="E131" AutoSize="1"><network NetworkType="E131" ComPort="192.0.2.50" BaudRate="1" MaxChannels="1"/></Controller>
        <Controller Name="B" Type="Ethernet" IP="192.0.2.51" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.51" MaxChannels="300"/></Controller>
      </Networks>`,
    );
    fs.writeFileSync(
      path.join(dir, 'xlights_rgbeffects.xml'),
      '<xrgb><models><model name="M1" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" Controller="A" StartChannel="1" NumStrings="1" NodesPerString="2" X2="10">' +
        '<ControllerConnection Port="1" Protocol="dmx" channel="50000000"/></model></models></xrgb>',
    );
    const from = performance.now();
    const live = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999' }, () => new FakeEngine());
    const took = performance.now() - from;
    try {
      assert.ok(took < 3000, `reading the show took ${took.toFixed(0)} ms`);
      assert.deepEqual(live.status(null).targets.map((t) => [t.controller, t.start1, t.channels]), [['B', 2, 300]]);
    } finally {
      await live.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a layout save that leaves the controllers alone keeps sending; one that moves them stops it', async () => {
  const dir = showFolder();
  const networks = `<Networks>
      <Controller Name="A" Type="Ethernet" IP="192.0.2.50" Protocol="DDP" AutoSize="1"><network NetworkType="DDP" ComPort="192.0.2.50" MaxChannels="30"/></Controller>
      <Controller Name="B" Type="Ethernet" IP="192.0.2.51" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.51" MaxChannels="300"/></Controller>
    </Networks>`;
  fs.writeFileSync(path.join(dir, 'xlights_networks.xml'), networks);
  const layout = (nodes: number): string =>
    `<xrgb><models><model name="M1" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" Controller="A" StartChannel="!A:1" ` +
    `NumStrings="1" NodesPerString="${nodes}" X2="10" Y2="0" Z2="0"><ControllerConnection Port="1" Protocol="ws2811"/></model></models></xrgb>`;
  fs.writeFileSync(path.join(dir, 'xlights_rgbeffects.xml'), layout(10));
  const engine = new FakeEngine();
  const live = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999' }, () => engine);
  const a = new FakeClient();
  try {
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, 0);
    await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
    assert.equal(a.last.sending, true);
    // saved again with the same models: the same plan, still sending
    fs.writeFileSync(path.join(dir, 'xlights_rgbeffects.xml'), layout(10).replace('X2="10"', 'X2="20"'));
    live.filesSettled(['xlights_rgbeffects.xml']);
    assert.equal(live.status('a').sending, true);
    // xLights writes the networks file on the same save, with nothing new in
    // it, or with a controller nothing is sent to
    live.filesSettled(['xlights_networks.xml', 'xlights_rgbeffects.xml']);
    assert.equal(live.status('a').sending, true);
    fs.writeFileSync(path.join(dir, 'xlights_networks.xml'), networks.replace('</Networks>', '<Controller Name="C" Type="Ethernet" IP="192.0.2.52" Protocol="E131"><network NetworkType="E131" ComPort="192.0.2.52" BaudRate="1" MaxChannels="510"/></Controller></Networks>'));
    live.filesSettled(['xlights_networks.xml']);
    assert.equal(live.status('a').sending, true);
    assert.deepEqual(live.status('a').notSent.map((n) => n.controller), ['C']);
    assert.equal(engine.got.filter((m) => m.type === 'stop').length, 0);
    // M1 grows to 20 nodes: A takes 60 channels and B moves, so sending stops
    fs.writeFileSync(path.join(dir, 'xlights_rgbeffects.xml'), layout(20));
    live.filesSettled(['xlights_rgbeffects.xml']);
    assert.equal(a.last.sending, false);
    assert.match(a.last.stopped ?? '', /xlights_rgbeffects\.xml changed/);
    assert.deepEqual(a.last.targets.map((t) => [t.controller, t.start1]), [['A', 1], ['B', 61]]);
    // another address in the networks file alone stops it too
    await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
    assert.equal(a.last.sending, true);
    fs.writeFileSync(path.join(dir, 'xlights_networks.xml'), networks.replaceAll('192.0.2.51', '192.0.2.53'));
    live.filesSettled(['xlights_networks.xml']);
    assert.equal(a.last.sending, false);
    assert.match(a.last.stopped ?? '', /xlights_networks\.xml changed/);
    // and so does a new player, which nobody has asked whether it is playing
    await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
    assert.equal(a.last.sending, true);
    fs.writeFileSync(path.join(dir, 'xlights_networks.xml'), networks.replaceAll('192.0.2.51', '192.0.2.53').replace('</Networks>', '<Controller Name="Show Player" Type="Ethernet" Vendor="FPP" IP="192.0.2.20" Protocol="Player Only"/></Networks>'));
    live.filesSettled(['xlights_networks.xml']);
    assert.equal(a.last.sending, false);
    assert.equal(a.last.targets.length, 2);
  } finally {
    await live.close();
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

test('an FPP board saved under a name xLights has since moved to its maker holds the start while it plays', async () => {
  const dir = showFolder();
  fs.writeFileSync(
    path.join(dir, 'xlights_networks.xml'),
    '<Networks><Controller Name="Porch" Type="Ethernet" ActiveState="Active" IP="192.0.2.21" Protocol="DDP" Vendor="FPP" Model="PB16" Variant="No Expansion">' +
      '<network ComPort="192.0.2.21" BaudRate="1" NetworkType="DDP" MaxChannels="300"/></Controller></Networks>',
  );
  const engine = new FakeEngine();
  const live = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999', fppUrl }, () => engine);
  const a = new FakeClient();
  try {
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, 0);
    fppMode = 'playing';
    await live.message({ kind: 'start', page: 'a', force: false }, a, 0);
    assert.deepEqual(a.last.fpp?.map((f) => [f.controller, f.state]), [['Porch', 'playing']]);
    assert.equal(a.last.needsConfirm, true);
    assert.equal(a.last.sending, false);
    assert.equal(engine.got.length, 0, 'nothing is sent to the lights');
  } finally {
    fppMode = 'idle';
    await live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a check (the confirmation opening): each FPP is asked, the page is told with its id, and nothing starts', async () => {
  const dir = showFolder();
  const engine = new FakeEngine();
  const live = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999', fppUrl }, () => engine);
  const a = new FakeClient();
  const b = new FakeClient();
  try {
    await live.message({ kind: 'hello', page: 'b' }, b, 0);
    const bHeard = b.statuses.length;
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, 0);
    fppMode = 'playing';
    await live.message({ kind: 'check', page: 'a', id: 7 }, a, 0);
    assert.equal(a.last.check, 7);
    assert.deepEqual(
      a.last.fpp?.map((f) => [f.controller, f.state, f.detail]),
      [['Show Player', 'playing', 'playing Song.fseq']],
    );
    assert.equal(a.last.owner, null);
    assert.equal(a.last.sending, false);
    assert.equal(a.last.needsConfirm, undefined);
    assert.equal(engine.got.length, 0, 'no engine message: nothing is sent to the lights');
    assert.equal(b.statuses.length, bHeard, 'the other page hears nothing');
    fppMode = 'idle';
    await live.message({ kind: 'check', page: 'a', id: 8 }, a, 0);
    assert.equal(a.last.check, 8);
    assert.equal(a.last.fpp?.[0].state, 'idle');
    assert.equal(engine.got.length, 0);
    // Under a test target with no XLWV_FPP_URL, nothing on the network is asked.
    const guarded = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999' }, () => new FakeEngine());
    try {
      await guarded.message({ kind: 'check', page: 'a', id: 1 }, a, 0);
      assert.equal(a.last.fpp?.[0].state, 'not checked');
    } finally {
      await guarded.close();
    }
  } finally {
    fppMode = 'idle';
    await live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a check clears a held start's question, and an older check that answers late is not the FPP's state", async () => {
  const dir = showFolder();
  const live = new LiveOutput({ showDir: dir, ddpTarget: '127.0.0.1:14999', fppUrl }, () => new FakeEngine());
  const a = new FakeClient();
  try {
    // A start held over a playing FPP, then the confirmation opened again.
    fppMode = 'playing';
    await live.message({ kind: 'start', page: 'a', force: false }, a, 0);
    assert.equal(a.last.needsConfirm, true);
    fppMode = 'idle';
    await live.message({ kind: 'check', page: 'a', id: 2 }, a, 0);
    assert.equal(a.last.needsConfirm, undefined);
    await live.message({ kind: 'hello', page: 'a' }, a, 0);
    assert.equal(a.last.needsConfirm, undefined);
    // Check 3's FPP never answers; check 4's does, first.
    fppMode = 'slow';
    const late = live.message({ kind: 'check', page: 'a', id: 3 }, a, 0);
    await new Promise((r) => setTimeout(r, 50));
    fppMode = 'playing';
    await live.message({ kind: 'check', page: 'a', id: 4 }, a, 0);
    assert.equal(a.last.fpp?.[0].state, 'playing');
    await late;
    // Check 3's own answer says what it found, under its id...
    assert.equal(a.last.check, 3);
    assert.equal(a.last.fpp?.[0].state, 'unreachable');
    // ...but the FPP's state stays the newer answer.
    await live.message({ kind: 'hello', page: 'a' }, a, 0);
    assert.equal(a.last.fpp?.[0].state, 'playing');
  } finally {
    fppMode = 'idle';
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

// Waits for what a test expects, however slow the machine: the limit is only
// for a wait that would never end.
async function until(ok: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`not so after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const isZero = (p: Buffer): boolean => p.subarray(10).every((b) => b === 0);

// Time for a packet that must not come: nothing tells when it will not. A slow
// machine can hide one here, never make one up.
const quiet = (): Promise<void> => new Promise((r) => setTimeout(r, 200));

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
    await until(() => got.length >= 6);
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
    await until(() => out.some((m) => m.type === 'sent') && got.length >= before + 18);
    await quiet();
    const blackout = got.slice(before);
    assert.equal(blackout.length, 18);
    assert.ok(blackout.every((g) => g.data.subarray(10).every((b) => b === 0)));
    const sent = out.filter((m) => m.type === 'sent').at(-1);
    assert.ok(sent && sent.type === 'sent');
    assert.deepEqual(Object.keys(sent.counts), [`127.0.0.1:${port}`]);
    // A packet counts once the system took it: every one counted arrived.
    assert.equal(sent.counts[`127.0.0.1:${port}`], got.length);
    assert.deepEqual(sent.destinations, [{ destination: `127.0.0.1:${port}`, controllers: ['Tree DDP', 'Yard DDP'], sent: got.length, failed: 0 }]);

    // Started again, then no samples: the watchdog blacks the lights out by itself.
    post({ type: 'start' });
    post({ type: 'sample', epoch: 1, playing: true, rate: 1, t: 2.0, at: 0, recvAt: now(), offsetMs: 0 });
    await until(() => out.some((m) => m.type === 'stopped'));
    // It ends on a blackout.
    await until(() => got.slice(-6).every((g) => isZero(g.data)));
    await quiet();
    assert.ok(got.slice(-6).every((g) => isZero(g.data)));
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
  const now = (): number => Number(process.hrtime.bigint()) / 1e6;
  try {
    post({ type: 'config', targets: [{ controller: 'Tree DDP', ip: '192.0.2.10', start1: 1, channels: 100, offset: 0, channelsPerPacket: 1440 }], override: { host: '127.0.0.1', port }, watchdogMs: 2000 });
    post({ type: 'sequence', file, load: 1 });
    post({ type: 'start' });
    post({ type: 'sample', epoch: 1, playing: false, rate: 1, t: 0.25, at: 0, recvAt: now(), offsetMs: 0 });
    await until(() => got.length > 0);
    assert.deepEqual([...got[0].data.subarray(10, 14)], frameBytes(10, 0, 4));
    post({ type: 'stop', reason: 'switch' });
    await until(() => got.filter((g) => isZero(g.data)).length === 3);
    // Saved again (a new file put in its place) while nothing was sent.
    const tmp = path.join(path.dirname(file), 'next.tmp');
    writeFseq(tmp, 4200, 200, 25, 50);
    fs.renameSync(tmp, file);
    const before = got.length;
    post({ type: 'config', targets: [{ controller: 'Tree DDP', ip: '192.0.2.10', start1: 1, channels: 100, offset: 0, channelsPerPacket: 1440 }], override: { host: '127.0.0.1', port }, watchdogMs: 2000 });
    post({ type: 'sequence', file, load: 1 });
    post({ type: 'start' });
    post({ type: 'sample', epoch: 1, playing: false, rate: 1, t: 0.25, at: 0, recvAt: now(), offsetMs: 0 });
    const first = (): Got | undefined => got.slice(before).find((g) => !isZero(g.data));
    await until(() => first() !== undefined);
    assert.deepEqual([...first()!.data.subarray(10, 14)], frameBytes(10, 0, 4).map((b) => (b + 50) & 255));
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
  const now = (): number => Number(process.hrtime.bigint()) / 1e6;
  try {
    // One target, one packet a frame.
    post({ type: 'config', targets: [{ controller: 'Tree DDP', ip: '192.0.2.10', start1: 1, channels: 1000, offset: 0, channelsPerPacket: 1440 }], override: { host: '127.0.0.1', port }, watchdogMs: 2000 });
    post({ type: 'sequence', file: fileA, load: 1 });
    post({ type: 'start' });
    const from = now();
    post({ type: 'sample', epoch: 1, playing: true, rate: 1, t: 0.5, at: 0, recvAt: from, offsetMs: 0 });
    await until(() => got.length >= 8);
    // As the page does it: the sequence first, then its first sample (a new epoch, at 0).
    post({ type: 'sequence', file: fileB, load: 2 });
    const next = now();
    post({ type: 'sample', epoch: 2, playing: true, rate: 1, t: 0, at: next - from, recvAt: next, offsetMs: 0 });
    // Its blackout, then 8 frames of it.
    await until(() => got.some((g) => isZero(g.data)) && got.length >= got.findIndex((g) => isZero(g.data)) + 11);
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

// ------------------------------------------------------------------ the engine dying while it sends

// A receiver on 127.0.0.1 for a LiveOutput's packets.
async function receiver(): Promise<{ got: Buffer[]; port: number; close(): void }> {
  const sock = dgram.createSocket('udp4');
  const got: Buffer[] = [];
  sock.on('message', (m) => got.push(m));
  await new Promise<void>((r) => sock.bind({ address: '127.0.0.1', port: 0 }, () => r()));
  return { got, port: sock.address().port, close: () => sock.close() };
}

// One frame of the show folder's two targets: Tree DDP (3000 channels, 1440 a
// packet), then Yard DDP (1200, 500 a packet).
const FRAME_LENGTHS = [1440, 1440, 120, 500, 500, 200];

// The real engine, and a thread that ends 300 ms after the start: by an error
// it does not catch, or by exiting; or that hangs there (a loop that never
// ends), or hangs as a stop arrives, before its blackout has all gone.
function dyingEngine(dir: string, how: 'throw' | 'exit' | 'hang' | 'hang-on-stop'): URL {
  const file = path.join(dir, `dying-${how}.mjs`);
  const die = how === 'throw' ? "throw new Error('sender broke mid-send')" : how === 'exit' ? 'process.exit(3)' : 'for (;;) {}';
  const when = how === 'hang-on-stop' ? "m.type === 'stop'" : "m.type === 'start'";
  fs.writeFileSync(
    file,
    `import { parentPort } from 'node:worker_threads';
await import(${JSON.stringify(new URL('../tools/live-engine.ts', import.meta.url).href)});
parentPort.on('message', (m) => { if (${when}) setTimeout(() => { ${die}; }, ${how === 'hang-on-stop' ? 0 : 300}); });
`,
  );
  return new URL(`file://${file}`);
}

// The engine's thread hung: no error, no exit, nothing posted. Its own
// watchdog cannot run, so without this thread the lights held the last frame
// until the dev server stopped, the page still saying it sent.
test('an engine that hangs mid-send: after silentMs this thread ends it, blacks the lights out and tells the page', async () => {
  const dir = showFolder();
  const rx = await receiver();
  const live = new LiveOutput({ showDir: dir, ddpTarget: `127.0.0.1:${rx.port}`, engineSilentMs: 1000 }, () => workerEngine(dyingEngine(dir, 'hang')));
  const a = new FakeClient();
  const now = (): number => Number(process.hrtime.bigint()) / 1e6;
  try {
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, now());
    await live.message({ kind: 'start', page: 'a', force: true }, a, now());
    await live.message({ kind: 'sample', page: 'a', epoch: 1, playing: true, rate: 1, t: 1.0, at: 0, offsetMs: 0 }, a, now());
    await until(() => a.last.stopped !== undefined, 5000);
    assert.ok(rx.got.some((p) => !isZero(p)), 'frames went out before it hung');
    await until(() => rx.got.length >= 18 && rx.got.slice(-18).every(isZero)).catch(() => undefined);
    const tail = rx.got.slice(rx.got.findLastIndex((p) => !isZero(p)) + 1);
    assert.deepEqual(
      tail.map((p) => p.length - 10),
      [...FRAME_LENGTHS, ...FRAME_LENGTHS, ...FRAME_LENGTHS],
    );
    assert.equal(tail.at(-1)?.[0], 0x41, 'the last packet pushes the frame');
    assert.match(a.last.stopped ?? '', /stopped answering .*blacked out/);
    assert.equal(a.last.sending, false);
  } finally {
    await live.close();
    rx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The other side: a sender that is fine but has nothing to play keeps posting
// its figures, so it is never taken for hung; nor when this thread itself was
// held up past silentMs while those figures waited on the port.
test('a healthy engine with nothing to play, or this thread held up, is not taken for hung', async () => {
  const dir = showFolder();
  fs.writeFileSync(path.join(dir, 'Seq', 'Bad.fseq'), 'not an fseq at all');
  const rx = await receiver();
  const live = new LiveOutput({ showDir: dir, ddpTarget: `127.0.0.1:${rx.port}`, engineSilentMs: 1000 });
  const a = new FakeClient();
  const now = (): number => Number(process.hrtime.bigint()) / 1e6;
  const sampleFor = async (ms: number, playing: boolean): Promise<void> => {
    for (let t = 0; t < ms; t += 200) {
      await live.message({ kind: 'sample', page: 'a', epoch: 1, playing, rate: 1, t: 1.0 + t / 1000, at: t, offsetMs: 0 }, a, now());
      await new Promise((r) => setTimeout(r, 200));
    }
  };
  try {
    // No sequence open.
    await live.message({ kind: 'start', page: 'a', force: true }, a, now());
    await sampleFor(2500, false);
    assert.equal(a.last.stopped, undefined, 'no sequence');
    assert.equal(a.last.sending, true);
    // Paused on a sequence.
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, now());
    await sampleFor(2500, false);
    assert.equal(a.last.stopped, undefined, 'paused');
    // A sequence the engine cannot read.
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Bad.fseq', load: 2 }, a, now());
    await sampleFor(2500, true);
    assert.equal(a.last.stopped, undefined, 'a read problem');
    assert.match(a.last.sequence?.problem ?? '', /./);
  } finally {
    await live.close();
  }
  // This thread busy past silentMs (650 ms here: more than the engine's 500
  // ms between figures, and the 850 ms hold-up under its own 1 s page
  // watchdog) while the engine posts.
  const held = new LiveOutput({ showDir: dir, ddpTarget: `127.0.0.1:${rx.port}`, engineSilentMs: 650 });
  const b = new FakeClient();
  try {
    await held.message({ kind: 'start', page: 'b', force: true }, b, now());
    for (let i = 0; i < 6; i++) {
      await held.message({ kind: 'sample', page: 'b', epoch: 1, playing: false, rate: 1, t: 1, at: i * 200, offsetMs: 0 }, b, now());
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(b.last.stopped, undefined, 'before the hold-up');
    await held.message({ kind: 'sample', page: 'b', epoch: 1, playing: false, rate: 1, t: 1, at: 1200, offsetMs: 0 }, b, now());
    const end = Date.now() + 850;
    while (Date.now() < end) {
      // held up
    }
    await held.message({ kind: 'sample', page: 'b', epoch: 1, playing: false, rate: 1, t: 1, at: 1000, offsetMs: 0 }, b, now());
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(b.last.stopped, undefined, 'this thread held up');
    assert.equal(b.last.sending, true);
  } finally {
    await held.close();
    rx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an engine that hangs as the switch goes off, before its blackout went: this thread sends one', async () => {
  const dir = showFolder();
  const rx = await receiver();
  const live = new LiveOutput({ showDir: dir, ddpTarget: `127.0.0.1:${rx.port}`, engineSilentMs: 1000 }, () => workerEngine(dyingEngine(dir, 'hang-on-stop')));
  const a = new FakeClient();
  const now = (): number => Number(process.hrtime.bigint()) / 1e6;
  try {
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, now());
    await live.message({ kind: 'start', page: 'a', force: true }, a, now());
    await live.message({ kind: 'sample', page: 'a', epoch: 1, playing: true, rate: 1, t: 1.0, at: 0, offsetMs: 0 }, a, now());
    await until(() => rx.got.some((p) => !isZero(p)));
    await live.message({ kind: 'stop', page: 'a', reason: 'off' }, a, now());
    assert.equal(a.last.sending, false);
    await until(() => rx.got.length >= 18 && rx.got.slice(-18).every(isZero) && rx.got.filter(isZero).length >= 18, 5000);
    await new Promise((r) => setTimeout(r, 1500));
    const tail = rx.got.slice(rx.got.findLastIndex((p) => !isZero(p)) + 1);
    assert.ok(tail.length >= 18, `zero packets after the last frame: ${tail.length}`);
    assert.deepEqual(
      tail.slice(-18).map((p) => p.length - 10),
      [...FRAME_LENGTHS, ...FRAME_LENGTHS, ...FRAME_LENGTHS],
    );
  } finally {
    await live.close();
    rx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const how of ['throw', 'exit'] as const) {
  test(`an engine that dies mid-send (${how}): this thread blacks the lights out, then lets them go`, async () => {
    const dir = showFolder();
    const rx = await receiver();
    const live = new LiveOutput({ showDir: dir, ddpTarget: `127.0.0.1:${rx.port}` }, () => workerEngine(dyingEngine(dir, how)));
    const a = new FakeClient();
    const now = (): number => Number(process.hrtime.bigint()) / 1e6;
    try {
      await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, now());
      await live.message({ kind: 'start', page: 'a', force: true }, a, now());
      await live.message({ kind: 'sample', page: 'a', epoch: 1, playing: true, rate: 1, t: 1.0, at: 0, offsetMs: 0 }, a, now());
      await until(() => a.last.stopped !== undefined);
      assert.ok(rx.got.some((p) => !isZero(p)), 'frames went out before it died');
      // Three rounds of zeros for both targets, and nothing lit after them.
      await until(() => rx.got.length >= 18 && rx.got.slice(-18).every(isZero)).catch(() => undefined);
      const tail = rx.got.slice(rx.got.findLastIndex((p) => !isZero(p)) + 1);
      assert.ok(tail.length >= 18, `zero packets after the last frame: ${tail.length}`);
      assert.deepEqual(
        tail.slice(-18).map((p) => p.length - 10),
        [...FRAME_LENGTHS, ...FRAME_LENGTHS, ...FRAME_LENGTHS],
      );
      assert.equal(tail.at(-1)?.[0], 0x41, 'the last packet pushes the frame');
      assert.match(a.last.stopped ?? '', how === 'throw' ? /sender broke mid-send/ : /exit code 3/);
      assert.match(a.last.stopped ?? '', /blacked out/);
      assert.equal(a.last.sending, false);
    } finally {
      await live.close();
      rx.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('nothing starts while this thread blacks the lights out, even after the page that was sending goes', async () => {
  const dir = showFolder();
  const rx = await receiver();
  const engines: FakeEngine[] = [];
  let end: ((why: string) => void) | null = null;
  const live = new LiveOutput({ showDir: dir, ddpTarget: `127.0.0.1:${rx.port}` }, () => {
    const e = new FakeEngine();
    (e as EngineHandle).onEnd = (fn): void => {
      end = fn;
    };
    engines.push(e);
    return e;
  });
  const a = new FakeClient();
  const b = new FakeClient();
  try {
    await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
    assert.equal(a.last.owner, 'a');
    end?.("the lights' sender ended (exit code 1)");
    await live.message({ kind: 'bye', page: 'a' }, a, 0);
    await live.message({ kind: 'start', page: 'b', force: true }, b, 0);
    assert.equal(b.last.owner, null, 'refused during the blackout');
    assert.equal(engines.length, 1);
    await until(() => rx.got.length >= 18);
    await new Promise((r) => setTimeout(r, 50));
    await live.message({ kind: 'start', page: 'b', force: true }, b, 0);
    assert.equal(b.last.owner, 'b', 'free once it is done');
    assert.equal(engines.length, 2);
  } finally {
    await live.close();
    rx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const when of ['after a stop', 'during a close'] as const) {
  test(`an engine that dies ${when}, before its blackout went: this thread sends one`, async () => {
    const dir = showFolder();
    const rx = await receiver();
    const engine = new FakeEngine(); // never says 'sent'
    let end: ((why: string) => void) | null = null;
    (engine as EngineHandle).onEnd = (fn): void => {
      end = fn;
    };
    const live = new LiveOutput({ showDir: dir, ddpTarget: `127.0.0.1:${rx.port}` }, () => engine);
    const a = new FakeClient();
    try {
      await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
      if (when === 'after a stop') {
        await live.message({ kind: 'stop', page: 'a', reason: 'switch' }, a, 0);
        end?.("the lights' sender ended (exit code 1)");
        await until(() => rx.got.length >= 18);
        await live.close();
      } else {
        const closing = live.close();
        end?.("the lights' sender ended (exit code 1)");
        await closing;
      }
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(rx.got.length, 18, 'one blackout');
      assert.ok(rx.got.every(isZero));
    } finally {
      rx.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('closing the server while the engine never answers: this thread blacks the lights out', async () => {
  const dir = showFolder();
  const rx = await receiver();
  const engine = new FakeEngine(); // never says 'sent'
  let closedAt = -1;
  engine.close = async (): Promise<void> => {
    closedAt = rx.got.length;
  };
  const live = new LiveOutput({ showDir: dir, ddpTarget: `127.0.0.1:${rx.port}` }, () => engine);
  const a = new FakeClient();
  try {
    await live.message({ kind: 'start', page: 'a', force: true }, a, 0);
    assert.equal(a.last.owner, 'a');
    await live.close();
    assert.deepEqual(engine.got.at(-1), { type: 'stop', reason: 'closed' });
    assert.equal(closedAt, 0, 'the engine was ended before this thread sent');
    await until(() => rx.got.length >= 18).catch(() => undefined);
    assert.equal(rx.got.length, 18);
    assert.ok(rx.got.every(isZero));
  } finally {
    rx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ sends refused

// A send refused as Node reports it (sendmsg's error, to the send's callback).
function refusal(code: string, host: string, port: number): Error {
  return Object.assign(new Error(`send ${code} ${host}:${port}`), { code, syscall: 'send', address: host, port });
}

// A stand-in socket: no system calls; answer(n) is the n-th send's error
// code, null for taken.
class FakeSocket extends EventEmitter {
  attempts = 0;
  private remote = { address: '', port: 0 };
  private readonly answer: (n: number) => string | null;
  constructor(answer: (n: number) => string | null) {
    super();
    this.answer = answer;
  }
  bind(_opts: unknown, cb: () => void): this {
    setImmediate(cb);
    return this;
  }
  connect(port: number, address: string, cb: (err?: Error) => void): void {
    this.remote = { address, port };
    setImmediate(() => cb());
  }
  send(_p: Uint8Array, cb: (err: Error | null) => void): void {
    const code = this.answer(this.attempts++);
    process.nextTick(() => cb(code ? refusal(code, this.remote.address, this.remote.port) : null));
  }
  close(): void {}
}

function fakeSockets(answer: (n: number) => string | null): { made: FakeSocket[]; create: SocketFactory } {
  const made: FakeSocket[] = [];
  const create = (): dgram.Socket => {
    const s = new FakeSocket(answer);
    made.push(s);
    return s as unknown as dgram.Socket;
  };
  return { made, create };
}

const TWO_TARGETS = [
  { controller: 'Tree DDP', ip: '192.0.2.10', start1: 1, channels: 3000, offset: 0, channelsPerPacket: 1440 },
  { controller: 'Yard DDP', ip: '192.0.2.11', start1: 3001, channels: 1200, offset: 0, channelsPerPacket: 500 },
];
const TEST_NET = { host: '192.0.2.1', port: 4048 };

test('the fix for macOS Local Network privacy: its codes, to an address off this machine, on macOS only', () => {
  for (const code of ['EHOSTUNREACH', 'ENETUNREACH', 'EPERM', 'EACCES']) assert.equal(localNetworkHint(code, '192.0.2.1', 'darwin'), MACOS_LOCAL_NETWORK_HINT);
  assert.equal(localNetworkHint('EHOSTUNREACH', '192.0.2.1', 'linux'), undefined);
  assert.equal(localNetworkHint('EHOSTUNREACH', '127.0.0.1', 'darwin'), undefined);
  assert.equal(localNetworkHint('ECONNREFUSED', '192.0.2.1', 'darwin'), undefined);
  assert.match(MACOS_LOCAL_NETWORK_HINT, /System Settings > Privacy & Security > Local Network, turn on the app that started the dev server/);
});

test('a refusal that will not pass ends the destination at once; out of buffers, a second of nothing taken; one ECONNREFUSED only counts', async () => {
  // EHOSTUNREACH: dead on the first, and told once.
  const hard = fakeSockets(() => 'EHOSTUNREACH');
  const a = openLink(TEST_NET, hard.create);
  await a.connected;
  let deaths = 0;
  a.link.onDead = (): void => {
    deaths++;
  };
  assert.equal(sendOn(a.link, [new Uint8Array(20), new Uint8Array(20)]), true);
  await settled([a.link]);
  assert.deepEqual([a.link.dead, deaths, a.link.sent, a.link.failed, a.link.last?.code], [true, 1, 0, 2, 'EHOSTUNREACH']);
  assert.equal(sendOn(a.link, [new Uint8Array(20)]), false, 'nothing more goes to a dead link');
  assert.equal(hard.made[0].attempts, 2);

  // ENOBUFS between sends that are taken: counted, and sending goes on.
  const busy = fakeSockets((n) => (n % 2 === 0 ? 'ENOBUFS' : null));
  const b = openLink(TEST_NET, busy.create);
  await b.connected;
  sendOn(b.link, Array.from({ length: 10 }, () => new Uint8Array(20)));
  await settled([b.link]);
  assert.deepEqual([b.link.dead, b.link.sent, b.link.failed], [false, 5, 5]);
  // ...and with nothing taken for FAILING_LIMIT_MS, the destination ends.
  b.link.failingSince = -1;
  noteFailure(b.link, refusal('ENOBUFS', '192.0.2.1', 4048), 1000);
  noteFailure(b.link, refusal('ENOBUFS', '192.0.2.1', 4048), 1000 + FAILING_LIMIT_MS - 1);
  assert.equal(b.link.dead, false);
  noteFailure(b.link, refusal('ENOBUFS', '192.0.2.1', 4048), 1000 + FAILING_LIMIT_MS);
  assert.equal(b.link.dead, true);

  // ECONNREFUSED comes as the socket's error, after a send that went: one
  // alone is counted and kept, and sending goes on.
  const c = openLink(TEST_NET, fakeSockets(() => null).create);
  await c.connected;
  c.link.socket.emit('error', Object.assign(new Error('recv ECONNREFUSED'), { code: 'ECONNREFUSED' }));
  assert.deepEqual([c.link.dead, c.link.failed, c.link.last?.code], [false, 1, 'ECONNREFUSED']);
});

// Refusals from the network, every other send on a connected socket, frame
// after frame (25 ms apart), with the sends between them taken.
function everyOtherSend(link: Link, code: string, from: number, untilMs: number): void {
  for (let t = from; t < from + untilMs; t += 25) {
    link.done(null);
    noteFailure(link, refusal(code, '192.0.2.1', 4048), t);
  }
}

test('refusals from the network: one alone passes; ones that keep coming for a second end the destination, though sends go between them', async () => {
  for (const code of ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH']) {
    const a = openLink(TEST_NET, fakeSockets(() => null).create);
    await a.connected;
    let deaths = 0;
    a.link.onDead = (): void => {
      deaths++;
    };
    // Packets went first: a router (or the controller) answered about them.
    sendOn(a.link, [new Uint8Array(20), new Uint8Array(20)]);
    await settled([a.link]);
    assert.equal(a.link.took, true);
    noteFailure(a.link, refusal(code, '192.0.2.1', 4048), 1000);
    assert.equal(a.link.dead, false, `${code}: one alone`);
    assert.equal(a.link.last?.beforeAny, false);
    // Another a little later (a router answering about a controller that is
    // back by then): still not a run of them.
    noteFailure(a.link, refusal(code, '192.0.2.1', 4048), 1000 + REFUSAL_QUIET_MS);
    assert.equal(a.link.dead, false, `${code}: ${REFUSAL_QUIET_MS} ms apart`);
    // Every other send for a second: the end, once.
    everyOtherSend(a.link, code, 10_000, FAILING_LIMIT_MS - 25);
    assert.equal(a.link.dead, false, `${code}: under a second of them`);
    everyOtherSend(a.link, code, 10_000 + FAILING_LIMIT_MS - 25, 50);
    assert.deepEqual([a.link.dead, deaths], [true, 1], code);
  }
});

test('the macOS fix comes only for a refusal before any packet went; after, the same codes are the network talking', async () => {
  const host = '192.0.2.1';
  // Refused from the first send: the computer refused it.
  const first = openLink(TEST_NET, fakeSockets(() => 'EHOSTUNREACH').create);
  await first.connected;
  sendOn(first.link, [new Uint8Array(20)]);
  await settled([first.link]);
  assert.deepEqual([first.link.dead, first.link.last?.beforeAny], [true, true]);
  assert.equal(failureHint(first.link.last, host, 'darwin'), MACOS_LOCAL_NETWORK_HINT);
  assert.equal(failureHint(first.link.last, host, 'linux'), undefined);

  // Refused after packets went: no macOS fix, what the network said instead.
  const later = openLink(TEST_NET, fakeSockets((n) => (n === 0 ? null : 'EHOSTUNREACH')).create);
  await later.connected;
  sendOn(later.link, [new Uint8Array(20), new Uint8Array(20)]);
  await settled([later.link]);
  assert.deepEqual([later.link.dead, later.link.last?.beforeAny], [false, false]);
  assert.equal(failureHint(later.link.last, host, 'darwin'), UNREACHABLE_HINT);
  assert.equal(failureHint({ code: 'ECONNREFUSED', message: '', beforeAny: false }, host, 'darwin'), NOT_LISTENING_HINT);
  assert.equal(failureHint({ code: 'EPERM', message: '', beforeAny: false }, host, 'darwin'), undefined);

  // A link kept across a switch-off and on: its counts start again, and it
  // still took packets, so a refusal now is not the computer's.
  resetCounts(later.link);
  noteFailure(later.link, refusal('EHOSTUNREACH', host, 4048), 50_000);
  assert.deepEqual([later.link.sent, later.link.dead, later.link.last?.beforeAny], [0, false, false]);

  // EPERM after packets went: not permitted is not the network, the end at once.
  noteFailure(later.link, refusal('EPERM', host, 4048), 50_001);
  assert.equal(later.link.dead, true);
});

test('throughRouter: an address on none of this computer\'s networks; networksOf names them', () => {
  const here = [
    { address: '198.51.100.7', netmask: '255.255.255.0' },
    { address: '203.0.113.130', netmask: '255.255.255.128' },
  ];
  assert.equal(throughRouter('192.0.2.1', here), true);
  assert.equal(throughRouter('198.51.100.200', here), false);
  assert.equal(throughRouter('203.0.113.200', here), false);
  assert.equal(throughRouter('203.0.113.5', here), true, 'the other half of that /24');
  assert.equal(throughRouter('127.0.0.1', here), false, 'loopback never');
  assert.equal(throughRouter('127.0.0.1', []), false);
  assert.equal(throughRouter('192.0.2.1', []), true, 'on no network at all');
  assert.equal(throughRouter('not-an-address', here), false, 'cannot tell');
  assert.deepEqual(networksOf(here), ['198.51.100.0/24', '203.0.113.128/25']);
  assert.deepEqual(networksOf([{ address: '127.0.0.1', netmask: '255.0.0.0' }, ...here, here[0]]), ['198.51.100.0/24', '203.0.113.128/25']);
});

test('the status names the destinations reached through a router, from the interfaces alone, and /__live/status too', async () => {
  const dir = showFolder();
  const engine = new FakeEngine();
  let here = [{ address: '198.51.100.7', netmask: '255.255.255.0' }];
  const live = (ddpTarget?: string): LiveOutput => new LiveOutput({ showDir: dir, ddpTarget, fppUrl, localAddresses: () => here }, () => engine);
  const a = new FakeClient();
  const both = live();
  const one = live('192.0.2.1:4048');
  const loop = live('127.0.0.1:24048');
  const mw = one.middleware();
  const server = http.createServer((req, res) =>
    mw(req, res, () => {
      res.writeHead(404);
      res.end();
    }),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  try {
    await both.message({ kind: 'hello', page: 'a' }, a, 0);
    assert.deepEqual(a.last.routed, [
      { destination: '192.0.2.10:4048', controllers: ['Tree DDP'], networks: ['198.51.100.0/24'] },
      { destination: '192.0.2.11:4048', controllers: ['Yard DDP'], networks: ['198.51.100.0/24'] },
    ]);
    await one.message({ kind: 'hello', page: 'a' }, a, 0);
    assert.deepEqual(a.last.routed, [{ destination: '192.0.2.1:4048', controllers: ['Tree DDP', 'Yard DDP'], networks: ['198.51.100.0/24'] }]);
    await loop.message({ kind: 'hello', page: 'a' }, a, 0);
    assert.equal(a.last.routed, undefined);
    const st = (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/__live/status`)).json()) as { routed: unknown };
    assert.deepEqual(st.routed, [{ destination: '192.0.2.1:4048', controllers: ['Tree DDP', 'Yard DDP'], networks: ['198.51.100.0/24'] }]);
    // On the controllers' network now: read again, none.
    here = [{ address: '192.0.2.50', netmask: '255.255.255.0' }];
    await both.message({ kind: 'hello', page: 'a' }, a, 0);
    assert.equal(a.last.routed, undefined);
    assert.equal(engine.got.length, 0, 'nothing sent to find out');
  } finally {
    server.close();
    for (const l of [both, one, loop]) await l.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the blackout from the server thread: refused sends are failures with the reason, and one round goes to a destination that refuses', async () => {
  const refusing = fakeSockets(() => 'EHOSTUNREACH');
  const r = await sendBlackout(TWO_TARGETS, TEST_NET, refusing.create);
  assert.deepEqual(r.counts, {});
  assert.deepEqual(r.failed, ['192.0.2.1:4048: send EHOSTUNREACH 192.0.2.1:4048']);
  assert.equal(r.hint, localNetworkHint('EHOSTUNREACH', '192.0.2.1'));
  assert.equal(refusing.made.length, 1);
  assert.equal(refusing.made[0].attempts, FRAME_LENGTHS.length, 'the first round only, not three');

  const taking = fakeSockets(() => null);
  const ok = await sendBlackout(TWO_TARGETS, TEST_NET, taking.create);
  assert.deepEqual(ok, { counts: { '192.0.2.1:4048': 3 * FRAME_LENGTHS.length }, failed: [], hint: undefined });
});

// The real engine in its worker, with no UDP send to 192.0.2.0/24 leaving the
// machine: sends to the addresses in refuse are refused as macOS Local Network
// privacy refuses them (EHOSTUNREACH from sendmsg), and the rest taken and
// dropped. connectFails: the connect itself is refused, for every one of
// them. othersAfter: once a refusal has been answered, every send to the
// other addresses is refused with that code. It posts each refused try as
// { type: 'tries' }, which LiveOutput ignores.
function refusingEngine(dir: string, refuse: 'all' | string[] = 'all', connectFails = false, othersAfter: string | null = null): URL {
  const file = path.join(dir, `refusing-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(
    file,
    `import dgram from 'node:dgram';
import { parentPort } from 'node:worker_threads';
const refuse = ${JSON.stringify(refuse)};
const othersAfter = ${JSON.stringify(othersAfter)};
let answered = false;
const send = dgram.Socket.prototype.send;
const connect = dgram.Socket.prototype.connect;
let tries = 0;
const fail = (what, address, port) => Object.assign(new Error(what + ' EHOSTUNREACH ' + address + ':' + port), { code: 'EHOSTUNREACH', syscall: what });
dgram.Socket.prototype.connect = function (port, address, cb) {
  if (!${connectFails} || !address.startsWith('192.0.2.')) return connect.call(this, port, address, cb);
  process.nextTick(() => cb(fail('connect', address, port)));
};
dgram.Socket.prototype.send = function (msg, ...rest) {
  const r = this.remoteAddress();
  if (!r.address.startsWith('192.0.2.')) return send.call(this, msg, ...rest);
  const cb = rest.at(-1);
  const refused = refuse === 'all' || refuse.includes(r.address);
  if (refused) parentPort.postMessage({ type: 'tries', n: ++tries });
  let err = refused ? fail('send', r.address, r.port) : null;
  if (!refused && answered && othersAfter) err = Object.assign(new Error('send ' + othersAfter + ' ' + r.address + ':' + r.port), { code: othersAfter, syscall: 'send' });
  process.nextTick(() => {
    if (refused) answered = true;
    typeof cb === 'function' ? cb(err, err ? undefined : msg.length) : err && this.emit('error', err);
  });
};
await import(${JSON.stringify(new URL('../tools/live-engine.ts', import.meta.url).href)});
`,
  );
  return new URL(`file://${file}`);
}

// Starts a LiveOutput on the show folder with the refusing engine, plays from
// 1 s, and waits for the stop; its page's last status.
async function refusedRun(dir: string, opts: { ddpTarget?: string; refuse?: 'all' | string[]; connectFails?: boolean; othersAfter?: string }): Promise<LiveStatus> {
  const live = new LiveOutput({ showDir: dir, ddpTarget: opts.ddpTarget }, () => workerEngine(refusingEngine(dir, opts.refuse, opts.connectFails, opts.othersAfter ?? null)));
  const a = new FakeClient();
  const now = (): number => Number(process.hrtime.bigint()) / 1e6;
  try {
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, now());
    await live.message({ kind: 'start', page: 'a', force: true }, a, now());
    await live.message({ kind: 'sample', page: 'a', epoch: 1, playing: true, rate: 1, t: 1.0, at: 0, offsetMs: 0 }, a, now());
    await until(() => a.last.stopped !== undefined, 3000);
    return a.last;
  } finally {
    await live.close();
  }
}

const hintAfter = (host: string): string => {
  const h = localNetworkHint('EHOSTUNREACH', host);
  return h ? ` ${h}` : '';
};

test('two controllers, both refused: the stop names both and claims no blackout', async () => {
  const dir = showFolder();
  try {
    const st = await refusedRun(dir, {});
    assert.equal(
      st.stopped,
      'Sending to 192.0.2.10:4048 (Tree DDP) failed: send EHOSTUNREACH 192.0.2.10:4048, so sending stopped. Nothing was sent there. ' +
        `192.0.2.11:4048 (Yard DDP) failed too: send EHOSTUNREACH 192.0.2.11:4048.${hintAfter('192.0.2.10')}`,
    );
    assert.deepEqual(
      st.destinations?.map((d) => [d.destination, d.sent, d.failed > 0]),
      [
        ['192.0.2.10:4048', 0, true],
        ['192.0.2.11:4048', 0, true],
      ],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('two controllers, one refused: the other is blacked out, and the stop says so only for it', async () => {
  const dir = showFolder();
  try {
    const st = await refusedRun(dir, { refuse: ['192.0.2.10'] });
    assert.equal(
      st.stopped,
      `Sending to 192.0.2.10:4048 (Tree DDP) failed: send EHOSTUNREACH 192.0.2.10:4048, so sending stopped. Nothing was sent there. 192.0.2.11:4048 (Yard DDP) was blacked out.${hintAfter('192.0.2.10')}`,
    );
    const yard = st.destinations?.find((d) => d.destination === '192.0.2.11:4048');
    assert.ok(yard && yard.sent > 0 && yard.failed === 0, JSON.stringify(yard));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("two controllers, one refused, the other's blackout refused too: its last frame's packets do not count as a blackout", async () => {
  const dir = showFolder();
  try {
    // Yard's frame packets go, and are answered after Tree's refusal stopped
    // sending; then its blackout packets are refused for want of buffers.
    const st = await refusedRun(dir, { refuse: ['192.0.2.10'], othersAfter: 'ENOBUFS' });
    assert.equal(
      st.stopped,
      `Sending to 192.0.2.10:4048 (Tree DDP) failed: send EHOSTUNREACH 192.0.2.10:4048, so sending stopped. Nothing was sent there. 192.0.2.11:4048 (Yard DDP) could not be blacked out.${hintAfter('192.0.2.10')}`,
    );
    const yard = st.destinations?.find((d) => d.destination === '192.0.2.11:4048');
    assert.ok(yard && yard.sent > 0 && yard.failed > 0, JSON.stringify(yard));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a connect refused: sending stops, says why, and the destination shows as failed', async () => {
  const dir = showFolder();
  try {
    const st = await refusedRun(dir, { ddpTarget: '192.0.2.1:4048', connectFails: true });
    assert.equal(st.sending, false);
    assert.equal(st.stopped, `Could not connect to 192.0.2.1:4048 (Tree DDP, Yard DDP): connect EHOSTUNREACH 192.0.2.1:4048, so sending stopped.${hintAfter('192.0.2.1')}`);
    assert.deepEqual(st.destinations, [
      { destination: '192.0.2.1:4048', controllers: ['Tree DDP', 'Yard DDP'], sent: 0, failed: 1, error: 'connect EHOSTUNREACH 192.0.2.1:4048', ...(hintAfter('192.0.2.1') ? { hint: hintAfter('192.0.2.1').trim() } : {}) },
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // The server thread's blackout, the same: a failure, with the reason.
  const create = (): dgram.Socket => {
    const s = new FakeSocket(() => null);
    s.connect = (port: number, address: string, cb: (err?: Error) => void): void => {
      process.nextTick(() => cb(Object.assign(new Error(`connect EHOSTUNREACH ${address}:${port}`), { code: 'EHOSTUNREACH' })));
    };
    return s as unknown as dgram.Socket;
  };
  const r = await sendBlackout(TWO_TARGETS, TEST_NET, create);
  assert.deepEqual(r, { counts: {}, failed: ['192.0.2.1:4048: connect EHOSTUNREACH 192.0.2.1:4048'], hint: localNetworkHint('EHOSTUNREACH', '192.0.2.1') });
});

test('sends refused: sending stops within a second through the stop path, says why and the fix, and /__live/status shows it', async () => {
  const dir = showFolder();
  let tries = 0;
  const live = new LiveOutput({ showDir: dir, ddpTarget: '192.0.2.1:4048' }, () => {
    const h = workerEngine(refusingEngine(dir));
    const on = h.onMessage.bind(h);
    h.onMessage = (fn): void =>
      on((m) => {
        const t = m as unknown as { type: string; n: number };
        if (t.type === 'tries') tries = t.n;
        else fn(m);
      });
    return h;
  });
  const mw = live.middleware();
  const server = http.createServer((req, res) =>
    mw(req, res, () => {
      res.writeHead(404);
      res.end();
    }),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const a = new FakeClient();
  const now = (): number => Number(process.hrtime.bigint()) / 1e6;
  try {
    await live.message({ kind: 'sequence', page: 'a', path: 'Seq/Test.fseq', load: 1 }, a, now());
    await live.message({ kind: 'start', page: 'a', force: true }, a, now());
    assert.equal(a.last.sending, true);
    const from = Date.now();
    await live.message({ kind: 'sample', page: 'a', epoch: 1, playing: true, rate: 1, t: 1.0, at: 0, offsetMs: 0 }, a, now());
    await until(() => a.last.stopped !== undefined, 3000);
    const took = Date.now() - from;
    assert.ok(took < 1000, `stopped ${took} ms after the first sample`);
    assert.equal(a.last.sending, false);
    assert.equal(a.last.owner, null);
    const why = a.last.stopped ?? '';
    assert.match(why, /^Sending to 192\.0\.2\.1:4048 \(Tree DDP, Yard DDP\) failed: send EHOSTUNREACH 192\.0\.2\.1:4048, so sending stopped\. Nothing was sent there\./);
    const hint = localNetworkHint('EHOSTUNREACH', '192.0.2.1');
    if (hint) assert.ok(why.endsWith(` ${hint}`), why);
    const ds = a.last.destinations ?? [];
    assert.deepEqual(
      ds.map((d) => [d.destination, d.controllers, d.sent]),
      [['192.0.2.1:4048', ['Tree DDP', 'Yard DDP'], 0]],
    );
    assert.ok(ds[0].failed > 0);
    assert.equal(ds[0].error, 'send EHOSTUNREACH 192.0.2.1:4048');
    assert.equal(ds[0].hint, hint);

    // The first frame's sends were the probe, and nothing more went there:
    // no blackout to it, no retries.
    const seen = tries;
    assert.ok(seen > 0 && seen <= FRAME_LENGTHS.length, `sends tried: ${seen}`);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(tries, seen);

    // The status endpoint: not sending, nothing counted as sent, the refusals.
    const st = (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/__live/status`)).json()) as {
      sending: boolean;
      counts: Record<string, number>;
      override: unknown;
      destinations: { destination: string; sent: number; failed: number; error?: string }[];
    };
    assert.equal(st.sending, false);
    assert.deepEqual(st.override, TEST_NET);
    assert.deepEqual(st.counts, {});
    assert.deepEqual(st.destinations, ds);

    // The next status (a page opening the confirmation) still names them.
    await live.message({ kind: 'hello', page: 'b' }, a, now());
    assert.deepEqual(a.last.destinations, ds);
  } finally {
    server.close();
    await live.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
