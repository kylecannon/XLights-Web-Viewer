// The demo song's credit in the app, where CC BY 4.0 asks for it: the App on
// a FakePlayer, rendered to markup through vite (as test/tour-render.test.ts
// does) with its Status drawer open, shows the credit word for word under
// "Music" with both links live, and shows no Music section without one. And
// the page (src/web/app.tsx, which runs only in a browser) hands the App the
// credit while the demo is the show on screen, and nothing once another show
// is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { Plugin } from 'vite';
import { creditText, SONG_CREDIT } from '../src/web/demo/song.ts';
import type { CreditPart } from '../src/web/demo/song.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

// The App opens with no drawer; for the render, it opens with the Status
// drawer, as a click on Status would leave it.
const PANEL_FROM = "useState<Panel>('none')";
const openStatus: Plugin = {
  name: 'open-status-drawer',
  enforce: 'pre',
  transform(code, id) {
    if (!id.endsWith('/src/web/ui/App.tsx')) return null;
    assert.equal(code.split(PANEL_FROM).length - 1, 1, `App.tsx has ${PANEL_FROM} once`);
    return code.replace(PANEL_FROM, "useState<Panel>('status')");
  },
};

async function renderWith(credits: (readonly CreditPart[] | undefined)[]): Promise<string[]> {
  const server = await createServer({
    configFile: false,
    root: ROOT,
    logLevel: 'error',
    appType: 'custom',
    plugins: [openStatus],
    server: { middlewareMode: true, hmr: false, ws: false },
    resolve: { preserveSymlinks: true },
    ssr: { external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/server'] },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { App } = await server.ssrLoadModule('/src/web/ui/App.tsx');
    const { FakePlayer } = await server.ssrLoadModule('/src/web/ui/fake-player.ts');
    const entry = (id: string) => ({ id, name: id, folder: '', size: 1, hasAudio: true });
    const noop = (): void => {};
    return credits.map((credit) =>
      renderToStaticMarkup(
        createElement(App, {
          player: new FakePlayer({ loaded: true, label: 'One' }),
          catalogue: [entry('One')],
          currentId: 'One',
          devShowAvailable: false,
          onPickFolder: noop,
          onPickFiles: noop,
          onDrop: noop,
          onOpenDevShow: noop,
          onChooseSequence: noop,
          credit,
        }),
      ),
    );
  } finally {
    await server.close();
  }
}

const textOf = (html: string): string =>
  html
    .replace(/<[^>]*>/g, '')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&');

test('credit: the Status drawer shows the demo song\'s credit word for word under "Music", both links live in a new tab; none without a credit', async () => {
  const [withCredit, without] = await renderWith([SONG_CREDIT, undefined]);
  const drawer = '<aside class="drawer" aria-label="Status"';
  assert.ok(withCredit.includes(drawer), 'the Status drawer is open');
  const music = withCredit.indexOf('>Music</h3>');
  assert.ok(music > 0, 'a Music heading');
  const para = /<p class="status-credit">([\s\S]*?)<\/p>/.exec(withCredit.slice(music));
  assert.ok(para, 'the credit paragraph under it');
  assert.equal(textOf(para[1]), creditText());
  for (const href of ['https://creativecommons.org/licenses/by/4.0/', 'https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100187']) {
    const escaped = href.replaceAll('&', '&amp;');
    assert.ok(para[1].includes(`<a href="${escaped}" target="_blank" rel="noopener noreferrer">${escaped}</a>`), `a link to ${href}`);
  }
  assert.ok(without.includes(drawer), 'the Status drawer is open without a credit too');
  assert.ok(!without.includes('>Music</h3>'), 'no Music section without a credit');
  assert.ok(!without.includes('status-credit'), 'no credit paragraph without a credit');
});

test('credit: the page gives the App the demo\'s credit while the demo is the show on screen, and none once another show is', () => {
  const page = fs.readFileSync(path.join(ROOT, 'src/web/app.tsx'), 'utf8');
  // The demo's folder keeps its credit from the module that made it.
  assert.match(page, /credit = demo\.SONG_CREDIT;/);
  assert.match(page, /demoFit = \{ folder, name: cameraName, fit: show\.camera, credit, song \};/);
  // Forgotten when another folder opens.
  assert.match(page, /if \(demoFit && folder !== demoFit\.folder\) demoFit = null;/);
  // Every sequence put on screen sets the credit: the demo's while its folder
  // is the one shown, else none.
  assert.match(page, /const demoOnScreen = demoFit !== null && shown\.folder === demoFit\.folder \? demoFit : null;/);
  assert.equal(page.match(/ui\.update\(\{ credit: /g)?.length, 1, 'one place sets the credit');
  assert.match(page, /ui\.update\(\{ credit: demoOnScreen\?\.credit \}\);/);
});
