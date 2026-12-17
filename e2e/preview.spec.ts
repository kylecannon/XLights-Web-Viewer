// The page as it deploys (playwright.config.ts, project chromium-preview):
// `pnpm build` served by `pnpm preview` with every header in
// src/web/public/_headers. The open screen's buttons and notices, with no
// console error and no Content-Security-Policy violation (helpers.ts checks
// both after each test), and the demo show playing under that policy.

import { expect, test } from './helpers.ts';

test('the open screen offers its buttons and the source link', async ({ page }) => {
  const res = await page.goto('/');
  expect(res?.headers()['content-security-policy']).toContain("default-src 'none'");
  await expect(page.getByRole('heading', { name: 'Drop your xLights show folder or a .fseq here' })).toBeVisible();
  for (const name of ['Choose show folder', 'Choose files', 'Try the demo show', 'Take the tour']) {
    await expect(page.getByRole('button', { name })).toBeVisible();
  }
  // The deployed page has no server show.
  await expect(page.getByRole('button', { name: 'Open the show this server was started with' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Source code' })).toHaveAttribute('href', 'https://github.com/kylecannon/XLights-Web-Viewer');
  for (const name of ['GPL-3.0', 'Copyrights and third-party licences']) {
    const href = await page.getByRole('link', { name }).getAttribute('href');
    const file = await page.request.get(new URL(href ?? '', page.url()).href);
    expect(file.status(), `${name} → ${href}`).toBe(200);
  }
});

test('the demo show plays under the production policy', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo show' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('.show-section')).not.toBeEmpty();
  // The bar's clock moves (the build has no window.__xlwv).
  const clock = page.locator('.clock');
  const first = await clock.getAttribute('aria-label');
  await expect.poll(() => clock.getAttribute('aria-label'), { timeout: 10_000 }).not.toBe(first);
});
