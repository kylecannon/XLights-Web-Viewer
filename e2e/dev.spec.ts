// The viewer on the dev server (playwright.config.ts, project chromium; the
// tests tagged @smoke also run in Firefox and WebKit when installed): the
// render gate, the demo show, opening a show both ways, an Image whose
// picture is missing, and the keys.
// Every test also fails on a console error or exception (helpers.ts).

import path from 'node:path';
import fs from 'node:fs';
import { chooseFiles, expect, liveTime, playerState, test, waitReady } from './helpers.ts';
import { GALLERY_DIR, SERVER_SHOW } from './paths.ts';
import { GALLERY_PICTURE, gallerySlug } from './gallery.ts';

const SHOW_NAME = 'E2E Fake Show';
const SHOW_MODELS = 24; // tools/fake-show.ts at 2,000 nodes, seed 7 (e2e/shows.ts)

test('the render gate passes exactly', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the gate is measured in Chromium');
  await page.goto('/dev/gate.html');
  await expect(page.locator('#result')).toHaveText(/^PASS\s+exact 252\/252\s/, { timeout: 30_000 });
});

test('the demo show plays with its sections, volume and credit @smoke', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo show' }).click();
  await waitReady(page, 45_000);
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();

  // The clock moves.
  const t0 = await liveTime(page);
  await expect.poll(() => liveTime(page), { timeout: 10_000 }).toBeGreaterThan(t0 + 0.5);

  // Section names: the title bar's current one and the timeline's bands.
  await expect(page.locator('.show-section')).not.toBeEmpty();
  await expect(page.locator('.tl-band-label').first()).not.toBeEmpty();

  // Paused, the bar stays up (it hides while playing).
  await page.locator('body').press('Space');
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();

  // The volume slider and M.
  await page.getByRole('slider', { name: 'Volume' }).fill('40');
  await expect.poll(async () => (await playerState(page)).volume.level).toBe(40);
  const mute = page.getByRole('button', { name: 'Mute', exact: true });
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await page.locator('body').press('m');
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  expect((await playerState(page)).volume).toEqual({ level: 40, muted: true });
  await page.locator('body').press('m');
  await expect(mute).toHaveAttribute('aria-pressed', 'false');

  // The song's credit in Status.
  await page.getByRole('button', { name: /^Status/ }).click();
  const status = page.getByRole('complementary', { name: 'Status' });
  await expect(status).toContainText('"Jingle Bells" Kevin MacLeod (incompetech.com)');
  await expect(status.getByRole('link', { name: 'https://creativecommons.org/licenses/by/4.0/' })).toBeVisible();
});

// What a loaded copy of the server's show must show: its name, every model
// in the Models drawer, and nothing skipped in Status.
async function expectShowLoaded(page: import('@playwright/test').Page): Promise<void> {
  await waitReady(page);
  await expect(page.locator('.show-title')).toHaveText(SHOW_NAME);
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText(`Models ${SHOW_MODELS}`);
  await page.getByRole('button', { name: /^Models/ }).click();
  await expect(page.getByRole('complementary', { name: 'Models' })).toContainText('FS ');
  await page.getByRole('button', { name: 'Close models' }).click();
  await page.getByRole('button', { name: /^Status/ }).click();
  const status = page.getByRole('complementary', { name: 'Status' });
  await expect(status).toContainText('None: every model is drawn.');
  expect((await playerState(page)).skipped).toEqual([]);
}

test('a show opens from Choose files @smoke', async ({ page }) => {
  await page.goto('/');
  const seq = path.join(SERVER_SHOW, 'Sequences');
  await chooseFiles(page, [
    path.join(SERVER_SHOW, 'xlights_rgbeffects.xml'),
    path.join(SERVER_SHOW, 'xlights_networks.xml'),
    ...fs.readdirSync(seq).map((f) => path.join(seq, f)),
  ]);
  await expectShowLoaded(page);
});

// xLights draws a red box with a cross for an Image whose picture is not
// there; the viewer does too, and names the file in Status.
test('an Image whose picture is missing is named in Status', async ({ page }) => {
  await page.goto('/');
  const dir = path.join(GALLERY_DIR, gallerySlug('Image'));
  await chooseFiles(
    page,
    fs
      .readdirSync(dir)
      .filter((f) => f !== GALLERY_PICTURE.file)
      .map((f) => path.join(dir, f)),
  );
  await waitReady(page);
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText('Models 1');
  await page.getByRole('button', { name: /^Status/ }).click();
  await expect(page.getByRole('complementary', { name: 'Status' })).toContainText(`Image "E2E Image" needs ${GALLERY_PICTURE.file}, which is not in the show`);
});

// The gallery's Image and Label shows (e2e/gallery.ts): each model, which has
// no lights, is picked by its square, and a double-click selects it. Points
// are in the 1280 x 720 page, on the square's middle in each baseline.
for (const [type, x, y] of [
  ['Image', 640, 355],
  ['Label', 640, 355],
] as const) {
  test(`a lone ${type} model is picked and selected by its square`, async ({ page }) => {
    await page.goto('/');
    const dir = path.join(GALLERY_DIR, gallerySlug(type));
    await chooseFiles(
      page,
      fs.readdirSync(dir).map((f) => path.join(dir, f)),
    );
    await waitReady(page);
    const pick = (px: number, py: number): Promise<string | undefined> =>
      page.evaluate(([a, b]) => (window as unknown as { __xlwv: { player: { pick(x: number, y: number): string | undefined } } }).__xlwv.player.pick(a, b), [px, py]);
    expect(await pick(x, y)).toBe(`E2E ${type}`);
    expect(await pick(80, 80)).toBeUndefined();
    await page.mouse.dblclick(x, y);
    await expect
      .poll(async () => (await page.evaluate(() => (window as unknown as { __xlwv: { state(): { selectedModel?: string } } }).__xlwv.state())).selectedModel)
      .toBe(`E2E ${type}`);
  });
}

test('the server show opens @smoke', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open the show this server was started with' }).click();
  await expectShowLoaded(page);
});

test('the keys play, switch look, mute and seek @smoke', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open the show this server was started with' }).click();
  await waitReady(page);
  const body = page.locator('body');

  expect((await playerState(page)).playing).toBe(false);
  await body.press('Space');
  await expect.poll(async () => (await playerState(page)).playing).toBe(true);
  await body.press('Space');
  await expect.poll(async () => (await playerState(page)).playing).toBe(false);

  const look = (await playerState(page)).look;
  await body.press('l');
  await expect.poll(async () => (await playerState(page)).look).not.toBe(look);
  await body.press('l');
  await expect.poll(async () => (await playerState(page)).look).toBe(look);

  await body.press('m');
  await expect.poll(async () => (await playerState(page)).volume.muted).toBe(true);
  await body.press('m');
  await expect.poll(async () => (await playerState(page)).volume.muted).toBe(false);

  const t0 = await liveTime(page);
  await body.press('ArrowRight');
  await expect.poll(() => liveTime(page)).toBeCloseTo(t0 + 5, 1);
  await body.press('ArrowRight');
  await expect.poll(() => liveTime(page)).toBeCloseTo(t0 + 10, 1);
  await body.press('ArrowLeft');
  await expect.poll(() => liveTime(page)).toBeCloseTo(t0 + 5, 1);
});
