// tools/demo-show.ts: the demo show as a folder xLights opens. xLights drops an
// .fseq whose channels or frames are not the ones it expects, and a render
// blanks a sequence with no effects, so both are held here.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadShowLayout } from '../src/core/show.ts';
import { child, children, parseXml } from '../src/core/xml.ts';
import { CHANNEL_COUNT, FSEQ_PLAN } from '../src/web/demo/plan.ts';
import type { Made } from '../src/web/demo/plan.ts';
import { FRAMES, STEP_MS } from '../src/web/demo/song.ts';
import { yardFiles } from '../src/web/demo/yard.ts';
import { LIGHTS_FILE, writeDemoShow } from '../tools/demo-show.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-demo-show-'));
after(() => fs.rmSync(root, { recursive: true }));

// The yard as it is, with blocks of one byte: rendering them takes 14 seconds.
const cheap = (aspect: number, _signal: AbortSignal, onBlock: () => void): Promise<Made> =>
  Promise.resolve({
    blocks: FSEQ_PLAN.blocks.map((_, k) => {
      onBlock();
      return Uint8Array.of(k & 255);
    }),
    yard: yardFiles(aspect),
    extents: [],
    pictures: [],
  });

test('the demo show for xLights: its lights are kept on opening and come back after a render', async () => {
  const dir = path.join(root, 'A & B');
  await writeDemoShow(dir, cheap);
  const read = (name: string): Buffer => fs.readFileSync(path.join(dir, name));
  const fseq = read('Demo show.fseq');
  const networks = read('xlights_networks.xml').toString();
  const xsq = parseXml(read('Demo show.xsq').toString());
  const head = child(xsq, 'head');
  assert.ok(head);

  assert.equal(fseq.readUInt32LE(10), CHANNEL_COUNT);
  assert.equal(CHANNEL_COUNT % 4, 0, 'xLights rounds what it expects up to 4');
  assert.match(networks, new RegExp(` MaxChannels="${CHANNEL_COUNT}"`));
  assert.equal(fseq.readUInt32LE(14), FRAMES);
  assert.equal(Number(child(head, 'sequenceDuration')?.text), (FRAMES * STEP_MS) / 1000);
  assert.ok(fs.existsSync(path.join(dir, child(head, 'mediaFile')?.text ?? '')), 'the song, by its name in the folder');

  const layers = children(child(xsq, 'DataLayers')!, 'DataLayer').map((l) => l.attrs);
  assert.deepEqual(layers.map((l) => l.name), ['Nutcracker', 'Demo lights'], 'the lights under the effects');
  assert.equal(layers[0].data, '<rendered: erase-mode>');
  assert.equal(layers[1].data, path.join(dir, LIGHTS_FILE));
  assert.deepEqual([layers[1].num_channels, layers[1].num_frames], [String(CHANNEL_COUNT), String(FRAMES)]);
  assert.ok(read(LIGHTS_FILE).equals(fseq));
});

test('the demo show for xLights opens on the whole yard, and the viewer still draws all of it', async () => {
  const dir = path.join(root, 'yard');
  await writeDemoShow(dir, cheap);
  const text = fs.readFileSync(path.join(dir, 'xlights_rgbeffects.xml'), 'utf8');
  const views = child(parseXml(text), 'Viewpoints')!;
  const { name, ...first } = child(views, 'DefaultCamera3D')!.attrs;
  assert.equal(name, 'DEFAULT3D');
  const { name: yard, ...same } = children(views, 'Camera')[0].attrs;
  assert.equal(yard, 'Yard');
  assert.deepEqual(first, same);
  const layout = loadShowLayout(text, fs.readFileSync(path.join(dir, 'xlights_networks.xml'), 'utf8'));
  assert.deepEqual(layout.skipped, []);
});

test('a folder that holds something already is left as it is', async () => {
  const dir = path.join(root, 'mine');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'xlights_rgbeffects.xml'), 'saved by xLights');
  await assert.rejects(writeDemoShow(dir, cheap), /is not empty/);
  assert.deepEqual(fs.readdirSync(dir), ['xlights_rgbeffects.xml']);
  assert.equal(fs.readFileSync(path.join(dir, 'xlights_rgbeffects.xml'), 'utf8'), 'saved by xLights');
});
