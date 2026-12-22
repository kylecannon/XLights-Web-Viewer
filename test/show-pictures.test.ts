// The pictures a show names, as Player.load reads them: an Image model's, a
// Custom model's background, an Image view object's, a Terrain's and a DMX
// servo's. One that cannot be read is a missing one with a note, and never
// stops the show; one that many of them name is decoded once
// (src/web/show-pictures.ts). e2e/drawing.spec.ts checks the browser's half,
// the textures and the bitmaps freed.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { customShape, dmxServo3dShape, dmxServoShape, imageShape, modelXml, rgbeffectsXml, starPath } from '../src/core/show-writer.ts';
import type { Shape } from '../src/core/show-writer.ts';
import { openFseq } from '../src/core/fseq.ts';
import { Player } from '../src/web/player.ts';
import type { BackgroundQuad, MeshBatch, SceneTextureStep } from '../src/web/renderer.ts';
import type { SurfaceItem } from '../src/web/render/surfaces.ts';
import { ShowPictures } from '../src/web/show-pictures.ts';
import type { FileResolver, ShowInputs } from '../src/web/types.ts';
import { zstdBlockDecoder } from '../src/web/zstd.ts';
import { buildV2, makeFrames, memoryAccess } from './fixtures/make.ts';

const withAttrs = (s: Shape, attrs: [string, string][]): Shape => ({ ...s, attrs: [...s.attrs, ...attrs] });
const SHAPES: [string, Shape][] = [
  ['Pic', imageShape('pic.png', [0, 100, 0], 200, 100)],
  ['Star', withAttrs(customShape(12, starPath(5), 20, [0, 100, 0], 200), [['CustomBkgImage', 'bkg.png']])],
  ['Wag', dmxServoShape('base.png', 'arm.png', 90, [0, 100, 0], [200, 100, 50])],
];
const VIEW_OBJECTS = [
  '<view_object DisplayAs="Image" name="Poster" Image="poster.png"/>',
  '<view_object DisplayAs="Terrain" name="Hill" Image="hill.png" TerrianLineSpacing="50" TerrianWidth="100" TerrianDepth="100"/>',
];
// Every kind: the file it names, and the note that says it cannot be read.
const KINDS: [string, string][] = [
  ['pic.png', 'Image "Pic": pic.png could not be read (gone); it is drawn as a red box with a cross, as xLights draws it.'],
  ['bkg.png', 'Custom model "Star": its background image bkg.png could not be read (gone); it is not drawn.'],
  ['base.png', 'DMX servo "Wag": base.png could not be read (gone); it is not drawn (a red cross where a servo has neither picture).'],
  ['arm.png', 'DMX servo "Wag": arm.png could not be read (gone); it is not drawn (a red cross where a servo has neither picture).'],
  ['poster.png', 'Image "Poster" is drawn as a red box: its picture poster.png could not be read.'],
  ['hill.png', 'Terrain "Hill" is drawn without its picture: hill.png could not be read.'],
];

function layoutXml(shapes = SHAPES): string {
  let next = 1;
  const models = shapes.flatMap(([name, shape]) => {
    const lines = modelXml({ shape, name, xlId: `x-${name}`, pixelSize: 4, startChannel: String(next) });
    next += shape.channels;
    return lines;
  });
  return rgbeffectsXml({ models, viewObjects: VIEW_OBJECTS });
}

interface Started {
  notes: string[];
  steps: { solid: SceneTextureStep[] };
  items: SurfaceItem[];
  backgrounds: BackgroundQuad[];
  dmx: Map<string, unknown>;
  dmxMeshes: { batches: Map<string, MeshBatch> };
}

// Player.load with no canvas or renderer (as test/load-race.test.ts): start()
// is the moment the show goes on screen, and keeps what it was given.
async function load(resolve: FileResolver, xml = layoutXml()): Promise<{ shown: boolean; error?: string; got?: Started }> {
  const p = Object.create(Player.prototype) as Record<string, unknown>;
  let got: Started | undefined;
  let error: string | undefined;
  Object.assign(p, {
    disposed: false,
    loadToken: 0,
    resumePoint: null,
    clock: null,
    shownKey: '',
    loadingKey: '',
    blockDecoder: zstdBlockDecoder,
    holdLoadError: null,
    snapshot: { status: 'empty', label: '' },
    endRecording: () => undefined,
    update: (c: { status?: string; message?: string }) => {
      if (c.status === 'error') error = c.message;
    },
    rendererImpl: { readImagePixels: (b: { width: number; height: number }) => ({ width: b.width, height: b.height, rgba: new Uint8Array(b.width * b.height * 4).map((_, i) => (i % 4 === 3 ? 255 : 200)) }) },
    start: (_label: string, _f: unknown, _s: unknown, scene: { steps: Started['steps'] }, items: SurfaceItem[], backgrounds: BackgroundQuad[], dmx: Map<string, unknown>, dmxMeshes: Started['dmxMeshes'], ...rest: unknown[]) => {
      const [, , , notes] = rest; // after the timing tracks, the clock and the song
      got = { notes: notes as string[], steps: scene.steps, items, backgrounds, dmx, dmxMeshes };
    },
  });
  const inputs: ShowInputs = {
    sequence: { name: 'a.fseq', size: 1 },
    fseq: await openFseq(memoryAccess(buildV2({ channelCount: 64, frames: makeFrames(4, 64) }).bytes), zstdBlockDecoder),
    rgbeffects: new Blob([xml]),
    networks: new Blob(['<Networks/>']),
    resolve,
    label: 'A',
  };
  const shown = await (Player.prototype.load as Player['load']).call(p as unknown as Player, inputs);
  return { shown, error, got };
}

// A picture file: every one decodes to a 2 x 2 bitmap of its own.
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const picture = (name: string): Blob => new Blob([PNG, name]);

// A File whose bytes cannot be read: permission taken away, or deleted since.
function unreadable(): Blob {
  const no = (): Promise<never> => Promise.reject(new Error('gone'));
  const b = new Blob([PNG]);
  return Object.assign(b, { arrayBuffer: no, text: no, slice: () => Object.assign(new Blob([]), { arrayBuffer: no }) });
}

test('a picture that cannot be read is a missing one with a note, whatever names it', async (t) => {
  const g = globalThis as { createImageBitmap?: unknown };
  g.createImageBitmap = async () => ({ width: 2, height: 2, close: () => undefined });
  t.after(() => delete g.createImageBitmap);

  const all = await load(async (p) => picture(p));
  assert.deepEqual([all.shown, all.error, all.got?.notes], [true, undefined, []], 'every picture there: nothing to say');

  for (const [file, note] of KINDS) {
    for (const [how, fail] of [
      ['the lookup is rejected', async (): Promise<Blob> => Promise.reject(new Error('gone'))],
      ['its bytes cannot be read', async (): Promise<Blob> => unreadable()],
    ] as const) {
      const r = await load((p) => (p === file ? fail() : Promise.resolve(picture(p))));
      assert.deepEqual([r.shown, r.error], [true, undefined], `${file}: ${how}`);
      assert.deepEqual(r.got?.notes, [note], `${file}: ${how}`);
    }
  }
  const none = await load(async () => Promise.reject(new Error('gone')));
  assert.equal(none.shown, true, 'no picture can be read');
  assert.deepEqual([...(none.got?.notes ?? [])].sort(), KINDS.map(([, n]) => n).sort());
  assert.deepEqual([none.got?.backgrounds.length, none.got?.dmx.size, none.got?.items[0].image?.pixels], [0, 0, null]);
});

test('a picture many models and objects name is read and decoded once, and they share what it becomes', async (t) => {
  const g = globalThis as { createImageBitmap?: unknown };
  let decoded = 0;
  g.createImageBitmap = async () => ({ width: 2, height: 2, n: ++decoded, close: () => undefined });
  t.after(() => delete g.createImageBitmap);

  // Two of each kind, all on one file, the Images in each way one is drawn.
  const again = (s: Shape, attrs: Record<string, string>): Shape => ({ ...s, attrs: s.attrs.map(([k, v]) => [k, attrs[k] ?? v]) });
  const one = (s: Shape): Shape => ({
    ...again(s, { Image: 'flake.png', CustomBkgImage: 'flake.png' }),
    children: s.children?.map((c) => c.replace(/base\.png|arm\.png/, 'flake.png')),
  });
  const [pic, star, wag] = SHAPES.map(([, s]) => one(s));
  const rgb: Shape = { ...pic, stringType: 'RGB Nodes', channels: 3 };
  const shapes: [string, Shape][] = [
    ['Pic 1', pic],
    ['Pic 2', pic],
    ['Pic White', again(pic, { WhiteAsAlpha: 'True' })],
    ['Pic RGB 1', rgb],
    ['Pic RGB 2', rgb],
    ['Twirl 1', star],
    ['Twirl 2', star],
    ['Wag 1', wag],
    ['Wag 2', wag],
  ];
  const xml = layoutXml(shapes).replace(/poster\.png|hill\.png/g, 'flake.png');
  assert.equal(xml.match(/flake\.png/g)?.length, 13);
  const file = picture('flake.png');
  const r = await load(async (p) => (p === 'flake.png' ? file : undefined), xml);
  assert.deepEqual([r.shown, r.got?.notes], [true, []]);
  assert.equal(decoded, 1);

  const got = r.got!;
  const texture = got.backgrounds[0].image;
  assert.deepEqual([...got.backgrounds.map((b) => b.image === texture), ...[...got.dmx.values()].map((v) => v === texture)], [true, true, true]);
  assert.deepEqual(got.steps.solid.filter((s) => s.kind === 'texture').map((s) => s.image === texture), [true, true]);
  // In name order: Pic 1, Pic 2, Pic RGB 1, Pic RGB 2, Pic White.
  const bytes = got.items.map((it) => it.image?.pixels);
  assert.equal(bytes[0]?.base, bytes[1]?.base, 'the same picture drawn the same way');
  assert.equal(bytes[2]?.base, bytes[3]?.base);
  assert.equal(bytes[2]?.overlay, bytes[3]?.overlay);
  assert.equal(new Set(bytes.map((b) => b?.base)).size, 3, 'as it is, in the node colour, and White As Alpha');
  assert.deepEqual(bytes.map((b) => b?.base[0]), [200, 200, 66, 66, 200], 'one is not worked out from another');
  assert.deepEqual(bytes.map((b) => b?.base[3]), [255, 255, 255, 255, 200]);
});

test('a DMX mesh\'s texture is the picture the rest of the show has of that file, and a mesh that cannot be read is left out with a note', async (t) => {
  const g = globalThis as { createImageBitmap?: unknown };
  let decoded = 0;
  g.createImageBitmap = async () => ({ width: 2, height: 2, n: ++decoded, close: () => undefined });
  t.after(() => delete g.createImageBitmap);

  const servo = withAttrs(dmxServo3dShape([0, 100, 0], 1), []);
  const spin: Shape = { ...servo, children: servo.children?.map((c) => c.replace(/ObjFile="[^"]*"/, 'ObjFile="lamp.obj"')) };
  const [, star] = SHAPES[1];
  const xml = layoutXml([['Star', star], ['Spin', spin]]).replace(/bkg\.png|poster\.png|hill\.png/g, 'flake.png');
  const flake = picture('flake.png');
  const files: Record<string, Blob> = {
    'flake.png': flake,
    'lamp.obj': new Blob(['mtllib lamp.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvn 0 0 1\nusemtl Paint\nf 1//1 2//1 3//1\n']),
    'lamp.mtl': new Blob(['newmtl Paint\nKd 1 1 1\nmap_Kd flake.png\n']),
  };
  const r = await load(async (p) => files[p], xml);
  assert.deepEqual([r.shown, r.error, r.got?.notes], [true, undefined, []]);
  assert.equal(decoded, 1);
  const batch = r.got!.dmxMeshes.batches.get('lamp.obj');
  assert.ok(batch?.materials?.[0].texture && batch.materials[0].texture === r.got!.backgrounds[0].image);

  const gone = await load((p) => (p === 'lamp.obj' ? Promise.reject(new Error('gone')) : Promise.resolve(files[p])), xml);
  assert.deepEqual([gone.shown, gone.error], [true, undefined]);
  assert.deepEqual(gone.got?.notes, ['DMX model "Spin": lamp.obj could not be read (gone); that mesh is not drawn.']);
});

test('a show\'s bitmaps are freed with it, and one read in passing at once', async () => {
  const open = new Set<number>();
  let next = 0;
  const decode = async (): Promise<ImageBitmap> => {
    const n = ++next;
    open.add(n);
    return { width: 1, height: 1, close: () => open.delete(n) } as unknown as ImageBitmap;
  };
  const [a, b] = [picture('a'), picture('b')];
  const files = new ShowPictures(async (p) => (p === 'a' ? a : b), decode);
  assert.equal(await files.file('b'), b);
  const kept = await files.bitmap(a);
  assert.equal(await files.bitmap(a), kept);
  assert.equal(await files.read(b, (x) => x.width), 1);
  assert.deepEqual([...open], [1], 'b was only read');
  assert.equal(await files.read(a, (x) => x === kept), true, 'a kept one is read as it is');
  await assert.rejects(files.read(b, () => { throw new Error('no context'); }), /no context/);
  assert.deepEqual([...open], [1]);
  const late = files.bitmap(b); // still being decoded when the show goes
  files.close();
  await late;
  await Promise.resolve();
  assert.deepEqual([...open], []);
});
