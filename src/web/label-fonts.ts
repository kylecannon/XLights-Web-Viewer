// The Label fonts (src/web/label-fonts/, made by tools/label-fonts.ts from
// xLights' include/fonts): each atlas is a file of its own in the build,
// fetched only when a show has a Label or a Controller view object's label,
// and only the sizes they use (e2e/preview.spec.ts checks). A file is asked
// for once in the page's life (download.ts readKept).

import type { LabelFont } from '../core/label-text.ts';
import { decodeGreyPng } from '../core/grey-png.ts';
import { downloadError, readKept, readSite } from './download.ts';
import { inflate } from './inflate.ts';

// Written out one by one so the build emits each atlas as its own asset.
const ATLAS_URLS: Readonly<Record<number, URL>> = {
  8: new URL('./label-fonts/label-font-8.png', import.meta.url),
  9: new URL('./label-fonts/label-font-9.png', import.meta.url),
  10: new URL('./label-fonts/label-font-10.png', import.meta.url),
  11: new URL('./label-fonts/label-font-11.png', import.meta.url),
  12: new URL('./label-fonts/label-font-12.png', import.meta.url),
  14: new URL('./label-fonts/label-font-14.png', import.meta.url),
  16: new URL('./label-fonts/label-font-16.png', import.meta.url),
  18: new URL('./label-fonts/label-font-18.png', import.meta.url),
  20: new URL('./label-fonts/label-font-20.png', import.meta.url),
  22: new URL('./label-fonts/label-font-22.png', import.meta.url),
  24: new URL('./label-fonts/label-font-24.png', import.meta.url),
  28: new URL('./label-fonts/label-font-28.png', import.meta.url),
  32: new URL('./label-fonts/label-font-32.png', import.meta.url),
  40: new URL('./label-fonts/label-font-40.png', import.meta.url),
};
const METRICS_URL = new URL('./label-fonts/label-font-metrics.json', import.meta.url);

export interface LoadedLabelFont {
  font: LabelFont;
  // The atlas's alpha, one byte per pixel, row 0 at the top.
  atlas: { width: number; height: number; alpha: Uint8Array };
}

async function fetchBytes(url: URL, fetcher?: typeof fetch): Promise<Uint8Array> {
  try {
    return await (fetcher ? readSite(url, { fetcher }) : readKept(url));
  } catch (err) {
    throw new Error(`${url.pathname.split('/').pop()}: ${downloadError(err)}`);
  }
}

// Starts fetching the fonts of these sizes, for a loadLabelFonts to come. One
// that fails is asked for again by that call, which says what went wrong.
export function prefetchLabelFonts(sizes: Iterable<number>): void {
  const urls = [...sizes].flatMap((size) => ATLAS_URLS[size] ?? []);
  for (const url of urls.length > 0 ? [METRICS_URL, ...urls] : []) readKept(url).catch(() => undefined);
}

// The fonts of the given sizes (each a size labelFontSize returns), with their
// atlases decoded.
export async function loadLabelFonts(sizes: Iterable<number>, fetcher?: typeof fetch): Promise<Map<number, LoadedLabelFont>> {
  const want = [...new Set(sizes)];
  const out = new Map<number, LoadedLabelFont>();
  if (want.length === 0) return out;
  const metrics = JSON.parse(new TextDecoder().decode(await fetchBytes(METRICS_URL, fetcher))) as { fonts: LabelFont[] };
  await Promise.all(
    want.map(async (size) => {
      const font = metrics.fonts.find((x) => x.size === size);
      const url = ATLAS_URLS[size];
      if (!font || !url) throw new Error(`no Label font of size ${size}`);
      const png = await decodeGreyPng(await fetchBytes(url, fetcher), inflate);
      if (png.width !== font.atlasWidth || png.height !== font.atlasHeight) throw new Error(`Label font ${size}: the atlas is ${png.width}x${png.height}, its metrics say ${font.atlasWidth}x${font.atlasHeight}`);
      out.set(size, { font, atlas: { width: png.width, height: png.height, alpha: png.grey } });
    }),
  );
  return out;
}
