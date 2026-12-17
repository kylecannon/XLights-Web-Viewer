// Where the browser tests' made-up shows are written (e2e/shows.ts) and read
// (the specs): under local/, which git ignores.

import path from 'node:path';

export const E2E_DIR = path.join(import.meta.dirname, '..', 'local', 'e2e');
export const SERVER_SHOW = path.join(E2E_DIR, 'server-show');
export const GALLERY_DIR = path.join(E2E_DIR, 'gallery');
