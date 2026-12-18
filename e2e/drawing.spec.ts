// The drawing scenes (e2e/drawing.ts): each opened through Choose files and
// drawn in the xLights look from the gallery's camera, against its baseline
// in e2e/__screenshots__/<platform>/<renderer>/drawing-<scene>.png, with the
// gallery's tolerance (e2e/gallery.spec.ts).

import fs from 'node:fs';
import path from 'node:path';
import { chooseFiles, expect, playerState, test, waitReady } from './helpers.ts';
import { GALLERY_CAMERA } from './gallery.ts';
import { SCENES, sceneSlug } from './drawing.ts';
import { DRAWING_DIR } from './paths.ts';

const MAX_DIFF_PIXELS = 10;
const HIDE_UI = path.join(import.meta.dirname, 'screenshot.css');

for (const scene of SCENES) {
  test(`drawing ${scene.name}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the baselines are drawn in Chromium');
    const dir = path.join(DRAWING_DIR, sceneSlug(scene.name));
    await page.goto('/');
    await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
    await waitReady(page);
    const drawn = scene.models().filter((m) => m.active !== false).length;
    await expect(page.getByRole('button', { name: /^Models/ })).toHaveText(`Models ${drawn}`);
    expect((await playerState(page)).skipped).toEqual([]);
    if (scene.is3d !== false) await expect(page.getByRole('button', { name: `Camera: ${GALLERY_CAMERA}` })).toBeVisible();

    await page.getByRole('button', { name: 'xLights', exact: true }).click();
    await expect.poll(async () => (await playerState(page)).look).toBe('faithful');
    expect((await playerState(page)).playing).toBe(false);

    await expect(page).toHaveScreenshot(`drawing-${sceneSlug(scene.name)}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, stylePath: HIDE_UI });

    // The scene's further cameras, in the same page: what was drawn for the
    // camera before must not carry over.
    for (const cam of scene.cameras ?? []) {
      await page.getByRole('button', { name: /^Camera: / }).click();
      await page.getByRole('menuitemradio', { name: cam.name, exact: true }).click();
      await expect(page.getByRole('button', { name: `Camera: ${cam.name}` })).toBeVisible();
      await expect(page).toHaveScreenshot(`drawing-${sceneSlug(scene.name)}-${sceneSlug(cam.name)}.png`, {
        maxDiffPixels: MAX_DIFF_PIXELS,
        stylePath: HIDE_UI,
      });
    }
  });
}
