// The page as it deploys (playwright.config.ts, project chromium-preview):
// `vite build` into local/e2e/dist, served by `vite preview` with every header
// in src/web/public/_headers. The open screen's buttons and notices, with no
// console error and no Content-Security-Policy violation (helpers.ts checks
// both after each test), the demo show playing under that policy at 1x and
// at 2x, and shows opened from Choose files: some of the gallery's, which the
// dev server's command writes before any test runs, and those in test/shows.
//
// The tests tagged @smoke look at the page's text and requests, never at what
// the GPU drew or how fast, so they also hold where WebGL is drawn in software:
// CI runs those (.github/workflows/ci.yml). The 2x test measures real time and
// is not one of them.

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { chooseFiles, expect, test } from './helpers.ts';
import type { PageProblems } from './helpers.ts';
import { gallerySlug } from './gallery.ts';
import { GALLERY_DIR, PREVIEW_DIST, SHOWS_DIR } from './paths.ts';
import { siteThrough } from './site.ts';
import type { Site } from './site.ts';
import { YARD_ASSETS } from '../src/web/demo/plan.ts';

test('the open screen offers its buttons and the source link @smoke', async ({ page }) => {
  const res = await page.goto('/');
  expect(res?.headers()['content-security-policy']).toContain("default-src 'none'");
  await expect(page.getByRole('heading', { name: 'Drop your xLights show folder or a .fseq here' })).toBeVisible();
  for (const name of ['Choose show folder', 'Choose files', 'Try the demo show', 'Take the tour']) {
    await expect(page.getByRole('button', { name })).toBeVisible();
  }
  // The deployed page has no server show, and nothing that sends to lights.
  await expect(page.getByRole('button', { name: 'Open the show this server was started with' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Lights', exact: true, includeHidden: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Source code' })).toHaveAttribute('href', 'https://github.com/kylecannon/XLights-Web-Viewer');
  for (const name of ['GPL-3.0', 'Copyrights and third-party licences']) {
    const href = await page.getByRole('link', { name }).getAttribute('href');
    const file = await page.request.get(new URL(href ?? '', page.url()).href);
    expect(file.status(), `${name} → ${href}`).toBe(200);
  }
});

// The bar's clock in whole seconds, from its label ("0:12 of 1:42" while
// playing). The build has no window.__xlwv.
async function clockSeconds(page: Page): Promise<number> {
  const label = (await page.locator('.clock').getAttribute('aria-label')) ?? '';
  const m = /^(\d+):(\d\d)/.exec(label);
  if (!m) throw new Error(`clock label "${label}"`);
  return Number(m[1]) * 60 + Number(m[2]);
}

// The demo's @smoke tests look at the page's text and requests, so their page
// does all but draw: GitHub's runners draw in software, a second or more a
// frame at any size, and that takes the processor from the test beside, whose
// demo is being made. The 2x test below and the dev server's draw it.
const SLOW = 60_000;
async function openUndrawn(page: Page, url = '/'): Promise<void> {
  test.setTimeout(240_000);
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    gl.drawArrays = gl.drawElements = gl.drawArraysInstanced = gl.drawElementsInstanced = () => undefined;
  });
  await page.goto(url);
}

// Starts the demo and waits until it plays. The clock says so, not the Pause
// button, which hides with the bar 3 s into the show.
async function startDemo(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Try the demo show' }).click({ timeout: SLOW });
  await expect(page.locator('.clock')).toHaveAttribute('aria-label', /^\d+:\d\d of /, { timeout: 100_000 });
}

test('the demo show plays under the production policy @smoke', async ({ page }) => {
  await openUndrawn(page);
  await startDemo(page);
  await expect(page.locator('.show-section')).not.toBeEmpty({ timeout: SLOW });
  // The clock moves.
  const from = await clockSeconds(page);
  await expect.poll(() => clockSeconds(page), { timeout: SLOW }).toBeGreaterThan(from);
});

// The page counts what its sequence worker answers (src/web/block-queue.ts):
// the frames of its blocks, and never an error.
async function countBlocks(page: Page): Promise<() => Promise<{ blocks: number; errors: number }>> {
  await page.addInitScript(() => {
    const seen = ((window as unknown as { __blocks: unknown }).__blocks = { blocks: 0, errors: 0 });
    const Page = Worker;
    window.Worker = class extends Page {
      constructor(url: string | URL, o?: WorkerOptions) {
        super(url, o);
        if (o?.name !== 'sequence') return;
        this.addEventListener('message', ({ data }) => {
          if (data.bytes instanceof Uint8Array && data.bytes.length > 0) seen.blocks++;
          else if (data !== 'ready') seen.errors++;
        });
      }
    };
  });
  return () => page.evaluate(() => (window as unknown as { __blocks: { blocks: number; errors: number } }).__blocks);
}

test('the demo show\'s blocks are decoded in a worker under the production policy @smoke', async ({ page }) => {
  const seen = await countBlocks(page);
  await openUndrawn(page);
  await startDemo(page);
  await expect.poll(async () => (await seen()).blocks, { timeout: SLOW }).toBeGreaterThan(20);
  expect((await seen()).errors).toBe(0);
  expect(page.workers().map((w) => /\/([\w-]+)-[\w-]{8}\.js$/.exec(w.url())?.[1])).toEqual(['block-worker']);
});

test('with the worker\'s script gone the page decodes the demo show for itself @smoke', async ({ page, problems }) => {
  const seen = await countBlocks(page);
  let asked = 0;
  await page.route(/\/assets\/block-worker-[\w-]+\.js$/, (route) => {
    asked++;
    return route.fulfill({ status: 404, body: 'gone' });
  });
  await openUndrawn(page);
  await startDemo(page);
  const from = await clockSeconds(page);
  await expect.poll(() => clockSeconds(page), { timeout: SLOW }).toBeGreaterThan(from + 2);
  expect([asked, await seen()]).toEqual([1, { blocks: 0, errors: 0 }]);
  await expect(page.locator('.show-section')).not.toBeEmpty();
  // The browser's own word for the 404.
  expect(problems.console.every((m) => /404/.test(m)), problems.console.join('\n')).toBe(true);
  problems.console.length = 0;
});

// Any speed but 1x plays the song through an <audio> element from a blob: URL
// (src/web/audio.ts), which only the policy's media-src blob: allows. Until
// that element takes over the song plays on at 1x, so the test waits for the
// clock to run at 2x: 8 s of song in 4 s, where 1x gives 4 (each reading is
// whole seconds, so 6 or more is past 1x).
test('the demo show plays at 2x under the production policy', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo show' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 45_000 });
  for (let i = 0; i < 3; i++) await page.locator('body').press('>'); // 1.25x, 1.5x, 2x
  await expect(page.locator('.speed-chip')).toHaveAttribute('aria-label', 'Speed: 2x');
  let before = await clockSeconds(page);
  await expect
    .poll(
      async () => {
        await page.waitForTimeout(4000);
        const now = await clockSeconds(page);
        const gained = now - before;
        before = now;
        return gained;
      },
      { timeout: 30_000, intervals: [0] },
    )
    .toBeGreaterThanOrEqual(6);
});

test('a show opens from Choose files under the production policy @smoke', async ({ page }) => {
  await page.goto('/');
  const dir = path.join(GALLERY_DIR, gallerySlug('Custom'));
  await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText('Models 1', { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Status/ }).click();
  await expect(page.getByRole('complementary', { name: 'Status' })).toContainText('None: every model is drawn.');
});

// The shows in test/shows, and what Status says of each. Two props of the
// damaged one ask for more lights than a browser can hold: making them used to
// take the tab down.
for (const [show, models, says] of [
  ['port-counts', 5, ['None: every model is drawn.']],
  ['string-starts', 2, ['None: every model is drawn.']],
  ['damaged', 2, ['Arches gone wrong', '2000000007', 'Sign gone wrong', '300000007']],
] as const) {
  test(`the ${show} show opens, and Status says what is not drawn @smoke`, async ({ page }) => {
    await page.goto('/');
    const dir = path.join(SHOWS_DIR, show);
    await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
    await expect(page.getByRole('button', { name: /^Models/ })).toHaveText(`Models ${models}`, { timeout: 30_000 });
    await page.getByRole('button', { name: /^Status/ }).click();
    for (const words of says) await expect(page.getByRole('complementary', { name: 'Status' })).toContainText(words);
    // The models and Status come from the layout alone. By two seconds in, the
    // first blocks of the sequence are read too, and the page says so when one
    // cannot be.
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => clockSeconds(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
    await expect(page.getByText('Reading the sequence failed')).toHaveCount(0);
  });
}

// The Label fonts are assets of their own (src/web/label-fonts.ts): the open
// screen never asks for them, and a show with a Label asks for its one size
// and the metrics, under the production policy.
const LABEL_FONT = /\/assets\/label-font-(\d+|metrics)-[A-Za-z0-9_-]{8}\.(png|json)$/;

function fontRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (r) => {
    const m = LABEL_FONT.exec(new URL(r.url()).pathname);
    if (m) seen.push(m[1]);
  });
  return seen;
}

// xLights' moving head, Skull and controller meshes are assets of their own
// too, packed (src/web/builtin-meshes.ts): fetched only for a show that draws
// them.
const MESH_FILE = /\/assets\/([A-Za-z0-9_]+)-[A-Za-z0-9_-]{8}\.(mesh|obj|mtl|jpg)$/;

function meshRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (r) => {
    const m = MESH_FILE.exec(new URL(r.url()).pathname);
    if (m) seen.push(`${m[1]}.${m[2]}`);
  });
  return seen;
}

// What the demo's yard draws with beyond the viewer's own script: its first
// frame's meshes and fonts (src/web/demo/plan.ts YARD_ASSETS), then the
// singer's, a Skull's, which come after it: each file once, and nothing else.
test('the open screen fetches no Label font and no mesh, and the demo show exactly the ones its yard draws @smoke', async ({ page }) => {
  const seen = fontRequests(page);
  const meshes = meshRequests(page);
  await openUndrawn(page);
  await expect(page.getByRole('button', { name: 'Try the demo show' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect([seen, meshes]).toEqual([[], []]);
  await startDemo(page);
  await expect(page.locator('.arriving')).toHaveCount(0, { timeout: SLOW });
  // Paused, the bar stays up (it hides while playing).
  await page.locator('body').press('Space', { timeout: SLOW });
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: SLOW });
  await page.getByRole('button', { name: /^Status/ }).click({ timeout: SLOW });
  await expect(page.getByRole('complementary', { name: 'Status' })).toBeVisible({ timeout: SLOW });
  const sizes = YARD_ASSETS.labelSizes.map(String);
  const skull = ['Eyeball.mesh', 'SkullHead.mesh', 'SkullJaw.mesh', 'Stone_Brushed_Khaki.jpg'];
  expect(seen.sort()).toEqual([...sizes, 'metrics'].sort());
  expect(meshes.sort()).toEqual([...YARD_ASSETS.meshes.map((m) => path.basename(m).replace(/\.obj$/, '.mesh')), ...skull].sort());
});

test('a show with a Moving Head Adv fetches the meshes it draws under the production policy @smoke', async ({ page }) => {
  const meshes = meshRequests(page);
  await page.goto('/');
  const dir = path.join(GALLERY_DIR, gallerySlug('DMX Moving Head Adv amber'));
  await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText('Models 1', { timeout: 30_000 });
  await page.getByRole('button', { name: /^Status/ }).click();
  await expect(page.getByRole('complementary', { name: 'Status' })).toContainText('None: every model is drawn.');
  expect(meshes.sort()).toEqual(['MovingHead.mesh', 'MovingHeadBase.mesh', 'MovingHeadYoke.mesh']);
});

test('a show with a Skull fetches xLights\' Skull meshes and their texture under the production policy, and decodes it @smoke', async ({ page }) => {
  const meshes = meshRequests(page);
  await page.goto('/');
  const dir = path.join(GALLERY_DIR, gallerySlug('DMX Skull rest'));
  await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText('Models 1', { timeout: 30_000 });
  // They come after the first frame (e2e/slow.preview.spec.ts), unpacked in a
  // worker that the policy must allow; a failure would stay in Status.
  await expect(page.locator('.arriving')).toHaveCount(0, { timeout: 15_000 });
  await page.getByRole('button', { name: /^Status/ }).click();
  const status = page.getByRole('complementary', { name: 'Status' });
  await expect(status).toContainText('None: every model is drawn.');
  await expect(status).not.toContainText('could not be read');
  await expect(status).not.toContainText('could not be downloaded');
  await expect(status).not.toContainText('mesh is not drawn');
  // The head's and the jaw's texture are one file: one asset, fetched once or twice.
  expect([...new Set(meshes)].sort()).toEqual(['Eyeball.mesh', 'SkullHead.mesh', 'SkullJaw.mesh', 'Stone_Brushed_Khaki.jpg']);
  // Every other file once, the two eyes' Eyeball included.
  expect(meshes.filter((m) => !m.endsWith('.jpg')).sort()).toEqual(['Eyeball.mesh', 'SkullHead.mesh', 'SkullJaw.mesh']);
});

test('a show with a Label fetches its font under the production policy @smoke', async ({ page }) => {
  const seen = fontRequests(page);
  await page.goto('/');
  const dir = path.join(GALLERY_DIR, gallerySlug('Label'));
  await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText('Models 1', { timeout: 30_000 });
  await page.getByRole('button', { name: /^Status/ }).click();
  const status = page.getByRole('complementary', { name: 'Status' });
  await expect(status).toContainText('None: every model is drawn.');
  await expect(status).not.toContainText('Label fonts could not be loaded');
  expect(seen.sort()).toEqual(['40', 'metrics']);
});

// While a deploy spreads, one of the page's files can answer 404, which the
// browser keeps for a year, as the site sends it with the rule for /assets/*
// (src/web/start.ts). The browser's own word for each 404 is no problem here.
async function missing(base: string, file: RegExp, times: number): Promise<Site & { asked: () => number }> {
  let asked = 0;
  const site = await siteThrough(base, ({ path: at, headers }, res) => {
    if (!file.test(at) || ++asked > times) return false;
    res.writeHead(404, { ...headers, 'content-type': 'text/html', 'content-length': '4' });
    res.end('gone');
    return true;
  });
  return { ...site, asked: () => asked };
}
const only404s = (problems: PageProblems): void => {
  expect(problems.console.filter((m) => !/404|MIME type/.test(m))).toEqual([]);
  problems.console.length = 0;
};

for (const [what, file] of [
  ['script', /\/assets\/index-[\w-]{8}\.js$/],
  ['style', /\/assets\/index-[\w-]{8}\.css$/],
] as const) {
  test(`a page whose ${what} is missing at first asks for it again and opens @smoke`, async ({ page, problems, baseURL }) => {
    const site = await missing(baseURL!, file, 2);
    try {
      await page.goto(site.url);
      await expect(page.getByRole('button', { name: 'Try the demo show' })).toBeVisible({ timeout: 20_000 });
      // The page's own ask, one past the browser's cache, and another a second
      // later, which the cache keeps for the reload.
      await expect.poll(site.asked).toBe(3);
      await expect(page.locator('[data-start]')).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => history.state)).toBe(null);
      expect(await page.evaluate(() => getComputedStyle(document.getElementById('view')!).position)).toBe('fixed');
    } finally {
      site.close();
    }
    only404s(problems);
  });
}

test('a page whose script and style both come only after 9 s opens by itself, on its last try', async ({ page, problems, baseURL }) => {
  let first = 0;
  const site = await siteThrough(baseURL!, ({ path: at, headers }, res) => {
    if (!/\/assets\/index-[\w-]{8}\.(?:js|css)$/.test(at)) return false;
    first ||= Date.now();
    if (Date.now() - first > 9000) return false;
    res.writeHead(404, { ...headers, 'content-type': 'text/html', 'content-length': '4' });
    res.end('gone');
    return true;
  });
  try {
    await page.goto(site.url);
    await expect(page.getByRole('button', { name: 'Try the demo show' })).toBeVisible({ timeout: 40_000 });
    expect(await page.evaluate(() => getComputedStyle(document.getElementById('view')!).position)).toBe('fixed');
    await expect(page.locator('[data-start]')).toHaveCount(0);
  } finally {
    site.close();
  }
  only404s(problems);
});

test('a page whose script never comes says so and stops asking; the next reload opens it', async ({ page, problems, baseURL }) => {
  let down = true;
  let pages = 0;
  const site = await siteThrough(baseURL!, ({ path: at, headers }, res) => {
    if (at === '/') pages++;
    if (!down || !/\/assets\/index-[\w-]{8}\.js$/.test(at)) return false;
    res.writeHead(404, { ...headers, 'content-type': 'text/html', 'content-length': '4' });
    res.end('gone');
    return true;
  });
  try {
    await page.goto(site.url);
    const words = page.locator('[data-start]');
    await expect(words).toHaveText('Part of this page has not arrived. Trying again…');
    await expect(words).toHaveText('This page could not be loaded. Check your connection, then reload it.', { timeout: 40_000 });
    // In sight: over the canvas, which fills the window, and not black on it.
    const seen = await words.evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return { over: document.elementFromPoint(left + width / 2, top + height / 2) === el, color: getComputedStyle(el).color };
    });
    expect(seen).toEqual({ over: true, color: 'rgb(243, 234, 217)' });
    expect(pages).toBe(5);
    await page.waitForTimeout(1500);
    expect(pages).toBe(5);
    down = false;
    await page.reload();
    await expect(page.getByRole('button', { name: 'Try the demo show' })).toBeVisible({ timeout: 20_000 });
  } finally {
    site.close();
  }
  only404s(problems);
});

// The demo's own script, and one that it imports.
for (const [name, file] of [
  ['its script', /\/assets\/demo-[\w-]{8}\.js$/],
  ['a script it shares with the meshes', /\/assets\/download-[\w-]{8}\.js$/],
] as const) {
  test(`the demo show opens although the browser kept a 404 for ${name} @smoke`, async ({ page, problems, baseURL }) => {
    expect(fs.readdirSync(path.join(PREVIEW_DIST, 'assets')).filter((f) => file.test(`/assets/${f}`))).toHaveLength(1);
    const site = await missing(baseURL!, file, 1);
    try {
      await openUndrawn(page, site.url);
      await startDemo(page);
      expect(site.asked()).toBe(2);
    } finally {
      site.close();
    }
    only404s(problems);
  });
}

// A deploy takes the scripts before it away; the meshes and the fonts keep
// their names. The page asks for the script that fetches them a second after
// it opens (src/web/site-code.ts), and does the work of the worker's itself
// when that one is gone.
test('a tab still open when the site\'s scripts change draws a Skull, a moving head and a Label all the same @smoke', async ({ page, problems }) => {
  const early = page.waitForResponse(/\/assets\/site-parts-[\w-]{8}\.js$/);
  await page.goto('/');
  await (await early).finished();
  const gone: string[] = [];
  await page.route(/\/assets\/[\w-]+\.js$/, (route) => {
    gone.push(/\/([\w-]+)-[\w-]{8}\.js$/.exec(route.request().url())![1]);
    return route.fulfill({ status: 404, body: 'gone' });
  });
  for (const type of ['DMX Skull rest', 'DMX Moving Head Adv amber', 'Label']) {
    if (type !== 'DMX Skull rest') await page.getByRole('button', { name: 'Sequences' }).click();
    const dir = path.join(GALLERY_DIR, gallerySlug(type));
    await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.arriving')).toHaveCount(0, { timeout: 15_000 });
    await page.getByRole('button', { name: /^Status/ }).click();
    const status = page.getByRole('complementary', { name: 'Status' });
    await expect(status).toContainText('None: every model is drawn.');
    await expect(status, type).not.toContainText('could not be');
    await page.keyboard.press('Escape');
  }
  expect(gone).toEqual(['mesh-worker']);
  // The browser's own word for the 404.
  expect(problems.console.every((m) => /404/.test(m)), problems.console.join('\n')).toBe(true);
  problems.console.length = 0;
});
