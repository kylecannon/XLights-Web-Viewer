// Which browsers `pnpm e2e` can run without downloading one. Playwright drives
// only the builds of its own release (node_modules/playwright-core/
// browsers.json); an older build left in its cache from another release does
// not start under this one. So:
//
//   Chromium  Playwright's own build when it is installed, else the installed
//             Google Chrome (channel 'chrome').
//   Firefox,  Playwright's own build when it is installed; else the project
//   WebKit    is left out and the run says so on one line.
//
// `pnpm exec playwright install firefox webkit` fetches the two builds this
// release drives; the run picks them up the next time. A bare
// `pnpm exec playwright install` fetches Chromium too, and the chromium
// project then draws with it (chromiumRenderer).

import fs from 'node:fs';
import { chromium, firefox, webkit } from '@playwright/test';
import type { BrowserType } from '@playwright/test';

function installed(b: BrowserType): boolean {
  try {
    return fs.existsSync(b.executablePath());
  } catch {
    return false;
  }
}

// The Chromium to use: Playwright's own build, else Google Chrome.
export function chromiumUse(): { browserName: 'chromium'; channel?: string } {
  return installed(chromium) ? { browserName: 'chromium' } : { browserName: 'chromium', channel: 'chrome' };
}

// Which of the two drew a screenshot: 'chromium' (Playwright's own build) or
// 'chrome'. The gallery's baselines are kept per renderer
// (playwright.config.ts), so installing Playwright's Chromium later finds no
// baseline and fails, where it would otherwise compare against Chrome's.
export function chromiumRenderer(): 'chromium' | 'chrome' {
  return installed(chromium) ? 'chromium' : 'chrome';
}

// Firefox and WebKit, each when Playwright's own build of it is installed.
export function otherBrowsers(): { name: 'firefox' | 'webkit'; present: boolean }[] {
  return [
    { name: 'firefox', present: installed(firefox) },
    { name: 'webkit', present: installed(webkit) },
  ];
}
