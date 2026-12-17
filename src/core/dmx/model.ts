// What a DMX model draws with, as its builder reads it from the <model>
// element: the kind, the boxed location the preview draws it at, and the
// abilities and parts of that kind. src/core/dmx/draw.ts turns it and one
// frame's channel values into the geometry xLights' house preview draws.
//
// Browser-safe: no node: imports.

import type { BoxedLocation } from '../geometry/boxed.ts';
import type { DmxColorAbility, DmxShutter } from './abilities.ts';
import type { DmxImage, Servo } from './servo.ts';

interface DmxCommon {
  loc: BoxedLocation; // after BoxedScreenLocation::Init
  presets: number[]; // the fixed-channel presets' channels (DmxPresetAbility)
  stringType: string; // the file's, which decides how a node reads its channel (color.ts makeNodeDecoder)
}

// DmxFloodlight (a disc, a cone in 3D) and DmxFloodArea (a square, a pyramid in 3D).
export interface DmxFloodSpec extends DmxCommon {
  kind: 'floodlight' | 'floodArea';
  color: DmxColorAbility;
  shutter: DmxShutter;
  beamLength: number;
}

// DmxGeneral: a bar per channel.
export interface DmxGeneralSpec extends DmxCommon {
  kind: 'general';
  red: number; // the RGB(W) ability's channels, 1-based, 0 for none: they pick the bar colours
  green: number;
  blue: number;
  white: number;
  color: DmxColorAbility;
}

// DmxServo: per servo a static image and an image its channel moves.
export interface DmxServoSpec extends DmxCommon {
  kind: 'servo';
  is16Bit: boolean;
  brightness: number; // the Brightness attribute, percent
  transparency: number; // the Transparency attribute
  servos: Servo[]; // the builder's copies; a show draws with fresh ones (Servo.fresh)
  statics: DmxImage[];
  motions: DmxImage[];
}

export type DmxSpec = DmxFloodSpec | DmxGeneralSpec | DmxServoSpec;

// The image files a spec draws, as written in the layout, without repeats.
export function dmxImageFiles(spec: DmxSpec): string[] {
  if (spec.kind !== 'servo') return [];
  const out = new Set<string>();
  for (const img of [...spec.statics, ...spec.motions]) if (img.file !== '') out.add(img.file);
  return [...out];
}
