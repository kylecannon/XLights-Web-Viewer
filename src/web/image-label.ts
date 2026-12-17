// What the renderer needs to draw a show's Image and Label models
// (src/core/show.ts ShowSurface -> src/web/render/surfaces.ts SurfaceItem):
// each Image's picture, read from the show through the file resolver and
// processed as ImageModel processes it, and the Label fonts the show's
// Labels use, fetched only when there are Labels.
//
// A picture that is missing, or of a kind xLights cannot read, is drawn as
// xLights draws it, a red box with a cross; so is one this browser cannot
// decode, which xLights may draw. Each is named in the notes (the Status
// drawer), saying which. Fonts that do not load leave the Labels undrawn,
// with a note.

import type { Show } from '../core/show.ts';
import { imageAlpha, imageColourMode, imageTextures } from '../core/image-model.ts';
import { labelFontSize, labelQuads } from '../core/label-text.ts';
import type { SurfaceItem } from './render/surfaces.ts';
import type { LoadedLabelFont } from './label-fonts.ts';

export interface SurfaceSources {
  // A file named in the layout, by the path as written, or undefined.
  resolve(path: string): Promise<Blob | undefined>;
  // The file's pixels: straight RGBA, row 0 at the top; throws when it does
  // not decode, null when it is too large to draw.
  pixels(file: Blob): Promise<{ width: number; height: number; rgba: Uint8Array } | null>;
  fonts(sizes: number[]): Promise<Map<number, LoadedLabelFont>>;
}

function baseName(p: string): string {
  const s = p.replace(/\\/g, '/');
  return s.slice(s.lastIndexOf('/') + 1);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// The kind of a picture that starts with these bytes (16 are enough) when it
// is one xLights cannot read and some browser decodes, else null.
// xlImage::LoadFromMemory (src-core/utils/xlImage.cpp:337) is stb_image with
// every format compiled in (xlImage.cpp:25-26): JPEG, PNG, BMP, PSD, TGA,
// GIF, HDR, PIC and PNM, told apart by their bytes, whatever the file's name.
// TGA has no signature, so this names only kinds stb has no reader for; any
// other file goes to the browser, and one it cannot decode is named as that.
export function pictureXlightsCannotRead(head: Uint8Array): string | null {
  const at = (offset: number, text: string): boolean => [...text].every((c, i) => head[offset + i] === c.charCodeAt(0));
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'WebP';
  if (at(4, 'ftyp')) {
    const brand = String.fromCharCode(...head.subarray(8, 12));
    if (brand === 'avif' || brand === 'avis') return 'AVIF';
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return 'HEIF';
  }
  // An icon: a TGA cannot start 00 00 01 00 (image type 1 needs a colour map).
  if (head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0) return 'ICO';
  if (at(0, '\xff\x0a') || (at(4, 'JXL ') && head[3] === 0x0c)) return 'JPEG XL';
  let i = 0;
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x09 || head[i] === 0x0a || head[i] === 0x0d || head[i] === 0xef || head[i] === 0xbb || head[i] === 0xbf)) i++;
  if (at(i, '<svg') || at(i, '<?xml')) return 'SVG';
  return null;
}

// The items in the show's draw order. stale() true stops the work (a newer
// load began); the items so far are returned and should be dropped.
export async function surfaceItems(s: Show, src: SurfaceSources, notes: string[], stale: () => boolean = () => false): Promise<SurfaceItem[]> {
  const out: SurfaceItem[] = [];
  if (s.surfaces.length === 0) return out;
  const sizes = [...new Set(s.surfaces.flatMap((x) => (x.surface.kind === 'label' ? [labelFontSize(x.surface.fontSize)] : [])))];
  let fonts = new Map<number, LoadedLabelFont>();
  if (sizes.length > 0) {
    try {
      fonts = await src.fonts(sizes);
    } catch (err) {
      notes.push(`The Label fonts could not be loaded (${errorText(err)}); Label models are not drawn.`);
    }
  }
  for (const x of s.surfaces) {
    if (stale()) return out;
    const m = s.models[x.model];
    const at = { model: x.model, node: x.node, matrix: x.surface.matrix, boxMin: x.boxMin, boxMax: x.boxMax };
    const sf = x.surface;
    if (sf.kind === 'label') {
      const f = fonts.get(labelFontSize(sf.fontSize));
      if (!f) continue;
      // LabelModel.cpp:163: the text goes into the transparent program.
      out.push({ ...at, transparent: true, label: { quads: labelQuads(f.font, sf.text), colour: sf.colour, atlas: f.atlas } });
      continue;
    }
    let pixels: { width: number; height: number; base: Uint8Array; overlay: Uint8Array | null } | null = null;
    const name = baseName(sf.file);
    const file = sf.file === '' ? undefined : await src.resolve(sf.file);
    if (!file) {
      notes.push(`Image "${m.name}" needs ${name || 'a picture, and names none'}${name ? ', which is not in the show' : ''}: it is drawn as a red box with a cross, as xLights draws it.`);
    } else {
      const kind = pictureXlightsCannotRead(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
      if (kind !== null) {
        notes.push(`Image "${m.name}": ${name} is a ${kind} picture, which xLights cannot read; it is drawn as a red box with a cross, as xLights draws it.`);
      } else {
        try {
          const raw = await src.pixels(file);
          if (raw) {
            const t = imageTextures(raw.rgba, raw.width, raw.height, sf.whiteAsAlpha, imageColourMode(x.stringType));
            pixels = { width: raw.width, height: raw.height, base: t.base, overlay: t.overlay };
          } else {
            notes.push(`Image "${m.name}": ${name} could not be put on this GPU (larger than its biggest texture, or the GPU was reset); it is drawn as a red box with a cross.`);
          }
        } catch (err) {
          // xLights reads TGA, PSD, HDR, PIC and PNM pictures, which browsers
          // do not: the red cross here is the viewer's, unless the file is
          // broken for xLights too.
          notes.push(
            `Image "${m.name}": this browser cannot decode ${name} (${errorText(err)}); it is drawn as a red box with a cross. ` +
              'xLights draws the picture if it is a TGA, PSD, HDR, PIC or PNM file it can read.',
          );
        }
      }
    }
    // ImageModel.cpp:343: the picture goes into the solid program; the red
    // cross into the transparent one when the model has transparency (:324;
    // hasAlpha is set only by a picture that loaded).
    out.push({
      ...at,
      transparent: pixels === null && x.transparency !== 0,
      image: { pixels, offBrightness: sf.offBrightness, alpha: imageAlpha(x.transparency) },
    });
  }
  return out;
}
