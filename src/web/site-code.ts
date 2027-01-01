// Loads the page's scripts that come after its first one: here the one that
// fetches the site's own meshes and fonts (site-parts.ts), a chunk of its own
// that the open screen does without. The page asks for that one once it is idle
// (app.tsx), so a tab still open when the site changes, which takes the old
// scripts away, or when the connection goes has it already.

export type SiteParts = typeof import('./site-parts.ts');

// Asks the server for a script that the browser's cache holds only a 404 for,
// then for the ones it imports: an error names the first script, whichever of
// them it was that did not come.
async function askAgain(url: string, asked: Set<string>): Promise<void> {
  if (asked.has(url)) return;
  asked.add(url);
  let answer = await fetch(url);
  if (!answer.ok) answer = await fetch(url, { cache: 'reload' });
  const code = await answer.text();
  await Promise.all([...code.matchAll(/(?:from|import)"(\.\/[^"]+)"/g)].map((m) => askAgain(new URL(m[1], url).href, asked)));
}

// A script of the page's, by its import(). The browser's cache may hold a 404
// for a year (docs/deploying.md "Response headers"), for a reload of the page
// too: after a failure the server is asked, once.
export async function pageScript<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (err) {
    // Chrome and Firefox name the script in the error.
    const url = /https?:\S+/.exec(String(err))?.[0];
    try {
      if (url) {
        await askAgain(url, new Set());
        return await load();
      }
    } catch {
      // said below
    }
    throw new Error('a part of this page could not be downloaded; reload the page');
  }
}

export const siteParts = (): Promise<SiteParts> => pageScript(() => import('./site-parts.ts'));
