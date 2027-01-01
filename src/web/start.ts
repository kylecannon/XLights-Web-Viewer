// The first thing the built page runs: start.js, a name no deploy changes
// (vite.config.ts startScript; the dev server has no need of it). While a
// deploy spreads, a location may not have the page's new script or style yet,
// or no longer have the old one, and the browser keeps that 404 for a year
// (docs/deploying.md "Response headers"). So when one of the two does not
// come, this asks the server for it again, past the browser's cache, and then
// for the whole page, which may name others by now.

// The waits between tries, 15 s in all. The count is in the tab's history
// entry, which a reload keeps, so a file that never comes ends in the words
// below and not in a page that reloads forever.
const WAITS_MS = [1000, 2000, 4000, 8000];
type Kept = { startTries?: number } | null;

const assets = new URL('./assets/', location.href).href;
const missing = new Set<string>();

const keep = (tries: number): void => history.replaceState(tries > 0 ? { startTries: tries } : null, '');

function say(text: string): void {
  const at = document.querySelector('[data-start]') ?? document.createElement('p');
  at.setAttribute('data-start', '');
  at.setAttribute('role', 'alert');
  at.textContent = text;
  if (document.body) document.body.prepend(at);
  else addEventListener('DOMContentLoaded', () => document.body.prepend(at), { once: true });
}

// Asks for all that did not come, past the browser's cache: whether it is there
// now, or null when there was no answer at all.
async function ask(): Promise<boolean | null> {
  const got = await Promise.all([...missing].map((url) => fetch(url, { cache: 'reload' }).then((answer) => answer.ok, () => null)));
  return got.includes(null) ? null : !got.includes(false);
}

async function again(): Promise<void> {
  for (let n = (history.state as Kept)?.startTries ?? 0; n < WAITS_MS.length; n++) {
    let there = await ask();
    // From the third try also when it is there: twice that was of no use.
    if (!there || n > 1) {
      say('Part of this page has not arrived. Trying again…');
      await new Promise((r) => setTimeout(r, WAITS_MS[n]));
      there = await ask(); // or the reload would get the old answer from the cache
    }
    // No answer is the connection: a reload would only lose the page.
    if (there === null) continue;
    keep(n + 1);
    location.reload();
    return;
  }
  keep(0); // the person's own reload starts over
  say('This page could not be loaded. Check your connection, then reload it.');
}

// An error on an element does not bubble; the capture phase sees it.
const onError = (e: Event): void => {
  const el = e.target;
  const url = el instanceof HTMLScriptElement ? el.src : el instanceof HTMLLinkElement ? el.href : '';
  if (!url.startsWith(assets)) return;
  missing.add(url);
  if (missing.size === 1) void again();
};
addEventListener('error', onError, true);

// Everything came. What the page loads later looks after itself (site-code.ts).
addEventListener('load', () => {
  removeEventListener('error', onError, true);
  if (missing.size === 0 && (history.state as Kept)?.startTries) keep(0);
});
