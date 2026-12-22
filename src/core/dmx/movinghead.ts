// What the DMX moving heads share: the pan and tilt motors, the abilities a
// head reads from its <model> element, the settings that draw the red cross
// instead, the beam colour through the dimmer, and the pan and tilt a frame
// moves the head to, slew limited from the frame before. The DmxMovingHead
// draw (src/core/dmx/movinghead-draw.ts) and the DmxMovingHeadAdv draw
// (src/core/dmx/movinghead-adv-draw.ts) use them: xLights repeats the same
// blocks in DmxMovingHeadAdv.cpp:437-560 with its own angle signs.
//
// Browser-safe: no node: imports.

import type { XmlElement } from '../xml.ts';
import { children } from '../xml.ts';
import { pugiFloat, pugiInt, pugiStr } from '../geometry/boxed.ts';
import { dimByNode, getChannelValue, getChannelValueCoarseFine, presetsValid } from './abilities.ts';
import type { DmxColorAbility, DmxShutter, Rgba } from './abilities.ts';

const f32 = Math.fround;

// port of src-core/models/DMX/DmxMotor.h and DmxMotor.cpp. The limits, home
// orientation and upside-down setting only turn a position into a command
// (ConvertPostoCmd, for effects); the preview draws with GetPosition, which
// reads none of them.
export class DmxMotor {
  channelCoarse = 0; // 1-based, 0 for none
  channelFine = 0;
  minLimit = -180;
  maxLimit = 180;
  rangeOfMotion = 180;
  orientZero = 0;
  orientHome = 0;
  slewLimit = 0; // degrees per second, 0 for none
  speedChannel = 0;
  reverse = false;
  upsideDown = false;

  // port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1288 DeserializeDmxMotor:
  // every attribute it has no value for takes this default, whatever the
  // model's constructor set.
  read(el: XmlElement): void {
    this.channelCoarse = pugiInt(el, 'ChannelCoarse', 0);
    this.channelFine = pugiInt(el, 'ChannelFine', 0);
    this.minLimit = pugiInt(el, 'MinLimit', -180);
    this.maxLimit = pugiInt(el, 'MaxLimit', 180);
    this.rangeOfMotion = pugiFloat(el, 'RangeOfMotion', 180);
    this.orientZero = pugiInt(el, 'OrientZero', 0);
    this.orientHome = pugiInt(el, 'OrientHome', 0);
    this.slewLimit = pugiFloat(el, 'SlewLimit', 0);
    this.speedChannel = pugiInt(el, 'SpeedChannel', 0);
    this.reverse = pugiStr(el, 'Reverse', '0') === '1';
    this.upsideDown = pugiStr(el, 'UpsideDown', '0') === '1';
  }

  // port of src-core/models/DMX/DmxMotor.cpp:67 DmxMotor::GetPosition
  // (rev from DmxMotor::Init, which InitModel calls). channelValue is 16 bit,
  // coarse then fine; in double and float as written there.
  getPosition(channelValue: number): number {
    const span = f32(this.reverse ? -this.rangeOfMotion : this.rangeOfMotion);
    return f32((1.0 - f32(channelValue / 65535)) * span - span);
  }

  // GetChannelValue(coarse - 1, fine - 1): the 16-bit value its channels give.
  channelValue(nodes: Uint8Array): number {
    return getChannelValueCoarseFine(nodes, this.channelCoarse - 1, this.channelFine - 1);
  }
}

// The flat attribute, as pugi's as_int reads it, written back as text and
// read again by DeserializeDmxMotor: every value here is an int.
function migrated(el: XmlElement, chan: string, slew: string, rot: string, defRot: number, orient: string): DmxMotor {
  const m = new DmxMotor();
  m.channelCoarse = pugiInt(el, chan, 1);
  m.slewLimit = pugiInt(el, slew, 180);
  const range = pugiInt(el, rot, defRot);
  m.rangeOfMotion = Math.abs(range);
  m.reverse = range < 0;
  const orientation = 360 - pugiInt(el, orient, 0);
  m.orientZero = orientation === 360 ? 0 : orientation;
  return m;
}

// The pan and tilt motors of a DmxMovingHead or DmxMovingHeadAdv.
// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:133 MigrateFlatDmxMotors
// (pre-2024 heads keep the motors as flat attributes on the model; with
// neither motor child they become children) then :1568
// DeserializeDmxMovingHead's motor loop over the children. A motor with no
// child keeps what its constructor gives it (ctor: DmxMovingHead.cpp:35,
// DmxMovingHeadAdv.cpp:93); the last child of a name wins. migrateFlat is
// whether the type is one MigrateLegacyModelNode (:189-197) migrates: a
// DmxMovingHead, a legacy DMX and a DmxMovingHead3D are, a
// DmxMovingHeadAdv is not and keeps its constructor's motors.
export function readMotors(
  el: XmlElement,
  ctor: { pan: () => DmxMotor; tilt: () => DmxMotor },
  migrateFlat: boolean,
): { pan: DmxMotor; tilt: DmxMotor } {
  const kids = children(el);
  if (migrateFlat && !kids.some((k) => k.name === 'PanMotor' || k.name === 'TiltMotor')) {
    return {
      pan: migrated(el, 'DmxPanChannel', 'DmxPanSlewLimit', 'DmxPanDegOfRot', 540, 'DmxPanOrient'),
      tilt: migrated(el, 'DmxTiltChannel', 'DmxTiltSlewLimit', 'DmxTiltDegOfRot', 180, 'DmxTiltOrient'),
    };
  }
  const pan = ctor.pan();
  const tilt = ctor.tilt();
  for (const k of kids) {
    if (k.name === 'PanMotor') pan.read(k);
    else if (k.name === 'TiltMotor') tilt.read(k);
  }
  return { pan, tilt };
}

// port of src-core/models/DMX/DmxBeamAbility.h and
// src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1181 DeserializeBeamAbility.
// The plain moving head draws with the length and width; the orientation and
// y offset are the Adv head's.
export interface DmxBeam {
  length: number;
  width: number;
  orient: number;
  yOffset: number;
}

export function readBeam(el: XmlElement, defaults: { length: number; width: number; yOffset: number }): DmxBeam {
  return {
    length: pugiFloat(el, 'DmxBeamLength', defaults.length),
    width: pugiFloat(el, 'DmxBeamWidth', defaults.width),
    orient: pugiInt(el, 'DmxBeamOrient', 0),
    yOffset: pugiFloat(el, 'DmxBeamYOffset', defaults.yOffset),
  };
}

// What both moving heads read beyond their location.
export interface MovingHeadAbilities {
  pan: DmxMotor;
  tilt: DmxMotor;
  color: DmxColorAbility | null; // null for DmxColorType 3, "Unused"
  shutter: DmxShutter;
  dimmerChannel: number; // MhDimmerChannel, 1-based, 0 for none
  beam: DmxBeam;
  presets: number[];
}

// port of src-core/models/DMX/DmxMovingHead.cpp:318-343: a motor, colour,
// preset, shutter or dimmer channel past the model's last draws the red cross
// instead. DmxMovingHeadAdv.cpp:440 checks its GetMinChannels (:389) first,
// then :446-470 the same as here.
export function movingHeadValid(a: MovingHeadAbilities, nodeCount: number): boolean {
  if (a.pan.channelCoarse > nodeCount || a.pan.channelFine > nodeCount) return false;
  if (a.tilt.channelCoarse > nodeCount || a.tilt.channelFine > nodeCount) return false;
  if (a.color !== null && !a.color.isValid(nodeCount)) return false;
  if (!presetsValid(a.presets, nodeCount)) return false;
  return a.shutter.channel <= nodeCount && a.dimmerChannel <= nodeCount;
}

// port of src-core/models/DMX/DmxMovingHeadAdv.cpp:389 GetMinChannels: one
// channel per motor, two for a 16-bit one (a fine channel set), each colour
// channel set, and the shutter's. More than the model has draws the red
// cross (:440).
export function advMinChannels(a: MovingHeadAbilities): number {
  let n = (a.pan.channelFine > 0 ? 2 : 1) + (a.tilt.channelFine > 0 ? 2 : 1);
  if (a.color !== null) n += a.color.numChannels();
  return n + (a.shutter.channel > 0 ? 1 : 0);
}

// xLights' `while (angle > 360) angle -= 360` (DmxMovingHead.cpp:638,
// DmxMovingHeadAdv.cpp:655) as one remainder: the same angle for every value
// the loop finishes on (each float subtraction of 360 there is exact), and no
// loop that never ends on a huge or infinite angle from the layout's range of
// motion. An angle that is not a finite number is taken as 0.
export function wrap360(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  if (angle > 360) return f32(angle % 360 || 360);
  return angle;
}

// port of src-core/models/DMX/DmxMovingHead.cpp:360-370: the colour
// ability's beam colour (white with none), then the dimmer channel's HSV
// value times each of red, green and blue. Before transparency.
export function movingHeadBeamColor(a: MovingHeadAbilities, nodes: Uint8Array, rgb: Uint8Array): Rgba {
  let beam: Rgba = a.color === null ? [255, 255, 255, 255] : a.color.getBeamColor(nodes, rgb);
  if (a.dimmerChannel > 0) {
    const d = a.dimmerChannel - 1;
    beam = dimByNode(beam, [rgb[d * 3], rgb[d * 3 + 1], rgb[d * 3 + 2], 255]);
  }
  return beam;
}

// port of src-core/models/DMX/DmxMovingHeadComm.h:22 PanTiltState: where a
// head was last drawn, kept per preview (here per show) between draws.
export class PanTiltState {
  ms = 0;
  pan = 0;
  tilt = 0;
}

// The slew of one motor: its limit in degrees per second, times the speed
// channel's share of 255 when it has one; 0 from the speed channel holds it.
function slew(motor: DmxMotor, nodes: Uint8Array, target: number, old: number, timeDelta: number): number {
  let rate = f32(motor.slewLimit);
  let scaled = false;
  if (motor.speedChannel > 0 && motor.speedChannel <= nodes.length) {
    rate = f32(rate * f32(getChannelValue(nodes, motor.speedChannel - 1, false) / 255));
    scaled = true;
  }
  if (rate > 0 || scaled) {
    let limit = f32(f32(rate * timeDelta) / 1000);
    const delta = f32(target - old);
    if (Math.abs(delta) > limit) {
      if (delta < 0) limit = -limit;
      return f32(old + limit);
    }
  }
  return target;
}

// port of src-core/models/DMX/DmxMovingHead.cpp:383-463 and :483-486 (the
// state saved; DmxMovingHeadAdv.cpp:473-557 the same) for an active head:
// from the angles this frame's channels give, the pan and tilt drawn at frame
// time ms. A frame at the time of the last draw holds the last angles; one
// later by at most half a second moves at most each motor's slew; any other
// jumps. The state keeps the pan before any flip the caller makes.
export function movePanTilt(
  st: PanTiltState,
  a: MovingHeadAbilities,
  nodes: Uint8Array,
  ms: number,
  targetPan: number,
  targetTilt: number,
): { pan: number; tilt: number } {
  const oldMs = st.ms;
  let pan = targetPan;
  let tilt = targetTilt;
  let timeDelta = 0;
  if (ms > oldMs) timeDelta = ms - oldMs;
  else if (ms === oldMs) {
    pan = st.pan;
    tilt = st.tilt;
  }
  if (timeDelta > 500) timeDelta = 0; // more than 1/2 second off, assume a jump of some sort
  if (timeDelta !== 0) {
    pan = slew(a.pan, nodes, pan, st.pan, timeDelta);
    tilt = slew(a.tilt, nodes, tilt, st.tilt, timeDelta);
  }
  st.ms = ms;
  st.pan = pan;
  st.tilt = tilt;
  return { pan, tilt };
}
