// Loads the script that fetches the site's own meshes and fonts
// (site-parts.ts), a chunk of its own that the open screen does without. The
// page asks for it once it is idle (app.tsx), so a tab still open when the site
// changes, which takes the old scripts away, or when the connection goes has it
// already.

export type SiteParts = typeof import('./site-parts.ts');

const load = (): Promise<SiteParts> => import('./site-parts.ts');

export async function siteParts(): Promise<SiteParts> {
  try {
    return await load();
  } catch (err) {
    // The browser's cache may hold a 404 for a year (docs/deploying.md "Response
    // headers"), for a reload of the page too: the server is asked, once.
    // Chrome and Firefox name the script in the error.
    const url = /https?:\S+/.exec(String(err))?.[0];
    try {
      if (url && (await fetch(url, { cache: 'reload' })).ok) return await load();
    } catch {
      // said below
    }
    throw new Error('a part of this page could not be downloaded; reload the page');
  }
}
