// The DMX abilities the Floodlight, Flood Area and General models draw with:
// channel reading, the RGB(W) colour ability, the shutter, the beam length and
// the fixed-channel presets, read from the <model> element and evaluated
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
import { applyTransparency } from '../color.ts';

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
  // GetColor with no override colour and allowSelected false (the house
  // preview's call): the beam colour with the model's transparency applied.
  getColor(nodes: Uint8Array, rgb: Uint8Array, transparency: number, blackTransparency: number): Rgba;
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
