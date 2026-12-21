// The pictures a show names, as Player.load reads them: an Image model's, a
// Custom model's background, an Image view object's, a Terrain's and a DMX
// servo's. One that cannot be read is a missing one with a note, and never
// stops the show.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { customShape, dmxServoShape, imageShape, modelXml, rgbeffectsXml, starPath } from '../src/core/show-writer.ts';
import type { Shape } from '../src/core/show-writer.ts';
import { openFseq } from '../src/core/fseq.ts';
import { Player } from '../src/web/player.ts';
import type { BackgroundQuad, SceneTextureStep } from '../src/web/renderer.ts';
import type { SurfaceItem } from '../src/web/render/surfaces.ts';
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

function layoutXml(): string {
  let next = 1;
  const models = SHAPES.flatMap(([name, shape]) => {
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
}

// Player.load with no canvas or renderer (as test/load-race.test.ts): start()
// is the moment the show goes on screen, and keeps what it was given.
async function load(resolve: FileResolver): Promise<{ shown: boolean; error?: string; got?: Started }> {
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
    rendererImpl: { readImagePixels: (b: { width: number; height: number }) => ({ width: b.width, height: b.height, rgba: new Uint8Array(b.width * b.height * 4).fill(200) }) },
    start: (_label: string, _f: unknown, _s: unknown, scene: { steps: Started['steps'] }, items: SurfaceItem[], backgrounds: BackgroundQuad[], dmx: Map<string, unknown>, ...rest: unknown[]) => {
      const [, , , notes] = rest; // after the timing tracks, the clock and the song
      got = { notes: notes as string[], steps: scene.steps, items, backgrounds, dmx };
    },
  });
  const inputs: ShowInputs = {
    sequence: { name: 'a.fseq', size: 1 },
    fseq: await openFseq(memoryAccess(buildV2({ channelCount: 64, frames: makeFrames(4, 64) }).bytes), zstdBlockDecoder),
    rgbeffects: new Blob([layoutXml()]),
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
