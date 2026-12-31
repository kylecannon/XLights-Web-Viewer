// The DMX Servo 3D and Skull (src/core/dmx/servo3d-draw.ts, skull-draw.ts,
// src/core/geometry/dmx.ts buildDmxServo3d and buildDmxSkull): what they
// read from their element, the counts and links they refuse or hold, the box
// they are clicked and framed by, and draws that stay bounded on absurd
// layout values. What they draw, frame by frame, is checked against xLights
// in test/xlights-oracle.test.ts (layouts/dmx-servo3d*.xml, dmx-skull*.xml).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { dmxServo3dShape, dmxSkullShape, modelXml, rgbeffectsXml } from '../src/core/show-writer.ts';
import type { Shape } from '../src/core/show-writer.ts';
import { DMX_LINES, DMX_MESH, DmxGeometry } from '../src/core/dmx/draw.ts';
import type { DmxCall, DmxMeshLookup } from '../src/core/dmx/draw.ts';
import type { DmxServo3dSpec, DmxSkullSpec } from '../src/core/dmx/model.ts';
import { dmxMeshFiles, SKULL_JAW, SKULL_PAN } from '../src/core/dmx/model.ts';
import { builtinMeshByName, builtinMeshByPath } from '../src/core/dmx/mesh-files.ts';
import { servo3dScale } from '../src/core/dmx/servo3d-draw.ts';
import { parseObj } from '../src/web/mesh.ts';

const MESHES = path.join(import.meta.dirname, '..', 'src', 'web', 'meshobjects');
// Every channel stored where the sequence would hold it.
const STORED = { storedOffset: (c: number) => c };

function layoutWith(shape: Shape, is3d = true, blackTransparency = 0) {
  let xml = rgbeffectsXml({ models: modelXml({ shape, name: 'Prop', xlId: 'p', pixelSize: 2, startChannel: '1', blackTransparency }) });
  xml = xml.replace('<xrgb>', `<xrgb><settings><LayoutMode3D value="${is3d ? 1 : 0}"/></settings>`);
  return loadShowLayout(xml, undefined);
}

function withAttrs(s: Shape, attrs: [string, string][], children?: string[]): Shape {
  const keep = s.attrs.filter(([k]) => !attrs.some(([a]) => a === k));
  return { ...s, attrs: [...keep, ...attrs], children: children ?? s.children };
}

function servo3d(attrs: [string, string][] = [], children?: string[]): Shape {
  return withAttrs(dmxServo3dShape([0, 0, 0], 1), attrs, children);
}

function skull(attrs: [string, string][] = [], children?: string[]): Shape {
  return withAttrs(dmxSkullShape([0, 0, 0], 100), attrs, children);
}

function servo3dSpec(shape: Shape): DmxServo3dSpec {
  const layout = layoutWith(shape);
  assert.deepEqual(layout.skipped, []);
  const spec = layout.models[0].built.dmx;
  assert.ok(spec && spec.kind === 'servo3d');
  return spec;
}

function skullSpec(shape: Shape): DmxSkullSpec {
  const layout = layoutWith(shape);
  assert.deepEqual(layout.skipped, []);
  const spec = layout.models[0].built.dmx;
  assert.ok(spec && spec.kind === 'skull');
  return spec;
}

// Every built-in mesh's bounds, read from the shipped file.
const bounds = new Map<string, ReturnType<typeof parseObj>['bounds']>();
const builtinLookup: DmxMeshLookup = (file) => {
  const rel = builtinMeshByPath(file) ?? builtinMeshByName(file);
  if (rel === null) return null;
  let b = bounds.get(rel);
  if (b === undefined) {
    b = parseObj(fs.readFileSync(path.join(MESHES, rel), 'utf8')).bounds;
    bounds.set(rel, b);
  }
  return b;
};

// One frame of the model's draw, as the show draws it.
function draw(shape: Shape, frame: number[], meshes: DmxMeshLookup | null = builtinLookup, is3d = true, blackTransparency = 0): { solid: DmxCall[]; transparent: DmxCall[] } {
  const show = buildShow(layoutWith(shape, is3d, blackTransparency), STORED);
  const g = new DmxGeometry();
  show.fillDmx(Uint8Array.from(frame), g, () => false, 0, meshes);
  return g.models[0];
}

const kinds = (calls: DmxCall[]): string[] => calls.map((c) => (c.kind === DMX_MESH ? `mesh ${c.image.split('/').pop()}${c.wire ? ' wire' : ''}` : c.kind === DMX_LINES ? 'cross' : `kind ${c.kind}`));

test('a Servo 3D reads its servos, its static and motion meshes, which mesh sets its size, and its links', () => {
  const spec = servo3dSpec(servo3d());
  assert.equal(spec.servos.length, 2);
  assert.deepEqual(spec.servos.map((s) => [s.channel, s.isRotate(), s.rangeOfMotion]), [[1, true, 180], [3, true, 90]]);
  assert.deepEqual(spec.statics.map((m) => [m.file.split('/').pop(), m.controlsSize]), [['MovingHeadBase.obj', true]]);
  // The first static mesh has a file, so no motion mesh sets the size.
  assert.deepEqual(spec.motions.map((m) => [m.file.split('/').pop(), m.controlsSize]), [['MovingHeadYoke.obj', false], ['MovingHead.obj', false]]);
  assert.deepEqual(spec.servoLinks, [-1, -1]);
  assert.deepEqual(spec.meshLinks.slice(0, 3), [-1, 0, -1]);
  assert.equal(spec.meshLinks.length, 24);
  assert.deepEqual(dmxMeshFiles(spec).map((f) => f.split('/').pop()), ['MovingHeadBase.obj', 'MovingHeadYoke.obj', 'MovingHead.obj']);
});

test('a Servo 3D makes the servos and meshes its file leaves out: servo i on channel i * 2 + 1, limits held to 255 at 8 bits', () => {
  const spec = servo3dSpec(servo3d([['NumServos', '3'], ['NumStatic', '2'], ['NumMotion', '3'], ['Bits16', '0'], ['DmxChannelCount', '1']], ['<Servo2 Channel="7" MaxLimit="9000"/>']));
  assert.deepEqual(spec.servos.map((s) => [s.channel, s.minLimit, s.maxLimit, s.is16Bit]), [[1, 1, 255, false], [7, 1, 255, false], [5, 1, 255, false]]);
  assert.deepEqual(spec.statics.map((m) => [m.file, m.controlsSize]), [['', true], ['', true]]);
  assert.deepEqual(spec.motions.map((m) => [m.file, m.controlsSize]), [['', true], ['', true], ['', true]]);
  // The channel count rises to one per servo at 8 bits.
  const layout = layoutWith(servo3d([['NumServos', '3'], ['Bits16', '0'], ['DmxChannelCount', '1']]));
  assert.equal(layout.models[0].built.nodes.length, 3);
  assert.match(layout.models[0].built.warnings.join('\n'), /raised to 3/);
});

test('a Servo 3D link: "Mesh N" names mesh N, its own number none, "Mesh 0" none, a short value Mesh 1, a negative 1', () => {
  const links = (v: string): number => servo3dSpec(servo3d([['NumServos', '3'], ['NumMotion', '3'], ['Mesh3Linkage', v]])).meshLinks[2];
  assert.equal(links('Mesh 2'), 1);
  assert.equal(links('Mesh 3'), -1);
  assert.equal(links('Mesh 0'), -1);
  assert.equal(links('Mesh'), 0);
  assert.equal(links('Mesh -4'), 0);
  assert.equal(links('Mesh 4294967298'), 1); // the low 32 bits
  assert.equal(links('Mesh 99999999999999999999'), 0); // -1, past the end of a long
  const spec = servo3dSpec(servo3d([['Servo1Linkage', 'Mesh 2']]));
  assert.deepEqual(spec.servoLinks, [1, -1]);
});

test('a Servo 3D refuses a negative servo, static or motion count and more than 1024 static meshes, and holds 25 servos to 24', () => {
  for (const [attr, value] of [['NumServos', '-1'], ['NumStatic', '-1'], ['NumStatic', '1025'], ['NumStatic', '2147483647'], ['NumMotion', '-3']]) {
    const layout = layoutWith(servo3d([[attr, value]]));
    assert.equal(layout.models.length, 0, `${attr}=${value}`);
    assert.match(layout.skipped[0].reason, new RegExp(attr), `${attr}=${value}`);
  }
  const spec = servo3dSpec(servo3d([['NumServos', '1000000'], ['NumMotion', '1000000']]));
  assert.equal(spec.servos.length, 24);
  assert.equal(spec.motions.length, 24);
  const none = servo3dSpec(servo3d([['NumServos', '0'], ['NumStatic', '0']], ['<StaticMesh ObjFile="x.obj"/>', '<MotionMesh ObjFile="y.obj"/>']));
  assert.deepEqual([none.servos.length, none.statics.length, none.motions.length], [0, 0, 0]);
  // Past the 24 xLights' settings dialog allows, as a hand-edited file can be: all drawn, as xLights draws them.
  const many = servo3d([['NumStatic', '25']], Array.from({ length: 25 }, (_, i) => `<StaticMesh${i + 1} ObjFile="/meshobjects/SimpleMovingHead/MovingHeadBase.obj"/>`));
  assert.equal(servo3dSpec(many).statics.length, 25);
  assert.equal(kinds(draw(many, [0, 1, 0, 1]).solid).filter((k) => k === 'mesh MovingHeadBase.obj').length, 25);
  assert.equal(servo3dSpec(servo3d([['NumStatic', '1024']])).statics.length, 1024);
});

test('a Servo 3D draws its static mesh, then its motion meshes, the head carried by the yoke it is linked to', () => {
  const d = draw(servo3d(), [0, 1, 0, 1]);
  assert.deepEqual(kinds(d.solid), ['mesh MovingHeadBase.obj', 'mesh MovingHeadYoke.obj', 'mesh MovingHead.obj']);
  assert.deepEqual(kinds(d.transparent), kinds(d.solid));
  // Servo 1 at the far end turns the yoke, and the head with it, 180 degrees about y.
  const turned = draw(servo3d(), [255, 255, 0, 1]);
  const yoke0 = d.solid[1].matrix as Float64Array;
  const yoke1 = turned.solid[1].matrix as Float64Array;
  const head1 = turned.solid[2].matrix as Float64Array;
  assert.ok(Math.abs(yoke1[0] + yoke0[0]) < 1e-3 && Math.abs(yoke1[10] + yoke0[10]) < 1e-3, `yoke x and z axes reversed: ${yoke1[0]}, ${yoke1[10]}`);
  assert.ok(Math.abs(head1[12] - (d.solid[2].matrix as Float64Array)[12]) < 1e-3, 'the head stays above the yoke');
  // With no mesh loaded, each mesh's place shows the red cross (show_empty).
  const empty = draw(servo3d(), [0, 1, 0, 1], null);
  assert.deepEqual(kinds(empty.solid), ['cross', 'cross']);
});

test('a Servo 3D whose servos need more channels than it has draws the red cross only', () => {
  const d = draw(servo3d([], ['<Servo1 Channel="9" ServoStyle="Rotate Y"/>']), [0, 0, 0, 0]);
  assert.deepEqual(kinds(d.solid), ['cross']);
  assert.deepEqual(d.transparent, []);
});

test('two meshes of different sizes that set a Servo 3D\'s size reset its scale to 1, as xLights does on every draw', () => {
  const two = servo3dSpec(
    servo3d([['NumStatic', '2'], ['ScaleX', '3'], ['ScaleY', '4'], ['ScaleZ', '5']], [
      '<StaticMesh1 ObjFile=""/>',
      '<StaticMesh2 ObjFile="/meshobjects/SimpleMovingHead/MovingHeadBase.obj"/>',
      '<MotionMesh1 ObjFile="/meshobjects/SimpleMovingHead/MovingHeadYoke.obj"/>',
    ]),
  );
  assert.deepEqual([two.statics[1].controlsSize, two.motions[0].controlsSize], [true, true]);
  assert.deepEqual(servo3dScale(two, builtinLookup), [1, 1, 1]);
  // Only one of them loaded: no other size to reset it.
  const one: DmxMeshLookup = (f) => (f.endsWith('Base.obj') ? builtinLookup(f) : null);
  assert.deepEqual(servo3dScale(two, one), [3, 4, 5]);
  assert.deepEqual(servo3dScale(servo3dSpec(servo3d([['ScaleX', '3']])), builtinLookup), [3, 1, 1]);
});

test('a scale reset that first happens late in the second draw still holds for the static meshes and the translate servos of a steady frame', () => {
  // The 3-wide mesh, then the 1-wide one: 1 wide never resets, so the reset
  // comes only when the 3-wide one follows it, the second draw's last motion
  // mesh to set the size. From the next draw on, the scale is 1 throughout.
  const shape = servo3d([['NumServos', '3'], ['NumStatic', '1'], ['NumMotion', '3'], ['ScaleX', '5'], ['ScaleY', '5'], ['ScaleZ', '5']], [
    '<StaticMesh1 ObjFile=""/>',
    '<MotionMesh1 ObjFile="a.obj"/>',
    '<MotionMesh2 ObjFile=""/>',
    '<MotionMesh3 ObjFile="unit.obj"/>',
    '<Servo1 Channel="1" ServoStyle="Translate X" RangeOfMotion="40"/>',
  ]);
  const spec = servo3dSpec(shape);
  assert.deepEqual(spec.motions.map((m) => m.controlsSize), [true, false, true]);
  const sized: DmxMeshLookup = (f) =>
    f === 'a.obj' ? { min: [-1.5, -1.5, -1.5], max: [1.5, 1.5, 1.5] } : f === 'unit.obj' ? { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] } : null;
  assert.deepEqual(servo3dScale(spec, sized), [1, 1, 1]);
  // Servo 1 slides mesh 1 by its whole position, not a 25th of it.
  const at0 = draw(shape, [0, 0, 0, 0, 0, 0], sized);
  const at255 = draw(shape, [255, 255, 0, 0, 0, 0], sized);
  assert.deepEqual(kinds(at0.solid), ['mesh a.obj', 'mesh unit.obj']);
  const moved = (at255.solid[0].matrix as Float64Array)[12] - (at0.solid[0].matrix as Float64Array)[12];
  const travel = spec.servos[0].getPositionConst(65535) - spec.servos[0].getPositionConst(0);
  assert.ok(travel !== 0 && Math.abs(Math.abs(moved) - Math.abs(travel)) < 1e-3, `moved ${moved}, servo travel ${travel}`);
});

test('a Servo 3D is clicked by its size mesh\'s box at the scale it is drawn at, and framed round its meshes at rest', () => {
  const show = buildShow(layoutWith(servo3d([['ScaleX', '2'], ['ScaleY', '2'], ['ScaleZ', '2']])), STORED);
  const b = builtinLookup('MovingHeadBase.obj');
  assert.ok(b);
  const hit = show.dmxHitBoxes(builtinLookup)[0];
  assert.ok(hit);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(hit.max[k] - hit.min[k] - 2 * (b.max[k] - b.min[k])) < 1e-3, `side ${k}`);
  assert.equal(show.dmxHitBoxes(() => null)[0], undefined);
  const reach = show.dmxMeshReach(builtinLookup)[0];
  assert.ok(reach && reach.max[1] > hit.max[1], 'the head reaches above the base');
  // Framing draws with servos of its own: the show's still hold nothing.
  const g = new DmxGeometry();
  show.fillDmx(new Uint8Array(4), g, () => false, 0, builtinLookup);
  const rest = g.models[0].solid[1].matrix as Float64Array;
  show.fillDmx(Uint8Array.of(255, 255, 0, 1), g, () => false, 25, builtinLookup);
  show.dmxMeshReach(builtinLookup);
  show.fillDmx(new Uint8Array(4), g, () => false, 50, builtinLookup);
  assert.notDeepEqual(g.models[0].solid[1].matrix, rest, 'a 0 holds the last value drawn');
});

test('a Skull reads its servos with its defaults where the file has none, the file\'s values unclamped where it has them', () => {
  const spec = skullSpec(skull([['Bits16', '0'], ['HasNod', '0'], ['DmxPanOrient', '45']], ['<JawServo Channel="1" RangeOfMotion="-30"/>', '<HeadMesh ObjFile="head.obj" Brightness="150" ScaleX="-2" RotateY="400"/>']));
  // A servo the file has keeps its limits at 8 bits (DeserializeServo after Set16Bit).
  assert.deepEqual([spec.servos[SKULL_JAW].channel, spec.servos[SKULL_JAW].minLimit, spec.servos[SKULL_JAW].maxLimit], [1, 1, 65535]);
  assert.equal(spec.servos[SKULL_JAW].style, 0); // no ServoStyle: Translate X
  // One it does not have is held to 255.
  assert.deepEqual([spec.servos[SKULL_PAN].channel, spec.servos[SKULL_PAN].minLimit, spec.servos[SKULL_PAN].maxLimit], [3, 255, 255]);
  assert.deepEqual(spec.has, [true, true, true, false, true, true]);
  assert.deepEqual(spec.orient, [0, 45, -20, 29, 35, -35]);
  assert.deepEqual([spec.head.file, spec.head.brightness, spec.head.scale[0], spec.head.rotate[1]], ['head.obj', 150, -2, 400]);
  assert.deepEqual([spec.jaw.file, spec.eyeL.file, spec.eyeR.file], ['/meshobjects/Skull/SkullJaw.obj', '/meshobjects/Skull/Eyeball.obj', '/meshobjects/Skull/Eyeball.obj']);
  assert.ok([spec.head, spec.jaw, spec.eyeL, spec.eyeR].every((m) => !m.controlsSize && !m.meshOnly));
  assert.ok(Object.values(skullSpec(skull([['MeshOnly', '1']]))).filter((v) => typeof v === 'object' && v !== null && 'meshOnly' in v).every((m) => (m as { meshOnly: boolean }).meshOnly));
});

test('a Skull draws its head, jaw and eyes, the eyes\' EyeColor the RGB channels, or black with the black transparency without colour', () => {
  const frame = [1, 244, 2, 238, 2, 128, 2, 88, 3, 32, 2, 188, 0, 0, 255, 30, 220, 60];
  const d = draw(skull(), frame);
  assert.deepEqual(kinds(d.solid), ['mesh SkullHead.obj', 'mesh SkullJaw.obj', 'mesh Eyeball.obj', 'mesh Eyeball.obj']);
  assert.deepEqual(d.solid.map((c) => c.colors ?? null), [null, null, [{ material: 'EyeColor', rgba: [30, 220, 60, 255] }], [{ material: 'EyeColor', rgba: [30, 220, 60, 255] }]]);
  const dark = draw(skull([['HasColor', '0']]), frame, builtinLookup, true, 40);
  assert.deepEqual(dark.solid[2].colors, [{ material: 'EyeColor', rgba: [0, 0, 0, 153] }]);
  // The head is scaled to 1 wide: its matrix's x axis is the model's scale times 0.7 over the head's width.
  const head = builtinLookup('SkullHead.obj');
  assert.ok(head);
  const m = draw(skull([['HasPan', '0'], ['HasTilt', '0'], ['HasNod', '0'], ['DmxPanOrient', '0'], ['DmxTiltOrient', '0'], ['DmxNodOrient', '0']]), frame).solid[0].matrix as Float64Array;
  assert.ok(Math.abs(m[0] - (100 * 0.7) / (head.max[0] - head.min[0])) < 1e-3, `x scale ${m[0]}`);
  // A colour channel or a servo past the channel count: the red cross.
  assert.deepEqual(kinds(draw(skull([['DmxBlueChannel', '30']]), frame).solid), ['cross']);
  assert.deepEqual(kinds(draw(skull([['DmxEyeBrtChannel', '19']]), frame).solid), ['cross']);
  assert.deepEqual(kinds(draw(skull([], ['<NodServo Channel="19"/>']), frame).solid), ['cross']);
  assert.deepEqual(kinds(draw(skull([['HasNod', '0']], ['<NodServo Channel="19"/>']), frame).solid).length, 4);
});

test('an 8-bit Skull without a servo element draws nothing of what that servo moves, and is framed round the rest', () => {
  const names = ['JawServo', 'PanServo', 'TiltServo', 'NodServo', 'EyeUpDownServo', 'EyeLeftRightServo'];
  const finite = (c: DmxCall): boolean => Array.from(c.matrix ?? []).every(Number.isFinite);
  const seen: Record<string, boolean[]> = {};
  for (const missing of names) {
    // The others at 0..255, so only the missing one's limits are held to 255/255.
    const kids = names.filter((n) => n !== missing).map((n) => `<${n} Channel="${names.indexOf(n) * 2 + 1}" MinLimit="0" MaxLimit="255"/>`);
    const shape = skull([['Bits16', '0']], kids);
    const d = draw(shape, new Array(18).fill(100));
    assert.deepEqual(kinds(d.solid), ['mesh SkullHead.obj', 'mesh SkullJaw.obj', 'mesh Eyeball.obj', 'mesh Eyeball.obj']);
    seen[missing] = d.solid.map(finite);
    const reach = buildShow(layoutWith(shape), STORED).dmxMeshReach(builtinLookup)[0];
    assert.equal(reach !== undefined, seen[missing][0], `${missing}: framed round the head when it is drawn`);
  }
  // The head carries the jaw and eyes: without pan, tilt or nod none is drawn.
  assert.deepEqual(seen, {
    JawServo: [true, false, true, true],
    PanServo: [false, false, false, false],
    TiltServo: [false, false, false, false],
    NodServo: [false, false, false, false],
    EyeUpDownServo: [true, true, false, false],
    EyeLeftRightServo: [true, true, false, false],
  });
  // Without the jaw, framing still takes in the head and eyes drawn above the model's box.
  const reach = buildShow(layoutWith(skull([['Bits16', '0']], names.slice(1).map((n, i) => `<${n} Channel="${i * 2 + 3}" MinLimit="0" MaxLimit="255"/>`))), STORED).dmxMeshReach(builtinLookup)[0];
  assert.ok(reach && reach.max[1] > 60, `reach ${JSON.stringify(reach)}`);
});

test('absurd Servo 3D and Skull values draw in bounded time: huge, infinite, zero and negative counts, links, limits, scales and angles', () => {
  const started = Date.now();
  const s3 = servo3d(
    [['NumServos', '1000000000'], ['NumMotion', '2147483647'], ['NumStatic', '24'], ['ScaleX', '0'], ['ScaleY', '1e39'], ['ScaleZ', '-1e30'], ['RotateY', '1e39']]
      .concat(Array.from({ length: 24 }, (_, i) => [`Mesh${i + 1}Linkage`, `Mesh ${((i + 1) % 24) + 1}`] as [string, string]))
      .concat(Array.from({ length: 24 }, (_, i) => [`Servo${i + 1}Linkage`, `Mesh ${i === 0 ? '4294967297' : '-2147483648'}`] as [string, string])) as [string, string][],
    [
      '<Servo1 Channel="2147483647" MinLimit="-2147483648" MaxLimit="2147483647" RangeOfMotion="1e39" PivotOffsetX="nan" ServoStyle="Rotate X"/>',
      '<Servo2 Channel="1" MinLimit="5" MaxLimit="5" RangeOfMotion="-1e39" ServoStyle="Translate Z"/>',
      '<MotionMesh1 ObjFile="/meshobjects/SimpleMovingHead/MovingHead.obj" ScaleX="1e39" ScaleY="0" OffsetX="-1e39" Brightness="1e39" RotateZ="nan"/>',
      '<StaticMesh24 ObjFile="/meshobjects/SimpleMovingHead/MovingHeadBase.obj" ScaleX="0" ScaleY="0" ScaleZ="0"/>',
    ],
  );
  const spec = servo3dSpec(s3);
  assert.equal(spec.servos.length, 24);
  for (const frame of [new Array(48).fill(255), new Array(48).fill(0), [1, 2, 3]]) {
    const d = draw(s3, frame);
    assert.ok(d.solid.length > 0);
  }
  const show = buildShow(layoutWith(s3), STORED);
  show.dmxHitBoxes(builtinLookup);
  show.dmxMeshReach(builtinLookup);
  const sk = skull(
    [['DmxJawOrient', '2147483647'], ['DmxPanOrient', '-2147483648'], ['ScaleX', '0'], ['DmxEyeBrtChannel', '-5'], ['DmxRedChannel', '-1']],
    [
      '<JawServo Channel="0" MinLimit="9" MaxLimit="9"/>',
      '<PanServo Channel="2147483647" RangeOfMotion="Infinity"/>',
      '<HeadMesh ObjFile="/meshobjects/Skull/Eyeball.obj" ScaleX="0" ScaleY="-1e39" Brightness="-1e39" RotateX="1e39"/>',
      '<EyeMeshL ObjFile="" />',
    ],
  );
  for (const frame of [new Array(18).fill(255), new Array(18).fill(0)]) draw(sk, frame);
  // A head of no width: the meshes' render scaling is not finite, and framing leaves the model's own box.
  const flat: DmxMeshLookup = (f) => (f.endsWith('SkullHead.obj') ? { min: [1, 0, 0], max: [1, 1, 1] } : builtinLookup(f));
  const noWidth = buildShow(layoutWith(skull()), STORED);
  noWidth.fillDmx(new Uint8Array(18), new DmxGeometry(), () => false, 0, flat);
  assert.equal(noWidth.dmxMeshReach(flat)[0], undefined);
  assert.ok(Date.now() - started < 20000, `took ${Date.now() - started} ms`);
});
