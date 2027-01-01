// Where the browser tests write: the made-up shows (e2e/shows.ts writes them,
// the specs and playwright.config.ts read them) and the preview's build, all
// under local/, which git ignores.

import path from 'node:path';

export const E2E_DIR = path.join(import.meta.dirname, '..', 'local', 'e2e');
export const SERVER_SHOW = path.join(E2E_DIR, 'server-show');
export const GALLERY_DIR = path.join(E2E_DIR, 'gallery');
export const DRAWING_DIR = path.join(E2E_DIR, 'drawing');
// The build the preview server serves: kept out of dist/, which holds the
// build to deploy.
export const PREVIEW_DIST = path.join(E2E_DIR, 'dist');
// Read, never written: the shows in git (docs/development.md "Shows to open").
export const SHOWS_DIR = path.join(import.meta.dirname, '..', 'test', 'shows');
