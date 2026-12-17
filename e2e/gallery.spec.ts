// The model-type gallery (e2e/gallery.ts): each drawn model type, alone in its
// own made-up show, opened through Choose files and drawn in the xLights look
// from the saved camera, against its baseline in
// e2e/__screenshots__/<platform>/chromium/gallery-<type>.png.
//
// The tolerance passes the few pixels a GPU may draw differently from run to
// run and fails a light out of place. Measured in Google Chrome 159 (the
// chromium project's fallback, e2e/browsers.ts) on an M1 Max, which drew the
// darwin baselines: 21
// runs of the seven types differed from their baselines in 0 pixels, and one
// Custom light moved by one grid cell (about 15 px on screen) differed in 42, past
// Playwright's per-pixel colour threshold (0.2). Lights are PixelSize 8, each
// node its own colour.

import fs from 'node:fs';
import path from 'node:path';
import { chooseFiles, expect, playerState, test, waitReady } from './helpers.ts';
import { GALLERY, GALLERY_CAMERA, gallerySlug } from './gallery.ts';
import { GALLERY_DIR } from './paths.ts';

const MAX_DIFF_PIXELS = 10;
const HIDE_UI = path.join(import.meta.dirname, 'screenshot.css');

for (const { type } of GALLERY) {
  test(`gallery ${type}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the baselines are drawn in Chromium');
    const dir = path.join(GALLERY_DIR, gallerySlug(type));
    await page.goto('/');
    await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
    await waitReady(page);
    await expect(page.getByRole('button', { name: /^Models/ })).toHaveText('Models 1');
    expect((await playerState(page)).skipped).toEqual([]);
    await expect(page.getByRole('button', { name: `Camera: ${GALLERY_CAMERA}` })).toBeVisible();

    await page.getByRole('button', { name: 'xLights', exact: true }).click();
    await expect.poll(async () => (await playerState(page)).look).toBe('faithful');
    expect((await playerState(page)).playing).toBe(false);

    await expect(page).toHaveScreenshot(`gallery-${gallerySlug(type)}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, stylePath: HIDE_UI });
  });
}
