// Vite: dev server, preview server and the production build of src/web.
// Both servers bind to 127.0.0.1 only and serve the show folder named by
// XLWV_SHOW under /__show/ (tools/show-route.ts). The dev server also sends the
// sequence playing to the lights when the page asks (tools/live-output.ts).
//
// The build is the viewer page only, for hosting (README "Deploying to
// Cloudflare Pages"): minified for build.target, no source maps unless
// XLWV_SOURCEMAP=1, src/web/public copied as is (_headers, 404.html), the
// licence files written from LICENSE, node_modules and licenses/, and the
// source as `git archive HEAD`. It then checks what it wrote
// (tools/check-dist.ts) and fails on any problem.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { showRoute } from './tools/show-route.ts';
import { liveOutput } from './tools/live-output.ts';
import { isolationHeaders, pagesPreview } from './tools/pages-headers.ts';
import { checkDist, LICENSE_FILE, PORTED_NOTICES, SOURCE_FILE, SOURCE_PREFIX, THIRD_PARTY_FILE } from './tools/check-dist.ts';

const projectRoot = import.meta.dirname;
const webRoot = path.join(projectRoot, 'src/web');
const devDir = path.join(webRoot, 'dev');

// XLWV_PREVIEW_SHOW=1 builds a page that asks the server for its show and has
// window.__xlwv, for `XLWV_SHOW=... pnpm preview`; never one to deploy.
const previewShow = process.env.XLWV_PREVIEW_SHOW === '1';
const sourcemap = process.env.XLWV_SOURCEMAP === '1';

// The viewer, plus each test page under src/web/dev on the dev server only:
// they stay out of the build.
function pages(withDev: boolean): Record<string, string> {
  const input: Record<string, string> = { index: path.join(webRoot, 'index.html') };
  if (!withDev) return input;
  for (const name of fs.readdirSync(devDir).sort()) {
    if (name.endsWith('.html')) input[`dev/${name.slice(0, -5)}`] = path.join(devDir, name);
  }
  return input;
}

// The project's own licence (GPL-3.0), from the LICENSE at the repo root.
function projectLicense(): Plugin {
  return {
    name: 'xlwv-project-license',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: LICENSE_FILE, source: fs.readFileSync(path.join(projectRoot, 'LICENSE'), 'utf8') });
    },
  };
}

// The complete source of the build (GPL-3.0 section 6(d)), offered beside it
// and linked from the page: the committed tree, so it needs the git checkout.
// A build from a tree with uncommitted changes ships HEAD's source with a
// bundle made from more; `pnpm build:pages` refuses such a tree.
function sourceArchive(): Plugin {
  return {
    name: 'xlwv-source-archive',
    apply: 'build',
    generateBundle() {
      let source: Buffer;
      try {
        source = execFileSync('git', ['archive', '--format=tar.gz', `--prefix=${SOURCE_PREFIX}`, 'HEAD'], { cwd: projectRoot, maxBuffer: 256 << 20 });
      } catch (err) {
        this.error(`The build ships its source as \`git archive HEAD\` (${SOURCE_FILE}) and needs a git checkout with a commit: ${(err as Error).message}`);
      }
      const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: projectRoot, encoding: 'utf8' }).trim();
      if (dirty !== '') this.warn(`${SOURCE_FILE} is HEAD, but the working tree has changes the bundle may hold; commit them before deploying.`);
      this.emitFile({ type: 'asset', fileName: SOURCE_FILE, source });
    },
  };
}

// After the files are written: the project's copyright and the notices of the
// code ported by hand (licenses/ported-code.md) go at the end of the
// third-party licences, which build.license writes from node_modules only;
// then the checks a deployable build must pass.
function finishDist(): Plugin {
  return {
    name: 'xlwv-finish-dist',
    apply: 'build',
    writeBundle(options) {
      const dir = options.dir ?? path.join(projectRoot, 'dist');
      fs.appendFileSync(path.join(dir, THIRD_PARTY_FILE), fs.readFileSync(path.join(projectRoot, PORTED_NOTICES), 'utf8'));
      const problems = checkDist(dir, { root: projectRoot, sourcemap, previewShow, show: process.env.XLWV_SHOW });
      if (problems.length > 0) this.error(`The build in ${dir} is not fit to deploy:\n- ${problems.join('\n- ')}`);
      if (previewShow) this.warn('XLWV_PREVIEW_SHOW=1: this build asks the server for its show; it is for pnpm preview, not to deploy.');
    },
  };
}

export default defineConfig(({ command }) => ({
  root: webRoot,
  // Relative asset URLs in the build, so dist/ works wherever it is hosted
  // (a site's root or a folder under it); the dev server still uses '/'.
  base: './',
  input: pages(command === 'serve'),
  define: { __XLWV_PREVIEW_SHOW__: JSON.stringify(previewShow) },
  plugins: [
    react(),
    projectLicense(),
    sourceArchive(),
    finishDist(),
    showRoute(process.env.XLWV_SHOW),
    pagesPreview(process.env.XLWV_SHOW),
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
    // Vite's default, stated: Chrome and Edge 111, Firefox 114, Safari and
    // iOS 16.4. The page needs WebGL2 and DecompressionStream, so Safari 16.4
    // is its floor anyway.
    target: ['chrome111', 'edge111', 'firefox114', 'safari16.4', 'ios16.4'],
    minify: true,
    cssMinify: true,
    sourcemap,
    // One page, one bundle, no dynamic import: the built page has no
    // <link rel=modulepreload>, so the polyfill for it would do nothing.
    modulePreload: { polyfill: false },
    // The viewer is one script the page needs whole before it can draw;
    // splitting it would not load anything later. About 200 kB gzipped.
    chunkSizeWarningLimit: 800,
    // The licences of every package the bundle holds, read from node_modules.
    license: { fileName: THIRD_PARTY_FILE },
  },
  server: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: true,
    // Cross-origin isolation, for SharedArrayBuffer in workers later, as the
    // hosted page gets it: read from src/web/public/_headers.
    headers: isolationHeaders(),
    // No CORS: Vite's default lets any localhost page read responses, which
    // would expose the private show folder under /__show/ to other local sites.
    cors: false,
  },
  preview: {
    host: '127.0.0.1',
    port: 5181,
    strictPort: true,
    // Every header comes from dist/_headers (pagesPreview).
    cors: false,
  },
}));
