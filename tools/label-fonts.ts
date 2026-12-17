// Converts the bitmap fonts a Label model can use from xLights into the
// files the page fetches for a show with a Label:
//
//   src/web/label-fonts/label-font-<size>.png   one per size in
//       LABEL_FONT_SIZES (src/core/label-text.ts): the XPM atlas as an 8-bit
//       grey PNG holding its red channel, which is the alpha xLights samples
//       (xlFontInfo.cpp:87 xlFontInfo::load)
//   src/web/label-fonts/label-font-metrics.json  each size's metrics from
//       include/fonts/fonts.h, and the atlas size
//
//   node tools/label-fonts.ts /path/to/xLights
//
// The files are read from the commit tools/xlights-oracle/XLIGHTS_COMMIT pins,
// through git show, so what the checkout has checked out does not matter and
// nothing in it is written. Run again after moving the pin.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { encodePng } from './png.ts';
import { LABEL_FONT_SIZES } from '../src/core/label-text.ts';
import type { LabelFont } from '../src/core/label-text.ts';

const ROOT = path.join(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'src', 'web', 'label-fonts');
const PIN = path.join(ROOT, 'tools', 'xlights-oracle', 'XLIGHTS_COMMIT');

// port of src-core/utils/xlImage.cpp:512 hexDigit and :522 parseXpmColor: the
// red byte of an XPM colour (the fonts' colours are grey).
function hexDigit(c: string): number {
  return /^[0-9a-fA-F]$/.test(c) ? parseInt(c, 16) : -1;
}

export function xpmRed(spec: string): number {
  const s = spec.replace(/^[ \t]+/, '');
  if (s[0] === '#') {
    const hex = /^[^ \t]*/.exec(s.slice(1))?.[0] ?? '';
    if (hex.length === 6 || hex.length === 12) {
      const r1 = hexDigit(hex[0]);
      const r2 = hexDigit(hex[1]);
      return r1 < 0 || r2 < 0 ? 0 : (r1 << 4) | r2;
    }
    if (hex.length === 3) {
      const r = hexDigit(hex[0]);
      return r < 0 ? 0 : (r << 4) | r;
    }
    return 0; // parseXpmColor fails: the entry stays {0, 0, 0, 255}
  }
  const name = s.replace(/[ \t]+$/, '').toLowerCase();
  if (name === 'none' || name === 'black' || name === 'green' || name === 'blue' || name === 'cyan') return 0;
  if (name === 'white' || name === 'red' || name === 'yellow' || name === 'magenta') return 255;
  const g = /^gr[ae]y(.+)$/.exec(name);
  if (g && /^[0-9]+$/.test(g[1])) {
    const v = parseInt(g[1], 10);
    if (v >= 0 && v <= 100) return Math.trunc((v * 255) / 100);
  }
  return 0; // unknown name: black
}

// port of src-core/utils/xlImage.cpp:634 xlImage::xlImage(const char* const*):
// the strings of the XPM array, decoded to the red byte per pixel.
export function decodeXpmRed(source: string): { width: number; height: number; red: Uint8Array } {
  const strings = [...source.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
  const [w, h, numColors, cpp] = strings[0].trim().split(/\s+/).map((v) => parseInt(v, 10));
  if (!(w > 0 && h > 0 && numColors > 0 && cpp > 0 && cpp <= 4)) throw new Error(`bad XPM header "${strings[0]}"`);
  const colours = new Map<string, number>();
  for (let i = 0; i < numColors; i++) {
    const line = strings[1 + i];
    const key = line.slice(0, cpp);
    // The value after the "c" key; the fonts' lines have no other keys.
    const m = /(?:^|[ \t])c[ \t]+(.*)$/.exec(line.slice(cpp));
    colours.set(key, m ? xpmRed(m[1]) : 0);
  }
  const red = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = strings[1 + numColors + y];
    if (row === undefined || row.length < w * cpp) continue; // a short row is transparent black
    for (let x = 0; x < w; x++) red[y * w + x] = colours.get(row.slice(x * cpp, (x + 1) * cpp)) ?? 0;
  }
  return { width: w, height: h, red };
}

// The FontInfoStruct lines of include/fonts/fonts.h: maxH, maxW, maxD and the
// 95 widths, by size.
export function parseFontsH(text: string): Map<number, { maxH: number; maxW: number; maxD: number; widths: number[] }> {
  const out = new Map<number, { maxH: number; maxW: number; maxD: number; widths: number[] }>();
  const re = /static FontInfoStruct font(\d+)\(font_\d+_xpm,\s*([-\d.]+)f,\s*([-\d.]+)f,\s*([-\d.]+)f,\s*\{([^}]*)\}\);/g;
  for (const m of text.matchAll(re)) {
    const widths = m[5]
      .split(',')
      .map((s) => s.trim().replace(/f$/, ''))
      .filter((s) => s !== '')
      .map(Number);
    out.set(Number(m[1]), { maxH: Number(m[2]), maxW: Number(m[3]), maxD: Number(m[4]), widths });
  }
  return out;
}

if (import.meta.main) {
  const xl = process.argv[2] ?? process.env.XLIGHTS_SRC;
  if (!xl) {
    console.error('usage: node tools/label-fonts.ts /path/to/xLights');
    process.exit(2);
  }
  const commit = fs.readFileSync(PIN, 'utf8').trim();
  const show = (file: string): string => execFileSync('git', ['-C', xl, 'show', `${commit}:${file}`], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const infos = parseFontsH(show('include/fonts/fonts.h'));
  fs.mkdirSync(OUT, { recursive: true });
  const fonts: LabelFont[] = [];
  for (const size of LABEL_FONT_SIZES) {
    const info = infos.get(size);
    if (!info || info.widths.length !== 95) throw new Error(`include/fonts/fonts.h: no metrics for font ${size}`);
    const xpm = decodeXpmRed(show(`include/fonts/font_${size}.xpm`));
    const png = encodePng(xpm.width, xpm.height, 1, xpm.red);
    fs.writeFileSync(path.join(OUT, `label-font-${size}.png`), png);
    fonts.push({ size, ...info, atlasWidth: xpm.width, atlasHeight: xpm.height });
    console.log(`label-font-${size}.png: ${xpm.width}x${xpm.height}, ${png.length} bytes`);
  }
  const json = { xlightsCommit: commit, fonts };
  fs.writeFileSync(path.join(OUT, 'label-font-metrics.json'), `${JSON.stringify(json, null, 1)}\n`);
  console.log(`label-font-metrics.json: ${fonts.length} fonts`);
}
