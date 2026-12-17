// The model-type gallery (e2e/gallery.ts): each drawn model type, alone in its
// own made-up show, opened through Choose files and drawn in the xLights look
// from the saved camera, against its baseline in
// e2e/__screenshots__/<platform>/<renderer>/gallery-<type>.png (renderer:
// chromium or chrome, e2e/browsers.ts).
//
// The tolerance passes the few pixels a GPU may draw differently from run to
// run and fails a light out of place. Measured in Google Chrome 159 (the
// chromium project's fallback) on an M1 Max, which drew the darwin
// baselines, with nodes coloured by golden-ratio hue steps (e2e/shows.ts):
// 21 runs of the gallery differed from their baselines in 0 pixels; two
// neighbouring Custom lights swapped differed in 41, one Matrix strand drawn
// in reverse in 296, and every other strand reversed in 3,385, each past
// Playwright's per-pixel colour threshold (0.2). Lights are PixelSize 8.

import fs from 'node:fs';
import path from 'node:path';
import { chooseFiles, expect, playerState, test, waitReady } from './helpers.ts';
import { GALLERY, GALLERY_CAMERA, gallerySlug, SCENE_CAMERA, SCENE_SLUG } from './gallery.ts';
import { GALLERY_DIR } from './paths.ts';

const MAX_DIFF_PIXELS = 10;
const HIDE_UI = path.join(import.meta.dirname, 'screenshot.css');

for (const { type, more } of GALLERY) {
  const models = 1 + (more?.().length ?? 0);
  test(`gallery ${type}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the baselines are drawn in Chromium');
    const dir = path.join(GALLERY_DIR, gallerySlug(type));
    await page.goto('/');
    await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
    await waitReady(page);
    await expect(page.getByRole('button', { name: /^Models/ })).toHaveText(`Models ${models}`);
    expect((await playerState(page)).skipped).toEqual([]);
    await expect(page.getByRole('button', { name: `Camera: ${GALLERY_CAMERA}` })).toBeVisible();

    await page.getByRole('button', { name: 'xLights', exact: true }).click();
    await expect.poll(async () => (await playerState(page)).look).toBe('faithful');
    expect((await playerState(page)).playing).toBe(false);

    await expect(page).toHaveScreenshot(`gallery-${gallerySlug(type)}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, stylePath: HIDE_UI });
  });
}

// The view objects besides meshes (e2e/gallery.ts SCENE_VIEW_OBJECTS), in
// both looks: the xLights look as xLights draws them, the cinematic look with
// the pictures as lit surfaces and the lines dimmed (docs/compatibility.md).
test('gallery view objects', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the baselines are drawn in Chromium');
  const dir = path.join(GALLERY_DIR, SCENE_SLUG);
  await page.goto('/');
  await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await waitReady(page);
  const state = await playerState(page);
  expect(state.skipped).toEqual([]);
  // Every object drawn, its picture found by name and decoded: nothing noted.
  const report = await page.evaluate(() => (window as unknown as { __xlwv: { state(): { report?: { summary: string[]; notes: string[] } } } }).__xlwv.state().report);
  expect(report?.summary[1]).toMatch(/, 1 mesh, 6 other view objects$/);
  expect(report?.notes).toEqual([]);
  await expect(page.getByRole('button', { name: `Camera: ${SCENE_CAMERA}` })).toBeVisible();

  await page.getByRole('button', { name: 'xLights', exact: true }).click();
  await expect.poll(async () => (await playerState(page)).look).toBe('faithful');
  await expect(page).toHaveScreenshot(`gallery-${SCENE_SLUG}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, stylePath: HIDE_UI });

  // At night the objects are lit only by the show's lights, as a house mesh
  // is; by day the sun lights them all, so the shot shows every one drawn.
  await page.getByRole('button', { name: 'Cinematic', exact: true }).click();
  await expect.poll(async () => (await playerState(page)).look).toBe('cinematic');
  await page.evaluate(() => (window as unknown as { __xlwv: { player: { setScene(c: { timeOfDay: number }): void } } }).__xlwv.player.setScene({ timeOfDay: 1 }));
  await expect(page).toHaveScreenshot(`gallery-${SCENE_SLUG}-cinematic.png`, { maxDiffPixels: MAX_DIFF_PIXELS, stylePath: HIDE_UI });
});
