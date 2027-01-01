// No name, path or camera value from the owner's show folder may appear in a
// file that git would pick up. The terms are read from XLWV_SHOW at run time
// (tools/show-terms.ts), so this file holds none of them; only local/, dist/
// and node_modules/ (all gitignored) may hold show data. test/dist.test.ts
// checks the production build the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { findLeaks, showTerms, walkFiles } from '../tools/show-terms.ts';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const SKIP_DIRS = new Set(['local', 'dist', 'node_modules', '.git']);

// Every file outside the gitignored directories. Their names are all checked;
// the contents of media and sequence files (gitignored by extension) are not read.
// The sequences .gitignore lets in are in test/shows, and test/shows.test.ts
// fails on one that carries anything but its lights.
function projectFiles(): string[] {
  const out: string[] = [];
  walkFiles(PROJECT_ROOT, (rel, isDir) => isDir && SKIP_DIRS.has(rel.split(path.sep)[0]), out);
  return out;
}

function tempDir(): string {
  const local = path.join(PROJECT_ROOT, 'local');
  fs.mkdirSync(local, { recursive: true });
  return fs.mkdtempSync(path.join(local, '.privacy-'));
}

test('the leak check matches whole terms in any case, joined by spaces, hyphens, underscores or nothing, numbers with or without sign, and file names', () => {
  const tmp = tempDir();
  try {
    const f = path.join(tmp, 'a.ts');
    fs.writeFileSync(f, "const a = 'porch rail left';\nconst b = 77.125;\nconst c = 'Porch Rail Lefty';\nconst d = 177.1250;\nconst e = 'local/porch-rail-left/x';\nconst f = 'porch_rail_left';\nconst g = 'PorchRailLeft';\nconst h = 'porch-rail-lefty';\n");
    const g = path.join(tmp, 'porch rail left.json');
    fs.writeFileSync(g, '{}\n');
    const h = path.join(tmp, 'Porch Rail Left.mp3');
    fs.writeFileSync(h, 'not text');
    const hits = findLeaks({ words: new Set(['Porch Rail Left']), numbers: new Set(['-77.125']) }, [f, g, h], tmp);
    assert.deepEqual(hits, [
      'a.ts:1 "Porch Rail Left"',
      'a.ts:2 "-77.125"',
      'a.ts:5 "Porch Rail Left"',
      'a.ts:6 "Porch Rail Left"',
      'a.ts:7 "Porch Rail Left"',
      'porch rail left.json (file name) "Porch Rail Left"',
      'Porch Rail Left.mp3 (file name) "Porch Rail Left"',
    ]);
    // Inside a mesh pack: the names, accents and curly quotes too, and not the
    // number, which is a vertex.
    const m = path.join(tmp, 'Hat.mesh');
    fs.writeFileSync(m, deflateSync('# made for porch rail left\nv 77.125 0 0\n# Théâtre Étoile\n# Neighbour’s Gate\n'));
    assert.deepEqual(findLeaks({ words: new Set(['Porch Rail Left', 'Théâtre Étoile', 'Neighbour’s Gate']), numbers: new Set(['-77.125']) }, [m], tmp), [
      'Hat.mesh:1 "Porch Rail Left"',
      'Hat.mesh:3 "Théâtre Étoile"',
      'Hat.mesh:4 "Neighbour’s Gate"',
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('show terms: names, file names and camera values, without type words, one-word names, phrases of the licence or short integers', () => {
  const tmp = tempDir();
  try {
    fs.writeFileSync(
      path.join(tmp, 'xlights_rgbeffects.xml'),
      `<xrgb><models>
        <model name="Arches" DisplayAs="Arches"/>
        <model name="Roof" DisplayAs="Single Line"/>
        <model name="Free Software" DisplayAs="Single Line"/>
        <model name="Porch Rail Left" DisplayAs="Single Line"/>
      </models>
      <modelGroups><modelGroup name="Yard Group 2" models="Porch Rail Left"/></modelGroups>
      <view_objects><view_object name="Mesh" DisplayAs="Mesh" ObjFile="Model.obj/abc-123.obj"/></view_objects>
      <Viewpoints><Camera name="My Cam" angleX="13" angleY="340" distance="-2000" zoom="0.75" panx="-12.5" pany="-1234" panz="0" is_3d="1"/></Viewpoints>
      </xrgb>`,
    );
    fs.writeFileSync(path.join(tmp, 'xlights_networks.xml'), '<Networks><Controller Name="Garage F16" Description="" IP="10.1.2.3"/></Networks>');
    fs.mkdirSync(path.join(tmp, 'Sequences'));
    fs.writeFileSync(path.join(tmp, 'Sequences', 'Some Band - Some Song.fseq'), '');
    fs.writeFileSync(path.join(tmp, 'Sequences', 'Waltz.fseq'), '');
    const terms = showTerms(tmp);
    assert.deepEqual(
      [...terms.words].sort(),
      ['10.1.2.3', 'abc-123', 'Garage F16', 'My Cam', 'Porch Rail Left', 'Some Band', 'Some Band - Some Song', 'Some Song', 'Yard Group 2', path.resolve(tmp)].sort(),
    );
    assert.deepEqual([...terms.numbers].sort(), ['-12.5', '-1234', '0.75']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// A name LICENSE holds is not looked for, so nothing of anyone's may be written into it.
test('LICENSE is the GNU licence word for word, with nothing added', () => {
  const sha256 = createHash('sha256').update(fs.readFileSync(path.join(PROJECT_ROOT, 'LICENSE'))).digest('hex');
  assert.equal(sha256, '800feca4c833ea883e05404d6993e6b08a77e01fa685a6020e59ad164cb6d7b8');
});

test('no name, path or camera value from the show folder is in a file git would commit (XLWV_SHOW)', (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  const terms = showTerms(show);
  t.diagnostic(`${terms.words.size} names and ${terms.numbers.size} camera values checked`);
  assert.ok(terms.words.size > 0, 'the show folder yields names to look for');
  const hits = findLeaks(terms, projectFiles(), PROJECT_ROOT);
  assert.deepEqual(hits, [], `show data in project files:\n${hits.join('\n')}`);
});
