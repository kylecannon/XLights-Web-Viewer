// The production build, as it is deployed (docs/deploying.md "What every
// build checks"): built into a temporary folder with the project's own Vite config,
// then each check in tools/check-dist.ts run as its own test. The build runs
// the same checks and fails on any problem; here they are also shown to catch a
// bad build, and the build for `pnpm preview` with the server's show
// (XLWV_PREVIEW_SHOW=1) is checked to differ from the default only as meant.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync, gzipSync } from 'node:zlib';
import { build } from 'vite';
import { ARCHIVE_NAME, AUTOCONFIG_HINT, CHECKS, checkDist, LIGHTS_ONLY, openDist, TYPESCRIPT_NAME } from '../tools/check-dist.ts';
import type { Dist, DistOptions } from '../tools/check-dist.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const TMP = process.env.TMPDIR || '/tmp';
const temps: string[] = [];
let dist: Dist;
const opts: DistOptions = { root: ROOT, sourcemap: false, previewShow: false, show: process.env.XLWV_SHOW };

async function buildInto(env: Record<string, string | undefined>): Promise<string> {
  const out = fs.mkdtempSync(path.join(TMP, 'xlwv-dist-'));
  temps.push(out);
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    // vite.config.ts reads the switches when it loads, so each build loads it afresh.
    await build({ configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'silent', build: { outDir: out } });
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  return out;
}

before(async () => {
  // The default build: no source maps, no server show.
  dist = openDist(await buildInto({ XLWV_SOURCEMAP: undefined, XLWV_PREVIEW_SHOW: undefined }));
});

after(() => {
  for (const t of temps) fs.rmSync(t, { recursive: true, force: true });
});

for (const c of CHECKS) {
  test(c.name, (t) => {
    if (c.name.includes('XLWV_SHOW') && !opts.show) {
      t.skip('XLWV_SHOW is not set');
      return;
    }
    assert.deepEqual(c.run(dist, opts), []);
  });
}

test('the checks catch a bad build: a source map, a dev-server request, inline script, a missing licence, a private path', () => {
  const bad = fs.mkdtempSync(path.join(TMP, 'xlwv-bad-'));
  temps.push(bad);
  fs.cpSync(dist.dir, bad, { recursive: true });
  const js = dist.files.find((f) => f.endsWith('.js'))!;
  fs.appendFileSync(path.join(bad, js), '\nfetch("/__show/__info.json");"lights-guard-edge";//# sourceMappingURL=x.js.map');
  fs.writeFileSync(path.join(bad, `${js}.map`), '{}');
  fs.writeFileSync(path.join(bad, 'index.html'), fs.readFileSync(path.join(bad, 'index.html'), 'utf8').replace('</head>', '<script>1</script></head>'));
  fs.rmSync(path.join(bad, 'THIRD-PARTY-LICENSES.txt'));
  fs.writeFileSync(path.join(bad, '404.html'), fs.readFileSync(path.join(bad, '404.html'), 'utf8') + '<!-- /Users/someone -->');
  const problems = checkDist(bad, opts).join('\n');
  for (const want of [/source map assets\//, /sourceMappingURL in assets\//, /the bundle has \/__show\//, /the bundle has lights-guard/, /inline script/, /top-level files/, /404\.html matches/]) {
    assert.match(problems, want);
  }
  // Nothing here came from Cloudflare's plugin, so the hint stays out.
  assert.doesNotMatch(problems, /automatic configuration/);
});

test('the words that keep Send to lights out of a build are still in its source files', () => {
  const source = ['ui/LightsGuard.tsx', 'ui/LightsDrawer.tsx', 'ui/lights-guard.css'].map((f) => fs.readFileSync(path.join(ROOT, 'src/web', f), 'utf8'));
  for (const s of LIGHTS_ONLY) assert.ok(source.some((text) => text.includes(s)), s);
  for (const text of source) assert.ok(LIGHTS_ONLY.some((s) => text.includes(s)));
});

test('the checks want start.js, before the page\'s other files and not as a module', () => {
  const bad = fs.mkdtempSync(path.join(TMP, 'xlwv-start-'));
  temps.push(bad);
  fs.cpSync(dist.dir, bad, { recursive: true });
  const page = path.join(bad, 'index.html');
  const html = fs.readFileSync(page, 'utf8');
  const tag = '<script src="./start.js"></script>';
  assert.ok(html.includes(tag), html);
  for (const changed of [html.replace(tag, ''), html.replace(tag, '').replace('</head>', `${tag}</head>`), html.replace(tag, '<script type="module" src="./start.js"></script>')]) {
    fs.writeFileSync(page, changed);
    assert.match(checkDist(bad, opts).join('\n'), /index\.html does not load start\.js first, as a plain script/);
  }
  fs.writeFileSync(page, html);
  fs.rmSync(path.join(bad, 'start.js'));
  assert.match(checkDist(bad, opts).join('\n'), /top-level files/);
});

test("the checks catch Cloudflare's automatic configuration and name both fixes: the dashboard setting, or the plugin committed to the code", () => {
  const bad = fs.mkdtempSync(path.join(TMP, 'xlwv-autoconfig-'));
  temps.push(bad);
  fs.cpSync(dist.dir, bad, { recursive: true });
  // What @cloudflare/vite-plugin wrote into dist/ on the first Workers build.
  fs.writeFileSync(path.join(bad, 'wrangler.json'), '{}');
  fs.writeFileSync(path.join(bad, '.assetsignore'), 'wrangler.json\n');
  const problems = checkDist(bad, opts);
  const hint = problems.filter((p) => p.includes(AUTOCONFIG_HINT));
  assert.equal(hint.length, 1, problems.join('\n'));
  assert.match(hint[0], /: \.assetsignore, wrangler\.json: Cloudflare's automatic configuration added @cloudflare\/vite-plugin/);
  assert.match(hint[0], /Settings > Build, set Root directory to empty/);
  assert.match(hint[0], /take @cloudflare\/vite-plugin and wrangler out of package\.json and pnpm-lock\.yaml and cloudflare\(\) out of vite\.config\.ts/);
  // One of the two files is enough.
  fs.rmSync(path.join(bad, '.assetsignore'));
  assert.ok(checkDist(bad, opts).some((p) => p.includes(`wrangler.json: ${AUTOCONFIG_HINT}`)));
});

test("the checks pin the demo's song: one MP3, the source file byte for byte, credited in the third-party licences", () => {
  const songs = dist.files.filter((f) => f.endsWith('.mp3'));
  assert.equal(songs.length, 1, dist.files.join(', '));
  assert.match(songs[0], /^assets\/jingle-bells-[A-Za-z0-9_-]{8}\.mp3$/);
  const copy = (change: (dir: string) => void): string => {
    const bad = fs.mkdtempSync(path.join(TMP, 'xlwv-song-'));
    temps.push(bad);
    fs.cpSync(dist.dir, bad, { recursive: true });
    change(bad);
    return checkDist(bad, opts).join('\n');
  };
  // Changed bytes, a second song, another kind of file, the credit gone.
  assert.match(copy((dir) => fs.appendFileSync(path.join(dir, songs[0]), 'x')), /is not src\/web\/demo\/jingle-bells\.mp3/);
  assert.match(copy((dir) => fs.copyFileSync(path.join(dir, songs[0]), path.join(dir, 'assets/jingle-bells-abcdefgh.mp3'))), /the demo's song: 2 files/);
  assert.match(copy((dir) => fs.writeFileSync(path.join(dir, 'assets/other-abcdefgh.mp3'), 'x')), /unexpected asset assets\/other-abcdefgh\.mp3/);
  assert.match(
    copy((dir) => {
      const f = path.join(dir, 'THIRD-PARTY-LICENSES.txt');
      fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('Kevin MacLeod', 'someone'));
    }),
    /lacks licenses\/demo-song\.md/,
  );
  // The song is not read as a script: the bundle is scripts and styles only.
  assert.ok(!dist.bundle().includes('LAME'), 'the bundle holds the MP3');
});

test('the checks pin the Label fonts: each file of src/web/label-fonts once, byte for byte, none inlined in a script', () => {
  const src = path.join(ROOT, 'src', 'web', 'label-fonts');
  const want = fs.readdirSync(src).sort();
  const fonts = dist.files.filter((f) => /^assets\/label-font-/.test(f));
  assert.deepEqual(fonts.map((f) => f.replace(/^assets\/(label-font-(?:\d+|metrics))-[A-Za-z0-9_-]{8}(\.png|\.json)$/, '$1$2')).sort(), want);
  // The atlases are fetched, never inlined: no PNG of theirs as a data: URL.
  assert.ok(!dist.bundle().includes('data:image/png'), 'a PNG is inlined in the bundle');
  const copy = (change: (dir: string) => void): string => {
    const bad = fs.mkdtempSync(path.join(TMP, 'xlwv-fonts-'));
    temps.push(bad);
    fs.cpSync(dist.dir, bad, { recursive: true });
    change(bad);
    return checkDist(bad, opts).join('\n');
  };
  const atlas = fonts.find((f) => f.endsWith('.png')) as string;
  assert.match(copy((dir) => fs.appendFileSync(path.join(dir, atlas), 'x')), /is not src\/web\/label-fonts\/label-font-\d+\.png/);
  assert.match(copy((dir) => fs.rmSync(path.join(dir, atlas))), /the Label fonts: shipped/);
  assert.match(copy((dir) => fs.copyFileSync(path.join(dir, atlas), path.join(dir, 'assets/label-font-99-abcdefgh.png'))), /the Label fonts: shipped/);
});

test('the checks pin the meshes: a pack of each .obj and each texture once, byte for byte, none inlined in a script, and no .obj', () => {
  const src = path.join(ROOT, 'src', 'web', 'meshobjects');
  const all = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.(obj|jpg)$/.test(f));
  const want = [...new Set(all.map((f) => path.basename(f).replace(/\.obj$/, '.mesh')))].sort();
  // The Skull's head and jaw textures are one file's bytes, under one name: one asset.
  assert.ok(all.length > want.length, 'two mesh files share a name');
  assert.deepEqual(dist.files.filter((f) => /\.(obj|mtl)$/.test(f)), [], 'Cloudflare sends these uncompressed');
  const meshes = dist.files.filter((f) => /^assets\/[A-Za-z0-9_]+-[A-Za-z0-9_-]{8}\.(mesh|jpg)$/.test(f));
  assert.deepEqual(meshes.map((f) => f.replace(/^assets\/([A-Za-z0-9_]+)-[A-Za-z0-9_-]{8}(\.mesh|\.jpg)$/, '$1$2')).sort(), want);
  // Fetched, never inlined: no data: URL of theirs in the bundle (Vite gives
  // a .mesh the type model/mesh, or none, and a .jpg image/jpeg).
  assert.ok(!/data:(model\/|application\/octet-stream|image\/jpeg)/.test(dist.bundle()), 'a mesh file is inlined in the bundle');
  const copy = (change: (dir: string) => void): string => {
    const bad = fs.mkdtempSync(path.join(TMP, 'xlwv-meshes-'));
    temps.push(bad);
    fs.cpSync(dist.dir, bad, { recursive: true });
    change(bad);
    return checkDist(bad, opts).join('\n');
  };
  const pack = meshes.find((f) => f.endsWith('.mesh')) as string;
  assert.match(copy((dir) => fs.appendFileSync(path.join(dir, pack), 'x')), /is not src\/web\/meshpacks\/\w+\/\w+\.mesh/);
  assert.match(copy((dir) => fs.rmSync(path.join(dir, pack))), /the meshes: shipped/);
  assert.match(copy((dir) => fs.copyFileSync(path.join(dir, pack), path.join(dir, 'assets/Other-abcdefgh.mesh'))), /the meshes: shipped/);
  assert.match(copy((dir) => fs.writeFileSync(path.join(dir, 'assets/MovingHead-abcdefgh.obj'), 'v 0 0 0\n')), /unexpected asset assets\/MovingHead-abcdefgh\.obj/);
  // A texture changed is not either file of its name.
  const jpg = meshes.find((f) => f.endsWith('.jpg')) as string;
  const problems = copy((dir) => fs.appendFileSync(path.join(dir, jpg), 'x'));
  assert.match(problems, /is not src\/web\/meshobjects\/Skull\/SkullHead\/Stone_Brushed_Khaki\.jpg/);
  assert.match(problems, /is not src\/web\/meshobjects\/Skull\/SkullJaw\/Stone_Brushed_Khaki\.jpg/);
});

test('the checks catch a script that is not minified, whatever long line it holds, and a private path inside a mesh pack', () => {
  const bad = fs.mkdtempSync(path.join(TMP, 'xlwv-plain-'));
  temps.push(bad);
  fs.mkdirSync(path.join(bad, 'assets'));
  const plain = (bytes: number): string => 'const lights = frame.lightsOf(prop);\n'.repeat(Math.ceil(bytes / 38));
  const data = (bytes: number): string => `const table = "${'7'.repeat(bytes)}";\n`;
  fs.writeFileSync(path.join(bad, 'assets/plain-abcdefgh.js'), plain(300_000));
  fs.writeFileSync(path.join(bad, 'assets/large-abcdefgh.js'), data(400_000) + plain(300_000));
  fs.writeFileSync(path.join(bad, 'assets/small-abcdefgh.js'), data(6_000) + plain(5_000));
  fs.writeFileSync(path.join(bad, 'assets/tiny-abcdefgh.js'), 'export const a=1;'.repeat(60));
  const run = (name: string): string[] => CHECKS.find((c) => c.name.startsWith(name))!.run(openDist(bad), opts);
  assert.deepEqual(run('the scripts and styles are minified').map((p) => p.split(':')[0]), ['assets/large-abcdefgh.js', 'assets/plain-abcdefgh.js', 'assets/small-abcdefgh.js']);
  fs.writeFileSync(path.join(bad, 'assets/Hat-abcdefgh.mesh'), deflateSync('# saved in /Users/someone/hat.obj\nv 0 0 0\n'));
  assert.deepEqual(run('no private path or address in the build'), ['assets/Hat-abcdefgh.mesh matches /\\/Users\\//']);
});

test('the checks catch a pack that is not its .obj\'s, one missing, and downloads that have grown', () => {
  // The project's own meshes and packs with a change, and the build checked against them.
  const against = (change: (web: string) => void): string => {
    const root = fs.mkdtempSync(path.join(TMP, 'xlwv-packs-'));
    temps.push(root);
    for (const f of ['src/web/meshobjects', 'src/web/meshpacks', 'src/web/label-fonts', 'src/web/demo/jingle-bells.mp3']) fs.cpSync(path.join(ROOT, f), path.join(root, f), { recursive: true });
    change(path.join(root, 'src', 'web'));
    return CHECKS[0].run(dist, { ...opts, root }).join('\n');
  };
  assert.equal(against(() => undefined), '');
  assert.match(against((web) => fs.appendFileSync(path.join(web, 'meshobjects/controller/controller.obj'), '\nf 1 2 3\n')), /controller\/controller\.obj: its pack does not give back its positions: run node tools\/mesh-packs\.ts/);
  assert.match(against((web) => fs.cpSync(path.join(web, 'meshpacks/SimpleMovingHead/MovingHead.mesh'), path.join(web, 'meshpacks/Skull/SkullJaw.mesh'))), /Skull\/SkullJaw\.obj: its pack is 8717 bytes[\s\S]*its pack does not unpack/);
  assert.match(against((web) => fs.rmSync(path.join(web, 'meshpacks/Skull/Eyeball.mesh'))), /are not one for each \.obj/);

  const small = CHECKS.find((c) => c.name.startsWith('the downloads stay small'));
  assert.ok(small);
  const grown = fs.mkdtempSync(path.join(TMP, 'xlwv-grown-'));
  temps.push(grown);
  fs.cpSync(dist.dir, grown, { recursive: true });
  const script = /src="\.\/(assets\/[^"]+\.js)"/.exec(dist.read('index.html'))![1];
  // Bytes gzip cannot shrink.
  let x = 1;
  const noise = Buffer.from(Array.from({ length: 20_000 }, () => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0), x >>> 24)));
  fs.appendFileSync(path.join(grown, script), noise);
  fs.writeFileSync(path.join(grown, 'assets/Extra-abcdefgh.mesh'), Buffer.alloc(200_000, 1));
  const problems = small.run(openDist(grown), opts).join('\n');
  assert.match(problems, /the first load is \d{6} bytes gzipped \(index\.html, start\.js, assets\/index-[\w-]+\.js, assets\/index-[\w-]+\.css\), over 274000/);
  assert.match(problems, /the mesh packs are \d{6} bytes, over 700000/);
});

// A copy of the good build with one change, and the source check's problems
// for it.
function sourceProblems(change: (dir: string) => void, o: DistOptions = opts): string[] {
  const bad = fs.mkdtempSync(path.join(TMP, 'xlwv-source-'));
  temps.push(bad);
  fs.cpSync(dist.dir, bad, { recursive: true });
  change(bad);
  return checkDist(bad, o).filter((p) => p.startsWith('no source:'));
}

const SHIPS_NONE = /the site ships no source; the page links the repository/;

test('the build ships no source and the page links the repository for it: no archive, no source path', () => {
  assert.ok(!dist.files.some((f) => ARCHIVE_NAME.test(f) || TYPESCRIPT_NAME.test(f) || f.endsWith('.map')), dist.files.join(', '));
  const js = dist.bundle();
  assert.ok(!js.includes('xlights-web-viewer-source'), 'the page names the former archive');
  assert.ok(js.includes('https://github.com/kylecannon/XLights-Web-Viewer'), 'the page does not link the repository (src/web/ui/Notices.tsx)');
  for (const f of ['LICENSE.txt', 'THIRD-PARTY-LICENSES.txt']) assert.ok(js.includes(`./${f}`), f);
});

test('the source check refuses an archive by its name, whatever it holds', () => {
  for (const name of ['source.tgz', 'src.tar', 'a.gz', 'assets/b.zip']) {
    const problems = sourceProblems((dir) => fs.writeFileSync(path.join(dir, name), 'not really'));
    assert.ok(problems.some((p) => p.includes(`archive ${name}`) && SHIPS_NONE.test(p)), `${name}: ${problems.join('\n')}`);
  }
});

test('the source check refuses an archive by its bytes, whatever its name', () => {
  const gz = gzipSync('export const a = 1;\n');
  const problems = sourceProblems((dir) => fs.writeFileSync(path.join(dir, 'notes.txt'), gz));
  assert.ok(problems.some((p) => p.includes('archive notes.txt')), problems.join('\n'));
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  assert.ok(sourceProblems((dir) => fs.writeFileSync(path.join(dir, 'x.bin'), zip)).some((p) => p.includes('archive x.bin')));
  const tar = Buffer.alloc(512);
  tar.write('ustar', 257, 'latin1');
  assert.ok(sourceProblems((dir) => fs.writeFileSync(path.join(dir, 'y'), tar)).some((p) => p.includes('archive y')));
});

test('the source check refuses a source map, even one no file points at, and allows it only with XLWV_SOURCEMAP=1', () => {
  const js = dist.files.find((f) => f.endsWith('.js'))!;
  const map = JSON.stringify({ version: 3, sources: ['../../src/web/app.tsx'], sourcesContent: ['x'], mappings: '' });
  const add = (dir: string) => fs.writeFileSync(path.join(dir, `${js}.map`), map);
  const problems = sourceProblems(add);
  assert.ok(problems.some((p) => p.includes(`source map ${js}.map`) && SHIPS_NONE.test(p)), problems.join('\n'));
  // The map names src/web/app.tsx too; with maps allowed that is not counted.
  assert.deepEqual(sourceProblems(add, { ...opts, sourcemap: true }), []);
  // An inline map is a sourceMappingURL in the script.
  const inline = sourceProblems((dir) => fs.appendFileSync(path.join(dir, js), '\n//# sourceMappingURL=data:application/json;base64,e30='));
  assert.ok(inline.some((p) => p.includes(`sourceMappingURL in ${js}`)), inline.join('\n'));
});

test('the source check refuses a TypeScript file anywhere in the build', () => {
  for (const name of ['app.tsx', 'assets/core.ts', 'types.d.ts', 'x.mts']) {
    const problems = sourceProblems((dir) => fs.writeFileSync(path.join(dir, name), 'export {};\n'));
    assert.ok(problems.some((p) => p.includes(`TypeScript file ${name}`)), `${name}: ${problems.join('\n')}`);
  }
});

test("the source check refuses a file naming a path from this repository's src/ or tools/, as a module id, a map's sources or prose", () => {
  const js = dist.files.find((f) => f.endsWith('.js'))!;
  const cases: [string, string, string][] = [
    [js, '\nimport("/src/web/app.tsx");', 'src/web/app.tsx'],
    ['index.html', '<!-- ../../src/core/fseq.ts -->', 'src/core/fseq.ts'],
    ['404.html', '<!-- see tools/check-dist.ts. -->', 'tools/check-dist.ts'],
    ['THIRD-PARTY-LICENSES.txt', '\nThe math is in src/core/math.ts.\n', 'src/core/math.ts'],
    ['_headers', '\n# src/web/public\n', 'src/web/public'],
  ];
  for (const [file, text, named] of cases) {
    const problems = sourceProblems((dir) => fs.appendFileSync(path.join(dir, file), text));
    assert.ok(problems.some((p) => p.includes(`${file} names ${named}`) && SHIPS_NONE.test(p)), `${file}: ${problems.join('\n')}`);
  }
  // A path that is not this repository's, or one inside a longer word, is not counted.
  for (const text of ['"node_modules/react/src/index.js"', 'chrome devtools/check-dist.ts', 'src/nothing-here.ts', 'script-src/web', 'e.ts', 'a.shadow.ts', 'core/nothing.ts', 'renderer.tsx']) {
    assert.deepEqual(
      sourceProblems((dir) => fs.appendFileSync(path.join(dir, '404.html'), text)),
      [],
      text,
    );
  }
});

test("the source check refuses a TypeScript file of this repository's named from Vite's root, from its importer, or by its name alone", () => {
  const js = dist.files.find((f) => f.endsWith('.js'))!;
  const cases: [string, string][] = [
    ['\nimport("/ui/Notices.tsx");', 'src/web/ui/Notices.tsx'],
    ['\nimport("../core/fseq.ts");', 'src/core/fseq.ts'],
    ['\nconst k={"./render/glow.ts":1};', 'src/web/render/glow.ts'],
    ['\nconst s=`uniform vec4 u_shadow; (shadow.ts)`;', 'src/web/render/shadow.ts'],
  ];
  for (const [text, named] of cases) {
    const problems = sourceProblems((dir) => fs.appendFileSync(path.join(dir, js), text));
    assert.ok(problems.some((p) => p.includes(`${js} names ${named}`) && SHIPS_NONE.test(p)), `${text}: ${problems.join('\n')}`);
  }
});

test("the source check refuses a source file inlined under any key or none, by its comments, and a shader's comment", () => {
  const js = dist.files.find((f) => f.endsWith('.js'))!;
  const math = JSON.stringify(fs.readFileSync(path.join(ROOT, 'src/core/math.ts'), 'utf8'));
  // What import.meta.glob('../core/*.ts', { query: '?raw', eager: true }) emits.
  const glob = sourceProblems((dir) => fs.appendFileSync(path.join(dir, js), `\nconst __glob={"../core/math.ts":${math}};`));
  assert.ok(glob.some((p) => p.includes(`${js} names src/core/math.ts`)), glob.join('\n'));
  assert.ok(glob.some((p) => p.includes(`${js} holds comments from this repository's source`) && p.includes('src/core/math.ts: "')), glob.join('\n'));
  // A ?raw import with no key at all, quoted with ' as the minifier may write it.
  const bare = JSON.stringify(fs.readFileSync(path.join(ROOT, 'src/web/ui/Notices.tsx'), 'utf8')).slice(1, -1).replaceAll("'", "\\'");
  const raw = sourceProblems((dir) => fs.appendFileSync(path.join(dir, js), `\nconst __raw='${bare}';`));
  assert.ok(raw.some((p) => p.includes('src/web/ui/Notices.tsx: "') && SHIPS_NONE.test(p)), raw.join('\n'));
  // A shader that kept its comments: the comment line and the comment itself.
  const shader = sourceProblems((dir) => fs.appendFileSync(path.join(dir, js), '\nconst FS=`#version 300 es\nuniform vec3 u_sunDir;             // toward the sun, world, unit\n`;'));
  assert.ok(shader.some((p) => p.includes(`${js} has a comment line, "// toward the sun, world, unit"`)), shader.join('\n'));
  assert.ok(shader.some((p) => p.includes('src/web/render/meshgpu.ts: "toward the sun, world, unit"')), shader.join('\n'));
  // The build's own scripts hold no comment line: the shaders lost theirs.
  for (const f of dist.files.filter((x) => x.endsWith('.js'))) assert.doesNotMatch(dist.read(f), /(?:^[ \t]*|[ \t]+)\/\/(?: |$)/m, f);
  assert.ok(dist.bundle().includes('#version 300 es'), 'the shaders are in the bundle');
});

test('the links check refuses a page that links an archive', () => {
  const bad = fs.mkdtempSync(path.join(TMP, 'xlwv-link-'));
  temps.push(bad);
  fs.cpSync(dist.dir, bad, { recursive: true });
  const js = dist.files.find((f) => f.endsWith('.js'))!;
  fs.appendFileSync(path.join(bad, js), '\nconst SOURCE_HREF="./xlights-web-viewer-source.tgz";');
  assert.match(checkDist(bad, opts).join('\n'), /the page links \.\/xlights-web-viewer-source\.tgz, an archive/);
});

test('XLWV_PREVIEW_SHOW=1: the page asks the server for its show and has window.__xlwv, and passes every other check', async () => {
  const preview = openDist(await buildInto({ XLWV_SOURCEMAP: undefined, XLWV_PREVIEW_SHOW: '1' }));
  const js = preview.bundle();
  for (const s of ['/__show/__info.json', '__xlwv']) assert.ok(js.includes(s), `has ${s}`);
  for (const s of ['/__live', 'sendBeacon', ...LIGHTS_ONLY]) assert.ok(!js.includes(s), `lacks ${s}`);
  assert.deepEqual(checkDist(preview.dir, { ...opts, previewShow: true }), []);
  // The same checks with the deploy settings refuse it.
  assert.match(checkDist(preview.dir, opts).join('\n'), /the bundle has \/__show\//);
  // The default build has neither.
  for (const s of ['/__show/', '__xlwv']) assert.ok(!dist.bundle().includes(s), `default build lacks ${s}`);
});
