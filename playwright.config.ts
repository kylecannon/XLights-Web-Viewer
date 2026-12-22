// Browser tests: `pnpm e2e` (docs/development.md "Browser tests"). Two servers,
// both started here and stopped by Playwright when the run ends:
//
//   dev      `pnpm dev` on 127.0.0.1:<E2E_PORT> with XLWV_SHOW set to a
//            made-up show (e2e/shows.ts writes it, and the gallery's shows,
//            under local/e2e first). Send to lights points at ports where
//            nothing listens, so nothing can reach a real controller or player.
//   preview  `vite build` into local/e2e/dist, then `vite preview` of it on
//            127.0.0.1:<E2E_PORT + 1>: the page as it deploys, with every
//            production header. dist/ is left alone.
//
// E2E_PORT is 5370 unless set, and may be 5370 to 5378, so two checkouts can
// run at once on different ports.
//
// Projects: chromium (e2e/dev.spec.ts, e2e/gallery.spec.ts) against dev,
// chromium-preview (e2e/preview.spec.ts) against preview, and firefox and
// webkit running the dev tests tagged @smoke, each only when Playwright's own
// build of that browser is installed (e2e/browsers.ts). Nothing here downloads
// a browser.
//
// Everything a run writes (results, the HTML report, the shows, the preview's
// build) goes under local/e2e, which git ignores. The gallery's baselines are
// the one output kept: e2e/__screenshots__/<platform>/<renderer>/, and only
// `pnpm e2e:update` writes them; a missing one fails the test.

import { defineConfig } from '@playwright/test';
import type { PlaywrightTestProject } from '@playwright/test';
import { chromiumRenderer, chromiumUse, otherBrowsers } from './e2e/browsers.ts';
import { PREVIEW_DIST, SERVER_SHOW } from './e2e/paths.ts';

function basePort(): number {
  const raw = process.env.E2E_PORT ?? '5370';
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 5370 || port > 5378) throw new Error(`E2E_PORT=${raw}: use 5370 to 5378 (the preview takes the next port)`);
  return port;
}
const DEV_PORT = basePort();
const PREVIEW_PORT = DEV_PORT + 1;
// Send to lights' destinations on this machine where nothing listens.
const DDP_TARGET = '127.0.0.1:45379';
const FPP_URL = 'http://127.0.0.1:45378';

// The servers' environment, without any XLWV_ setting the shell carries.
function serverEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('XLWV_')) env[k] = v;
  return { ...env, ...extra };
}

const view = { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 };

const projects: PlaywrightTestProject[] = [
  {
    name: 'chromium',
    testMatch: /(dev|gallery|drawing)\.spec\.ts$/,
    // Keyed by the browser that draws, not the project's name.
    snapshotPathTemplate: `{testDir}/__screenshots__/{platform}/${chromiumRenderer()}/{arg}{ext}`,
    use: { ...chromiumUse(), ...view, baseURL: `http://127.0.0.1:${DEV_PORT}` },
  },
  { name: 'chromium-preview', testMatch: /preview\.spec\.ts$/, use: { ...chromiumUse(), ...view, baseURL: `http://127.0.0.1:${PREVIEW_PORT}` } },
];
const missing: string[] = [];
for (const b of otherBrowsers()) {
  if (b.present) projects.push({ name: b.name, testMatch: /dev\.spec\.ts$/, grep: /@smoke/, use: { browserName: b.name, ...view, baseURL: `http://127.0.0.1:${DEV_PORT}` } });
  else missing.push(b.name);
}
// Once, in the runner, not again in each worker.
if (missing.length > 0 && process.env.TEST_WORKER_INDEX === undefined) {
  console.log(`e2e: ${missing.join(' and ')} left out: Playwright's own build is not installed (pnpm exec playwright install ${missing.join(' ')})`);
}

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'local/e2e/test-results',
  snapshotPathTemplate: '{testDir}/__screenshots__/{platform}/{projectName}/{arg}{ext}',
  // A missing baseline fails without writing one; `pnpm e2e:update`
  // (--update-snapshots=all, so a picture within the tolerance is written too)
  // is the one way to write them.
  updateSnapshots: 'none',
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  timeout: 60_000,
  reporter: [['list'], ['html', { outputFolder: 'local/e2e/report', open: 'never' }]],
  projects,
  webServer: [
    {
      name: 'dev',
      command: `node e2e/shows.ts && pnpm exec vite --config vite.config.ts --port ${DEV_PORT} --strictPort`,
      url: `http://127.0.0.1:${DEV_PORT}/`,
      env: serverEnv({ XLWV_SHOW: SERVER_SHOW, XLWV_DDP_TARGET: DDP_TARGET, XLWV_FPP_URL: FPP_URL }),
      reuseExistingServer: false,
      timeout: 60_000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 2000 },
    },
    {
      // vite build without `tsc -p .` first: `pnpm typecheck` is its own
      // check, and a type error should not stop the dev tests from running.
      name: 'preview',
      command: `pnpm exec vite build --config vite.config.ts --outDir "${PREVIEW_DIST}" --emptyOutDir && pnpm exec vite preview --config vite.config.ts --outDir "${PREVIEW_DIST}" --port ${PREVIEW_PORT} --strictPort`,
      url: `http://127.0.0.1:${PREVIEW_PORT}/`,
      env: serverEnv({}),
      reuseExistingServer: false,
      timeout: 180_000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 2000 },
    },
  ],
});
