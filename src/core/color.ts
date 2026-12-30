// Colour pipeline: stored channel bytes -> the colour the xLights house preview
// draws for a node.
//
// xLights order (src-ui-wx/layout/ModelPreview.cpp:1302 ModelPreview::Render calls
// Model::SetNodeChannelValues -> NodeBaseClass::SetFromChannels for every node,
// then src-core/models/Model.cpp:3137 Model::DisplayModelOnWindow does, per node,
// in its colour loop at :3389):
//   1. Nodes[n]->GetColor(color)                 -> decode (makeNodeDecoder)
//   2. modelDimmingCurve->reverse(color)         -> reverseInPlace (buildReverseCurve)
//   3. StrobeRate: rand() % 5 != 0 -> xlBLACK    -> strobe stand-in (see makeNodeColourPipeline)
//   4. ApplyTransparency(color, transparency, blackTransparency) -> applyTransparency
//
// Float arithmetic follows the shipped macOS arm64 build of xLights 2026.21, not
// the literal source expressions. That build uses -O3 -ffast-math: it multiplies
// by reciprocals, fuses multiply-adds and distributes some products. Each
// function below that differs gives the source expression and the instruction
// sequence it compiles to (read with otool from
// /Applications/xLights.app/Contents/MacOS/xLights, arm64 slice). Every float step
// is rounded with Math.fround, and fused steps go through fmaf (one rounding).
// Builds without -ffast-math (Windows MSVC) can differ by one level in rare cases.

import type { XmlElement } from './xml.ts';
import { nodeChannelCount } from './strings.ts';
import { NAMED_COLOURS, NAME_MAP } from './color-names.ts';

const f32 = Math.fround;

// ---------------------------------------------------------------------------
// float32 fused multiply-add: round_f32(a*b + c) with a single rounding, as the
// arm64 fmadd/fmsub/fnmsub instructions compute it. a, b, c must be float32
// values. a*b is exact in double (24 + 24 bits). p + c is rounded to double
// once; TwoSum recovers the error e, which only matters when the double sum sits
// exactly on a float32 midpoint.
const fBuf = new Float32Array(1);
const uBuf = new Uint32Array(fBuf.buffer);

function f32Step(x: number, up: boolean): number {
  if (x === 0) return up ? 1.401298464324817e-45 : -1.401298464324817e-45;
  fBuf[0] = x;
  // away from zero = +1 on the bit pattern, toward zero = -1
  uBuf[0] += up === x > 0 ? 1 : -1;
  return fBuf[0];
}

export function fmaf(a: number, b: number, c: number): number {
  const p = a * b;
  const s = p + c;
  if (!Number.isFinite(s)) return f32(s);
  const bb = s - p;
  const e = p - (s - bb) + (c - bb);
  const r = f32(s);
  if (e === 0 || r === s) return r;
  const other = f32Step(r, r < s);
  if (s !== (r + other) / 2) return r;
  return e > 0 ? Math.max(r, other) : Math.min(r, other);
}

const F_INV_255 = f32(1 / 255); // 0x3b808081, the reciprocal the build multiplies by

export interface NodeColourSpec {
  stringType: string;
  rgbwHandling: string;
  customColor: string; // '#rrggbb' (any form xlColor::SetFromString reads, except colour names)
  superStringColours: string[];
}

export interface NodeDecoder {
  // Channels one node occupies in the model's channel layout (Model::GetNodeChannelCount).
  channelsPerNode: number;
  // Writes r,g,b at out[0..2].
  decode(bytes: Uint8Array, offset: number, out: Uint8Array): void;
  // Beyond the contract: true for the 'Strobes' string types (Model::StrobeRate != 0).
  strobe: boolean;
  // Beyond the contract: how many bytes from offset decode reads. Equals
  // channelsPerNode except for the quirks noted in makeNodeDecoder.
  readSpan: number;
  // Beyond the contract, for the cinematic look only: for a node whose
  // displayed colour is a fixed bulb colour scaled by its channel values
  // (custom colour and superstring nodes), that colour at full scale, r,g,b;
  // null for every other node. decode never reads it.
  bulbColour: Uint8Array | null;
  // Beyond the contract: for a node whose r, g and b each follow one byte
  // alone, the byte (from offset) each is read from; null for the others
  // (RGBW and superstring nodes, and a node that reads nothing).
  byteOf: [number, number, number] | null;
}

// ---------------------------------------------------------------------------
// C library number parsing, as the C++ uses it on XML attribute strings.

const LONG_MAX = (1n << 63n) - 1n;
const LONG_MIN = -(1n << 63n);

// strtol(s, nullptr, base): leading isspace, optional sign, digits. No digits -> 0.
// Out of range saturates to LONG_MIN/LONG_MAX (64-bit long on macOS/Linux).
function strtolBig(s: string, base: 10 | 16): bigint {
  const re = base === 10 ? /^[ \t\n\v\f\r]*([+-]?)([0-9]+)/ : /^[ \t\n\v\f\r]*([+-]?)(?:0[xX](?=[0-9a-fA-F]))?([0-9a-fA-F]+)/;
  const m = re.exec(s);
  if (!m) return 0n;
  let v = BigInt((base === 16 ? '0x' : '') + m[2]);
  if (m[1] === '-') v = -v;
  if (v > LONG_MAX) return LONG_MAX;
  if (v < LONG_MIN) return LONG_MIN;
  return v;
}

// (int)strtol(s, nullptr, 10)
function strtolInt(s: string): number {
  return Number(BigInt.asIntN(32, strtolBig(s, 10)));
}

// (unsigned char)strtol(s, nullptr, 10)
function strtolUchar(s: string): number {
  return Number(BigInt.asUintN(8, strtolBig(s, 10)));
}

// strtoul(s, nullptr, 16), 64-bit unsigned long. Only the low 32 bits are ever used.
function strtoulHex(s: string): number {
  const m = /^[ \t\n\v\f\r]*([+-]?)(?:0[xX](?=[0-9a-fA-F]))?([0-9a-fA-F]+)/.exec(s);
  if (!m) return 0;
  let v = BigInt('0x' + m[2]);
  if (v > (1n << 64n) - 1n) v = (1n << 64n) - 1n;
  if (m[1] === '-') v = BigInt.asUintN(64, -v);
  return Number(BigInt.asUintN(32, v));
}

// strtod(s, nullptr): decimal, hex float, inf/infinity, nan. No number -> 0.
function strtod(s: string): number {
  const t = s.replace(/^[ \t\n\v\f\r]+/, '');
  let m = /^([+-]?)(inf(inity)?|nan(\([0-9A-Za-z_]*\))?)/i.exec(t);
  if (m) {
    const sign = m[1] === '-' ? -1 : 1;
    return m[2].toLowerCase().startsWith('inf') ? sign * Infinity : NaN;
  }
  m = /^([+-]?)0[xX](([0-9a-fA-F]+)(\.[0-9a-fA-F]*)?|\.[0-9a-fA-F]+)([pP][+-]?[0-9]+)?/.exec(t);
  if (m) {
    const body = m[2];
    const dot = body.indexOf('.');
    const intPart = dot < 0 ? body : body.slice(0, dot);
    const fracPart = dot < 0 ? '' : body.slice(dot + 1);
    let v = 0;
    for (const ch of intPart) v = v * 16 + parseInt(ch, 16);
    let scale = 1 / 16;
    for (const ch of fracPart) {
      v += parseInt(ch, 16) * scale;
      scale /= 16;
    }
    if (m[5]) v *= Math.pow(2, parseInt(m[5].slice(1), 10));
    return m[1] === '-' ? -v : v;
  }
  m = /^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?/.exec(t);
  if (m) return parseFloat(m[0]);
  return 0;
}

// ---------------------------------------------------------------------------
// xlColor helpers

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function rgbOf(v: number): Rgb {
  return { r: (v >>> 16) & 0xff, g: (v >>> 8) & 0xff, b: v & 0xff };
}

// port of src-core/utils/Color.cpp:481 CaseInsensitiveEqual (std::tolower in
// the C locale lowers ASCII letters only)
function asciiCaseEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    let x = a.charCodeAt(i);
    let y = b.charCodeAt(i);
    if (x >= 65 && x <= 90) x += 32;
    if (y >= 65 && y <= 90) y += 32;
    if (x !== y) return false;
  }
  return true;
}

// port of src-core/utils/Color.cpp:115 xlColor::SetFromString
// xLights writes colours as "#rrggbb" (xlColor::operator std::string); a name
// is looked up exactly in NAME_MAP, then ignoring case in namedColours
// (FindColourByName, Color.cpp:490), and anything else is black.
export function parseXlColor(str: string): Rgb {
  const { r, g, b } = parseXlColorRgba(str);
  return { r, g, b };
}

// parseXlColor with the alpha SetFromString sets: the top byte of "#aarrggbb"
// and "0xaarrggbb", the fourth value of "rgba(...)" times 255, else 255 (every
// named colour is opaque).
export function parseXlColorRgba(str: string): Rgb & { a: number } {
  if (str.length === 0) return { r: 0, g: 0, b: 0, a: 255 };
  if (str[0] === '#' && (str.length === 7 || str.length === 9)) {
    const tmp = strtoulHex(str.slice(1));
    return { r: (tmp >>> 16) & 0xff, g: (tmp >>> 8) & 0xff, b: tmp & 0xff, a: str.length === 9 ? (tmp >>> 24) & 0xff : 255 };
  }
  if (str[0] === '0' && str[1] === 'x' && (str.length === 8 || str.length === 10)) {
    const tmp = strtoulHex(str.slice(2));
    return { r: (tmp >>> 16) & 0xff, g: (tmp >>> 8) & 0xff, b: tmp & 0xff, a: str.length === 10 ? (tmp >>> 24) & 0xff : 255 };
  }
  if (str.length > 5 && str[0] === 'r' && str[1] === 'g' && str[2] === 'b' && (str[3] === '(' || str[4] === '(')) {
    let val = str.slice(str[3] === 'a' ? 5 : 4);
    const next = (): number => {
      const m = /^[ \t\n\v\f\r]*[+-]?[0-9]*/.exec(val);
      const used = m ? m[0].length : 0;
      const n = Number(BigInt.asUintN(8, strtolBig(val, 10)));
      // val = val.substr(end - val.c_str() + 1): skip the number and one separator.
      // strtol's end pointer stays at the start when no digits were read.
      const hasDigits = m !== null && /[0-9]/.test(m[0]);
      val = val.slice((hasDigits ? used : 0) + 1);
      return n;
    };
    const r = next();
    const g = next();
    const b = next();
    // alpha = std::strtof(val) * 255.0, stored in a uint8_t
    let a = 255;
    if (str[3] === 'a') {
      const f = Math.fround(strtod(val)) * 255.0;
      a = Number.isFinite(f) ? Math.min(255, Math.max(0, Math.trunc(f))) : 0;
    }
    return { r, g, b, a };
  }
  const exact = NAME_MAP.get(str);
  if (exact !== undefined) return { ...rgbOf(exact), a: 255 };
  for (const [name, v] of NAMED_COLOURS) {
    if (asciiCaseEqual(str, name)) return { ...rgbOf(v), a: 255 };
  }
  return { r: 0, g: 0, b: 0, a: 255 };
}

interface Hsv {
  hue: number;
  saturation: number;
  value: number;
}

const F_1E_20 = f32(1e-20); // 0x1e3ce508
const F_NEG_THIRD = f32(-2 / 6); // -2.0f / 6.0f folded: 0xbeaaaaab

// port of src-core/utils/Color.cpp:252 toHSV
// Source: r = c.red / 255.0f; swaps; hue = |K + (g - b) / (6.0f * chroma + 1e-20f)|.
// Shipped build: r = red * (1/255.0f); the swaps become min/max selects;
// 6*chroma + 1e-20f is one fmadd.
function toHSV(c: Rgb): Hsv {
  const r = f32(c.r * F_INV_255);
  const g = f32(c.g * F_INV_255);
  const b = f32(c.b * F_INV_255);
  const mn = Math.min(g, b);
  const mx = Math.max(g, b);
  const K = g < b ? -1 : 0;
  let top: number;
  let low: number;
  let num: number; // (g - b) after the swaps
  let k: number;
  if (r >= mx) {
    // no r/g swap
    top = r;
    low = mn;
    num = f32(mx - mn);
    k = K;
  } else {
    top = mx;
    low = Math.min(mn, r);
    num = f32(r - mn);
    k = f32(F_NEG_THIRD - K);
  }
  const chroma = f32(top - low);
  const hue = Math.abs(f32(f32(num / fmaf(chroma, 6, F_1E_20)) + k));
  const saturation = f32(chroma / f32(top + F_1E_20));
  return { hue, saturation, value: top };
}

// std::clamp(x, 0.0f, 1.0f) as compiled: x < 0 ? 0 : fminnm(x, 1)
function clamp01(v: number): number {
  return v < 0 ? 0 : Number.isNaN(v) ? 1 : Math.min(v, 1);
}

// (uint8_t)std::lround(x): fcvtas rounds half away from zero; strb keeps the low byte.
function lroundU8(v: number): number {
  return (v < 0 ? -Math.round(-v) : Math.round(v)) & 0xff;
}

// port of src-core/utils/Color.cpp:189 fromHSV
// Source: p = value * (1 - s); case k: value * (1 - s * (1 - f)) or value * (1 - s * f).
// Shipped build: p = fmsub(s, value, value) = value - s*value;
//   "up"   = fmadd(fnmsub(f, s, s), value, value) = value + value*(f*s - s)
//   "down" = fmsub(f*s, value, value)           = value - (f*s)*value
function fromHSV(hsv: Hsv): Rgb {
  let red: number;
  let green: number;
  let blue: number;
  const value = clamp01(hsv.value);
  const saturation = clamp01(hsv.saturation);
  if (0 === saturation) {
    red = value;
    green = value;
    blue = value;
  } else {
    const hue = f32(clamp01(hsv.hue) * 6);
    const i = Math.floor(hue);
    const fr = f32(hue - i);
    const p = fmaf(-saturation, value, value);
    const up = (): number => fmaf(fmaf(fr, saturation, -saturation), value, value);
    const down = (): number => fmaf(-f32(fr * saturation), value, value);
    switch (i) {
      case 6:
      case 0:
        red = value;
        green = up();
        blue = p;
        break;
      case 1:
        red = down();
        green = value;
        blue = p;
        break;
      case 2:
        red = p;
        green = value;
        blue = up();
        break;
      case 3:
        red = p;
        green = down();
        blue = value;
        break;
      case 4:
        red = up();
        green = p;
        blue = value;
        break;
      default:
        red = value;
        green = p;
        blue = down();
        break;
    }
  }
  return { r: lroundU8(f32(red * 255)), g: lroundU8(f32(green * 255)), b: lroundU8(f32(blue * 255)) };
}

// ---------------------------------------------------------------------------
// Node decoding

// src-core/models/Model.cpp:69 RGBW_HANDLING; index = rgbwHandlingType.
const RGBW_HANDLING = ['R=G=B -> W', 'RGB Only', 'White Only', 'Advanced', 'White On All'];
// src-core/models/Node.cpp:13
const RGB_HANDLING_NORMAL = 0;
const RGB_HANDLING_RGB = 1;
const RGB_HANDLING_WHITE = 2;
const RGB_HANDLING_ADVANCED = 3;
const RGB_HANDLING_ALL = 4;

// std::string operator[] past the end reads '\0' (at size()); charAt gives ''.
function chr(s: string, i: number): string {
  return s.charAt(i);
}

// port of src-core/models/Model.h:663 Model::HasSingleNode
function hasSingleNode(strType: string): boolean {
  if (strType === 'Node Single Color') return false;
  if (strType === 'Superstring') return true;
  const nodes = ' Nodes';
  if (nodes.length > strType.length) return false;
  return strType.indexOf(nodes) < 0;
}

// rgbOrder.find('R') etc., npos truncated to uint8_t = 255 (the "no channel" sentinel).
function findOffset(rgbOrder: string, ch: string): number {
  const i = rgbOrder.indexOf(ch);
  return i < 0 ? 255 : i & 0xff;
}

type NodeClass =
  | { kind: 'base'; offsets: number[]; chanCnt: number } // NodeBaseClass, NodeClassRed/Green/Blue
  | { kind: 'white' } // NodeClassWhite
  | { kind: 'custom'; lut: Uint8Array } // NodeClassCustom / NodeClassIntensity, 256 * rgb
  | { kind: 'rgbw'; offsets: number[]; wOffset: number; wIndex: number; handling: number } // NodeClassRGBW / NodeClassRGBWW
  | { kind: 'superstring'; colours: Rgb[] }; // NodeClassSuperString

function customLut(customColor: string): Uint8Array {
  // NodeClassCustom(..., const xlColor& c): hsv = c.asHSV()
  const hsv = toHSV(parseXlColor(customColor));
  const lut = new Uint8Array(256 * 3);
  for (let v = 0; v < 256; v++) {
    // port of src-core/models/Node.h:459 NodeClassCustom::GetColor
    // Source: hsv2.value = c[0]; hsv2.value /= 255.0;
    // Shipped build: double multiply by 1/255.0 (0x3f70101010101010), then fcvt to float.
    const rgb = fromHSV({ hue: hsv.hue, saturation: hsv.saturation, value: f32(v * (1 / 255)) });
    lut[v * 3] = rgb.r;
    lut[v * 3 + 1] = rgb.g;
    lut[v * 3 + 2] = rgb.b;
  }
  return lut;
}

function rgbwClass(rgbOrder: string, wLast: boolean, handling: number): NodeClass {
  // port of src-core/models/Node.h:592 NodeClassRGBW::NodeClassRGBW
  return {
    kind: 'rgbw',
    offsets: [findOffset(rgbOrder, 'R'), findOffset(rgbOrder, 'G'), findOffset(rgbOrder, 'B')],
    wOffset: wLast ? 0 : 1,
    wIndex: wLast ? 3 : 0,
    handling,
  };
}

function rgbwwClass(rgbOrder: string, handling: number): NodeClass {
  // port of src-core/models/Node.h:564 NodeClassRGBWW::NodeClassRGBWW
  return {
    kind: 'rgbw',
    offsets: [findOffset(rgbOrder, 'R'), findOffset(rgbOrder, 'G'), findOffset(rgbOrder, 'B')],
    wOffset: 0,
    wIndex: 3,
    handling,
  };
}

function baseClass(rgbOrder: string): NodeClass {
  // port of src-core/models/Node.h:208 NodeBaseClass::NodeBaseClass(int, size_t, const std::string& rgbOrder, ...)
  return { kind: 'base', offsets: [findOffset(rgbOrder, 'R'), findOffset(rgbOrder, 'G'), findOffset(rgbOrder, 'B')], chanCnt: 3 };
}

// port of src-core/models/Model.cpp:2355 Model::SetNodeCount (node class choice)
// together with src-core/models/Model.cpp:1148 Model::Setup (SingleNode, rgbOrder,
// rgbwHandlingType). The NodesPerString == 0 branch is not taken separately: for
// every string type xLights offers it picks the same class as the branches below.
function chooseNodeClass(spec: NodeColourSpec, ncc: number, colours: Rgb[]): NodeClass {
  const st = spec.stringType;
  const singleNode = hasSingleNode(st);
  let rgbOrder: string;
  if (singleNode) {
    rgbOrder = 'RGB';
  } else if (ncc === 4 && chr(st, 0) === 'W') {
    rgbOrder = st.substr(1, 4);
  } else {
    rgbOrder = st.substr(0, 3);
  }
  // Model::SetRGBWHandling keeps the previous value (0) for an unknown string;
  // Setup forces RGB Only when the node has 3 or fewer channels.
  let handling = RGBW_HANDLING.indexOf(spec.rgbwHandling);
  if (handling < 0) handling = RGB_HANDLING_NORMAL;
  if (ncc <= 3) handling = RGB_HANDLING_RGB;

  if (singleNode) {
    if (st === 'Single Color Red') {
      // port of src-core/models/Node.h:352 NodeClassRed
      return { kind: 'base', offsets: [0, 255, 255], chanCnt: 1 };
    } else if (st === 'Single Color Green') {
      // port of src-core/models/Node.h:375 NodeClassGreen
      return { kind: 'base', offsets: [255, 0, 255], chanCnt: 1 };
    } else if (st === 'Superstring') {
      return { kind: 'superstring', colours };
    } else if (st === 'Single Color Blue') {
      // port of src-core/models/Node.h:398 NodeClassBlue
      return { kind: 'base', offsets: [255, 255, 0], chanCnt: 1 };
    } else if (st === 'Single Color White') {
      return { kind: 'white' };
    } else if (st === 'Strobes White 3fps' || st === 'Strobes') {
      return { kind: 'white' };
    } else if (st === 'Single Color Custom') {
      return { kind: 'custom', lut: customLut(spec.customColor) };
    } else if (st === 'Single Color Intensity') {
      // NodeClassIntensity::GetColor is identical to NodeClassCustom::GetColor.
      return { kind: 'custom', lut: customLut(spec.customColor) };
    } else if (st === '4 Channel RGBW') {
      return rgbwClass('RGB', true, handling);
    } else if (st === '4 Channel WRGB') {
      return rgbwClass('RGB', false, handling);
    }
    // 3 Channel RGB, and any other single-node type such as a plain "Single Color".
    return baseClass('RGB');
  } else if (chr(st, 3) === ' ') {
    return baseClass(rgbOrder);
  } else if (st === 'Node Single Color') {
    return { kind: 'custom', lut: customLut(spec.customColor) };
  } else if (st === 'RGBWW Nodes') {
    return rgbwwClass(rgbOrder, handling);
  }
  const wLast = chr(st, 3) === 'W';
  return rgbwClass(rgbOrder, wLast, handling);
}

// A DMX model's nodes. DmxModel::InitModel sets the string type to Single
// Color White and then calls SetNodeCount, but Model::Setup has already taken
// SingleNode, the colour order and the RGBW handling from the file's string
// type. So a file with a single-node type (or none: DeserializeDmxModel then
// sets Single Color White) gets white nodes, and any other type gets RGBW
// nodes in the file type's colour order with the white byte first, each node
// reading the 4 bytes from its own channel (dmxNodeChannelCount).
// port of src-core/models/DMX/DmxModel.cpp:80 InitModel (SetNodeCount at :85)
// and src-core/models/Model.cpp:1148 Setup, src-core/models/Model.cpp:2355 SetNodeCount
function chooseDmxNodeClass(spec: NodeColourSpec, ncc: number): NodeClass {
  const st = spec.stringType;
  if (dmxNodeChannelCount(st) === 1) return { kind: 'white' };
  const rgbOrder = ncc === 4 && chr(st, 0) === 'W' ? st.substr(1, 4) : st.substr(0, 3);
  let handling = RGBW_HANDLING.indexOf(spec.rgbwHandling);
  if (handling < 0) handling = RGB_HANDLING_NORMAL;
  if (ncc <= 3) handling = RGB_HANDLING_RGB;
  return rgbwClass(rgbOrder, false, handling);
}

// The channel count (GetChanCount) of each node of a DMX model whose file says
// fileStringType: 1 for the white nodes of a single-node type (or none), 4 for
// the RGBW nodes of any other (NodeClassRGBW sets chanCnt NODE_RGBW_CHAN_CNT).
// The nodes still step one channel apart, as InitModel places them by Single
// Color White, so an RGBW model's last channel is 3 past its last node's and
// a model chained after it with '>Model:1' starts there.
// port of src-core/models/Node.h:592 NodeClassRGBW, src-core/models/Model.cpp:1633 GetLastChannel
export function dmxNodeChannelCount(fileStringType: string): number {
  return hasSingleNode(fileStringType) ? 1 : 4;
}

function readSpanOf(nc: NodeClass): number {
  switch (nc.kind) {
    case 'base': {
      let span = 0;
      for (const o of nc.offsets) if (o !== 255 && o < nc.chanCnt) span = Math.max(span, o + 1);
      return span;
    }
    case 'white':
    case 'custom':
      return 1;
    case 'rgbw': {
      let span = nc.wIndex + 1;
      for (const o of nc.offsets) if (o !== 255) span = Math.max(span, o + nc.wOffset + 1);
      return span;
    }
    case 'superstring':
      return nc.colours.length;
  }
}

// Builds the decoder for one model's nodes. Each decode is the C++
// SetFromChannels followed by GetColor on a freshly decoded node.
//
// Differences from a plain "channelsPerNode bytes" reading, all from the C++:
// - A single-node type xLights does not name in SetNodeCount (for example a
//   bare "Single Color") becomes a 3-channel NodeBaseClass, so decode reads 3
//   bytes while the layout gives the node 1 channel.
// - Bytes past the end of `bytes` read as 0.
// xLights nodes keep their colour between frames; a component that
// SetFromChannels never writes keeps its old value. For every string type in
// xLights' list each component is rewritten on every decode, so this decoder is
// stateless. The exception is a malformed string type whose order lacks a
// letter (offset 255) on an RGBW node in "R=G=B -> W" mode.
//
// dmx: the nodes of a DMX model whose file says spec.stringType
// (chooseDmxNodeClass). They step one channel apart in the model's layout
// (channelsPerNode 1), each reading readSpan bytes from its own channel.
export function makeNodeDecoder(spec: NodeColourSpec, dmx = false): NodeDecoder {
  const colours = spec.superStringColours.map(parseXlColor);
  const fileNcc = nodeChannelCount(spec.stringType, colours.length);
  const ncc = dmx ? 1 : fileNcc;
  const nc = dmx ? chooseDmxNodeClass(spec, fileNcc) : chooseNodeClass(spec, ncc, colours);
  const readSpan = readSpanOf(nc);
  const strobe = !dmx && (spec.stringType === 'Strobes White 3fps' || spec.stringType === 'Strobes');
  const pad = new Uint8Array(Math.max(readSpan, 1));

  let decodeAt: (b: Uint8Array, o: number, out: Uint8Array) => void;
  switch (nc.kind) {
    case 'base': {
      const [o0, o1, o2] = nc.offsets;
      const cnt = nc.chanCnt;
      const r0 = o0 !== 255 && o0 < cnt;
      const r1 = o1 !== 255 && o1 < cnt;
      const r2 = o2 !== 255 && o2 < cnt;
      // port of src-core/models/Node.h:253 NodeBaseClass::SetFromChannelsBase
      // then src-core/models/Node.h:274 GetColorBase (NodeClassRed/Green/Blue::GetColor
      // give the same result because their unread components stay 0).
      decodeAt = (b, o, out) => {
        out[0] = r0 ? b[o + o0] : 0;
        out[1] = r1 ? b[o + o1] : 0;
        out[2] = r2 ? b[o + o2] : 0;
      };
      break;
    }
    case 'white':
      // port of src-core/models/Node.h:548 NodeClassWhite::SetFromChannels
      // and src-core/models/Node.h:544 NodeClassWhite::GetColor (min of three equal values)
      decodeAt = (b, o, out) => {
        const v = b[o];
        out[0] = v;
        out[1] = v;
        out[2] = v;
      };
      break;
    case 'custom': {
      const lut = nc.lut;
      // NodeBaseClass::SetFromChannelsBase with offsets {0,255,255}, chanCnt 1,
      // then src-core/models/Node.h:459 NodeClassCustom::GetColor (precomputed per value).
      decodeAt = (b, o, out) => {
        const i = b[o] * 3;
        out[0] = lut[i];
        out[1] = lut[i + 1];
        out[2] = lut[i + 2];
      };
      break;
    }
    case 'rgbw': {
      const offs = nc.offsets;
      const wOffset = nc.wOffset;
      const wIndex = nc.wIndex;
      const handling = nc.handling;
      // port of src-core/models/Node.cpp:221 NodeClassRGBW::SetFromChannels
      // (src-core/models/Node.cpp:74 NodeClassRGBWW::SetFromChannels is the same code)
      decodeAt = (b, o, out) => {
        out[0] = 0;
        out[1] = 0;
        out[2] = 0;
        const w = b[o + wIndex];
        switch (handling) {
          case RGB_HANDLING_RGB:
          case RGB_HANDLING_ALL:
            for (let x = 0; x < 3; x++) {
              if (offs[x] !== 255) out[x] = b[o + offs[x] + wOffset];
            }
            break;
          case RGB_HANDLING_WHITE:
            out[0] = out[1] = out[2] = w;
            break;
          case RGB_HANDLING_ADVANCED:
            for (let x = 0; x < 3; x++) {
              if (offs[x] !== 255) out[x] = Math.min(255, b[o + offs[x] + wOffset] + w);
            }
            break;
          default: // RGB_HANDLING_NORMAL
            if (w !== 0) {
              out[0] = out[1] = out[2] = w;
            } else {
              for (let x = 0; x < 3; x++) {
                if (offs[x] !== 255) out[x] = b[o + offs[x] + wOffset];
              }
            }
            break;
        }
      };
      break;
    }
    case 'superstring': {
      const cols = nc.colours;
      // port of src-core/models/Node.cpp:345 NodeClassSuperString::SetFromChannels
      decodeAt = (b, o, out) => {
        let r = 0;
        let g = 0;
        let bl = 0;
        for (let i = 0; i < cols.length; i++) {
          const v = b[o + i];
          // integer arithmetic: colour * buf / 255 truncates
          const cr = Math.trunc((cols[i].r * v) / 255);
          const cg = Math.trunc((cols[i].g * v) / 255);
          const cb = Math.trunc((cols[i].b * v) / 255);
          if (r < cr) r = cr;
          if (g < cg) g = cg;
          if (bl < cb) bl = cb;
        }
        out[0] = r;
        out[1] = g;
        out[2] = bl;
      };
      break;
    }
  }

  // A custom node's colour at value 255 (Node.h:459 NodeClassCustom::GetColor
  // scales every component with the value). A superstring node shows, per
  // component, the largest of its colours scaled by their bytes
  // (Node.cpp:345), so its full scale is that per-component maximum: exact for
  // one colour, and (255,255,255), the plain per-channel reading, for red,
  // green and blue strings.
  let bulbColour: Uint8Array | null = null;
  if (nc.kind === 'custom') bulbColour = nc.lut.slice(255 * 3, 256 * 3);
  else if (nc.kind === 'superstring') {
    bulbColour = new Uint8Array(3);
    for (const c of nc.colours) {
      bulbColour[0] = Math.max(bulbColour[0], c.r);
      bulbColour[1] = Math.max(bulbColour[1], c.g);
      bulbColour[2] = Math.max(bulbColour[2], c.b);
    }
  }

  // A component a base node has no byte for is 0 whatever byte 0 holds.
  const byteOf: NodeDecoder['byteOf'] =
    readSpan === 0 ? null : nc.kind === 'base' ? (nc.offsets.map((o) => (o < nc.chanCnt ? o : 0)) as [number, number, number]) : nc.kind === 'white' || nc.kind === 'custom' ? [0, 0, 0] : null;

  return {
    channelsPerNode: ncc,
    strobe,
    readSpan,
    bulbColour,
    byteOf,
    decode(bytes: Uint8Array, offset: number, out: Uint8Array): void {
      if (offset >= 0 && offset + readSpan <= bytes.length) {
        decodeAt(bytes, offset, out);
        return;
      }
      pad.fill(0);
      for (let i = 0; i < readSpan; i++) {
        const j = offset + i;
        if (j >= 0 && j < bytes.length) pad[i] = bytes[j];
      }
      decodeAt(pad, 0, out);
    },
  };
}

// ---------------------------------------------------------------------------
// Dimming curves

export interface ReverseCurve {
  r: Uint8Array;
  g: Uint8Array;
  b: Uint8Array;
  // The forward tables (BaseDimmingCurve::data, identity for a channel a
  // composite curve leaves alone): effect value -> the byte xLights writes to
  // the .fseq (PixelBuffer.cpp:2788 GetColors, curve->apply). The faithful look
  // never reads them; the cinematic look uses them to get back from the
  // reversed colour to the byte a controller receives. forward[r[v]] === v for
  // every byte v the curve can write, since r[v] is set from an x with data[x] === v.
  forward: { r: Uint8Array; g: Uint8Array; b: Uint8Array };
}

// One BaseDimmingCurve: the forward table (data) and its reverse.
interface BaseCurve {
  channel: number; // -1 all, 0 red, 1 green, 2 blue
  data: Uint8Array;
  reverseData: Uint8Array;
}

// port of src-core/render/DimmingCurve.cpp:22 BaseDimmingCurve::BaseDimmingCurve
function newBaseCurve(channel: number): BaseCurve {
  const data = new Uint8Array(256);
  for (let x = 0; x < 256; x++) data[x] = x;
  return { channel, data, reverseData: new Uint8Array(256) };
}

// port of src-core/render/DimmingCurve.cpp:30 BaseDimmingCurve::isIdentity
function isIdentity(c: BaseCurve): boolean {
  for (let x = 0; x < 256; x++) {
    if (c.data[x] !== x) return false;
  }
  return true;
}

// port of src-core/render/DimmingCurve.cpp:39 BaseDimmingCurve::fixupReverseData
// Source: reverseData[lastIdx] + float(newV - reverseData[lastIdx]) * float(x2-origX) / float(x-origX)
// Shipped build (inlined into BasicDimmingCurve::init and the FileDimmingCurve
// constructor): r = 1.0f / run; value = fmadd(float(diff) * float(k), r, float(rd[lastIdx])),
// then fcvtzs (truncate).
function fixupReverseData(c: BaseCurve, done: boolean[]): void {
  const rd = c.reverseData;
  let lastIdx = 0;
  for (let x = 1; x < 256; x++) {
    if (!done[x]) {
      // possibly not set, average between
      const origX = x;
      while (x < 256 && !done[x]) {
        x++;
      }
      if (x < 256) {
        const newV = rd[x];
        const recip = f32(1 / (x - origX));
        for (let x2 = origX; x2 < x; x2++) {
          const prod = f32((newV - rd[lastIdx]) * (x2 - origX));
          rd[x2] = Math.trunc(fmaf(prod, recip, rd[lastIdx])) & 0xff;
        }
        lastIdx = x;
      } else {
        for (let x2 = origX; x2 < x; x2++) {
          rd[x2] = rd[lastIdx];
        }
      }
    } else {
      lastIdx = x;
    }
  }
}

// port of src-core/render/DimmingCurve.cpp:122 BasicDimmingCurve::BasicDimmingCurve(int brightness, float gamma, int ch)
// and src-core/render/DimmingCurve.cpp:128 BasicDimmingCurve::init
// Source: maxB = (brightness + 100) / 100.0 * 255.0; i = maxB * pow(x / 255.0f, gamma);
//   clamp to [0, 255]; if (gamma > 50) gamma = 50.
// Shipped build: maxB = float(float(b + 100) * 0.01 (double)) * 255.0f;
//   i = powf(x * (1/255.0f), gamma) * maxB; fminnm(i, 255); fmaxnm(i, 0); fcvtzs.
//   The gamma clamp in createCurve is fminnm(gamma, 50).
// fminnm/fmaxnm return the number when the other operand is NaN, so a NaN gamma
// becomes 50 and a NaN i becomes 255 there. powf is emulated as the double pow
// rounded to float.
function basicCurve(brightness: number, gammaIn: number, channel: number): BaseCurve {
  const c = newBaseCurve(channel);
  let gamma = f32(gammaIn);
  gamma = Number.isNaN(gamma) ? 50 : Math.min(gamma, 50);

  let maxB = f32(f32(brightness + 100) * 0.01);
  maxB = f32(maxB * 255);

  const done: boolean[] = new Array<boolean>(256).fill(false);
  const step = (x: number): void => {
    let i: number;
    if (maxB === 0) {
      i = 0;
    } else {
      i = f32(f32(Math.pow(f32(x * F_INV_255), gamma)) * maxB);
    }
    i = Number.isNaN(i) ? 255 : Math.min(i, 255);
    i = Math.max(i, 0);
    // The source's `if (i == fnan) i = 0;` never matches (NaN != NaN).
    const idx = Math.trunc(i);
    c.data[x] = idx;
    c.reverseData[idx] = x;
    done[idx] = true;
  };
  for (let x = 128; x < 256; x++) step(x);
  for (let x = 127; x >= 0; x--) step(x);
  fixupReverseData(c, done);
  return c;
}

// port of src-core/render/DimmingCurve.cpp:178 FileDimmingCurve::FileDimmingCurve
// std::getline splits on '\n' only, so a line can end in '\r'; strtol stops there.
function fileCurve(text: string, channel: number): BaseCurve {
  const c = newBaseCurve(channel);
  const done: boolean[] = new Array<boolean>(256).fill(false);
  const lines = text.split('\n');
  // getline does not return a final empty piece after a trailing newline.
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  let count = 0;
  for (const line of lines) {
    if (line.length > 0) {
      c.data[count] = strtolUchar(line);
      const d = c.data[count];
      if (!done[d] || count > 127) {
        c.reverseData[d] = count;
        done[d] = true;
      }
      count++;
      if (count === 256) break;
    }
  }
  fixupReverseData(c, done);
  return c;
}

type DimmingInfo = Map<string, Map<string, string>>;

function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1];
}

// port of src-core/render/DimmingCurve.cpp:251 validate
function validate(s: string, def: string): string {
  return s === '' ? def : s;
}

// port of src-core/render/DimmingCurve.cpp:258 createCurve
// The C++ resolves the file with FileUtils::FixFile and FileExists; here the
// caller's readCurveFile gets the basename.
function createCurve(
  dcn: Map<string, string>,
  channel: number,
  readCurveFile: ((name: string) => string | undefined) | undefined,
  warnings: string[] | undefined,
): BaseCurve | null {
  if (dcn.has('filename')) {
    const fn = dcn.get('filename') as string;
    const name = basename(fn);
    const text = name !== '' && readCurveFile ? readCurveFile(name) : undefined;
    if (text === undefined) {
      warnings?.push(`dimming curve file "${fn}" not found; xLights skips a missing curve file`);
      return null;
    }
    const fdc = fileCurve(text, channel);
    return isIdentity(fdc) ? null : fdc;
  }
  const gamma = dcn.has('gamma') ? (dcn.get('gamma') as string) : '1.0';
  const brightness = dcn.has('brightness') ? (dcn.get('brightness') as string) : '0';
  const bdc = basicCurve(strtolInt(validate(brightness, '0')), f32(strtod(validate(gamma, '1.0'))), channel);
  return isIdentity(bdc) ? null : bdc;
}

function identityTable(): Uint8Array {
  const t = new Uint8Array(256);
  for (let x = 0; x < 256; x++) t[x] = x;
  return t;
}

// port of src-core/render/DimmingCurve.cpp:285 DimmingCurve::createFromInfo
// std::map iterates keys in byte order (all < blue < green < red), and "all"
// returns at once, so an "all" child always wins over red/green/blue.
function createFromInfo(
  info: DimmingInfo,
  readCurveFile: ((name: string) => string | undefined) | undefined,
  warnings: string[] | undefined,
): ReverseCurve | null {
  let red: BaseCurve | null = null;
  let green: BaseCurve | null = null;
  let blue: BaseCurve | null = null;
  const keys = [...info.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const name of keys) {
    const v = info.get(name) as Map<string, string>;
    if (name === 'all') {
      const all = createCurve(v, -1, readCurveFile, warnings);
      if (all === null) return null;
      return { r: all.reverseData, g: all.reverseData, b: all.reverseData, forward: { r: all.data, g: all.data, b: all.data } };
    } else if (name === 'red') {
      red = createCurve(v, 0, readCurveFile, warnings);
    } else if (name === 'green') {
      green = createCurve(v, 1, readCurveFile, warnings);
    } else if (name === 'blue') {
      blue = createCurve(v, 2, readCurveFile, warnings);
    }
  }
  if (red !== null || blue !== null || green !== null) {
    // port of src-core/render/DimmingCurve.cpp:227 CompositeDimmingCurve::reverse
    // each sub-curve reverses only its own channel.
    return {
      r: red ? red.reverseData : identityTable(),
      g: green ? green.reverseData : identityTable(),
      b: blue ? blue.reverseData : identityTable(),
      forward: {
        r: red ? red.data : identityTable(),
        g: green ? green.data : identityTable(),
        b: blue ? blue.data : identityTable(),
      },
    };
  }
  return null;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:514 XmlDeserializingModelFactory::DeserializeDimmingCurve
// A missing brightness attribute becomes "100" here (not the "0" createCurve
// would use); a missing gamma becomes "1.0". A present but empty value becomes
// "" and createCurve's validate turns it into "0" / "1.0". Repeated children of
// the same name merge into one entry, as std::map operator[] does.
function readDimmingInfo(el: XmlElement): DimmingInfo {
  const info: DimmingInfo = new Map();
  for (const ch of el.children) {
    const key = ch.name;
    let entry = info.get(key);
    if (entry === undefined) {
      entry = new Map();
      info.set(key, entry);
    }
    if (Object.hasOwn(ch.attrs, 'filename')) {
      entry.set('filename', ch.attrs.filename);
    } else {
      entry.set('brightness', Object.hasOwn(ch.attrs, 'brightness') ? ch.attrs.brightness : '100');
      entry.set('gamma', Object.hasOwn(ch.attrs, 'gamma') ? ch.attrs.gamma : '1.0');
    }
  }
  return info;
}

// Builds the reverse (display) table for one model. Returns null for no curve,
// which displays like identity.
//
// dimmingCurve: the model's <dimmingCurve> child element, if any.
// modelBrightness: the legacy ModelBrightness attribute. Pass the raw attribute
//   string (attrStr) so it is parsed with strtol as xLights does; a number is
//   truncated toward zero.
// readCurveFile: returns the text of a curve file by basename, or undefined.
// warnings: beyond the contract; receives a message for each missing curve file.
//
// xLights order (src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:295 then :298):
// a non-zero ModelBrightness first makes an "all" curve with gamma 1.0, then a
// <dimmingCurve> element, when present, replaces it, even when it yields no curve
// (Model::SetDimmingInfo, src-core/models/Model.cpp:120).
export function buildReverseCurve(
  dimmingCurve: XmlElement | undefined,
  modelBrightness: number | string | undefined,
  readCurveFile?: (name: string) => string | undefined,
  warnings?: string[],
): ReverseCurve | null {
  if (dimmingCurve !== undefined) {
    const info = readDimmingInfo(dimmingCurve);
    // port of src-core/models/Model.cpp:120 Model::SetDimmingInfo
    if (info.size === 0) return null;
    return createFromInfo(info, readCurveFile, warnings);
  }
  if (modelBrightness !== undefined) {
    // port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:415 (ModelBrightness block)
    let mb = typeof modelBrightness === 'number' ? String(Math.trunc(modelBrightness)) : modelBrightness;
    if (mb === '') mb = '0';
    const b = strtolInt(mb);
    if (b !== 0) {
      const info: DimmingInfo = new Map([['all', new Map([['gamma', '1.0'], ['brightness', mb]])]]);
      return createFromInfo(info, readCurveFile, warnings);
    }
  }
  return null;
}

// port of src-core/render/DimmingCurve.cpp:89 BaseDimmingCurve::reverse
// (channel -1 for "all"; CompositeDimmingCurve gives identity tables for the
// channels it has no curve for). Channel 4 is never constructed and is not ported.
export function reverseInPlace(curve: ReverseCurve | null, rgb: Uint8Array): void {
  if (curve === null) return;
  rgb[0] = curve.r[rgb[0]];
  rgb[1] = curve.g[rgb[1]];
  rgb[2] = curve.b[rgb[2]];
}

// ---------------------------------------------------------------------------
// Transparency

const F_NEG_2_55 = f32(-2.55); // 0xc0233333

// Source: float t = 100.0f - transparency; t *= 2.55f;
// Shipped build: fmadd(float(transparency), -2.55f, 255.0f), the product
// distributed with 100 * 2.55f folded to 255.0f.
function pctToAlpha(t: number): number {
  return fmaf(t, F_NEG_2_55, 255);
}

// port of src-core/models/Model.cpp:3107 Model::ApplyTransparency
// transparency / blackTransparency are the model's integer attributes
// (pugixml as_int); non-integers are truncated.
// Writes r, g, b, alpha to outRgba[outOffset..outOffset+3]. The non-black alpha
// is not clamped in xLights; int -> uint8_t keeps the low 8 bits.
export function applyTransparency(rgb: Uint8Array, transparency: number, blackTransparency: number, outRgba: Uint8Array, outOffset: number): void {
  const trans = Math.trunc(transparency) | 0;
  const blackTrans = Math.trunc(blackTransparency) | 0;
  const r = rgb[0];
  const g = rgb[1];
  const b = rgb[2];
  let colorAlpha = 255;
  if (r === 0 && g === 0 && b === 0) {
    if (blackTrans) {
      const i = Math.floor(pctToAlpha(blackTrans));
      colorAlpha = i > 255 ? 255 : i < 0 ? 0 : i;
    }
  } else if (trans || blackTrans) {
    const maxCol = Math.max(r, Math.max(g, b));
    if (trans) {
      colorAlpha = Math.floor(pctToAlpha(trans));
    }
    if (maxCol < 64 && blackTrans) {
      // close to black: move toward the black transparency setting
      const blackAlpha = Math.floor(pctToAlpha(blackTrans));
      let t = f32(maxCol * colorAlpha + (64 - maxCol) * blackAlpha);
      t = f32(t / 64);
      colorAlpha = Math.floor(t);
    }
  }
  outRgba[outOffset] = r;
  outRgba[outOffset + 1] = g;
  outRgba[outOffset + 2] = b;
  outRgba[outOffset + 3] = colorAlpha & 0xff;
}

// ---------------------------------------------------------------------------
// Whole pipeline

// Deterministic stand-in for the strobe flicker. xLights
// (src-core/models/Model.cpp:3402, in DisplayModelOnWindow) draws a strobe node
// black unless rand() % 5 == 0, independently for every node on every redraw,
// so a strobe shows about one redraw in five at random. This returns true for
// one (frame, node) pair in five, spread by an integer hash so neighbouring
// nodes do not flash together.
export function strobeLitStandIn(frame: number, nodeIndex: number): boolean {
  let h = Math.imul(frame | 0, 0x9e3779b1) ^ Math.imul(nodeIndex | 0, 0x85ebca77);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) % 5 === 0;
}

export interface NodeColourPipeline {
  channelsPerNode: number;
  strobe: boolean;
  // Decodes the node at bytes[offset], reverses the dimming curve, blacks out
  // an unlit strobe, applies transparency, and writes r,g,b,a at outRgba[outOffset..].
  // strobeLit only matters for strobe types; pass strobeLitStandIn(frame, node).
  colour(bytes: Uint8Array, offset: number, outRgba: Uint8Array, outOffset: number, strobeLit?: boolean): void;
  // colour for each node n of from..to-1 on this frame, its bytes from
  // bytes[offsets[n]] on and its colour at outRgba[n * 4], the same to the
  // byte (test/colours.test.ts). end is where the last byte any of them reads
  // ends: a run that lies in bytes and decodes a byte a component goes through
  // tables, five times sooner, with no node checked on its own (which alone
  // would double its time).
  fill(bytes: Uint8Array, offsets: Int32Array, from: number, to: number, end: number, outRgba: Uint8Array, frame: number): void;
}

// decode -> reverse -> strobe -> transparency, in the order of
// src-core/models/Model.cpp:3137 Model::DisplayModelOnWindow (colour loop at :3389).
// port of src-core/models/Model.cpp:3389 (per-node colour loop of DisplayModelOnWindow)
export function makeNodeColourPipeline(
  spec: NodeColourSpec,
  curve: ReverseCurve | null,
  transparency: number,
  blackTransparency: number,
): NodeColourPipeline {
  const decoder = makeNodeDecoder(spec);
  const rgb = new Uint8Array(3);
  // For a node whose components each follow one byte: what each shows for
  // every value of its byte, the curve taken off. The alpha follows the
  // brightest of the three alone (applyTransparency), so it is a table too.
  const { byteOf, readSpan } = decoder;
  const [red, green, blue, alpha] = [0, 1, 2, 3].map(() => new Uint8Array(256));
  if (byteOf !== null) {
    const same = new Uint8Array(readSpan);
    const rgba = new Uint8Array(4);
    for (let v = 0; v < 256; v++) {
      decoder.decode(same.fill(v), 0, rgb);
      reverseInPlace(curve, rgb);
      red[v] = rgb[0];
      green[v] = rgb[1];
      blue[v] = rgb[2];
      applyTransparency(rgb.fill(v), transparency, blackTransparency, rgba, 0);
      alpha[v] = rgba[3];
    }
  }
  return {
    channelsPerNode: decoder.channelsPerNode,
    strobe: decoder.strobe,
    colour(bytes, offset, outRgba, outOffset, strobeLit = true) {
      decoder.decode(bytes, offset, rgb);
      reverseInPlace(curve, rgb);
      if (decoder.strobe && !strobeLit) {
        rgb[0] = 0;
        rgb[1] = 0;
        rgb[2] = 0;
      }
      applyTransparency(rgb, transparency, blackTransparency, outRgba, outOffset);
    },
    fill(bytes, offsets, from, to, end, outRgba, frame) {
      if (byteOf === null || this.strobe || end > bytes.length) {
        for (let n = from; n < to; n++) this.colour(bytes, offsets[n], outRgba, n * 4, !this.strobe || strobeLitStandIn(frame, n));
        return;
      }
      const [r, g, b] = byteOf;
      for (let n = from, at = from * 4; n < to; n++, at += 4) {
        const o = offsets[n];
        const x = red[bytes[o + r]];
        const y = green[bytes[o + g]];
        const z = blue[bytes[o + b]];
        outRgba[at] = x;
        outRgba[at + 1] = y;
        outRgba[at + 2] = z;
        outRgba[at + 3] = alpha[Math.max(x, y, z)];
      }
    },
  };
}
