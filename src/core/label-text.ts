// A Label model's text as xLights lays it out: which of its bitmap fonts it
// uses, and one textured quad per character in model-local units.
//
// The fonts are xLights' include/fonts/font_<size>.xpm atlases, 16 characters
// to a row from ' ' to '~', with the metrics include/fonts/fonts.h gives each.
// tools/label-fonts.ts converts the sizes a Label can use into
// src/web/label-fonts/ (one grey PNG per size, the XPM's red channel, which
// is the alpha xLights samples, and label-font-metrics.json); the page fetches them only
// for a show with a Label (src/web/label-fonts.ts).
//
// Browser-safe: no node: imports.

// One font's metrics, as label-font-metrics.json holds them.
export interface LabelFont {
  size: number;
  maxH: number;
  maxW: number;
  maxD: number;
  widths: number[]; // per character from ' ' to '~', 95 of them
  atlasWidth: number; // the PNG's size in pixels
  atlasHeight: number;
}

// port of src-core/graphics/xlFontInfo.cpp:47 xlFontInfo::init (the sizes it
// has a font for), the ones a Label can reach: LabelModel clamps its size to
// 8..40 (LabelModel.cpp:136), and FindFont looks downward first, so 44, 56 and
// 88 are never used.
export const LABEL_FONT_SIZES: readonly number[] = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 32, 40];

// port of src-core/models/LabelModel.cpp:136 (std::max(8, std::min(_fontSize, 40)))
// and src-core/graphics/xlFontInfo.cpp:182 xlFontInfo::FindFont: the nearest
// font at or below the size, else the nearest above.
export function labelFontSize(fontSize: number): number {
  const size = Math.max(8, Math.min(fontSize, 40));
  for (let t = size; t > 0; t--) if (LABEL_FONT_SIZES.includes(t)) return t;
  for (let t = size; t <= 88; t++) if (LABEL_FONT_SIZES.includes(t)) return t;
  return LABEL_FONT_SIZES[0];
}

const SPACE = 0x20;
const TILDE = 0x7e;
const QUESTION = 0x3f;

// The text as xLights walks it: the UTF-8 bytes of the std::string, each
// outside ' '..'~' drawn as '?' (xlFontInfo.cpp:104 and :123), so a
// character of three UTF-8 bytes is three question marks.
export function labelBytes(text: string): number[] {
  return Array.from(new TextEncoder().encode(text), (b) => (b < SPACE || b > TILDE ? QUESTION : b));
}

const f = Math.fround;

// port of src-core/graphics/xlFontInfo.cpp:97 xlFontInfo::widthOf
export function labelTextWidth(font: LabelFont, bytes: readonly number[], factor: number): number {
  if (font.widths.length < TILDE - SPACE + 1) return 0;
  let w = 0;
  for (const b of bytes) w = f(w + f(font.widths[b - SPACE]));
  return f(w / factor);
}

// port of src-core/graphics/xlFontInfo.cpp:112 xlFontInfo::populate
// Appends six vertices per drawn character to out as x, y, u, v (float
// arithmetic, as xLights does it). y is down from yBase: the caller flips it.
export function populate(font: LabelFont, x0: number, yBase: number, bytes: readonly number[], factor: number, out: number[]): void {
  if (font.widths.length === 0 || bytes.length === 0) return;
  const textureHeight = font.atlasHeight;
  const textureWidth = font.atlasWidth;
  const maxW = f(font.maxW);
  const maxH = f(font.maxH);
  let x = f(x0);
  for (const ch of bytes) {
    const w = f(font.widths[ch - SPACE]);
    if (ch === SPACE) {
      x = f(x + f(f(font.widths[0]) / factor));
      continue;
    }
    // int linei = ch - ' '; linei /= 16.0;
    const linei = Math.trunc((ch - SPACE) / 16);
    const line = linei;
    const pos = f(ch - SPACE - linei * 16);

    let tx = f(1 + f(pos * f(maxW + 5)));
    let tx2 = f(tx + w);
    let x2 = f(x + f(w / factor));
    let ty2 = f(2 + f(line * f(maxH + 5)));
    let ty = f(ty2 + maxH);
    let y = f(yBase);
    let y2 = f(yBase - f(maxH / factor));

    // samples need to be from within the pixel
    ty = f(ty + 0.45);
    ty2 = f(ty2 + 0.45);
    tx = f(tx + 0.45);
    tx2 = f(tx2 + 0.45);
    tx = f(tx / textureWidth);
    tx2 = f(tx2 / textureWidth);
    ty2 = f(ty2 / textureHeight);
    ty = f(ty / textureHeight);

    const q = f(0.25 / factor);
    y = f(y + q);
    y2 = f(y2 + q);
    x = f(x + q);
    x2 = f(x2 + q);

    out.push(x, y, tx, ty, x, y2, tx, ty2, x2, y2, tx2, ty2, x2, y2, tx2, ty2, x2, y, tx2, ty, x, y, tx, ty);
    x = f(x + f(w / factor));
  }
}

// port of src-core/models/LabelModel.cpp:135 (the layout part of
// LabelModel::DisplayModelOnWindow): the text centred across the model, its
// baseline at the bottom of the model's square, one unit of the font's size
// one model unit (factor = the font's size). Returns x, y, u, v per vertex,
// six per drawn character, in model-local units after the draw's
// Scale(1, -1, 1), so y is up as in the layout.
export function labelQuads(font: LabelFont, text: string): Float32Array {
  const bytes = labelBytes(text);
  if (bytes.length === 0) return new Float32Array(0);
  const factor = font.size;
  const textW = labelTextWidth(font, bytes, factor);
  const out: number[] = [];
  populate(font, f(-textW / 2), 0.5, bytes, factor, out);
  for (let i = 1; i < out.length; i += 4) out[i] = -out[i];
  return Float32Array.from(out);
}
