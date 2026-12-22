// The built page on a slow connection (playwright.config.ts, project
// chromium-preview): what is on screen while the rest of a show is still
// coming. A Skull show plays before its meshes are here, draws nothing wrong
// meanwhile and no stutter when they land, stops downloading for another show,
// says what failed and tries again, and holds a recording back.
//
// The connection is Chromium's own throttling (CDP Network.
// emulateNetworkConditions), started once the page itself has loaded.
// `vite preview` sends scripts uncompressed, where Cloudflare sends them with
// brotli, so every time here is longer than on the live site.

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { chooseFiles, expect, test } from './helpers.ts';
import { gallerySlug } from './gallery.ts';
import { GALLERY_DIR } from './paths.ts';

async function throttle(page: Page, mbit: number, latencyMs: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const bytes = (mbit * 1e6) / 8;
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: latencyMs, downloadThroughput: bytes, uploadThroughput: bytes });
}

const filesOf = (type: string): string[] => {
  const dir = path.join(GALLERY_DIR, gallerySlug(type));
  return fs.readdirSync(dir).map((f) => path.join(dir, f));
};

// The Skull's packs, by request, and how each ended.
function packs(page: Page): { asked: string[]; done: string[]; failed: string[] } {
  const seen = { asked: [] as string[], done: [] as string[], failed: [] as string[] };
  const name = (url: string): string | undefined => /\/assets\/(\w+)-[\w-]{8}\.mesh$/.exec(new URL(url).pathname)?.[1];
  page.on('request', (r) => void (name(r.url()) && seen.asked.push(name(r.url())!)));
  page.on('requestfinished', (r) => void (name(r.url()) && seen.done.push(name(r.url())!)));
  page.on('requestfailed', (r) => void (name(r.url()) && seen.failed.push(name(r.url())!)));
  return seen;
}

// Every task of 50 ms or more in the page's own thread (PerformanceObserver
// tells of no shorter one).
async function watchTasks(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __tasks: { at: number; ms: number }[] };
    w.__tasks = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__tasks.push({ at: e.startTime, ms: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  });
}

const line = (page: Page) => page.locator('.arriving');

// The scene without the interface over it. Hidden through the page's own
// style object: the policy refuses the style Playwright would add.
async function view(page: Page): Promise<Buffer> {
  const show = (visibility: string): Promise<void> =>
    page.evaluate((v) => {
      document.getElementById('ui')!.style.visibility = v;
      return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    }, visibility);
  await show('hidden');
  const shot = await page.locator('#view').screenshot();
  await show('');
  return shot;
}

const ready = (page: Page) => expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: 30_000 });

test('a Skull show plays before its meshes are here, and they land without a stutter, on 1.6 Mbit/s', async ({ page }) => {
  await watchTasks(page);
  const seen = packs(page);
  await page.goto('/');
  await throttle(page, 1.6, 150);
  const from = Date.now();
  await chooseFiles(page, filesOf('DMX Skull rest'));
  await ready(page);
  const readyMs = Date.now() - from;
  // Nothing of it is here: the line says so, and Record waits.
  await expect(line(page)).toHaveText(/^Loading the skull \d+%$/);
  expect(seen.done.filter((n) => n.startsWith('Skull'))).toEqual([]);
  const record = page.getByRole('button', { name: 'Record', exact: true });
  await expect(record).toHaveAttribute('aria-disabled', 'true');
  expect(await record.getAttribute('title')).toMatch(/^Wait for the skull to load \(\d+%\), then record\.$/);
  await page.locator('body').press('r');
  await expect(page.locator('.toast.is-notice')).toHaveText(/^Wait for the skull to load \(\d+%\), then record\./);
  await page.locator('.toast.is-notice').getByRole('button', { name: 'Dismiss' }).click();
  // The eyes come first and are not shown on their own.
  const empty = await view(page);
  await expect.poll(() => seen.done.includes('Eyeball'), { timeout: 10_000 }).toBe(true);
  expect((await view(page)).equals(empty)).toBe(true);

  const percents: number[] = [];
  await expect
    .poll(
      async () => {
        const text = await line(page).textContent({ timeout: 100 }).catch(() => null);
        if (text !== null) percents.push(Number(/(\d+)%/.exec(text)?.[1]));
        return text;
      },
      { timeout: 30_000, intervals: [50] },
    )
    .toBeNull();
  const landedMs = Date.now() - from;
  expect(new Set(percents).size).toBeGreaterThan(5);
  expect([...percents].sort((a, b) => a - b)).toEqual(percents);
  expect((await view(page)).equals(empty), 'the Skull is there').toBe(false);
  await expect(record).toHaveAttribute('aria-disabled', 'false');

  // From the first frame on: the unpacking is a worker's, and each mesh goes
  // to the GPU in a frame of its own.
  const tasks = await page.evaluate((since) => (window as unknown as { __tasks: { at: number; ms: number }[] }).__tasks.filter((t) => performance.timeOrigin + t.at > since).map((t) => Math.round(t.ms)), from + readyMs);
  console.log(`Skull show at 1.6 Mbit/s: on screen after ${readyMs} ms, the Skull after ${landedMs} ms, tasks over 50 ms since: ${tasks.join(', ') || 'none'}`);
  expect(tasks.filter((ms) => ms > 100)).toEqual([]);
  expect(readyMs).toBeLessThan(3000);
});

test('another show stops the Skull\'s download', async ({ page }) => {
  const seen = packs(page);
  await page.goto('/');
  await throttle(page, 0.4, 100);
  await chooseFiles(page, filesOf('DMX Skull rest'));
  await ready(page);
  await expect.poll(() => seen.asked.includes('SkullHead')).toBe(true);
  await expect(line(page)).toBeVisible();
  await page.getByRole('button', { name: 'Sequences' }).click();
  await chooseFiles(page, filesOf('Custom'));
  await expect(page.locator('.show-title')).toHaveText(/Custom/);
  await expect(line(page)).toHaveCount(0);
  await expect.poll(() => seen.failed.sort()).toContain('SkullHead');
  expect(seen.done).not.toContain('SkullHead');
  await page.waitForTimeout(2500); // past the retry a failure would get
  expect(seen.asked.filter((n) => n === 'SkullHead')).toHaveLength(1);
});

test('a Skull that cannot be downloaded leaves a note, and Try again brings it', async ({ page, problems }) => {
  let down = true;
  await page.route(/SkullHead-[\w-]+\.mesh$/, (route) => (down ? route.fulfill({ status: 503, body: 'busy' }) : route.continue()));
  await page.goto('/');
  await chooseFiles(page, filesOf('DMX Skull rest'));
  await ready(page);
  const note = page.locator('.settings-note');
  await expect(note).toContainText('The skull could not be downloaded (HTTP 503). Everything else plays on.', { timeout: 10_000 });
  await expect(line(page)).toHaveCount(0);
  // The rest plays, and can be recorded.
  await expect(page.getByRole('button', { name: 'Record', exact: true })).toHaveAttribute('aria-disabled', 'false');
  await note.getByRole('button', { name: 'Dismiss' }).click();
  await expect(note).toHaveCount(0);
  // Status keeps it, with the same button.
  await page.getByRole('button', { name: /^Status/ }).click();
  const status = page.getByRole('complementary', { name: 'Status' });
  await expect(status).toContainText('The skull could not be downloaded (HTTP 503).');
  const empty = await view(page);
  down = false;
  await status.getByRole('button', { name: 'Try again' }).click();
  await expect(status).not.toContainText('The skull', { timeout: 10_000 });
  await expect(status).not.toContainText('Loading the skull');
  await expect.poll(async () => (await view(page)).equals(empty)).toBe(false);
  // The browser's own word for each 503.
  expect(problems.console.every((m) => /503/.test(m))).toBe(true);
  problems.console.length = 0;
});

test('with Data Saver on, the Skull waits to be asked for', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } }));
  const seen = packs(page);
  await page.goto('/');
  await chooseFiles(page, filesOf('DMX Skull rest'));
  await ready(page);
  const note = page.locator('.settings-note');
  await expect(note).toContainText('Data Saver is on, so the skull is not downloaded (0.5 MB).');
  expect(seen.asked).toEqual([]);
  await note.getByRole('button', { name: 'Download it' }).click();
  await expect(note).toHaveCount(0);
  await expect(line(page)).toHaveCount(0, { timeout: 10_000 });
  expect(seen.done.sort()).toEqual(['Eyeball', 'SkullHead', 'SkullJaw']);
});
