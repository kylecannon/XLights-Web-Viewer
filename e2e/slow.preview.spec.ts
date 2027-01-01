// The built page on a slow connection (playwright.config.ts, project
// chromium-preview): what is on screen while the rest of a show is still
// coming. A Skull show plays before its meshes are here, draws nothing wrong
// meanwhile and no stutter when they land, stops downloading for another show,
// says what failed and tries again, and holds a recording back. The demo show
// starts on the first seconds of its song and gets the rest, and then the Skull
// that sings it, as it plays.
//
// The connection is Chromium's own throttling (CDP Network.
// emulateNetworkConditions), started once the page itself has loaded. `vite
// preview` sends scripts with gzip, where Cloudflare sends them with brotli, a
// little smaller. The times are printed and not held to a limit, as the other
// tests use the machine meanwhile (docs/development.md "Slow connections"):
// what has to be still on its way when a test looks is held back until it has.

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { chooseFiles, expect, test } from './helpers.ts';
import { gallerySlug } from './gallery.ts';
import { GALLERY_DIR } from './paths.ts';
import { siteThrough } from './site.ts';
import type { Site } from './site.ts';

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

// Every text the line shows, noted by the page as it changes: one read from
// here at intervals would miss some while other tests use the machine.
async function watchLine(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __line: string[] };
    w.__line = [];
    const look = (): void => {
      const text = document.querySelector('.arriving')?.textContent;
      if (text && w.__line.at(-1) !== text) w.__line.push(text);
    };
    addEventListener('DOMContentLoaded', () => new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true }));
  });
  return () => page.evaluate(() => (window as unknown as { __line: string[] }).__line);
}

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
  const said = await watchLine(page);
  const seen = packs(page);
  // Its head waits until the page without it has been looked at, however long
  // this machine takes to.
  let letGo = (): void => undefined;
  const looked = new Promise<void>((r) => (letGo = r));
  await page.route(/SkullHead-[\w-]+\.mesh$/, async (route) => {
    await looked;
    await route.continue();
  });
  await page.goto('/');
  await throttle(page, 1.6, 150);
  const from = Date.now();
  await chooseFiles(page, filesOf('DMX Skull rest'));
  await ready(page);
  const readyMs = Date.now() - from;
  // Nothing of it is here: the line says so, and Record waits.
  await expect(line(page)).toHaveText(/^Loading the skull \d+%$/);
  expect(seen.done).not.toContain('SkullHead');
  const record = page.getByRole('button', { name: 'Record', exact: true });
  await expect(record).toHaveAttribute('aria-disabled', 'true');
  expect(await record.getAttribute('title')).toMatch(/^Wait for the skull to load \(\d+%\), then record\.$/);
  await page.locator('body').press('r');
  await expect(page.locator('.toast.is-notice')).toHaveText(/^Wait for the skull to load, then record\./);
  // The eyes come first and are not shown on their own.
  const empty = await view(page);
  await expect.poll(() => seen.done.includes('Eyeball'), { timeout: 10_000 }).toBe(true);
  expect((await view(page)).equals(empty)).toBe(true);
  letGo();

  await expect(line(page)).toHaveCount(0, { timeout: 30_000 });
  const landedMs = Date.now() - from;
  await expect(page.locator('.toast.is-notice'), 'nothing to wait for any more').toHaveCount(0);
  const percents = (await said()).map((text) => Number(/(\d+)%/.exec(text)?.[1]));
  expect(new Set(percents).size).toBeGreaterThan(5);
  expect([...percents].sort((a, b) => a - b)).toEqual(percents);
  expect((await view(page)).equals(empty), 'the Skull is there').toBe(false);
  await expect(record).toHaveAttribute('aria-disabled', 'false');

  // From the first frame on: the unpacking is a worker's, and each mesh goes
  // to the GPU in a frame of its own.
  const tasks = await page.evaluate((since) => (window as unknown as { __tasks: { at: number; ms: number }[] }).__tasks.filter((t) => performance.timeOrigin + t.at > since).map((t) => Math.round(t.ms)), from + readyMs);
  console.log(`Skull show at 1.6 Mbit/s: on screen after ${readyMs} ms, the Skull after ${landedMs} ms, tasks over 50 ms since: ${tasks.join(', ') || 'none'}`);
  expect(tasks.filter((ms) => ms > 100)).toEqual([]);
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
  // Its jaw and eyes did come, and are drawn.
  await expect(note).toContainText('Part of the skull could not be downloaded (HTTP 503). Everything else plays on.', { timeout: 10_000 });
  await expect(line(page)).toHaveCount(0);
  // The rest plays, and can be recorded.
  await expect(page.getByRole('button', { name: 'Record', exact: true })).toHaveAttribute('aria-disabled', 'false');
  await note.getByRole('button', { name: 'Dismiss' }).click();
  await expect(note).toHaveCount(0);
  // Status keeps it, with the same button.
  await page.getByRole('button', { name: /^Status/ }).click();
  const status = page.getByRole('complementary', { name: 'Status' });
  await expect(status).toContainText('Part of the skull could not be downloaded (HTTP 503).');
  const headless = await view(page);
  down = false;
  await status.getByRole('button', { name: 'Try again' }).click();
  await expect(status).not.toContainText('the skull', { timeout: 10_000 });
  await expect.poll(async () => (await view(page)).equals(headless)).toBe(false);
  // The browser's own word for each 503.
  expect(problems.console.every((m) => /503/.test(m))).toBe(true);
  problems.console.length = 0;
});

// A site that sends HELD bytes of the song, 30 s of it, and next to nothing
// more until let go: a page that waits for more of it never starts, and one
// that does not has the rest still to come however long this machine takes to
// look. Not nothing at all, which the page takes for a lost connection.
const HELD = 600_000;
async function heldSong(base: string): Promise<Site & { letGo: () => void }> {
  let go = (): void => undefined;
  const gone = new Promise<'go'>((r) => (go = () => r('go')));
  const site = await siteThrough(base, async ({ path: at, body, headers }, res) => {
    if (!at.endsWith('.mp3')) return false;
    res.writeHead(200, headers);
    res.write(body.subarray(0, HELD));
    let sent = HELD;
    while (!res.destroyed && (await Promise.race([gone, new Promise((r) => setTimeout(r, 500))])) !== 'go') res.write(body.subarray(sent, (sent += 1000)));
    res.end(body.subarray(sent));
    return true;
  });
  return { ...site, letGo: go };
}

// The demo starts on the first seconds of its song. On the live site before
// it did, it was ready after 12.9 s at 1.6 Mbit/s and 49.9 s at 0.4.
for (const [mbit, latencyMs] of [
  [1.6, 150],
  [0.4, 400],
] as const) {
  test(`the demo show starts on part of its song on ${mbit} Mbit/s, saying how far it is, and gets the rest and then its singer as it plays`, async ({ page, baseURL }) => {
    test.setTimeout(150_000);
    const site = await heldSong(baseURL!);
    const said = await watchLine(page);
    await page.goto(site.url);
    await throttle(page, mbit, latencyMs);
    // Every change of the bar and of what is said over it.
    await page.evaluate(() => {
      const w = window as unknown as { __bar: { at: number; percent: number; text: string }[] };
      w.__bar = [];
      new MutationObserver(() => {
        const bar = document.querySelector('.open-progress');
        if (!bar) return;
        const next = { at: performance.now(), percent: Number(bar.getAttribute('aria-valuenow') ?? 0), text: document.querySelector('.open-status')?.textContent ?? '' };
        const last = w.__bar.at(-1);
        if (!last || last.percent !== next.percent || last.text !== next.text) w.__bar.push(next);
      }).observe(document.getElementById('ui')!, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    const from = Date.now();
    await page.getByRole('button', { name: 'Try the demo show' }).click();
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 60_000 });
    const ready = (Date.now() - from) / 1000;
    const bar = await page.evaluate(() => (window as unknown as { __bar: { at: number; percent: number; text: string }[] }).__bar);
    const gaps = bar.map((b, i) => (i + 1 < bar.length ? (bar[i + 1].at - b.at) / 1000 : 0));
    const texts = [...new Set(bar.map((b) => b.text))];

    // It plays, and the song is still coming.
    await expect(line(page)).toHaveText(/^Downloading the song \d+%$/);
    const clock = page.locator('.clock');
    const first = await clock.getAttribute('aria-label');
    await expect.poll(() => clock.getAttribute('aria-label'), { timeout: 5000 }).not.toBe(first);
    await expect(page.getByRole('button', { name: 'Record', exact: true, includeHidden: true })).toHaveAttribute('aria-disabled', 'true');
    // Past what has come: the lights go on, and the line says why it is quiet.
    await page.mouse.move(400, 300);
    await page.locator('body').press('End');
    await page.locator('body').press('ArrowLeft');
    await page.locator('body').press('ArrowLeft');
    await expect(line(page)).toHaveText(/^The song is still downloading \(\d+%\)\. The lights play on without it\.$/);
    await page.locator('body').press('Home');
    await expect(line(page)).toHaveText(/^Downloading the song \d+%$/);
    await page.locator('body').press('>');
    await expect(line(page)).toHaveText(/^Other speeds start when the song is here \(\d+%\)\.$/);
    await page.locator('body').press('<');
    // The singer, a Skull, comes once the song is whole.
    const skull = async (): Promise<number> => (await said()).findIndex((text) => text.startsWith('Loading the skull'));
    expect(await skull()).toBe(-1);
    site.letGo();
    await expect.poll(skull, { timeout: 90_000 }).toBeGreaterThan(0);
    await expect(line(page)).toHaveCount(0, { timeout: 60_000 });
    const all = await said();
    expect(all.slice(await skull()).filter((text) => !/^Loading the skull \d+%$/.test(text))).toEqual([]);
    console.log(`demo at ${mbit} Mbit/s: ready after ${ready.toFixed(1)} s, all of it after ${((Date.now() - from) / 1000).toFixed(1)} s, the bar still for ${Math.max(...gaps).toFixed(1)} s at most; ${texts.join(' | ')}`);
    // A bar that says how far it is: many steps, none of them back.
    expect(new Set(bar.map((b) => b.percent)).size, JSON.stringify(bar)).toBeGreaterThan(10);
    for (let i = 1; i < bar.length; i++) expect(bar[i].percent).toBeGreaterThanOrEqual(bar[i - 1].percent);
    site.close();
  });
}

// A site that sends the song at 200 KB a second and, while cut, hangs up on it
// part way: Chromium's throttling lets an answer already begun finish.
async function songServer(base: string): Promise<Site & { asked: () => number; cut: (on: boolean) => void }> {
  let asked = 0;
  let cut = true;
  const site = await siteThrough(base, async ({ path: at, body, headers }, res) => {
    if (!at.endsWith('.mp3')) return false;
    asked++;
    res.writeHead(200, headers);
    for (let sent = 0; sent < body.length && !res.destroyed; sent += 20_000) {
      if (cut && sent >= 700_000) {
        res.destroy();
        return true;
      }
      res.write(body.subarray(sent, sent + 20_000));
      await new Promise((r) => setTimeout(r, 100));
    }
    res.end();
    return true;
  });
  return { ...site, asked: () => asked, cut: (on) => void (cut = on) };
}

test('a connection lost while the demo plays leaves it playing, and Try again gets the rest of the song', async ({ page, problems, baseURL }) => {
  test.setTimeout(90_000);
  const site = await songServer(baseURL!);
  try {
    await page.goto(site.url);
    await page.getByRole('button', { name: 'Try the demo show' }).click();
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 60_000 });
    const note = page.locator('.settings-note');
    // Lost twice: the second try, by itself, starts from the beginning again.
    await expect(note).toContainText('The rest of the song could not be downloaded (the connection failed). The lights play on without it.', { timeout: 30_000 });
    expect(site.asked()).toBe(2);
    await expect(line(page)).toHaveCount(0);
    site.cut(false);
    await note.getByRole('button', { name: 'Try again' }).click();
    await expect(note).toHaveCount(0);
    await expect(line(page)).toHaveText(/^Downloading the song 3[4-9]%$/); // where it was, not from 0
    await expect(line(page)).toHaveCount(0, { timeout: 60_000 });
    await expect(note).toHaveCount(0);
    expect(site.asked()).toBe(3);
    await page.mouse.move(300, 300);
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  } finally {
    site.close();
  }
  // The browser's own word for each connection lost.
  expect(problems.console.filter((m) => !/net::ERR_/.test(m))).toEqual([]);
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
