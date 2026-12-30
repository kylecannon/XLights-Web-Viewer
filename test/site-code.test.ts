// The script that fetches the site's own meshes and fonts (src/web/site-code.ts)
// when it cannot be had: a tab opened before a deploy, which takes the old
// scripts away, or a connection that has gone. A show's own mesh files are
// drawn all the same, and what does need it says to reload the page. A Node
// module hook stands in for the server's answer to the import. The page asking
// for the script early is in e2e/preview.spec.ts.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';

import { openFseq } from '../src/core/fseq.ts';
import { dmxMovingHeadAdvShape, dmxSkullShape, modelXml, rgbeffectsXml } from '../src/core/show-writer.ts';
import type { Shape } from '../src/core/show-writer.ts';
import { forgetDownloads } from '../src/web/download.ts';
import { Player } from '../src/web/player.ts';
import { zstdBlockDecoder } from '../src/web/zstd.ts';
import { buildV2, memoryAccess } from './fixtures/make.ts';

const SCRIPT = 'http://localhost/assets/site-parts-abcdefgh.js';
// What the browser's cache and the server have for the script.
let cached = false;
let served = false;
let asked: string[] = [];

registerHooks({
  resolve(specifier, context, next) {
    if (/site-parts\.ts$/.test(specifier) && !cached) throw new TypeError(`Failed to fetch dynamically imported module: ${SCRIPT}`);
    return next(specifier, context);
  },
});

Object.assign(globalThis, {
  ResizeObserver: class {
    observe(): void {}
    disconnect(): void {}
  },
  requestAnimationFrame: () => 1,
  cancelAnimationFrame: () => undefined,
  document: { hidden: false, visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined },
  createImageBitmap: async () => ({ width: 4, height: 4, close: () => undefined }),
  fetch: async (url: URL | string, init?: RequestInit) => {
    if (String(url) === SCRIPT) {
      asked.push(`script ${init?.cache}`);
      cached ||= served;
      return new Response('', { status: served ? 200 : 404 });
    }
    asked.push(new URL(url).pathname.split('/').pop()!);
    return new Response(readFileSync(new URL(url)));
  },
});

beforeEach(() => {
  forgetDownloads();
  cached = served = false;
  asked = [];
});

const OWN = 'v -9 -9 -9\nv 9 -9 9\nv 0 9 0\nvn 0 0 1\nf 1//1 2//1 3//1\n';
const parts = ['BaseMesh', 'YokeMesh', 'HeadMesh'];
const own: Shape = { ...dmxMovingHeadAdvShape([0, 60, 0], 8), children: parts.map((p) => `<${p} ObjFile="C:\\Show\\porch-${p}.obj"/>`) };

// Opens a show of these models, and says what it draws and notes.
async function open(shapes: Record<string, Shape>): Promise<{ drawn: string[]; notes: readonly string[] | undefined }> {
  const canvas = {
    clientWidth: 800,
    clientHeight: 600,
    width: 800,
    height: 600,
    style: {},
    getContext: () => ({ isContextLost: () => true }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  };
  const p = new Player(canvas as unknown as HTMLCanvasElement);
  let next = 1;
  const models = Object.entries(shapes).flatMap(([name, shape]) => {
    const at = next;
    next += shape.channels;
    return modelXml({ shape, name, xlId: `x-${name}`, pixelSize: 2, startChannel: String(at) });
  });
  const frame = new Uint8Array(64);
  const shown = await p.load({
    sequence: { name: 'Porch.fseq', size: 1 },
    fseq: await openFseq(memoryAccess(buildV2({ channelCount: 64, frames: [frame, frame] }).bytes), zstdBlockDecoder),
    rgbeffects: new Blob([rgbeffectsXml({ models }).replace('<xrgb>', '<xrgb><settings><LayoutMode3D value="1"/></settings>')]),
    networks: new Blob(['<Networks/>']),
    label: 'Porch',
    resolve: async (file) => (file.startsWith('porch-') ? new Blob([OWN]) : undefined),
  });
  assert.equal(shown, true, p.getState().message);
  const drawn = [...(p.renderer as unknown as { dmxMeshes: Map<string, unknown> }).dmxMeshes.keys()].map((f) => f.split(/[\\/]/).pop()!);
  const notes = p.getState().report?.notes;
  p.dispose();
  return { drawn: drawn.sort(), notes };
}

const OWN_FILES = parts.map((p) => `porch-${p}.obj`).sort();
const RELOAD = 'a part of this page could not be downloaded; reload the page';

test('a show\'s own mesh files are drawn with the script gone, and nothing is asked for', async () => {
  assert.deepEqual(await open({ Porch: own }), { drawn: OWN_FILES, notes: [] });
  assert.deepEqual(asked, []);
});

test('with the script gone, only xLights\' own meshes are missing, and their notes say to reload the page', async () => {
  const { drawn, notes } = await open({ Porch: own, Singer: dmxSkullShape([0, 200, 0], 40) });
  assert.deepEqual(drawn, OWN_FILES);
  assert.deepEqual(notes, ['SkullHead', 'SkullJaw', 'Eyeball'].map((f) => `DMX model "Singer": ${f}.obj could not be read (${RELOAD}); that mesh is not drawn.`));
  // Asked of the server, past a 404 the browser may have kept.
  assert.ok(asked.length > 0 && asked.every((a) => a === 'script reload'), asked.join());
});

test('a script that answered 404 once, which the browser keeps, is asked of the server and used', async () => {
  served = true;
  assert.deepEqual((await open({ Lamp: dmxMovingHeadAdvShape([0, 60, 0], 8) })).notes, []);
  assert.equal(asked[0], 'script reload');
  assert.deepEqual(asked.slice(1).sort(), ['MovingHead.mesh', 'MovingHeadBase.mesh', 'MovingHeadYoke.mesh']);
});
