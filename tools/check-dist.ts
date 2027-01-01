// The checks a production build must pass before it is deployed. The build
// runs them on what it wrote and fails on any problem (vite.config.ts
// finishDist), so both ways of deploying check what they ship;
// test/dist.test.ts runs each as a test. Each returns its problems, empty when
// the build is right. The build ships no source: the page links the public
// repository instead (docs/deploying.md "Source code and licences"), and one
// check refuses anything that would carry source.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync, inflateSync } from 'node:zlib';
import { fileText, findLeaks, showTerms, walkFiles } from './show-terms.ts';
import { headersFor, parseHeaders } from './pages-headers.ts';
import { meshDifference } from './mesh-packs.ts';
import { decodeFaces } from '../src/web/mesh-pack-faces.ts';
import { parseObj } from '../src/web/mesh.ts';
import { MESH_PACKS } from '../src/web/meshpacks/index.ts';

// The files beside index.html that the page links (src/web/ui/Notices.tsx).
export const LICENSE_FILE = 'LICENSE.txt';
export const THIRD_PARTY_FILE = 'THIRD-PARTY-LICENSES.txt';
// The page's first script (src/web/start.ts), under a name no deploy changes.
export const START_FILE = 'start.js';
// Appended to THIRD_PARTY_FILE, which build.license writes from node_modules
// only: the demo show's song and its credit, then the project's copyright and
// the code ported by hand from other projects.
export const SONG_NOTICE = 'licenses/demo-song.md';
export const PORTED_NOTICES = 'licenses/ported-code.md';
// The demo show's song, which the build ships as the one asset that is
// neither script nor style.
export const DEMO_SONG = 'src/web/demo/jingle-bells.mp3';
// The Label fonts (tools/label-fonts.ts), each shipped as an asset of its own,
// fetched only for a show with a Label: label-font-<size>.png and
// label-font-metrics.json, the very files in this folder.
export const LABEL_FONTS_DIR = 'src/web/label-fonts';
const LABEL_FONT_ASSET = /^assets\/(label-font-(?:\d+|metrics))-[A-Za-z0-9_-]{8}\.(png|json)$/;
// xLights' moving head, Skull and controller meshes (src/web/builtin-meshes.ts),
// fetched only for a show that draws them: a pack of each .obj in MESHES_DIR
// (PACKS_DIR, made by tools/mesh-packs.ts), and the .jpg textures themselves.
// No .obj ships, as Cloudflare sends one uncompressed, and no .mtl, whose text
// is in the script. Files of the same name and bytes (the Skull's head and jaw
// share a texture) ship as the one asset Vite makes of them.
export const MESHES_DIR = 'src/web/meshobjects';
export const PACKS_DIR = 'src/web/meshpacks';
const MESH_ASSET = /^assets\/([A-Za-z0-9_]+)-[A-Za-z0-9_-]{8}\.(mesh|jpg)$/;
// The most all the packs may come to: 593,993 bytes today, of which a show
// with a Skull fetches 521 KB.
export const PACKS_MAX_BYTES = 700_000;
// The most a visitor downloads before the open screen shows, gzipped: the
// page, its two scripts and its style. About 273,000 bytes today; Cloudflare's
// brotli makes it some 40,000 less.
export const FIRST_LOAD_MAX_BYTES = 274_000;

// The files in dir with one of these endings, as their paths under it, at any
// depth.
function filesUnder(dir: string, ends: RegExp): string[] {
  if (!fs.existsSync(dir)) return [];
  const walk = (rel: string): string[] =>
    fs
      .readdirSync(path.join(dir, rel), { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.'))
      .flatMap((e) => (e.isDirectory() ? walk(path.posix.join(rel, e.name)) : [path.posix.join(rel, e.name)]));
  return walk('').filter((f) => ends.test(f)).sort();
}

// What is wrong with the packs in the source: one for each .obj, giving back
// exactly the mesh parseObj reads from it, at the length the page expects.
// The build's own check of them, read once in a run.
const packsByRoot = new Map<string, string[]>();
function packProblems(root: string): string[] {
  const known = packsByRoot.get(root);
  if (known) return known;
  const p: string[] = [];
  const objs = filesUnder(path.join(root, MESHES_DIR), /\.obj$/);
  const packs = filesUnder(path.join(root, PACKS_DIR), /\.mesh$/);
  const again = 'run node tools/mesh-packs.ts';
  if (JSON.stringify(objs.map((f) => f.replace(/\.obj$/, '.mesh'))) !== JSON.stringify(packs)) p.push(`the packs in ${PACKS_DIR} (${packs.join(', ')}) are not one for each .obj of ${MESHES_DIR}: ${again}`);
  for (const f of objs.filter((x) => packs.includes(x.replace(/\.obj$/, '.mesh')))) {
    const pack = fs.readFileSync(path.join(root, PACKS_DIR, f.replace(/\.obj$/, '.mesh')));
    const about = MESH_PACKS[f];
    if (about?.bytes !== pack.length) p.push(`${f}: its pack is ${pack.length} bytes, and ${PACKS_DIR}/index.ts says ${about?.bytes}: ${again}`);
    try {
      const raw = new Uint8Array(inflateSync(pack));
      const text = fs.readFileSync(path.join(root, MESHES_DIR, f), 'utf8');
      const differs = meshDifference(about?.kind === 'faces' ? decodeFaces(raw) : parseObj(new TextDecoder().decode(raw)), parseObj(text));
      if (differs !== '') p.push(`${f}: its pack does not give back its ${differs}: ${again}`);
    } catch (err) {
      p.push(`${f}: its pack does not unpack (${(err as Error).message}): ${again}`);
    }
  }
  packsByRoot.set(root, p);
  return p;
}
// Words of Send to lights, in each of its files: none is in a build.
export const LIGHTS_ONLY = ['lights-guard', 'Send this show to the lights', 'lights-switch', 'lights-chip', 'Send this sequence to the lights', 'blacks the lights out'];
const isCode = (f: string): boolean => f === START_FILE || /^assets\/.*\.(js|css)$/.test(f);

export interface DistOptions {
  root: string; // the project
  sourcemap: boolean; // XLWV_SOURCEMAP=1: maps are allowed
  previewShow: boolean; // XLWV_PREVIEW_SHOW=1: the dev-show request is allowed
  show: string | undefined; // XLWV_SHOW: look for its names
}

export interface Dist {
  dir: string;
  files: string[]; // relative to dir, '/'-separated, sorted
  read(rel: string): string;
  bundle(): string; // every script and style
  bytes(rel: string): Buffer;
}

export function openDist(dir: string): Dist {
  const abs: string[] = [];
  walkFiles(dir, () => false, abs);
  const files = abs.map((f) => path.relative(dir, f).split(path.sep).join('/')).sort();
  const read = (rel: string): string => fs.readFileSync(path.join(dir, rel), 'utf8');
  return {
    dir,
    files,
    read,
    bundle: () => files.filter(isCode).map(read).join('\n'),
    bytes: (rel) => fs.readFileSync(path.join(dir, rel)),
  };
}

export interface Check {
  name: string;
  run(d: Dist, o: DistOptions): string[];
}

// A file that ships source, by name: an archive, a source map, TypeScript.
export const ARCHIVE_NAME = /\.(tgz|tar|gz|zip|bz2|xz|7z)$/i;
export const TYPESCRIPT_NAME = /\.(ts|tsx|mts|cts)$/i;
// An archive by its first bytes, whatever its name: gzip, zip, bzip2, xz, 7z,
// and tar's "ustar" at offset 257.
const ARCHIVE_MAGIC: [number, number[]][] = [
  [0, [0x1f, 0x8b]],
  [0, [0x50, 0x4b, 0x03, 0x04]],
  [0, [0x42, 0x5a, 0x68]],
  [0, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]],
  [0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]],
  [257, [0x75, 0x73, 0x74, 0x61, 0x72]],
];

function isArchive(file: string): boolean {
  const head = Buffer.alloc(262);
  const fd = fs.openSync(file, 'r');
  let n: number;
  try {
    n = fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  return ARCHIVE_MAGIC.some(([at, bytes]) => at + bytes.length <= n && bytes.every((b, i) => head[at + i] === b));
}

// Every file and folder under src/ and tools/, as 'src/web/app.tsx' or
// 'src/core', for finding them named in the build.
const pathsByRoot = new Map<string, Set<string>>();
export function sourcePaths(root: string): Set<string> {
  const known = pathsByRoot.get(root);
  if (known) return known;
  const out = new Set<string>();
  pathsByRoot.set(root, out);
  for (const top of ['src', 'tools']) {
    const files: string[] = [];
    const add = (rel: string) => out.add(`${top}/${rel.split(path.sep).join('/')}`);
    walkFiles(
      path.join(root, top),
      (rel, isDir) => {
        if (isDir) add(rel);
        return false;
      },
      files,
    );
    for (const f of files) add(path.relative(path.join(root, top), f));
  }
  return out;
}

// A src/ or tools/ path as a module id, a source map's `sources` or prose names
// it: after a slash, a quote or a space, never inside a longer word (devtools/).
const SOURCE_PATH = /(?<![\w.@-])(?:src|tools)\/[\w.@/-]+/g;
// A TypeScript file named any other way: from Vite's root, src/web
// (/ui/Notices.tsx), from the importing file (../core/fseq.ts), or by its
// name alone (shadow.ts). Counted when it ends a path under src/ or tools/.
const TS_PATH = /(?<![\w.@-])[\w.@/-]*[\w@-]\.(?:ts|tsx|mts|cts)(?![\w-])/g;

// Every tail of every TypeScript path under src/ and tools/, whole segments
// only: 'ui/Notices.tsx' and 'Notices.tsx' for src/web/ui/Notices.tsx.
const tailsByRoot = new Map<string, Map<string, string>>();
function sourceTails(root: string): Map<string, string> {
  const known = tailsByRoot.get(root);
  if (known) return known;
  const out = new Map<string, string>();
  for (const p of sourcePaths(root)) {
    if (!TYPESCRIPT_NAME.test(p)) continue;
    const parts = p.split('/');
    for (let i = 0; i < parts.length; i++) out.set(parts.slice(i).join('/'), p);
  }
  tailsByRoot.set(root, out);
  return out;
}

// The // comments of the TypeScript under src/ and tools/, 24 characters or
// longer, by their first 24 characters. A source file inlined into the build,
// under any key or none, carries its comments, and a shader's comments are
// source comments too; the minified code carries none.
const COMMENT_KEY = 24;
const commentsByRoot = new Map<string, Map<string, { text: string; file: string }[]>>();
function sourceComments(root: string): Map<string, { text: string; file: string }[]> {
  const known = commentsByRoot.get(root);
  if (known) return known;
  const out = new Map<string, { text: string; file: string }[]>();
  for (const file of sourcePaths(root)) {
    if (!TYPESCRIPT_NAME.test(file) || !fs.statSync(path.join(root, file)).isFile()) continue;
    for (const line of fs.readFileSync(path.join(root, file), 'utf8').split('\n')) {
      const m = /(?:^|\s)\/\/ ?(.*)$/.exec(line);
      const text = m?.[1].trim() ?? '';
      // A backslash or ${ is written another way once escaped in a string.
      if (text.length < COMMENT_KEY || /[\\]|\$\{/.test(text)) continue;
      const key = text.slice(0, COMMENT_KEY);
      out.set(key, [...(out.get(key) ?? []), { text, file }]);
    }
  }
  commentsByRoot.set(root, out);
  return out;
}

// The source comments in `text`, read with its quotes unescaped, as
// 'src/web/render/meshgpu.ts: "x 1 with a map; ..."'.
function commentsIn(text: string, root: string): string[] {
  const comments = sourceComments(root);
  const plain = text.replace(/\\(['"`])/g, '$1');
  const found = new Set<string>();
  for (let at = plain.indexOf('//'); at >= 0; at = plain.indexOf('//', at + 2)) {
    const start = plain[at + 2] === ' ' ? at + 3 : at + 2;
    for (const c of comments.get(plain.slice(start, start + COMMENT_KEY)) ?? []) {
      if (plain.startsWith(c.text, start)) found.add(`${c.file}: "${c.text.slice(0, 60)}"`);
    }
  }
  return [...found];
}

// A comment line in a script: minified code has none, so one is in a template
// string, most likely a shader's (tools/shader-comments.ts takes those out).
const SCRIPT_COMMENT = /(?:^[ \t]*|[ \t]+)\/\/(?: |$)[^\n]*/m;

// What @cloudflare/vite-plugin writes beside the site. Workers Builds' automatic
// configuration adds that plugin when Wrangler finds no valid configuration
// file where the build runs; the committed wrangler.jsonc at the repository
// root is the only way to stop it, so the setting to change is where the build
// runs, or the branch it builds. The plugin also gets in when a commit takes
// automatic configuration's edits (a configuration pull request from
// Cloudflare, or `wrangler setup` run locally), and then the fix is in the code.
export const CLOUDFLARE_PLUGIN_FILES = ['wrangler.json', '.assetsignore'];
export const AUTOCONFIG_HINT =
  "Cloudflare's automatic configuration added @cloudflare/vite-plugin to this build. It runs when Wrangler finds no valid wrangler.jsonc where the build runs: in the Worker's Settings > Build, set Root directory to empty (the repository root, which holds wrangler.jsonc), and build only branches that have wrangler.jsonc. If the commit itself has the plugin (merged from Cloudflare's configuration pull request or from `wrangler setup`), take @cloudflare/vite-plugin and wrangler out of package.json and pnpm-lock.yaml and cloudflare() out of vite.config.ts (docs/deploying.md \"Cloudflare Workers, Git integration\")";

export const CHECKS: Check[] = [
  {
    name: 'the build is the viewer page, its assets, the host files and the licences: nothing else',
    run(d, o) {
      const p: string[] = [];
      const top = d.files.filter((f) => !f.startsWith('assets/'));
      const want = ['404.html', LICENSE_FILE, START_FILE, THIRD_PARTY_FILE, '_headers', 'index.html'].sort();
      if (JSON.stringify(top) !== JSON.stringify(want)) p.push(`top-level files ${top.join(', ')}; want ${want.join(', ')}`);
      const injected = top.filter((f) => CLOUDFLARE_PLUGIN_FILES.includes(f));
      if (injected.length > 0) p.push(`${injected.join(', ')}: ${AUTOCONFIG_HINT}`);
      const assets = d.files.filter((f) => f.startsWith('assets/'));
      if (assets.length < 2) p.push(`assets: ${assets.join(', ')}`);
      // One folder deep, content-hashed names, scripts and styles, and the
      // demo's song: one MP3, the very file in the source.
      const re = o.sourcemap ? /^assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(js|css|js\.map)$/ : /^assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(js|css)$/;
      const songs = assets.filter((a) => /^assets\/jingle-bells-[A-Za-z0-9_-]{8}\.mp3$/.test(a));
      const fonts = assets.filter((a) => LABEL_FONT_ASSET.test(a));
      const meshes = assets.filter((a) => MESH_ASSET.test(a));
      for (const a of assets) if (!re.test(a) && !songs.includes(a) && !fonts.includes(a) && !meshes.includes(a)) p.push(`unexpected asset ${a}`);
      if (songs.length !== 1) p.push(`the demo's song: ${songs.length} files (${songs.join(', ')}), want 1`);
      else if (!d.bytes(songs[0]).equals(fs.readFileSync(path.join(o.root, DEMO_SONG)))) p.push(`${songs[0]} is not ${DEMO_SONG}`);
      // Each Label font once, the very file in the source.
      const fontFiles = fs.readdirSync(path.join(o.root, LABEL_FONTS_DIR)).filter((f) => !f.startsWith('.')).sort();
      const shipped = fonts.map((a) => {
        const m = LABEL_FONT_ASSET.exec(a) as RegExpExecArray;
        return { asset: a, source: `${m[1]}.${m[2]}` };
      });
      const names = shipped.map((s) => s.source).sort();
      if (JSON.stringify(names) !== JSON.stringify(fontFiles)) p.push(`the Label fonts: shipped ${names.join(', ') || 'none'}; want each of ${LABEL_FONTS_DIR} once (${fontFiles.join(', ')})`);
      for (const s of shipped) {
        const src = path.join(o.root, LABEL_FONTS_DIR, s.source);
        if (fs.existsSync(src) && !d.bytes(s.asset).equals(fs.readFileSync(src))) p.push(`${s.asset} is not ${LABEL_FONTS_DIR}/${s.source}`);
      }
      // Each pack and texture by its file name once, the very bytes of every
      // source file of that name; and the packs those of the .obj files.
      const sources = [...filesUnder(path.join(o.root, PACKS_DIR), /\.mesh$/).map((f) => `${PACKS_DIR}/${f}`), ...filesUnder(path.join(o.root, MESHES_DIR), /\.jpg$/).map((f) => `${MESHES_DIR}/${f}`)];
      const fileName = (f: string): string => f.slice(f.lastIndexOf('/') + 1);
      const shippedMeshes = meshes.map((a) => {
        const m = MESH_ASSET.exec(a) as RegExpExecArray;
        return { asset: a, name: `${m[1]}.${m[2]}` };
      });
      const meshNames = shippedMeshes.map((s) => s.name).sort();
      const wantNames = [...new Set(sources.map(fileName))].sort();
      if (JSON.stringify(meshNames) !== JSON.stringify(wantNames)) p.push(`the meshes: shipped ${meshNames.join(', ') || 'none'}; want each file name once (${wantNames.join(', ')})`);
      for (const s of shippedMeshes) {
        for (const f of sources.filter((g) => fileName(g) === s.name)) {
          if (!d.bytes(s.asset).equals(fs.readFileSync(path.join(o.root, f)))) p.push(`${s.asset} is not ${f}`);
        }
      }
      return [...p, ...packProblems(o.root)];
    },
  },
  {
    // What a visitor on a slow connection waits for. A build with the
    // server's show (XLWV_PREVIEW_SHOW=1) has no visitors, and a little more
    // in its script.
    name: 'the downloads stay small: what the open screen needs, and the meshes',
    run(d, o) {
      const p: string[] = [];
      const html = d.read('index.html');
      const first = ['index.html', ...[...html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map((m) => m[1])];
      const bytes = first.reduce((n, f) => n + gzipSync(d.bytes(f), { level: 9 }).length, 0);
      if (first.length < 4) p.push(`index.html loads ${first.slice(1).join(', ') || 'nothing'}; want ${START_FILE}, a script and a style`);
      if (bytes > FIRST_LOAD_MAX_BYTES && !o.previewShow) p.push(`the first load is ${bytes} bytes gzipped (${first.join(', ')}), over ${FIRST_LOAD_MAX_BYTES}: load what the open screen does not need only when it is needed`);
      const packs = d.files.filter((f) => f.endsWith('.mesh')).reduce((n, f) => n + d.bytes(f).length, 0);
      if (packs > PACKS_MAX_BYTES) p.push(`the mesh packs are ${packs} bytes, over ${PACKS_MAX_BYTES}`);
      return p;
    },
  },
  {
    // The site ships no source; the page links the public repository instead
    // (docs/deploying.md "Source code and licences"). XLWV_SOURCEMAP=1, a
    // local build only, allows maps.
    name: 'no source: no archive, source map, TypeScript file, path or comment from src/ or tools/',
    run(d, o) {
      const p: string[] = [];
      const why = 'the site ships no source; the page links the repository instead (docs/deploying.md "Source code and licences")';
      const maps = (f: string) => o.sourcemap && f.endsWith('.map');
      const some = (xs: string[]) => `${xs.slice(0, 3).join(', ')}${xs.length > 3 ? ` and ${xs.length - 3} more` : ''}`;
      for (const f of d.files) {
        if (ARCHIVE_NAME.test(f) || isArchive(path.join(d.dir, f))) p.push(`archive ${f}: ${why}`);
        if (TYPESCRIPT_NAME.test(f)) p.push(`TypeScript file ${f}: ${why}`);
        if (!o.sourcemap && f.endsWith('.map')) p.push(`source map ${f}: ${why}`);
      }
      const paths = sourcePaths(o.root);
      const tails = sourceTails(o.root);
      for (const f of d.files.filter((x) => !maps(x) && !ARCHIVE_NAME.test(x))) {
        const text = d.read(f);
        if (!o.sourcemap && text.includes('sourceMappingURL')) p.push(`sourceMappingURL in ${f}: ${why}`);
        const named = new Set([...text.matchAll(SOURCE_PATH)].map((m) => m[0].replace(/[./]+$/, '')).filter((m) => paths.has(m)));
        for (const m of text.matchAll(TS_PATH)) {
          const full = tails.get(m[0].replace(/^(?:\.{0,2}\/)+/, ''));
          if (full) named.add(full);
        }
        if (named.size > 0) p.push(`${f} names ${some([...named])} from this repository's source (a path, a module id or a map's sources): ${why}`);
        const comments = commentsIn(text, o.root);
        if (comments.length > 0) p.push(`${f} holds comments from this repository's source (an inlined file or a shader's comments), ${some(comments)}: ${why}`);
        if (f.endsWith('.js')) {
          const line = SCRIPT_COMMENT.exec(text);
          if (line) p.push(`${f} has a comment line, "${line[0].trim().slice(0, 60)}" (a shader's, or an inlined file's): ${why}`);
        }
      }
      return p;
    },
  },
  {
    name: 'the scripts and styles are minified',
    run(d) {
      const p: string[] = [];
      for (const f of d.files.filter(isCode)) {
        // Minified code runs together on a few very long lines; only template
        // strings (the shaders) keep theirs. Unminified, lines average under
        // 40. A small chunk is one line, which may be shorter than 10,000.
        const text = d.read(f);
        const lines = text.split('\n');
        const longest = Math.max(...lines.map((l) => l.length));
        const average = lines.reduce((n, l) => n + l.length, 0) / lines.length;
        const long = longest > 10_000 || (text.length < 20_000 && longest > text.length / 2);
        if (!(long && average > 300)) p.push(`${f}: longest line ${longest}, average ${Math.round(average)}`);
      }
      return p;
    },
  },
  {
    name: 'the page holds no dev-server request and no test hook',
    run(d, o) {
      const p: string[] = [];
      const js = d.bundle();
      // A build for `pnpm preview` with the server's show (XLWV_PREVIEW_SHOW=1)
      // asks /__show/ and has window.__xlwv; Send to lights stays out of every
      // build: its confirmation and red frame (src/web/ui/LightsGuard.tsx), its
      // drawer, button and figures (src/web/ui/LightsDrawer.tsx), their styles.
      const banned = ['/__live', 'sendBeacon', '/@vite', 'import.meta.hot', ...LIGHTS_ONLY, ...(o.previewShow ? [] : ['/__show/', '__info.json', '__xlwv'])];
      for (const s of banned) if (js.includes(s)) p.push(`the bundle has ${s}`);
      const html = d.read('index.html');
      // Only the hashed assets and the script before them, which has to see
      // one of them fail; all relative, and no inline script or style.
      const loads = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
      for (const u of loads) if (!/^(\.\/assets\/|data:,$)/.test(u) && u !== `./${START_FILE}`) p.push(`index.html loads ${u}`);
      if (loads[0] !== `./${START_FILE}` || !html.includes(`<script src="./${START_FILE}"></script>`)) p.push(`index.html does not load ${START_FILE} first, as a plain script`);
      if (/<script(?![^>]*\bsrc=)[^>]*>/.test(html)) p.push('index.html has an inline script');
      if (/<style|\sstyle=/.test(html)) p.push('index.html has an inline style');
      return p;
    },
  },
  {
    name: 'no private path or address in the build',
    run(d) {
      const p: string[] = [];
      const res = [/\/Users\//, /\/Volumes\//, /\/home\//, /[A-Z]:\\\\Users/, /\b192\.168\.\d/, /\b10\.\d+\.\d+\.\d+\b/, /\b172\.(1[6-9]|2\d|3[01])\.\d+\.\d+\b/];
      for (const f of d.files) {
        const text = fileText(path.join(d.dir, f));
        for (const re of res) if (re.test(text)) p.push(`${f} matches ${re}`);
      }
      return p;
    },
  },
  {
    name: 'no name, path or camera value from the show folder is in the build (XLWV_SHOW)',
    run(d, o) {
      if (!o.show) return [];
      return findLeaks(
        showTerms(o.show),
        d.files.map((f) => path.join(d.dir, f)),
        d.dir,
      );
    },
  },
  {
    name: '_headers: a strict policy, isolation and hardening for every path; caching per path',
    run(d) {
      const p: string[] = [];
      const rules = parseHeaders(d.read('_headers'));
      const patterns = rules.map((r) => r.pattern);
      if (JSON.stringify(patterns) !== JSON.stringify(['/*', '/assets/*', '/'])) p.push(`rules ${patterns.join(' ')}`);
      const page = headersFor(rules, '/');
      const csp = page.get('content-security-policy') ?? '';
      const directives = csp.split(';').map((s) => s.trim());
      // connect-src 'self': the demo show fetches its song from the site.
      for (const want of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]) {
        if (!directives.includes(want)) p.push(`the policy lacks ${want}`);
      }
      if (/unsafe-|\*|https?:/.test(csp)) p.push('the policy allows inline code, a wildcard or another origin');
      const want: [string, RegExp][] = [
        ['cross-origin-opener-policy', /^same-origin$/],
        ['cross-origin-embedder-policy', /^require-corp$/],
        ['x-content-type-options', /^nosniff$/],
        ['x-frame-options', /^DENY$/],
        ['referrer-policy', /./],
        ['permissions-policy', /camera=\(\)/],
        // One rule per path sets Cache-Control: Cloudflare would append a second.
        ['cache-control', /^public, max-age=0, must-revalidate$/],
      ];
      for (const [k, re] of want) if (!re.test(page.get(k) ?? '')) p.push(`/ gets ${k}: ${page.get(k)}`);
      const asset = headersFor(rules, '/assets/index-abcdefgh.js');
      if (!/^public, max-age=31536000, immutable$/.test(asset.get('cache-control') ?? '')) p.push(`/assets/* gets cache-control: ${asset.get('cache-control')}`);
      if (asset.get('content-security-policy') !== csp) p.push('/assets/* gets another policy');
      if (headersFor(rules, '/a/b').get('cache-control') !== undefined) p.push('/a/b gets a cache-control');
      return p;
    },
  },
  {
    name: '404.html stands alone: no script, no style, an absolute link home',
    run(d) {
      const p: string[] = [];
      const html = d.read('404.html');
      if (/<script|<style|\sstyle=|<link rel="stylesheet"/.test(html)) p.push('404.html has a script or style');
      const urls = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
      if (!urls.includes('/')) p.push('404.html does not link /');
      for (const u of urls) if (!/^(\/|data:,)$/.test(u)) p.push(`404.html links ${u}`);
      return p;
    },
  },
  {
    name: 'the licences: the GPL-3.0 text, each bundled package with the version installed, the copyright and the ported code',
    run(d, o) {
      const p: string[] = [];
      if (d.read(LICENSE_FILE) !== fs.readFileSync(path.join(o.root, 'LICENSE'), 'utf8')) p.push(`${LICENSE_FILE} is not LICENSE`);
      if (!/GNU GENERAL PUBLIC LICENSE\s+Version 3/.test(d.read(LICENSE_FILE))) p.push(`${LICENSE_FILE} is not the GPL-3.0`);
      const third = d.read(THIRD_PARTY_FILE);
      const listed = [...third.matchAll(/^## (\S+) - (\S+) \((.+)\)$/gm)].map((m) => ({ name: m[1], version: m[2], license: m[3] }));
      const names = listed.map((x) => x.name);
      for (const want of ['fzstd', 'react', 'react-dom', 'scheduler']) if (!names.includes(want)) p.push(`${want} is not listed`);
      // A package's own package.json: in node_modules, or beside a listed package
      // that depends on it (pnpm links only direct dependencies at the top:
      // scheduler sits next to react-dom in pnpm's store).
      const top = (name: string): string => path.join(o.root, 'node_modules', name);
      for (const x of listed) {
        const dirs = [top(x.name), ...listed.filter((y) => fs.existsSync(top(y.name))).map((y) => path.join(path.dirname(fs.realpathSync(top(y.name))), x.name))];
        const found = dirs.map((dir) => path.join(dir, 'package.json')).find((f) => fs.existsSync(f));
        if (!found) {
          p.push(`${x.name} is not installed`);
          continue;
        }
        const pkg = JSON.parse(fs.readFileSync(found, 'utf8')) as { version: string; license: string };
        if (pkg.version !== x.version || pkg.license !== x.license) p.push(`${x.name}: listed ${x.version} (${x.license}), installed ${pkg.version} (${pkg.license})`);
      }
      // Each with its licence text, copyright line included.
      if ((third.match(/Permission is hereby granted/g) ?? []).length < listed.length) p.push('a package lacks its licence text');
      for (const re of [/Copyright \(c\) 2020 Arjun Barrett/, /Copyright \(c\) Meta Platforms, Inc\. and affiliates\./]) if (!re.test(third)) p.push(`no ${re}`);
      // The project's copyright and no-warranty notice, and every project whose
      // code src/ names as ported: "port of include/<lib>/" (the libraries
      // xLights bundles), pugixml and tinyobj.
      const ported = fs.readFileSync(path.join(o.root, PORTED_NOTICES), 'utf8');
      if (!third.endsWith(ported)) p.push(`${THIRD_PARTY_FILE} does not end with ${PORTED_NOTICES}`);
      // The demo's song, credited as CC BY 4.0 asks, just before them.
      if (!third.endsWith(fs.readFileSync(path.join(o.root, SONG_NOTICE), 'utf8') + ported)) p.push(`${THIRD_PARTY_FILE} lacks ${SONG_NOTICE} before ${PORTED_NOTICES}`);
      if (!/^xLights Web Viewer: Copyright \(C\) \d{4} \S[^\n]*\.$/m.test(third) || !/WITHOUT ANY WARRANTY/.test(third)) p.push('no copyright or warranty notice');
      const sections = [...third.matchAll(/^## (.+)$/gm)].map((m) => m[1].toLowerCase());
      const src: string[] = [];
      walkFiles(path.join(o.root, 'src'), () => false, src);
      const upstreams = new Set<string>(['xlights']);
      for (const f of src) {
        const text = fs.readFileSync(f, 'utf8');
        for (const m of text.matchAll(/port of include\/([\w-]+)\//g)) upstreams.add(m[1].toLowerCase());
        if (/\bpugixml\b/i.test(text)) upstreams.add('pugixml');
        if (/\btinyobj/i.test(text)) upstreams.add('tinyobjloader');
      }
      for (const u of upstreams) if (!sections.some((s) => s.includes(u))) p.push(`no notice for ${u}, whose code src/ ports`);
      return p;
    },
  },
  {
    name: 'the page links the licences, relative to itself, and no archive',
    run(d) {
      const js = d.bundle();
      const p = [LICENSE_FILE, THIRD_PARTY_FILE].filter((f) => !js.includes(`./${f}`)).map((f) => `the page does not link ./${f}`);
      for (const m of js.matchAll(/["'`](\.?\/[\w./-]+\.(?:tgz|tar|gz|zip|bz2|xz|7z))["'`]/gi)) p.push(`the page links ${m[1]}, an archive: the site ships no source; the page links the repository instead`);
      return p;
    },
  },
];

export function checkDist(dir: string, o: DistOptions): string[] {
  const d = openDist(dir);
  return CHECKS.flatMap((c) => {
    let problems: string[];
    try {
      problems = c.run(d, o);
    } catch (err) {
      problems = [(err as Error).message]; // a missing file, most often
    }
    return problems.map((problem) => `${c.name}: ${problem}`);
  });
}
