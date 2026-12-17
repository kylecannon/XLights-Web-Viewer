// Image and Label models: what the builders read, what the show holds for
// them (a picture or text, no light), the Label text layout over xLights'
// font metrics, the Image picture processing, the fonts' files, and the
// renderer's items with their Status notes. Where they sit is checked
// against xLights itself in test/xlights-oracle.test.ts (layouts image.xml
// and label.xml); how they look, in the e2e gallery.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { parseXlColorRgba } from '../src/core/color.ts';
import { transformPoint } from '../src/core/math.ts';
import { LABEL_FONT_SIZES, labelBytes, labelFontSize, labelQuads, labelTextWidth } from '../src/core/label-text.ts';
import type { LabelFont } from '../src/core/label-text.ts';
import { imageAlpha, imageBrightness, imageChannelValue, imageColourMode, imageTextures } from '../src/core/image-model.ts';
import { decodeGreyPng } from '../src/core/grey-png.ts';
import { encodePng } from '../tools/png.ts';
import { decodeXpmRed, parseFontsH, xpmRed } from '../tools/label-fonts.ts';
import { loadLabelFonts } from '../src/web/label-fonts.ts';
import { surfaceItems } from '../src/web/image-label.ts';
import { pictureXlightsCannotRead } from '../src/web/picture.ts';
import type { SurfaceSources } from '../src/web/image-label.ts';

const FONTS_DIR = path.join(import.meta.dirname, '..', 'src', 'web', 'label-fonts');
const METRICS = JSON.parse(fs.readFileSync(path.join(FONTS_DIR, 'label-font-metrics.json'), 'utf8')) as { xlightsCommit: string; fonts: LabelFont[] };
const font = (size: number): LabelFont => METRICS.fonts.find((f) => f.size === size) as LabelFont;
const inflate = async (z: Uint8Array): Promise<Uint8Array> => new Uint8Array(zlib.inflateSync(z));

function layout(models: string, is3d = true): string {
  return `<xrgb><settings><LayoutMode3D value="${is3d ? 1 : 0}"/></settings><models>${models}</models></xrgb>`;
}

const IMAGE = (extra = ''): string =>
  `<model name="Pic" DisplayAs="Image" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="1" WorldPosX="10" WorldPosY="20" WorldPosZ="30" ScaleX="100" ScaleY="50" ScaleZ="1" ${extra}/>`;
const LABEL = (extra = ''): string =>
  `<model name="Sign" DisplayAs="Label" LayoutGroup="Default" StringType="Single Color White" StartChannel="10" WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="20" ScaleY="20" ScaleZ="1" ${extra}/>`;

test('the Image builder reads the picture, White As Alpha and OffBrightness, with xLights defaults', () => {
  const l = loadShowLayout(layout(IMAGE('Image="pictures/a.png" WhiteAsAlpha="True" OffBrightness="35"') + IMAGE().replace('"Pic"', '"Plain"')));
  const pic = l.models.find((m) => m.name === 'Pic')?.built.surface;
  assert.deepEqual(pic && { ...pic, matrix: undefined }, { kind: 'image', matrix: undefined, file: 'pictures/a.png', whiteAsAlpha: true, offBrightness: 35 });
  const plain = l.models.find((m) => m.name === 'Plain')?.built.surface;
  assert.deepEqual(plain && { ...plain, matrix: undefined }, { kind: 'image', matrix: undefined, file: '', whiteAsAlpha: false, offBrightness: 80 });
  assert.deepEqual(l.skipped, []);
});

test('the Label builder reads the text, its size (0 or less is 14) and its colour with alpha', () => {
  const l = loadShowLayout(
    layout(
      LABEL('LabelText="Peppermint Lane" LabelFontSize="22" LabelTextColor="#80FF8000"') +
        LABEL('LabelFontSize="0"').replace('"Sign"', '"Bare"') +
        LABEL('LabelText="" LabelFontSize="-3" LabelTextColor="rgba(0, 128, 255, 0.5)"').replace('"Sign"', '"Empty"'),
    ),
  );
  const get = (n: string): unknown => {
    const s = l.models.find((m) => m.name === n)?.built.surface;
    return s && { ...s, matrix: undefined };
  };
  assert.deepEqual(get('Sign'), { kind: 'label', matrix: undefined, text: 'Peppermint Lane', fontSize: 22, colour: [255, 128, 0, 128] });
  assert.deepEqual(get('Bare'), { kind: 'label', matrix: undefined, text: 'Label', fontSize: 14, colour: [255, 255, 255, 255] });
  assert.deepEqual(get('Empty'), { kind: 'label', matrix: undefined, text: '', fontSize: 14, colour: [0, 128, 255, 127] });
});

test("parseXlColorRgba: SetFromString's alpha, opaque unless the string gives one", () => {
  assert.deepEqual(parseXlColorRgba('#102030'), { r: 0x10, g: 0x20, b: 0x30, a: 255 });
  assert.deepEqual(parseXlColorRgba('#40102030'), { r: 0x10, g: 0x20, b: 0x30, a: 0x40 });
  assert.deepEqual(parseXlColorRgba('0x40102030'), { r: 0x10, g: 0x20, b: 0x30, a: 0x40 });
  assert.deepEqual(parseXlColorRgba('rgb(1, 2, 3)'), { r: 1, g: 2, b: 3, a: 255 });
  assert.deepEqual(parseXlColorRgba('rgba(1, 2, 3, 1)'), { r: 1, g: 2, b: 3, a: 255 });
  assert.deepEqual(parseXlColorRgba('rgba(1, 2, 3, 0.2)'), { r: 1, g: 2, b: 3, a: 51 });
  assert.deepEqual(parseXlColorRgba('red'), { r: 255, g: 0, b: 0, a: 255 });
});

test('the show places no light for an Image or Label and keeps its square, flattened in 2D', () => {
  for (const is3d of [true, false]) {
    const xml = layout(
      `<model name="Before" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="100" NumStrings="1" NodesPerString="3" LightsPerNode="1" WorldPosX="0" WorldPosY="0" WorldPosZ="0" X2="10" Y2="0" Z2="0"/>` +
        IMAGE('RotateY="30"') +
        LABEL(),
      is3d,
    );
    const s = buildShow(loadShowLayout(xml), { storedOffset: (c) => c });
    assert.equal(s.pixels.nodeIndex.length, 3, 'only the line has lights');
    assert.deepEqual(
      s.models.map((m) => [m.name, m.nodeCount, m.lightCount]),
      [
        ['Before', 3, 3],
        ['Pic', 1, 0],
        ['Sign', 1, 0],
      ].sort(),
    );
    assert.equal(s.surfaces.length, 2);
    const pic = s.surfaces.find((x) => s.models[x.model].name === 'Pic');
    assert.ok(pic);
    assert.equal(pic.node, s.models[pic.model].firstNode);
    assert.equal(pic.stringType, 'RGB Nodes');
    const corner = transformPoint(pic.surface.matrix, [0.5, 0.5, 0]);
    // Turned 30 degrees about y: the corner's x is cos(30) * 50 from the centre.
    assert.ok(Math.abs(corner[0] - (10 + 50 * Math.cos(Math.PI / 6))) < 1e-3, `${corner}`);
    if (is3d) assert.ok(Math.abs(corner[2] - (30 - 50 * Math.sin(Math.PI / 6))) < 1e-3, `${corner}`);
    else assert.equal(corner[2], 0);
    for (let k = 0; k < 3; k++) assert.ok(pic.boxMin[k] <= pic.boxMax[k]);
    assert.ok(Math.abs(pic.boxMax[1] - pic.boxMin[1] - 50) < 1e-6);
  }
});

test('an inactive Image or Label is drawn as an active one: ImageModel and LabelModel never ask', () => {
  const xml = layout(
    `<model name="Off Line" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="100" NumStrings="1" NodesPerString="3" WorldPosX="0" X2="10" Active="0"/>` +
      IMAGE('Image="pictures/a.png" Active="0"') +
      LABEL('LabelText="Hi" Active="0"'),
  );
  const s = buildShow(loadShowLayout(xml), { storedOffset: (c) => c });
  assert.deepEqual(s.inactive, ['Off Line'], 'the line draws nothing; the Image and Label are drawn, so not listed');
  assert.deepEqual(s.models.map((m) => m.name).sort(), ['Pic', 'Sign']);
  assert.deepEqual(s.surfaces.map((x) => s.models[x.model].name).sort(), ['Pic', 'Sign']);
  assert.equal(s.pixels.nodeIndex.length, 0, 'no lights: the line is inactive, the others are a picture and text');
  // Each keeps its place in the preview's list (the layout's order).
  assert.deepEqual([...s.pixels.modelRank],s.models.map((m) => (m.name === 'Pic' ? 1 : 2)));
});

test('labelFontSize: clamped to 8..40, then the nearest font at or below, as FindFont looks', () => {
  const cases: [number, number][] = [
    [1, 8],
    [8, 8],
    [13, 12],
    [14, 14],
    [15, 14],
    [27, 24],
    [30, 28],
    [39, 32],
    [40, 40],
    [100, 40],
  ];
  for (const [given, want] of cases) assert.equal(labelFontSize(given), want, `${given}`);
  for (const s of LABEL_FONT_SIZES) assert.ok(font(s), `metrics for ${s}`);
});

test('labelBytes: each UTF-8 byte outside space..tilde is one question mark', () => {
  assert.deepEqual(labelBytes('Caf\u00e9 ~'), [0x43, 0x61, 0x66, 0x3f, 0x3f, 0x20, 0x7e]);
  assert.deepEqual(labelBytes('a\tb'), [0x61, 0x3f, 0x62]);
});

test('labelQuads: six vertices a glyph, centred, the baseline at the bottom of the square, each glyph a quarter pixel on', () => {
  const f = font(40);
  const text = 'Hi A';
  const q = labelQuads(f, text);
  assert.equal(q.length, 3 * 6 * 4, 'a space draws nothing');
  const factor = 40;
  const bytes = labelBytes(text);
  const w = labelTextWidth(f, bytes, factor);
  const shift = 0.25 / factor;
  assert.ok(Math.abs(q[0] - (-w / 2 + shift)) < 1e-6, 'first glyph starts at -width/2, a quarter pixel in');
  const lastX2 = q[(3 * 6 - 2) * 4];
  assert.ok(Math.abs(lastX2 - (w / 2 + 3 * shift)) < 1e-5, `last glyph ends at width/2 plus a quarter pixel a glyph: ${lastX2}`);
  // y after the draw's Scale(1, -1, 1): the baseline at -0.5, the top maxH / size above it.
  assert.ok(Math.abs(q[1] - (-0.5 - shift)) < 1e-6);
  assert.ok(Math.abs(q[5] - (f.maxH / factor - 0.5 - shift)) < 1e-6);
  // 'A' is code 65: row 2, column 1 of the atlas.
  const a = 2 * 6 * 4;
  assert.ok(Math.abs(q[a + 2] - (1 + (f.maxW + 5) + 0.45) / f.atlasWidth) < 1e-6);
  assert.ok(Math.abs(q[a + 7] - (2 + 2 * (f.maxH + 5) + 0.45) / f.atlasHeight) < 1e-6);
  assert.equal(labelQuads(f, '').length, 0);
});

test('Image processing: White As Alpha, the colour mode grey and overlay, brightness and alpha as ImageModel works them out', () => {
  assert.equal(imageColourMode('RGB Nodes'), true);
  assert.equal(imageColourMode('Single Color White'), false);
  assert.equal(imageColourMode('Single Color Custom'), false);
  assert.equal(imageColourMode('Node Single Color'), false);

  // grey (200, 200, 200, 255), red (255, 0, 0, 255), half-clear blue (0, 0, 255, 100)
  const px = (): Uint8Array => Uint8Array.from([200, 200, 200, 255, 255, 0, 0, 255, 0, 0, 255, 100]);
  assert.deepEqual([...imageTextures(px(), 3, 1, false, false).base], [...px()]);
  assert.equal(imageTextures(px(), 3, 1, false, false).overlay, null);
  assert.deepEqual([...imageTextures(px(), 3, 1, true, false).base], [200, 200, 200, 200, 255, 0, 0, 255, 0, 0, 255, 100]);

  // Two more: a clear grey (90, 90, 90, 0) and a faint one (150, 150, 150, 40),
  // whose overlay alpha is the picture's alpha, not the scaled grey.
  const more = (): Uint8Array => Uint8Array.from([...px(), 90, 90, 90, 0, 150, 150, 150, 40]);
  const t = imageTextures(more(), 5, 1, false, true);
  // int c = (r * .2126 + g * .7152 + b * .0722) / 3: 66, 18, 6, 30, 50
  assert.deepEqual([...t.base], [66, 66, 66, 255, 18, 18, 18, 255, 6, 6, 6, 100, 30, 30, 30, 0, 50, 50, 50, 40]);
  // alpha min(a, l * 255 / 66) (ImageModel.cpp:313): 255, 69, 23, then
  // min(0, 115) and min(40, 193)
  assert.deepEqual([...(t.overlay ?? [])], [66, 66, 66, 255, 18, 18, 18, 69, 6, 6, 6, 23, 30, 30, 30, 0, 50, 50, 50, 40]);

  assert.equal(imageChannelValue(10, 200, 30), 200);
  assert.equal(imageBrightness(80, 0), 80);
  assert.equal(imageBrightness(80, 255), 100);
  assert.equal(imageBrightness(40, 128), 70);
  assert.equal(imageBrightness(0, 1), 0);
  assert.equal(imageAlpha(0), 255);
  assert.equal(imageAlpha(50), 127);
  assert.equal(imageAlpha(100), 0);
});

// A greyscale PNG with each row under the filter given (0..4), written here
// as the PNG spec gives the filters, to read back with decodeGreyPng.
function filteredPng(width: number, rows: number[][], filters: number[]): Uint8Array {
  const plain = encodePng(width, rows.length, 1, Uint8Array.from(rows.flat()));
  const raw: number[] = [];
  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  rows.forEach((row, y) => {
    const f = filters[y];
    raw.push(f);
    row.forEach((v, x) => {
      const a = x > 0 ? row[x - 1] : 0;
      const b = y > 0 ? rows[y - 1][x] : 0;
      const c = x > 0 && y > 0 ? rows[y - 1][x - 1] : 0;
      const pred = [0, a, b, (a + b) >> 1, paeth(a, b, c)][f];
      raw.push((v - pred) & 0xff);
    });
  });
  // Swap the IDAT of the plain file for this one.
  const idat = zlib.deflateSync(Uint8Array.from(raw));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(idat.length);
  const td = Buffer.concat([Buffer.from('IDAT'), idat]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(td));
  const ihdrEnd = 8 + 8 + 13 + 4;
  return Uint8Array.from(Buffer.concat([plain.subarray(0, ihdrEnd), len, td, crc, Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])]));
}

test('decodeGreyPng reads every row filter, and encodePng writes what it reads', async () => {
  const rows = [
    [0, 10, 250, 3],
    [255, 1, 2, 3],
    [7, 200, 100, 50],
    [9, 9, 240, 30],
    [120, 130, 140, 150],
  ];
  const got = await decodeGreyPng(filteredPng(4, rows, [0, 1, 2, 3, 4]), inflate);
  assert.deepEqual([got.width, got.height, [...got.grey]], [4, 5, rows.flat()]);
  const rgba = Uint8Array.from({ length: 3 * 2 * 4 }, (_, i) => (i * 37) & 0xff);
  const png = encodePng(3, 2, 4, rgba);
  assert.deepEqual([png[24], png[25]], [8, 6], '8-bit RGBA');
  await assert.rejects(decodeGreyPng(png, inflate), /not an 8-bit greyscale PNG/);
  await assert.rejects(decodeGreyPng(Uint8Array.from([1, 2, 3]), inflate), /not a PNG/);
});

test('the Label font converter: XPM colours as xlImage reads them', () => {
  assert.equal(xpmRed('#FF0000'), 255);
  assert.equal(xpmRed('#808080'), 128);
  assert.equal(xpmRed('gray50'), 127);
  assert.equal(xpmRed('grey100'), 255);
  assert.equal(xpmRed('white'), 255);
  assert.equal(xpmRed('None'), 0);
  const xpm = 'static const char *font_x_xpm[] = {\n"3 2 2 1",\n". c #000000",\n"# c #FFFFFF",\n".#.",\n"##."};\n';
  assert.deepEqual(decodeXpmRed(xpm), { width: 3, height: 2, red: Uint8Array.from([0, 255, 0, 255, 255, 0]) });
  const h = parseFontsH(`static FontInfoStruct font8(font_8_xpm, 8.0f, 6.0f, 2.0f, {${Array.from({ length: 95 }, (_, i) => `${i}.5f`).join(', ')}});`);
  assert.equal(h.get(8)?.maxH, 8);
  assert.equal(h.get(8)?.widths.length, 95);
  assert.equal(h.get(8)?.widths[94], 94.5);
});

test('the Label fonts: one atlas per size a Label can use, each the size its metrics give', async () => {
  const files = fs.readdirSync(FONTS_DIR).sort();
  assert.deepEqual(files, ['label-font-metrics.json', ...LABEL_FONT_SIZES.map((s) => `label-font-${s}.png`)].sort());
  assert.match(METRICS.xlightsCommit, /^[0-9a-f]{40}$/);
  assert.equal(METRICS.xlightsCommit, fs.readFileSync(path.join(import.meta.dirname, '..', 'tools', 'xlights-oracle', 'XLIGHTS_COMMIT'), 'utf8').trim());
  for (const s of LABEL_FONT_SIZES) {
    const f = font(s);
    assert.equal(f.widths.length, 95, `${s}`);
    const png = await decodeGreyPng(new Uint8Array(fs.readFileSync(path.join(FONTS_DIR, `label-font-${s}.png`))), inflate);
    assert.deepEqual([png.width, png.height], [f.atlasWidth, f.atlasHeight], `${s}`);
    assert.ok(png.grey.some((v) => v > 0), `${s} has glyphs`);
  }
});

// fetch over the files in src/web/label-fonts, counting what is asked for.
function fileFetcher(asked: string[], fail?: string): typeof fetch {
  return (async (input: URL | RequestInfo) => {
    const url = input instanceof URL ? input : new URL(String(input));
    const name = path.basename(url.pathname);
    asked.push(name);
    if (name === fail) return new Response('gone', { status: 404 });
    return new Response(fs.readFileSync(path.join(FONTS_DIR, name)));
  }) as typeof fetch;
}

test('loadLabelFonts fetches the metrics and only the sizes asked for, and fails on a missing atlas', async () => {
  const asked: string[] = [];
  assert.equal((await loadLabelFonts([], fileFetcher(asked))).size, 0);
  assert.deepEqual(asked, [], 'no Label, no fetch');
  const fonts = await loadLabelFonts([12, 40, 12], fileFetcher(asked));
  assert.deepEqual(asked.sort(), ['label-font-12.png', 'label-font-40.png', 'label-font-metrics.json']);
  const f12 = fonts.get(12);
  assert.ok(f12);
  assert.equal(f12.atlas.alpha.length, f12.atlas.width * f12.atlas.height);
  await assert.rejects(loadLabelFonts([14], fileFetcher([], 'label-font-14.png')), /label-font-14\.png: HTTP 404/);
});

test('the renderer items: pictures read and processed, a missing or broken one a red cross named in Status, Labels with their font', async () => {
  const xml = layout(
    IMAGE('Image="pictures/found.png" Transparency="40"') +
      IMAGE('Image="C:\\Show\\pictures\\gone.png" Transparency="40"').replace('"Pic"', '"Gone"') +
      IMAGE('Image="pictures/broken.png"').replace('"Pic"', '"Broken"') +
      IMAGE('Image=""').replace('"Pic"', '"Unset"') +
      IMAGE('Image="pictures/sky.png"').replace('"Pic"', '"Webp"') +
      IMAGE('Image="pictures/logo.tga"').replace('"Pic"', '"Targa"') +
      LABEL('LabelText="Hi" LabelFontSize="13"'),
  );
  const s = buildShow(loadShowLayout(xml), { storedOffset: (c) => c });
  const picture = Uint8Array.from([200, 200, 200, 255]);
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // RIFF....WEBP: a picture the browser decodes and xLights does not, whatever its name.
  const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  // A 1x1 uncompressed true-colour TGA header: xLights reads it, browsers do not.
  const TGA = Uint8Array.from([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 24, 0, 30, 60, 90]);
  const src: SurfaceSources = {
    resolve: async (p) =>
      p.endsWith('found.png') || p.endsWith('broken.png')
        ? new Blob([PNG, p])
        : p.endsWith('sky.png')
          ? new Blob([WEBP])
          : p.endsWith('logo.tga')
            ? new Blob([TGA])
            : undefined,
    pixels: async (b) => {
      const text = await b.text();
      if (text.endsWith('broken.png')) throw new Error('bad PNG');
      if (b.size === TGA.length) throw new Error('The source image could not be decoded.');
      return { width: 1, height: 1, rgba: picture.slice() };
    },
    fonts: async (sizes) => loadLabelFonts(sizes, fileFetcher([])),
  };
  const notes: string[] = [];
  const items = await surfaceItems(s, src, notes);
  const by = (n: string) => items.find((it) => s.models[it.model]?.name === n && s.models[it.model].firstNode === it.node);
  assert.equal(items.length, 7);
  assert.equal(by('Webp')?.image?.pixels, null);
  assert.equal(by('Targa')?.image?.pixels, null);
  const found = by('Pic');
  assert.ok(found?.image?.pixels);
  assert.equal(found.transparent, false, 'a picture goes in the solid program');
  assert.equal(found.image.alpha, imageAlpha(40));
  assert.deepEqual([...(found.image.pixels.overlay ?? [])], [66, 66, 66, 255], 'RGB Nodes: colour mode');
  const gone = by('Gone');
  assert.equal(gone?.image?.pixels, null);
  assert.equal(gone?.transparent, true, 'the red cross of a model with transparency goes in the transparent program');
  assert.equal(by('Broken')?.transparent, false);
  assert.equal(by('Unset')?.image?.pixels, null);
  const label = by('Sign');
  assert.equal(label?.transparent, true);
  assert.equal(label?.label?.atlas.width, font(12).atlasWidth, 'size 13 draws with the 12 font');
  assert.equal(label?.label?.quads.length, 2 * 6 * 4);
  // In the show's model order (by name).
  const browser = 'it is drawn as a red box with a cross. xLights draws the picture if it is a TGA, PSD, HDR, PIC or PNM file it can read.';
  assert.deepEqual(notes, [
    `Image "Broken": this browser cannot decode broken.png (bad PNG); ${browser}`,
    'Image "Gone" needs gone.png, which is not in the show: it is drawn as a red box with a cross, as xLights draws it.',
    `Image "Targa": this browser cannot decode logo.tga (The source image could not be decoded.); ${browser}`,
    'Image "Unset" needs a picture, and names none: it is drawn as a red box with a cross, as xLights draws it.',
    'Image "Webp": sky.png is a WebP picture, which xLights cannot read; it is drawn as a red box with a cross, as xLights draws it.',
  ]);
  const enc = (s: string): Uint8Array => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
  // stb_image reads these (or tries to): the browser decides.
  for (const [kind, head] of [
    ['PNG', PNG],
    ['JPEG', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])],
    ['GIF', enc('GIF89a')],
    ['BMP', enc('BM')],
    ['TGA', TGA],
    ['PSD', enc('8BPS')],
    ['HDR', enc('#?RADIANCE\n')],
    ['PNM', enc('P6\n')],
    ['PIC', Uint8Array.from([0x53, 0x80, 0xf6, 0x34])],
  ] as const) {
    assert.equal(pictureXlightsCannotRead(head), null, kind);
  }
  // Some browser reads each of these; stb_image has no reader for them.
  assert.equal(pictureXlightsCannotRead(WEBP), 'WebP');
  assert.equal(pictureXlightsCannotRead(enc('\0\0\0\x1cftypavif')), 'AVIF');
  assert.equal(pictureXlightsCannotRead(enc('\0\0\0\x18ftypheic')), 'HEIF');
  assert.equal(pictureXlightsCannotRead(Uint8Array.from([0, 0, 1, 0, 1, 0])), 'ICO');
  assert.equal(pictureXlightsCannotRead(Uint8Array.from([0xff, 0x0a, 0xfa])), 'JPEG XL');
  assert.equal(pictureXlightsCannotRead(enc('\0\0\0\x0cJXL \r\n\x87\n')), 'JPEG XL');
  assert.equal(pictureXlightsCannotRead(enc('<svg xmlns')), 'SVG');
  assert.equal(pictureXlightsCannotRead(enc('\n <?xml version')), 'SVG');

  const failed: string[] = [];
  const noFonts = await surfaceItems(s, { ...src, fonts: async () => Promise.reject(new Error('offline')) }, failed);
  assert.equal(noFonts.filter((it) => it.label).length, 0);
  assert.ok(failed.includes('The Label fonts could not be loaded (offline); Label models are not drawn.'), failed.join('\n'));
});
