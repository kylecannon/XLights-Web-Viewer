// The model-type gallery (e2e/gallery.ts): each drawn model type, alone in its
// own made-up show, opened through Choose files and drawn in the xLights look
// from the saved camera, against its baseline in
// e2e/__screenshots__/<platform>/<renderer>/gallery-<type>.png (renderer:
// chromium or chrome, e2e/browsers.ts). The entries marked cinematic are also
// drawn in the Cinematic look, against gallery-cinematic-<type>.png.
//
// The tolerance passes the few pixels a GPU may draw differently from run to
// run and fails a light out of place. Measured in Google Chrome 159 (the
// chromium project's fallback) on an M1 Max, which drew the darwin
// baselines, with nodes coloured by golden-ratio hue steps (e2e/shows.ts):
// 21 runs of the gallery differed from their baselines in 0 pixels; two
// neighbouring Custom lights swapped differed in 41, one Matrix strand drawn
// in reverse in 296, and every other strand reversed in 3,385. Lights are
// PixelSize 8.
//
// COLOUR_THRESHOLD is how far a pixel may be from the baseline's before it
// counts as different. At 0.01 a grey counts from 3 of 255 off; at
// Playwright's own 0.2 it counts from 53, and lights, meshes and pictures
// all drawn at 0.8 of their brightness passed. At 0.01, each of the three
// drawn at 0.85 fails the baselines that show it, and runs of the unchanged
// viewer still pass.

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { chooseFiles, expect, playerState, test, waitReady } from './helpers.ts';
import { CONTROLLER_SLUG, CONTROLLER_SLUG_2D, GALLERY, GALLERY_CAMERA, GALLERY_STEP_MS, gallerySlug, SCENE_CAMERA, SCENE_SLUG } from './gallery.ts';
import { GALLERY_DIR } from './paths.ts';

const MAX_DIFF_PIXELS = 10;
const COLOUR_THRESHOLD = 0.01;
const HIDE_UI = path.join(import.meta.dirname, 'screenshot.css');

// Opens a type's show of models models and switches to a look, paused on its
// saved camera, at seconds into the sequence when given.
async function openIn(page: Page, type: string, models: number, button: string, look: string, seconds?: number): Promise<void> {
  const dir = path.join(GALLERY_DIR, gallerySlug(type));
  await page.goto('/');
  await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await waitReady(page);
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText(`Models ${models}`);
  expect((await playerState(page)).skipped).toEqual([]);
  await expect(page.getByRole('button', { name: `Camera: ${GALLERY_CAMERA}` })).toBeVisible();

  await page.getByRole('button', { name: button, exact: true }).click();
  await expect.poll(async () => (await playerState(page)).look).toBe(look);
  expect((await playerState(page)).playing).toBe(false);
  if (seconds !== undefined) {
    type Seek = { __xlwv: { player: { seek(s: number): void }; live(): { frame: number } } };
    await page.evaluate((s) => (window as unknown as Seek).__xlwv.player.seek(s), seconds);
    // The frame at that time is on screen: the player draws it in the tick that shows it.
    const frame = Math.round((seconds * 1000) / GALLERY_STEP_MS);
    await expect.poll(() => page.evaluate(() => (window as unknown as Seek).__xlwv.live().frame)).toBe(frame);
  }
}

for (const { type, more, cinematic, seconds } of GALLERY) {
  const models = 1 + (more?.().length ?? 0);
  test(`gallery ${type}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the baselines are drawn in Chromium');
    await openIn(page, type, models, 'xLights', 'faithful', seconds);
    await expect(page).toHaveScreenshot(`gallery-${gallerySlug(type)}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: COLOUR_THRESHOLD, stylePath: HIDE_UI });
  });

  // The DMX shapes reach the Cinematic look by their own path
  // (src/web/renderer.ts CinematicScene shapes), so it gets baselines too.
  if (cinematic === true) {
    test(`gallery cinematic ${type}`, async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'the baselines are drawn in Chromium');
      await openIn(page, type, models, 'Cinematic', 'cinematic', seconds);
      await expect(page).toHaveScreenshot(`gallery-cinematic-${gallerySlug(type)}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: COLOUR_THRESHOLD, stylePath: HIDE_UI });
    });
  }
}

// The Controller view objects (e2e/gallery.ts CONTROLLER_OBJECTS): in 3D
// xLights' enclosure mesh with its status LED and the label, in both looks;
// in 2D the flat footprint, drawn after the lights' solid program so a box
// covers the lights under it, and in Cinematic with its lamp and label on
// it (drawn in its plane, depth LEQUAL). The 3D Cinematic ground lies under
// the lights and not under the boxes, so it buries the part of each that
// hangs below them. The one shown only in xLights' layout tab is not drawn,
// and nothing is noted.
for (const [slug, is3d] of [
  [CONTROLLER_SLUG, true],
  [CONTROLLER_SLUG_2D, false],
] as const) {
  test(`gallery ${slug}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the baselines are drawn in Chromium');
    const dir = path.join(GALLERY_DIR, slug);
    await page.goto('/');
    await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
    await waitReady(page);
    expect((await playerState(page)).skipped).toEqual([]);
    const report = await page.evaluate(() => (window as unknown as { __xlwv: { state(): { report?: { summary: string[]; notes: string[] } } } }).__xlwv.state().report);
    expect(report?.summary[1]).toMatch(/, 0 meshes, 2 other view objects$/);
    expect(report?.notes.filter((n) => /controller/i.test(n))).toEqual([]);
    if (is3d) {
      expect(report?.notes).toEqual([]);
      await expect(page.getByRole('button', { name: `Camera: ${GALLERY_CAMERA}` })).toBeVisible();
    }

    await page.getByRole('button', { name: 'xLights', exact: true }).click();
    await expect.poll(async () => (await playerState(page)).look).toBe('faithful');
    await expect(page).toHaveScreenshot(`gallery-${slug}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: COLOUR_THRESHOLD, stylePath: HIDE_UI });
    await page.getByRole('button', { name: 'Cinematic', exact: true }).click();
    await expect.poll(async () => (await playerState(page)).look).toBe('cinematic');
    await page.evaluate(() => (window as unknown as { __xlwv: { player: { setScene(c: { timeOfDay: number }): void } } }).__xlwv.player.setScene({ timeOfDay: 1 }));
    await expect(page).toHaveScreenshot(`gallery-${slug}-cinematic.png`, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: COLOUR_THRESHOLD, stylePath: HIDE_UI });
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
  await expect(page).toHaveScreenshot(`gallery-${SCENE_SLUG}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: COLOUR_THRESHOLD, stylePath: HIDE_UI });

  // At night the objects are lit only by the show's lights, as a house mesh
  // is; by day the sun lights them all, so the shot shows every one drawn.
  await page.getByRole('button', { name: 'Cinematic', exact: true }).click();
  await expect.poll(async () => (await playerState(page)).look).toBe('cinematic');
  await page.evaluate(() => (window as unknown as { __xlwv: { player: { setScene(c: { timeOfDay: number }): void } } }).__xlwv.player.setScene({ timeOfDay: 1 }));
  await expect(page).toHaveScreenshot(`gallery-${SCENE_SLUG}-cinematic.png`, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: COLOUR_THRESHOLD, stylePath: HIDE_UI });
});
