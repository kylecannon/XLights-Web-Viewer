// What a Controller view object or a MotionParent added to a show leaves as it
// was: where the flood lamps aim, the Cinematic ground and its fog, the
// opening camera and how near a glide comes. Those go by the house and the
// saved places of the lights. The whole player opens each show here, its
// WebGL context lost, which leaves the renderer its CPU side.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { openFseq } from '../src/core/fseq.ts';
import type { Vec3 } from '../src/core/math.ts';
import { forgetDownloads } from '../src/web/download.ts';
import { Player } from '../src/web/player.ts';
import { zstdBlockDecoder } from '../src/web/zstd.ts';
import { buildV2, memoryAccess } from './fixtures/make.ts';

const CHANNELS = 1024;
const VP = { width: 1400, height: 900 };

// ------------------------------------------------------------------ the page's side

let frame: ((now: number) => void) | null = null;
let meshesServed = true; // false: xLights' own meshes cannot be fetched
Object.assign(globalThis, {
  ResizeObserver: class {
    observe(): void {}
    disconnect(): void {}
  },
  requestAnimationFrame: (f: (now: number) => void) => {
    frame = f;
    return 1;
  },
  cancelAnimationFrame: () => undefined,
  document: { hidden: false, visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined },
  // The viewer's own meshes and fonts, from the files the build ships.
  fetch: async (url: URL) => {
    if (!meshesServed && url.pathname.includes('/meshpacks/')) throw new Error('offline');
    return new Response(readFileSync(url));
  },
  ImageData: class {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  },
  createImageBitmap: async () => ({ width: 4, height: 4, close: () => undefined }),
});

// A cube standing on y = 0, a unit each way.
const CUBE = [
  ...[-0.5, 0.5].flatMap((z) => [`v -0.5 0 ${z}`, `v 0.5 0 ${z}`, `v 0.5 1 ${z}`, `v -0.5 1 ${z}`]),
  'f 1 4 3 2',
  'f 1 5 8 4',
  'f 2 3 7 6',
  'f 4 8 7 3',
  'f 1 2 6 5',
  'f 5 6 7 8',
].join('\n');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

// Opens a show whose every frame is bytes, and draws a few animation frames.
async function open(rgbeffects: string, networks: string, bytes = new Uint8Array(CHANNELS)): Promise<Player> {
  const gl = { isContextLost: () => true };
  const canvas = {
    clientWidth: VP.width,
    clientHeight: VP.height,
    ...VP,
    style: {},
    getContext: () => gl,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    getBoundingClientRect: () => ({ left: 0, top: 0, ...VP }),
  };
  const p = new Player(canvas as unknown as HTMLCanvasElement);
  const shown = await p.load({
    sequence: { name: 'a.fseq', size: 1 },
    fseq: await openFseq(memoryAccess(buildV2({ channelCount: CHANNELS, frames: [bytes, bytes] }).bytes), zstdBlockDecoder),
    rgbeffects: new Blob([rgbeffects]),
    networks: new Blob([networks]),
    label: 'A',
    resolve: async (f) => (f.endsWith('.png') ? new Blob([PNG]) : f === 'cube.obj' ? new Blob([CUBE]) : undefined),
  });
  assert.equal(shown, true, p.getState().message);
  for (let i = 0; i < 100 && p.debug().frame < 0; i++) {
    await new Promise((r) => setTimeout(r, 1));
    frame?.(performance.now());
  }
  assert.equal(p.debug().frame, 0);
  return p;
}

// Where each prop's lamps stand and aim when it alone is a flood, the ground
// (which the fog is measured from), the opening view and the nearest a glide
// comes to its spot.
function look(p: Player): { aims: Record<string, Vec3[]>; view: object } {
  const near = (v: number): number => Math.round(v * 1e3) / 1e3 + 0;
  const aims: Record<string, Vec3[]> = {};
  for (const m of p.models()) {
    p.setPropSettings((id) => (id === m.xlId ? { lamp: 'flood' } : {}));
    aims[m.name] = p.renderer.floods().map((f) => f.position.map((v, k) => near(v + f.direction[k] * f.throw)) as Vec3);
  }
  p.setPropSettings(() => ({}));
  const s = p.getState();
  return { aims, view: { ground: p.renderer.groundPlane(), camera: p.camera.current(), cameras: s.cameras, on: s.cameraName, glide: (p as unknown as { glideMin: number }).glideMin } };
}

// ------------------------------------------------------------------ the shows

// A wall at z = 100, up to y = 250, two lamps in the yard, and lights along the
// eave and on the path before it.
const HOUSE = '<view_object DisplayAs="Mesh" name="House" ObjFile="cube.obj" ScaleX="300" ScaleY="250" ScaleZ="200"/>';
const line = (name: string, start: number, nodes: number, at: Vec3, x2: number, more = ''): string =>
  `<model name="${name}" xlId="x-${name}" DisplayAs="Single Line" StringType="RGB Nodes" LayoutGroup="Default" StartChannel="${start}" NumStrings="1" NodesPerString="${nodes}" WorldPosX="${at[0]}" WorldPosY="${at[1]}" WorldPosZ="${at[2]}" X2="${x2}" Y2="0" Z2="0" ${more}/>`;
const LAMPS = line('Lamps', 1, 2, [-100, 20, 250], 200);
const LIGHTS = line('Eave', 101, 40, [-150, 250, 101], 300) + line('Path', 301, 60, [-250, 1, 220], 500);
const layout = (is3d: boolean, models: string, viewObjects: string): string =>
  `<xrgb><settings><LayoutMode3D value="${is3d ? 1 : 0}"/></settings><models>${models}</models><view_objects>${viewObjects}</view_objects></xrgb>`;
const NETWORKS = '<Networks><Controller Name="Box" Type="Ethernet" Protocol="DDP" IP="192.0.2.21" ActiveState="Active"><network NetworkType="DDP" ComPort="192.0.2.21" MaxChannels="512"/></Controller></Networks>';
const box = (at: Vec3, more = ''): string =>
  `<view_object DisplayAs="Controller" name="Controller: Box" Controller="Box" Visibility="Always" WorldPosX="${at[0]}" WorldPosY="${at[1]}" WorldPosZ="${at[2]}" ${more}/>`;

const PLACES: [string, Vec3, string?][] = [
  ['on the wall, nearer the lamps than it is', [0, 80, 113], 'ShowLabel="1"'],
  ['standing in the ground', [220, 0, 0]],
  ['far off', [1500, 60, -900]],
  ['above the roof', [0, 900, 0], 'ScaleX="4" ScaleY="4" ScaleZ="4"'],
];

test('a Controller box moves neither the flood lamps\' aim, nor the ground and its fog, nor the opening view', async (t) => {
  t.after(() => (meshesServed = true));
  for (const [where, house, is3d] of [
    ['before a house', HOUSE, true],
    ['with no house', '', true],
    ['in 2D', '', false],
  ] as const) {
    const want = look(await open(layout(is3d, LAMPS + LIGHTS, house), NETWORKS));
    // The wall itself, a little above half way up, or with no wall level at the scene.
    if (house) assert.deepEqual(want.aims.Lamps, [[-100, 146.5, 100], [100, 146.5, 100]]);
    for (const [what, at, more] of PLACES) {
      // The second time without the mesh: xLights' plain box in its place.
      for (meshesServed of [true, false]) {
        forgetDownloads(); // fetched again, not kept from the show before
        const p = await open(layout(is3d, LAMPS + LIGHTS, house + box(at, more)), NETWORKS);
        assert.match(p.getState().report!.summary[1], /1 other view object/, 'the box is drawn');
        const missing = p.getState().report!.notes.filter((n) => /enclosure mesh could not be loaded \(.*offline\)/.test(n));
        assert.equal(missing.length, is3d && !meshesServed ? 1 : 0, 'the mesh, fetched only in 3D');
        const label = `${where}, the box ${what}${meshesServed ? '' : ', its mesh not loaded'}`;
        assert.deepEqual(look(p), want, label);
      }
    }
  }
});

test('a drag, a click and a glide still land on the box', async () => {
  const text = layout(true, LAMPS + LIGHTS, HOUSE + box([0, 80, 113]));
  const p = await open(text, NETWORKS);
  // Straight on to the box's front, at z = 126.7; the wall behind it is at 100.
  p.camera.set({ ...p.camera.current(), posX: 0, posY: -80, posZ: 0, panX: 0, panY: 0, panZ: 0, angleX: 0, angleY: 0, angleZ: 0, distance: -600, zoom: 1 });
  const at = p.camera.pointAt?.(VP.width / 2, VP.height / 2);
  assert.ok(at && Math.hypot(at[0], at[1] - 80) < 2 && Math.abs(at[2] - 126.7) < 0.1, `${at}`);
});

test('with nothing else in the show, the ground is under the box', async () => {
  const p = await open(layout(true, '', box([220, 0, 0])), NETWORKS);
  const ground = p.renderer.groundPlane();
  assert.ok(ground && Math.abs(ground.cx - 220) < 1 && ground.y < -30 && ground.y > -40, JSON.stringify(ground));
});

test('a picture in the yard does not take the flood lamps\' aim from the wall', async () => {
  const want = look(await open(layout(true, LAMPS + LIGHTS, HOUSE), NETWORKS)).aims;
  for (const picture of [
    '<view_object DisplayAs="Image" name="Sign" Image="sign.png" WorldPosX="0" WorldPosY="60" WorldPosZ="180" ScaleX="60" ScaleY="60"/>',
    '<view_object DisplayAs="Image" name="Backdrop" Image="sky.png" WorldPosX="0" WorldPosY="400" WorldPosZ="-600" ScaleX="600" ScaleY="300"/>',
  ]) {
    const p = await open(layout(true, LAMPS + LIGHTS, HOUSE + picture), NETWORKS);
    assert.match(p.getState().report!.summary[1], /1 other view object/);
    assert.deepEqual(look(p).aims, want, picture);
  }
});

const ARM = `<model name="Arm" xlId="x-Arm" DisplayAs="DmxServo" LayoutGroup="Default" StartChannel="201" DmxChannelCount="2" NumServos="1" Bits16="1" WorldPosX="0" WorldPosY="100" WorldPosZ="250" ScaleX="50" ScaleY="50" ScaleZ="50"><Servo1 Channel="1" MinLimit="1" MaxLimit="65535" RangeOfMotion="90" ServoStyle="Rotate Z"/><MotionImage1 Image="arm.png"/></model>`;

test('a MotionParent turns its flood lamps, which keep their aim, and moves neither the ground nor the opening view', async () => {
  const turned = new Uint8Array(CHANNELS).fill(255);
  for (const is3d of [true, false]) {
    const show = (more: string): string => layout(is3d, line('Lamps', 1, 2, [-100, 20, 250], 200, more) + LIGHTS + ARM, HOUSE);
    const rest = await open(show(''), NETWORKS, turned);
    const moved = await open(show('MotionParent="Arm" MotionParentPart="Servo 1"'), NETWORKS, turned);
    assert.deepEqual(look(moved), look(rest), is3d ? '3D' : '2D');
    // The lamps did move.
    for (const p of [rest, moved]) p.setPropSettings((id) => (id === 'x-Lamps' ? { lamp: 'flood' } : {}));
    assert.notDeepEqual(moved.renderer.floods()[0].position, rest.renderer.floods()[0].position);
  }
});

// The oracle's layouts of both, with every kind of follower and of Controller
// object (their files say what each is): with and without what this is about.
const ORACLE = path.join(import.meta.dirname, 'fixtures', 'xlights-oracle');
for (const name of ['motion-parent', 'motion-parent-2d', 'controller-objects', 'controller-objects-2d']) {
  test(`the oracle's ${name} layout aims, stands and opens as it does without ${name.startsWith('motion') ? 'its MotionParents' : 'its boxes'}`, async () => {
    const xml = readFileSync(path.join(ORACLE, 'layouts', `${name}.xml`), 'utf8');
    const motion = name.startsWith('motion');
    const networks = motion ? NETWORKS : readFileSync(path.join(ORACLE, 'networks', `${name}.xml`), 'utf8');
    // A house at the back and two lamps, and an xlId for every prop, which a flood needs.
    const show = (text: string): string => {
      let id = 0;
      const models = motion ? text : text.replace('<models/>', `<models>${LAMPS}${LIGHTS}</models>`);
      const withHouse = models.includes('<view_objects>') ? models.replace('<view_objects>', `<view_objects>${HOUSE}`) : models.replace('</models>', `</models><view_objects>${HOUSE}</view_objects>`);
      return withHouse.replace(/<model name=/g, () => `<model xlId="p${id++}" name=`);
    };
    const without = motion ? xml.replace(/ MotionParent(Part)?="[^"]*"/g, '') : xml.replace(/<view_object DisplayAs="Controller"[^>]*>/g, '');
    assert.notEqual(without, xml);
    const bytes = Uint8Array.from({ length: CHANNELS }, (_, i) => (i * 37 + 90) & 255);
    const [got, want] = [await open(show(xml), networks, bytes), await open(show(without), networks, bytes)];
    if (motion) assert.ok(got.show!.motion !== null && got.show!.motion.version > 0, 'something moved');
    else assert.match(got.getState().report!.summary[1], /other view objects/);
    assert.deepEqual(look(got), look(want));
  });
}
