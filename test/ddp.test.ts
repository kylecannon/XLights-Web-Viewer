// DDP packets (src/core/ddp.ts) against hand-made bytes, the channel plan from
// a networks file with DDP and other controllers, and where packets go.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyRuns, ddpPackets, destinationFor, fillTarget, isLoopback, parseDestination, planOutputs } from '../src/core/ddp.ts';
import { networkControllers } from '../src/core/layout.ts';
import { showControllers } from '../src/core/show.ts';
import { parseXml } from '../src/core/xml.ts';

function bytes(n: number, f: (i: number) => number): Uint8Array {
  return Uint8Array.from({ length: n }, (_, i) => f(i));
}

test('a frame larger than a packet: 1440-byte chunks, PUSH on the last, sequence numbers per packet', () => {
  const data = bytes(3000, (i) => (i * 13 + 5) & 0xff);
  const { packets, nextSeq } = ddpPackets(data, 0, 1440, 14);
  assert.equal(packets.length, 3);
  assert.deepEqual([...packets[0].subarray(0, 10)], [0x40, 14, 0, 1, 0, 0, 0, 0, 0x05, 0xa0]);
  assert.deepEqual([...packets[1].subarray(0, 10)], [0x40, 15, 0, 1, 0, 0, 0x05, 0xa0, 0x05, 0xa0]);
  assert.deepEqual([...packets[2].subarray(0, 10)], [0x41, 1, 0, 1, 0, 0, 0x0b, 0x40, 0x00, 0x78]);
  assert.deepEqual(packets.map((p) => p.length), [1450, 1450, 130]);
  assert.deepEqual([...packets[0].subarray(10)], [...data.subarray(0, 1440)]);
  assert.deepEqual([...packets[1].subarray(10)], [...data.subarray(1440, 2880)]);
  assert.deepEqual([...packets[2].subarray(10)], [...data.subarray(2880)]);
  assert.equal(nextSeq, 2);
});

test('one packet: PUSH on it; the offset of a controller that keeps channel numbers', () => {
  const data = bytes(9, (i) => i + 1);
  const { packets, nextSeq } = ddpPackets(data, 70000, 1440, 1);
  assert.equal(packets.length, 1);
  assert.deepEqual([...packets[0]], [0x41, 1, 0, 1, 0x00, 0x01, 0x11, 0x70, 0x00, 0x09, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(nextSeq, 2);
});

test('chunking at a smaller ChannelsPerPacket, offsets counting on from the start offset', () => {
  const data = bytes(1000, (i) => i & 0xff);
  const { packets } = ddpPackets(data, 600, 400, 7);
  assert.deepEqual(
    packets.map((p) => [...p.subarray(0, 10)]),
    [
      [0x40, 7, 0, 1, 0, 0, 0x02, 0x58, 0x01, 0x90],
      [0x40, 8, 0, 1, 0, 0, 0x03, 0xe8, 0x01, 0x90],
      [0x41, 9, 0, 1, 0, 0, 0x05, 0x78, 0x00, 0xc8],
    ],
  );
});

test('ChannelsPerPacket is held to 1..1440, and a bad sequence number starts at 1', () => {
  assert.equal(ddpPackets(new Uint8Array(2000), 0, 5000, 1).packets.length, 2);
  assert.equal(ddpPackets(new Uint8Array(3), 0, 0, 1).packets.length, 3);
  assert.equal(ddpPackets(new Uint8Array(3), 0, 1440, 0).packets[0][1], 1);
  assert.equal(ddpPackets(new Uint8Array(3), 0, 1440, 16).packets[0][1], 1);
});

test('sequence numbers run 1..15 across frames, never 0', () => {
  let seq = 1;
  const seen: number[] = [];
  for (let f = 0; f < 10; f++) {
    const r = ddpPackets(new Uint8Array(3000), 0, 1440, seq);
    for (const p of r.packets) seen.push(p[1]);
    seq = r.nextSeq;
  }
  assert.equal(seen.length, 30);
  seen.forEach((s, i) => assert.equal(s, (i % 15) + 1));
});

const NETWORKS = `<?xml version="1.0" encoding="UTF-8"?>
<Networks>
  <Controller Id="1" Name="Porch E131" Type="Ethernet" Vendor="Falcon" ActiveState="Active" IP="192.0.2.30" Protocol="E131">
    <network ComPort="192.0.2.30" BaudRate="1" NetworkType="E131" MaxChannels="512"/>
    <network ComPort="192.0.2.30" BaudRate="2" NetworkType="E131" MaxChannels="512"/>
  </Controller>
  <Controller Id="2" Name="Tree DDP" Type="Ethernet" Vendor="Falcon" ActiveState="Active" IP="192.0.2.10" Protocol="DDP">
    <network ChannelsPerPacket="1440" KeepChannelNumbers="1" ComPort="192.0.2.10" BaudRate="1" NetworkType="DDP" MaxChannels="3000"/>
  </Controller>
  <Controller Id="3" Name="Yard DDP" Type="Ethernet" Vendor="" ActiveState="Active" IP="192.0.2.11" Protocol="DDP">
    <network ChannelsPerPacket="500" KeepChannelNumbers="0" ComPort="192.0.2.11" BaudRate="1" NetworkType="DDP" MaxChannels="1200"/>
  </Controller>
  <Controller Id="4" Name="Spare DDP" Type="Ethernet" Vendor="" ActiveState="Inactive" IP="192.0.2.12" Protocol="DDP">
    <network ComPort="192.0.2.12" BaudRate="1" NetworkType="DDP" MaxChannels="900"/>
  </Controller>
  <Controller Id="5" Name="Garage DDP" Type="Ethernet" Vendor="" ActiveState="xLights Only" IP="192.0.2.13" Protocol="DDP">
    <network ComPort="192.0.2.13" BaudRate="1" NetworkType="DDP" MaxChannels="300"/>
  </Controller>
  <Controller Id="6" Name="Show Player" Type="Ethernet" Vendor="FPP" Model="FPP Player Only" ActiveState="Active" IP="192.0.2.20" Protocol="Player Only"/>
</Networks>`;

test('the plan: DDP controllers numbered after the ones before them, the rest listed as not sent', () => {
  const plan = planOutputs(networkControllers(parseXml(NETWORKS)));
  assert.deepEqual(plan.targets, [
    { controller: 'Tree DDP', ip: '192.0.2.10', start1: 1025, channels: 3000, offset: 1024, channelsPerPacket: 1440 },
    { controller: 'Yard DDP', ip: '192.0.2.11', start1: 4025, channels: 1200, offset: 0, channelsPerPacket: 500 },
    // No KeepChannelNumbers attribute: xLights reads it as 0 (DDPOutput.cpp:63).
    { controller: 'Garage DDP', ip: '192.0.2.13', start1: 6125, channels: 300, offset: 0, channelsPerPacket: 1440 },
  ]);
  assert.deepEqual(plan.notSent, [
    { controller: 'Porch E131', ip: '192.0.2.30', protocol: 'E131', reason: 'E131 is not supported here, only DDP' },
    { controller: 'Spare DDP', ip: '192.0.2.12', protocol: 'DDP', reason: 'inactive in xLights' },
  ]);
  assert.deepEqual(plan.players, [{ controller: 'Show Player', ip: '192.0.2.20' }]);
});

test('every controller that runs FPP is asked whether it plays, whichever name the file has for it', () => {
  const asked = (vendor: string, model: string, variant = '', protocol = 'DDP', ip = '192.0.2.40'): boolean =>
    planOutputs(
      networkControllers(
        parseXml(
          `<Networks><Controller Name="C" Type="Ethernet" IP="${ip}" Protocol="${protocol}" Vendor="${vendor}" Model="${model}" Variant="${variant}">` +
            `<network NetworkType="${protocol}" ComPort="${ip}" BaudRate="1" MaxChannels="30"/></Controller></Networks>`,
        ),
      ),
    ).players.length === 1;
  // The names xLights gave these boards until May 2022, which it now files under ScottNation.
  for (const [model, variant] of [['PB16', 'No Expansion'], ['PB16v2', 'Expansion'], ['BBB16', 'Expansion'], ['BBB16v2', 'No Expansion'], ['BBB16-Flex', ''], ['BBB16-Exp', '']]) {
    assert.ok(asked('FPP', model, variant), `FPP ${model}`);
    assert.ok(asked('ScottNation', model, variant), `ScottNation ${model}`);
  }
  // Vendor FPP with any model or none, over any protocol.
  for (const model of ['', 'LED Panels', 'Pi Hat', 'No Such Board']) {
    assert.ok(asked('FPP', model), `FPP ${model}`);
    assert.ok(asked('FPP', model, '', 'E131'), `FPP ${model} over E1.31`);
  }
  // Boards of other makers that run FPP, and one saved under a vendor xLights does not have.
  assert.ok(asked('KulpLights', 'K8', 'K8-B'));
  assert.ok(asked('KulpLights', 'A Newer Board'));
  assert.ok(asked('Kulp', 'K8', 'K8-B'));
  assert.ok(asked('Hanson Electronics', 'HE123', 'One Expansion'));
  assert.ok(asked('Falcon', 'PiCap V2'));
  // Boards that do not, and an FPP with no address.
  assert.ok(!asked('Falcon', 'F16V5', '16 Local Ports + 4 Smart Receiver Chains'));
  assert.ok(!asked('Hanson Electronics', 'DMX36'));
  assert.ok(!asked('', ''));
  assert.ok(!asked('FPP', 'PB16', 'No Expansion', 'DDP', ''));
});

test('the plan follows an AutoSize controller to the size xLights gives it with the show open', () => {
  const networks = `<Networks>
    <Controller Name="A" Type="Ethernet" IP="192.0.2.50" Protocol="DDP" AutoSize="1"><network NetworkType="DDP" ComPort="192.0.2.50" MaxChannels="100"/></Controller>
    <Controller Name="B" Type="Ethernet" IP="192.0.2.51" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.51" MaxChannels="300"/></Controller>
  </Networks>`;
  const line = (name: string, attrs: string, nodes: number, cc: string): string =>
    `<model name="${name}" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" ${attrs} NumStrings="1" NodesPerString="${nodes}" ` +
    `X2="10" Y2="0" Z2="0">${cc}</model>`;
  const rgbeffects = `<xrgb><models>
    ${line('M1', 'Controller="A" StartChannel="!A:1"', 200, '<ControllerConnection Port="1" Protocol="ws2811"/>')}
    ${line('M2', 'StartChannel="!B:1"', 100, '')}
  </models></xrgb>`;
  // M1's 600 channels grow A from 100 to 600, so B starts at 601
  const plan = planOutputs(showControllers(rgbeffects, networks));
  assert.deepEqual(
    plan.targets.map((t) => [t.controller, t.start1, t.channels]),
    [
      ['A', 1, 600],
      ['B', 601, 300],
    ],
  );
  // the networks file alone has A at its saved 100 channels
  assert.equal(planOutputs(networkControllers(parseXml(networks))).targets[1].start1, 101);
});

test('the legacy Active attribute when there is no ActiveState', () => {
  const xml = `<Networks><Controller Name="Old" Type="Ethernet" Active="0" IP="192.0.2.40" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.40" MaxChannels="10"/></Controller></Networks>`;
  const plan = planOutputs(networkControllers(parseXml(xml)));
  assert.equal(plan.targets.length, 0);
  assert.equal(plan.notSent[0].reason, 'inactive in xLights');
});

test('copy runs follow the stored ranges; channels not stored go out as 0', () => {
  // Stored: absolute 0-9 at 0, absolute 20-29 at 10.
  const stored = (abs: number): number => (abs < 10 ? abs : abs >= 20 && abs < 30 ? abs - 10 : -1);
  const runs = copyRuns({ start1: 6, channels: 20 }, stored);
  assert.deepEqual(runs, [
    { dst: 0, src: 5, len: 5 },
    { dst: 15, src: 10, len: 5 },
  ]);
  const frame = bytes(20, (i) => 100 + i);
  const out = new Uint8Array(20).fill(9);
  fillTarget(frame, runs, out);
  assert.deepEqual([...out], [105, 106, 107, 108, 109, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 110, 111, 112, 113, 114]);
});

test('with an override every packet goes there, whatever the controller', () => {
  const o = parseDestination('127.0.0.1:14048');
  assert.deepEqual(o, { host: '127.0.0.1', port: 14048 });
  assert.deepEqual(destinationFor({ ip: '192.0.2.10' }, o), { host: '127.0.0.1', port: 14048 });
  assert.deepEqual(destinationFor({ ip: '192.0.2.11' }, o), { host: '127.0.0.1', port: 14048 });
  assert.deepEqual(destinationFor({ ip: '192.0.2.10' }, undefined), { host: '192.0.2.10', port: 4048 });
  assert.deepEqual(parseDestination('localhost:9'), { host: '127.0.0.1', port: 9 });
  for (const bad of ['', '127.0.0.1', '127.0.0.1:0', '127.0.0.1:70000', '300.0.0.1:5', 'example.com:5', '127.0.0.1:5 x']) {
    assert.equal(parseDestination(bad), undefined, bad);
  }
  assert.ok(isLoopback('127.0.0.1'));
  assert.ok(isLoopback('127.5.6.7'));
  assert.ok(!isLoopback('192.0.2.10'));
});
