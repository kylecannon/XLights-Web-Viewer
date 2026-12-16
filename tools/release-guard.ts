// First step of `pnpm build:prod`, the build to deploy (README "Deploying to
// Cloudflare"). Refuses what would make dist/ something other than a
// reproducible build of a commit: uncommitted or untracked files, and the
// build switches that are for local use only. On Cloudflare's own builds
// (Pages: CF_PAGES=1, Workers Builds: WORKERS_CI=1) the checkout is a fresh
// clone, so changes there are listed but not refused; the build's own check
// (tools/check-dist.ts) still fails on anything Cloudflare adds to dist/.
import { execFileSync } from 'node:child_process';

const problems: string[] = [];
for (const name of ['XLWV_PREVIEW_SHOW', 'XLWV_SOURCEMAP']) {
  if (process.env[name]) problems.push(`${name} is set; it makes a build for local use only.`);
}

// git without git's own variables: under a hook, GIT_DIR and GIT_INDEX_FILE
// would point it at the hook's repository instead of this checkout.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

let dirty: string;
try {
  dirty = execFileSync('git', ['status', '--porcelain'], { cwd: import.meta.dirname + '/..', encoding: 'utf8', env }).trim();
} catch (err) {
  console.error(`build:prod needs the git checkout: ${(err as Error).message}`);
  process.exit(1);
}
if (dirty !== '') {
  const list = `The working tree differs from HEAD:\n${dirty}`;
  if (process.env.CF_PAGES === '1' || process.env.WORKERS_CI === '1') console.warn(list);
  else problems.push(`${list}\nCommit or remove these first: a build to deploy is made from a commit, so it can be made again.`);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
