// MotionParent: the chains a follower follows, how they are bounded and
// refused, and the show's per-frame motion. test/xlights-oracle.test.ts
// (layouts motion-parent.xml and motion-parent-2d.xml) compares what every
// part kind moves, frame by frame, with xLights; these name the rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { composeMotion, MAX_MOTION_DEPTH, resolveMotionChains } from '../src/core/motion.ts';
import type { MotionLink, MotionModel } from '../src/core/motion.ts';
import { mat4Determinant, transformPoint } from '../src/core/math.ts';
import type { Mat4 } from '../src/core/math.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { DmxGeometry } from '../src/core/dmx/draw.ts';
import { dmxServos } from '../src/core/dmx/model.ts';
import { dmxMotionParts, dmxPartMotion } from '../src/core/dmx/motion-parts.ts';

const model = (name: string, motionParent = '', motionParentPart = ''): MotionModel => ({ name, motionParent, motionParentPart, written: motionParent });
const parts = (): readonly string[] => ['Servo 1'];

const translate = (x: number, y: number, z: number): Mat4 => Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1);
const scale = (x: number, y: number, z: number): Mat4 => Float64Array.of(x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1);

test('the determinant: identity, a scale, a translation, a singular matrix', () => {
  assert.equal(mat4Determinant(Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)), 1);
  assert.equal(mat4Determinant(scale(2, 3, 4)), 24);
  assert.equal(mat4Determinant(translate(5, -7, 9)), 1);
  assert.equal(mat4Determinant(scale(2, 0, 4)), 0);
  // a row swap turns the sign
  assert.equal(mat4Determinant(Float64Array.of(0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)), -1);
});

test('a chain: each follower gets the models it follows, its own parent first', () => {
  const { chains, warnings } = resolveMotionChains([model('Arm'), model('Hand', 'Arm', 'Servo 1'), model('Finger', 'Hand', 'Servo 1')], parts);
  assert.deepEqual(warnings, []);
  assert.equal(chains[0], null);
  assert.deepEqual(chains[1], [{ parent: 0, part: 'Servo 1' }]);
  assert.deepEqual(chains[2], [
    { parent: 1, part: 'Servo 1' },
    { parent: 0, part: 'Servo 1' },
  ]);
});

test('a model that names itself, a parent not in the preview, a part the parent does not have', () => {
  const self: MotionModel = { name: 'Self', motionParent: '', motionParentPart: '', written: 'Self' };
  const { chains, warnings } = resolveMotionChains([model('Arm'), self, model('Lost', 'Nobody', 'Servo 1'), model('Odd', 'Arm', 'Servo 9')], parts);
  assert.deepEqual(chains.slice(0, 3), [null, null, null]);
  // An unknown part moves nothing, but the link is kept: the parent may follow another model.
  assert.deepEqual(chains[3], [{ parent: 0, part: 'Servo 9' }]);
  assert.equal(warnings.length, 3);
  assert.match(warnings[0], /^Self: MotionParent names the model itself/);
  assert.match(warnings[1], /^Lost: MotionParent "Nobody" is not a model of the house preview/);
  assert.match(warnings[2], /^Odd: MotionParentPart "Servo 9" is not a moving part \(Arm's parts are Servo 1\)/);
});

test('a cycle is refused: two models, a long loop and a tail into a loop all stay put, each named in Status', () => {
  const { chains, warnings } = resolveMotionChains(
    [model('A', 'B', 'Servo 1'), model('B', 'A', 'Servo 1'), model('C', 'D', 'Servo 1'), model('D', 'E', 'Servo 1'), model('E', 'C', 'Servo 1'), model('Tail', 'C', 'Servo 1')],
    parts,
  );
  assert.deepEqual(chains, [null, null, null, null, null, null]);
  assert.equal(warnings.length, 6);
  assert.match(warnings[0], /^A: its MotionParent chain comes back round \(A → B → A\)/);
  assert.match(warnings[2], /^C: its MotionParent chain comes back round \(C → D → E → C\)/);
  assert.match(warnings[5], /^Tail: its MotionParent chain comes back round \(Tail → C → D → E → C\)/);
});

test('a chain longer than xLights follows is cut at its depth, and Status says so', () => {
  const models = [model('M0')];
  for (let i = 1; i <= 10; i++) models.push(model(`M${i}`, `M${i - 1}`, 'Servo 1'));
  const { chains, warnings } = resolveMotionChains(models, parts);
  assert.equal(chains[8]?.length, MAX_MOTION_DEPTH);
  assert.equal(chains[10]?.length, MAX_MOTION_DEPTH);
  assert.deepEqual(
    chains[10]?.map((l) => l.parent),
    [9, 8, 7, 6, 5, 4, 3, 2],
  );
  assert.deepEqual(warnings, [
    "M9: its MotionParent chain is 9 models long; xLights follows the first 8, and so does the viewer",
    "M10: its MotionParent chain is 10 models long; xLights follows the first 8, and so does the viewer",
  ]);
});

test('absurd input: a 100,000-model chain and a 100,000-model loop resolve in linear time', () => {
  const n = 100_000;
  const chain = Array.from({ length: n }, (_, i) => model(`M${i}`, i === 0 ? '' : `M${i - 1}`, 'Servo 1'));
  const loop = Array.from({ length: n }, (_, i) => model(`L${i}`, `L${(i + 1) % n}`, 'Servo 1'));
  const start = performance.now();
  const a = resolveMotionChains(chain, parts);
  const b = resolveMotionChains(loop, parts);
  assert.ok(performance.now() - start < 5000, 'quadratic');
  assert.equal(a.chains[n - 1]?.length, MAX_MOTION_DEPTH);
  assert.equal(b.chains.every((c) => c === null), true);
  // each loop warning names at most ten models
  assert.ok(b.warnings.every((w) => w.split(' → ').length <= 11));
});

test('composeMotion: the outermost parent last, a part that does not move skipped, none moving is no motion', () => {
  const links: MotionLink[] = [
    { parent: 1, part: 'near' },
    { parent: 2, part: 'still' },
    { parent: 3, part: 'far' },
  ];
  const near = scale(2, 2, 2);
  const far = translate(10, 0, 0);
  const m = composeMotion(links, (l) => (l.part === 'near' ? near : l.part === 'far' ? far : null));
  assert.ok(m !== null);
  // far × near: scaled by the near part, then carried by the far one
  assert.deepEqual(transformPoint(m, [1, 1, 1]), [12, 2, 2]);
  assert.equal(
    composeMotion(links, () => null),
    null,
  );
  // never more links than xLights follows
  let asked = 0;
  composeMotion(
    Array.from({ length: 20 }, (_, i) => ({ parent: i, part: 'p' })),
    () => {
      asked++;
      return null;
    },
  );
  assert.equal(asked, MAX_MOTION_DEPTH);
});

const servoArm = `<model name="Arm" DisplayAs="DmxServo" LayoutGroup="Default" StartChannel="1" DmxChannelCount="2" NumServos="1" Bits16="1" WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="50" ScaleY="50" ScaleZ="50">
      <Servo1 Channel="1" MinLimit="1" MaxLimit="65535" RangeOfMotion="90" ServoStyle="Rotate Z"/>
      <MotionImage1 Image="arm.png"/>
    </model>`;

function layoutXml(is3d: boolean, models: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><xrgb><settings><LayoutMode3D value="${is3d ? 1 : 0}"/></settings><models>${models}</models></xrgb>`;
}

const frame = (values: Record<number, number>): Uint8Array => {
  const f = new Uint8Array(512);
  for (const [ch, v] of Object.entries(values)) f[Number(ch) - 1] = v;
  return f;
};

for (const is3d of [true, false]) {
  test(`the show moves a follower's lights and its circle discs by its parent's part each frame (${is3d ? '3D' : '2D'})`, () => {
    const layout = loadShowLayout(
      layoutXml(
        is3d,
        servoArm +
          `<model name="Line" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="11" MotionParent="Arm" MotionParentPart="Servo 1" Antialias="2" PixelSize="6" NumStrings="1" NodesPerString="3" WorldPosX="0" WorldPosY="0" WorldPosZ="10" X2="20" Y2="0" Z2="10"/>`,
      ),
    );
    const show = buildShow(layout, { storedOffset: (c) => c });
    assert.deepEqual(show.warnings.filter((w) => w.includes('MotionParent')), []);
    const motion = show.motion;
    assert.ok(motion !== null);
    const line = show.models.find((m) => m.name === 'Line');
    assert.ok(line !== undefined);
    assert.deepEqual([...motion.lightRanges], [line.firstLight, line.lightCount]);
    const rest = [...show.pixels.positions.subarray(line.firstLight * 3, (line.firstLight + line.lightCount) * 3)];
    // before any frame: where the batch has them
    assert.deepEqual([...motion.lights], rest.map((v) => Math.fround(v)));
    const g = new DmxGeometry();
    // the servo turned: the lights move, every one by the same rigid motion
    show.fillDmx(frame({ 1: 128 }), g, () => false, 0);
    const turned = [...motion.lights];
    assert.notDeepEqual(turned, rest);
    if (!is3d) assert.ok(turned.every((v, i) => i % 3 !== 2 || v === 0), 'z dropped in 2D');
    const d0 = Math.hypot(rest[3] - rest[0], rest[4] - rest[1]);
    const d1 = Math.hypot(turned[3] - turned[0], turned[4] - turned[1]);
    assert.ok(Math.abs(d0 - d1) < 1e-3 * d0, 'the lights keep their spacing');
    // the disc turns with the lights
    const k = [...motion.discModels].indexOf(show.models.indexOf(line));
    assert.ok(k >= 0);
    assert.notDeepEqual([...motion.disc.subarray(k * 6, k * 6 + 6)], [...(show.pixels.modelDisc as Float32Array).subarray(show.models.indexOf(line) * 6, show.models.indexOf(line) * 6 + 6)]);
    // the servo at its minimum: no turn, back where it rests
    show.fillDmx(frame({ 1: 0, 2: 1 }), g, () => false, 0);
    motion.lights.forEach((v, i) => assert.ok(Math.abs(v - rest[i]) < 1e-3, `light value ${i}: ${v}, rest ${rest[i]}`));
  });
}

test('a cycle in a show: the models in it stay at their saved places, Status names them, nothing hangs', () => {
  const layout = loadShowLayout(
    layoutXml(
      true,
      `<model name="A" DisplayAs="DmxServo" LayoutGroup="Default" StartChannel="1" DmxChannelCount="2" NumServos="1" MotionParent="B" MotionParentPart="Servo 1" WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="50" ScaleY="50" ScaleZ="50"/>
       <model name="B" DisplayAs="DmxServo" LayoutGroup="Default" StartChannel="3" DmxChannelCount="2" NumServos="1" MotionParent="A" MotionParentPart="Servo 1" WorldPosX="100" WorldPosY="0" WorldPosZ="0" ScaleX="50" ScaleY="50" ScaleZ="50"/>
       <model name="Me" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="11" MotionParent="Me" NumStrings="1" NodesPerString="2" WorldPosX="0" WorldPosY="0" WorldPosZ="0" X2="20" Y2="0" Z2="0"/>`,
    ),
  );
  const show = buildShow(layout, { storedOffset: (c) => c });
  assert.equal(show.motion, null);
  assert.ok(show.warnings.some((w) => w.startsWith('A: its MotionParent chain comes back round (A → B → A)')));
  assert.ok(show.warnings.some((w) => w.startsWith('B: its MotionParent chain comes back round (B → A → B)')));
  assert.ok(show.warnings.some((w) => w.startsWith('Me: MotionParent names the model itself')));
  show.fillDmx(frame({ 1: 200, 3: 50 }), new DmxGeometry(), () => false, 0);
});

test('the part kinds: a DMX Servo, a Servo 3D and a Skull name their parts as xLights does', () => {
  const layout = loadShowLayout(
    layoutXml(
      true,
      servoArm +
        `<model name="Bot" DisplayAs="DmxServo3d" LayoutGroup="Default" StartChannel="11" DmxChannelCount="4" NumServos="2" NumStatic="0" NumMotion="3" WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="1" ScaleY="1" ScaleZ="1"/>
         <model name="Head" DisplayAs="DmxSkull" LayoutGroup="Default" StartChannel="21" DmxChannelCount="26" WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="100" ScaleY="100" ScaleZ="100"/>
         <model name="Lamp" DisplayAs="DmxGeneral" LayoutGroup="Default" StartChannel="51" DmxChannelCount="3" WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="10" ScaleY="10" ScaleZ="10"/>`,
    ),
  );
  const spec = (name: string) => {
    const s = layout.models.find((m) => m.name === name)?.built.dmx;
    assert.ok(s !== undefined);
    return s;
  };
  assert.deepEqual(dmxMotionParts(spec('Arm')), ['Servo 1']);
  // min(servos, motion meshes)
  assert.deepEqual(dmxMotionParts(spec('Bot')), ['Mesh 1', 'Mesh 2']);
  assert.deepEqual(dmxMotionParts(spec('Head')), ['Head', 'Jaw']);
  assert.deepEqual(dmxMotionParts(spec('Lamp')), []);
});

test('a DMX Servo part: the servo turns the motion image about its pivot, in world space; a part squashed flat moves nothing', () => {
  const spec = (xml: string) => {
    const s = loadShowLayout(layoutXml(true, xml)).models.find((m) => m.name === 'Arm')?.built.dmx;
    assert.ok(s !== undefined && s.kind === 'servo');
    return s;
  };
  const arm = spec(servoArm);
  const src = (nodes: Uint8Array) => ({ spec: arm, servos: dmxServos(arm), nodes, drawn: true, meshes: null });
  // at the servo's minimum: no turn
  const still = dmxPartMotion(src(Uint8Array.of(0, 1)), 'Servo 1', true);
  assert.ok(still !== null);
  for (const p of [[0, 0, 0], [30, -20, 5]] as const) transformPoint(still, [...p]).forEach((v, k) => assert.ok(Math.abs(v - p[k]) < 1e-4));
  // halfway: a turn about z by 45 degrees through the model's centre, which keeps lengths
  const half = dmxPartMotion(src(Uint8Array.of(128, 0)), 'Servo 1', true);
  assert.ok(half !== null);
  assert.ok(Math.abs(mat4Determinant(half) - 1) < 1e-4);
  const a = transformPoint(half, [10, 0, 0]);
  assert.ok(Math.abs(Math.hypot(a[0], a[1]) - 10) < 1e-3 && Math.abs(a[2]) < 1e-6);
  // a part xLights does not have
  assert.equal(dmxPartMotion(src(Uint8Array.of(128, 0)), 'Servo 2', true), null);
  // DmxModel::GetPartMotion: a world matrix that squashes flat moves nothing
  const flat = spec(servoArm.replace('ScaleX="50"', 'ScaleX="0"'));
  assert.equal(dmxPartMotion({ spec: flat, servos: dmxServos(flat), nodes: Uint8Array.of(128, 0), drawn: true, meshes: null }, 'Servo 1', true), null);
});
