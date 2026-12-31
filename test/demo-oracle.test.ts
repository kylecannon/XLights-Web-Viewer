// The demo's yard still draws what xLights was asked about: hashes of what the
// viewer draws for every model and view object, at 30 of the demo's frames,
// against the ones tools/xlights-oracle/demo.ts wrote when all of it matched
// xLights' own code. No Docker and no xLights here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import type { DemoDigest } from '../tools/xlights-oracle/demo.ts';
import { demoDigest, DIGEST_FILE } from '../tools/xlights-oracle/demo.ts';

test('the demo draws what it drew when it was compared with xLights', () => {
  const want = JSON.parse(readFileSync(DIGEST_FILE, 'utf8')) as DemoDigest;
  const got = demoDigest();
  const again = 'compare it with xLights again: node tools/xlights-oracle/demo.ts (needs Docker)';
  const names = Object.keys({ ...want.drawn, ...got.drawn }).filter((n) => want.drawn[n] !== got.drawn[n]);
  assert.deepEqual(names, [], `drawn otherwise than when xLights was asked; ${again}`);
  assert.equal(got.layoutSha256, want.layoutSha256, `the demo's layout changed; ${again}`);
  assert.deepEqual([got.xlightsCommit, got.dumpSources], [want.xlightsCommit, want.dumpSources], `the oracle changed; ${again}`);
});
