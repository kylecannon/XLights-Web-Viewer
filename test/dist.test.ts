// The production build, as it is deployed (README "Deploying to
// Cloudflare"): built into a temporary folder with the project's own Vite config,
// then each check in tools/check-dist.ts run as its own test. The build runs
// the same checks and fails on any problem; here they are also shown to catch a
// bad build, and the build for `pnpm preview` with the server's show
// (XLWV_PREVIEW_SHOW=1) is checked to differ from the default only as meant.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';
import { AUTOCONFIG_HINT, CHECKS, checkDist, openDist } from '../tools/check-dist.ts';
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

test('the _headers check catches a source archive sent without its type or with an encoding', () => {
  const bad = fs.mkdtempSync(path.join(TMP, 'xlwv-headers-'));
  temps.push(bad);
  fs.cpSync(dist.dir, bad, { recursive: true });
  const file = path.join(bad, '_headers');
  const good = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, good.replace('Content-Type: application/gzip', 'Content-Type: application/octet-stream'));
  assert.match(checkDist(bad, opts).join('\n'), /source\.tgz gets content-type application\/octet-stream/);
  fs.writeFileSync(file, `${good}  Content-Encoding: gzip\n`);
  assert.match(checkDist(bad, opts).join('\n'), /content-encoding gzip/);
});

test('XLWV_PREVIEW_SHOW=1: the page asks the server for its show and has window.__xlwv, and passes every other check', async () => {
  const preview = openDist(await buildInto({ XLWV_SOURCEMAP: undefined, XLWV_PREVIEW_SHOW: '1' }));
  const js = preview.bundle();
  for (const s of ['/__show/__info.json', '__xlwv']) assert.ok(js.includes(s), `has ${s}`);
  for (const s of ['/__live', 'sendBeacon', 'lights-guard', 'Send this show to the lights']) assert.ok(!js.includes(s), `lacks ${s}`);
  assert.deepEqual(checkDist(preview.dir, { ...opts, previewShow: true }), []);
  // The same checks with the deploy settings refuse it.
  assert.match(checkDist(preview.dir, opts).join('\n'), /the bundle has \/__show\//);
  // The default build has neither.
  for (const s of ['/__show/', '__xlwv']) assert.ok(!dist.bundle().includes(s), `default build lacks ${s}`);
});
