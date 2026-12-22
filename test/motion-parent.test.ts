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
import { followerRest, modelInfo, movedBox, moveFollowers } from '../src/web/player.ts';
import { Picker } from '../src/web/pick.ts';
import { cameraMatrices } from '../src/web/camera.ts';
import type { LayoutCamera } from '../src/core/layout.ts';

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
  assert.match(warnings[1], /^Lost: MotionParent "Nobody" is not a model of the layout/);
  assert.match(warnings[2], /^Odd: MotionParentPart "Servo 9" is not a moving part \(Arm's parts are Servo 1\)/);
});

test('a parent is found by its exact name, then trimmed of spaces and tabs, as ModelManager::GetModel finds it', () => {
  const { chains, warnings } = resolveMotionChains(
    [model('Arm'), model('Spaced', 'Arm ', 'Servo 1'), model('Tabbed', '\t Arm\t', 'Servo 1'), model('Me', ' Me', 'Servo 1'), model('OnMe', 'Me', 'Servo 1'), model('Inner', ' Arm', 'Servo 1')],
    parts,
  );
  assert.deepEqual(chains[1], [{ parent: 0, part: 'Servo 1' }]);
  assert.deepEqual(chains[2], [{ parent: 0, part: 'Servo 1' }]);
  // Found only by trimming, the model itself: it moves nothing (parent ==
  // this), and is no loop, so a model following it still follows its part.
  assert.equal(chains[3], null);
  assert.deepEqual(chains[4], [{ parent: 3, part: 'Servo 1' }]);
  assert.deepEqual(chains[5], [{ parent: 0, part: 'Servo 1' }]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^Me: MotionParent " Me" names the model itself/);
});

test('models past the followers are links only: no chain, no warning of their own', () => {
  const { chains, warnings } = resolveMotionChains([model('Lamp', 'Bracket', ''), model('Arm'), model('Bracket', 'Arm', 'Servo 1'), model('Odd', 'Nobody', 'x')], parts, 2);
  assert.deepEqual(chains, [
    [
      { parent: 2, part: '' },
      { parent: 1, part: 'Servo 1' },
    ],
    null,
    null,
    null,
  ]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^Lamp: MotionParentPart "" is not a moving part \(Bracket's parts are Servo 1\)/);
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

// Where a follower's lights are after one frame: [x, y, z] per light.
function movedLights(xml: string, values: Record<number, number>, follower = 'Lamp'): { lights: number[][]; warnings: string[]; moves: boolean } {
  const show = buildShow(loadShowLayout(layoutXml(true, xml)), { storedOffset: (c) => c });
  const m = show.models.find((x) => x.name === follower);
  assert.ok(m !== undefined);
  let xyz: Float32Array = show.pixels.positions.subarray(m.firstLight * 3, (m.firstLight + m.lightCount) * 3);
  if (show.motion !== null) {
    show.fillDmx(frame(values), new DmxGeometry(), () => false, 0);
    let at = 0;
    for (let r = 0; r + 1 < show.motion.lightRanges.length; r += 2) {
      if (show.motion.lightRanges[r] === m.firstLight) xyz = show.motion.lights.subarray(at, at + m.lightCount * 3);
      at += show.motion.lightRanges[r + 1] * 3;
    }
  }
  const lights = Array.from({ length: m.lightCount }, (_, i) => [...xyz.subarray(i * 3, i * 3 + 3)]);
  return { lights, warnings: show.warnings.filter((w) => w.includes('Motion')), moves: show.motion !== null };
}

const near = (a: number[][], b: number[][]): boolean => a.length === b.length && a.every((p, i) => p.every((v, k) => Math.abs(v - b[i][k]) < 1e-3));

const lampLine = (parent: string, part: string): string =>
  `<model name="Lamp" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="101" MotionParent="${parent}" MotionParentPart="${part}" NumStrings="1" NodesPerString="3" WorldPosX="0" WorldPosY="0" WorldPosZ="10" X2="20" Y2="0" Z2="10"/>`;

test('a chain through a model of another layout group: xLights finds it (GetModelManager().GetModel), and so does the viewer', () => {
  const bracket = (group: string): string =>
    `<model name="Bracket" DisplayAs="Single Line" LayoutGroup="${group}" StringType="RGB Nodes" StartChannel="201" MotionParent="Arm" MotionParentPart="Servo 1" NumStrings="1" NodesPerString="2" WorldPosX="0" WorldPosY="0" WorldPosZ="0" X2="5" Y2="0" Z2="0"/>`;
  const inPreview = movedLights(servoArm + bracket('Default') + lampLine('Bracket', ''), { 1: 128 });
  const yard = movedLights(servoArm + bracket('Yard') + lampLine('Bracket', ''), { 1: 128 });
  assert.ok(yard.moves, 'the follower of a Yard model does not move');
  assert.ok(near(yard.lights, inPreview.lights), `Yard ${JSON.stringify(yard.lights)}, Default ${JSON.stringify(inPreview.lights)}`);
  // and it does move: the arm's servo turned it
  const still = movedLights(servoArm + bracket('Yard') + lampLine('Bracket', ''), { 1: 0, 2: 1 });
  assert.ok(!near(yard.lights, still.lights));
  assert.ok(!yard.warnings.some((w) => w.includes('not a model')), yard.warnings.join('\n'));
  const layout = loadShowLayout(layoutXml(true, servoArm + bracket('Yard') + lampLine('Bracket', '')));
  assert.deepEqual(
    layout.motionParents.map((m) => m.name),
    ['Bracket'],
  );
  assert.ok(!layout.models.some((m) => m.name === 'Bracket'), 'Bracket is drawn in the house preview');
});

test("a parent outside the preview never has its channels set: its part moves as every channel at 0 moves it", () => {
  const armIn = (group: string): string => servoArm.replace('LayoutGroup="Default"', `LayoutGroup="${group}"`);
  // In the preview the frame turns the arm; outside it, the same frame does not.
  const turned = movedLights(armIn('Default') + lampLine('Arm', 'Servo 1'), { 1: 128 });
  const yard = movedLights(armIn('Yard') + lampLine('Arm', 'Servo 1'), { 1: 128 });
  const zero = movedLights(armIn('Default') + lampLine('Arm', 'Servo 1'), {});
  assert.ok(!near(turned.lights, zero.lights));
  assert.ok(near(yard.lights, zero.lights), `Yard ${JSON.stringify(yard.lights)}, channels at 0 ${JSON.stringify(zero.lights)}`);
  // A Skull's head turns by its orient angles with every channel at 0, so
  // a follower of a Skull in another layout group still moves.
  const skull = (group: string): string =>
    `<model name="Head" DisplayAs="DmxSkull" LayoutGroup="${group}" StartChannel="21" DmxChannelCount="26" WorldPosX="0" WorldPosY="0" WorldPosZ="0" ScaleX="100" ScaleY="100" ScaleZ="100"/>`;
  const skullIn = movedLights(skull('Default') + lampLine('Head', 'Head'), {});
  const skullOut = movedLights(skull('Yard') + lampLine('Head', 'Head'), { 21: 200, 22: 200, 23: 200 });
  const rest = movedLights(lampLine('', ''), {});
  assert.ok(skullOut.moves);
  assert.ok(near(skullOut.lights, skullIn.lights), `Yard ${JSON.stringify(skullOut.lights)}, Default ${JSON.stringify(skullIn.lights)}`);
  assert.ok(!near(skullOut.lights, rest.lights), 'the Skull in Yard moves nothing');
});

test('a parent named with a trailing space is found trimmed, and the follower moves', () => {
  const exact = movedLights(servoArm + lampLine('Arm', 'Servo 1'), { 1: 128 });
  const spaced = movedLights(servoArm + lampLine('Arm ', 'Servo 1'), { 1: 128 });
  assert.ok(spaced.moves);
  assert.ok(near(spaced.lights, exact.lights));
  assert.deepEqual(spaced.warnings, []);
});

test('absurd input: a 20,000-model chain and loop outside the preview are walked once each', () => {
  const n = 20_000;
  const chain: string[] = [servoArm.replace('LayoutGroup="Default"', 'LayoutGroup="Yard"')];
  for (let i = 0; i < n; i++) {
    const parent = i === 0 ? 'Arm' : `C${i - 1}`;
    chain.push(`<model name="C${i}" DisplayAs="Single Line" LayoutGroup="Yard" StartChannel="1" MotionParent="${parent}" MotionParentPart="Servo 1" NumStrings="1" NodesPerString="1" X2="1"/>`);
  }
  const loop: string[] = [];
  for (let i = 0; i < n; i++) {
    loop.push(`<model name="L${i}" DisplayAs="Single Line" LayoutGroup="Yard" StartChannel="1" MotionParent="L${(i + 1) % n}" MotionParentPart="Servo 1" NumStrings="1" NodesPerString="1" X2="1"/>`);
  }
  const start = performance.now();
  const a = loadShowLayout(layoutXml(true, chain.join('') + lampLine(`C${n - 1}`, 'Servo 1')));
  const b = loadShowLayout(layoutXml(true, loop.join('') + lampLine('L0', 'Servo 1')));
  const sa = buildShow(a, { storedOffset: (c) => c });
  const sb = buildShow(b, { storedOffset: (c) => c });
  assert.ok(performance.now() - start < 20000, 'quadratic');
  assert.equal(a.motionParents.length, n + 1);
  assert.equal(b.motionParents.length, n);
  // The chain is cut at xLights' depth; the loop is refused, named in Status.
  assert.ok(sa.warnings.some((w) => w.startsWith(`Lamp: its MotionParent chain is ${n + 1} models long`)));
  assert.equal(sb.motion, null);
  assert.ok(sb.warnings.some((w) => w.startsWith('Lamp: its MotionParent chain comes back round (Lamp → L0 → L1')));
});

test("movedBox: a box's corners through the motion, z dropped in 2D", () => {
  const box = { min: [0, 0, 0], max: [10, 20, 30] };
  assert.deepEqual(movedBox(box, translate(5, -5, 1), false), { min: [5, -5, 1], max: [15, 15, 31] });
  // a quarter turn about z: x from -20 to 0, y from 0 to 10
  const turn = Float64Array.of(0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const t = movedBox(box, turn, true);
  assert.deepEqual(t.min.map((v) => v + 0), [-20, 0, 0]);
  assert.deepEqual(t.max.map((v) => v + 0), [0, 10, 0]);
});

test("followerRest: each follower's saved boxes and its lights in ShowMotion, for picking and the outline", () => {
  const lamp = `<model name="Head Lamp" DisplayAs="DmxGeneral" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="261" MotionParent="Arm" MotionParentPart="Servo 1" DmxChannelCount="3" WorldPosX="-60" WorldPosY="40" WorldPosZ="0" ScaleX="20" ScaleY="20" ScaleZ="20"/>`;
  const show = buildShow(loadShowLayout(layoutXml(true, servoArm + lampLine('Arm', 'Servo 1') + lamp)), { storedOffset: (c) => c });
  const motion = show.motion;
  assert.ok(motion !== null);
  const infos = modelInfo(show);
  const rest = followerRest(show, infos, (mi) => show.models[mi].box);
  assert.equal(rest.length, motion.models.length);
  const li = [...motion.models].indexOf(show.models.findIndex((m) => m.name === 'Lamp'));
  const di = [...motion.models].indexOf(show.models.findIndex((m) => m.name === 'Head Lamp'));
  assert.ok(li >= 0 && di >= 0);
  assert.equal(rest[li].lights, 0);
  assert.equal(rest[li].lightCount, 3);
  assert.equal(rest[li].fixed, undefined);
  assert.equal(rest[di].lights, -1);
  assert.ok(rest[di].fixed !== undefined, 'the DMX General is clicked by its fixed box');
  // the turned frame's matrix takes the saved box to one round the moved shape
  show.fillDmx(frame({ 1: 128 }), new DmxGeometry(), () => false, 0);
  const moved = movedBox(rest[di].info, motion.matrices.subarray(di * 16, di * 16 + 16), false);
  assert.notDeepEqual(moved, rest[di].info);
});

test('moveFollowers: turned, back at rest and turned again, a light follower and a DMX follower are picked and boxed where they are drawn', () => {
  const lamp = `<model name="Head Lamp" DisplayAs="DmxGeneral" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="261" MotionParent="Arm" MotionParentPart="Servo 1" DmxChannelCount="3" WorldPosX="-60" WorldPosY="40" WorldPosZ="0" ScaleX="20" ScaleY="20" ScaleZ="20"/>`;
  const show = buildShow(loadShowLayout(layoutXml(true, servoArm + lampLine('Arm', 'Servo 1') + lamp)), { storedOffset: (c) => c });
  const motion = show.motion;
  assert.ok(motion !== null);
  const infos = modelInfo(show);
  const picker = new Picker({ ...show.pixels, modelBox: show.models.map((m) => m.box) });
  const rest = followerRest(show, infos, (mi) => show.models[mi].box);
  const head = show.models.findIndex((m) => m.name === 'Head Lamp');
  const line = show.models.findIndex((m) => m.name === 'Lamp');
  const di = [...motion.models].indexOf(head);
  assert.ok(rest[di].restLights !== undefined && rest[di].lightCount === show.models[head].lightCount && rest[di].lightCount > 0, 'the DMX nodes are kept to move');
  const cam: LayoutCamera = { name: 'front', is3d: true, posX: 0, posY: 0, posZ: 0, angleX: 0, angleY: 0, angleZ: 0, distance: -1000, zoom: 1, panX: 0, panY: 0, panZ: 0, zoomCorrX: 0, zoomCorrY: 0 };
  const W = 800;
  const H = 600;
  const { view, proj } = cameraMatrices(cam, W, H);
  const screen = (p: number[]): [number, number] => {
    const e = [0, 1, 2, 3].map((r) => view[r] * p[0] + view[4 + r] * p[1] + view[8 + r] * p[2] + view[12 + r]);
    const c = [0, 1, 3].map((r) => proj[r] * e[0] + proj[4 + r] * e[1] + proj[8 + r] * e[2] + proj[12 + r] * e[3]);
    return [((c[0] / c[2] + 1) * W) / 2, ((1 - c[1] / c[2]) * H) / 2];
  };
  const pickAt = (p: number[]): number => {
    const [x, y] = screen(p);
    return picker.pick(x, y, view, proj, { width: W, height: H, pixelRatio: 1 });
  };
  const centre = (info: { bboxMin: number[]; bboxMax: number[] }): number[] => info.bboxMin.map((v, k) => (v + info.bboxMax[k]) / 2);
  const restHead = centre(infos[head]);
  const restLineInfo = { min: [...infos[line].bboxMin], max: [...infos[line].bboxMax] };
  const restLight = [...show.pixels.positions.subarray(show.models[line].firstLight * 3 + 3, show.models[line].firstLight * 3 + 6)];
  const g = new DmxGeometry();
  let seen = motion.version;
  const step = (values: Record<number, number>): void => {
    const since = seen;
    show.fillDmx(frame(values), g, () => false, 0);
    seen = motion.version;
    moveFollowers(show, rest, infos, picker, since);
  };
  for (let round = 0; round < 2; round++) {
    // turned a long way: the DMX General's box leaves where it was saved
    step({ 1: 255, 2: 255 });
    const turnedHead = centre(infos[head]);
    assert.ok(Math.hypot(...turnedHead.map((v, k) => v - restHead[k])) > 30, `the box did not move: ${turnedHead}`);
    assert.equal(pickAt(turnedHead), head, 'not picked where it is drawn');
    assert.notEqual(pickAt(restHead), head, 'still picked where it was saved');
    assert.notDeepEqual({ min: infos[line].bboxMin, max: infos[line].bboxMax }, restLineInfo);
    // back at rest: everything where it was
    step({ 1: 0, 2: 1 });
    assert.equal(pickAt(restHead), head);
    assert.equal(pickAt(restLight), line);
    infos[line].bboxMin.forEach((v, k) => assert.ok(Math.abs(v - restLineInfo.min[k]) < 1e-4));
    infos[line].bboxMax.forEach((v, k) => assert.ok(Math.abs(v - restLineInfo.max[k]) < 1e-4));
    centre(infos[head]).forEach((v, k) => assert.ok(Math.abs(v - restHead[k]) < 1e-4));
  }
});

for (const is3d of [true, false]) {
  test(`moveFollowers: a follower's circle lights are picked on their discs as the part has turned them (${is3d ? '3D' : '2D'})`, () => {
    // Two columns of discs a quarter turn apart about Y, on a servo that turns
    // them a quarter turn, before a row of point lights.
    const spin = servoArm.replace('Rotate Z', 'Rotate Y');
    const discs = (name: string, start: number, y: number, turn: number): string =>
      `<model name="${name}" DisplayAs="Custom" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="${start}" MotionParent="Arm" MotionParentPart="Servo 1" CustomWidth="1" CustomHeight="2" CustomModel="1;2" Antialias="2" PixelSize="60" WorldPosX="0" WorldPosY="${y}" WorldPosZ="0" ScaleX="1" ScaleY="1" ScaleZ="1" RotateY="${turn}"/>`;
    const row = (name: string, start: number, y: number): string =>
      `<model name="${name}" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="${start}" NumStrings="1" NodesPerString="20" WorldPosX="-100" WorldPosY="${y}" WorldPosZ="-40" X2="200" Y2="0" Z2="0"/>`;
    const show = buildShow(loadShowLayout(layoutXml(is3d, discs('Discs Facing', 11, 90, 0) + discs('Discs Side On', 21, -90, 90) + row('Row High', 101, 95) + row('Row Low', 201, -95) + spin)), { storedOffset: (c) => c });
    const motion = show.motion;
    assert.ok(motion !== null);
    const infos = modelInfo(show);
    const boxes = show.models.map((m) => m.box);
    const picker = new Picker({ ...show.pixels, modelBox: boxes });
    const rest = followerRest(show, infos, (mi) => boxes[mi]);
    const cam: LayoutCamera = { name: 'front', is3d: true, posX: 0, posY: 0, posZ: 0, angleX: 0, angleY: 0, angleZ: 0, distance: -500, zoom: 1, panX: 0, panY: 0, panZ: 0, zoomCorrX: 0, zoomCorrY: 0 };
    const vp = { width: 800, height: 600, pixelRatio: 1 };
    const { view, proj } = cameraMatrices(cam, vp.width, vp.height);
    // Where a light of each row, 16 units beside the middle of a disc, is drawn.
    const spots = ['Row High', 'Row Low'].map((name) => {
      const at = (show.models.find((m) => m.name === name)!.firstLight + 11) * 3;
      const [x, y, z] = show.pixels.positions.subarray(at, at + 3);
      const e = [0, 1, 2, 3].map((r) => view[r] * x + view[4 + r] * y + view[8 + r] * z + view[12 + r]);
      const c = [0, 1, 3].map((r) => proj[r] * e[0] + proj[4 + r] * e[1] + proj[8 + r] * e[2] + proj[12 + r] * e[3]);
      return [((c[0] / c[2] + 1) * vp.width) / 2, ((1 - c[1] / c[2]) * vp.height) / 2];
    });
    // The models clicked there; and every pick round the discs is the same as
    // from a Picker built with what is drawn.
    const seen = (): string[] => {
      const positions = show.pixels.positions.slice();
      const modelDisc = show.pixels.modelDisc.slice();
      let from = 0;
      for (let r = 0; r + 1 < motion.lightRanges.length; r += 2) {
        positions.set(motion.lights.subarray(from, from + motion.lightRanges[r + 1] * 3), motion.lightRanges[r] * 3);
        from += motion.lightRanges[r + 1] * 3;
      }
      motion.discModels.forEach((mi, k) => modelDisc.set(motion.disc.subarray(k * 6, k * 6 + 6), mi * 6));
      const drawn = new Picker({ ...show.pixels, positions, modelDisc, modelBox: boxes });
      for (let x = 340; x <= 460; x += 4) {
        for (let y = 60; y <= 540; y += 4) {
          const got = [picker.pick(x, y, view, proj, vp), picker.lastVia];
          assert.deepEqual(got, [drawn.pick(x, y, view, proj, vp), drawn.lastVia], `at ${x}, ${y}`);
        }
      }
      return spots.map(([x, y]) => show.models[picker.pick(x, y, view, proj, vp)].name);
    };
    const g = new DmxGeometry();
    let since = -1;
    const turn = (value: number): string[] => {
      show.fillDmx(frame({ 1: value, 2: value === 0 ? 1 : value }), g, () => false, 0);
      moveFollowers(show, rest, infos, picker, since);
      since = motion.version;
      return seen();
    };
    for (let round = 0; round < 2; round++) {
      assert.deepEqual(turn(0), ['Discs Facing', 'Row Low'], 'at rest');
      assert.deepEqual(turn(255), ['Row High', 'Discs Side On'], 'turned');
    }
  });
}

test('a frame that moves nothing writes nothing: the version and every range keep their numbers', () => {
  const show = buildShow(loadShowLayout(layoutXml(true, servoArm + lampLine('Arm', 'Servo 1'))), { storedOffset: (c) => c });
  const motion = show.motion;
  assert.ok(motion !== null);
  const g = new DmxGeometry();
  const v0 = motion.version;
  show.fillDmx(frame({ 1: 128 }), g, () => false, 0);
  const v1 = motion.version;
  assert.ok(v1 > v0);
  assert.equal(motion.lightVersion[0], v1);
  assert.equal(motion.modelVersion[0], v1);
  const lamp = show.models.findIndex((m) => m.name === 'Lamp');
  assert.deepEqual([...motion.models], [lamp]);
  // the matrix moves the saved lights to where they are drawn
  const rest = show.pixels.positions;
  const m = motion.matrices.subarray(0, 16);
  const first = show.models[lamp].firstLight;
  const p = transformPoint(Float64Array.from(m), [rest[first * 3], rest[first * 3 + 1], rest[first * 3 + 2]]);
  p.forEach((v, k) => assert.ok(Math.abs(v - motion.lights[k]) < 1e-3));
  show.fillDmx(frame({ 1: 128 }), g, () => false, 0);
  assert.equal(motion.version, v1, 'the same frame again moved something');
  // back to rest: the identity, a new version
  show.fillDmx(frame({ 1: 0, 2: 1 }), g, () => false, 0);
  assert.ok(motion.version > v1);
});
