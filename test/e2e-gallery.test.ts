// The browser tests' model-type gallery (e2e/gallery.ts) keeps up with the
// model builders (src/core/geometry BUILDERS): every builder draws at least one
// gallery entry, so a type the viewer learns to draw gets a screenshot
// baseline, and every entry is a type the viewer draws. The shows
// e2e/shows.ts writes for them load with nothing to note.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILDERS } from '../src/core/geometry/index.ts';
import { networkControllers } from '../src/core/layout.ts';
import type { ControllerInfo } from '../src/core/layout.ts';
import { loadShowLayout, showControllers } from '../src/core/show.ts';
import { parseXml } from '../src/core/xml.ts';
import { GALLERY, gallerySlug } from '../e2e/gallery.ts';
import { SCENES } from '../e2e/drawing.ts';
import { writeControllerShow, writeGalleryShow, writeSceneShow, writeViewObjectShow } from '../e2e/shows.ts';

test('every model builder has an entry in the e2e gallery', () => {
  const covered = new Set<unknown>();
  for (const g of GALLERY) {
    const displayAs = g.shape().displayAs;
    const builder = BUILDERS[displayAs];
    assert.ok(builder, `gallery ${g.type}: DisplayAs "${displayAs}" has no builder`);
    covered.add(builder);
  }
  const missing = Object.entries(BUILDERS)
    .filter(([, b]) => !covered.has(b))
    .map(([key]) => key);
  assert.deepEqual(missing, [], `add a line to GALLERY in e2e/gallery.ts for: ${missing.join(', ')}`);
});

test('the e2e gallery names each type once', () => {
  const slugs = GALLERY.map((g) => gallerySlug(g.type));
  assert.equal(new Set(slugs).size, slugs.length);
});

// Every show e2e/shows.ts writes, as xLights lays it out on opening
// (ReworkStartChannel): nothing to note, and the controllers the size the
// networks file gives them, so Send to lights plans every channel.
test('the e2e gallery and drawing shows: no notes, and the controllers keep their size', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-shows-'));
  const outputs = (cs: ControllerInfo[]): string[] => cs.flatMap((c) => c.outputs.map((o) => `${c.name} ${o.type} ${o.start1}+${o.channels}`));
  try {
    const shows: [string, (dir: string) => unknown][] = [
      ...GALLERY.map((g) => [g.type, (dir: string) => writeGalleryShow(g.type, dir)] as [string, (dir: string) => unknown]),
      ...SCENES.map((s) => [s.name, (dir: string) => writeSceneShow(s.name, dir)] as [string, (dir: string) => unknown]),
      ['view objects', (dir: string) => writeViewObjectShow(dir)],
      ['controller objects', (dir: string) => writeControllerShow(dir, true)],
      ['controller objects 2D', (dir: string) => writeControllerShow(dir, false)],
    ];
    for (const [i, [name, write]] of shows.entries()) {
      const dir = path.join(root, String(i));
      write(dir);
      const rgbeffects = fs.readFileSync(path.join(dir, 'xlights_rgbeffects.xml'), 'utf8');
      const networks = fs.readFileSync(path.join(dir, 'xlights_networks.xml'), 'utf8');
      assert.deepEqual(loadShowLayout(rgbeffects, networks).notes, [], name);
      const saved = networkControllers(parseXml(networks));
      assert.deepEqual(outputs(showControllers(rgbeffects, networks)), outputs(saved), name);
      assert.ok(saved[0].outputs[0].channels > 1, `${name}: the controller holds the show`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
