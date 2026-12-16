// The tour's anchors in the interface as it renders, not as its source reads:
// the App on a FakePlayer, rendered to markup through vite (which compiles the
// .tsx; node alone cannot). Each anchor is on exactly one element; the bar's
// first row carries data-tour-clear and holds the controls the card must not
// cover, and the timeline is outside it. Where the card goes for those boxes
// is test/tour.test.ts (placeCard).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { TOUR_ATTR, TOUR_CLEAR_ATTR, TOUR_FOCUS_FALLBACK, TOUR_STEPS } from '../src/web/ui/tour.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

async function renderApp(): Promise<string> {
  const server = await createServer({
    configFile: false,
    root: ROOT,
    logLevel: 'error',
    appType: 'custom',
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
    return renderToStaticMarkup(
      createElement(App, {
        player: new FakePlayer({ loaded: true, label: 'One' }),
        catalogue: [entry('One'), entry('Two')],
        currentId: 'One',
        devShowAvailable: false,
        onPickFolder: noop,
        onPickFiles: noop,
        onDrop: noop,
        onOpenDevShow: noop,
        onChooseSequence: noop,
      }),
    );
  } finally {
    await server.close();
  }
}

// The element whose start tag holds the text at `at`: [start, end) in html.
function elementAround(html: string, at: number): { start: number; end: number } {
  const start = html.lastIndexOf('<', at);
  const tag = /^<([a-z0-9]+)/.exec(html.slice(start))?.[1];
  assert.ok(tag, 'a start tag');
  const open = new RegExp(`<${tag}[\\s>]|</${tag}>`, 'g');
  open.lastIndex = start + 1;
  let depth = 1;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    depth += m[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return { start, end: m.index + m[0].length };
  }
  throw new Error(`<${tag}> never closes`);
}

test('tour: each anchor renders on exactly one element; the bar row marked clear holds the controls, not the timeline', async () => {
  const html = await renderApp();
  const anchors = [...new Set(TOUR_STEPS.map((s) => s.anchor).filter((a) => a !== undefined)), TOUR_FOCUS_FALLBACK];
  const at = new Map<string, number>();
  for (const a of anchors) {
    const hits = html.split(`${TOUR_ATTR}="${a}"`).length - 1;
    assert.equal(hits, 1, `${TOUR_ATTR}="${a}" rendered ${hits} times`);
    at.set(a, html.indexOf(`${TOUR_ATTR}="${a}"`));
  }
  assert.equal(html.split(`${TOUR_CLEAR_ATTR}=""`).length - 1, 1, `${TOUR_CLEAR_ATTR} rendered once`);
  const row = elementAround(html, html.indexOf(`${TOUR_CLEAR_ATTR}=""`));
  for (const a of ['play', 'look', 'models', 'help', 'sequences']) {
    const i = at.get(a) ?? -1;
    assert.ok(i > row.start && i < row.end, `${a} is inside the row the card keeps clear of`);
  }
  const t = at.get('timeline') ?? -1;
  assert.ok(t > row.end, 'the timeline is below that row, outside it');
});
