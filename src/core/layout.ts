// Loads an xLights layout (xlights_rgbeffects.xml + xlights_networks.xml) into
// the models the house preview shows, each built by its geometry builder and
// placed at the absolute channel xLights resolves for it.
//
// Order of work, as in xLights:
//   1. settings, cameras, view objects (xLightsFrame::LoadEffectsFile)
//   2. controllers and their output start channels (OutputManager::LoadImpl,
//      OutputManager::SomethingChanged)
//   3. every <model>: common attributes, then the builder (ModelManager::LoadModels).
//      A builder never needs a start channel, the model's or a string's own
//      (BuildContext.stringStarts), so all models are built first.
//   4. start channels (ModelManager::RecalcStartChannels, Model::UpdateChannels,
//      Model::GetNumberFromChannelString), twice, then the auto layout pass
//      xLights runs between them (ModelManager::ReworkStartChannel), then once more
//   5. the house preview's model list (xLightsFrame::LoadModels, PreviewModels)
//
// Where this differs from xLights:
//   - xLights never drops a model whose start channel cannot be computed; it
//     parks it at a fallback channel and warns once. Here a model whose start
//     channel depends on a model that is missing, was skipped, or sits in a
//     chain cycle is skipped with the reason, and so is one with a string
//     whose own start channel depends on a skipped model. Any other
//     unresolvable start channel keeps xLights' fallback channel and gets a
//     warning in built.warnings.
//   - Inactive models (Active="0") stay in `models` with active: false, as they
//     stay in xLights' PreviewModels; Model::DisplayModelOnWindow is what hides
//     them, so the renderer must skip them.
//   - Host names in controller IPs are not DNS-resolved; the resolved IP is
//     taken to be the IP as written.
//   - ReworkStartChannel leaves a controller, or the models on No Controller,
//     as the file has them where the viewer cannot count the channels as
//     xLights does, or where the file asks for more channels than a show can
//     have (reworkStartChannel), and says so in Layout.notes. The models it
//     moves and the controllers it resizes are noted there too.
//   - A networks file in the legacy form (bare <network> elements) is not
//     converted to controllers (OutputManager::LoadImpl does): the layout then
//     has no controllers.

import type { XmlElement } from './xml.ts';
import { child, children } from './xml.ts';
import { pugiFloat, pugiInt, pugiStr, strtod, strtol, unXmlSafe } from './attributes.ts';
import type { BuiltModel, BuiltNode, ModelBuilder, BuildContext, StringCounts } from './geometry/types.ts';
import { UnsupportedModelError, channelSpan, countFromStrand, nodeChannel } from './geometry/types.ts';
import { checkCounts, MAX_LAYOUT_LIGHTS } from './geometry/limits.ts';
import { commonIndivStartChannelCount, nodesPerStringOf } from './geometry/singleline.ts';
import { readSmartTs } from './geometry/twopoint.ts';
import { MAX_CHANNELS } from './decode-limit.ts';
import { hasSingleNode, nodeChannelCount, nodeClassChannels, stringTypeOr } from './strings.ts';
import {
  asciiLower,
  connIsLEDPanelMatrix,
  connIsPixel,
  connIsSerial,
  connIsVirtualMatrix,
  isPixelProtocolName,
  resolveWiredOutputs,
} from './controller-output.ts';
import type { ReworkCaps } from './controller-caps.ts';
import { controllerCaps, controllerListed, resolveControllerVendor, runsFpp } from './controller-caps.ts';
import type { ControllerDefaults, ControllerOutput, ModelConnection, WiredModel } from './controller-output.ts';

export interface LayoutModel {
  name: string;
  // The id xLights gives each model (its xlId attribute), which survives a
  // rename. '' for a layout saved before xLights wrote one.
  xlId: string;
  displayAs: string;
  layoutGroup: string;
  active: boolean;
  stringType: string;
  rgbwHandling: string;
  customColor: string;
  // Per node, the custom colour each node draws in, in place of customColor;
  // only for a model whose builder forces its string type (Channel Block).
  nodeColours?: string[];
  superStringColours: string[];
  startChannel: number; // 0-based absolute
  oneByOne: boolean; // its nodes are made with no nodes to a string (strings.ts pixelClass)
  channelsPerNode: number;
  pixelSize: number;
  pixelStyle: number; // Antialias attr: 0 square, 1 smooth, 2 solid circle, 3 blended circle
  transparency: number;
  blackTransparency: number;
  // The model's dimming curve is the last <dimmingCurve> child when there is
  // one (with at least one child element). Otherwise, when ModelBrightness is
  // set and non-zero, xLights builds a curve of {all: brightness=ModelBrightness,
  // gamma=1.0}; modelBrightness carries that value. At most one of the two is set.
  dimmingCurve?: XmlElement;
  modelBrightness?: number;
  // The brightness and gamma the model's controller applies to it, for the
  // cinematic look (src/core/controller-output.ts). The controller is the one
  // its start channel lands on; a model whose start channel could not be
  // computed is on none.
  output: ControllerOutput;
  // The model whose moving part this one follows in the house preview, and
  // that part ('Servo 1', 'Mesh 2', 'Head'): '' for none, and '' for one
  // that names itself, which xLights ignores (src/core/motion.ts).
  motionParent: string;
  motionParentPart: string;
  built: BuiltModel;
  element: XmlElement;
}

export interface LayoutCamera {
  name: string;
  is3d: boolean;
  posX: number;
  posY: number;
  posZ: number;
  angleX: number;
  angleY: number;
  angleZ: number;
  distance: number;
  zoom: number;
  panX: number;
  panY: number;
  panZ: number;
  zoomCorrX: number;
  zoomCorrY: number;
}

export interface ViewObject {
  name: string;
  displayAs: string;
  layoutGroup: string;
  element: XmlElement;
}

export interface Layout {
  models: LayoutModel[];
  // Built models outside the house preview that a model of it follows,
  // directly or up its MotionParent chain (src/core/motion.ts): xLights
  // looks a MotionParent up among every model (Model::GetMotionTransform
  // through ModelManager::GetModel), not only the preview's. The preview
  // never sets their channels or draws them.
  motionParents: LayoutModel[];
  skipped: { name: string; displayAs: string; reason: string }[];
  cameras: LayoutCamera[];
  viewObjects: ViewObject[];
  // The xlights_networks.xml controllers' names, in file order (none without one).
  controllerNames: string[];
  settings: Record<string, string>;
  is3d: boolean;
  xlightsVersion: string;
  // What ReworkStartChannel did that the file does not show, for the Status
  // drawer: the models it moved off the start channels the file gives them,
  // the AutoSize controllers whose size it changed, those of either that xLights'
  // controller list does not have, and where the start channels or a size
  // differ from what xLights would give, and why (a controller, or No
  // Controller, left as the file has it). None for a show it changed nothing in.
  notes: string[];
}

const NO_CONTROLLER = 'No Controller'; // Model.h:59
const USE_START_CHANNEL = 'Use Start Channel'; // Model.h:60
const OUTPUT_PLAYER_ONLY = 'Player Only'; // Output.h:49
const XLIGHTS_RGBEFFECTS_VERSION = '0007'; // include/globals.h:33

// ---------------------------------------------------------------------------
// String and number helpers with the C/C++ semantics xLights relies on.

// port of src-core/utils/string_utils.h:223 Trim
// Only spaces and tabs are trimmed.
export function xlTrim(input: string): string {
  if (input === '') return '';
  let first = 0;
  while (first < input.length && (input[first] === ' ' || input[first] === '\t')) first++;
  if (first === input.length) return '';
  let last = input.length - 1;
  while (last > 0 && (input[last] === ' ' || input[last] === '\t')) --last;
  return input.substring(first, last + 1);
}

// port of src-core/utils/string_utils.h:236 Split
function xlSplit(frag: string, splitBy: string, trim: boolean): string[] {
  if (frag === '') return [''];
  const tokens: string[] = [];
  let lastIdx = 0;
  for (;;) {
    const splitAt = frag.indexOf(splitBy, lastIdx);
    if (splitAt === -1) {
      const f = frag.substring(lastIdx);
      tokens.push(trim ? xlTrim(f) : f);
      break;
    }
    const f = frag.substring(lastIdx, splitAt);
    tokens.push(trim ? xlTrim(f) : f);
    lastIdx = splitAt + 1;
  }
  return tokens;
}

// std::map<std::string, ...> order: byte order of the UTF-8 encoding, which is
// code point order.
function compareNames(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i) as number;
    const cb = b.codePointAt(j) as number;
    if (ca !== cb) return ca < cb ? -1 : 1;
    i += ca > 0xffff ? 2 : 1;
    j += cb > 0xffff ? 2 : 1;
  }
  if (i < a.length) return 1;
  if (j < b.length) return -1;
  return 0;
}

// port of src-core/utils/ip_utils.cpp:139 CleanupIP
function cleanupIP(ip: string): string {
  let hasChar = false;
  let hasDot = false;
  for (const x of ip) {
    if ((x >= 'a' && x <= 'z') || (x >= 'A' && x <= 'Z') || x === '-') hasChar = true;
    if (x === '.') hasDot = true;
  }
  if (hasChar || !hasDot) return ip;
  const parts = xlSplit(ip, '.', false);
  if (parts.length !== 4) return ip;
  const out: string[] = [];
  for (const p of parts) {
    const part = strtol(p);
    if (part < 0 || part > 255) return ip;
    out.push(String(part));
  }
  return out.join('.');
}

// ---------------------------------------------------------------------------
// Controllers and outputs (xlights_networks.xml)

export interface OutputInfo {
  type: string;
  isIp: boolean;
  ip: string;
  universe: number;
  channels: number;
  start1: number; // 1-based absolute start channel (Output::_startChannel)
  // DDP only (DDPOutput.cpp:62-63): ChannelsPerPacket as_int(1440) clamped to
  // 1..1440, and KeepChannelNumbers as_int(0) != 0. 0 and false for the others.
  channelsPerPacket: number;
  keepChannelNumbers: boolean;
}

export interface ControllerInfo {
  name: string;
  type: string; // Ethernet, Serial or Null
  protocol: string;
  outputs: OutputInfo[];
  // Controller.cpp:121-122: DefaultBrightnessUnderFullControl as_int(100),
  // DefaultGammaUnderFullControl as_float(1.0).
  defaultBrightness: number;
  defaultGamma: number;
  // Controller.cpp:125-127 Vendor, Model and Variant, as
  // Controller::SearchForNewVendor (Controller.cpp:411) resolves names
  // xLights has since changed (src/core/controller-caps.ts)
  vendor: string;
  model: string;
  variant: string;
  // It runs FPP, so it can be playing a show of its own: Vendor is FPP, as
  // saved or as resolved, or it is another maker's board that runs FPP.
  runsFpp: boolean;
  // Controller.cpp:118-124: AutoSize "1" and AutoLayout (default "1"), with
  // AutoSize off when AutoLayout is. Controller::IsAutoSize also needs a
  // protocol other than Player Only.
  autoSize: boolean;
  // ControllerEthernet.cpp:72 UPS "TRUE" (an Ethernet controller only)
  universePerString: boolean;
  ip: string; // an Ethernet controller's IP as SetIP cleans it, else ''
  // Controller.cpp:100-109 and :553 IsActive: ActiveState "Active", or
  // "xLights Only" (xLights itself outputs to it), or with no ActiveState the
  // legacy Active attribute not "0". SetActive cascades it onto every output.
  active: boolean;
}

const IP_OUTPUT_TYPES = new Set(['E131', 'ZCPP', 'ArtNet', 'KINET', 'DDP', 'OPC', 'xxx Ethernet', 'Twinkly']);
const SERIAL_OUTPUT_TYPES = new Set([
  'DMX',
  'xxx Serial',
  'Pixelnet',
  'LOR',
  'LOR Optimised',
  'D-Light',
  'Renard',
  'OpenDMX',
  'Pixelnet-Open',
  'Generic Serial',
]);

// port of src-core/outputs/Output.cpp:113 Output::Create
// with the XML constructors it dispatches to: Output.cpp:78 Output::Output,
// IPOutput.cpp:39 IPOutput::IPOutput, NullOutput.cpp:19, SerialOutput.cpp:94,
// xxxEthernetOutput.cpp:96, and the channel clamps in E131Output.cpp:89,
// ArtNetOutput.cpp:59, KinetOutput.cpp:110, OPCOutput.cpp:55.
// Only what start-channel resolution needs is kept.
function createOutput(node: XmlElement): OutputInfo | undefined {
  let type = pugiStr(node, 'NetworkType', '');
  if (type.endsWith(' Ethernet') && type[0] === 'S' && type[1] === 'y') type = 'xxx Ethernet';
  const isIp = IP_OUTPUT_TYPES.has(type);
  if (!isIp && !SERIAL_OUTPUT_TYPES.has(type) && type !== 'NULL') return undefined;

  // Output::Output: MaxChannels as_llong clamped to [0, INT32_MAX]
  let channels = 0;
  if (Object.hasOwn(node.attrs, 'MaxChannels')) {
    const m = /^[ \t\n\r]*([+-]?\d+)/.exec(node.attrs.MaxChannels);
    channels = m === null ? 0 : Number(m[1]);
  }
  channels = Math.max(0, Math.min(2147483647, channels));
  if ((type === 'E131' || type === 'ArtNet' || type === 'KINET') && channels > 512) channels = 512;
  if (type === 'OPC' && channels > 65535) channels = 65535;

  let universe = 0;
  let ip = '';
  if (isIp) {
    ip = pugiStr(node, 'ComPort', '');
    universe = pugiInt(node, 'BaudRate', 1);
    if (type === 'xxx Ethernet') {
      universe = pugiInt(node, 'Id', 0);
      if (pugiInt(node, 'Port', -1) !== -1) universe = pugiInt(node, 'Port', 0);
    }
  } else if (type === 'NULL') {
    universe = pugiInt(node, 'Id', 64001);
  } else {
    universe = pugiInt(node, 'Id', 0);
  }
  let channelsPerPacket = 0;
  let keepChannelNumbers = false;
  if (type === 'DDP') {
    channelsPerPacket = Math.min(1440, Math.max(1, pugiInt(node, 'ChannelsPerPacket', 1440)));
    keepChannelNumbers = pugiInt(node, 'KeepChannelNumbers', 0) !== 0;
  }
  return { type, isIp, ip, universe, channels, start1: 0, channelsPerPacket, keepChannelNumbers };
}

// port of src-core/outputs/OutputManager.cpp:200 OutputManager::LoadImpl (the
// <Controller> branch) with src-core/outputs/Controller.cpp:371 Controller::Create,
// Controller.cpp:86 Controller::Controller, ControllerEthernet.cpp:63,
// ControllerSerial.cpp:113 and ControllerEthernet.cpp:180 SetIP (the controller's
// IP replaces each output's ComPort when it is non-empty).
function loadControllers(networks: XmlElement | undefined): { controllers: ControllerInfo[]; legacy: boolean } {
  const controllers: ControllerInfo[] = [];
  let legacy = false;
  if (networks === undefined) return { controllers, legacy };
  for (const e of networks.children) {
    if (e.name === 'network') {
      legacy = true;
      continue;
    }
    if (e.name !== 'Controller') continue;
    const type = pugiStr(e, 'Type', '');
    if (type !== 'Null' && type !== 'Ethernet' && type !== 'Serial') continue;
    const outputs: OutputInfo[] = [];
    for (const n of e.children) {
      if (n.name !== 'network') continue;
      const o = createOutput(n);
      if (o !== undefined) outputs.push(o);
    }
    // Controller.cpp:114-115: a controller with no Name attribute is named
    // from the ones loaded before it
    const name = xlTrim(pugiStr(e, 'Name', uniqueName(controllers, `${e.name}_`)));
    const protocol = type === 'Null' ? '' : pugiStr(e, 'Protocol', '');
    let ip = '';
    if (type === 'Ethernet') {
      const cip = cleanupIP(pugiStr(e, 'IP', ''));
      ip = cip;
      if (cip !== '') {
        for (const o of outputs) o.ip = cip;
      }
    } else if (type === 'Serial' && outputs.length > 0) {
      outputs[0].universe = pugiInt(e, 'Id', 64001);
    }
    const activeState = pugiStr(e, 'ActiveState', '');
    const active = activeState === '' ? pugiStr(e, 'Active', '1') !== '0' : activeState !== 'Inactive';
    // Controller.cpp:125-133: the names as saved, then SearchForNewVendor's
    // (the base class's VMVChanged it calls there does nothing)
    const savedVendor = pugiStr(e, 'Vendor', '');
    const [vendor, model, variant] = resolveControllerVendor(savedVendor, pugiStr(e, 'Model', ''), pugiStr(e, 'Variant', ''));
    controllers.push({
      name,
      type,
      protocol,
      outputs,
      defaultBrightness: pugiInt(e, 'DefaultBrightnessUnderFullControl', 100),
      defaultGamma: strtod(pugiStr(e, 'DefaultGammaUnderFullControl', '1')),
      vendor,
      model,
      variant,
      runsFpp: savedVendor === 'FPP' || runsFpp(vendor, model),
      autoSize: pugiStr(e, 'AutoSize', '0') === '1' && pugiStr(e, 'AutoLayout', '1') === '1',
      universePerString: type === 'Ethernet' && pugiStr(e, 'UPS', 'FALSE') === 'TRUE',
      ip,
      active,
    });
  }
  somethingChanged(controllers);
  return { controllers, legacy };
}

// port of src-core/outputs/OutputManager.cpp:1252 OutputManager::UniqueName
// with string_utils.h:143 AfterLast, :150 BeforeLast and
// UtilFunctions.cpp:530 ExtractInt: the prefix itself when no controller has
// that name, else "<before the last _>_<n>" from n = the number after the
// last _ (1 when there is none) up to the first name not taken.
function uniqueName(controllers: ControllerInfo[], prefix: string): string {
  if (getController(controllers, prefix) === undefined) return prefix;
  const at = prefix.lastIndexOf('_');
  let nprefix = at === -1 ? '' : prefix.substring(0, at);
  if (nprefix === '') nprefix = prefix;
  const digits = (/^[0-9]*/.exec(at === -1 ? '' : prefix.substring(at + 1)) as RegExpExecArray)[0];
  let i = digits === '' ? 1 : strtol(digits);
  let n: string;
  do {
    n = `${nprefix}_${i++}`;
  } while (getController(controllers, n) !== undefined);
  return n;
}

// The controllers of an xlights_networks.xml with their outputs' start
// channels, for sending a sequence to them (src/core/ddp.ts). A file in the
// legacy form (bare <network> elements, no <Controller>) gives none.
export function networkControllers(networks: XmlElement): ControllerInfo[] {
  return loadControllers(networks).controllers;
}

// port of src-core/outputs/OutputManager.cpp:1290 OutputManager::SomethingChanged
// with Controller.cpp:620 Controller::SetTransientData and Output.cpp:217
// Output::SetTransientData: outputs take consecutive 1-based start channels in
// file order.
function somethingChanged(controllers: ControllerInfo[]): void {
  let start = 1;
  for (const c of controllers) {
    for (const o of c.outputs) {
      o.start1 = start;
      start += o.channels;
    }
  }
}

// port of src-core/outputs/Controller.cpp:478 Controller::GetStartChannel
function controllerStartChannel(c: ControllerInfo): number {
  return c.outputs.length === 0 ? 0 : c.outputs[0].start1;
}

// port of src-core/outputs/OutputManager.cpp:816 OutputManager::GetController
function getController(controllers: ControllerInfo[], name: string): ControllerInfo | undefined {
  const n = xlTrim(name);
  return controllers.find((c) => c.name === n);
}

// Whether the layout's networks hold a controller of this name, as
// OutputManager::GetController (OutputManager.cpp:816) finds one.
export function hasController(layout: Pick<Layout, 'controllerNames'>, name: string): boolean {
  const n = xlTrim(name);
  return layout.controllerNames.includes(n);
}

// port of src-core/outputs/OutputManager.cpp:833 OutputManager::GetController(absoluteChannel)
// with Controller.cpp:478 GetStartChannel / :485 GetEndChannel and Output.h:173
// GetEndChannel: the first controller whose channels, first output's start to
// last output's end, hold the 1-based channel. A controller with no outputs
// spans 0..0 and holds none.
function controllerForChannel(controllers: ControllerInfo[], channel1: number): ControllerInfo | undefined {
  for (const c of controllers) {
    if (c.outputs.length === 0) continue;
    const last = c.outputs[c.outputs.length - 1];
    if (channel1 >= c.outputs[0].start1 && channel1 <= last.start1 + last.channels - 1) return c;
  }
  return undefined;
}

// The brightness and gamma each model's controller applies to it, for the
// cinematic look (src/core/controller-output.ts). Every built model takes
// part, drawn or not, since the per-port rules look at the port's other
// models. The controller is the one the start channel lands on; a model whose
// start channel could not be computed is on none.
function controllerOutputs(recs: readonly ModelRec[], controllers: ControllerInfo[]): Map<ModelRec, ControllerOutput> {
  const defaults = new Map<ControllerInfo, ControllerDefaults>();
  const wired: WiredModel[] = [];
  const order: ModelRec[] = [];
  const seen = new Set<ModelRec>();
  for (const m of recs) {
    if (m.built === undefined || seen.has(m)) continue;
    seen.add(m);
    const ctrl = m.couldCompute ? controllerForChannel(controllers, m.given1) : undefined;
    let d: ControllerDefaults | undefined;
    if (ctrl !== undefined) {
      d = defaults.get(ctrl);
      if (d === undefined) {
        d = { name: ctrl.name, brightness: ctrl.defaultBrightness, gamma: ctrl.defaultGamma, vendor: ctrl.vendor };
        defaults.set(ctrl, d);
      }
    }
    // port of src-core/controllers/ControllerUploadData.cpp:77 (the whole-model
    // UDControllerPortModel): _startChannel + GetChanCount() - 1, where
    // _startChannel is StartChannel's own value, not a string's
    wired.push({ connection: m.connection, start1: m.given1, end1: m.given1 + chanCount(m) - 1, controller: d });
    order.push(m);
  }
  const resolved = resolveWiredOutputs(wired);
  return new Map(order.map((m, i) => [m, resolved[i]]));
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:301
// DeserializeControllerConnection (Brightness with its legacy lowercase
// fallback, ReadIntAttrWithLegacyFallback; gamma as_float) and the
// BRIGHTNESS_ACTIVE / GAMMA_ACTIVE flags, set only when the attribute is
// present. Port, Protocol and SmartRemote, and the other settings whose
// presence splits a Falcon virtual string (src/core/controller-output.ts), are
// read the same way. Every <ControllerConnection> child is read in turn, so the
// last one wins.
function readControllerConnection(el: XmlElement): ModelConnection {
  let out: ModelConnection = { port: 0, protocol: '', smartRemote: 0 };
  for (const cc of el.children) {
    if (cc.name !== 'ControllerConnection') continue;
    const has = (name: string): boolean => Object.hasOwn(cc.attrs, name);
    // SetCtrlPort ignores -999 and keeps the port the connection has
    // (ControllerConnection.cpp:104), 0 to start with
    const port = pugiInt(cc, 'Port', 0);
    // SetDMXChannel keeps what the connection has (1 to start with) for a channel under 1
    const channel = pugiInt(cc, 'channel', 1);
    const keptChannel = out.dmxChannel ?? 1;
    out = {
      port: port === -999 ? out.port : port,
      protocol: pugiStr(cc, 'Protocol', ''),
      smartRemote: pugiInt(cc, 'SmartRemote', 0),
      dmxChannel: channel > 0 ? channel : keptChannel,
      srMaxCascade: pugiInt(cc, 'SRMaxCascade', 1),
      lorPortPixels: pugiInt(cc, 'LORPortPixels', 170),
    };
    if (has('Brightness')) out.brightness = pugiInt(cc, 'Brightness', 100);
    else if (has('brightness')) out.brightness = pugiInt(cc, 'brightness', 100);
    if (has('gamma')) out.gamma = strtod(cc.attrs.gamma);
    if (has('nullNodes')) out.startNulls = pugiInt(cc, 'nullNodes', 0);
    if (has('endNullNodes')) out.endNulls = pugiInt(cc, 'endNullNodes', 0);
    if (has('Reverse')) out.reverse = pugiInt(cc, 'Reverse', 0);
    else if (has('reverse')) out.reverse = pugiInt(cc, 'reverse', 0);
    if (has('colorOrder')) out.colourOrder = pugiStr(cc, 'colorOrder', 'RGB');
    if (has('groupCount')) out.groupCount = pugiInt(cc, 'groupCount', 1);
    if (has('ZigZag')) out.zigZag = pugiInt(cc, 'ZigZag', 0);
    else if (has('zigZag')) out.zigZag = pugiInt(cc, 'zigZag', 0);
  }
  return out;
}

// port of src-core/outputs/OutputManager.cpp:1046 OutputManager::GetAbsoluteChannel
// with OutputManager.cpp:927 GetAllOutputs(ip). universe and startChannel are
// 0-based; the result is a 1-based channel, or -1 when no output matches.
function getAbsoluteChannel(controllers: ControllerInfo[], ip: string, universe: number, startChannel: number): number {
  for (const c of controllers) {
    for (const o of c.outputs) {
      if (ip !== '' && !(o.isIp && (o.ip === ip || o.ip === ''))) continue;
      if (universe + 1 === o.universe && (ip === '' || ip === o.ip)) {
        return o.start1 + startChannel;
      }
    }
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Models

interface ModelRec {
  name: string;
  el: XmlElement;
  displayAs: string;
  layoutGroup: string;
  controllerName: string;
  modelStartChannel: string;
  subModels: Map<string, SubModelDef>;
  own?: OwnStarts;
  strings: ModelStrings;
  built?: BuiltModel;
  nodeChannels: number; // the channels each node of built reads (GetChanCount of its class)
  failure?: string;
  // The failure is one xLights has too (an empty or unknown DisplayAs, which
  // XmlDeserializingModelFactory::Deserialize throws on), so xLights does
  // not load the model either. Any other failed model is one xLights has.
  notInXlights?: true;
  // Model::CouldComputeStartChannel, and the 1-based result of
  // Model::GetNumberFromChannelString for StartChannel.
  couldCompute: boolean;
  given1: number;
  // The 1-based channel the nodes' offsets count from: given1, or with
  // strings on start channels of their own the lowest string start in use.
  start1: number;
  connection: ModelConnection;
  // Model::GetModelChain: '' (the start of a port) or ">Name", as
  // Model::SetModelChain keeps it. ReworkStartChannel reads and sets it.
  modelChain: string;
  ends?: Ends;
}

// The first and last channels (0-based, as Model::GetFirstChannel and
// Model::GetLastChannel give them) of a model's nodes, or of those a submodel
// of it holds, with the model at a place: its start1, or OwnStarts.at (endsOf).
interface Ends {
  at: number | number[];
  first: number;
  last: number;
}

// What the builder said of the model's strings (BuildContext.stringStarts), or
// one string that starts with the model.
interface ModelStrings extends StringCounts {
  starts: number[];
}

// The strings of a model with Advanced="1", each with a start channel of its
// own. Those are absolute channels only the whole show resolves, and they
// change with it, so updateChannels works out where the strings start each
// time (placeStrings), and placeNodes moves the nodes there.
interface OwnStarts {
  // The String<n> values Model::SetStringStartChannels resolves, for the first
  // strings; none once ReworkStartChannel has cleared them.
  refs: string[];
  // Where every string starts without one, from StartChannel's.
  starts: number[];
  // Each node's string, and its channel from the start of that string.
  strings: number[];
  offsets: number[];
  // Where each string starts now (stringStartChan), and where its nodes count
  // from, then StartChannel's number: a new array each time one moves. The
  // nodes are there once it is the one in placed.
  given: number[];
  at: number[];
  placed?: number[];
  // The refs that gave no channel, with the one xLights falls back on.
  fallbacks: string[];
}

// The strings' starts a builder gets (BuildContext.stringStarts) are this far
// apart: farther than any two nodes of a string, so a node's channel tells its
// string, and little enough for a float64 to hold every string's exactly.
const STRING_STRIDE = 2 ** 32;

// The start channels of the strings of a model that is built.
function ownStarts(el: XmlElement, { nodes }: BuiltModel, { starts, own }: ModelStrings): OwnStarts {
  const refs = starts.slice(0, Math.max(0, own ?? commonIndivStartChannelCount(el))).map((_, i) => pugiStr(el, `String${i + 1}`, ''));
  const strings = nodes.map((n) => Math.round(n.offset / STRING_STRIDE));
  return { refs, starts, strings, offsets: nodes.map((n, i) => n.offset - strings[i] * STRING_STRIDE), given: [], at: [], fallbacks: [] };
}

// Whether a start channel names an output or a controller, which a legacy
// networks file has only once xLights converted it. The forms that name a
// model (>, @, <) need neither.
function namesOutput(start: string): boolean {
  return start.includes(':') && chainTarget(start) === undefined;
}
const NEEDS_CONVERSION = 'needs the legacy networks conversion (OutputManager::ConvertModelStartChannels), which is not ported';

// port of src-core/models/Model.cpp:4590 Model::SetModelChain (the value kept)
function normalizeModelChain(chain: string): string {
  let mc = chain;
  if (mc !== '' && mc !== 'Beginning' && !mc.startsWith('>')) mc = `>${mc}`;
  if (mc === 'Beginning' || mc === '>') mc = '';
  return mc;
}

// A <subModel> as XmlSerialize::ParseSubModelNode reads it: the parts that
// decide which of its parent's nodes it holds.
// port of src-core/XmlSerializer/XmlSerializeFunctions.cpp:360 ParseSubModelNode
interface SubModelDef {
  ranges: boolean; // type="ranges" (the default); otherwise a subbuffer
  keepXY: boolean; // bufferstyle="Keep XY"
  lines: string[]; // line0, line1, ... until the first missing one
  held?: [number, number][]; // subModelNodes, once it is asked for
  ends?: Ends;
}

function readSubModel(el: XmlElement): SubModelDef {
  const lines: string[] = [];
  for (let i = 0; Object.hasOwn(el.attrs, `line${i}`); i++) lines.push(el.attrs[`line${i}`]);
  return {
    ranges: pugiStr(el, 'type', 'ranges') === 'ranges',
    keepXY: pugiStr(el, 'bufferstyle', 'Default') === 'Keep XY',
    lines,
  };
}

// The parent node indices a range submodel of the Default or Stacked Strands
// buffer style holds, as runs from a first to a last one, ascending and apart:
// what SubModel::Setup clones.
// port of src-core/models/SubModel.cpp:366 getRange and
// src-core/models/SubModel.cpp:418 SubModel::initDefaultBuffer
function subModelNodes(sm: SubModelDef, parentNodes: number): [number, number][] {
  const parts: [number, number][] = [];
  const getRange = (a: string): [number, number] => {
    const pos = a.indexOf('-');
    if (pos !== -1) return [strtol(a.substring(0, pos)), strtol(a.substring(pos + 1))];
    const i = strtol(a);
    return [i, i];
  };
  for (const line of sm.lines) {
    for (const valstr of xlSplit(line, ',', false)) {
      let [start, end] = getRange(valstr);
      if (start === 0) continue;
      start--;
      end--;
      // xLights walks start to end either way round and keeps the indices
      // under the parent's node count; the set is the same from just the
      // part inside the parent.
      const lo = Math.max(0, Math.min(start, end));
      const hi = Math.min(parentNodes - 1, Math.max(start, end));
      if (lo <= hi) parts.push([lo, hi]);
    }
  }
  // Each index is held once, however many ranges have it: 1-2000000000 a
  // thousand times over costs the parent's size, not a thousand walks of it.
  parts.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if (last !== undefined && part[0] <= last[1] + 1) last[1] = Math.max(last[1], part[1]);
    else out.push(part);
  }
  return out;
}

// The LayoutModel fields read straight from the <model> element.
type ModelProps = Omit<LayoutModel, 'startChannel' | 'built' | 'name' | 'xlId' | 'displayAs' | 'layoutGroup' | 'element' | 'output'>;

interface GroupRec {
  name: string;
  layoutGroup: string;
  members: string[];
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:200
// XmlDeserializingModelFactory::Deserialize (the DisplayAs dispatch only).
// Returns the XmlNodeKeys type the factory would build, or undefined for an
// unknown type. Builders are looked up by the DisplayAs as written first, then
// by this key (so "Tree 360" finds a "Tree" builder).
function factoryType(type: string): string | undefined {
  const exact = [
    'Arches',
    'Candy Canes',
    'Channel Block',
    'Circle',
    'Cube',
    'Custom',
    'DmxMovingHead',
    'DmxMovingHeadAdv',
    'DmxFloodArea',
    'DmxFloodlight',
    'DmxGeneral',
    'DmxServo',
  ];
  if (exact.includes(type)) return type;
  if (type === 'DmxServo3d' || type === 'DmxServo3Axis') return 'DmxServo3d';
  if (type === 'DmxSkull' || type === 'Icicles' || type === 'Image' || type === 'Label') return type;
  if (type.includes('Matrix')) return 'Matrix';
  if (type === 'ModelGroup') return 'ModelGroup';
  if (type.includes('MultiPoint')) return 'MultiPoint';
  if (['Single Line', 'Poly Line', 'Sphere', 'Spinner', 'Star'].includes(type)) return type;
  if (type.includes('Tree')) return 'Tree';
  if (type === 'Window Frame' || type === 'Wreath') return type;
  return undefined;
}

function builderFor(builders: Record<string, ModelBuilder>, displayAs: string, key: string): ModelBuilder | undefined {
  if (Object.hasOwn(builders, displayAs)) return builders[displayAs];
  if (Object.hasOwn(builders, key)) return builders[key];
  return undefined;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:177 MigrateLegacyDmx,
// which XmlDeserializingModelFactory::Deserialize runs before anything reads
// the type: before the 2020 DMX split every DMX fixture was DisplayAs "DMX"
// with the real type in DmxStyle. The model is that type from then on. Its
// flat motor attributes, migrated by MigrateFlatDmxMotors there, are read by
// buildDmxMovingHead (src/core/dmx/movinghead.ts readMotors). A
// DmxMovingHead3D (:158 MigrateDmxMovingHead3D, folded into the Moving Head
// Adv after 2024.05) is a DmxMovingHeadAdv; buildDmxMovingHeadAdv
// (src/core/geometry/dmx.ts) reads the element's own DisplayAs to make the
// rest of that migration's changes.
function migrateLegacyDisplayAs(el: XmlElement, displayAs: string): string {
  if (displayAs === 'DmxMovingHead3D') return 'DmxMovingHeadAdv';
  if (displayAs !== 'DMX') return displayAs;
  const style = pugiStr(el, 'DmxStyle', '');
  if (style === 'Flood Light') return 'DmxFloodlight';
  if (style === 'Skulltronix Skull') return 'DmxSkull';
  return 'DmxMovingHead';
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:601
// XmlDeserializingModelFactory::DeserializeSuperStrings
function readSuperStrings(el: XmlElement): string[] {
  const out: string[] = [];
  for (let index = 0; Object.hasOwn(el.attrs, `SuperStringColour${index}`); index++) {
    out.push(el.attrs[`SuperStringColour${index}`]);
  }
  return out;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:354
// DeserializeCommonModelAttributes (the ModelBrightness block) with
// XmlDeserializingModelFactory.cpp:430 DeserializeCommonModelChildElements and
// XmlDeserializingModelFactory.cpp:514 DeserializeDimmingCurve.
// ModelBrightness is applied first, while the model has no curve; every
// <dimmingCurve> child then replaces the curve, and one with no entries clears it.
function readDimming(el: XmlElement): { dimmingCurve?: XmlElement; modelBrightness?: number } {
  let hasChild = false;
  let curve: XmlElement | undefined;
  for (const c of el.children) {
    if (c.name === 'dimmingCurve') {
      hasChild = true;
      curve = c.children.length > 0 ? c : undefined;
    }
  }
  if (hasChild) return curve === undefined ? {} : { dimmingCurve: curve };
  if (Object.hasOwn(el.attrs, 'ModelBrightness')) {
    let mb = el.attrs.ModelBrightness;
    if (mb === '') mb = '0';
    const b = strtol(mb);
    if (b !== 0) return { modelBrightness: b };
  }
  return {};
}

// A node's 0-based channel is m.start1 - 1 + offset (xLights ActChan). A
// MultiPoint with Dir="R" counts down from its start, so near channel 1 some
// nodes fall below 0. xLights keeps ActChan as uint32_t (Node.h:176): those
// nodes wrap to just under 0x100000000, and the functions below follow what
// that does to each of them.

// Kept while the model stays where it is, as any number can chain to one.
// port of src-core/models/Model.cpp:1650 Model::GetFirstChannel, as an int:
// the minimum is unsigned, so a wrapped node never wins; no nodes gives
// 0xFFFFFFFF, which is -1 where GetNumberFromChannelString reads it.
// port of src-core/models/Model.cpp:1633 Model::GetLastChannel, as uint32_t:
// no nodes gives 0, and a node at 0xFFFFFFFF the count of all the channels.
// port of src-core/models/SubModel.cpp:581 SubModel::Setup (ranges): it clones
// the parent's nodes each time the parent's channels are updated, so a
// submodel's channels are its nodes' in the parent. When that has not run yet
// in this pass (a parent chained to a model later in name order), xLights
// still has the channels the parent kept from the pass before, or in the
// first from the load (loadModels).
function endsOf(r: Resolver, m: ModelRec, sub?: SubModelDef): Ends {
  const of = sub ?? m;
  const at = m.own?.at ?? m.start1;
  if (of.ends?.at === at) return of.ends;
  const nodes = m.built?.nodes ?? [];
  if (placeNodes(m)) r.work += nodes.length * 10;
  let held: [number, number][] = [[0, nodes.length - 1]];
  // port of src-core/models/SubModel.cpp:385 initRangeXY (ModelStartChannel from the unset _startChannel)
  if (sub !== undefined) held = sub.held ??= sub.ranges && !sub.keepXY ? subModelNodes(sub, nodes.length) : [];
  let first = 0xffffffff;
  let last = 0;
  let count = 0;
  let wrapped = false;
  for (const [from, to] of held) {
    count += to - from + 1;
    for (let i = from; i <= to; i++) {
      const actChan = nodeChannel(m.start1 - 1, nodes[i]) >>> 0;
      if (actChan === 0xffffffff) wrapped = true;
      first = Math.min(first, actChan);
      last = Math.max(last, (actChan + m.nodeChannels - 1) >>> 0);
    }
  }
  if (wrapped) last = (count * m.nodeChannels - 1) >>> 0;
  r.work += count;
  of.ends = { at, first: first | 0, last };
  return of.ends;
}

// port of src-core/models/Model.cpp:2576 Model::GetChanCount: the span of the
// nodes' channels in signed ints, so no node wraps; no nodes gives 0. An
// absolute node counts at its own channel, as its ActChan does in xLights.
function chanCount(m: ModelRec): number {
  placeNodes(m);
  const built = m.built;
  if (built === undefined || built.nodes.length === 0) return 0;
  const base = m.start1 - 1;
  let min = 999999999;
  let max = -m.nodeChannels;
  for (const n of built.nodes) {
    const actChan = nodeChannel(base, n);
    if (actChan < min) min = actChan;
    if (actChan > max) max = actChan;
  }
  return max + m.nodeChannels - min;
}

type Lookup = { kind: 'model'; rec: ModelRec } | { kind: 'submodel'; parent: ModelRec; sub: SubModelDef } | undefined;

// port of src-core/models/ModelManager.cpp:257 ModelManager::GetModel
// (models only; groups are looked up separately).
function getModel(models: Map<string, ModelRec>, name: string): Lookup {
  const rec = models.get(name) ?? models.get(xlTrim(name));
  if (rec !== undefined) return { kind: 'model', rec };
  const pos = name.indexOf('/');
  if (pos !== -1) {
    const parent = getModel(models, xlTrim(name.substring(0, pos)));
    const sub = parent !== undefined && parent.kind === 'model' ? parent.rec.subModels.get(xlTrim(name.substring(pos + 1))) : undefined;
    if (parent !== undefined && parent.kind === 'model' && sub !== undefined) {
      return { kind: 'submodel', parent: parent.rec, sub };
    }
  }
  return undefined;
}

// A submodel's CouldComputeStartChannel, which comes from the number its first
// node's channel gives (Model::UpdateChannels on "<first channel + 1>"): false
// with no nodes. A Keep XY submodel writes that number before
// CalcRangeXYBufferSize finds its first channel, so it is always "0" and the
// submodel never computes. A subbuffer submodel needs the parent's buffer
// coordinates, which the builders do not keep; it never computes, and
// settleStartChannels skips what depends on it.
function subModelComputes(r: Resolver, parent: ModelRec, sub: SubModelDef): boolean {
  return ((endsOf(r, parent, sub).first + 1) | 0) >= 1;
}

interface Resolver {
  models: Map<string, ModelRec>;
  controllers: ControllerInfo[];
  // The models in xLights' ModelManager, where a model goes once it has its
  // channels as the layout loads (loadModels); a name finds no other.
  loaded: Set<ModelRec>;
  work: number; // what working the channels out has cost, in nodes looked at
  cut?: true; // a model lost a turn as that was past MAX_WORK
}

// The model a name finds, or the one whose submodel it finds.
function modelOf(found: Lookup): ModelRec | undefined {
  return found?.kind === 'submodel' ? found.parent : found?.rec;
}

// The start channels a model has: StartChannel, then its strings' own.
function startRefs(m: ModelRec): string[] {
  return [m.modelStartChannel, ...(m.own?.refs ?? [])];
}

// The channels each model gets as the layout loads, which matter where
// RecalcStartChannels starts from the ones a model has already: a start
// channel that names the model itself or a submodel of its own, or a submodel
// whose parent comes later in the pass. xLights loads the models on several
// threads (ModelManager.cpp:524), so what one that names another gets there
// is down to the order they finish in; the viewer takes each after those it
// names. None finds itself, or one in a circle with it that is not loaded yet.
// A stack, not a recursion: a layout can hold any number in a row.
function loadModels(r: Resolver, live: readonly ModelRec[]): void {
  const seen = new Set<ModelRec>();
  const stack = live.toReversed();
  while (stack.length > 0) {
    const m = stack[stack.length - 1];
    if (seen.has(m)) {
      stack.pop();
      if (!r.loaded.has(m)) updateChannels(r, m);
      r.loaded.add(m);
      continue;
    }
    seen.add(m);
    for (const ref of startRefs(m)) {
      const dep = modelOf(getModel(r.models, chainTarget(ref) ?? ''));
      if (dep !== undefined && dep.failure === undefined && !seen.has(dep)) stack.push(dep);
    }
  }
}

// The model a chained start channel ("@M:n", ">M:n", "<M:n") refers to, parsed
// the way GetNumberFromChannelString parses it.
function chainTarget(str: string): string | undefined {
  const sc = xlTrim(str);
  const colon = sc.indexOf(':');
  if (colon === -1) return undefined;
  const start = sc.substring(0, colon);
  const c0 = start.charAt(0);
  if (c0 !== '@' && c0 !== '<' && c0 !== '>') return undefined;
  return xlTrim(start.substring(1));
}

// port of src-core/models/Model.cpp:910 Model::GetNumberFromChannelString
// Returns the 1-based channel and whether it could be computed.
function getNumberFromChannelString(r: Resolver, self: ModelRec, str: string): { value: number; valid: boolean } {
  let sc = xlTrim(str);
  let valid = true;
  const colon = sc.indexOf(':');
  if (colon !== -1) {
    let start = sc.substring(0, colon);
    sc = sc.substring(colon + 1);
    const c0 = start.charAt(0);
    if (c0 === '@' || c0 === '<' || c0 === '>') {
      const returnChannel = strtol(sc);
      const chain = c0 === '>';
      const fromStart = c0 === '@';
      start = xlTrim(start.substring(1));
      if (start === self.name && !self.couldCompute) {
        valid = false;
      } else {
        const found = getModel(r.models, start);
        const m = modelOf(found);
        const sub = found?.kind === 'submodel' ? found.sub : undefined;
        // A submodel's own controller name is never set, whatever its parent's is.
        if (m !== undefined && r.loaded.has(m) && (sub !== undefined ? subModelComputes(r, m, sub) : m.couldCompute && (!chain || m.controllerName !== NO_CONTROLLER))) {
          const { first, last } = endsOf(r, m, sub);
          // unsigned GetLastChannel() plus an int, stored in an int
          let res = (fromStart ? first + returnChannel : last + returnChannel + 1) | 0;
          if (res < 1) {
            valid = false;
            res = 1;
          }
          return { value: res, valid };
        }
        valid = false;
      }
    } else if (c0 === '!' || c0 === '#') {
      let res = 0;
      if (c0 === '!') {
        const c = sc.includes(':') ? undefined : getController(r.controllers, xlTrim(start.substring(1)));
        if (c !== undefined && c.protocol !== OUTPUT_PLAYER_ONLY) res = controllerStartChannel(c) - 1 + strtol(sc);
      } else {
        // [ip, ]universe, channel: split from the untrimmed string's second character, as xLights does
        const cs = xlSplit(str.substring(1), ':', false);
        const n = cs.length;
        if (n === 2 || n === 3) res = getAbsoluteChannel(r.controllers, n === 3 ? xlTrim(cs[0]) : '', strtol(cs[n - 2]) - 1, strtol(cs[n - 1]) - 1);
      }
      return { value: Math.max(1, res), valid: res >= 1 };
    }
  }
  let returnChannel = strtol(sc);
  if (returnChannel < 1) {
    valid = false;
    returnChannel = 1;
  }
  return { value: returnChannel, valid };
}

// port of src-core/models/Model.cpp:1085 Model::UpdateChannels (the start
// channel part; the builder already laid the nodes out from channel 0).
// Returns whether the model moved.
function updateChannels(r: Resolver, m: ModelRec): boolean {
  r.work += TURN_WORK;
  m.couldCompute = false;
  const { value, valid } = getNumberFromChannelString(r, m, m.modelStartChannel);
  m.couldCompute = valid;
  m.given1 = value;
  if (m.own !== undefined) return placeStrings(r, m, m.own);
  const moved = m.start1 !== value;
  m.start1 = value;
  return moved;
}

// A string with a start channel of its own starts there, and one whose own
// gives no channel leaves the model's uncomputed, whatever StartChannel gave;
// the other strings count from StartChannel. All are resolved before a node
// moves, as one can start from the model's own nodes, which xLights lays out
// again only after this.
// port of src-core/models/Model.cpp:1375 Model::SetStringStartChannels
function placeStrings(r: Resolver, m: ModelRec, own: OwnStarts): boolean {
  r.work += own.refs.length * TURN_WORK;
  own.fallbacks = [];
  let from = m.given1;
  const starts = own.starts.map((offset, i) => {
    if (i >= own.refs.length) return from + offset;
    const { value, valid } = getNumberFromChannelString(r, m, own.refs[i]);
    if (!valid) {
      m.couldCompute = false;
      own.fallbacks.push(`String${i + 1}="${own.refs[i]}" (channel ${value})`);
    }
    if (i === 0 && m.strings.fromFirst) from = value;
    return value;
  });
  own.given = starts.slice();
  if (m.strings.step) starts.fill(starts.reduce((a, b) => Math.min(a, b), Infinity));
  starts.push(m.given1); // where a model with no strings is
  if (starts.every((s, i) => s === own.at[i])) return false;
  own.at = starts;
  return true;
}

// Moves a model's nodes to where its strings start, which nothing needs before
// it reads them: a string can start in another place at every turn. Returns
// whether they were elsewhere. A Tree's exportStrand makes every node absolute,
// and moves with the strings all the same.
function placeNodes(m: ModelRec): boolean {
  const { own, built } = m;
  if (own === undefined || built === undefined || own.placed === own.at) return false;
  const { at, strings, offsets } = own;
  const { exportStrand } = built;
  own.placed = at;
  let low = Infinity;
  const moves = (n: BuiltNode): boolean => n.absolute !== true || exportStrand !== undefined;
  built.nodes.forEach((n, i) => {
    if (moves(n)) low = Math.min(low, at[strings[i]]);
  });
  m.start1 = low === Infinity ? at[0] : low;
  built.nodes.forEach((n, i) => {
    if (moves(n)) n.offset = at[strings[i]] - m.start1 + offsets[i];
  });
  if (exportStrand !== undefined) countFromStrand(built.nodes, exportStrand);
  built.channelCount = channelSpan(built.nodes, m.nodeChannels);
  return true;
}

// Every string counts from StartChannel at the next updateChannels.
// port of src-core/models/Model.cpp:257 Model::ClearIndividualStartChannels
function clearOwnStarts(m: ModelRec): void {
  if (m.own !== undefined) m.own.refs = [];
}

// How much work the channels may take, in nodes looked at, and what one start
// channel to resolve counts as. A file made for it, with 40,000 strings that
// each follow another model of one chain of 2,000, took 48 s. Past this the
// models with strings like that have one turn a pass and the last one every
// model gets, and the layout a note.
const MAX_WORK = 200_000_000;
const TURN_WORK = 50;

// A heap of numbers in an array, the lowest first.
function heapPush(heap: number[], v: number): void {
  let i = heap.push(v) - 1;
  for (let up = (i - 1) >> 1; i > 0 && heap[up] > v; up = (i - 1) >> 1) {
    heap[i] = heap[up];
    i = up;
  }
  heap[i] = v;
}

function heapPop(heap: number[]): number {
  const v = heap.pop() as number;
  if (heap.length === 0) return v;
  const top = heap[0];
  let i = 0;
  for (let c = 1; c < heap.length; c = 2 * i + 1) {
    if (heap[c + 1] < heap[c]) c++;
    if (heap[c] >= v) break;
    heap[i] = heap[c];
    i = c;
  }
  heap[i] = v;
  return top;
}

// port of src-core/models/ModelManager.cpp:894 ModelManager::RecalcStartChannels
// Models a builder could not build do not exist, as in xLights where a model
// that throws while loading is left out of the ModelManager; they are never
// computed.
function recalcStartChannels(r: Resolver, ordered: ModelRec[]): void {
  const modelsDone = new Set<string>();
  const modelsOnNoController = new Set<string>();
  const dependsOn = new Map<ModelRec, string>();
  const followers = new Map<string, number[]>(); // their places in ordered
  for (const m of ordered) m.couldCompute = false;

  // first go through all models whose start channels are not dependent on other models
  for (const [at, m] of ordered.entries()) {
    if (m.failure !== undefined) continue;
    if (m.controllerName === NO_CONTROLLER) modelsOnNoController.add(m.name);
    const t = xlTrim(m.modelStartChannel);
    if (t[0] !== '>' && t[0] !== '@') {
      modelsDone.add(m.name);
      updateChannels(r, m);
      continue;
    }
    const name = xlTrim(t.substring(1).split(':')[0]);
    dependsOn.set(m, name);
    for (const n of new Set([name, ...(m.own?.refs ?? []).map((ref) => modelOf(getModel(r.models, chainTarget(ref) ?? ''))?.name)])) {
      if (n === undefined) continue;
      const list = followers.get(n);
      if (list === undefined) followers.set(n, [at]);
      else list.push(at);
    }
  }

  // now go through all undone models that depend on something. xLights goes
  // round them in name order until a round computes none, which takes as many
  // rounds as a chain is long when the names run against it. Here a round
  // takes only the models that name one which moved or was computed since their
  // last turn, whichever of their start channels names it; the others would
  // come out as they did. A model later in the names than the one it follows
  // has its turn in the same round, an earlier one in the next.
  // xLights follows no model that is on No Controller here, and none chained
  // to one with >. The second kind is not followed itself, so it is never
  // done, and only the first needs checking for.
  const due: number[] = []; // a heap of round * ordered.length + place
  const lastDue: number[] = [];
  const follow = (name: string, now: number): void => {
    for (const at of followers.get(name) ?? []) {
      let turn = now - (now % ordered.length) + at;
      if (turn <= now) turn += ordered.length;
      if (lastDue[at] !== turn) heapPush(due, turn);
      lastDue[at] = turn;
    }
  };
  for (const name of modelsDone) follow(name, -1); // all in the first round, 0
  let worked = -1; // the last round that computed one
  while (due.length > 0) {
    const turn = heapPop(due);
    const at = turn % ordered.length;
    const round = (turn - at) / ordered.length;
    if (round > worked + 1) break;
    const m = ordered[at];
    const on = dependsOn.get(m) as string;
    if (m.couldCompute || !modelsDone.has(on) || modelsOnNoController.has(on)) continue;
    const again = modelsDone.has(m.name);
    if (again && m.own !== undefined && r.work > MAX_WORK) {
      r.cut = true;
      continue;
    }
    modelsDone.add(m.name);
    const moved = updateChannels(r, m);
    if (m.couldCompute) worked = round;
    if (moved || m.couldCompute || !again) follow(m.name, turn);
  }

  // now process anything unprocessed
  for (const m of dependsOn.keys()) if (!m.couldCompute) updateChannels(r, m);
}

// ---------------------------------------------------------------------------
// ModelManager::ReworkStartChannel

const E131_OUTPUT = 'E131'; // Output.h:30
const ARTNET_OUTPUT = 'ArtNet'; // Output.h:33
// the Ethernet protocols whose outputs ControllerEthernet::SetChannelSize can add
const SIZED_OUTPUTS = new Set(['E131', 'ArtNet', 'KINET', 'xxx Ethernet', 'OPC']);
// the Ethernet protocols that keep one output of any size (SetChannelSize)
const ONE_OUTPUT = new Set(['ZCPP', 'DDP', 'Twinkly']);

// fmt::format("{:02d}")
function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

// port of src-core/models/ControllerConnection.cpp:267 GetSortableSmartRemote:
// a remote that cascades over one port sorts after the ones that span several
function sortableSmartRemote(m: ModelRec): number {
  const sr = m.connection.smartRemote;
  return (m.connection.srMaxCascade ?? 1) === 1 ? sr + 200 : sr;
}

// port of src-core/models/ModelManager.cpp:1447 ModelHasNoDependencyOnNoController
// with ModelManager::GetModel (:257), which finds a submodel too. A submodel
// has no controller name; its CouldComputeStartChannel is subModelComputes',
// and its own start channel is a number, so the chain ends there. xLights
// recurses down the chain for every model; here a loop follows it, and known
// keeps the answer, which is the same for every model passed on the way (false
// for all of a chain that runs in a circle).
function hasNoDependencyOnNoController(r: Resolver, from: ModelRec, known: Map<ModelRec, boolean>): boolean {
  const passed: ModelRec[] = [];
  let answer: boolean | undefined;
  for (let m = from; answer === undefined; ) {
    answer = known.get(m);
    if (answer !== undefined) break;
    known.set(m, false); // met again on this walk: a circle
    passed.push(m);
    const sc = m.modelStartChannel;
    const chained = sc !== '' && (sc[0] === '>' || sc[0] === '@');
    const colon = sc.indexOf(':');
    const found = chained ? getModel(r.models, colon === -1 ? sc.substring(1) : sc.substring(1, colon)) : undefined;
    if (!m.couldCompute) answer = false;
    else if (found === undefined) answer = true;
    else if (found.kind === 'submodel') answer = subModelComputes(r, found.parent, found.sub);
    else if (found.rec.controllerName === NO_CONTROLLER) answer = false;
    else m = found.rec;
  }
  for (const m of passed) known.set(m, answer);
  return answer;
}

// The strings a model takes on its controller, each made of ts of its own (the
// smart remote's), with where its own start.
// port of src-core/models/Model.cpp:393 Model::GetNumPhysicalStrings, which
// Cube, Custom, MultiPoint and Poly Line repeat
function wiredStrings(m: ModelRec): { ts: number; starts: number[]; wired: number; count: number; channels: number } {
  const ts = Math.max(1, readSmartTs(m.el));
  const starts = m.own?.given ?? m.strings.starts;
  const { wired = starts.length } = m.strings;
  return { ts, starts, wired, count: Math.trunc(wired / ts) || 1, channels: chanCount(m) };
}

// The channels a model takes on a serial port. On a LOR Enhanced one a unit ID
// has 170 pixels and a port one or two unit IDs. Every string after the first
// begins on the port after the one the last string ended on, so the model runs
// to the last pixel of the last string that has any.
// port of src-core/models/Model.cpp:4561 Model::GetSerialChannelSpan
// with src-core/models/Model.cpp:4526 GetLOREnhancedRuns, :4573 GetStringStartChan
// and src-core/models/Pixels.h:44
function serialChannelSpan(m: ModelRec): number {
  const { ts, starts, count, channels } = wiredStrings(m);
  const { protocol, dmxChannel = 1, lorPortPixels } = m.connection;
  if (asciiLower(protocol) !== 'lor enhanced') return channels;
  const port = lorPortPixels === 340 ? 340 : 170;
  const from = (dmxChannel - 1) % 510;
  let pixel = Math.trunc(from / 3); // from the first pixel of the model's first unit
  let end = 0;
  for (let s = 0; s < count; s++) {
    if (s > 0) pixel = (Math.trunc(pixel / port) + 1) * port;
    const next = s + 1 < count ? starts[(s + 1) * ts] : starts[0] + channels;
    const pixels = Math.trunc((next - starts[s * ts] + 2) / 3);
    if (pixels > 0) {
      end = pixel + pixels;
      pixel = end - 1;
    }
  }
  return end === 0 ? channels : end * 3 - from;
}

// The nodes xLights counts on each string a model takes on its controller,
// which need not be how many are there.
// port of src-core/models/Model.cpp:1714 Model::NodesPerString(int),
// src-core/models/CustomModel.cpp:935 and :337, and
// src-core/models/WindowFrameModel.cpp:33
function nodesOnStrings(m: ModelRec): number[] {
  const { step, startNodes, nodes, nodesOn } = m.strings;
  const { ts, starts, wired, count, channels } = wiredStrings(m);
  const { nodes: built, dmx, forcedString } = m.built as BuiltModel;
  const singleNode = hasSingleNode((dmx ?? forcedString)?.stringType ?? stringTypeOr(m.el.attrs.StringType));
  const all = step ? Math.trunc(channels / (m.nodeChannels || 1)) * ts : (nodes ?? (singleNode ? 1 : built.length * ts));
  // where the strings start, if one takes every node whatever the model holds
  const from = startNodes ?? (count === 1 ? [1, built.length + 1] : undefined);
  let on = nodesOn ?? ((s: number) => nodesPerStringOf({ singleNode, smartTs: ts }, step ? wired : starts.length, built.length, s, all, from));
  if (step && wired > 1) {
    const order = [...new Set(starts)].sort((a, b) => a - b);
    const next = new Map(order.map((at, i) => [at, order[i + 1]]));
    // Down, as a string that starts past the model's end has fewer than none.
    on = (s) => Math.floor((Math.min(next.get(starts[s]) ?? Infinity, order[0] + channels) - starts[s]) / step);
  }
  return Array.from({ length: count }, (_, s) => on(s));
}

// The universes of a controller that gives every string its own, and in sizes
// the channels of each in turn: 510 at most, or for a serial port what its
// models take. xLights counts the universes first and goes over the models
// again to size them, and the two need not agree. Universes left over keep
// their size. It stops when none is left, but for a serial port, where it
// writes past the last: Infinity, as what that does is not defined.
// port of src-core/outputs/ControllerEthernet.cpp:847 and :943 (in SetChannelSize)
function universesPerString(c: ControllerInfo, caps: ReworkCaps | undefined, models: ModelRec[], sizes: number[], most: number): number {
  const serials: number[] = []; // the places in sizes that are serial ports'
  const taken = new Map<string, number>(); // the channels of a port's models
  const on = ({ connection: { port, protocol } }: ModelRec): string => `${port} ${protocol}`;
  for (const m of models) taken.set(on(m), (taken.get(on(m)) ?? 0) + chanCount(m));
  let lastPort = -1;
  let universes = 0;
  for (const m of models) {
    const { port } = m.connection;
    if (connIsSerial(m.connection)) {
      if (port === lastPort) continue;
      lastPort = port;
      universes++;
      serials.push(sizes.length);
      // MaxSerialPortChannels is 512 for every controller that needs a full universe
      sizes.push(!controllerListed(c.vendor, c.model, c.variant) ? 510 : caps?.needsFullUniverseForDMX ? 512 : taken.get(on(m)) || 1);
      continue;
    }
    const strings = nodesOnStrings(m);
    for (const nodes of strings) {
      // Fewer than no nodes (start nodes that go down) is a huge size_t, whose
      // universes come to this in an int.
      // GetChanCountPerNode is 0 for a model with no nodes.
      const channels = m.built?.nodes.length ? nodes * m.nodeChannels : 0;
      universes += channels < 0 ? -0x7f7f7f80 : Math.ceil(channels / 510);
      let left = strings.length === 1 ? chanCount(m) : channels < 0 ? Infinity : channels;
      for (; left > 0 && sizes.length <= most; left -= 510) sizes.push(Math.min(left, 510));
    }
  }
  universes = Math.max(1, universes | 0);
  return serials.includes(universes) ? Infinity : universes;
}

// port of src-core/outputs/ControllerEthernet.cpp:828 ControllerEthernet::SetChannelSize
// and src-core/outputs/Controller.cpp:750 Controller::SetChannelSize, for the
// controller sizes ReworkStartChannel asks for, with the 510 channel universe
// it passes. The outputs are left as the file has them, and the result is
// true, for a controller whose ports take more channels than a sequence can
// have here, or that would get more new outputs than room: one DMX channel
// number in the file asks for either. So are those universesPerString cannot
// tell.
function setChannelSize(c: ControllerInfo, caps: ReworkCaps | undefined, channels: number, models: ModelRec[], room: number): boolean {
  if (c.outputs.length === 0) return false;
  if (channels > MAX_CHANNELS) return true;
  if (c.type !== 'Ethernet' || ONE_OUTPUT.has(c.protocol)) {
    c.outputs[0].channels = channels;
    return false;
  }
  const supportsUps = caps?.supportsUniversePerString;
  const perString = c.universePerString && models.length > 0;
  let perUniverse = 510;
  if (!supportsUps && !perString) {
    perUniverse = c.outputs[0].channels;
    if (perUniverse <= 0) perUniverse = 510;
  }
  const sizes: number[] = [];
  const universes = perString ? universesPerString(c, caps, models, sizes, c.outputs.length + room) : Math.max(1, Math.ceil(channels / perUniverse));
  if (SIZED_OUTPUTS.has(c.protocol) && universes - c.outputs.length > room) return true;
  const front = c.outputs[0];
  if (!c.universePerString && supportsUps) c.outputs.length = 0;
  c.outputs.length = Math.min(c.outputs.length, universes);
  while (c.outputs.length < universes && SIZED_OUTPUTS.has(c.protocol)) {
    const last = c.outputs.length === 0 ? 0 : c.outputs[c.outputs.length - 1].universe;
    c.outputs.push({ ...front, channels: perUniverse, universe: last + 1, start1: 0 });
  }
  c.outputs.forEach((o, i) => (o.channels = sizes[i] ?? o.channels));
  return false;
}

// The outputs setChannelSize may add to all of a show's controllers together:
// E1.31 numbers its universes 1 to 63999.
const MAX_ADDED_OUTPUTS = 63_999;

function totalChannels(c: ControllerInfo): number {
  return c.outputs.reduce((n, o) => n + o.channels, 0);
}

// What ReworkStartChannel did, for the notes (reworkNotes).
interface Reworked {
  notes: string[]; // the start channels left as the file has them, and why
  // AutoSize controllers setChannelSize did not size, with what their ports take
  keptSize: { name: string; size: number; wanted: number }[];
  resized: { name: string; from: number; to: number }[]; // AutoSize controllers whose channel count changed
  // The controllers laid out that xLights' controller list does not have, with
  // the models on their ports.
  unlisted: { controller: ControllerInfo; models: ReadonlySet<ModelRec> }[];
}

// port of src-core/models/ModelManager.cpp:1116 ModelManager::ReworkStartChannel
// The models on a controller's ports take "!controller:channel" start
// channels in port order, chained models one after the other; an AutoSize
// controller is resized to hold them; the models on No Controller are then
// placed after everything else. Only the models and controllers it changes are
// touched, never anything the file wrote for them again: the start channels
// are resolved by the recalculation that follows.
//
// Where the viewer cannot count a port's channels as xLights does, it does not
// guess. A controller with a model on a port that the viewer could not build
// (xLights has it and counts its channels), or could not place the strings of,
// is left as the file has it: its models keep their start channels and chains,
// and it is not resized. The models on No Controller keep theirs when the
// controllers are not known (no networks file, or one in the legacy form),
// when a controller was left alone, or when a model could not be built, since
// the last channel in use is then not known. A controller setChannelSize does
// not size keeps the size the file gives it. Each case adds a note.
// unknownControllers: why the controllers are not known; undefined when they are.
function reworkStartChannel(r: Resolver, ordered: ModelRec[], unknownControllers: string | undefined): Reworked {
  const notes: string[] = [];
  const keptSize: Reworked['keptSize'] = [];
  const resized: Reworked['resized'] = [];
  const unlisted: Reworked['unlisted'] = [];
  const out: Reworked = { notes, keptSize, resized, unlisted };
  let room = MAX_ADDED_OUTPUTS;
  const live = ordered.filter((m) => m.failure === undefined);
  const inXlights = ordered.filter((m) => m.notInXlights !== true);
  const lost = lostModels(r.models, ordered);
  const leftAlone: string[] = [];
  // Models this pass moved off an LED panel port to No Controller, with no start channel.
  const movedOffPanel: ModelRec[] = [];
  for (const c of r.controllers) {
    const caps = controllerCaps(c.vendor, c.model, c.variant);
    const serialPrefix = caps?.dmxAfterPixels === true ? 'zzz' : '';

    const cmodels = new Map<string, ModelRec[]>();
    let uncounted: string | undefined;
    for (const m of inXlights) {
      const cc = m.connection;
      // we dont muck with unassigned models or no protocol models
      if (m.controllerName !== c.name || !((cc.port !== 0 && cc.protocol !== '') || caps?.noPorts === true)) continue;
      if (uncounted === undefined && m.failure !== undefined) {
        uncounted = `"${m.name}" could not be built (${m.failure}), so its channels are not known`;
      } else if (uncounted === undefined && m.own !== undefined && lost.has(m)) {
        uncounted = `"${m.name}" has strings that could not be placed (${lost.get(m)}), so its channels are not known`;
      }
      const key = asciiLower(
        isPixelProtocolName(cc.protocol)
          ? `${cc.protocol}:${pad2(cc.port)}:${pad2(sortableSmartRemote(m))}`
          : `${serialPrefix}${cc.protocol}:${pad2(cc.port)}`,
      );
      const list = cmodels.get(key);
      if (list === undefined) cmodels.set(key, [m]);
      else list.push(m);
    }
    if (uncounted !== undefined) {
      leftAlone.push(c.name);
      notes.push(`Controller "${c.name}" keeps the start channels, chains and size the file gives it, where xLights lays its ports out again: ${uncounted}.`);
      continue;
    }
    const keys = [...cmodels.keys()].sort(compareNames);

    // first of all fix any weirdness ...
    for (const key of keys) {
      const group = cmodels.get(key) as ModelRec[];
      const names = new Set(group.map((m) => m.name));
      // a model that refers to a chained model not on the port goes to the beginning
      let beginningFound = false;
      for (const m of group) {
        if (m.modelChain === '') {
          beginningFound = true;
        } else if (!names.has(m.modelChain.substring(1))) {
          m.modelChain = '';
          beginningFound = true;
        }
      }
      // if no model is the beginning then the first one is
      if (!beginningFound) group[0].modelChain = '';
    }

    let ch = 1;
    const allSorted: ModelRec[] = [];
    for (const key of keys) {
      const remaining = [...(cmodels.get(key) as ModelRec[])];
      const sorted: ModelRec[] = [];
      let last = '';
      const chstart = ch;
      const front = remaining[0];
      if (connIsPixel(front.connection) || connIsVirtualMatrix(front.connection)) {
        while (remaining.length > 0) {
          const at = remaining.findIndex((m) => (m.modelChain === '' && last === '') || m.modelChain === last || m.modelChain === `>${last}`);
          // chain is broken ... so just put the rest in in the original order
          if (at === -1) break;
          const [m] = remaining.splice(at, 1);
          sorted.push(m);
          last = m.name;
        }
      } else if (!connIsLEDPanelMatrix(front.connection)) {
        // dmx protocols work differently ... they can be chained or by specified dmx channel
        // xLights tries every channel from 1 to the highest in use, 512 at
        // least, and takes one model at most at each. A model chained to the
        // last one taken goes at any channel, so when a channel takes none, none
        // goes before the next channel a model asks for.
        let maxdmx = 512;
        for (const m of remaining) maxdmx = Math.max(maxdmx, m.connection.dmxChannel ?? 1);
        const asked = remaining.filter((m) => m.modelChain === '').map((m) => m.connection.dmxChannel ?? 1);
        asked.sort((a, b) => a - b);
        let dmx = 1;
        let nextAsked = 0;
        while (remaining.length > 0 && dmx <= maxdmx) {
          const at = remaining.findIndex(
            (m) =>
              (m.modelChain === '' && (m.connection.dmxChannel ?? 1) === dmx) ||
              (last !== '' && (m.modelChain === last || m.modelChain === `>${last}`)),
          );
          if (at !== -1) {
            const [m] = remaining.splice(at, 1);
            sorted.push(m);
            last = m.name;
            dmx++;
          } else {
            while (nextAsked < asked.length && asked[nextAsked] <= dmx) nextAsked++;
            if (nextAsked === asked.length) break;
            dmx = asked[nextAsked];
          }
        }
      }
      // models left over so stuff them on the end
      sorted.push(...remaining);

      for (const itm of sorted) {
        const dmxChannel = itm.connection.dmxChannel ?? 1;
        const serial = !connIsPixel(itm.connection) && !connIsVirtualMatrix(itm.connection) && !connIsLEDPanelMatrix(itm.connection);
        const fullUniverse = serial && (c.protocol === E131_OUTPUT || c.protocol === ARTNET_OUTPUT) && caps?.needsFullUniverseForDMX === true;
        let at = chstart;
        if (serial) {
          // controllers that must start serial outputs on a new universe and the first model is not DMX port 1
          if (itm === sorted[0] && fullUniverse) ch += dmxChannel - 1;
          // The first branch of xLights' if, a model chained after the last one
          // when its DMX channel is 0, cannot be taken: a channel is never under 1.
          at += dmxChannel - 1;
        } else if (connIsLEDPanelMatrix(itm.connection)) {
          // This code only allows one model on a LED Matrix panel: a chained
          // model is moved off the controller (Model::SetControllerName)
          if (itm.modelChain !== '') {
            itm.controllerName = NO_CONTROLLER;
            itm.modelStartChannel = '';
            itm.modelChain = '';
            itm.connection = { ...itm.connection, port: 0 };
            movedOffPanel.push(itm);
            continue;
          }
        } else if (itm.modelChain === last || itm.modelChain === `>${last}` || (itm.modelChain === '' && last === '')) {
          at = ch;
        }
        itm.modelStartChannel = `!${c.name}:${at}`;
        last = itm.name;
        ch = Math.max(ch, at + (serial ? serialChannelSpan(itm) : chanCount(itm)));
        // controllers that must start serial outputs on a new universe: pad the last model's universe
        if (fullUniverse && itm === sorted[sorted.length - 1]) {
          const unisize = c.outputs[0]?.channels ?? 0;
          if (unisize > 0 && (ch - 1) % unisize !== 0) ch += unisize - ((ch - 1) % unisize);
        }
      }
      // A model moved to No Controller loses its own below, if it is placed there.
      for (const m of sorted) if (m.controllerName === c.name) clearOwnStarts(m);
      allSorted.push(...sorted);
    }

    if (allSorted.length > 0 && c.vendor !== '' && c.model !== '' && !controllerListed(c.vendor, c.model, c.variant)) {
      unlisted.push({ controller: c, models: new Set(allSorted) });
    }

    if (c.autoSize && c.protocol !== OUTPUT_PLAYER_ONLY) {
      const total = totalChannels(c);
      const wanted = Math.max(1, ch - 1);
      if (total !== wanted || (c.type === 'Ethernet' && caps?.supportsUniversePerString)) {
        const outputs = c.outputs.length;
        const kept = setChannelSize(c, caps, wanted, allSorted, room);
        room -= Math.max(0, c.outputs.length - outputs);
        // OutputManager::SomethingChanged renumbers the outputs that follow
        somethingChanged(r.controllers);
        const now = totalChannels(c);
        if (kept) keptSize.push({ name: c.name, size: now, wanted });
        else if (now !== total) resized.push({ name: c.name, from: total, to: now });
      }
    }
  }

  // now we want to deal with any models specified as being on "No Controller":
  // first the last channel used by all controllers and models other than those on No Controller
  const onNoController = live.filter((m) => m.controllerName === NO_CONTROLLER);
  if (onNoController.length === 0) return out;
  const unbuilt = inXlights.find((m) => m.failure !== undefined);
  let why: string | undefined;
  if (unknownControllers !== undefined) why = unknownControllers;
  else if (leftAlone.length > 0) why = `${leftAlone.map((n) => `controller "${n}"`).join(', ')} kept the channels the file gives`;
  else if (unbuilt !== undefined) why = `"${unbuilt.name}" could not be built, so the last channel in use is not known`;
  if (why !== undefined) {
    notes.push(`The models on No Controller keep the start channels the file gives them, where xLights places them after every other channel in use: ${why}.`);
    // a model this pass took off an LED panel port has no start channel of
    // its own left; it keeps the file's too
    for (const m of movedOffPanel) m.modelStartChannel = pugiStr(m.el, 'StartChannel', '1');
    return out;
  }
  let lastChannel = 0;
  for (const c of r.controllers) {
    if (c.outputs.length === 0) continue;
    const lastOutput = c.outputs[c.outputs.length - 1];
    lastChannel = Math.max(lastChannel, (lastOutput.start1 + lastOutput.channels - 1) >>> 0);
  }
  const known = new Map<ModelRec, boolean>();
  for (const m of live) {
    if (m.controllerName !== NO_CONTROLLER && hasNoDependencyOnNoController(r, m, known)) lastChannel = Math.max(lastChannel, (endsOf(r, m).last + 1) >>> 0);
  }
  // then in a deterministic order, which is by name
  for (const m of onNoController) {
    m.modelStartChannel = String((lastChannel + 1) >>> 0);
    clearOwnStarts(m);
    updateChannels(r, m);
    lastChannel = (lastChannel + chanCount(m)) >>> 0;
  }
  return out;
}

// "a, b, c", the first five and how many more.
const NOTE_SHOWN = 5;
function firstFew(items: readonly string[]): string {
  const more = items.length > NOTE_SHOWN ? `, and ${items.length - NOTE_SHOWN} more` : '';
  return `${items.slice(0, NOTE_SHOWN).join(', ')}${more}`;
}

// The notes for what ReworkStartChannel changed, each one note however many
// controllers or models it is about, and none for a show it changed nothing
// in. moved: the models it moved off the start channels the file gives them
// (fileStarts, 1-based), in name order; one whose strings had start channels
// of their own has them end to end now. A controller xLights' list does not
// have is named only when something on it changed: with nothing changed, the
// file has what xLights gave it.
function reworkNotes(out: Reworked, moved: readonly ModelRec[], fileStarts: ReadonlyMap<ModelRec, number>): string[] {
  const notes = [...out.notes];
  const channels = (n: number): string => `${n} channel${n === 1 ? '' : 's'}`;
  const kept = out.keptSize;
  if (kept.length > 0) {
    notes.push(
      `${kept.length} AutoSize controller${kept.length === 1 ? ' keeps' : 's keep'} the size the file gives, because the models on the ports take more than this viewer lays out, or more universes than xLights counts for them: ${firstFew(kept.map((k) => `${k.name} (${channels(k.size)}, not ${k.wanted})`))}. What comes after can start elsewhere in xLights.`,
    );
  }
  const resizedNames = new Set(out.resized.map((c) => c.name));
  const movedModels = new Set(moved);
  const unlisted = out.unlisted.filter((u) => resizedNames.has(u.controller.name) || [...u.models].some((m) => movedModels.has(m)));
  if (unlisted.length > 0) {
    const named = unlisted.map(({ controller: c }) => `"${c.name}" (Vendor "${c.vendor}", Model "${c.model}"${c.variant === '' ? '' : `, Variant "${c.variant}"`})`);
    const [are, them] = unlisted.length === 1 ? ['controller is', 'it'] : ['controllers are', 'them'];
    notes.push(
      `${unlisted.length} ${are} laid out with no special capabilities, because the controller list of the xLights the viewer follows does not have ${them}: ${firstFew(named)}.`,
    );
  }
  if (out.resized.length > 0) {
    const count = `${out.resized.length} controller${out.resized.length === 1 ? '' : 's'}`;
    notes.push(
      `Sized as xLights sizes AutoSize controllers, to the models on their ports: ${count} changed from the channel counts the file gives: ${firstFew(out.resized.map((c) => `${c.name} ${c.from} -> ${c.to}`))}.`,
    );
  }
  if (moved.length > 0) {
    const count = `${moved.length} model${moved.length === 1 ? '' : 's'}`;
    notes.push(
      `Laid out as xLights lays out controller ports (ReworkStartChannel): ${count} moved from the start channels the file gives: ${firstFew(moved.map((m) => `${m.name} ${fileStarts.get(m)} -> ${m.start1}${m.own?.refs.length === 0 && m.own.starts.length > 1 ? ' (strings end to end)' : ''}`))}.`,
    );
  }
  return notes;
}

// How a reason names the start channel startRefs gives at i.
function refLabel(ref: string, i: number): string {
  return i === 0 ? `start channel "${ref}"` : `String${i}="${ref}"`;
}

// A reason as others quote it: a damaged file can make one as long as itself,
// and thousands of models can quote the same one.
const clipped = (reason: string): string => (reason.length > 400 ? `${reason.slice(0, 400)}…` : reason);

// Adds to reasons, why each model in it is skipped, those of the models that
// start from one of them or from a submodel of one, and of the ones that start
// from those. refs: the start channels of a model that count. quoted is what
// a reason says of the model it depends on; a run of skipped models all quote
// the second of them, so the reason does not grow with the run.
function addFollowers(models: Map<string, ModelRec>, ordered: ModelRec[], reasons: Map<ModelRec, string>, refs: (m: ModelRec) => string[]): void {
  if (reasons.size === 0) return;
  const followers = new Map<ModelRec, [ModelRec, string][]>();
  for (const m of ordered) {
    refs(m).forEach((ref, i) => {
      const on = modelOf(getModel(models, chainTarget(ref) ?? ''));
      if (on === undefined) return;
      const list = followers.get(on);
      if (list === undefined) followers.set(on, [[m, refLabel(ref, i)]]);
      else list.push([m, refLabel(ref, i)]);
    });
  }
  const quoted = new Map<ModelRec, string>();
  // a Map gives the entries added on the way too
  for (const [on, reason] of reasons) {
    for (const [m, label] of followers.get(on) ?? []) {
      if (reasons.has(m)) continue;
      const why = `${label} depends on skipped model "${on.name}" (${quoted.get(on) ?? clipped(reason)})`;
      quoted.set(m, quoted.get(on) ?? clipped(why));
      reasons.set(m, why);
    }
  }
}

// The models whose channels the viewer does not know, each with the reason:
// one it could not build, one that starts from a subbuffer submodel, and any
// that starts from one of these.
function lostModels(models: Map<string, ModelRec>, ordered: ModelRec[]): Map<ModelRec, string> {
  const reasons = new Map<ModelRec, string>();
  for (const m of ordered) {
    if (m.failure !== undefined) {
      if (m.notInXlights !== true) reasons.set(m, m.failure);
      continue;
    }
    startRefs(m).forEach((ref, i) => {
      const found = getModel(models, chainTarget(ref) ?? '');
      if (found?.kind !== 'submodel' || found.sub.ranges || reasons.has(m)) return;
      reasons.set(m, `${refLabel(ref, i)} depends on "${chainTarget(ref)}", a subbuffer submodel, which is not supported`);
    });
  }
  addFollowers(models, ordered, reasons, startRefs);
  return reasons;
}

// Decides what happens to each model whose channels are not known or could
// not be computed. It is skipped when lostModels has it, and when its
// StartChannel is in a chain cycle or names a model that is missing or skipped
// for either, unless every string has a start channel of its own; otherwise it
// keeps xLights' fallback channel and a warning. So does a string whose own
// start channel names a missing model, or one in a circle. A chain through a
// submodel goes on from its parent.
const CYCLE_SHOWN = 6; // the models of a cycle a reason names
function settleStartChannels(ordered: ModelRec[], models: Map<string, ModelRec>): void {
  for (const [m, reason] of lostModels(models, ordered)) m.failure ??= reason;
  const target = new Map<string, string>();
  for (const m of ordered) {
    const t = chainTarget(m.modelStartChannel);
    // with a start channel for every string, no node counts from StartChannel
    if (t !== undefined && (m.own === undefined || m.own.refs.length < m.own.starts.length)) target.set(m.name, t);
  }
  const owner = (name: string): ModelRec | undefined => modelOf(getModel(models, name));

  const unresolved = (m: ModelRec): boolean => m.failure === undefined && !m.couldCompute && target.has(m.name);

  // cycles: each model names one other, so walking down every chain once comes
  // to each cycle there is
  const walked = new Set<ModelRec>();
  for (const from of ordered) {
    const path = new Map<ModelRec, number>();
    let m: ModelRec | undefined = from;
    while (m !== undefined && target.has(m.name) && !walked.has(m)) {
      walked.add(m);
      path.set(m, path.size);
      m = owner(target.get(m.name) as string);
    }
    const at = m === undefined ? undefined : path.get(m);
    if (at === undefined) continue;
    const cycle = [...path.keys()].slice(at);
    cycle.forEach((c, i) => {
      if (!unresolved(c)) return;
      const names = Array.from({ length: Math.min(cycle.length, CYCLE_SHOWN) }, (_, k) => cycle[(i + k) % cycle.length].name);
      if (cycle.length > CYCLE_SHOWN) names.push(`(${cycle.length - CYCLE_SHOWN} more)`);
      names.push(target.get(cycle[(i + cycle.length - 1) % cycle.length].name) as string);
      c.failure = `start channel "${c.modelStartChannel}" is in a chain cycle: ${names.join(' -> ')}`;
    });
  }

  const skipped = new Map<ModelRec, string>();
  for (const m of ordered) {
    const dep = target.get(m.name);
    if (unresolved(m) && owner(dep as string) === undefined) m.failure = `start channel "${m.modelStartChannel}" depends on model "${dep}", which does not exist`;
    if (m.failure !== undefined) skipped.set(m, m.failure);
  }
  addFollowers(models, ordered, skipped, (m) => (unresolved(m) ? [m.modelStartChannel] : []));
  for (const [m, reason] of skipped) m.failure = reason;

  for (const m of ordered) {
    if (m.failure !== undefined || m.couldCompute || m.built === undefined) continue;
    const strings = m.own?.fallbacks ?? [];
    m.built = {
      ...m.built,
      warnings: [
        ...m.built.warnings,
        strings.length > 0
          ? `the start channels of ${strings.length} of its strings could not be computed; using xLights' fallback channels: ${firstFew(strings)}`
          : `start channel "${m.modelStartChannel}" could not be computed; using xLights' fallback channel ${m.given1}`,
      ],
    };
  }
}

// ---------------------------------------------------------------------------
// Cameras, view objects, settings

// port of src-core/render/ViewpointMgr.cpp:292 ViewpointMgr::CreateCameraFromNode
function createCamera(c: XmlElement): LayoutCamera {
  let name = unXmlSafe(pugiStr(c, 'name', ''));
  if (name === '') name = c.name;
  return {
    name,
    is3d: pugiInt(c, 'is_3d', 0) !== 0,
    posX: pugiFloat(c, 'posX', 0),
    posY: pugiFloat(c, 'posY', 0),
    posZ: pugiFloat(c, 'posZ', 0),
    angleX: pugiFloat(c, 'angleX', 0),
    angleY: pugiFloat(c, 'angleY', 0),
    // PreviewCamera's constructor default when angleZ is absent
    angleZ: pugiFloat(c, 'angleZ', 0),
    distance: pugiFloat(c, 'distance', 0),
    zoom: pugiFloat(c, 'zoom', 0),
    panX: pugiFloat(c, 'panx', 0),
    panY: pugiFloat(c, 'pany', 0),
    panZ: pugiFloat(c, 'panz', 0),
    zoomCorrX: pugiFloat(c, 'zoom_corrx', 0),
    zoomCorrY: pugiFloat(c, 'zoom_corry', 0),
  };
}

// port of src-core/render/ViewpointMgr.cpp:321 ViewpointMgr::Load
// Only the named <Camera> entries; DefaultCamera2D/DefaultCamera3D are not part
// of this contract.
function loadCameras(vp: XmlElement | undefined): LayoutCamera[] {
  if (vp === undefined) return [];
  return children(vp, 'Camera').map(createCamera);
}

// Whether the layout is drawn in 3D. The file's LayoutMode3D setting decides
// when it has one. Without it xLights uses the machine's own preference
// (config LayoutMode3D, default off), which the viewer cannot read. xLights
// writes the setting into the file only when the file has no settings at all
// (as "0") or when the 3D box is toggled, so a file with other settings and
// none for the mode was last used with whatever the machine preferred. A saved
// 3D viewpoint or an active mesh (drawn only in 3D) says that was 3D; with
// neither it is 2D, xLights' own default. A file with no settings at all is
// 2D: xLights writes "0" into it on load.
// port of src-ui-wx/app-shell/TabSequence.cpp:681 (is_3d from config, then GetXmlSetting)
// with src-ui-wx/app-shell/TabSequence.cpp:309 (settings written when empty)
// and src-ui-wx/layout/LayoutPanel.cpp:13875 (written on toggle)
export function layoutIs3d(settings: Record<string, string>, cameras: readonly LayoutCamera[], viewObjects: readonly ViewObject[]): boolean {
  const set = settings.LayoutMode3D;
  if (set !== undefined) return set === '1';
  if (Object.keys(settings).length === 0) return false;
  return cameras.some((c) => c.is3d) || viewObjects.some((v) => v.displayAs === 'Mesh' && pugiInt(v.element, 'Active', 1) !== 0);
}

const VIEW_OBJECT_TYPES = new Set(['Gridlines', 'Image', 'Mesh', 'Terrain', 'Terrian', 'Ruler', 'Controller']);

// port of src-core/models/ViewObjectManager.cpp:158 ViewObjectManager::LoadViewObjects
// with ViewObjectManager.cpp:106 AddViewObject (a later object of the same name
// replaces an earlier one; the map keeps name order),
// XmlDeserializingObjectFactory.cpp:30 Deserialize (unknown types are not
// created) and XmlDeserializingObjectFactory.cpp:58 DeserializeBaseObjectAttributes,
// which puts every view object in layout group "Default" whatever the file says.
function loadViewObjects(node: XmlElement | undefined): ViewObject[] {
  if (node === undefined) return [];
  const byName = new Map<string, ViewObject>();
  for (const e of children(node, 'view_object')) {
    if (pugiStr(e, 'name', '') === '') continue;
    const displayAs = pugiStr(e, 'DisplayAs', 'DisplayAs Missing');
    if (!VIEW_OBJECT_TYPES.has(displayAs)) continue;
    const raw = e.attrs.name;
    const m = /^[ \t\r\n]*([\s\S]*?)[ \t\r\n]*$/.exec(raw);
    // A controller object is named for its controller, whatever the file
    // says: port of src-core/XmlSerializer/XmlDeserializingObjectFactory.cpp:139
    // with src-core/models/ControllerObject.cpp:76 ObjectNameFor. Two on
    // one controller share the name, and the later replaces the earlier.
    const name = displayAs === 'Controller' ? `Controller: ${pugiStr(e, 'Controller', '')}` : m === null ? '' : m[1];
    byName.set(name, { name, displayAs, layoutGroup: 'Default', element: e });
  }
  return [...byName.values()].sort((a, b) => compareNames(a.name, b.name));
}

// ---------------------------------------------------------------------------
// Legacy layout-group migration

// port of src-ui-wx/app-shell/TabSequence.cpp:379 (xLightsFrame::LoadEffectsFile,
// effectsVersion < "0006"): MyDisplay becomes LayoutGroup, and model groups
// marked selected decide which models stay in Default.
function migrateMyDisplay(modelEls: XmlElement[], groupEls: XmlElement[]): {
  model: Map<XmlElement, string>;
  group: Map<XmlElement, string>;
} {
  const model = new Map<XmlElement, string>();
  const group = new Map<XmlElement, string>();
  for (const m of modelEls) model.set(m, pugiStr(m, 'MyDisplay', '') === '1' ? 'Default' : 'Unassigned');
  const anySelected = groupEls.some((g) => pugiStr(g, 'selected', '') === '1');
  if (!anySelected) {
    for (const g of groupEls) group.set(g, 'Default');
  } else {
    const added = new Set<string>();
    for (const g of groupEls) {
      if (pugiStr(g, 'selected', '') === '1') {
        for (const n of pugiStr(g, 'models', '').split(',')) added.add(n.trim());
        group.set(g, 'Default');
      } else {
        group.set(g, 'Unassigned');
      }
    }
    for (const m of modelEls) {
      if (!added.has(pugiStr(m, 'name', ''))) model.set(m, 'Unassigned');
    }
  }
  return { model, group };
}

// ---------------------------------------------------------------------------
// House preview membership

// port of src-ui-wx/app-shell/TabSequence.cpp:1755 AddModelsToPreview
// A submodel member adds its parent. visiting guards group loops, which
// xLights removes while loading groups.
function addModelsToPreview(
  grp: GroupRec,
  groups: Map<string, GroupRec>,
  models: Map<string, ModelRec>,
  preview: ModelRec[],
  visiting: Set<string>,
): void {
  visiting.add(grp.name);
  for (const memberName of grp.members) {
    const found = getModel(models, memberName);
    if (found !== undefined) {
      const m = found.kind === 'model' ? found.rec : found.parent;
      if (!preview.includes(m)) preview.push(m);
      continue;
    }
    const g2 = groups.get(memberName) ?? groups.get(xlTrim(memberName));
    if (g2 !== undefined && g2 !== grp && !visiting.has(g2.name)) {
      addModelsToPreview(g2, groups, models, preview, visiting);
    }
  }
  visiting.delete(grp.name);
}

// port of src-ui-wx/app-shell/TabSequence.cpp:1888-1907 (xLightsFrame::LoadModels,
// PreviewModels): non-group models in "Default" or "All Previews" in name order,
// then the members of groups in those layout groups, groups in name order.
function previewModels(ordered: ModelRec[], groups: Map<string, GroupRec>, models: Map<string, ModelRec>): ModelRec[] {
  const preview: ModelRec[] = [];
  for (const m of ordered) {
    if (m.layoutGroup === 'Default' || m.layoutGroup === 'All Previews') preview.push(m);
  }
  const groupList = [...groups.values()].sort((a, b) => compareNames(a.name, b.name));
  for (const g of groupList) {
    if (g.layoutGroup === 'All Previews' || g.layoutGroup === 'Default') {
      addModelsToPreview(g, groups, models, preview, new Set());
    }
  }
  return preview;
}

// ---------------------------------------------------------------------------

interface ResolvedLayout {
  settings: Record<string, string>;
  cameras: LayoutCamera[];
  viewObjects: ViewObject[];
  is3d: boolean;
  xlightsVersion: string;
  controllers: ControllerInfo[]; // as ReworkStartChannel left them
  models: Map<string, ModelRec>;
  ordered: ModelRec[]; // by name
  groups: Map<string, GroupRec>;
  extra: Map<ModelRec, ModelProps>;
  skipped: { name: string; displayAs: string; reason: string }[];
  notes: string[];
}

// Everything loadLayout does up to the models' settled start channels: the
// controllers, the models built, and the start channel passes with
// ReworkStartChannel between them.
function resolveLayout(rgbeffects: XmlElement, networks: XmlElement | undefined, builders: Record<string, ModelBuilder>): ResolvedLayout {
  if (rgbeffects.name !== 'xrgb') {
    throw new Error(`not an xLights layout: the root element is <${rgbeffects.name}>, not <xrgb>`);
  }

  // fromEntries defines own properties, so a setting named __proto__ is kept as data
  const settingsNode = child(rgbeffects, 'settings');
  const settings: Record<string, string> = Object.fromEntries(
    (settingsNode?.children ?? []).map((s) => [s.name, pugiStr(s, 'value', '')]),
  );
  const cameras = loadCameras(child(rgbeffects, 'Viewpoints'));
  const viewObjects = loadViewObjects(child(rgbeffects, 'view_objects'));
  const is3d = layoutIs3d(settings, cameras, viewObjects);
  const xlightsVersion = settings.xlightsVersion ?? '';

  const effectsNode = child(rgbeffects, 'effects');
  const effectsVersion = effectsNode === undefined ? XLIGHTS_RGBEFFECTS_VERSION : pugiStr(effectsNode, 'version', '0000');

  const modelsNode = child(rgbeffects, 'models');
  const groupsNode = child(rgbeffects, 'modelGroups');
  const modelEls = modelsNode === undefined ? [] : children(modelsNode, 'model');
  const groupEls = groupsNode === undefined ? [] : children(groupsNode, 'modelGroup');
  const legacyGroups = effectsVersion < '0006' ? migrateMyDisplay(modelEls, groupEls) : undefined;

  const { controllers, legacy: legacyNetworks } = loadControllers(networks);
  const skipped: { name: string; displayAs: string; reason: string }[] = [];

  // groups: <modelGroups>/<modelGroup>, plus any <model DisplayAs="ModelGroup">
  const groups = new Map<string, GroupRec>();
  const addGroup = (e: XmlElement): void => {
    const name = xlTrim(pugiStr(e, 'name', ''));
    if (pugiStr(e, 'name', '') === '') return;
    const members: string[] = [];
    const modelsStr = pugiStr(e, 'models', '');
    if (modelsStr !== '') {
      for (const n of xlSplit(modelsStr, ',', true)) {
        if (n !== '' && !members.includes(n)) members.push(n);
      }
    }
    const layoutGroup = legacyGroups?.group.get(e) ?? pugiStr(e, 'LayoutGroup', 'Unassigned');
    groups.set(name, { name, layoutGroup, members });
  };

  // port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:338
  // DeserializeBaseObjectAttributes and XmlDeserializingModelFactory.cpp:354
  // DeserializeCommonModelAttributes (the fields this layout carries)
  const models = new Map<string, ModelRec>();
  const extra = new Map<ModelRec, ModelProps>();
  for (const el of modelEls) {
    const name = xlTrim(pugiStr(el, 'name', ''));
    if (name === '') continue;
    const displayAs = migrateLegacyDisplayAs(el, pugiStr(el, 'DisplayAs', 'DisplayAs Missing'));
    if (displayAs === 'ModelGroup') {
      addGroup(el);
      continue;
    }
    let controllerName = xlTrim(pugiStr(el, 'Controller', ''));
    if (controllerName === USE_START_CHANNEL) controllerName = '';
    // Model::AddSubmodel files each under its name; a later one of the same name replaces it.
    const subModels = new Map<string, SubModelDef>();
    for (const sm of children(el, 'subModel')) subModels.set(xlTrim(pugiStr(sm, 'name', '')), readSubModel(sm));
    const rec: ModelRec = {
      name,
      el,
      displayAs,
      layoutGroup: legacyGroups?.model.get(el) ?? pugiStr(el, 'LayoutGroup', 'Unassigned'),
      controllerName,
      modelStartChannel: pugiStr(el, 'StartChannel', '1'),
      subModels,
      nodeChannels: 0,
      strings: { starts: [0], nodes: 1 }, // an Image or a Label
      couldCompute: false,
      given1: 1,
      start1: 1,
      connection: readControllerConnection(el),
      // Model::SetControllerName clears the chain of a model put on No Controller
      modelChain: controllerName === NO_CONTROLLER ? '' : normalizeModelChain(pugiStr(el, 'ModelChain', '')),
    };
    const earlier = models.get(name);
    if (earlier !== undefined) {
      skipped.push({
        name,
        displayAs: earlier.displayAs,
        reason: 'duplicate model name; a later <model> with the same name replaces it',
      });
    }
    models.set(name, rec);

    const stringType = stringTypeOr(el.attrs.StringType);
    const superStringColours = readSuperStrings(el);
    let pixelStyle = pugiInt(el, 'Antialias', 1);
    // TabSequence.cpp:369: before rgbeffects version 0005, Antialias="0" became "1"
    if (effectsVersion < '0005' && pugiStr(el, 'Antialias', '1') === '0') pixelStyle = 1;
    // port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:371 and
    // src-core/models/Model.cpp:4711 Model::SetMotionParent: a model that
    // names itself keeps no parent, and no parent keeps no part.
    let motionParent = pugiStr(el, 'MotionParent', '');
    if (motionParent === name) motionParent = '';
    const motionParentPart = motionParent === '' ? '' : pugiStr(el, 'MotionParentPart', '');
    extra.set(rec, {
      motionParent,
      motionParentPart,
      active: pugiInt(el, 'Active', 1) !== 0,
      stringType,
      rgbwHandling: pugiStr(el, 'RGBWHandling', ''),
      customColor: pugiStr(el, 'CustomColor', '#000000'),
      superStringColours,
      oneByOne: displayAs === 'Custom',
      channelsPerNode: nodeClassChannels(stringType, superStringColours.length, displayAs === 'Custom'),
      pixelSize: pugiInt(el, 'PixelSize', 2),
      pixelStyle,
      transparency: pugiInt(el, 'Transparency', 0),
      blackTransparency: pugiInt(el, 'BlackTransparency', 0),
      ...readDimming(el),
    });
  }
  for (const e of groupEls) addGroup(e);
  // A group that shares a model's name is dropped; xLights asks the user which to rename.
  for (const name of [...groups.keys()]) {
    if (models.has(name)) groups.delete(name);
  }

  const ordered = [...models.values()].sort((a, b) => compareNames(a.name, b.name));

  // build every model; a failure leaves the model out, as ModelManager::LoadModels does
  let lights = 0;
  for (const m of ordered) {
    const info = extra.get(m) as ModelProps;
    if (m.displayAs === '') {
      m.failure = 'Model has an empty DisplayAs attribute';
      m.notInXlights = true;
      continue;
    }
    if (legacyNetworks && namesOutput(m.modelStartChannel)) {
      m.failure = `start channel "${m.modelStartChannel}" ${NEEDS_CONVERSION}`;
      continue;
    }
    const key = factoryType(m.displayAs);
    if (key === undefined) {
      m.failure = `Unknown model type: ${m.displayAs}`;
      m.notInXlights = true;
      continue;
    }
    const builder = builderFor(builders, m.displayAs, key);
    if (builder === undefined) {
      m.failure = `no builder for DisplayAs "${m.displayAs}"`;
      continue;
    }
    const advanced = pugiInt(m.el, 'Advanced', 0) !== 0;
    // SetIndivStartChannelCount resizes a vector to the strings there are, which
    // throws for fewer than none, and ModelManager::LoadModels
    // (ModelManager.cpp:527) goes on without the model. Three types count them
    // once more by an attribute of their own.
    const ownCount = { Custom: 'CustomStrings', MultiPoint: 'MultiStrings', 'Poly Line': 'PolyStrings' }[key];
    const strings = advanced ? Math.min(commonIndivStartChannelCount(m.el), ownCount === undefined ? 1 : pugiInt(m.el, ownCount, 1)) : 1;
    if (strings < 0) {
      m.failure = `Advanced="1" with ${strings} strings, which xLights does not load`;
      m.notInXlights = true;
      continue;
    }
    const ctx: BuildContext = {
      channelsPerNode: nodeChannelCount(info.stringType, info.superStringColours.length),
      nodeChannels: info.channelsPerNode,
      is3d,
      xlightsVersion: pugiStr(m.el, 'SourceVersion', ''),
      stringStarts: (starts, more) => {
        m.strings = { ...more, starts };
        return advanced ? starts.map((_, i) => i * STRING_STRIDE) : starts;
      },
    };
    try {
      checkCounts(m.el);
      m.built = builder(m.el, ctx);
      const { nodes, forcedString } = m.built;
      let own = 0;
      for (const n of nodes) own += n.coords.length;
      if (lights + own > MAX_LAYOUT_LIGHTS) throw new UnsupportedModelError(`with its ${own} lights the layout would be over the viewer's limit of ${MAX_LAYOUT_LIGHTS}`);
      lights += own;
      // The one node of a Window Frame or Poly Line with no lights
      if (nodes.length === 1 && nodes[0].absolute === true) {
        info.oneByOne = true;
        info.channelsPerNode = nodeClassChannels(info.stringType, info.superStringColours.length, true);
      }
      m.nodeChannels = forcedString === undefined ? info.channelsPerNode : (forcedString.channelsPerNode ?? 1);
      if (advanced) m.own = ownStarts(m.el, m.built, m.strings);
      const unknown = m.own?.refs.find((ref) => legacyNetworks && namesOutput(ref));
      if (unknown !== undefined) throw new UnsupportedModelError(`a string's start channel "${unknown}" ${NEEDS_CONVERSION}`);
    } catch (e) {
      m.built = undefined;
      const msg = e instanceof Error ? e.message : String(e);
      m.failure = e instanceof UnsupportedModelError ? `unsupported: ${msg}` : `builder error: ${msg}`;
    }
  }

  // Opening a show runs RecalcStartChannels three times: in LoadModels
  // (ModelManager.cpp:563), as the immediate WORK_CALCULATE_START_CHANNELS
  // (TabSetup.cpp:702, xLightsFrame::RecalcModels at xLightsMain.cpp:3085),
  // and at TabSetup.cpp:727. Each pass starts from the channels the last one
  // left, so a chain through a submodel whose parent comes later in a pass
  // settles only in a later one. Between the last two, TabSetup.cpp:722 runs
  // ReworkStartChannel, which lays out the models on controller ports and on
  // No Controller, and TabSetup.cpp:726 renumbers the outputs it resized.
  const resolver: Resolver = { models, controllers, loaded: new Set(), work: 0 };
  loadModels(resolver, ordered.filter((m) => m.failure === undefined));
  const unknownControllers =
    networks === undefined
      ? 'there is no xlights_networks.xml, so the controllers and their channels are not known'
      : legacyNetworks
        ? 'xlights_networks.xml is in the legacy form, which the viewer does not convert, so the controllers and their channels are not known'
        : undefined;
  let reworked: Reworked = { notes: [], keptSize: [], resized: [], unlisted: [] };
  // each model's start channel as the file's own start channels give it, and
  // with it the places of the nodes the strings' own can move apart
  const fileStarts = new Map<ModelRec, number>();
  const filePlaces = new Map<ModelRec, string>();
  const places = (m: ModelRec): string => m.start1 + (m.own === undefined ? '' : `,${m.built?.nodes.map((n) => n.offset)}`);
  for (let pass = 0; pass < 3; pass++) {
    if (pass === 2) {
      for (const m of ordered) {
        if (m.failure !== undefined || !m.couldCompute) continue;
        placeNodes(m);
        fileStarts.set(m, m.start1);
        filePlaces.set(m, places(m));
      }
      reworked = reworkStartChannel(resolver, ordered, unknownControllers);
      somethingChanged(controllers);
    }
    recalcStartChannels(resolver, ordered);
  }
  for (const m of ordered) placeNodes(m);
  const moved = ordered.filter((m) => m.failure === undefined && m.couldCompute && filePlaces.has(m) && filePlaces.get(m) !== places(m));
  const notes = reworkNotes(reworked, moved, fileStarts);
  if (resolver.cut) notes.push('The start channels of this layout take too long to work out as xLights does. Some models may be on the wrong channels.');
  settleStartChannels(ordered, models);
  return { settings, cameras, viewObjects, is3d, xlightsVersion, controllers, models, ordered, groups, extra, skipped, notes };
}

// The controllers of a show as xLights has them once it is open: an AutoSize
// controller resized to hold its models (ReworkStartChannel), the outputs
// after it renumbered, and the vendor names resolved. What a sequence's
// channels are sent to (src/core/ddp.ts planOutputs). builders as loadLayout.
export function reworkedControllers(rgbeffects: XmlElement, networks: XmlElement, builders: Record<string, ModelBuilder>): ControllerInfo[] {
  return resolveLayout(rgbeffects, networks, builders).controllers;
}

// port of src-ui-wx/app-shell/TabSequence.cpp:218 xLightsFrame::LoadEffectsFile
// (settings, legacy migrations, viewpoints, 3D mode) and
// src-core/models/ModelManager.cpp:491 ModelManager::LoadModels.
//
// builders is keyed by DisplayAs; a model is built by builders[DisplayAs] or,
// failing that, by the factory key for it ("Matrix", "Tree", "MultiPoint",
// "DmxServo3d" for the variants xLights folds together). Each builder gets
// ctx.xlightsVersion = the model's own SourceVersion attribute ('' when absent),
// which is what IsPre2026Serializer compares with "2026.04".
//
// networks undefined, or a networks file in the legacy form, means the
// controllers are not known: the models on No Controller keep their start
// channels (reworkStartChannel).
export function loadLayout(rgbeffects: XmlElement, networks: XmlElement | undefined, builders: Record<string, ModelBuilder>): Layout {
  const { settings, cameras, viewObjects, is3d, xlightsVersion, controllers, models, ordered, groups, extra, skipped, notes } = resolveLayout(
    rgbeffects,
    networks,
    builders,
  );
  const outputs = controllerOutputs(ordered, controllers);

  const toLayoutModel = (m: ModelRec, built: BuiltModel): LayoutModel => {
    const info = extra.get(m) as ModelProps;
    // A model that forces its string type (Channel Block, DMX) draws with that
    // type and its own colour per node, not what the file's StringType says.
    const forced = built.forcedString;
    const strings =
      forced === undefined
        ? {}
        : {
            stringType: forced.stringType,
            channelsPerNode: forced.channelsPerNode ?? 1,
            nodeColours: forced.nodeColours,
          };
    return {
      name: m.name,
      xlId: pugiStr(m.el, 'xlId', '').trim(),
      displayAs: m.displayAs,
      layoutGroup: m.layoutGroup,
      ...info,
      ...strings,
      output: outputs.get(m) as ControllerOutput,
      startChannel: m.start1 - 1,
      built,
      element: m.el,
    };
  };

  const layoutModels: LayoutModel[] = [];
  const visibleSkipped: { name: string; displayAs: string; reason: string }[] = [];
  const preview = previewModels(ordered, groups, models);
  for (const m of preview) {
    if (m.failure !== undefined || m.built === undefined) {
      visibleSkipped.push({ name: m.name, displayAs: m.displayAs, reason: m.failure ?? 'not built' });
      continue;
    }
    layoutModels.push(toLayoutModel(m, m.built));
  }

  // The models outside the preview that its models follow, up each chain.
  // port of src-core/models/Model.cpp:4727 (GetModelManager().GetModel in
  // Model::GetMotionTransform): every model is looked up, the exact name
  // first, then trimmed (ModelManager.cpp:257). A model that failed to build
  // is not in xLights' list, and a submodel or group moves nothing, so the
  // chain ends at either. Each model is visited once.
  const motionParents: LayoutModel[] = [];
  const inPreview = new Set(preview);
  const seen = new Set<ModelRec>();
  const pending: ModelRec[] = preview.filter((m) => m.built !== undefined && m.failure === undefined);
  while (pending.length > 0) {
    const m = pending.pop() as ModelRec;
    const parentName = (extra.get(m) as ModelProps).motionParent;
    if (parentName === '') continue;
    const p = models.get(parentName) ?? models.get(xlTrim(parentName));
    if (p === undefined || p === m || seen.has(p) || p.failure !== undefined || p.built === undefined) continue;
    seen.add(p);
    if (!inPreview.has(p)) motionParents.push(toLayoutModel(p, p.built));
    pending.push(p);
  }

  return {
    models: layoutModels,
    motionParents,
    skipped: [...visibleSkipped, ...skipped],
    cameras,
    viewObjects,
    controllerNames: controllers.map((c) => c.name),
    settings,
    is3d,
    xlightsVersion,
    notes,
  };
}
