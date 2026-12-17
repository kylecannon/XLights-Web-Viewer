// The DMX Floodlight, Flood Area, General, Servo and Moving Head models: their nodes, one
// per channel, and what they draw (src/core/dmx/model.ts DmxSpec), which the
// house preview draws in place of the nodes (src/core/dmx/draw.ts).
//
// Every DMX model is a box of render size 1 x 1 x 1 (SetRenderSize(1, 1, 1))
// with DmxChannelCount nodes one channel apart: DmxModel::InitModel sets the
// string type to Single Color White and steps the nodes by its one channel.
// The node class still follows the file's string type (src/core/color.ts
// makeNodeDecoder): a node is 1 channel long for a single-node type and 4
// (RGBW) for any other (dmxNodeChannelCount), which moves the model's last
// channel. InitModel puts node 0 at (-0.5, -0.5), node 1 at (0.5, 0.5) and the
// rest at the centre, "to fake it into giving a bigger selection area"; the
// selection itself uses the fixed -0.5..0.5 box DisplayModelOnWindow returns
// (BuiltModel.box). The nodes are never drawn as lights: DisplayModelOnWindow
// is overridden by each type.
//
// The Moving Head Adv draws its meshes and never sets a render size of its
// own: the mesh that controls the size sets it when it loads, which only
// the beam's length reads (src/core/dmx/movinghead-adv-draw.ts). Its
// BuiltModel.box is the same -0.5..0.5 box; once that mesh has loaded,
// xLights selects it by the mesh's size instead (advHitBox, which the
// player picks by).
//
// The Servo 3D and Skull are not built here.

import type { XmlElement } from '../xml.ts';
import { attrStr, children } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import { UnsupportedModelError } from './types.ts';
import type { BoxedLocation, LocalNode } from './boxed.ts';
import { boxedMatrix, commonWarnings, finishBoxedModelAt, newCoord, pugiFloat, pugiInt, pugiStr, readBoxedLocation } from './boxed.ts';
import type { Vec3 } from '../math.ts';
import { transformPoint } from '../math.ts';
import { dmxNodeChannelCount } from '../color.ts';
import { DmxColorAbilityRGB, readBeamLength, readDmxChannelCount, readDynamicColorAbility, readPresetChannels, readShutter } from '../dmx/abilities.ts';
import type { DmxMesh, DmxSpec, PositionZone } from '../dmx/model.ts';
import { RESOURCES_DIR } from '../dmx/mesh-files.ts';
import { movingHeadStyle } from '../dmx/model.ts';
import { DmxMotor, readBeam, readMotors } from '../dmx/movinghead.ts';
import { Servo, initDmxImage, newDmxImage, readDmxImage } from '../dmx/servo.ts';
import type { DmxImage } from '../dmx/servo.ts';

const f32 = Math.fround;

// DmxModel::InitModel sets this whatever the file says, and it is what
// DeserializeDmxModel sets for a file that names none.
export const DMX_STRING_TYPE = 'Single Color White';

// DmxServo.cpp:34 SUPPORTED_SERVOS: DrawModel keeps one position per servo in
// an array this long.
const SUPPORTED_SERVOS = 24;

// Individual start channels (Advanced="1"): InitModel places every node from
// stringStartChan[0] (DmxModel.cpp:88), so String1 is the only one read.
// Written the same as StartChannel it lands where the plain start channel
// does, so that case builds. Any other String1, an empty one included, is
// refused.
function checkDmxStartChannel(el: XmlElement): void {
  if (pugiInt(el, 'Advanced', 0) === 0) return;
  const start = attrStr(el, 'StartChannel') ?? '1';
  const s1 = attrStr(el, 'String1') ?? '';
  if (s1 !== start) {
    throw new UnsupportedModelError(
      `Advanced="1" (individual start channels) with String1="${s1}" other than StartChannel="${start}" is not supported`,
    );
  }
}

// The -0.5..0.5 cube through the model's matrix, as a world-axis-aligned box.
// port of src-core/models/DMX/DmxFloodlight.cpp:71 (the boundingBox every
// DMX type's DisplayModelOnWindow returns; DmxGeneral.cpp:152, DmxServo.cpp:166)
function dmxBox(loc: BoxedLocation, is3d: boolean): { min: Vec3; max: Vec3 } {
  const m = boxedMatrix(loc, is3d, 0);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const p = transformPoint(m, [i & 1 ? 0.5 : -0.5, i & 2 ? 0.5 : -0.5, i & 4 ? 0.5 : -0.5]);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[k]);
      max[k] = Math.max(max[k], p[k]);
    }
  }
  return { min, max };
}

// port of src-core/models/DMX/DmxModel.cpp:80 DmxModel::InitModel
// with the location of src-core/models/BoxedScreenLocation.cpp:148 GetModelViewMatrix.
function dmxModel(ctx: BuildContext, channels: number, spec: DmxSpec, warnings: string[]): BuiltModel {
  const chanCnt = dmxNodeChannelCount(spec.stringType);
  const nodes: LocalNode[] = [];
  for (let x = 0; x < channels; x++) {
    const c = newCoord();
    if (x === 0) {
      c.x = -0.5;
      c.y = -0.5;
    } else if (x === 1) {
      c.x = 0.5;
      c.y = 0.5;
    }
    nodes.push({ actChan: x, chanCnt, coords: [c] });
  }
  const built = finishBoxedModelAt(spec.loc, ctx, nodes, 0, warnings);
  built.forcedString = { stringType: DMX_STRING_TYPE, nodeColours: [], channelsPerNode: chanCnt };
  built.dmx = spec;
  built.box = dmxBox(spec.loc, ctx.is3d);
  return built;
}

// The string type the file says, which picks the node class
// (src/core/color.ts chooseDmxNodeClass). With none, DeserializeDmxModel sets
// Single Color White.
// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1159 DeserializeDmxModel
function fileStringType(el: XmlElement): string {
  return attrStr(el, 'StringType') ?? DMX_STRING_TYPE;
}

function start(el: XmlElement): { warnings: string[]; channels: number } {
  checkDmxStartChannel(el);
  return { warnings: commonWarnings(el), channels: readDmxChannelCount(el) };
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1349 DeserializeDmxFloodlight
// (DmxFloodlight.cpp:24: RGB colour, shutter and beam abilities) and :1341
// DeserializeDmxFloodArea, which differs only in what it draws.
function buildFlood(kind: 'floodlight' | 'floodArea'): ModelBuilder {
  return (el: XmlElement, ctx: BuildContext): BuiltModel => {
    const { warnings, channels } = start(el);
    const spec: DmxSpec = {
      kind,
      loc: readBoxedLocation(el),
      presets: readPresetChannels(el),
      stringType: fileStringType(el),
      color: DmxColorAbilityRGB.read(el),
      shutter: readShutter(el),
      beamLength: readBeamLength(el),
    };
    return dmxModel(ctx, channels, spec, warnings);
  };
}

export const buildDmxFloodlight = buildFlood('floodlight');
export const buildDmxFloodArea = buildFlood('floodArea');

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1357 DeserializeDmxGeneral
// (DmxGeneral.cpp:24: an RGB colour ability, which picks the bar colours).
export const buildDmxGeneral: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const { warnings, channels } = start(el);
  const color = DmxColorAbilityRGB.read(el);
  const spec: DmxSpec = {
    kind: 'general',
    loc: readBoxedLocation(el),
    presets: readPresetChannels(el),
    stringType: fileStringType(el),
    red: color.red,
    green: color.green,
    blue: color.blue,
    white: color.white,
    color,
  };
  return dmxModel(ctx, channels, spec, warnings);
};

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1568 DeserializeDmxMovingHead
// (src-core/models/DMX/DmxMovingHead.cpp:35 for what the file does not set,
// :130 InitModel): the colour ability its DmxColorType names, the shutter,
// MhDimmerChannel, a beam 4 long and 30 degrees wide by default, the pan and
// tilt motors, the style and HideBody. InitModel raises a ScaleZ below 1 to 1.
export const buildDmxMovingHead: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const { warnings, channels } = start(el);
  const loc = readBoxedLocation(el);
  if (loc.scale[2] < 1) loc.scale[2] = 1;
  const { pan, tilt } = readMotors(el, {
    pan: () => Object.assign(new DmxMotor(), { channelCoarse: 1, rangeOfMotion: 540, orientHome: 90, slewLimit: 180 }),
    tilt: () => Object.assign(new DmxMotor(), { channelCoarse: 3, orientHome: 90, slewLimit: 180 }),
  }, true);
  const spec: DmxSpec = {
    kind: 'movingHead',
    loc,
    presets: readPresetChannels(el),
    stringType: fileStringType(el),
    style: movingHeadStyle(pugiStr(el, 'DmxStyle', 'Moving Head Top')),
    hideBody: pugiStr(el, 'HideBody', 'False') === 'True',
    pan,
    tilt,
    color: readDynamicColorAbility(el),
    shutter: readShutter(el),
    dimmerChannel: pugiInt(el, 'MhDimmerChannel', 0),
    beam: readBeam(el, { length: 4, width: 30, yOffset: 0 }),
  };
  return dmxModel(ctx, channels, spec, warnings);
};

// fmt::format("{:6.4f}", v) of a float, as strtod reads it back: v rounded to
// 4 decimals, half to even on its exact value (v * 10000 is exact in double:
// a float has 24 significant bits and 10000 has 14).
export function fixed4(v: number): number {
  if (!Number.isFinite(v)) return v;
  const t = v * 10000;
  const lo = Math.floor(t);
  const frac = t - lo;
  const n = frac > 0.5 ? lo + 1 : frac < 0.5 ? lo : lo % 2 === 0 ? lo : lo + 1;
  return n / 10000;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:158
// MigrateDmxMovingHead3D, on a copy of the element's children (the element
// itself is the layout's): the beam is lengthened by 1.275 and starts at the
// head's centre, the first BaseMesh becomes the yoke with an empty base
// after the rest, and the first HeadMesh draws xLights' MovingHead3DX head.
// The type change is migrateLegacyDisplayAs (src/core/layout.ts); the flat
// motors migrate in readMotors.
function migrate3D(el: XmlElement): XmlElement {
  const attrs = { ...el.attrs };
  const kids = el.children.map((k) => ({ ...k, attrs: { ...k.attrs } }));
  const length = f32(f32(pugiFloat(el, 'DmxBeamLength', 4)) * f32(1.275));
  attrs.DmxBeamLength = String(fixed4(length));
  attrs.DmxBeamYOffset = '0';
  const base = kids.find((k) => k.name === 'BaseMesh');
  if (base !== undefined) {
    base.name = 'YokeMesh';
    kids.push({ name: 'BaseMesh', attrs: { ObjFile: '' }, children: [], text: '' });
  }
  const head = kids.find((k) => k.name === 'HeadMesh');
  if (head !== undefined) {
    head.attrs.ObjFile = `${RESOURCES_DIR}/meshobjects/MovingHead3D/MovingHead3DX_Head.obj`;
    head.attrs.RotateY = '90';
  }
  return { ...el, attrs, children: kids };
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1302
// DeserializeMesh then src-core/models/DMX/Mesh.cpp:42 Mesh::Init; with no
// element, the mesh DmxMovingHeadAdv::InitModel (:155-180) makes. Width,
// Height and Depth are not read: Init copies them over the mesh's size,
// which loading the file then replaces before anything draws with it.
function readDmxMesh(n: XmlElement | undefined, made: Partial<DmxMesh>, controlsSize: boolean): DmxMesh {
  const v = (name: string, def: number): number => (n === undefined ? def : pugiFloat(n, name, def));
  let brightness = n === undefined ? (made.brightness ?? 100) : pugiFloat(n, 'Brightness', 100);
  if (brightness > 100) brightness = 100;
  else if (brightness < 0) brightness = 0;
  const scale = [v('ScaleX', 1), v('ScaleY', 1), v('ScaleZ', 1)].map((s) => (s < 0 ? 1 : s)) as Vec3;
  const md = (n === undefined ? made.rotate : undefined) ?? [0, 0, 0];
  const rotate = [v('RotateX', md[0]), v('RotateY', md[1]), v('RotateZ', md[2])].map((r) => (r < -180 || r > 180 ? 0 : r)) as Vec3;
  const mo = (n === undefined ? made.offset : undefined) ?? [0, 0, 0];
  return {
    file: n === undefined ? (made.file ?? '') : pugiStr(n, 'ObjFile', ''),
    brightness,
    meshOnly: n !== undefined && pugiStr(n, 'MeshOnly', '0') === '1',
    scale,
    rotate,
    offset: [v('OffsetX', mo[0]), v('OffsetY', mo[1]), v('OffsetZ', mo[2])],
    controlsSize,
  };
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1592
// DeserializeDmxMovingHeadAdv, src-core/models/DMX/DmxMovingHeadAdv.cpp:72
// (what the file does not set) and :152 InitModel: the colour ability its
// DmxColorType names (red, green and blue on 5, 6 and 7 when red would share
// the pan's channel 1), the shutter, MhDimmerChannel, a beam 4 long, 4
// degrees wide and 17 up, the motors (no flat ones migrated), the base, yoke
// and head meshes (the last element of each name; xLights' SimpleMovingHead
// ones for any missing) and the position zones. A legacy DmxMovingHead3D is
// migrated first.
export const buildDmxMovingHeadAdv: ModelBuilder = (src: XmlElement, ctx: BuildContext): BuiltModel => {
  const legacy = pugiStr(src, 'DisplayAs', '') === 'DmxMovingHead3D';
  const el = legacy ? migrate3D(src) : src;
  const { warnings, channels } = start(el);
  const { pan, tilt } = readMotors(el, {
    pan: () => Object.assign(new DmxMotor(), { channelCoarse: 1, rangeOfMotion: 540, orientHome: 90, slewLimit: 180 }),
    tilt: () => Object.assign(new DmxMotor(), { channelCoarse: 3, orientHome: 90, slewLimit: 180 }),
  }, legacy);
  let color = readDynamicColorAbility(el);
  // port of src-core/models/DMX/DmxMovingHeadAdv.cpp:256 CorrectDefaultColorChannels
  if (color instanceof DmxColorAbilityRGB && pan.channelCoarse === color.red && color.red === 1) {
    color = new DmxColorAbilityRGB(5, 6, 7, color.white);
  }
  let baseEl: XmlElement | undefined;
  let yokeEl: XmlElement | undefined;
  let headEl: XmlElement | undefined;
  const zones: PositionZone[] = [];
  for (const n of children(el)) {
    if (n.name === 'BaseMesh') baseEl = n;
    else if (n.name === 'YokeMesh') yokeEl = n;
    else if (n.name === 'HeadMesh') headEl = n;
    else if (n.name === 'PositionZone') {
      zones.push({
        panMin: pugiInt(n, 'PanMin', 0),
        panMax: pugiInt(n, 'PanMax', 255),
        tiltMin: pugiInt(n, 'TiltMin', 0),
        tiltMax: pugiInt(n, 'TiltMax', 255),
        channel: Math.max(1, pugiInt(n, 'Channel', 1)),
        value: pugiInt(n, 'Value', 0) & 255,
      });
    }
  }
  const dir = `${RESOURCES_DIR}/meshobjects/SimpleMovingHead/`;
  // HasObjFile: a mesh xLights makes always has its file.
  const defined = (n: XmlElement | undefined): boolean => n === undefined || pugiStr(n, 'ObjFile', '') !== '';
  const baseDefined = defined(baseEl);
  const yokeDefined = defined(yokeEl);
  const headDefined = defined(headEl);
  const spec: DmxSpec = {
    kind: 'movingHeadAdv',
    loc: readBoxedLocation(el),
    presets: readPresetChannels(el),
    stringType: fileStringType(el),
    pan,
    tilt,
    color,
    shutter: readShutter(el),
    dimmerChannel: pugiInt(el, 'MhDimmerChannel', 0),
    beam: readBeam(el, { length: 4, width: 4, yOffset: 17 }),
    base: readDmxMesh(baseEl, { file: `${dir}MovingHeadBase.obj`, brightness: 40 }, headDefined ? false : !yokeDefined),
    yoke: readDmxMesh(yokeEl, { file: `${dir}MovingHeadYoke.obj`, brightness: 50, rotate: [0, 90, 0] }, headDefined ? false : baseDefined ? yokeDefined : true),
    head: readDmxMesh(headEl, { file: `${dir}MovingHead.obj`, brightness: 80, rotate: [90, 90, 0], offset: [0, 17, 0] }, headDefined ? true : yokeDefined),
    zones,
  };
  return dmxModel(ctx, channels, spec, warnings);
};

// The number in a child name after its prefix, as atoi(name.substr(n)) - 1.
function childIndex(name: string, prefixLength: number): number {
  const m = /^[ \t\n\v\f\r]*([+-]?\d+)/.exec(name.slice(prefixLength));
  return (m ? parseInt(m[1], 10) : 0) - 1;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1455 DeserializeDmxServo
// then src-core/models/DMX/DmxServo.cpp:78 DmxServo::InitModel: the servo
// count raises the channel count to what the servos need, and a servo, static
// image or motion image the file does not have is made with its defaults (a
// servo on its own channel, i * 2 + 1 at 16 bits).
export const buildDmxServo: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const { warnings } = start(el);
  let channels = readDmxChannelCount(el);
  const numServos = pugiInt(el, 'NumServos', 1);
  if (numServos < 0 || numServos > SUPPORTED_SERVOS) {
    throw new UnsupportedModelError(`NumServos="${numServos}" is outside 0..${SUPPORTED_SERVOS}`);
  }
  const is16Bit = pugiStr(el, 'Bits16', '1') === '1';
  const servos: (Servo | null)[] = new Array<Servo | null>(numServos).fill(null);
  const statics: (DmxImage | null)[] = new Array<DmxImage | null>(numServos).fill(null);
  const motions: (DmxImage | null)[] = new Array<DmxImage | null>(numServos).fill(null);
  for (const n of children(el)) {
    const name = n.name;
    if (name === 'StaticImage') {
      // the original name had no number
      if (numServos > 0) statics[0] = readDmxImage(n);
    } else if (name === 'MotionImage') {
      if (numServos > 0) motions[0] = readDmxImage(n);
    } else if (name.includes('StaticImage')) {
      const id = childIndex(name, 11);
      if (id >= 0 && id < numServos) statics[id] = readDmxImage(n);
    } else if (name.includes('MotionImage')) {
      const id = childIndex(name, 11);
      if (id >= 0 && id < numServos) motions[id] = readDmxImage(n);
    } else if (name.includes('Servo')) {
      const id = childIndex(name, 5);
      if (id >= 0 && id < numServos) {
        const s = new Servo(true);
        s.read(n);
        servos[id] = s;
      }
    }
  }
  const minChannels = numServos * (is16Bit ? 2 : 1);
  if (channels < minChannels) {
    // xLights raises it and tells the user (UpdateChannelCount, "Minimum Channel Violation").
    warnings.push(`DmxChannelCount ${channels} is raised to ${minChannels} for ${numServos} servo(s) at ${is16Bit ? 16 : 8} bits, as xLights does`);
    channels = minChannels;
  }
  const done: Servo[] = [];
  for (let i = 0; i < numServos; i++) {
    let s = servos[i];
    if (s === null) {
      s = new Servo(true);
      s.channel = is16Bit ? i * 2 + 1 : i + 1;
    }
    s.set16Bit(is16Bit);
    done.push(s);
  }
  const spec: DmxSpec = {
    kind: 'servo',
    loc: readBoxedLocation(el),
    presets: readPresetChannels(el),
    stringType: fileStringType(el),
    is16Bit,
    brightness: pugiInt(el, 'Brightness', 100),
    transparency: pugiInt(el, 'Transparency', 0),
    servos: done,
    statics: statics.map((s) => s ?? newDmxImage()),
    // a motion image made afresh sits i * 0.01 forward "so its not hidden"
    motions: motions.map((m, i) => m ?? initDmxImage({ ...newDmxImage(), offset: [0, 0, Math.fround(Math.fround(i * 0.01) / 100)] })),
  };
  return dmxModel(ctx, channels, spec, warnings);
};
