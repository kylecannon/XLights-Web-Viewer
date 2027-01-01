// Vite: dev server, preview server and the production build of src/web.
// Both servers bind to 127.0.0.1 only and serve the show folder named by
// XLWV_SHOW under /__show/ (tools/show-route.ts). The dev server also sends the
// sequence playing to the lights when the page asks (tools/live-output.ts).
//
// The build is the viewer page only, for hosting (docs/deploying.md "The
// build"): minified for build.target, no source maps unless
// XLWV_SOURCEMAP=1, src/web/public copied as is (_headers, 404.html), the
// licence files written from LICENSE, node_modules and licenses/. It ships no
// source (docs/deploying.md "Source code and licences"), the shaders' comments included
// (tools/shader-comments.ts). It then checks what it wrote
// (tools/check-dist.ts) and fails on any problem, a file that ships source
// included.
import fs from 'node:fs';
import path from 'node:path';
import { build, defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { showRoute } from './tools/show-route.ts';
import { liveOutput } from './tools/live-output.ts';
import { isolationHeaders, pagesPreview } from './tools/pages-headers.ts';
import { checkDist, LICENSE_FILE, PORTED_NOTICES, SONG_NOTICE, START_FILE, THIRD_PARTY_FILE } from './tools/check-dist.ts';
import { stripShaderComments } from './tools/shader-comments.ts';

const projectRoot = import.meta.dirname;
const webRoot = path.join(projectRoot, 'src/web');
const devDir = path.join(webRoot, 'dev');

// The browsers the build is for. Vite's default, stated: Chrome and Edge 111,
// Firefox 114, Safari and iOS 16.4. The page needs WebGL2 and
// DecompressionStream, so Safari 16.4 is its floor anyway.
const BROWSERS = ['chrome111', 'edge111', 'firefox114', 'safari16.4', 'ios16.4'];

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

// The shaders' comments out of the project's modules (tools/shader-comments.ts),
// on the dev server and in the build alike. A plugin of the normal order sees
// the modules after Vite has compiled their TypeScript.
function shaderComments(): Plugin {
  const src = path.join(projectRoot, 'src') + path.sep;
  return {
    name: 'xlwv-shader-comments',
    transform(code, id) {
      const file = id.split('?')[0];
      if (!file.startsWith(src) || !/\.tsx?$/.test(file)) return null;
      const out = stripShaderComments(code, path.relative(projectRoot, file));
      // Every line keeps its place and its code's columns, so the map before
      // this step still holds.
      return out === code ? null : { code: out, map: null };
    },
  };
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

// src/web/start.ts as start.js, which index.html runs before it asks for
// anything else: a plain script, since a module would wait for the page, and
// one file under a fixed name, which every deploy has.
function startScript(): Plugin {
  return {
    name: 'xlwv-start-script',
    apply: 'build',
    async generateBundle() {
      const built = await build({
        configFile: false,
        logLevel: 'warn',
        build: {
          write: false,
          copyPublicDir: false,
          target: BROWSERS,
          minify: true,
          lib: { entry: path.join(webRoot, 'start.ts'), formats: ['iife'], name: 'xlwvStart' },
        },
      });
      const [out] = (Array.isArray(built) ? built : [built]).flatMap((b) => ('output' in b ? b.output : []));
      if (out?.type !== 'chunk') this.error('src/web/start.ts gave no script');
      this.emitFile({ type: 'asset', fileName: START_FILE, source: out.code });
    },
    transformIndexHtml: () => [{ tag: 'script', attrs: { src: `./${START_FILE}` }, injectTo: 'head-prepend' }],
  };
}

// After the files are written: the demo show's song and its credit
// (licenses/demo-song.md), then the project's copyright and the notices of
// the code ported by hand (licenses/ported-code.md), go at the end of the
// third-party licences, which build.license writes from node_modules only;
// then the checks a deployable build must pass.
function finishDist(): Plugin {
  return {
    name: 'xlwv-finish-dist',
    apply: 'build',
    writeBundle(options) {
      const dir = options.dir ?? path.join(projectRoot, 'dist');
      for (const notice of [SONG_NOTICE, PORTED_NOTICES]) fs.appendFileSync(path.join(dir, THIRD_PARTY_FILE), fs.readFileSync(path.join(projectRoot, notice), 'utf8'));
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
    shaderComments(),
    projectLicense(),
    startScript(),
    finishDist(),
    showRoute(process.env.XLWV_SHOW),
    pagesPreview(),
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
    target: BROWSERS,
    minify: true,
    cssMinify: true,
    sourcemap,
    // One page and its bundle; the demo show (a dynamic import), its web
    // worker (src/web/demo/worker.ts, one self-contained script) and its song
    // (src/web/demo/jingle-bells.mp3, a hashed asset it fetches) load only
    // when asked for. The built page has no <link rel=modulepreload>, so the
    // polyfill for it would do nothing.
    modulePreload: { polyfill: false },
    // The Label fonts (src/web/label-fonts) and xLights' moving head, Skull
    // and controller meshes (packed in src/web/meshpacks, their textures in
    // src/web/meshobjects) stay files of their own, however small, so a show
    // that draws none of them never loads them (src/web/label-fonts.ts,
    // src/web/builtin-meshes.ts).
    assetsInlineLimit: (file) =>
      ['label-fonts', 'meshpacks', 'meshobjects'].some((dir) => file.startsWith(path.join(webRoot, dir) + path.sep)) ? false : undefined,
    // The viewer is one script the page needs whole before it can draw;
    // splitting it would not load anything later. tools/check-dist.ts holds
    // its gzipped size to a limit (FIRST_LOAD_MAX_BYTES).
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
