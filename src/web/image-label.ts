// What the renderer needs to draw a show's Image and Label models
// (src/core/show.ts ShowSurface -> src/web/render/surfaces.ts SurfaceItem):
// each Image's picture, read from the show through the file resolver and
// processed as ImageModel processes it, and the Label fonts the show's
// Labels use, fetched only when there are Labels.
//
// A picture that is missing, cannot be opened, or is of a kind xLights cannot
// read is drawn as xLights draws it, a red box with a cross; so is one this
// browser cannot decode, which xLights may draw. Each is named in the notes (the Status
// drawer), saying which. Fonts that do not load leave the Labels undrawn,
// with a note.

import type { Show } from '../core/show.ts';
import { imageAlpha, imageColourMode, imageTextures } from '../core/image-model.ts';
import { labelFontSize, labelQuads } from '../core/label-text.ts';
import type { SurfaceImage, SurfaceItem } from './render/surfaces.ts';
import type { LoadedLabelFont } from './label-fonts.ts';
import { pictureXlightsCannotRead } from './picture.ts';

export interface SurfaceSources {
  // A file named in the layout, by the path as written, or undefined: the
  // same Blob for the same file, so its picture is read once.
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

type Pixels = NonNullable<SurfaceImage['pixels']>;

// What is at a picture's path: the file, if any; the kind of picture when it
// is one xLights cannot read; and why it could not be opened, else null.
interface FoundPicture {
  file: Blob | undefined;
  kind: string | null;
  unread: string | null;
}

async function findPicture(src: SurfaceSources, path: string): Promise<FoundPicture> {
  try {
    const file = path === '' ? undefined : await src.resolve(path);
    // The decoder (src/web/picture.ts decodeAsStored) refuses these too;
    // asked first here so the note says why.
    const kind = file ? pictureXlightsCannotRead(new Uint8Array(await file.slice(0, 16).arrayBuffer())) : null;
    return { file, kind, unread: null };
  } catch (err) {
    return { file: undefined, kind: null, unread: errorText(err) };
  }
}

// The sizes of the fonts the show's Labels use.
export function labelSizes(s: Pick<Show, 'surfaces'>): number[] {
  return [...new Set(s.surfaces.flatMap((x) => (x.surface.kind === 'label' ? [labelFontSize(x.surface.fontSize)] : [])))];
}

// The items in the show's draw order. stale() true stops the work (a newer
// load began); the items so far are returned and should be dropped.
export async function surfaceItems(s: Show, src: SurfaceSources, notes: string[], stale: () => boolean = () => false): Promise<SurfaceItem[]> {
  const out: SurfaceItem[] = [];
  if (s.surfaces.length === 0) return out;
  const sizes = labelSizes(s);
  let fonts = new Map<number, LoadedLabelFont>();
  if (sizes.length > 0) {
    try {
      fonts = await src.fonts(sizes);
    } catch (err) {
      notes.push(`The Label fonts could not be loaded (${errorText(err)}); Label models are not drawn.`);
    }
  }
  // Each picture is read once, however many Images name it, and worked out
  // once for each way they draw it: Images that draw the same share the
  // bytes, by which the renderer shares their textures.
  const found = new Map<string, FoundPicture>(); // by path as written
  const ways = new Map<Blob, Set<number>>();
  const wayOf = (whiteAsAlpha: boolean, stringType: string): number => (whiteAsAlpha ? 1 : 0) | (imageColourMode(stringType) ? 2 : 0);
  for (const x of s.surfaces) {
    const sf = x.surface;
    if (sf.kind === 'label') continue;
    if (stale()) return out;
    let f = found.get(sf.file);
    if (!f) found.set(sf.file, (f = await findPicture(src, sf.file)));
    if (f.file) ways.set(f.file, (ways.get(f.file) ?? new Set()).add(wayOf(sf.whiteAsAlpha, x.stringType)));
  }
  const drawn = new Map<Blob, Promise<Map<number, Pixels> | null>>();
  const draw = async (file: Blob): Promise<Map<number, Pixels> | null> => {
    const raw = await src.pixels(file);
    if (!raw) return null;
    const byWay = new Map<number, Pixels>();
    const todo = [...(ways.get(file) ?? [])];
    todo.forEach((way, i) => {
      // imageTextures changes the bytes it is given; the last way has no use for a copy.
      const rgba = i + 1 < todo.length ? raw.rgba.slice() : raw.rgba;
      const t = imageTextures(rgba, raw.width, raw.height, (way & 1) !== 0, (way & 2) !== 0);
      byWay.set(way, { width: raw.width, height: raw.height, base: t.base, overlay: t.overlay });
    });
    return byWay;
  };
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
    let pixels: Pixels | null = null;
    const name = baseName(sf.file);
    const { file, kind, unread } = found.get(sf.file) as FoundPicture;
    if (unread !== null) {
      notes.push(`Image "${m.name}": ${name} could not be read (${unread}); it is drawn as a red box with a cross, as xLights draws it.`);
    } else if (!file) {
      notes.push(`Image "${m.name}" needs ${name || 'a picture, and names none'}${name ? ', which is not in the show' : ''}: it is drawn as a red box with a cross, as xLights draws it.`);
    } else if (kind !== null) {
      notes.push(`Image "${m.name}": ${name} is a ${kind} picture, which xLights cannot read; it is drawn as a red box with a cross, as xLights draws it.`);
    } else {
      try {
        let made = drawn.get(file);
        if (!made) drawn.set(file, (made = draw(file)));
        pixels = (await made)?.get(wayOf(sf.whiteAsAlpha, x.stringType)) ?? null;
        if (pixels === null) {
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
