// Deploying to Cloudflare (docs/deploying.md "Cloudflare Workers, Git integration"): the committed
// wrangler.jsonc, which serves dist/ as a Worker's static assets and keeps
// Workers Builds' automatic configuration from running, and the release guard
// that starts `pnpm build:prod` on Cloudflare's build machines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AUTOCONFIG_HINT } from '../tools/check-dist.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

// JSON with `//` comment lines, as wrangler.jsonc is written here.
function readJsonc(file: string): Record<string, unknown> {
  const text = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n');
  return JSON.parse(text) as Record<string, unknown>;
}

// Deleting the file would bring automatic configuration back, so this test
// and the next fail with the same advice as the build's check of dist/.
test('wrangler.jsonc: dist/ as static assets, no Worker script, 404.html for unknown paths, no Pages output', () => {
  const file = path.join(ROOT, 'wrangler.jsonc');
  assert.ok(fs.existsSync(file), `wrangler.jsonc is missing. ${AUTOCONFIG_HINT}`);
  const c = readJsonc(file);
  assert.equal(typeof c.name, 'string');
  assert.match(c.name as string, /^[a-z0-9-]+$/);
  assert.match(c.compatibility_date as string, /^\d{4}-\d{2}-\d{2}$/);
  // A Worker script would answer before the assets and their _headers.
  for (const k of ['main', 'pages_build_output_dir', 'build', 'site']) assert.equal(c[k], undefined, k);
  assert.deepEqual(c.assets, { directory: './dist', not_found_handling: '404-page', html_handling: 'auto-trailing-slash' });
  // Production answers at its workers.dev address, and each pull request's
  // Preview at its own. `wrangler preview` refuses a file with no previews
  // block; an empty one keeps Previews on the top-level assets, with no
  // bindings or vars to point anywhere else.
  assert.equal(c.workers_dev, true);
  assert.equal(c.preview_urls, true);
  assert.deepEqual(c.previews, {});
  // One configuration file, so there is no doubt which one Wrangler reads.
  for (const other of ['wrangler.json', 'wrangler.toml']) assert.ok(!fs.existsSync(path.join(ROOT, other)), other);
});

test('no Cloudflare plugin or Wrangler in the project: the dashboard runs Wrangler, the build stays plain Vite', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
  const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies };
  for (const name of Object.keys(deps)) assert.ok(name !== 'wrangler' && !name.startsWith('@cloudflare/'), `package.json has ${name}. ${AUTOCONFIG_HINT}`);
  for (const f of ['vite.config.ts', 'pnpm-lock.yaml']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, f), 'utf8'), /@cloudflare\/vite-plugin|\bwrangler@/, `${f} names Wrangler or its plugin. ${AUTOCONFIG_HINT}`);
  }
});

test('.wrangler/ is ignored, so a local wrangler dev leaves the tree clean for build:prod', () => {
  const out = spawnSync('git', ['check-ignore', '-q', '.wrangler/state'], { cwd: ROOT, env: cleanEnv() });
  assert.equal(out.status, 0);
});

// The environment without git's own variables. A git hook running these tests
// sets GIT_DIR and GIT_INDEX_FILE, and git in the scratch repository would then
// stage into this repository's index instead.
function cleanEnv(): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
}

// tools/release-guard.ts, copied into a scratch repository so its tree can be
// made dirty without touching this one.
function guardRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-guard-'));
  fs.mkdirSync(path.join(dir, 'tools'));
  fs.copyFileSync(path.join(ROOT, 'tools/release-guard.ts'), path.join(dir, 'tools/release-guard.ts'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, stdio: 'ignore', env: cleanEnv() });
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'guard');
  return dir;
}

function runGuard(dir: string, env: Record<string, string>): { status: number | null; stderr: string } {
  const base = cleanEnv();
  for (const k of ['CF_PAGES', 'WORKERS_CI', 'XLWV_PREVIEW_SHOW', 'XLWV_SOURCEMAP']) delete base[k];
  const out = spawnSync(process.execPath, [path.join(dir, 'tools/release-guard.ts')], { env: { ...base, ...env }, encoding: 'utf8' });
  return { status: out.status, stderr: out.stderr };
}

test('the release guard: a dirty tree is refused here, listed on Cloudflare (Pages and Workers Builds); local-only switches are refused everywhere', () => {
  const dir = guardRepo();
  try {
    assert.equal(runGuard(dir, {}).status, 0, 'clean tree');
    fs.writeFileSync(path.join(dir, 'untracked.txt'), 'x');
    const here = runGuard(dir, {});
    assert.equal(here.status, 1);
    assert.match(here.stderr, /untracked\.txt[\s\S]*Commit or remove these first/);
    for (const env of [{ CF_PAGES: '1' }, { WORKERS_CI: '1' }]) {
      const r = runGuard(dir, env);
      assert.equal(r.status, 0, JSON.stringify(env));
      assert.match(r.stderr, /untracked\.txt/);
    }
    assert.equal(runGuard(dir, { WORKERS_CI: '0' }).status, 1);
    for (const env of [{ WORKERS_CI: '1', XLWV_SOURCEMAP: '1' }, { CF_PAGES: '1', XLWV_PREVIEW_SHOW: '1' }]) {
      assert.equal(runGuard(dir, env).status, 1, JSON.stringify(env));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Run under a git hook, this file's tests inherit GIT_DIR and GIT_INDEX_FILE.
// Once that made the scratch `git init` rewrite the hook's repository (its
// config gained core.bare = true). With those variables pointing at another
// repository, the scratch repository must leave it byte for byte as it was.
test('the scratch repository never touches the repository named by GIT_DIR', () => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-outer-'));
  const saved = { GIT_DIR: process.env.GIT_DIR, GIT_INDEX_FILE: process.env.GIT_INDEX_FILE };
  let scratch: string | undefined;
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: outer, stdio: 'ignore', env: cleanEnv() });
    git('init', '-q');
    fs.writeFileSync(path.join(outer, 'a.txt'), 'a');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'outer');
    const gitDir = path.join(outer, '.git');
    const before = { config: fs.readFileSync(path.join(gitDir, 'config')), index: fs.readFileSync(path.join(gitDir, 'index')) };
    process.env.GIT_DIR = gitDir;
    process.env.GIT_INDEX_FILE = path.join(gitDir, 'index');
    scratch = guardRepo();
    assert.deepEqual(fs.readFileSync(path.join(gitDir, 'config')), before.config, 'outer config unchanged');
    assert.deepEqual(fs.readFileSync(path.join(gitDir, 'index')), before.index, 'outer index unchanged');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(outer, { recursive: true, force: true });
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }
});
