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
// in reverse in 296, and every other strand reversed in 3,385, each past
// Playwright's per-pixel colour threshold (0.2). Lights are PixelSize 8.

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { chooseFiles, expect, playerState, test, waitReady } from './helpers.ts';
import { GALLERY, GALLERY_CAMERA, gallerySlug } from './gallery.ts';
import { GALLERY_DIR } from './paths.ts';

const MAX_DIFF_PIXELS = 10;
const HIDE_UI = path.join(import.meta.dirname, 'screenshot.css');

// Opens a type's show and switches to a look, paused on its saved camera.
async function openIn(page: Page, type: string, button: string, look: string): Promise<void> {
  const dir = path.join(GALLERY_DIR, gallerySlug(type));
  await page.goto('/');
  await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await waitReady(page);
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText('Models 1');
  expect((await playerState(page)).skipped).toEqual([]);
  await expect(page.getByRole('button', { name: `Camera: ${GALLERY_CAMERA}` })).toBeVisible();

  await page.getByRole('button', { name: button, exact: true }).click();
  await expect.poll(async () => (await playerState(page)).look).toBe(look);
  expect((await playerState(page)).playing).toBe(false);
}

for (const { type, cinematic } of GALLERY) {
  test(`gallery ${type}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the baselines are drawn in Chromium');
    await openIn(page, type, 'xLights', 'faithful');
    await expect(page).toHaveScreenshot(`gallery-${gallerySlug(type)}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, stylePath: HIDE_UI });
  });

  // The DMX shapes reach the Cinematic look by their own path
  // (src/web/renderer.ts CinematicScene shapes), so it gets baselines too.
  if (cinematic === true) {
    test(`gallery cinematic ${type}`, async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'the baselines are drawn in Chromium');
      await openIn(page, type, 'Cinematic', 'cinematic');
      await expect(page).toHaveScreenshot(`gallery-cinematic-${gallerySlug(type)}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, stylePath: HIDE_UI });
    });
  }
}
