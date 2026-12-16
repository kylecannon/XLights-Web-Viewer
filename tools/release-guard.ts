// First step of `pnpm build:prod`, the build to deploy (README "Deploying to
// Cloudflare"). Refuses what would make dist/ differ from the committed
// source it ships (xlights-web-viewer-source.tgz is `git archive HEAD`):
// uncommitted or untracked files, and the build switches that are for local
// use only. On Cloudflare's own builds (Pages: CF_PAGES=1, Workers Builds:
// WORKERS_CI=1) the checkout is a fresh clone, so changes there are listed but
// not refused; the build's own check (tools/check-dist.ts) still fails on
// anything Cloudflare adds to dist/.
import { execFileSync } from 'node:child_process';

const problems: string[] = [];
for (const name of ['XLWV_PREVIEW_SHOW', 'XLWV_SOURCEMAP']) {
  if (process.env[name]) problems.push(`${name} is set; it makes a build for local use only.`);
}

let dirty: string;
try {
  dirty = execFileSync('git', ['status', '--porcelain'], { cwd: import.meta.dirname + '/..', encoding: 'utf8' }).trim();
} catch (err) {
  console.error(`build:prod needs the git checkout: ${(err as Error).message}`);
  process.exit(1);
}
if (dirty !== '') {
  const list = `The working tree differs from HEAD:\n${dirty}`;
  if (process.env.CF_PAGES === '1' || process.env.WORKERS_CI === '1') console.warn(list);
  else problems.push(`${list}\nCommit or remove these first: the deployed source is HEAD.`);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
