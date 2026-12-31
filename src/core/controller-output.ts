// The brightness and gamma a controller applies to a model's pixels, and the
// light that comes out of them. Used by the cinematic look only.
//
// xLights keeps these out of the .fseq and out of its own preview: they are
// uploaded to the controller (ControllerUploadData.cpp, Falcon.cpp and the other
// controller uploaders), which applies them in hardware to every byte it sends
// to the pixels. So the faithful look ignores them, and the cinematic look,
// which draws the lights as they shine, applies them.
//
// Only pixel ports get them. UDController::Rescan (ControllerUploadData.cpp:1371)
// puts a model on a port only when its controller connection is valid, and the
// brightness and gamma are read by the pixel port and virtual string code. A
// model with no Port, or on a DMX, serial, matrix or PWM output
// (ControllerConnection.cpp:37 IsPixelProtocol, Pixels.cpp:347-381), gets its
// bytes through untouched: 100% and 1.0, as does a model on no controller.
//
// On a pixel port, per model (ControllerUploadData.cpp:120 UDControllerPortModel::GetBrightness
// and :167 GetGamma, called with the controller's defaults by the uploaders,
// for example Falcon.cpp:1315 and ILightThat.cpp:210):
//   - the model's own value when its <ControllerConnection> sets it
//     (XmlDeserializingModelFactory.cpp:308-321: Brightness, or the legacy
//     lowercase brightness, and gamma; the property is active only when the
//     attribute is present);
//   - else its controller's DefaultBrightnessUnderFullControl /
//     DefaultGammaUnderFullControl (Controller.cpp:121-122, defaults 100 and 1.0).
// Some uploaders work per port instead, picked by the controller's Vendor
// (each vendor below has one ConfigDriver in xLights' resources/controllers):
//   - Falcon merges a port's models into virtual strings
//     (ControllerUploadData.cpp:582 CreateVirtualStrings(true), from Falcon.cpp:1181
//     and :2894). A model that sets nothing and directly follows another joins
//     that model's string and is driven at its values; a string whose first
//     model sets nothing takes the controller's defaults (Falcon.cpp:1202).
//     That is the V4 uploader's rule; the older one (Falcon.cpp:2938) gives an
//     unset string the port's first string's values, and is not modelled.
//   - HinksPix (HinksPix.cpp:716, gamma :726 as an int), SanDevices (SanDevices.cpp:681)
//     and HolidayCoro AlphaPix (AlphaPix.cpp:324) give the whole port its first
//     model's brightness; Advatek PixLite gives it the first model's brightness
//     or 100 (Pixlite16.cpp:1796).
// Not modelled: what a controller keeps when xLights uploads nothing for it
// (the non-FullxLightsControl branches, such as Falcon.cpp:1202
// V4_GetBrightness, and a port whose first model sets nothing on the
// first-model vendors), the Minleon uploader (it sends no brightness), PWM
// port settings, and the extra ports of a model with several strings.

import type { ReverseCurve } from './color.ts';

// 'port': another model on its port sets it (the vendor rules above).
// 'default': 100% and 1.0, on no controller or not on a pixel port.
export type OutputSource = 'model' | 'port' | 'controller' | 'default';

export interface ControllerOutput {
  brightness: number; // percent, 0..100
  gamma: number; // > 0
  brightnessFrom: OutputSource;
  gammaFrom: OutputSource;
  controller: string; // the controller's name, '' on none
}

// What a model's <ControllerConnection> sets; undefined when the attribute is absent.
export interface ModelOutputSettings {
  brightness?: number;
  gamma?: number;
}

// The rest of a model's <ControllerConnection> that decides where its bytes go
// and, on Falcon, where a virtual string breaks (ControllerUploadData.cpp:652).
// Optional fields are undefined when the attribute is absent.
export interface ModelConnection extends ModelOutputSettings {
  port: number; // Port, 0 when absent
  protocol: string; // Protocol, '' when absent
  smartRemote: number; // SmartRemote, 0 when absent
  // Where ModelManager::ReworkStartChannel lays the model out (layout.ts):
  // channel, a DMX model's channel on its port (ControllerConnection::SetDMXChannel
  // keeps the 1 it starts with for a value under 1), SRMaxCascade, and
  // LORPortPixels, 340 for two unit IDs to a LOR Enhanced port and any other
  // number for one (ControllerConnection::SetLORPortPixels).
  dmxChannel?: number;
  srMaxCascade?: number;
  lorPortPixels?: number;
  startNulls?: number; // nullNodes
  endNulls?: number; // endNullNodes
  reverse?: number; // Reverse, or the legacy reverse
  colourOrder?: string; // colorOrder
  groupCount?: number; // groupCount
  zigZag?: number; // ZigZag, or the legacy zigZag
}

export interface ControllerDefaults {
  name: string;
  brightness: number; // DefaultBrightnessUnderFullControl
  gamma: number; // DefaultGammaUnderFullControl
  vendor?: string; // Vendor, '' or absent when not set
}

export const DEFAULT_OUTPUT_BRIGHTNESS = 100; // ControllerConnection.h:25 DEFAULT_BRIGHTNESS
export const DEFAULT_OUTPUT_GAMMA = 1.0; // ControllerConnection.h:29 DEFAULT_GAMMA

// A brightness above 100% cannot be driven and a negative one is off. A gamma
// that is not a positive number (pugixml reads unparsable text as 0) is taken
// as 1.0, so it cannot light a pixel whose byte is 0.
export function cleanBrightness(b: number): number {
  return Number.isFinite(b) ? Math.min(100, Math.max(0, b)) : DEFAULT_OUTPUT_BRIGHTNESS;
}

export function cleanGamma(g: number): number {
  return Number.isFinite(g) && g > 0 ? g : DEFAULT_OUTPUT_GAMMA;
}

// The per-model rule on a pixel port: the model's own value, else the controller's.
export function resolveControllerOutput(model: ModelOutputSettings, controller: ControllerDefaults | undefined): ControllerOutput {
  const pick = (own: number | undefined, ctrl: number | undefined, def: number): [number, OutputSource] =>
    own !== undefined ? [own, 'model'] : ctrl !== undefined ? [ctrl, 'controller'] : [def, 'default'];
  const [b, bFrom] = pick(model.brightness, controller?.brightness, DEFAULT_OUTPUT_BRIGHTNESS);
  const [g, gFrom] = pick(model.gamma, controller?.gamma, DEFAULT_OUTPUT_GAMMA);
  return {
    brightness: cleanBrightness(b),
    gamma: cleanGamma(g),
    brightnessFrom: bFrom,
    gammaFrom: gFrom,
    controller: controller?.name ?? '',
  };
}

// port of src-core/models/Pixels.cpp:170 __equivalentSerial (GetAllSerialTypes,
// compared lowercased) and :362-381 IsMatrixProtocol, IsPWMProtocol.
const SERIAL_PROTOCOLS = new Set([
  'dmx',
  'dmx512',
  'dmx-open',
  'opendmx',
  'dmx-pro',
  'lor',
  'lor enhanced',
  'renard',
  'genericserial',
  'pixelnet',
  'pixelnet-lynx',
  'pixelnet-open',
]);
const MATRIX_PROTOCOLS = new Set(['LED Panel Matrix', 'LED Panel Matrix - Hat/Cap/Cape', 'LED Panel Matrix - ColorLight', 'Virtual Matrix']);

// port of src-core/models/Pixels.cpp:337 IsPixelProtocol: the protocol,
// lowercased, is one of GetAllPixelTypes(false, true): __equivalentPixels
// (:122, the empty "no protocol" among them). The matrix names and "PWM" it
// also lists have capitals, which a lowercased protocol never matches. Unlike
// ControllerConnection::IsPixelProtocol (onPixelPort) it looks only at the name.
const PIXEL_PROTOCOLS = new Set([
  '',
  'ws2811', 'apa104', 'apa106', 'cs8812', 'ge8822', 'gs8202', 'gs8206', 'gs8208', 'ink1002', 'ink1003', 'lb1908', 'lpd1882',
  'lx1203', 'p9883', 'pl9823', 'sk6812', 'sk6813', 'sk6822', 'sm16703', 'sm16711', 'sm16712', 'tm1803', 'tm1804', 'tm1809',
  'tm1812', 'tm1914', 'ucs1903', 'ucs1904', 'ucs1909', 'ucs1912', 'ucs2903', 'ucs2909', 'ucs2912', 'ucs9812',
  'ws2812', 'ws2812b', 'ws2813', 'ws2815', 'ws2818',
  'tm18xx', 'ws281x', 'ws2811v1.4', 'ws2811 slow', 'gs820x', 'gs8206/8',
  '9pdot', '9pdot (16)', 'apa101', 'apa102', 'apa102c', 'hd107s', 'sk9822',
  'apa109', 'sk6812rgbw', 'sk6818', 'sm16704', 'sm16804', 'ucs2904', 'ws2814',
  'dm412', 'dmx512p', 'dmx512', 'ucs512', 'ws2822', 'dmx512p-4', 'ucs512c4', 'gece', 'gw6205',
  'd705', 'lpd1101', 'lpd6803', 'ucs6909', 'ucs6912s', 'lpd8803', 'lpd8806', 'lpd8809', 'ucs8812',
  'mib6020', 'my9221', 'my9291', 'p9813', 'sj1221', 'rgb+2', 'sm16716', 'sm16726', 'sm16714', 'spxl', 'spxl (16)',
  'cy3005', 'tls3001', 'tls3002', 'qed3001', 'tlc5973', 'tls3008', 'tm1814', 'tm1814a', 'tm1829', 'rm2021',
  'ucs8903', 'ucs8903 (16)', 'ucs8904', 'ucs8904 (16)', 'my9231', 'ws2801', 'ws2803', 'rgb+', 'rgbw+',
  'ucs7604', 'rgbw+2', 'sm16825', 'sm16825 (16)',
]);

export function isPixelProtocolName(protocol: string): boolean {
  return PIXEL_PROTOCOLS.has(asciiLower(protocol));
}

// std::transform(..., ::tolower) in the C locale: A-Z only.
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

// port of src-core/models/ControllerConnection.cpp:37-59: the member tests,
// which look at the port and the protocol's family. GetCtrlPort(1) is the
// port itself (GetPortSR returns _port for string 1).
export function connIsSerial(c: ModelConnection): boolean {
  return c.port !== 0 && SERIAL_PROTOCOLS.has(asciiLower(c.protocol));
}
export function connIsLEDPanelMatrix(c: ModelConnection): boolean {
  return c.port !== 0 && LED_PANEL_PROTOCOLS.has(c.protocol);
}
export function connIsVirtualMatrix(c: ModelConnection): boolean {
  return c.port !== 0 && c.protocol === 'Virtual Matrix';
}
export function connIsPixel(c: ModelConnection): boolean {
  return c.port !== 0 && !SERIAL_PROTOCOLS.has(asciiLower(c.protocol)) && !MATRIX_PROTOCOLS.has(c.protocol) && c.protocol !== 'PWM';
}
const LED_PANEL_PROTOCOLS = new Set(['LED Panel Matrix', 'LED Panel Matrix - Hat/Cap/Cape', 'LED Panel Matrix - ColorLight']);

// port of src-core/models/ControllerConnection.cpp:37 IsPixelProtocol, with
// :62 IsValid's Port > 0 (Rescan skips an invalid connection). An empty or
// unknown protocol counts as pixel, as in xLights.
export function onPixelPort(c: ModelConnection): boolean {
  return c.port > 0 && !SERIAL_PROTOCOLS.has(c.protocol.toLowerCase()) && !MATRIX_PROTOCOLS.has(c.protocol) && c.protocol !== 'PWM';
}

interface PortRule {
  merge?: boolean; // Falcon virtual strings
  firstBrightness?: boolean; // the port takes its first model's brightness
  firstGamma?: boolean; // and its gamma
  intGamma?: boolean; // the uploader keeps the gamma as an int (HinksPix.cpp:726)
  unsetBrightness?: number; // the port's brightness when its first model sets none (else the controller's default)
}

// Keyed by the controller's Vendor as Controller::SearchForNewVendor resolves
// it (src/core/controller-caps.ts resolveControllerVendor), as xLights picks
// the uploader from the resolved ControllerCaps' ConfigDriver
// (BaseController.cpp:75). An older vendor name ("AlphaPix", "Holiday Coro",
// "PixLite") reaches these rules only through the name it resolves to.
const PORT_RULES = new Map<string, PortRule>([
  ['Falcon', { merge: true }],
  ['HinksPix', { firstBrightness: true, firstGamma: true, intGamma: true }],
  ['SanDevices', { firstBrightness: true }],
  ['HolidayCoro', { firstBrightness: true }],
  ['Advatek', { firstBrightness: true, unsetBrightness: 100 }],
]);

export interface WiredModel {
  connection: ModelConnection;
  start1: number; // first channel, 1-based
  end1: number; // last channel
  controller: ControllerDefaults | undefined; // the one its start channel lands on
}

function passThrough(controller: ControllerDefaults | undefined): ControllerOutput {
  return {
    brightness: DEFAULT_OUTPUT_BRIGHTNESS,
    gamma: DEFAULT_OUTPUT_GAMMA,
    brightnessFrom: 'default',
    gammaFrom: 'default',
    controller: controller?.name ?? '',
  };
}

// Every model's output, with the per-port vendor rules. models should hold
// every model on the controllers, drawn or not, since a hidden model can start
// a port or a virtual string.
export function resolveWiredOutputs(models: readonly WiredModel[]): ControllerOutput[] {
  const out: ControllerOutput[] = [];
  // controller -> port -> model indices
  const ports = new Map<ControllerDefaults, Map<number, number[]>>();
  models.forEach((m, i) => {
    if (m.controller === undefined || !onPixelPort(m.connection)) {
      out.push(passThrough(m.controller));
      return;
    }
    out.push(resolveControllerOutput(m.connection, m.controller));
    if (!PORT_RULES.has(m.controller.vendor ?? '')) return;
    let byPort = ports.get(m.controller);
    if (byPort === undefined) ports.set(m.controller, (byPort = new Map()));
    const list = byPort.get(m.connection.port);
    if (list === undefined) byPort.set(m.connection.port, [i]);
    else list.push(i);
  });
  for (const [ctrl, byPort] of ports) {
    const rule = PORT_RULES.get(ctrl.vendor ?? '') as PortRule;
    for (const idx of byPort.values()) {
      // ControllerUploadData.cpp:36 compare_modelsc: smart remote, then start channel
      idx.sort((a, b) => models[a].connection.smartRemote - models[b].connection.smartRemote || models[a].start1 - models[b].start1 || a - b);
      if (rule.merge) virtualStrings(models, idx, ctrl, out);
      else firstOnPort(models, idx, ctrl, rule, out);
    }
  }
  return out;
}

// port of src-core/controllers/ControllerUploadData.cpp:582
// UDControllerPort::CreateVirtualStrings with mergeSequential, the break test at
// :652, and the string's settings taken from its first model (:707-760). Each
// model then gets its string's brightness and gamma, or the controller's
// defaults where the string sets none (Falcon.cpp:1201-1202 under full control).
function virtualStrings(models: readonly WiredModel[], idx: number[], ctrl: ControllerDefaults, out: ControllerOutput[]): void {
  interface VString {
    brightnessSet: boolean;
    brightness: number;
    gammaSet: boolean;
    gamma: number;
    endNulls: number;
    smartRemote: number;
    reverse: string;
    colourOrder: string;
    groupCount: number;
    zigZag: number;
  }
  let cur: VString | null = null;
  let lastEnd = 0;
  for (const i of idx) {
    const m = models[i];
    const c = m.connection;
    const reverse = c.reverse === undefined ? undefined : c.reverse === 1 ? 'Reverse' : 'Forward';
    const split =
      cur === null ||
      (c.brightness !== undefined && cur.brightness !== c.brightness) ||
      c.startNulls !== undefined ||
      c.endNulls !== undefined ||
      cur.endNulls !== 0 ||
      cur.smartRemote !== c.smartRemote ||
      (reverse === undefined && cur.reverse === 'Reverse') ||
      (reverse !== undefined && (cur.reverse !== reverse || cur.reverse === 'Reverse')) ||
      (c.colourOrder !== undefined && cur.colourOrder !== c.colourOrder) ||
      (c.gamma !== undefined && cur.gamma !== c.gamma) ||
      (c.groupCount !== undefined && cur.groupCount !== c.groupCount) ||
      c.zigZag !== undefined ||
      cur.zigZag !== 0 ||
      lastEnd + 1 !== m.start1;
    if (split || cur === null) {
      cur = {
        brightnessSet: c.brightness !== undefined,
        brightness: c.brightness ?? 0,
        gammaSet: c.gamma !== undefined,
        gamma: c.gamma ?? 0,
        endNulls: c.endNulls ?? 0,
        smartRemote: c.smartRemote,
        reverse: reverse ?? '',
        colourOrder: c.colourOrder ?? '',
        groupCount: c.groupCount ?? 0,
        zigZag: c.zigZag ?? 0,
      };
    }
    lastEnd = m.end1;
    const from = (own: number | undefined, value: number): OutputSource => (own === value ? 'model' : 'port');
    out[i] = {
      brightness: cleanBrightness(cur.brightnessSet ? cur.brightness : ctrl.brightness),
      gamma: cleanGamma(cur.gammaSet ? cur.gamma : ctrl.gamma),
      brightnessFrom: cur.brightnessSet ? from(c.brightness, cur.brightness) : 'controller',
      gammaFrom: cur.gammaSet ? from(c.gamma, cur.gamma) : 'controller',
      controller: ctrl.name,
    };
  }
}

// HinksPix, SanDevices, AlphaPix, PixLite: UDControllerPort::GetFirstModel
// (ControllerUploadData.cpp:293, the lowest smart remote and start channel)
// sets the whole port.
function firstOnPort(models: readonly WiredModel[], idx: number[], ctrl: ControllerDefaults, rule: PortRule, out: ControllerOutput[]): void {
  const first = idx[0];
  const fc = models[first].connection;
  for (const i of idx) {
    const o = out[i];
    if (rule.firstBrightness) {
      if (fc.brightness !== undefined) {
        o.brightness = cleanBrightness(fc.brightness);
        o.brightnessFrom = i === first ? 'model' : 'port';
      } else if (rule.unsetBrightness !== undefined) {
        o.brightness = rule.unsetBrightness;
        o.brightnessFrom = 'port';
      } else {
        o.brightness = cleanBrightness(ctrl.brightness);
        o.brightnessFrom = 'controller';
      }
    }
    if (rule.firstGamma) {
      if (fc.gamma !== undefined) {
        o.gamma = cleanGamma(rule.intGamma ? Math.trunc(fc.gamma) : fc.gamma);
        o.gammaFrom = i === first ? 'model' : 'port';
      } else {
        o.gamma = cleanGamma(ctrl.gamma);
        o.gammaFrom = 'controller';
      }
    }
  }
}

// One status line: where the drawn models' brightness comes from.
export function outputSummary(outputs: readonly ControllerOutput[]): string {
  let own = 0;
  let port = 0;
  let ctrl = 0;
  let none = 0;
  for (const o of outputs) {
    if (o.brightnessFrom === 'model') own++;
    else if (o.brightnessFrom === 'port') port++;
    else if (o.brightnessFrom === 'controller') ctrl++;
    else none++;
  }
  const models = (n: number): string => `${n} model${n === 1 ? '' : 's'}`;
  let line = `Controller brightness: its own on ${models(own)}`;
  if (port > 0) line += `, its port's on ${models(port)}`;
  line += `, the controller's default on ${models(ctrl)}`;
  if (none > 0) line += `, 100% on ${models(none)} not on a controller's pixel port`;
  return line;
}

// The light a pixel gives for one channel byte, 0..1 of full output (linear):
// the controller scales the byte by its gamma curve and its brightness, and the
// pixel's PWM duty, so its light, follows that value linearly.
export function controllerLevel(byte: number, brightness: number, gamma: number): number {
  if (byte <= 0) return 0;
  return (cleanBrightness(brightness) / 100) * Math.pow(Math.min(byte, 255) / 255, cleanGamma(gamma));
}

// An sRGB byte as linear light, the reading the cinematic look gives a colour
// with the switch off (src/web/render/glow.ts srgbToLinear).
export function srgbByteToLinear(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// One row of the cinematic look's output table: for each displayed byte v
// (0..255) and channel, the light the pixel gives, 4 floats per v (r, g, b, 0).
//
// Which value is scaled: the cinematic look reads the faithful colour texture,
// which holds the node's decoded colour after the model's dimming curve has
// been reversed (src/core/color.ts makeNodeColourPipeline, after
// Model.cpp:3389 DisplayModelOnWindow). A controller receives the .fseq byte,
// which xLights wrote with the dimming curve applied (PixelBuffer.cpp:2788
// GetColors, curve->apply). So each displayed value goes through the curve's
// forward table first, back to the byte the controller receives, and then
// through the controller's gamma and brightness.
//
// For RGB, white, single red/green/blue and RGBW nodes each displayed
// component is a channel byte (or, for RGBW, the white byte on all three), so
// that is exact apart from RGBW's mixed modes. A custom-colour or superstring
// node has one byte per bulb, and its displayed colour is the bulb's colour
// (bulb, its full scale) times byte/255 (Node.h:459, Node.cpp:345). Its byte
// is then the component's share of the bulb's (v * 255 / bulb), and the light
// is the controller's level of that byte times the bulb's colour read as sRGB,
// so a controller at 100% and 1.0 changes how bright the bulb is, never its hue.
export function outputTableRow(
  out: Float32Array,
  row: number,
  o: { brightness: number; gamma: number },
  curve: ReverseCurve | null,
  bulb: ArrayLike<number> | null = null,
): void {
  const base = row * 256 * 4;
  const fwd = curve ? [curve.forward.r, curve.forward.g, curve.forward.b] : null;
  for (let k = 0; k < 3; k++) {
    const full = bulb ? bulb[k] : 255;
    const fullLight = bulb ? srgbByteToLinear(full) : 1;
    for (let v = 0; v < 256; v++) {
      const sent = fwd ? fwd[k][v] : v;
      let light: number;
      if (bulb === null) light = controllerLevel(sent, o.brightness, o.gamma);
      else if (full === 0) light = 0;
      else light = controllerLevel(Math.min(255, Math.round((sent * 255) / full)), o.brightness, o.gamma) * fullLight;
      out[base + v * 4 + k] = light;
    }
  }
  for (let v = 0; v < 256; v++) out[base + v * 4 + 3] = 0;
}
