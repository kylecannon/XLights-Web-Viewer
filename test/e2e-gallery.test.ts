// The browser tests' model-type gallery (e2e/gallery.ts) keeps up with the
// model builders (src/core/geometry BUILDERS): every builder draws at least one
// gallery entry, so a type the viewer learns to draw gets a screenshot
// baseline, and every entry is a type the viewer draws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILDERS } from '../src/core/geometry/index.ts';
import { GALLERY, gallerySlug } from '../e2e/gallery.ts';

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
