// What the browser specs share: a `test` whose page fails the test on any
// console error, uncaught exception or Content-Security-Policy violation, and
// the steps that open a show and wait for it.

import { test as base, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

export { expect };

// The page's problems, gathered while the test runs and checked after it.
export interface PageProblems {
  console: string[];
  csp: string[];
}

declare global {
  interface Window {
    __cspViolations?: string[];
  }
}

export const test = base.extend<{ problems: PageProblems }>({
  problems: [
    async ({ page }, use) => {
      const problems: PageProblems = { console: [], csp: [] };
      page.on('console', (m) => {
        if (m.type() === 'error') problems.console.push(m.text());
      });
      page.on('pageerror', (e) => problems.console.push(`uncaught: ${e.message}`));
      // A violation in a dedicated worker fires on the worker's own global
      // and reaches neither the page's listener nor the console, so each
      // worker gets a listener of its own, from when Playwright sees it
      // start: one raised in the worker's first moments can be missed.
      page.on('worker', (w) => {
        w.evaluate(
          () =>
            new Promise<string>((resolve) => {
              self.addEventListener('securitypolicyviolation', (e) => resolve(`worker ${e.violatedDirective} ${e.blockedURI}`), { once: true });
            }),
        ).then(
          (v) => problems.csp.push(v),
          () => {}, // the worker ended first
        );
      });
      await page.addInitScript(() => {
        window.__cspViolations = [];
        document.addEventListener('securitypolicyviolation', (e) => {
          window.__cspViolations?.push(`${e.violatedDirective} ${e.blockedURI}`);
        });
      });
      await use(problems);
      if (!page.isClosed()) problems.csp.push(...(await page.evaluate(() => window.__cspViolations ?? []).catch(() => [])));
      expect(problems.console, 'console errors').toEqual([]);
      expect(problems.csp, 'Content-Security-Policy violations').toEqual([]);
    },
    { auto: true },
  ],
});

// The dev server's window.__xlwv, as far as these tests read it.
interface Xlwv {
  state(): {
    status: string;
    playing: boolean;
    look: string;
    volume: { level: number; muted: boolean };
    skipped: unknown[];
    time: number;
  };
  live(): { time: number; frame: number; renders: number };
  settled(): Promise<void>;
}

export async function playerState(page: Page): Promise<ReturnType<Xlwv['state']>> {
  return page.evaluate(() => (window as unknown as { __xlwv: Xlwv }).__xlwv.state());
}

export async function liveTime(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __xlwv: Xlwv }).__xlwv.live().time);
}

// Waits until the player has a sequence loaded and has drawn a frame of it.
export async function waitFirstFrame(page: Page, timeout = 30_000): Promise<void> {
  await page.waitForFunction(
    () => {
      const x = (window as unknown as { __xlwv?: Xlwv }).__xlwv;
      return x !== undefined && x.state().status === 'ready' && x.live().frame >= 0;
    },
    undefined,
    { timeout },
  );
}

// The same, and until every part of the show is here and drawn: a Skull's
// meshes come after its first frame.
export async function waitReady(page: Page, timeout = 30_000): Promise<void> {
  await waitFirstFrame(page, timeout);
  await page.evaluate(async () => {
    await (window as unknown as { __xlwv: Xlwv }).__xlwv.settled();
    // The frame that shows the last of them.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
}

// Goes to a time of a paused show, and waits until the frame at that time is
// on screen: the player draws it in the tick that shows it.
export async function seek(page: Page, seconds: number, stepMs: number): Promise<void> {
  type Seek = { __xlwv: { player: { seek(s: number): void }; live(): { frame: number } } };
  await page.evaluate((s) => (window as unknown as Seek).__xlwv.player.seek(s), seconds);
  await expect.poll(() => page.evaluate(() => (window as unknown as Seek).__xlwv.live().frame)).toBe(Math.round((seconds * 1000) / stepMs));
}

// Picks files through the open screen's Choose files button.
export async function chooseFiles(page: Page, files: string[]): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose files' }).click();
  await (await chooser).setFiles(files);
}
