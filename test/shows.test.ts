// The made-up shows in test/shows, which are also there to open by hand
// (docs/development.md "Shows to open"). e2e/preview.spec.ts opens them in the
// built page and e2e/drawing.spec.ts compares how they look; here every light
// has to read its own colour out of the sequence.
//
// The colours in "Port counts" were put on the channels xLights' own code gives
// each model (the oracle's dump of this layout), so a model the viewer starts
// anywhere else comes out dark or in another model's colour. Those in "String
// starts" are where the layout's String1 to String3 say.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { openFseq } from '../src/core/fseq.ts';
import { nodeChannel } from '../src/core/geometry/types.ts';
import type { Layout } from '../src/core/layout.ts';
import { frameAt, loadShowLayout } from '../src/core/show.ts';
import { nodeDecoder } from '../src/node/decoder.ts';
import { openFileAccess } from '../src/node/file.ts';

const SHOWS = path.join(import.meta.dirname, 'shows');
const LIT = 16; // seconds: from 0:15 on every light of the two channel shows stays lit

// xLights writes the song's path into a sequence's header, and packs the whole
// layout and the controllers into the file, where a search for names cannot
// see them. The repository is public, so a sequence in it has one header, the
// name of what wrote it. The viewer saves a prop's settings in the folder as
// a file of its own, which would change what the browser tests draw.
test('a show here is its layout, its controllers and a sequence that carries nothing but lights', () => {
  const inside = (dir: string): string[] => fs.readdirSync(dir).filter((f) => f !== '.DS_Store').sort(); // the Finder's own
  const shows = inside(SHOWS);
  assert.deepEqual(shows, ['damaged', 'port-counts', 'string-starts']);
  for (const show of shows) {
    const files = inside(path.join(SHOWS, show));
    const [sequence] = files.filter((f) => f.endsWith('.fseq'));
    assert.deepEqual(files, [sequence, 'xlights_networks.xml', 'xlights_rgbeffects.xml'], show);
    const bytes = fs.readFileSync(path.join(SHOWS, show, sequence));
    const headers = bytes.subarray(bytes.readUInt16LE(8), bytes.readUInt16LE(4));
    assert.equal(headers.toString('latin1'), '\x17\0spxlights-web-viewer\0\0', `${sequence}: its variable headers`);
  }
});

// The layout of a show, and each drawn model's colours at a time, in string
// order with repeats in a row left out.
async function open(show: string, seconds: number): Promise<{ layout: Layout; colours: Record<string, string[]> }> {
  const dir = path.join(SHOWS, show);
  const read = (f: string): string => fs.readFileSync(path.join(dir, f), 'utf8');
  const layout = loadShowLayout(read('xlights_rgbeffects.xml'), read('xlights_networks.xml'));
  const file = await openFileAccess(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.fseq'))!));
  try {
    const { info, readFrame, storedOffset } = await openFseq(file, nodeDecoder);
    const frame = await readFrame(frameAt(seconds, info.stepMs, info.frameCount));
    const colours: Record<string, string[]> = {};
    for (const m of layout.models) {
      const all = m.built.nodes.map((n) => {
        const at = storedOffset(nodeChannel(m.startChannel, n));
        return [...frame.subarray(at, at + 3)].join(' ');
      });
      colours[m.name] = all.filter((c, i) => c !== all[i - 1]);
    }
    return { layout, colours };
  } finally {
    await file.close();
  }
}

test('Port counts: every model is one colour, on the channels xLights gives it', async () => {
  const { layout, colours } = await open('port-counts', LIT);
  assert.deepEqual(layout.skipped, []);
  assert.deepEqual(colours, {
    'Eave Pair': ['255 30 30'],
    'Eave Next': ['255 170 20'],
    'Gutter Pair': ['30 255 30'],
    'Rail Last': ['40 70 255'],
    'Side Tree': ['255 255 255'],
  });
});

test('String starts: each string of the grid is its own colour, and the rail follows the last', async () => {
  const { layout, colours } = await open('string-starts', LIT);
  assert.deepEqual(layout.skipped, []);
  assert.deepEqual(colours, {
    'Porch Grid': ['255 30 30', '30 255 30', '40 70 255'],
    'Porch Rail': ['255 255 255'],
  });
});

test('Damaged layout: the two good rows are drawn, and the two damaged props are named with what is wrong', async () => {
  const { layout, colours } = await open('damaged', 0);
  assert.deepEqual(Object.keys(colours), ['Gutter', 'Railing']);
  assert.deepEqual([...new Set(colours.Gutter)].sort(), ['0 0 0', '255 0 0']);
  assert.deepEqual([...new Set(colours.Railing)].sort(), ['0 0 0', '0 255 0']);
  const why = Object.fromEntries(layout.skipped.map((s) => [s.name, s.reason]));
  assert.deepEqual(Object.keys(why), ['Arches gone wrong', 'Sign gone wrong']);
  assert.match(why['Arches gone wrong'], /2000000007/);
  assert.match(why['Sign gone wrong'], /300000007/);
});
