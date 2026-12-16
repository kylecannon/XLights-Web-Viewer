// The checks a production build must pass before it is deployed. The build
// runs them on what it wrote and fails on any problem (vite.config.ts
// distCheck), so both ways of deploying check what they ship;
// test/dist.test.ts runs each as a test. Each returns its problems, empty when
// the build is right.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findLeaks, showTerms, walkFiles } from './show-terms.ts';
import { headersFor, parseHeaders } from './pages-headers.ts';

// The files beside index.html that the page links (src/web/ui/Notices.tsx).
export const LICENSE_FILE = 'LICENSE.txt';
export const THIRD_PARTY_FILE = 'THIRD-PARTY-LICENSES.txt';
// .tgz, not .tar.gz: a server may send a *.gz file as Content-Encoding: gzip
// (Vite's preview does), and the browser then saves the unpacked tar.
export const SOURCE_FILE = 'xlights-web-viewer-source.tgz';
// The folder the source archive unpacks into.
export const SOURCE_PREFIX = 'xlights-web-viewer/';
// Appended to THIRD_PARTY_FILE: the project's copyright and the code ported
// by hand from other projects, which build.license cannot see.
export const PORTED_NOTICES = 'licenses/ported-code.md';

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
    bundle: () =>
      files
        .filter((f) => f.startsWith('assets/') && !f.endsWith('.map'))
        .map(read)
        .join('\n'),
  };
}

export interface Check {
  name: string;
  run(d: Dist, o: DistOptions): string[];
}

const TEXT_FILES = (d: Dist): string[] => d.files.filter((f) => f !== SOURCE_FILE);

// What @cloudflare/vite-plugin writes beside the site. Workers Builds' automatic
// configuration adds that plugin when Wrangler finds no valid configuration
// file where the build runs; the committed wrangler.jsonc at the repository
// root is the only way to stop it, so the setting to change is where the build
// runs, or the branch it builds. The plugin also gets in when a commit takes
// automatic configuration's edits (a configuration pull request from
// Cloudflare, or `wrangler setup` run locally), and then the fix is in the code.
export const CLOUDFLARE_PLUGIN_FILES = ['wrangler.json', '.assetsignore'];
export const AUTOCONFIG_HINT =
  "Cloudflare's automatic configuration added @cloudflare/vite-plugin to this build. It runs when Wrangler finds no valid wrangler.jsonc where the build runs: in the Worker's Settings > Build, set Root directory to empty (the repository root, which holds wrangler.jsonc), and build only branches that have wrangler.jsonc. If the commit itself has the plugin (merged from Cloudflare's configuration pull request or from `wrangler setup`), take @cloudflare/vite-plugin and wrangler out of package.json and pnpm-lock.yaml and cloudflare() out of vite.config.ts (README \"Deploying to Cloudflare\")";

export const CHECKS: Check[] = [
  {
    name: 'the build is the viewer page, its assets, the host files, the licences and the source: nothing else',
    run(d, o) {
      const p: string[] = [];
      const top = d.files.filter((f) => !f.startsWith('assets/'));
      const want = ['404.html', LICENSE_FILE, THIRD_PARTY_FILE, '_headers', 'index.html', SOURCE_FILE].sort();
      if (JSON.stringify(top) !== JSON.stringify(want)) p.push(`top-level files ${top.join(', ')}; want ${want.join(', ')}`);
      const injected = top.filter((f) => CLOUDFLARE_PLUGIN_FILES.includes(f));
      if (injected.length > 0) p.push(`${injected.join(', ')}: ${AUTOCONFIG_HINT}`);
      const assets = d.files.filter((f) => f.startsWith('assets/'));
      if (assets.length < 2) p.push(`assets: ${assets.join(', ')}`);
      // One folder deep, content-hashed names, scripts and styles only.
      const re = o.sourcemap ? /^assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(js|css|js\.map)$/ : /^assets\/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.(js|css)$/;
      for (const a of assets) if (!re.test(a)) p.push(`unexpected asset ${a}`);
      return p;
    },
  },
  {
    name: 'no source map and no reference to one',
    run(d, o) {
      if (o.sourcemap) return [];
      const p = d.files.filter((f) => f.endsWith('.map')).map((f) => `source map ${f}`);
      for (const f of TEXT_FILES(d)) if (d.read(f).includes('sourceMappingURL')) p.push(`sourceMappingURL in ${f}`);
      return p;
    },
  },
  {
    name: 'the scripts and styles are minified',
    run(d) {
      const p: string[] = [];
      for (const f of d.files.filter((x) => x.startsWith('assets/') && !x.endsWith('.map'))) {
        // Minified code runs together on a few very long lines; only template
        // strings (the shaders) keep theirs. Unminified, lines average under 40.
        const lines = d.read(f).split('\n');
        const longest = Math.max(...lines.map((l) => l.length));
        const average = lines.reduce((n, l) => n + l.length, 0) / lines.length;
        if (!(longest > 10_000 && average > 300)) p.push(`${f}: longest line ${longest}, average ${Math.round(average)}`);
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
      // build, its confirmation and red frame (src/web/ui/LightsGuard.tsx) too.
      const banned = ['/__live', 'sendBeacon', '/@vite', 'import.meta.hot', 'lights-guard', 'Send this show to the lights', ...(o.previewShow ? [] : ['/__show/', '__info.json', '__xlwv'])];
      for (const s of banned) if (js.includes(s)) p.push(`the bundle has ${s}`);
      const html = d.read('index.html');
      // Only the hashed assets, relative, and no inline script or style.
      for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) if (!/^(\.\/assets\/|data:,$)/.test(m[1])) p.push(`index.html loads ${m[1]}`);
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
      // The source archive is the committed tree; test/privacy.test.ts checks that.
      for (const f of TEXT_FILES(d)) {
        const text = d.read(f);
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
        TEXT_FILES(d).map((f) => path.join(d.dir, f)),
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
      if (JSON.stringify(patterns) !== JSON.stringify(['/*', '/assets/*', '/', `/${SOURCE_FILE}`])) p.push(`rules ${patterns.join(' ')}`);
      const page = headersFor(rules, '/');
      const csp = page.get('content-security-policy') ?? '';
      const directives = csp.split(';').map((s) => s.trim());
      for (const want of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]) {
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
      // A Worker sends the archive with no type of its own; never an encoding,
      // which would have the browser unpack it.
      const source = headersFor(rules, `/${SOURCE_FILE}`);
      if (source.get('content-type') !== 'application/gzip' || source.has('content-encoding')) p.push(`/${SOURCE_FILE} gets content-type ${source.get('content-type')}, content-encoding ${source.get('content-encoding')}`);
      if (source.get('content-security-policy') !== csp) p.push(`/${SOURCE_FILE} gets another policy`);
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
      if (!third.endsWith(fs.readFileSync(path.join(o.root, PORTED_NOTICES), 'utf8'))) p.push(`${THIRD_PARTY_FILE} does not end with ${PORTED_NOTICES}`);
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
    name: 'the source: the committed tree, whole, beside the page',
    run(d, o) {
      const p: string[] = [];
      let listed: string[];
      try {
        listed = execFileSync('tar', ['-tzf', path.join(d.dir, SOURCE_FILE)], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').filter(Boolean);
      } catch (err) {
        return [`${SOURCE_FILE} is not a .tar.gz: ${(err as Error).message}`];
      }
      const files = listed.filter((f) => !f.endsWith('/'));
      for (const f of files) if (!f.startsWith(SOURCE_PREFIX)) p.push(`${f} is outside ${SOURCE_PREFIX}`);
      const rel = new Set(files.map((f) => f.slice(SOURCE_PREFIX.length)));
      for (const want of ['LICENSE', 'README.md', 'package.json', 'pnpm-lock.yaml', '.node-version', 'tsconfig.json', 'vite.config.ts', 'src/web/index.html', 'src/web/app.tsx', 'src/web/public/_headers']) {
        if (!rel.has(want)) p.push(`the source lacks ${want}`);
      }
      for (const f of rel) if (/^(local|dist|node_modules)\//.test(f) || f.endsWith('.DS_Store')) p.push(`the source has ${f}`);
      // Exactly HEAD's files (the archive is `git archive HEAD`).
      const head = execFileSync('git', ['ls-tree', '-r', '--name-only', '-z', 'HEAD'], { cwd: o.root, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0').filter(Boolean);
      if (head.length !== rel.size || head.some((f) => !rel.has(f))) p.push(`the source has ${rel.size} files, HEAD ${head.length}`);
      return p;
    },
  },
  {
    name: 'the page links the licences and the source, relative to itself',
    run(d) {
      const js = d.bundle();
      return [LICENSE_FILE, THIRD_PARTY_FILE, SOURCE_FILE].filter((f) => !js.includes(`./${f}`)).map((f) => `the page does not link ./${f}`);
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
