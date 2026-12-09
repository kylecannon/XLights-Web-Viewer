// No name, path or camera value from the owner's show folder may appear in a
// file that git would pick up. The terms are read from XLWV_SHOW at run time,
// so this file holds none of them; only local/, dist/ and node_modules/ (all
// gitignored) may hold show data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseXml } from '../src/core/xml.ts';
import type { XmlElement } from '../src/core/xml.ts';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const SKIP_DIRS = new Set(['local', 'dist', 'node_modules', '.git']);
const SKIP_EXT = /\.(fseq|xsq|mp3|m4a|wav|ogg|obj|mtl|png|jpe?g|gif|webp|zip)$/i;

// xLights' own type words (src-core/XmlSerializer/XmlNodeKeys.h:451-486 and the
// DisplayAs variants the model factory accepts). A show may name a model or
// group after its type; such a name says nothing about the show.
const XLIGHTS_WORDS = new Set(
  [
    'Arches', 'Candy Canes', 'Channel Block', 'Circle', 'Cube', 'Custom', 'DmxMovingHead', 'DmxMovingHeadAdv',
    'DmxFloodArea', 'DmxFloodlight', 'DmxGeneral', 'DmxServo', 'DmxServo3d', 'DmxSkull', 'Icicles', 'Image',
    'Label', 'Matrix', 'Horiz Matrix', 'Vert Matrix', 'ModelGroup', 'MultiPoint', 'Single Line', 'Poly Line',
    'Sphere', 'Spinner', 'Star', 'Tree', 'Tree 360', 'Tree 180', 'Tree Flat', 'Tree Ribbon', 'Window Frame',
    'Wreath', 'Gridlines', 'Terrain', 'Terrian', 'Mesh', 'Ruler', 'Controller',
  ].map((w) => w.toLowerCase()),
);

// xLights' default camera values (ViewpointMgr.cpp:38 PreviewCamera::PreviewCamera).
const DEFAULT_CAMERA_VALUES = new Set(['0', '20', '5', '-2000', '1']);

function walkXml(el: XmlElement, visit: (e: XmlElement) => void): void {
  visit(el);
  for (const c of el.children) walkXml(c, visit);
}

function walkFiles(dir: string, skip: (rel: string, isDir: boolean) => boolean, out: string[], root = dir): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const rel = path.relative(root, p);
    if (skip(rel, e.isDirectory())) continue;
    if (e.isDirectory()) walkFiles(p, skip, out, root);
    else if (e.isFile()) out.push(p);
  }
}

interface Terms {
  words: Set<string>;
  numbers: Set<string>;
}

// The identifying strings of a show folder: model, group, submodel, view object,
// view, alias and camera names, the mesh file, controller names, descriptions and
// addresses, and the names of its sequences and songs.
function showTerms(show: string): Terms {
  const words = new Set<string>();
  const numbers = new Set<string>();
  const add = (s: string | undefined): void => {
    const t = (s ?? '').trim();
    if (t === '') return;
    if (XLIGHTS_WORDS.has(t.toLowerCase())) return;
    // A single plain word ("All", "Roof", a one-word song title) is ordinary
    // English and too common in code to identify anything.
    if (/^[A-Za-z]+$/.test(t)) return;
    words.add(t);
  };
  const rgb = parseXml(fs.readFileSync(path.join(show, 'xlights_rgbeffects.xml'), 'utf8'));
  walkXml(rgb, (e) => {
    if (['model', 'modelGroup', 'subModel', 'view_object', 'view', 'alias', 'Camera'].includes(e.name)) add(e.attrs.name);
    if (e.attrs.ObjFile) add(path.basename(e.attrs.ObjFile.replace(/\\/g, '/')).replace(/\.[^.]+$/, ''));
    if (e.name === 'Camera') {
      for (const [k, v] of Object.entries(e.attrs)) {
        if (k === 'name' || k === 'is_3d' || DEFAULT_CAMERA_VALUES.has(v)) continue;
        if (!/^-?\d+(\.\d+)?$/.test(v)) continue;
        // Short integers (13, 90, 340) are everywhere in code and CSS; anything
        // with a fraction or four or more digits is specific enough to look for.
        if (v.includes('.') || v.replace('-', '').length >= 4) numbers.add(v);
      }
    }
  });
  const netFile = path.join(show, 'xlights_networks.xml');
  if (fs.existsSync(netFile)) {
    walkXml(parseXml(fs.readFileSync(netFile, 'utf8')), (e) => {
      if (e.name === 'Controller') {
        add(e.attrs.Name);
        add(e.attrs.Description);
        if (e.attrs.IP && /\d+\.\d+\.\d+\.\d+/.test(e.attrs.IP)) words.add(e.attrs.IP);
      }
    });
  }
  const files: string[] = [];
  walkFiles(show, (rel, isDir) => isDir && (rel === 'Backup' || rel.endsWith('RenderCache')), files);
  for (const f of files) {
    if (!/\.(fseq|xsq|mp3|m4a|wav|ogg|obj)$/i.test(f)) continue;
    const base = path.basename(f).replace(/\.[^.]+$/, '');
    add(base);
    for (const part of base.split(' - ')) add(part);
  }
  // The folder's own absolute path (its last segment alone may be ordinary words).
  words.add(path.resolve(show));
  return { words, numbers };
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Every file outside the gitignored directories. Their names are all checked;
// the contents of media and sequence files (gitignored by extension) are not read.
function projectFiles(): string[] {
  const out: string[] = [];
  walkFiles(PROJECT_ROOT, (rel, isDir) => isDir && SKIP_DIRS.has(rel.split(path.sep)[0]), out);
  return out;
}

function findLeaks(terms: Terms, files: string[], root: string): string[] {
  const patterns: { term: string; re: RegExp }[] = [];
  for (const w of terms.words) patterns.push({ term: w, re: new RegExp(`(?<![A-Za-z0-9])${escape(w)}(?![A-Za-z0-9])`, 'i') });
  // A number matches with or without its sign: -12.5 in the file is found as 12.5 too.
  for (const n of terms.numbers) patterns.push({ term: n, re: new RegExp(`(?<![0-9.])${escape(n.replace(/^-/, ''))}(?![0-9])`) });
  const hits: string[] = [];
  for (const f of files) {
    const rel = path.relative(root, f);
    for (const p of patterns) if (p.re.test(rel)) hits.push(`${rel} (file name) "${p.term}"`);
    if (SKIP_EXT.test(f) || f.endsWith('.DS_Store')) continue;
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    lines.forEach((line, i) => {
      for (const p of patterns) if (p.re.test(line)) hits.push(`${path.relative(root, f)}:${i + 1} "${p.term}"`);
    });
  }
  return hits;
}

function tempDir(): string {
  const local = path.join(PROJECT_ROOT, 'local');
  fs.mkdirSync(local, { recursive: true });
  return fs.mkdtempSync(path.join(local, '.privacy-'));
}

test('the leak check matches whole terms in any case, numbers with or without sign, and file names', () => {
  const tmp = tempDir();
  try {
    const f = path.join(tmp, 'a.ts');
    fs.writeFileSync(f, "const a = 'porch rail left';\nconst b = 77.125;\nconst c = 'Porch Rail Lefty';\nconst d = 177.1250;\n");
    const g = path.join(tmp, 'porch rail left.json');
    fs.writeFileSync(g, '{}\n');
    const h = path.join(tmp, 'Porch Rail Left.mp3');
    fs.writeFileSync(h, 'not text');
    const hits = findLeaks({ words: new Set(['Porch Rail Left']), numbers: new Set(['-77.125']) }, [f, g, h], tmp);
    assert.deepEqual(hits, [
      'a.ts:1 "Porch Rail Left"',
      'a.ts:2 "-77.125"',
      'porch rail left.json (file name) "Porch Rail Left"',
      'Porch Rail Left.mp3 (file name) "Porch Rail Left"',
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('show terms: names, file names and camera values, without type words, one-word names or short integers', () => {
  const tmp = tempDir();
  try {
    fs.writeFileSync(
      path.join(tmp, 'xlights_rgbeffects.xml'),
      `<xrgb><models>
        <model name="Arches" DisplayAs="Arches"/>
        <model name="Roof" DisplayAs="Single Line"/>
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
