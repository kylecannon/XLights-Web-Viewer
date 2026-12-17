// The DMX abilities the Floodlight, Flood Area, General and Moving Head models
// draw with: channel reading, the RGB(W), CMY and colour wheel abilities, the
// shutter, the beam length and the fixed-channel presets, read from the <model> element and evaluated
// against one frame's channel values.
//
// xLights keeps a DMX model's channel values in its nodes, one node per
// channel, and the abilities read Nodes[i]->GetColor: its red, except the
// colour ability's white channel, which gives the whole colour. A node is a
// Single Color White node, giving (v, v, v) for its channel's byte v, unless
// the file names a string type of several channels (src/core/color.ts
// makeNodeDecoder, dmx). Here a model's nodes are two arrays in node order:
// nodes, each node's red, and rgb, r, g, b per node, decoded straight from
// the frame: no dimming curve, no strobe and no transparency, as the
// abilities bypass them too.
//
// The moving heads choose their colour ability by DmxColorType (RGBW, colour
// wheel or CMYW, XmlDeserializingModelFactory.cpp:1205); the four types here
// always build the RGB one. DmxColorAbility is the interface the other two
// would implement.
//
// Browser-safe: no node: imports.

import type { XmlElement } from '../xml.ts';
import { pugiFloat, pugiInt, readAttrWithParmFallback } from '../geometry/boxed.ts';
import { applyTransparency, parseXlColorRgba } from '../color.ts';

// r, g, b, a bytes.
export type Rgba = [number, number, number, number];

// ---------------------------------------------------------------- channels

// port of src-core/models/DMX/DmxModel.cpp:131 DmxModel::GetChannelValue(int channel, bool bits16)
// channel is the 0-based node index.
export function getChannelValue(nodes: Uint8Array, channel: number, bits16: boolean): number {
  if (channel < 0) return 0;
  if (bits16) {
    if (nodes.length > channel + 1) return (nodes[channel] << 8) | nodes[channel + 1];
    return 0;
  }
  return nodes.length > channel ? nodes[channel] : 0;
}

// port of src-core/models/DMX/DmxModel.cpp:160 DmxModel::GetChannelValue(int channel_coarse, int channel_fine)
// For fixtures whose coarse and fine channels are not neighbours (the moving heads).
export function getChannelValueCoarseFine(nodes: Uint8Array, coarse: number, fine: number): number {
  const msb = coarse >= 0 && coarse < nodes.length ? nodes[coarse] : 0;
  const lsb = fine >= 0 && fine < nodes.length ? nodes[fine] : 0;
  return (msb << 8) | lsb;
}

// port of src-core/models/DMX/DmxColorAbility.h:67 DmxColorAbility::CheckChannel
// chan is 1-based; 0 means unused.
export function checkChannel(chan: number, size: number): boolean {
  return chan > 0 && size >= chan;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:99 ReadChannelAttr
// Colour channels are unsigned in the models, so a negative value reads as 0.
function readChannelAttr(el: XmlElement, attr: string, def: number): number {
  return Math.max(0, pugiInt(el, attr, def));
}

// ---------------------------------------------------------------- colour

export interface DmxColorAbility {
  readonly typeName: string;
  // IsValidModelSettings: every channel it names is on the model.
  isValid(nodeCount: number): boolean;
  // GetNumChannels: how many of its channels are set (not 0).
  numChannels(): number;
  // GetColor with no override colour and allowSelected false (the house
  // preview's call): the beam colour with the model's transparency applied.
  getColor(nodes: Uint8Array, rgb: Uint8Array, transparency: number, blackTransparency: number): Rgba;
  // GetBeamColor: the beam colour the moving heads draw, before transparency.
  getBeamColor(nodes: Uint8Array, rgb: Uint8Array): Rgba;
  // ApplyChannelTransparency: the colour a moving head's bar for channel
  // (1-based) takes when the channel is one of this ability's, with
  // transparency applied, or null when it is not.
  channelBarColor(channel: number, transparency: number): Rgba | null;
}

const C_WHITE: [number, number, number] = [255, 255, 255];

// A node's colour as Node::GetColor gives it: r, g, b from rgb, alpha 255.
function nodeColor(rgb: Uint8Array, node: number): Rgba {
  return [rgb[node * 3], rgb[node * 3 + 1], rgb[node * 3 + 2], 255];
}

// port of src-core/utils/Color.cpp:252 toHSV, the value only: max(r, g, b) / 255 in float.
function hsvValue(c: Rgba): number {
  return Math.fround(Math.max(c[0], c[1], c[2]) / 255);
}

// beam.red = (beam.red * hsv.value), for each of r, g, b: uint8 times float,
// truncated back into the uint8. Alpha is kept.
export function dimByNode(c: Rgba, dimmer: Rgba): Rgba {
  const v = hsvValue(dimmer);
  const f = (x: number): number => Math.trunc(Math.fround(x * v));
  return [f(c[0]), f(c[1]), f(c[2]), c[3]];
}

// port of src-core/models/DMX/DmxColorAbilityRGB.cpp:205 ApplyChannelTransparency and its
// CMY (DmxColorAbilityCMY.cpp:193) and wheel (DmxColorAbilityWheel.cpp:160) twins.
function barColor(rgb: [number, number, number], transparency: number): Rgba {
  return withTransparency(rgb, transparency, transparency);
}

// port of src-core/models/DMX/DmxColorAbilityRGB.cpp (read by
// src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1222 DeserializeColorAbilityRGBAttributes)
// The brightness and gamma it also reads only drive PWM output, not the preview.
export class DmxColorAbilityRGB implements DmxColorAbility {
  readonly typeName = 'RGBW';
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly white: number;

  constructor(red: number, green: number, blue: number, white: number) {
    this.red = red;
    this.green = green;
    this.blue = blue;
    this.white = white;
  }

  static read(el: XmlElement): DmxColorAbilityRGB {
    return new DmxColorAbilityRGB(
      readChannelAttr(el, 'DmxRedChannel', 1),
      readChannelAttr(el, 'DmxGreenChannel', 2),
      readChannelAttr(el, 'DmxBlueChannel', 3),
      readChannelAttr(el, 'DmxWhiteChannel', 0),
    );
  }

  // port of src-core/models/DMX/DmxColorAbilityRGB.cpp:95 DmxColorAbilityRGB::IsValidModelSettings
  isValid(nodeCount: number): boolean {
    return this.red < nodeCount + 1 && this.green < nodeCount + 1 && this.blue < nodeCount + 1 && this.white < nodeCount + 1;
  }

  // port of src-core/models/DMX/DmxColorAbilityRGB.cpp:34 GetNumChannels
  numChannels(): number {
    return [this.red, this.green, this.blue, this.white].filter((c) => c > 0).length;
  }

  // port of src-core/models/DMX/DmxColorAbilityRGB.cpp:162 DmxColorAbilityRGB::GetColor
  // (c == nullptr, allowSelected == false). A white channel that is not black
  // gives the colour on its own; otherwise red, green and blue do. With
  // neither set up the beam is white.
  getColor(nodes: Uint8Array, rgb: Uint8Array, transparency: number, blackTransparency: number): Rgba {
    const n = nodes.length;
    let r = 255;
    let g = 255;
    let b = 255;
    if (checkChannel(this.red, n) && checkChannel(this.blue, n) && checkChannel(this.green, n)) {
      let black = true; // proxy == xlBLACK
      if (checkChannel(this.white, n)) {
        const w = (this.white - 1) * 3;
        r = rgb[w];
        g = rgb[w + 1];
        b = rgb[w + 2];
        black = r === 0 && g === 0 && b === 0;
      }
      if (black) {
        r = nodes[this.red - 1];
        g = nodes[this.green - 1];
        b = nodes[this.blue - 1];
      }
    } else if (checkChannel(this.white, n)) {
      r = g = b = nodes[this.white - 1];
    }
    const black = r === 0 && g === 0 && b === 0;
    const trans = black ? blackTransparency : transparency;
    return withTransparency([r, g, b], trans, trans);
  }

  // port of src-core/models/DMX/DmxColorAbilityRGB.cpp:104 DmxColorAbilityRGB::GetBeamColor
  // Unlike GetColor it asks only that red, green and blue are set, and reads
  // each of them only when it is on the model.
  getBeamColor(nodes: Uint8Array, rgb: Uint8Array): Rgba {
    const n = nodes.length;
    let beam: Rgba = [255, 255, 255, 255];
    if (this.red > 0 && this.green > 0 && this.blue > 0) {
      let proxy: Rgba = [0, 0, 0, 255];
      if (checkChannel(this.white, n)) {
        proxy = nodeColor(rgb, this.white - 1);
        beam = proxy;
      }
      if (proxy[0] === 0 && proxy[1] === 0 && proxy[2] === 0 && proxy[3] === 255) {
        beam = [...beam];
        if (checkChannel(this.red, n)) beam[0] = nodes[this.red - 1];
        if (checkChannel(this.green, n)) beam[1] = nodes[this.green - 1];
        if (checkChannel(this.blue, n)) beam[2] = nodes[this.blue - 1];
      }
    } else if (checkChannel(this.white, n)) {
      const v = nodes[this.white - 1];
      beam = [v, v, v, 255];
    }
    return beam;
  }

  channelBarColor(channel: number, transparency: number): Rgba | null {
    if (channel === this.red) return barColor([255, 0, 0], transparency);
    if (channel === this.green) return barColor([0, 255, 0], transparency);
    if (channel === this.blue) return barColor([0, 0, 255], transparency);
    if (channel === this.white) return barColor(C_WHITE, transparency);
    return null;
  }
}

// port of src-core/models/DMX/DmxColorAbilityCMY.cpp (read by
// src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1256 DeserializeColorAbilityCMYAttributes)
export class DmxColorAbilityCMY implements DmxColorAbility {
  readonly typeName = 'CMYW';
  readonly cyan: number;
  readonly magenta: number;
  readonly yellow: number;
  readonly white: number;

  constructor(cyan: number, magenta: number, yellow: number, white: number) {
    this.cyan = cyan;
    this.magenta = magenta;
    this.yellow = yellow;
    this.white = white;
  }

  static read(el: XmlElement): DmxColorAbilityCMY {
    return new DmxColorAbilityCMY(
      readChannelAttr(el, 'DmxCyanChannel', 1),
      readChannelAttr(el, 'DmxMagentaChannel', 2),
      readChannelAttr(el, 'DmxYellowChannel', 3),
      readChannelAttr(el, 'DmxWhiteChannel', 0),
    );
  }

  // port of src-core/models/DMX/DmxColorAbilityCMY.cpp:131 IsValidModelSettings
  isValid(nodeCount: number): boolean {
    return this.cyan < nodeCount + 1 && this.magenta < nodeCount + 1 && this.yellow < nodeCount + 1 && this.white < nodeCount + 1;
  }

  // port of src-core/models/DMX/DmxColorAbilityCMY.cpp:35 GetNumChannels
  numChannels(): number {
    return [this.cyan, this.magenta, this.yellow, this.white].filter((c) => c > 0).length;
  }

  // port of src-core/models/DMX/DmxColorAbilityCMY.cpp:141 GetRGB
  // 255.0 * (1.0 - (float)c / 255.0) in double, stored in a uint8.
  static rgbOf(c: number, m: number, y: number): [number, number, number] {
    if (c === m && c === y) return [c, c, c];
    const one = (v: number): number => Math.trunc(255.0 * (1.0 - v / 255.0));
    return [one(c), one(m), one(y)];
  }

  // port of src-core/models/DMX/DmxColorAbilityCMY.cpp:157 GetBeamColor
  getBeamColor(nodes: Uint8Array, rgb: Uint8Array): Rgba {
    const n = nodes.length;
    let beam: Rgba = [255, 255, 255, 255];
    if (this.cyan > 0 && this.magenta > 0 && this.yellow > 0) {
      let proxy: Rgba = [0, 0, 0, 255];
      if (checkChannel(this.white, n)) {
        proxy = nodeColor(rgb, this.white - 1);
        beam = proxy;
      }
      if (proxy[0] === 0 && proxy[1] === 0 && proxy[2] === 0 && proxy[3] === 255) {
        const c = checkChannel(this.cyan, n) ? nodes[this.cyan - 1] : 0;
        const m = checkChannel(this.magenta, n) ? nodes[this.magenta - 1] : 0;
        const y = checkChannel(this.yellow, n) ? nodes[this.yellow - 1] : 0;
        // xlColor c = xlBLACK; GetRGB keeps its alpha, 255
        beam = [...DmxColorAbilityCMY.rgbOf(c, m, y), 255];
      }
    } else if (checkChannel(this.white, n)) {
      const v = nodes[this.white - 1];
      beam = [v, v, v, 255];
    }
    return beam;
  }

  // port of src-core/models/DMX/DmxColorAbilityCMY.cpp:213 GetColor
  getColor(nodes: Uint8Array, rgb: Uint8Array, transparency: number, blackTransparency: number): Rgba {
    const n = nodes.length;
    let beam: [number, number, number] = [255, 255, 255];
    if (checkChannel(this.cyan, n) && checkChannel(this.magenta, n) && checkChannel(this.yellow, n)) {
      let black = true;
      if (checkChannel(this.white, n)) {
        const w = nodeColor(rgb, this.white - 1);
        beam = [w[0], w[1], w[2]];
        black = w[0] === 0 && w[1] === 0 && w[2] === 0;
      }
      if (black) beam = DmxColorAbilityCMY.rgbOf(nodes[this.cyan - 1], nodes[this.magenta - 1], nodes[this.yellow - 1]);
    } else if (checkChannel(this.white, n)) {
      const v = nodes[this.white - 1];
      beam = [v, v, v];
    }
    const trans = beam[0] === 0 && beam[1] === 0 && beam[2] === 0 ? blackTransparency : transparency;
    return withTransparency(beam, trans, trans);
  }

  channelBarColor(channel: number, transparency: number): Rgba | null {
    if (channel === this.cyan) return barColor([0, 255, 255], transparency);
    if (channel === this.magenta) return barColor([255, 0, 255], transparency);
    if (channel === this.yellow) return barColor([255, 255, 0], transparency);
    if (channel === this.white) return barColor(C_WHITE, transparency);
    return null;
  }
}

// One colour on a colour wheel: its colour (alpha included, xlColor(string))
// and the channel value that selects it.
export interface WheelColor {
  color: Rgba;
  dmx: number;
}

// port of src-core/models/DMX/DmxColorAbilityWheel.cpp (read by
// src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1239 DeserializeColorWheelAttributes)
export class DmxColorAbilityWheel implements DmxColorAbility {
  readonly typeName = 'ColorWheel';
  readonly wheel: number;
  readonly dimmer: number;
  readonly colors: readonly WheelColor[];

  constructor(wheel: number, dimmer: number, colors: WheelColor[]) {
    this.wheel = wheel;
    this.dimmer = dimmer;
    this.colors = colors;
  }

  // DmxColorAbilityWheel.h:36 MAX_COLORS: colours are read until the first
  // index with no DmxColorWheelDMX<i> or DmxColorWheelColor<i>. The value is
  // stored as uint8_t, so it wraps. The constructor's four defaults are
  // cleared first, so a wheel with none has no colours.
  static read(el: XmlElement): DmxColorAbilityWheel {
    const colors: WheelColor[] = [];
    for (let i = 0; i < 25; i++) {
      const dmx = el.attrs[`DmxColorWheelDMX${i}`];
      const color = el.attrs[`DmxColorWheelColor${i}`];
      if (dmx === undefined || color === undefined) break;
      const c = parseXlColorRgba(color);
      colors.push({ color: [c.r, c.g, c.b, c.a], dmx: pugiInt(el, `DmxColorWheelDMX${i}`, 1) & 0xff });
    }
    return new DmxColorAbilityWheel(readChannelAttr(el, 'DmxColorWheelChannel', 0), readChannelAttr(el, 'DmxDimmerChannel', 0), colors);
  }

  // port of src-core/models/DMX/DmxColorAbilityWheel.cpp:113 IsValidModelSettings
  isValid(nodeCount: number): boolean {
    return this.wheel < nodeCount + 1 && this.dimmer < nodeCount + 1;
  }

  // port of src-core/models/DMX/DmxColorAbilityWheel.cpp:66 GetNumChannels
  numChannels(): number {
    return [this.wheel, this.dimmer].filter((c) => c > 0).length;
  }

  // port of src-core/models/DMX/DmxColorAbilityWheel.cpp:233 GetWheelColorFromDMXValue
  // With a colour at 0, the highest colour at or below the value; else with
  // one at 255, the lowest at or above it; else the nearest, ties to the lower.
  colorFor(value: number): Rgba | null {
    const colors = this.colors;
    if (colors.some((c) => c.dmx === 0)) {
      let out: Rgba | null = null;
      let best = -1;
      for (const c of colors) {
        if (c.dmx <= value && c.dmx > best) {
          out = c.color;
          best = c.dmx;
        }
      }
      return out;
    }
    if (colors.some((c) => c.dmx === 255)) {
      let out: Rgba | null = null;
      let best = 256;
      for (const c of colors) {
        if (c.dmx >= value && c.dmx < best) {
          out = c.color;
          best = c.dmx;
        }
      }
      return out;
    }
    // std::sort is not stable: of two colours at one value, which comes first is unspecified there
    const t = [...colors].sort((a, b) => a.dmx - b.dmx);
    for (let i = 0; i < t.length; i++) {
      if (i === 0 && value <= t[i].dmx) return t[i].color;
      if (i === t.length - 1) return t[i].color;
      if (value >= t[i].dmx && value <= t[i + 1].dmx) {
        return value <= t[i].dmx + Math.trunc((t[i + 1].dmx - t[i].dmx) / 2) ? t[i].color : t[i + 1].color;
      }
    }
    return null;
  }

  // port of src-core/models/DMX/DmxColorAbilityWheel.cpp:122 GetBeamColor
  getBeamColor(nodes: Uint8Array, rgb: Uint8Array): Rgba {
    const n = nodes.length;
    let beam: Rgba = [255, 255, 255, 255];
    if (checkChannel(this.wheel, n) && this.colors.length > 0) {
      beam = this.colorFor(nodes[this.wheel - 1]) ?? [0, 0, 0, 255];
      if (checkChannel(this.dimmer, n)) beam = dimByNode(beam, nodeColor(rgb, this.dimmer - 1));
    }
    return beam;
  }

  // port of src-core/models/DMX/DmxColorAbilityWheel.cpp:173 GetColor
  getColor(nodes: Uint8Array, rgb: Uint8Array, transparency: number, blackTransparency: number): Rgba {
    const n = nodes.length;
    let beam: Rgba = [0, 0, 0, 255];
    if (checkChannel(this.wheel, n)) {
      const c = this.colorFor(nodes[this.wheel - 1]);
      if (c !== null) {
        beam = c;
        if (checkChannel(this.dimmer, n)) beam = dimByNode(beam, nodeColor(rgb, this.dimmer - 1));
      }
    }
    const trans = beam[0] === 0 && beam[1] === 0 && beam[2] === 0 ? blackTransparency : transparency;
    return withTransparency([beam[0], beam[1], beam[2]], trans, trans);
  }

  channelBarColor(channel: number, transparency: number): Rgba | null {
    if (channel === this.wheel || channel === this.dimmer) return barColor(C_WHITE, transparency);
    return null;
  }
}

// port of src-core/models/DMX/DmxModel.cpp:300 DmxModel::InitColorAbility, as
// src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1205 DeserializeDynamicColorAbility
// calls it for the moving heads: DmxColorType 0 RGBW, 1 colour wheel, 2 CMYW,
// anything else none.
export function readDynamicColorAbility(el: XmlElement): DmxColorAbility | null {
  const type = pugiInt(el, 'DmxColorType', 0);
  if (type === 0) return DmxColorAbilityRGB.read(el);
  if (type === 1) return DmxColorAbilityWheel.read(el);
  if (type === 2) return DmxColorAbilityCMY.read(el);
  return null;
}

// Model::ApplyTransparency on an r, g, b, through the viewer's port of it.
export function withTransparency(rgb: [number, number, number], transparency: number, blackTransparency: number): Rgba {
  const out = new Uint8Array(4);
  applyTransparency(Uint8Array.of(rgb[0], rgb[1], rgb[2]), transparency, blackTransparency, out, 0);
  return [out[0], out[1], out[2], out[3]];
}

// ---------------------------------------------------------------- shutter

// port of src-core/models/DMX/DmxShutterAbility.h (read by
// src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1263 DeserializeShutterAbility)
export interface DmxShutter {
  channel: number; // 1-based, 0 for none
  threshold: number; // DmxShutterOpen
  onValue: number;
}

export function readShutter(el: XmlElement): DmxShutter {
  return {
    channel: pugiInt(el, 'DmxShutterChannel', 0),
    threshold: pugiInt(el, 'DmxShutterOpen', 1),
    onValue: pugiInt(el, 'DmxShutterOnValue', 0),
  };
}

// port of src-core/models/DMX/DmxShutterAbility.cpp:22 DmxShutterAbility::IsShutterOpen
export function isShutterOpen(s: DmxShutter, nodes: Uint8Array): boolean {
  if (s.channel > 0 && s.channel <= nodes.length) {
    const value = nodes[s.channel - 1];
    // A byte is never negative, so xLights' other branch (value <= |threshold|) never runs.
    return value >= s.threshold;
  }
  return true;
}

// ---------------------------------------------------------------- beam

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1181 DeserializeBeamAbility
// (DmxBeamAbility.h: default length 1). Only the length draws in these types.
export function readBeamLength(el: XmlElement): number {
  return pugiFloat(el, 'DmxBeamLength', 1);
}

// ---------------------------------------------------------------- presets

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1189 DeserializePresetAbility
// The channels of the fixed-channel presets: read until the first index with
// no DmxPresetChannel<i> or DmxPresetValue<i>, at most MAX_PRESETS (25,
// DmxPresetAbility.h:36). The channel is stored as uint8_t, so it wraps.
export function readPresetChannels(el: XmlElement): number[] {
  const out: number[] = [];
  for (let i = 0; i < 25; i++) {
    const ch = el.attrs[`DmxPresetChannel${i}`];
    const val = el.attrs[`DmxPresetValue${i}`];
    if (ch === undefined || val === undefined) break;
    out.push(pugiInt(el, `DmxPresetChannel${i}`, 1) & 0xff);
  }
  return out;
}

// port of src-core/models/DMX/DmxPresetAbility.cpp:50 DmxPresetAbility::IsValidModelSettings
export function presetsValid(channels: readonly number[], nodeCount: number): boolean {
  return channels.every((c) => c <= nodeCount);
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1163 (DeserializeDmxModel)
// The DmxChannelCount a DMX model reads, legacy parm1 when absent;
// SetDmxChannelCount keeps it at 0 or more.
export function readDmxChannelCount(el: XmlElement): number {
  return Math.max(0, readAttrWithParmFallback(el, 'DmxChannelCount', 'parm1', '1'));
}
