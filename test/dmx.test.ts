// The DMX Floodlight, Flood Area, General and Servo models: the colour and
// servo arithmetic, worked by hand from xLights' code, and the show's per
// frame drawing. test/xlights-oracle.test.ts compares whole frames with what
// xLights draws; these name the rules one at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DmxColorAbilityRGB, getChannelValue, isShutterOpen } from '../src/core/dmx/abilities.ts';
import { Servo } from '../src/core/dmx/servo.ts';
import { DMX_LINES, DMX_TEXTURE, DMX_TRIANGLES, DmxGeometry } from '../src/core/dmx/draw.ts';
import { makeNodeDecoder } from '../src/core/color.ts';
import { buildShow, LIGHT_SHAPE, loadShowLayout } from '../src/core/show.ts';
import { modelXml, rgbeffectsXml, dmxFloodShape, dmxGeneralShape, dmxServoShape } from '../src/core/show-writer.ts';

const rgb = (red: number[]): Uint8Array => Uint8Array.from(red.flatMap((v) => [v, v, v]));

test('RGB colour: red, green and blue channels, a lit white channel instead, white with none set up', () => {
  const c = new DmxColorAbilityRGB(1, 2, 3, 4);
  // DmxColorAbilityRGB::GetColor: white black, so red, green and blue.
  let nodes = Uint8Array.of(200, 100, 50, 0);
  assert.deepEqual(c.getColor(nodes, rgb([...nodes]), 0, 0), [200, 100, 50, 255]);
  // A white channel that is not black is the colour on its own.
  nodes = Uint8Array.of(200, 100, 50, 90);
  assert.deepEqual(c.getColor(nodes, rgb([...nodes]), 0, 0), [90, 90, 90, 255]);
  // Only white set up: white.
  const w = new DmxColorAbilityRGB(0, 0, 0, 1);
  assert.deepEqual(w.getColor(Uint8Array.of(77), rgb([77]), 0, 0), [77, 77, 77, 255]);
  // None: xlWHITE, the beam_color it starts from.
  const none = new DmxColorAbilityRGB(0, 0, 0, 0);
  assert.deepEqual(none.getColor(Uint8Array.of(5), rgb([5]), 0, 0), [255, 255, 255, 255]);
});

test('RGB colour: black takes the black transparency, any other colour the transparency', () => {
  const c = new DmxColorAbilityRGB(1, 2, 3, 0);
  // Model::ApplyTransparency: alpha = (100 - t) * 255 / 100, truncated.
  assert.equal(c.getColor(Uint8Array.of(0, 0, 0), rgb([0, 0, 0]), 20, 50)[3], 127);
  assert.equal(c.getColor(Uint8Array.of(1, 0, 0), rgb([1, 0, 0]), 20, 50)[3], 204);
});

test('RGB colour: a channel past the model makes the ability invalid', () => {
  assert.equal(new DmxColorAbilityRGB(1, 2, 3, 0).isValid(3), true);
  assert.equal(new DmxColorAbilityRGB(1, 2, 9, 0).isValid(3), false);
});

test('a DMX node whose file names a multi-channel string type reads RGBW from its own channel on', () => {
  // DmxModel::InitModel sets Single Color White after Setup read "RGB Nodes":
  // the nodes are NodeClassRGBW in RGB order, white byte first, RGB only.
  const d = makeNodeDecoder({ stringType: 'RGB Nodes', rgbwHandling: '', customColor: '', superStringColours: [] }, true);
  assert.equal(d.channelsPerNode, 1);
  const out = new Uint8Array(3);
  d.decode(Uint8Array.of(200, 100, 50, 0), 0, out);
  assert.deepEqual([...out], [100, 50, 0]);
  const white = makeNodeDecoder({ stringType: 'Single Color White', rgbwHandling: '', customColor: '', superStringColours: [] }, true);
  white.decode(Uint8Array.of(200, 100), 0, out);
  assert.deepEqual([...out], [200, 200, 200]);
});

test('channel values: 8 bit, 16 bit coarse then fine, and past the end 0', () => {
  const nodes = Uint8Array.of(1, 2, 3);
  assert.equal(getChannelValue(nodes, 1, false), 2);
  assert.equal(getChannelValue(nodes, 1, true), 0x0203);
  assert.equal(getChannelValue(nodes, 2, true), 0);
  assert.equal(getChannelValue(nodes, -1, false), 0);
});

test('the shutter is open at or above its threshold, and with no shutter channel', () => {
  assert.equal(isShutterOpen({ channel: 2, threshold: 128, onValue: 0 }, Uint8Array.of(0, 127)), false);
  assert.equal(isShutterOpen({ channel: 2, threshold: 128, onValue: 0 }, Uint8Array.of(0, 128)), true);
  assert.equal(isShutterOpen({ channel: 0, threshold: 128, onValue: 0 }, Uint8Array.of(0)), true);
});

test('servo position: limits, range, a 0 that holds the last value, and 8 bit clamping the limits', () => {
  const s = new Servo(false);
  s.minLimit = 100;
  s.maxLimit = 300;
  s.rangeOfMotion = 90;
  // Servo::PositionForValue: (1 - (v - min) / (max - min)) * range - range.
  assert.equal(s.getPosition(100), 0);
  assert.equal(s.getPosition(300), -90);
  assert.equal(s.getPosition(200), -45);
  // Below the minimum is the minimum.
  assert.equal(s.getPosition(50), 0);
  // 0 holds the last value drawn (50 clamped to 100): position 0.
  s.getPosition(300);
  assert.equal(s.getPosition(0), -90);
  assert.equal(s.getPositionConst(0), -90);
  // A fresh copy holds nothing: 0 is clamped up to the minimum.
  assert.equal(s.fresh().getPosition(0), 0);
  // Servo::Set16Bit(false) brings both limits to 255 at most.
  s.set16Bit(false);
  assert.deepEqual([s.minLimit, s.maxLimit], [100, 255]);
});

function layoutOf(shapes: ReturnType<typeof dmxGeneralShape>[], is3d = true) {
  const models = shapes.flatMap((shape, i) => modelXml({ shape, name: `M${i}`, xlId: `m${i}`, pixelSize: 2, startChannel: String(1 + i * 10) }));
  let xml = rgbeffectsXml({ models });
  if (!is3d) xml = xml.replace('<xrgb>', '<xrgb><settings><LayoutMode3D value="0"/></settings>');
  return loadShowLayout(xml, undefined);
}

test('a show draws its DMX models from raw frame bytes, never as lights', () => {
  const layout = layoutOf([dmxGeneralShape(3, [0, 0, 0], [100, 100, 10]), dmxFloodShape('DmxFloodlight', 3, [200, 0, 0], [50, 50, 1])]);
  assert.deepEqual(layout.skipped, []);
  const show = buildShow(layout, { storedOffset: (abs) => abs });
  assert.deepEqual(show.dmxModels, ['M0', 'M1']);
  for (let i = 0; i < show.pixels.style.length; i++) assert.equal(show.pixels.style[i], LIGHT_SHAPE);
  const g = new DmxGeometry();
  const frame = new Uint8Array(64);
  frame.set([255, 0, 128], 0);
  frame.set([10, 20, 30], 10);
  show.fillDmx(frame, g, () => true);
  const [general, flood] = g.models;
  // DmxGeneral::DrawModel: the frame (4 rects) and one bar per channel, 6 vertices each.
  assert.deepEqual(general.solid.map((c) => [c.kind, c.count]), [[DMX_TRIANGLES, 7 * 6]]);
  // DmxFloodlight: one fan in the transparent program, coloured by its channels.
  assert.equal(flood.transparent.length, 1);
  // The centre is the colour; the rim fades to alpha 0 (not the solid circle style).
  const { first, count } = flood.transparent[0];
  const colours = new Set<string>();
  for (let v = first; v < first + count; v++) colours.add(g.col.subarray(v * 4, v * 4 + 4).join(','));
  assert.deepEqual([...colours].sort(), ['10,20,30,0', '10,20,30,255']);
});

test('a servo whose pictures are not loaded draws the red cross in their place', () => {
  const layout = layoutOf([dmxServoShape('base.png', 'arm.png', 90, [0, 0, 0], [100, 100, 100])]);
  const show = buildShow(layout, { storedOffset: (abs) => abs });
  assert.deepEqual(show.dmxImages, ['base.png', 'arm.png']);
  const g = new DmxGeometry();
  show.fillDmx(new Uint8Array(8), g, (f) => f === 'base.png');
  assert.deepEqual(
    g.models[0].transparent.map((c) => c.kind),
    [DMX_TEXTURE],
    'DmxImage::Draw: a missing picture whose pair loaded draws nothing',
  );
  show.fillDmx(new Uint8Array(8), g, () => false);
  const kinds = g.models[0].transparent.map((c) => c.kind);
  assert.ok(kinds.length > 0 && kinds.every((k) => k === DMX_LINES), `drawn: ${kinds}`);
});

test('the legacy DMX types and the DMX types not drawn yet are skipped, each with its reason', () => {
  const model = (name: string, displayAs: string, start: number): string =>
    `    <model name="${name}" DisplayAs="${displayAs}" StringType="Single Color White" StartChannel="${start}" DmxChannelCount="4" LayoutGroup="Default"/>`;
  const xml = rgbeffectsXml({
    models: [
      model('Old Dmx', 'DMX', 1),
      model('Old Head', 'DmxMovingHead3D', 11),
      model('Head', 'DmxMovingHead', 21),
      model('Head Adv', 'DmxMovingHeadAdv', 31),
      model('Servo 3D', 'DmxServo3d', 41),
      model('Skull', 'DmxSkull', 51),
      model('Flood', 'DmxFloodlight', 61),
    ],
  });
  const layout = loadShowLayout(xml, undefined);
  const reasons = Object.fromEntries(layout.skipped.map((s) => [s.name, s.reason]));
  assert.match(reasons['Old Dmx'], /legacy DisplayAs "DMX"/);
  assert.match(reasons['Old Head'], /legacy DisplayAs "DmxMovingHead3D"/);
  for (const name of ['Head', 'Head Adv', 'Servo 3D', 'Skull']) assert.match(reasons[name], /no builder/, name);
  assert.equal(reasons.Flood, undefined);
  assert.deepEqual(
    layout.models.map((m) => m.name),
    ['Flood'],
  );
});
