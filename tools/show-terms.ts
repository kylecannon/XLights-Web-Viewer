// The identifying strings of a show folder, and a search for them in files.
// test/privacy.test.ts runs it over every file git would pick up, and
// test/dist.test.ts over the production build. The terms are read from the
// folder at run time, so no file here holds any of them.
import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { parseXml } from '../src/core/xml.ts';
import type { XmlElement } from '../src/core/xml.ts';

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

export function walkFiles(dir: string, skip: (rel: string, isDir: boolean) => boolean, out: string[], root = dir): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const rel = path.relative(root, p);
    if (skip(rel, e.isDirectory())) continue;
    if (e.isDirectory()) walkFiles(p, skip, out, root);
    else if (e.isFile()) out.push(p);
  }
}

export interface Terms {
  words: Set<string>;
  numbers: Set<string>;
}

// The identifying strings of a show folder: model, group, submodel, view object,
// view, alias and camera names, the mesh file, controller names, descriptions and
// addresses, and the names of its sequences and songs.
export function showTerms(show: string): Terms {
  const words = new Set<string>();
  const numbers = new Set<string>();
  const licence = fs.readFileSync(path.join(import.meta.dirname, '..', 'LICENSE'), 'utf8');
  const add = (s: string | undefined): void => {
    const t = (s ?? '').trim();
    if (t === '') return;
    if (XLIGHTS_WORDS.has(t.toLowerCase())) return;
    // A single plain word ("All", "Roof", a one-word song title) is ordinary
    // English and too common in code to identify anything.
    if (/^[A-Za-z]+$/.test(t)) return;
    // So is a phrase of the GNU licence, which nobody here wrote.
    if (nameRe(t).test(licence)) return;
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

// A name in a text. Its words may be joined by spaces, hyphens or underscores,
// or not at all: a folder named after a song is caught as well as the song's
// title.
function nameRe(name: string): RegExp {
  const joined = name.trim().split(/\s+/).map(escape).join('[\\s_-]*');
  return new RegExp(`(?<![A-Za-z0-9])${joined}(?![A-Za-z0-9])`, 'i');
}

// A file as text to search. A mesh pack (src/web/meshpacks) is compressed, so
// what it unpacks to; one that does not unpack is searched as it is.
export function fileText(file: string): string {
  if (!file.endsWith('.mesh')) return fs.readFileSync(file, 'utf8');
  const bytes = fs.readFileSync(file);
  try {
    return inflateSync(bytes).toString('utf8');
  } catch {
    return bytes.toString('utf8');
  }
}

// Each term found, as "<file>:<line> "<term>"" or "<file> (file name) "<term>"".
// A mesh pack is searched for names only: it is made of numbers, and one of
// them equal to a camera value says nothing.
export function findLeaks(terms: Terms, files: string[], root: string): string[] {
  const patterns: { term: string; re: RegExp; number?: boolean }[] = [];
  for (const w of terms.words) patterns.push({ term: w, re: nameRe(w) });
  // A number matches with or without its sign: -12.5 in the file is found as 12.5 too.
  for (const n of terms.numbers) patterns.push({ term: n, re: new RegExp(`(?<![0-9.])${escape(n.replace(/^-/, ''))}(?![0-9])`), number: true });
  const hits: string[] = [];
  for (const f of files) {
    const rel = path.relative(root, f);
    for (const p of patterns) if (p.re.test(rel)) hits.push(`${rel} (file name) "${p.term}"`);
    if (SKIP_EXT.test(f) || f.endsWith('.DS_Store')) continue;
    const within = f.endsWith('.mesh') ? patterns.filter((p) => !p.number) : patterns;
    fileText(f).split('\n').forEach((line, i) => {
      for (const p of within) if (p.re.test(line)) hits.push(`${path.relative(root, f)}:${i + 1} "${p.term}"`);
    });
  }
  return hits;
}
