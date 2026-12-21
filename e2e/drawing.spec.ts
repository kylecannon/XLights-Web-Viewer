// The drawing scenes (e2e/drawing.ts): each opened through Choose files and
// drawn in the xLights look from the gallery's camera, against its baseline
// in e2e/__screenshots__/<platform>/<renderer>/drawing-<scene>.png, with the
// gallery's tolerance (e2e/gallery.spec.ts).

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { chooseFiles, expect, playerState, test, waitReady } from './helpers.ts';
import { GALLERY_CAMERA } from './gallery.ts';
import { COPLANAR, SCENES, sceneSlug } from './drawing.ts';
import type { Coplanar } from './drawing.ts';
import { DRAWING_DIR } from './paths.ts';

const MAX_DIFF_PIXELS = 10;
const HIDE_UI = path.join(import.meta.dirname, 'screenshot.css');

// Opens a show folder, paused in a look.
async function openIn(page: Page, dir: string, look: 'faithful' | 'cinematic'): Promise<void> {
  await page.goto('/');
  await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await waitReady(page);
  expect((await playerState(page)).skipped).toEqual([]);
  await page.getByRole('button', { name: look === 'faithful' ? 'xLights' : 'Cinematic', exact: true }).click();
  await expect.poll(async () => (await playerState(page)).look).toBe(look);
  expect((await playerState(page)).playing).toBe(false);
}

// The sweep: the camera at these distances, straight on to (0, 200), from the
// scene filling the frame to a tenth of it.
const NEAR = 560;
const FAR = 9000;
const STEPS = 240;

// Draws the open show at each distance, evenly spaced as a zoom moves, and
// counts the pixels of one colour in each frame, read back before the page
// shows it.
async function sweep(page: Page, colour: Coplanar['top']): Promise<number[]> {
  return page.evaluate(
    ([near, far, steps, want]) => {
      interface Mats {
        view: Float64Array;
        proj: Float64Array;
      }
      interface Handle {
        player: {
          camera: { current(): object; set(c: object): void };
          matrices(): Mats;
          renderer: { render(view: Float64Array, proj: Float64Array): void; gl: WebGL2RenderingContext };
        };
      }
      const { player } = (window as unknown as { __xlwv: Handle }).__xlwv;
      const gl = player.renderer.gl;
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const px = new Uint8Array(w * h * 4);
      const from = player.camera.current();
      const counts: number[] = [];
      for (let k = 0; k < steps; k++) {
        const distance = -near * (far / near) ** (k / (steps - 1));
        player.camera.set({ ...from, posX: 0, posY: -200, posZ: 0, panX: 0, panY: 0, panZ: 0, zoom: 1, distance });
        const { view, proj } = player.matrices();
        player.renderer.render(view, proj);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        let n = 0;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i];
          const g = px[i + 1];
          const b = px[i + 2];
          if (want === 'white' ? Math.min(r, g, b) > 170 : want === 'green' ? g > 60 && g > 2 * Math.max(r, b) : r > 60 && r > 2 * Math.max(g, b)) n++;
        }
        counts.push(n);
      }
      player.camera.set(from);
      return counts;
    },
    [NEAR, FAR, STEPS, colour] as const,
  );
}

// Every model of a 2D layout lies in one plane, which xLights' preview draws
// at one depth, so the later draw is on top at every zoom (e2e/drawing.ts
// COPLANAR).
for (const scene of COPLANAR) {
  test(`2D ${scene.name} at every zoom`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the sweep is measured in Chromium');
    const dir = path.join(DRAWING_DIR, sceneSlug(scene.name));
    await openIn(page, `${dir}-alone`, scene.look);
    const alone = await sweep(page, scene.top);
    await openIn(page, dir, scene.look);
    const got = await sweep(page, scene.top);
    // The model on top fills some of the frame at every distance, and no less
    // of it over the others than alone, but for its edges, which blend with
    // what is under them.
    expect(Math.min(...alone)).toBeGreaterThan(0);
    const lost = got.flatMap((n, k) => (n >= alone[k] * 0.9 - 2 ? [] : [`${k}: ${n} of ${alone[k]}`]));
    expect(lost, `${lost.length} of ${STEPS} distances`).toEqual([]);
  });
}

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
    await expect(page.getByRole('button', { name: `Camera: ${GALLERY_CAMERA}` })).toBeVisible();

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
