// What a DMX model draws with, as its builder reads it from the <model>
// element: the kind, the boxed location the preview draws it at, and the
// abilities and parts of that kind. src/core/dmx/draw.ts turns it and one
// frame's channel values into the geometry xLights' house preview draws.
//
// Browser-safe: no node: imports.

import type { Vec3 } from '../math.ts';
import type { BoxedLocation } from '../geometry/boxed.ts';
import type { DmxColorAbility, DmxShutter } from './abilities.ts';
import type { DmxImage, Servo } from './servo.ts';
import type { MovingHeadAbilities } from './movinghead.ts';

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

// port of src-core/models/DMX/DmxMovingHead.cpp:121 DMX_STYLE, as InitModel
// (:142) reads DmxStyle: anything it does not name is Moving Head Top.
export const MH_TOP = 0;
export const MH_SIDE = 1;
export const MH_BARS = 2;
export const MH_TOP_BARS = 3;
export const MH_SIDE_BARS = 4;
export const MH_3D = 5;

export function movingHeadStyle(dmxStyle: string): number {
  if (dmxStyle === 'Moving Head Side') return MH_SIDE;
  if (dmxStyle === 'Moving Head Bars') return MH_BARS;
  if (dmxStyle === 'Moving Head TopBars') return MH_TOP_BARS;
  if (dmxStyle === 'Moving Head SideBars') return MH_SIDE_BARS;
  if (dmxStyle === 'Moving Head 3D') return MH_3D;
  return MH_TOP;
}

// DmxMovingHead: a head seen from above or the side, channel bars, or both,
// or a small 3D head, with its beam.
export interface DmxMovingHeadSpec extends DmxCommon, MovingHeadAbilities {
  kind: 'movingHead';
  style: number; // MH_*
  hideBody: boolean;
}

// port of src-core/models/DMX/Mesh.h: one of a Moving Head Adv's meshes, as
// Mesh::Init leaves it (src/core/geometry/dmx.ts readDmxMesh).
export interface DmxMesh {
  file: string; // ObjFile as written, '' for none (HasObjFile false: never loaded)
  brightness: number; // percent, 0..100
  meshOnly: boolean; // drawn as a wireframe in the solid program, nothing in the transparent one
  scale: Vec3;
  rotate: Vec3; // degrees
  offset: Vec3;
  // controls_size (DmxMovingHeadAdv.cpp:173-175): once loaded, the mesh's
  // size times its scale becomes the model's render size, which the beam's
  // length is a multiple of.
  controlsSize: boolean;
}

// port of src-core/models/DMX/DmxMovingHeadComm.h PositionZone: while the pan
// and tilt channels are both in range, channel is drawn at value.
export interface PositionZone {
  panMin: number;
  panMax: number;
  tiltMin: number;
  tiltMax: number;
  channel: number; // 1-based
  value: number; // 0..255
}

// DmxMovingHeadAdv (and a legacy DmxMovingHead3D migrated to one): a base, a
// yoke the pan turns and a head the pan and tilt turn, each a mesh, with a
// four-sided beam.
export interface DmxMovingHeadAdvSpec extends DmxCommon, MovingHeadAbilities {
  kind: 'movingHeadAdv';
  base: DmxMesh;
  yoke: DmxMesh;
  head: DmxMesh;
  zones: PositionZone[];
}

export type DmxSpec = DmxFloodSpec | DmxGeneralSpec | DmxServoSpec | DmxMovingHeadSpec | DmxMovingHeadAdvSpec;

// The image files a spec draws, as written in the layout, without repeats.
export function dmxImageFiles(spec: DmxSpec): string[] {
  if (spec.kind !== 'servo') return [];
  const out = new Set<string>();
  for (const img of [...spec.statics, ...spec.motions]) if (img.file !== '') out.add(img.file);
  return [...out];
}

// The mesh files a spec draws, as written in the layout, without repeats.
export function dmxMeshFiles(spec: DmxSpec): string[] {
  if (spec.kind !== 'movingHeadAdv') return [];
  const out = new Set<string>();
  for (const m of [spec.base, spec.yoke, spec.head]) if (m.file !== '') out.add(m.file);
  return [...out];
}
