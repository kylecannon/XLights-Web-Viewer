// Vite: dev server, preview server and the production build of src/web.
// Both servers bind to 127.0.0.1 only and serve the show folder named by
// XLWV_SHOW under /__show/ (tools/show-route.ts). The dev server also sends the
// sequence playing to the lights when the page asks (tools/live-output.ts).
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { showRoute } from './tools/show-route.ts';
import { liveOutput } from './tools/live-output.ts';

const projectRoot = import.meta.dirname;
const webRoot = path.join(projectRoot, 'src/web');
const devDir = path.join(webRoot, 'dev');

// Every page: the viewer plus each test page under src/web/dev.
const input: Record<string, string> = { index: path.join(webRoot, 'index.html') };
for (const name of fs.readdirSync(devDir).sort()) {
  if (name.endsWith('.html')) input[`dev/${name.slice(0, -5)}`] = path.join(devDir, name);
}

// Cross-origin isolation, for SharedArrayBuffer in workers later. Everything
// the page loads (scripts, the show route, picked files as blobs) is same-origin.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  root: webRoot,
  // Relative asset URLs in the build, so dist/ works wherever it is hosted
  // (a site's root or a folder under it); the dev server still uses '/'.
  base: './',
  input,
  plugins: [
    react(),
    showRoute(process.env.XLWV_SHOW),
    liveOutput({
      showDir: process.env.XLWV_SHOW,
      ddpTarget: process.env.XLWV_DDP_TARGET,
      fppUrl: process.env.XLWV_FPP_URL,
      logFile: process.env.XLWV_LIVE_LOG,
    }),
  ],
  build: {
    outDir: path.join(projectRoot, 'dist'),
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: true,
    headers: isolation,
    // No CORS: Vite's default lets any localhost page read responses, which
    // would expose the private show folder under /__show/ to other local sites.
    cors: false,
  },
  preview: {
    host: '127.0.0.1',
    port: 5181,
    strictPort: true,
    headers: isolation,
    cors: false,
  },
});
